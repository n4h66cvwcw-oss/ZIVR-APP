import assert from "node:assert/strict";
import test from "node:test";
import {
  consumeUserLookup,
  createUserLookupLimiters,
  isPhoneLookupAttempt,
  lookupClientIp,
  presentLookupUser,
  userLookupLimitConfigFromEnv,
  type LookupRow,
} from "./user-lookup.ts";

const FIXTURE_CHILD = "fixture-child";
const FIXTURE_PARENT = "fixture-parent";
const FIXTURE_STANDARD = "fixture-standard";

function row(overrides: Partial<LookupRow> = {}): LookupRow {
  return {
    id: FIXTURE_STANDARD,
    displayName: "Fixture Standard",
    username: "fixture_standard",
    phone: "+15555550100",
    avatar: null,
    statusMessage: "hello",
    preferredLanguage: "en",
    isOnline: true,
    lastSeen: 1_700_000_000_000,
    accountType: "standard",
    ...overrides,
  };
}

test("defaults stay in force when lookup limit env is unset or invalid", () => {
  assert.deepEqual(userLookupLimitConfigFromEnv({}), {
    windowMs: 60_000,
    anonIp: 30,
    ip: 600,
    user: 120,
    phoneWindowMs: 60_000,
    phoneAnonIp: 5,
    phoneIp: 5,
    phoneUser: 5,
  });
  const invalid = userLookupLimitConfigFromEnv({
    USER_LOOKUP_USER_LIMIT: "0",
    USER_LOOKUP_WINDOW_MS: "nope",
    USER_LOOKUP_PHONE_USER_LIMIT: "-3",
  });
  assert.equal(invalid.user, 120);
  assert.equal(invalid.windowMs, 60_000);
  assert.equal(invalid.phoneUser, 5);
});

test("another caller does not receive phone, account type, or presence", () => {
  const presented = presentLookupUser(row(), FIXTURE_PARENT);
  assert.equal("phone" in presented, false);
  assert.equal("accountType" in presented, false);
  assert.equal("isOnline" in presented, false);
  assert.equal("lastSeen" in presented, false);
  assert.equal(presented.displayName, "Fixture Standard");
  assert.equal(presented.username, "fixture_standard");
});

test("a child account's presence is returned only to that child", () => {
  const child = row({
    id: FIXTURE_CHILD,
    displayName: "Fixture Child",
    username: "fixture_child",
    phone: "+15555550101",
    accountType: "child",
    isOnline: true,
    lastSeen: 1_700_000_000_123,
  });
  const asParent = presentLookupUser(child, FIXTURE_PARENT);
  assert.equal("isOnline" in asParent, false);
  assert.equal("lastSeen" in asParent, false);
  assert.equal("phone" in asParent, false);
  assert.equal("accountType" in asParent, false);

  const asSelf = presentLookupUser(child, FIXTURE_CHILD);
  assert.equal(asSelf.phone, "+15555550101");
  assert.equal(asSelf.accountType, "child");
  assert.equal(asSelf.isOnline, true);
  assert.equal(asSelf.lastSeen, 1_700_000_000_123);
});

test("the signed-in user still receives their own full record", () => {
  const self = presentLookupUser(row(), FIXTURE_STANDARD);
  assert.equal(self.phone, "+15555550100");
  assert.equal(self.accountType, "standard");
  assert.equal(self.isOnline, true);
  assert.equal(self.lastSeen, 1_700_000_000_000);
});

test("phone attempts are exact non-empty values only", () => {
  assert.equal(isPhoneLookupAttempt(" +15555550100 "), true);
  assert.equal(isPhoneLookupAttempt("555"), true);
  assert.equal(isPhoneLookupAttempt("   "), false);
  assert.equal(isPhoneLookupAttempt(""), false);
  assert.equal(isPhoneLookupAttempt(undefined), false);
  assert.equal(isPhoneLookupAttempt(["", " +15555550102 "]), true);
});

test("lookup rate limits are per IP and per user, and phone is tighter", () => {
  let now = 1_000_000;
  const limiters = createUserLookupLimiters({
    windowMs: 60_000,
    anonIp: 2,
    ip: 10,
    user: 3,
    phoneWindowMs: 60_000,
    phoneAnonIp: 1,
    phoneIp: 1,
    phoneUser: 1,
  }, () => now);

  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.10", userId: null, phone: false }).ok, true);
  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.10", userId: null, phone: false }).ok, true);
  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.10", userId: null, phone: false }).ok, false);
  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.11", userId: null, phone: false }).ok, true);

  const caller = "fixture-caller";
  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.20", userId: caller, phone: true }).ok, true);
  const blocked = consumeUserLookup(limiters, { ip: "203.0.113.20", userId: caller, phone: true });
  assert.equal(blocked.ok, false);
  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.20", userId: caller, phone: false }).ok, true);

  now += 60_001;
  assert.equal(consumeUserLookup(limiters, { ip: "203.0.113.20", userId: caller, phone: true }).ok, true);
});

test("the observed client address is the last forwarded hop", () => {
  const req = {
    header(name: string) {
      return name === "x-forwarded-for" ? "198.51.100.9, 203.0.113.50" : undefined;
    },
    ip: "10.0.0.1",
  };
  assert.equal(lookupClientIp(req), "203.0.113.50");
  assert.equal(lookupClientIp({ header: () => undefined, ip: "127.0.0.1" }), "127.0.0.1");
});
