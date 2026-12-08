import type { PaymentMethod, Reservation } from '../types';

/** 수납 완료로 간주하는 값 (미납 뱃지 미표시) */
const PAID_METHODS: PaymentMethod[] = ['cash', 'account', 'card', 'prepaid', 'paid', 'online', 'points'];

/** 에어픽에서 온라인으로 결제(또는 포인트 전액)한 예약 — 현장 수납 대상 아님 */
export function isOnlinePaid(res: Pick<Reservation, 'payment'>): boolean {
  const s = res.payment?.status;
  return s === 'paid' || s === 'partial_refunded' || s === 'refunded';
}

/** 선택 안 함·미납·unpaid → 카드에 「미납」 표시 */
export function isReservationUnpaid(
  res: Pick<Reservation, 'paymentMethod'> & Partial<Pick<Reservation, 'payment'>>
): boolean {
  if (isOnlinePaid(res)) return false;
  const m = res.paymentMethod;
  if (!m || m === 'unpaid') return true;
  return !PAID_METHODS.includes(m);
}

export function paymentChoiceToMethod(choice: 'unpaid' | 'paid'): PaymentMethod {
  return choice === 'paid' ? 'paid' : 'unpaid';
}

export function reservationToPaymentChoice(
  res: Pick<Reservation, 'paymentMethod'>
): 'unpaid' | 'paid' {
  return isReservationUnpaid(res) ? 'unpaid' : 'paid';
}

/**
 * 현장 수납 값 — 미납 · 카드 · 계좌 · 현금 (저장 값). 화면은 미납/완납 두 개, 완납이면 수단 고름 (대표 결정 2026-12-08).
 * 'paid' 는 예전 「완납」(수단 기록 없음). 화면에서는 고를 수 없고, 있던 값만 보여 준다.
 */
export type PaymentPick = 'unpaid' | 'card' | 'account' | 'cash' | 'paid';

export const PAYMENT_PICK_OPTIONS: Array<{ id: Exclude<PaymentPick, 'paid'>; label: string }> = [
  { id: 'unpaid', label: '미납' },
  { id: 'card', label: '카드' },
  { id: 'account', label: '계좌' },
  { id: 'cash', label: '현금' },
];

export function reservationToPaymentPick(res: Pick<Reservation, 'paymentMethod'>): PaymentPick {
  if (isReservationUnpaid(res)) return 'unpaid';
  const m = res.paymentMethod;
  if (m === 'card' || m === 'account' || m === 'cash') return m;
  return 'paid';
}

/** 예약 카드 결제 칩 — 수단을 남겼으면 수단, 아니면 「완납」 */
export function paidChipLabel(method?: PaymentMethod | null): string {
  if (method === 'card') return '카드';
  if (method === 'account') return '계좌';
  if (method === 'cash') return '현금';
  return '완납';
}
