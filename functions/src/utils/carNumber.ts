/** 차량번호 저장·조회용 — 공백 제거 */
export function normalizeCarNumber(raw: string): string {
  return raw.trim().replace(/\s+/g, '');
}

/** 끝 숫자 4자리 — 조회 보조 키 (61소0272 → 0272) */
export function carNumberTail(raw: string): string | null {
  const digits = normalizeCarNumber(raw).replace(/\D/g, '');
  if (digits.length < 4) return null;
  return digits.slice(-4);
}

/** 손님 입력이 끝 4자리만인지 (공백 무시, 숫자만 4자) */
export function isCarNumberSuffixQuery(raw: string): boolean {
  return /^\d{4}$/.test(normalizeCarNumber(raw));
}

/** 조회 시 carNumber 필드 매칭 후보 (원문 + 공백제거) */
export function carNumberLookupNeedles(raw: string): string[] {
  const trimmed = raw.trim();
  const compact = normalizeCarNumber(raw);
  return [...new Set([trimmed, compact].filter(Boolean))];
}

/**
 * 후기 공개용 차량번호 — 실제 차라는 건 보이되 누군지는 알 수 없게 (대표 결정 2026-11-29).
 * 앞자리 첫 글자와 한글만 남긴다. 이미 가린 값(211나69**)에 다시 써도 같은 결과.
 * 예: 211나6912 → 2**나****, 서울12가3456 → 서***가****
 */
export function publicCarMask(raw: string): string {
  const t = normalizeCarNumber(String(raw || ''));
  if (!t) return '';
  const m = t.match(/^(.*)([가-힣])([0-9*]*)$/);
  if (!m || !m[1]) return t.length <= 1 ? '*' : `${t[0]}${'*'.repeat(Math.min(t.length - 1, 7))}`;
  const [, front, hangul, back] = m;
  return `${front[0]}${'*'.repeat(front.length - 1)}${hangul}${'*'.repeat(Math.max(back.length, 4))}`;
}

/** 후기 저장용 — 공개 화면과 같은 모양으로 저장한다 */
export function maskCarNumber(raw: string): string {
  return publicCarMask(raw);
}
