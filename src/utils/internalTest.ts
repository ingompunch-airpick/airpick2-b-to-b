/**
 * 내부 테스트 예약 — 본사 현황·유입·정산 숫자에서 뺀다.
 * 기준 (하나라도 맞으면, 2026-12-17 대표 결정으로 두 가지만):
 * - 데모 업체(demo) 예약
 * - 본사가 등록한 내부 전화번호로 들어온 예약
 * 손님 브라우저가 붙이는 표시(?internal=1 → internalTest)와 이름·차량번호의 「테스트」는 보지 않는다.
 * 둘 다 업체나 손님이 마음대로 붙일 수 있어, 진짜 예약이 수수료에서 빠질 수 있었다.
 * (「테스트·잘못 등록」으로 취소한 예약은 취소라 원래 빠진다)
 */
import type { Reservation } from '../types';
import { normalizePhoneDigits } from './phone';

export type InternalTestReason = 'demo' | 'phone';

export function internalPhoneSet(phones: readonly string[] | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const p of phones || []) {
    const d = normalizePhoneDigits(p);
    if (d.length >= 10) out.add(d);
  }
  return out;
}

export function internalTestReason(
  r: Pick<Reservation, 'companyId' | 'phone'>,
  phones: Set<string>
): InternalTestReason | null {
  if (String(r.companyId || '').trim().toLowerCase() === 'demo') return 'demo';
  const phone = normalizePhoneDigits(r.phone);
  if (phone && phones.has(phone)) return 'phone';
  return null;
}

export function isInternalTestReservation(
  r: Parameters<typeof internalTestReason>[0],
  phones: Set<string>
): boolean {
  return internalTestReason(r, phones) !== null;
}
