type PricedItem = { quantity: number; unitPrice: number; discount: number };

const isAmount = (n: number) => Number.isSafeInteger(n) && n >= 0;

export function calculateOrderTotals<T extends PricedItem>(items: T[], discount: number, shippingFee: number) {
  if (!isAmount(discount) || !isAmount(shippingFee)) return null;
  const lines: (T & { lineTotal: number })[] = [];
  let subtotal = 0;
  for (const item of items) {
    if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0 ||
        !isAmount(item.unitPrice) || !isAmount(item.discount)) return null;
    const gross = item.quantity * item.unitPrice;
    if (!Number.isSafeInteger(gross)) return null;
    const lineTotal = Math.max(0, gross - item.discount);
    subtotal += lineTotal;
    if (!Number.isSafeInteger(subtotal)) return null;
    lines.push({ ...item, lineTotal });
  }
  const total = Math.max(0, subtotal - discount + shippingFee);
  return Number.isSafeInteger(total) ? { lines, subtotal, total } : null;
}

// Keep the normal numeric JSON format, even when a report is summed as bigint.
export function sumAmounts<T>(rows: T[], amount: (row: T) => number) {
  const total = rows.reduce((sum, row) => sum + BigInt(amount(row)), BigInt(0));
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : total.toString();
}
