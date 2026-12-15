import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRecoveredAccountUpdate,
  buildRegistrationOptions,
  canSubmitSignup,
} from "./registration.ts";

test("onboarding registration keeps a pre-set primary language", () => {
  const request = buildRegistrationOptions({
    displayName: "Maria",
    primaryLanguage: "es",
  });

  assert.equal(request.preferredLanguage, "es");
});

test("onboarding leaves an undefined language for the server default", () => {
  const request = buildRegistrationOptions({
    displayName: "Alex",
    primaryLanguage: undefined,
  });

  assert.equal(request.preferredLanguage, undefined);
});

test("signup stays blocked until the 13+ box is checked, then sends that field", () => {
  assert.equal(canSubmitSignup(false), false);
  assert.equal(canSubmitSignup(true), true);
  const blocked = buildRegistrationOptions({ displayName: "Alex", ageConfirmed13Plus: false });
  assert.equal("ageConfirmed13Plus" in blocked, false);
  const request = buildRegistrationOptions({ displayName: "Alex", ageConfirmed13Plus: true });
  assert.equal(request.ageConfirmed13Plus, true);
});

test("recovered accounts do not overwrite their server language when local storage is empty", () => {
  const update = buildRecoveredAccountUpdate(
    buildRegistrationOptions({
      displayName: "Alex",
      primaryLanguage: undefined,
    }),
  );

  assert.equal("preferredLanguage" in update, false);
});