import type { RegisterPrefill } from '../utils/partnerOnboarding';

/**
 * 「입점 신청 → 새 업체로 등록」에서 「주차 업체 → 등록·편집」 화면으로 넘기는 값.
 * 화면이 바뀌며 새로 그려지므로 메모리에 잠깐 둔다 (새로고침하면 사라짐 — 다시 누르면 됨).
 */
let pending: RegisterPrefill | null = null;

export function setRegisterPrefill(p: RegisterPrefill): void {
  pending = p;
}

export function peekRegisterPrefill(): RegisterPrefill | null {
  return pending;
}

export function clearRegisterPrefill(): void {
  pending = null;
}
