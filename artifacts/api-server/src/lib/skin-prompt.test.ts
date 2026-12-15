import assert from "node:assert/strict";
import test from "node:test";
import { SKIN_SYSTEM_PROMPT, skinCopyIsRestricted } from "./skin-prompt.ts";

test("the skin prompt refuses real people, teams, and trademarks", () => {
  const prompt = SKIN_SYSTEM_PROMPT;
  assert.match(prompt, /Refuse requests that name real people, including celebrities, athletes, and other public figures/);
  assert.match(prompt, /Refuse sports teams, leagues, logos, mascots, and other brands' trademarks or characters/);
  assert.match(prompt, /generic style or a color palette/);
  assert.match(prompt, /blue and gold basketball court/);
  assert.equal(prompt.includes("celebrity/athlete themes"), false);
  assert.equal(prompt.includes("athlete themes"), false);
  assert.equal(prompt.includes("For sports themes: use team colors"), false);
  assert.equal(prompt.includes("use their team colors"), false);
});

test("a generic palette name passes and a league or brand name does not", () => {
  assert.equal(skinCopyIsRestricted({
    name: "Blue and Gold Court",
    description: "A generic basketball-court palette.",
    tags: ["blue", "gold"],
  }), false);
  assert.equal(skinCopyIsRestricted({ name: "NBA Night", description: "League colors", tags: [] }), true);
  assert.equal(skinCopyIsRestricted({ name: "Court", description: "Inspired by Nike", tags: ["sport"] }), true);
  assert.equal(skinCopyIsRestricted({ name: "Mark™", description: "Plain colors", tags: [] }), true);
});
