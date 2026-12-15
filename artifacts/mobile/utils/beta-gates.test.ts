import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CALLS_ENABLED } from "./call-features.ts";
import { LYRICS_ENABLED } from "./music-features.ts";
import { buildRegistrationOptions, canSubmitSignup } from "./registration.ts";

test("calls stay off in the beta", () => {
  assert.equal(CALLS_ENABLED, false);
});

test("call entry points and the fake timer are gated", () => {
  const files = [
    "app/chat/[id].tsx",
    "app/(tabs)/_layout.tsx",
    "app/(tabs)/contacts.tsx",
    "components/MessageBubble.tsx",
    "context/CallContext.tsx",
    "app/(tabs)/calls.tsx",
    "app/call-history.tsx",
    "app/call/[id].tsx",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(source, /CALLS_ENABLED/, file);
  }
  const calls = readFileSync(new URL("../context/CallContext.tsx", import.meta.url), "utf8");
  assert.match(calls, /if \(!CALLS_ENABLED \|\| activeCall\) return/);
  assert.match(calls, /if \(!CALLS_ENABLED\) return/);
});

test("lyrics stay off and are not fetched unless the flag is on", () => {
  assert.equal(LYRICS_ENABLED, false);
  const source = readFileSync(new URL("../components/MusicalMessageModal.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(!LYRICS_ENABLED \|\| !selectedTrack\)/);
  assert.match(source, /LYRICS_ENABLED && \(lyrics\.length/);
  assert.match(source, /Previews provided courtesy of Apple Music/);
  assert.match(source, /trackViewUrl/);
});

test("saved gradient names alias to the generic display names", () => {
  const source = readFileSync(new URL("../context/ProfileContext.tsx", import.meta.url), "utf8");
  assert.match(source, /"Crimson Tide": "Crimson Glow"/);
  assert.match(source, /"Emerald City": "Emerald Mist"/);
  assert.match(source, /name: "Crimson Glow"/);
  assert.match(source, /name: "Emerald Mist"/);
  assert.doesNotMatch(source, /name: "Crimson Tide"/);
  assert.doesNotMatch(source, /name: "Emerald City"/);
  assert.doesNotMatch(source, /blue and gold/i);
});

test("signup does not require a phone number", () => {
  assert.equal(canSubmitSignup(true), true);
  const options = buildRegistrationOptions({
    displayName: "Ada",
    ageConfirmed13Plus: true,
  });
  assert.equal(options.phone, undefined);
  assert.equal("phone" in options && options.phone === undefined, true);
});
