export function settlesBalance(status: string) {
  return status === "Đã thanh toán" || status === "Hoàn thành";
}

export function paidForStatus(status: string, total: number, received: number) {
  return settlesBalance(status) ? Math.max(total, received) : received;
}
