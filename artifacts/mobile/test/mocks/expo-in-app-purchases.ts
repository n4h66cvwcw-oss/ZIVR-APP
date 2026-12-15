export const calls: string[] = [];

export async function connectAsync(): Promise<void> {
  calls.push("connectAsync");
}

export async function disconnectAsync(): Promise<void> {
  calls.push("disconnectAsync");
}

export async function getProductsAsync(): Promise<{ results: [] }> {
  calls.push("getProductsAsync");
  return { results: [] };
}

export function setPurchaseListener(): void {
  calls.push("setPurchaseListener");
}

export async function purchaseItemAsync(): Promise<void> {
  calls.push("purchaseItemAsync");
}

export async function finishTransactionAsync(): Promise<void> {
  calls.push("finishTransactionAsync");
}

export const IAPResponseCode = { OK: 0, USER_CANCELED: 1 };
