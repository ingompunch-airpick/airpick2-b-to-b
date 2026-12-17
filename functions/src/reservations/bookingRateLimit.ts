import * as admin from 'firebase-admin';
import { createHash } from 'crypto';
import { normalizePhoneDigits } from '../utils/phone';

/**
 * 예약 만들기 상한 (2026-12-17 대표 결정 — 손님이 느끼지 못하는 선).
 *
 * 로그인 없이 누구나 부를 수 있는 두 창구(에어픽 사이트·업체 홈페이지)만 센다. 직원 접수는 세지 않는다.
 * 실제로 예약이 만들어질 때만 센다 — 같은 요청을 다시 보낸 것, 마감·만차로 막힌 것은 세지 않는다.
 *
 * - 같은 손님 계정(익명 포함): 1시간에 6건
 * - 같은 연락처: 1시간에 6건 (모르는 번호로 알림톡을 잔뜩 보내는 것 막기)
 * - 같은 업체: 10분에 20건 (봇이 한 업체 자리를 한꺼번에 채우는 것 막기)
 *
 * 숫자는 오늘 예약량(한 달 1,700대 안팎)보다 넉넉하게 잡았다. 한 가족이 차 여러 대를 맡겨도 걸리지 않는다.
 * 익명 계정을 새로 만드는 것은 Firebase 로그인 쪽 가입 한도(같은 곳에서 시간당)로 따로 막힌다.
 */
export const BOOKING_RATE_COLLECTION = 'bookingRateLimits';

const MIN = 60 * 1000;

export type BookingRateScope = 'uid' | 'phone' | 'company';

export const BOOKING_RATE_POLICY: Record<BookingRateScope, { max: number; windowMs: number }> = {
  uid: { max: 6, windowMs: 60 * MIN },
  phone: { max: 6, windowMs: 60 * MIN },
  company: { max: 20, windowMs: 10 * MIN },
};

export type BookingRateDoc = { count?: number; windowStartMs?: number };

/** 이번 예약을 센 뒤의 값. 이미 상한이면 null (예약을 만들지 않는다) */
export function nextBookingRate(
  scope: BookingRateScope,
  data: BookingRateDoc | undefined,
  now: number
): { count: number; windowStartMs: number } | null {
  const policy = BOOKING_RATE_POLICY[scope];
  const start = Number(data?.windowStartMs) || 0;
  const fresh = !start || now - start >= policy.windowMs;
  const count = fresh ? 0 : Math.max(0, Math.floor(Number(data?.count) || 0));
  if (count >= policy.max) return null;
  return { count: count + 1, windowStartMs: fresh ? now : start };
}

export type BookingRateKey = { scope: BookingRateScope; key: string };

export function bookingRateKeys(input: { uid: string; phone: unknown; companyId: string }): BookingRateKey[] {
  const keys: BookingRateKey[] = [];
  if (input.uid) keys.push({ scope: 'uid', key: input.uid });
  const digits = normalizePhoneDigits(input.phone);
  if (digits.length >= 10) keys.push({ scope: 'phone', key: digits });
  if (input.companyId) keys.push({ scope: 'company', key: input.companyId });
  return keys;
}

export function bookingRateRef(k: BookingRateKey): FirebaseFirestore.DocumentReference {
  // 연락처 원문은 남기지 않는다
  const digest = createHash('sha256').update(`${k.scope}|${k.key}`).digest('hex').slice(0, 40);
  return admin.firestore().collection(BOOKING_RATE_COLLECTION).doc(`${k.scope}_${digest}`);
}

export function bookingRateDoc(
  scope: BookingRateScope,
  next: { count: number; windowStartMs: number }
): Record<string, unknown> {
  return {
    count: next.count,
    windowStartMs: next.windowStartMs,
    // Firestore TTL 정책을 켜면 이 시각 뒤에 지워진다 (선택)
    expireAt: admin.firestore.Timestamp.fromMillis(next.windowStartMs + BOOKING_RATE_POLICY[scope].windowMs + 60 * MIN),
  };
}
