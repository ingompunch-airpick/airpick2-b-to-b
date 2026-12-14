/**
 * 예약 저장 트리거(onReservationSync)가 스스로 남기는 「기록용 칸」.
 *
 * 트리거·알림톡·시트·항공편 작업이 예약 문서에 표시만 붙여도 트리거가 다시 실행된다.
 * 바뀐 칸이 전부 이 목록 안이면 손님·업체가 볼 내용은 그대로라서
 * 자리 집계·알림톡·시트·업체 푸시를 다시 돌릴 필요가 없다 → 바로 끝낸다 (2026-12-15).
 *
 * 넣지 않은 칸:
 * - sheetsSyncKickAt: 시트 동기화가 막혔을 때 일부러 트리거를 다시 깨우는 칸이라 빼면 안 된다.
 * - alimtalkFailCount: 알림톡이 실패하면 이 칸이 오르고, 그 재실행에서 한 번 다시 보낸다(재발송 1회). 빼면 재발송이 안 된다.
 * - updatedAt·updatedBy: 화면이 저장할 때 같이 바뀌는 칸. 이것만 바뀐 경우도 기존처럼 처리한다.
 * - payment·memberProvider·status·날짜 등: 실제 예약 내용.
 */
const SERVER_BOOKKEEPING_FIELDS = new Set<string>([
  'reservationPassword', // 지우기만 (비밀번호를 비밀 저장소로 옮긴 뒤)
  'receiptLinkCode',
  'acceptedAt',
  'alimtalkSent', // 발송 예약(claimAt)·성공 기록. 실패 기록은 alimtalkFailCount 가 같이 바뀌어 아래에서 걸러진다
  'sheetsArchive',
  'sheetsSyncInProgress',
  'sheetsSyncPending',
  'sheetsSyncPendingAt',
  'priceCheck',
  'userIdLocked',
  'flightTracking',
]);

type Doc = Record<string, unknown> | undefined;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 맨 위 칸 기준으로 바뀐 칸 이름 (추가·삭제·값 변경) */
export function changedTopLevelKeys(before: Doc, after: Doc): string[] {
  const b = before || {};
  const a = after || {};
  const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
  return [...keys].filter((k) => !(k in a) || !(k in b) || !same(a[k], b[k])).sort();
}

/**
 * 기록용 칸만 바뀐 수정인지. 새 예약·삭제는 항상 false.
 * 비밀번호는 「지운 경우」만 기록용으로 본다 — 새로 들어오면 옮기는 작업이 필요하다.
 */
export function isServerBookkeepingOnlyChange(before: Doc, after: Doc): boolean {
  if (!before || !after) return false;
  const keys = changedTopLevelKeys(before, after);
  if (keys.length === 0) return true;
  if (!keys.every((k) => SERVER_BOOKKEEPING_FIELDS.has(k))) return false;
  if (keys.includes('reservationPassword') && 'reservationPassword' in after) return false;
  return true;
}
