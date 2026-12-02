/**
 * 업체·본사가 결제 완료 예약을 취소할 때 손님에게 돌려줄 비율 — 서버(functions/src/payments/refundPolicy.ts)와 같게.
 * 손님 요청 취소만 손님 직접 취소 규정(24시간 전 100% · 맡기기 전 50% · 맡기는 시각 지나면 0),
 * 업체 사정·결항·테스트 정리 등 나머지는 전액.
 */
export function staffCancelRefundRatio(
  cancelledBy: unknown,
  departureDate: unknown,
  departureTime: unknown,
  at: Date = new Date()
): number {
  if (cancelledBy !== 'customer_request') return 1;
  const date = String(departureDate ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 1;
  const rawTime = String(departureTime ?? '').trim();
  const time = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '00:00';
  const checkIn = new Date(`${date}T${time}:00+09:00`).getTime();
  if (!Number.isFinite(checkIn)) return 1;
  const t = at.getTime();
  if (t <= checkIn - 24 * 60 * 60 * 1000) return 1;
  if (t < checkIn) return 0.5;
  return 0;
}

/** 취소 확인 창 문구 */
export function staffCancelRefundMessage(amount: number, ratio: number): string {
  const won = Math.floor(Math.max(0, amount) * ratio);
  if (ratio >= 1) return `에어픽에서 결제한 예약입니다.\n취소하면 손님에게 ${amount.toLocaleString()}원이 전액 환불됩니다.`;
  if (won > 0) {
    return `에어픽에서 결제한 예약입니다.\n손님 요청 취소라 환불 규정대로 ${won.toLocaleString()}원(${Math.round(ratio * 100)}%)만 환불됩니다.`;
  }
  return '에어픽에서 결제한 예약입니다.\n손님 요청 취소이고 맡기는 시각이 지나 환불되지 않습니다.';
}
