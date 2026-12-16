import { timingSafeEqual } from 'crypto';

/** 클라이언트에 절대 내려보내지 않는 필드 */
const SENSITIVE_FIELDS = [
  'reservationPassword',
  'receiptToken',
  'userId',
  'notifyOnCreate',
  'kakaoSentAt',
  'kakaoTemplateCode',
  'kakaoSendStatus',
  'kakaoSendError',
] as const;

/** 예약 문서에서 민감 필드를 제거한 사본 반환 */
export function sanitizeReservation(
  data: Record<string, unknown>
): Record<string, unknown> {
  const clone: Record<string, unknown> = { ...data };
  for (const field of SENSITIVE_FIELDS) {
    delete clone[field];
  }
  return clone;
}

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

/** 조회 응답용 — 민감 필드를 지우고 이름·전화번호를 가린 사본 */
export function publicLookupReservation(
  data: Record<string, unknown>
): Record<string, unknown> {
  const clone = sanitizeReservation(data);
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
