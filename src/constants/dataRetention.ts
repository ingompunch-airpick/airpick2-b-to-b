/**
 * 예약 Firestore 문서 자동 삭제 여부 — 서버(functions/src/retention.ts)와 같게.
 * 출고 후 5년이 지나면 서버가 지운다 (점검 서-13, 12/17).
 */
export const PURGE_RESERVATION_DOCUMENTS = true;

/** 출고 후 예약 문서 보관 일수 — 5년(1,827일). 개인정보처리방침 제3조와 같다 */
export const RESERVATION_DATA_RETENTION_DAYS = 1827;

/** 출차 후 Storage 차량·스크래치 사진 보관 일수. 서버가 이 날이 지나면 파일을 지운다. */
export const PHOTO_STORAGE_RETENTION_DAYS = 10;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function addDaysToIso(base: Date | string, days: number): string {
  const ms = typeof base === 'string' ? new Date(base).getTime() : base.getTime();
  return new Date(ms + days * MS_PER_DAY).toISOString();
}

/** `YYYY-MM-DD HH:mm:ss` (KST) → Date */
export function parseKstDateTimeString(kst: string): Date {
  const trimmed = kst.trim();
  const isoLike = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  return new Date(`${isoLike}+09:00`);
}
