import { timingSafeEqual } from 'crypto';

/** 이름은 첫 글자만 남긴다 (홍길동 → 홍**) */
export function maskPersonName(raw: unknown): string {
  const name = String(raw ?? '').trim();
  if (!name) return '';
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(1, name.length - 1))}`;
}

/** 전화번호는 앞 3자리와 끝 4자리만 남긴다 (010-1234-5678 → 010-****-5678) */
export function maskPhoneNumber(raw: unknown): string {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('82') && digits.length >= 11) digits = `0${digits.slice(2)}`;
  if (digits.length < 8) return '*'.repeat(digits.length);
  return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
}

const NAME_FIELDS = ['userName'] as const;
const PHONE_FIELDS = ['phone', 'userPhone'] as const;

/**
 * 조회 응답에 내보내는 칸 — 손님 사이트 예약 카드가 읽는 칸만 (2026-12-17 점검 손-4).
 * 업체·본사 메모(adminMemo), 결제 메모(paymentNotes), 제휴 파트너 몫, 접수 직원 이름 같은
 * 직원용 칸은 목록에 없으니 나가지 않는다. 손님 카드에 새 칸을 보여 주려면 여기에 더한다.
 */
const LOOKUP_FIELDS = [
  'bookingNo',
  'companyId',
  'companyName',
  'createdAt',
  'createdBy',
  'status',
  'userName',
  'phone',
  'carNumber',
  'carModel',
  'memberProvider',
  'departureDate',
  'departureTime',
  'departureTerminal',
  'departureAirline',
  'departureFlight',
  'arrivalDate',
  'arrivalTime',
  'arrivalTerminal',
  'arrivalAirline',
  'arrivalFlight',
  'destination',
  'customerNotes',
  'isIndoor',
  'faceToFace',
  'handoffType',
  'parkingProductId',
  'valetFee',
  'dropFee',
  'totalPrice',
  'listPrice',
  'paymentMethod',
  'affiliateCode',
  'affiliateCustomerDiscountWon',
  'signupCouponWon',
  'pointSpentWon',
  'pointSpendSettled',
  'reviewPointsWon',
  'parkingLocation',
  'parkingLocationUrl',
  'parkingLotId',
  'parkingSpace',
  'images',
  'checkInPhotos',
  'checkOutPhotos',
  'scratchPhotos',
  'checkedInAt',
  'checkedInBy',
  'checkedOutAt',
  'checkedOutBy',
  'hasInsurance',
  'insurance',
  'insuranceProvider',
  'insuranceLimit',
] as const;

/** 조회 응답용 — 손님 카드에 필요한 칸만 골라 이름·전화번호를 가린 사본 */
export function publicLookupReservation(
  data: Record<string, unknown>
): Record<string, unknown> {
  const clone: Record<string, unknown> = {};
  for (const field of LOOKUP_FIELDS) {
    if (data[field] !== undefined) clone[field] = data[field];
  }
  // 결제는 상태·금액만, 환불은 환불액만 (결제 번호·영수증 주소·사유는 내보내지 않는다)
  const payment = data.payment as { status?: unknown; amount?: unknown } | undefined;
  if (payment && typeof payment === 'object') {
    clone.payment = {
      ...(typeof payment.status === 'string' ? { status: payment.status } : {}),
      ...(typeof payment.amount === 'number' ? { amount: payment.amount } : {}),
    };
  }
  const refund = data.paymentRefund as { won?: unknown } | undefined;
  if (refund && typeof refund === 'object' && typeof refund.won === 'number') {
    clone.paymentRefund = { won: refund.won };
  }
  for (const field of NAME_FIELDS) {
    if (field in clone) clone[field] = maskPersonName(clone[field]);
  }
  for (const field of PHONE_FIELDS) {
    if (field in clone) clone[field] = maskPhoneNumber(clone[field]);
  }
  return clone;
}

/**
 * 에어픽 사이트(예약 조회·셀프 취소)에서 다룰 예약인지 (2026-12-17).
 * 에어픽에서 받은 예약만 — 업체 홈페이지(homepage)·직원 접수(b2b) 예약은 업체 손님이라 에어픽 사이트에 보이지 않는다.
 * 표시(createdBy)가 없는 옛 예약은 에어픽 손님이 못 찾는 일이 없게 그대로 둔다.
 */
export function isAirpickSiteReservation(data: Record<string, unknown> | undefined): boolean {
  const by = String(data?.createdBy ?? '').trim().toLowerCase();
  return by === '' || by === 'airpick-b2c';
}

/** 저장된 예약 비밀번호와 입력값을 타이밍 안전 비교 */
export function reservationPasswordMatches(
  stored: unknown,
  provided: string
): boolean {
  const a = Buffer.from(String(stored ?? '').trim());
  const b = Buffer.from(provided.trim());
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
