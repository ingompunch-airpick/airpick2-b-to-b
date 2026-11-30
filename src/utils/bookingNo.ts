/**
 * 손님용 예약번호 AP-MMDD-XXXX (B2C가 만들어 reservations.bookingNo 에 저장).
 * 0/O/1/I 는 쓰지 않는다 — airpick-b2c src/utils/bookingNo.ts 와 같은 규칙.
 */

export const BOOKING_NO_RE = /^AP-\d{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;

/** 공백·하이픈 빼고 대문자 — 「ap 1201 abcd」「AP1201ABCD」 모두 같은 값 */
export function compactBookingNo(raw: string | null | undefined): string {
  return String(raw || '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
}

/** 입력을 AP-MMDD-XXXX 로 맞춘다. 형식이 아니면 '' */
export function normalizeBookingNoInput(raw: string): string {
  const c = compactBookingNo(raw);
  const m = /^AP(\d{4})([0-9A-Z]{4})$/.exec(c);
  if (!m) return '';
  const no = `AP-${m[1]}-${m[2]}`;
  return BOOKING_NO_RE.test(no) ? no : '';
}

export function isBookingNoQuery(raw: string): boolean {
  return normalizeBookingNoInput(raw) !== '';
}

/**
 * 검색어가 이 예약번호를 가리키는지.
 * - 「AP」로 시작하면 앞부분 일치 (AP-1201, AP1201AB …)
 * - 「1201ABCD」처럼 AP 없이 8자리 전체
 * - 끝 4자리(글자가 하나 이상 섞인 것만 — 숫자 4개는 차량·전화 뒷자리와 겹친다)
 */
export function bookingNoMatches(bookingNo: string | null | undefined, keyword: string): boolean {
  const no = compactBookingNo(bookingNo);
  if (!no) return false;
  const q = compactBookingNo(keyword);
  if (q.length < 4) return false;
  if (q.startsWith('AP')) return no.startsWith(q);
  if (/^\d{4}[0-9A-Z]{4}$/.test(q)) return no.slice(2) === q;
  if (/^[0-9A-Z]{4}$/.test(q) && /[A-Z]/.test(q)) return no.slice(-4) === q;
  return false;
}

/** 화면 표시용: 형식 맞는 예약번호만 */
export function displayBookingNo(reservation: { bookingNo?: string | null }): string {
  const no = String(reservation.bookingNo || '').trim().toUpperCase();
  return BOOKING_NO_RE.test(no) ? no : '';
}
