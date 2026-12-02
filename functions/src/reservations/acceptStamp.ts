import * as admin from 'firebase-admin';

/**
 * 새 예약이 마감·대수 한도 검사를 통과했다는 표시 (손님 사이트용).
 * 손님 화면은 접수 직후 이 값이 붙는지(통과) · 문서가 사라지는지(마감으로 거절) 보고
 * 「완료」를 보여 준다. 예전엔 완료를 본 뒤 서버가 지워 손님이 모르는 일이 있었다.
 */
const FIELD = 'acceptedAt';

export async function stampAccepted(
  reservationId: string,
  data: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (typeof data[FIELD] === 'string' && data[FIELD]) return data;
  const at = new Date().toISOString();
  await admin.firestore().doc(`reservations/${reservationId}`).update({ [FIELD]: at });
  return { ...data, [FIELD]: at };
}

/** 표시만 붙인 변경 — 시트·알림 재실행 없이 넘긴다 */
export function isAcceptedStampOnlyChange(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined
): boolean {
  if (!before || !after) return false;
  if (FIELD in before) return false;
  if (!(FIELD in after)) return false;
  const beforeKeys = Object.keys(before).sort();
  const afterKeys = Object.keys(after)
    .filter((k) => k !== FIELD)
    .sort();
  if (beforeKeys.join('\u0000') !== afterKeys.join('\u0000')) return false;
  return afterKeys.every((key) => JSON.stringify(after[key]) === JSON.stringify(before[key]));
}
