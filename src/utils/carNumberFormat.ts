/**
 * 차량번호 형식 — 12가3456 · 123가4567 · 서울12가3456 (공백 무시).
 * 손님 사이트(airpick-b2c src/utils/carNumber.ts isLikelyCarNumber)와 같은 규칙 (점검 홈-19).
 * 오타로 현장에서 차를 못 찾는 것을 막는 용도라 과하게 막지 않는다.
 */
export function isLikelyCarNumber(raw: string): boolean {
  return /^[가-힣]{0,3}\d{2,3}[가-힣]\d{4}$/.test(String(raw || '').trim().replace(/\s+/g, ''));
}
