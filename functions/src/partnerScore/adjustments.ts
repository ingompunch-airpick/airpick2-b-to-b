import * as admin from 'firebase-admin';

/**
 * 본사 점수 조정 (2026-12-17 대표 요청) — 본사가 업체별·월별로 점수를 더하거나 뺀다.
 * partnerScoreAdjustments/{YYYY-MM} 한 문서에 업체별로 { points, memo, by, at }.
 * 화면 규칙에는 없다(서버만 읽고 쓴다). 메모는 본사만 보고, 업체 화면에는 조정 점수만 나간다.
 */
export const ADJUSTMENT_COLLECTION = 'partnerScoreAdjustments';
/** 한 번에 더하거나 뺄 수 있는 범위 */
export const ADJUSTMENT_LIMIT = 50;

export type ScoreAdjustment = { points: number; memo: string; by: string; at: string };

/** 들어온 값 → 저장할 점수. 범위를 벗어나거나 숫자가 아니면 null */
export function normalizeAdjustmentPoints(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 10) / 10;
  if (Math.abs(rounded) > ADJUSTMENT_LIMIT) return null;
  return rounded;
}

export function adjustmentPointsMap(data: Record<string, unknown> | undefined): Record<string, number> {
  const companies = (data?.companies ?? {}) as Record<string, { points?: unknown }>;
  const out: Record<string, number> = {};
  for (const [id, row] of Object.entries(companies)) {
    const points = normalizeAdjustmentPoints(row?.points);
    if (points) out[id] = points;
  }
  return out;
}

export async function loadAdjustments(month: string): Promise<Record<string, ScoreAdjustment>> {
  const snap = await admin.firestore().collection(ADJUSTMENT_COLLECTION).doc(month).get();
  const companies = (snap.data()?.companies ?? {}) as Record<string, Partial<ScoreAdjustment>>;
  const out: Record<string, ScoreAdjustment> = {};
  for (const [id, row] of Object.entries(companies)) {
    const points = normalizeAdjustmentPoints(row?.points);
    if (!points) continue;
    out[id] = { points, memo: String(row?.memo ?? ''), by: String(row?.by ?? ''), at: String(row?.at ?? '') };
  }
  return out;
}

export async function loadAdjustmentPoints(month: string): Promise<Record<string, number>> {
  const snap = await admin.firestore().collection(ADJUSTMENT_COLLECTION).doc(month).get();
  return adjustmentPointsMap(snap.data());
}

/** 0점이면 조정을 지운다 */
export async function saveAdjustment(
  month: string,
  companyId: string,
  points: number,
  memo: string,
  by: string
): Promise<void> {
  const ref = admin.firestore().collection(ADJUSTMENT_COLLECTION).doc(month);
  const field = new admin.firestore.FieldPath('companies', companyId);
  if (!points) {
    await ref.set({ month }, { merge: true });
    await ref.update(field, admin.firestore.FieldValue.delete());
    return;
  }
  await ref.set({ month }, { merge: true });
  await ref.update(field, { points, memo: memo.slice(0, 200), by, at: new Date().toISOString() });
}
