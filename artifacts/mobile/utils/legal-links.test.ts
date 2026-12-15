import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ACCOUNT_AGREEMENT, LEGAL_PAGE_URLS } from "./legal-links.ts";
import { CHILD_ACCOUNTS_ENABLED } from "./child-accounts.ts";
import { accountPolicyMessage, isAccountPolicyCode } from "./account-policy.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

test("terms and privacy share one config constant", () => {
  assert.equal(ACCOUNT_AGREEMENT, "By creating an account you agree to the Terms and Privacy Policy");
  assert.deepEqual(LEGAL_PAGE_URLS, {
    terms: "https://zivrapp.com/terms",
    privacy: "https://zivrapp.com/privacy",
  });
});

test("onboarding shows the 13+ checkbox, the agreement, and the config links", () => {
  const source = fs.readFileSync(path.join(ROOT, "app/onboarding.tsx"), "utf8");
  assert.match(source, /I'm 13 or older/);
  assert.match(source, /ACCOUNT_AGREEMENT/);
  assert.match(source, /LEGAL_PAGE_URLS\.terms/);
  assert.match(source, /LEGAL_PAGE_URLS\.privacy/);
  assert.match(source, /openBrowserAsync/);
  assert.match(source, /accessibilityRole="checkbox"/);
  assert.match(source, /accessibilityRole="link"/);
  assert.equal(source.includes("https://zivrapp.com/terms"), false);
  assert.equal(source.includes("https://zivrapp.com/privacy"), false);
});

test("child creation stays behind the single flag", () => {
  assert.equal(CHILD_ACCOUNTS_ENABLED, false);
  const profile = fs.readFileSync(path.join(ROOT, "app/profile.tsx"), "utf8");
  const dashboard = fs.readFileSync(path.join(ROOT, "app/parental-dashboard.tsx"), "utf8");
  assert.match(profile, /CHILD_ACCOUNTS_ENABLED && isParentMode/);
  assert.match(dashboard, /CHILD_ACCOUNTS_ENABLED && \(/);
});

test("frozen and disabled account responses are terminal plain messages", () => {
  assert.equal(accountPolicyMessage("ACCOUNT_FROZEN"), "This account is frozen.");
  assert.equal(accountPolicyMessage("CHILD_ACCOUNTS_DISABLED"), "Child accounts are turned off.");
  assert.equal(accountPolicyMessage("AGE_CONFIRMATION_REQUIRED"), null);
  assert.equal(isAccountPolicyCode("ACCOUNT_FROZEN"), true);
  assert.equal(isAccountPolicyCode("user_block"), false);
});
