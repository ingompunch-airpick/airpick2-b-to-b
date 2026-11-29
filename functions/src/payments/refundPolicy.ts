import { FULL_REFUND_HOURS, LATE_REFUND_RATIO } from './config';

/** 맡기는 시간(KST) */
export function parseKstCheckIn(departureDate: unknown, departureTime: unknown): Date | null {
  const date = String(departureDate ?? '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const rawTime = String(departureTime ?? '').trim();
  const time = /^\d{2}:\d{2}$/.test(rawTime) ? rawTime : '00:00';
  const dt = new Date(`${date}T${time}:00+09:00`);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/** 손님 취소 환불 비율 — 24시간 전 100%, 맡기기 전 50%, 그 뒤 null(셀프 취소 불가) */
export function customerRefundRatio(checkIn: Date, at = new Date()): number | null {
  const t = at.getTime();
  if (t <= checkIn.getTime() - FULL_REFUND_HOURS * 60 * 60 * 1000) return 1;
  if (t < checkIn.getTime()) return LATE_REFUND_RATIO;
  return null;
}

/**
 * 업체·본사가 결제 완료 예약을 취소할 때 돌려줄 비율.
 * 손님 요청은 손님 직접 취소와 같은 규정 — 업체가 취소를 누른 시각 기준
 * (24시간 전 100% · 맡기기 전 50% · 맡기는 시각이 지나면 0). 대표 결정 2026-11-29.
 * 업체 사정·출국편 결항·결제 늦어 마감 등 나머지는 전액.
 */
export function staffCancelRefundRatio(
  cancelledBy: unknown,
  departureDate: unknown,
  departureTime: unknown,
  at = new Date()
): number {
  if (cancelledBy !== 'customer_request') return 1;
  const checkIn = parseKstCheckIn(departureDate, departureTime);
  if (!checkIn) return 1;
  return customerRefundRatio(checkIn, at) ?? 0;
}
