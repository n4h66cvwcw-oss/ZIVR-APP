import assert from "node:assert/strict";
import test from "node:test";
import { COIN_PURCHASES_ENABLED } from "./commerce-features.ts";
import { connectIAP, disconnectIAP, fetchProducts, purchaseZivCoinPackage, VIBECOIN_PACKAGES } from "./purchases.ts";
import { calls } from "../test/mocks/expo-in-app-purchases.ts";

test("coin purchases do not initialize or call IAP when the flag is off", async () => {
  assert.equal(COIN_PURCHASES_ENABLED, false);
  calls.length = 0;
  let awarded = 0;
  assert.equal(await connectIAP(), false);
  assert.deepEqual(await fetchProducts(), []);
  const result = await purchaseZivCoinPackage(VIBECOIN_PACKAGES[0], () => {
    awarded += 1;
  });
  await disconnectIAP();
  assert.equal(result.success, false);
  assert.equal(awarded, 0);
  assert.deepEqual(calls, []);
});
