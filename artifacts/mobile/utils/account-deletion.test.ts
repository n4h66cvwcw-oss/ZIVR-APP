import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  ACCOUNT_DELETION_CODES,
  clearStoredAccountData,
  confirmationAccepted,
  DELETE_SIGN_IN_AGAIN_MESSAGE,
  deletionBlockedByChildren,
  performAccountDeletion,
  RECOVERY_CODE_MISMATCH_MESSAGE,
  SECURE_SERVER_IDENTITY_KEY,
  type AccountStorage,
} from "./account-deletion.ts";

function memoryStorage(initial: Record<string, string> = {}): AccountStorage & { snapshot: () => Record<string, string>; removed: string[] } {
  const data = { ...initial };
  const removed: string[] = [];
  return {
    removed,
    getAllKeys: async () => Object.keys(data),
    removeItem: async (key) => {
      removed.push(key);
      delete data[key];
    },
    multiRemove: async (keys) => {
      for (const key of keys) {
        removed.push(key);
        delete data[key];
      }
    },
    snapshot: () => ({ ...data }),
  };
}

test("profile ACCOUNT section exposes delete and sign out", () => {
  const profile = readFileSync(new URL("../app/profile.tsx", import.meta.url), "utf8");
  assert.match(profile, /Delete account/);
  assert.match(profile, /Permanently delete your account and personal data/);
  assert.match(profile, /Type DELETE/);
  assert.match(profile, /Also delete these child accounts/);
  assert.match(profile, /Sign out/);
  assert.match(profile, /deleteAccount\(/);
  assert.match(profile, /signOut\(/);
  assert.match(profile, /deletionBlockedByChildren\(/);
});

test("confirmation accepts DELETE or the username and nothing else", () => {
  assert.equal(confirmationAccepted("DELETE"), true);
  assert.equal(confirmationAccepted("  DELETE  "), true);
  assert.equal(confirmationAccepted("delete"), false);
  assert.equal(confirmationAccepted(""), false);
  assert.equal(confirmationAccepted("jay", "jay"), true);
  assert.equal(confirmationAccepted("jay", ""), false);
});

test("child accounts block deletion until the extra confirm is on", () => {
  assert.equal(deletionBlockedByChildren(2, false), true);
  assert.equal(deletionBlockedByChildren(2, true), false);
  assert.equal(deletionBlockedByChildren(0, false), false);
});

test("local session is cleared only after a 2xx delete response", async () => {
  const storage = memoryStorage({
    "@zivr_server_auth_token": "token",
    "@zivr_server_user_id": "user-1",
    "@zivr_messages": "[]",
    "@zivr_message_outbox:user-1": "[]",
    "@zivr_profile": "{\"displayName\":\"Jay\"}",
    unrelated: "keep",
  });
  let secureDeleted = false;
  const secureStore = {
    deleteItem: async (key: string) => {
      assert.equal(key, SECURE_SERVER_IDENTITY_KEY);
      secureDeleted = true;
    },
  };
  let calls = 0;
  const result = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "DELETE",
    recoveryCode: "saved-code",
  }, {
    storage,
    secureStore,
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(url, "https://api.example/api/users/user-1");
      assert.equal(init?.method, "DELETE");
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers["X-Auth-Token"], "token");
      assert.deepEqual(JSON.parse(String(init?.body)), {
        confirmation: "DELETE",
        recoveryCode: "saved-code",
        deleteChildAccounts: false,
      });
      return new Response(null, { status: 204 });
    },
  });

  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: true, cleared: true });
  assert.equal(secureDeleted, true);
  assert.deepEqual(storage.snapshot(), { unrelated: "keep" });
});

