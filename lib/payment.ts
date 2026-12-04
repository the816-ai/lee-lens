export function settlesBalance(status: string) {
  const value = status.trim();
  return value === "Đã thanh toán" || value === "Hoàn thành";
}

export function paidForStatus(status: string, total: number, received: number) {
  return settlesBalance(status) ? Math.max(total, received) : received;
}

export function orderBalance(order: { status: string; total: number; paid: number }) {
  const paid = paidForStatus(order.status, order.total, order.paid);
  return { paid, debt: Math.max(0, order.total - paid) };
}
