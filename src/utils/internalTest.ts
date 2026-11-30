/**
 * 내부 테스트 예약 — 본사 현황·유입·정산 숫자에서 뺀다.
 * 기준 (하나라도 맞으면):
 * - 에어픽 사이트를 내부 기기(?internal=1)에서 예약 → internalTest: true
 * - 데모 업체(demo) 예약
 * - 본사가 등록한 내부 전화번호로 들어온 예약
 * - 고객명·차량번호에 「테스트」「test」
 * (「테스트·잘못 등록」으로 취소한 예약은 취소라 원래 빠진다)
 */
import type { Reservation } from '../types';
import { normalizePhoneDigits } from './phone';

export type InternalTestReason = 'flag' | 'demo' | 'phone' | 'name';

const TEST_WORD_RE = /테스트|test/i;

export function internalPhoneSet(phones: readonly string[] | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const p of phones || []) {
    const d = normalizePhoneDigits(p);
    if (d.length >= 10) out.add(d);
  }
  return out;
}

export function internalTestReason(
  r: Pick<Reservation, 'companyId' | 'phone' | 'userName' | 'carNumber'> & { internalTest?: unknown },
  phones: Set<string>
): InternalTestReason | null {
  if (r.internalTest === true) return 'flag';
  if (String(r.companyId || '').trim().toLowerCase() === 'demo') return 'demo';
  const phone = normalizePhoneDigits(r.phone);
  if (phone && phones.has(phone)) return 'phone';
  if (TEST_WORD_RE.test(r.userName || '') || TEST_WORD_RE.test(r.carNumber || '')) return 'name';
  return null;
}

export function isInternalTestReservation(
  r: Parameters<typeof internalTestReason>[0],
  phones: Set<string>
): boolean {
  return internalTestReason(r, phones) !== null;
}