test("a failed delete does not clear the local session", async () => {
  const storage = memoryStorage({
    "@zivr_server_auth_token": "token",
    "@zivr_messages": "[{\"text\":\"stay\"}]",
  });
  let secureDeleted = false;
  const failed = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "DELETE",
    recoveryCode: "wrong",
  }, {
    storage,
    secureStore: { deleteItem: async () => { secureDeleted = true; } },
    fetch: async () => new Response(JSON.stringify({ error: "Invalid recovery code" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.cleared, false);
    assert.equal(failed.status, 401);
    assert.equal(failed.error, RECOVERY_CODE_MISMATCH_MESSAGE);
  }
  assert.equal(secureDeleted, false);
  assert.equal(storage.snapshot()["@zivr_server_auth_token"], "token");
  assert.equal(storage.removed.length, 0);

  const needsChildren = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "DELETE",
  }, {
    storage,
    fetch: async (_url, init) => {
      assert.equal(JSON.parse(String(init?.body)).deleteChildAccounts, false);
      return new Response(JSON.stringify({
        code: "children-present",
        error: "This account has linked child accounts. Confirm deletion of those accounts to continue.",
        children: [{ id: "child-1", displayName: "Sam", username: "sam" }],
      }), { status: 409, headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(needsChildren.ok, false);
  if (!needsChildren.ok) {
    assert.equal(needsChildren.status, 409);
    assert.equal(needsChildren.code, ACCOUNT_DELETION_CODES.childrenPresent);
    assert.equal(
      needsChildren.error,
      "This account has linked child accounts. Confirm deletion of those accounts to continue.",
    );
    assert.deepEqual(needsChildren.children, [{ id: "child-1", displayName: "Sam", username: "sam" }]);
  }
  assert.equal(storage.snapshot()["@zivr_messages"], "[{\"text\":\"stay\"}]");

  const legalHold = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "DELETE",
    recoveryCode: "saved-code",
    deleteChildAccounts: true,
  }, {
    storage,
    fetch: async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        confirmation: "DELETE",
        recoveryCode: "saved-code",
        deleteChildAccounts: true,
      });
      return new Response(JSON.stringify({ code: "LEGAL_HOLD", error: "LEGAL_HOLD" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(legalHold.ok, false);
  if (!legalHold.ok) {
    assert.equal(legalHold.code, "LEGAL_HOLD");
    assert.equal(legalHold.error, "This account can't be deleted while a legal hold is in place.");
    assert.equal(legalHold.cleared, false);
  }

  const childDeletionOff = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "jay",
    username: "jay",
    deleteChildAccounts: true,
  }, {
    storage,
    fetch: async (_url, init) => {
      assert.equal(JSON.parse(String(init?.body)).confirmation, "jay");
      assert.equal(JSON.parse(String(init?.body)).deleteChildAccounts, true);
      return new Response(JSON.stringify({ error: "CHILD_DELETION_DISABLED" }), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    },
  });
  assert.equal(childDeletionOff.ok, false);
  if (!childDeletionOff.ok) {
    assert.equal(childDeletionOff.code, "CHILD_DELETION_DISABLED");
    assert.equal(childDeletionOff.error, "Child accounts can't be deleted from the app.");
  }

  const unsigned = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "DELETE",
  }, {
    storage,
    fetch: async () => new Response(JSON.stringify({ error: "Invalid or missing auth token" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    }),
  });
  assert.equal(unsigned.ok, false);
  if (!unsigned.ok) assert.equal(unsigned.error, DELETE_SIGN_IN_AGAIN_MESSAGE);
  assert.equal(storage.snapshot()["@zivr_server_auth_token"], "token");

  const offline = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "DELETE",
  }, {
    storage,
    fetch: async () => { throw new Error("network down"); },
  });
  assert.equal(offline.ok, false);
  if (!offline.ok) assert.equal(offline.status, 0);
  assert.equal(storage.snapshot()["@zivr_server_auth_token"], "token");
});

test("re-auth is required before the delete request is sent", async () => {
  let called = false;
  const storage = memoryStorage({ "@zivr_server_auth_token": "token" });
  const result = await performAccountDeletion({
    apiBase: "https://api.example/api",
    userId: "user-1",
    authToken: "token",
    confirmation: "please",
  }, {
    storage,
    fetch: async () => {
      called = true;
      return new Response(null, { status: 204 });
    },
  });
  assert.equal(called, false);
  assert.equal(result.ok, false);
  assert.equal(storage.snapshot()["@zivr_server_auth_token"], "token");
});

test("sign-out clearing removes the session without a server call", async () => {
  const storage = memoryStorage({
    "@zivr_server_auth_token": "token",
    "@zivr_chats": "[]",
    keep: "yes",
  });
  let secureDeleted = false;
  await clearStoredAccountData(storage, "user-1", {
    deleteItem: async () => { secureDeleted = true; },
  });
  assert.equal(secureDeleted, true);
  assert.deepEqual(storage.snapshot(), { keep: "yes" });
});
