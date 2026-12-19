import * as admin from 'firebase-admin';

/**
 * 이달 추천순 직접 정하기 (2026-12-19 대표 요청) — 본사가 그 달 업체별 노출 값(가중치)을 직접 넣는다.
 *
 * - partnerExposureOverrides/{YYYY-MM} 한 문서에 업체별 { weight, memo, by, at }. 화면 규칙에는 없다(서버만 읽고 쓴다).
 * - 자동 값 = partnerExposure/{YYYY-MM} (지난달 운영 점수로 정한 값). 직접 값이 있으면 그 업체만 덮어서
 *   partnerExposure/current 를 다시 쓴다. 손님 사이트는 current 의 weights 만 읽는다.
 * - 그 달에만 쓴다. 다음 달 1일 확정 때 새 달에는 직접 값이 없으니 자동 값으로 돌아간다.
 * - 이유(memo)는 본사만 본다. current(공개 문서)에는 이유를 넣지 않는다.
 */
export const OVERRIDE_COLLECTION = 'partnerExposureOverrides';
export const EXPOSURE_COLLECTION = 'partnerExposure';
/** 넣을 수 있는 가장 큰 값 (자동 값의 1등과 같은 5) */
export const OVERRIDE_MAX = 5;

export type ExposureOverride = { weight: number; memo: string; by: string; at: string };

export type ExposureState = {
  month: string;
  /** 운영 점수로 정한 값 */
  autoWeights: Record<string, number>;
  /** 본사가 직접 넣은 값 (이유 포함, 본사만) */
  overrides: Record<string, ExposureOverride>;
  /** 손님 사이트가 쓰는 값 = 자동 값 위에 직접 값 */
  weights: Record<string, number>;
};

/** 0~5, 0.5 단위만. 그 밖이면 null */
export function normalizeOverrideWeight(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0 || n > OVERRIDE_MAX) return null;
  const half = Math.round(n * 2) / 2;
  if (Math.abs(half - n) > 1e-9) return null;
  return half;
}

/** 저장된 문서 → 업체별 직접 값 (이상한 값은 버린다) */
export function overridesFromDoc(data: Record<string, unknown> | undefined): Record<string, ExposureOverride> {
  const companies = (data?.companies ?? {}) as Record<string, Partial<ExposureOverride>>;
  const out: Record<string, ExposureOverride> = {};
  for (const [id, row] of Object.entries(companies)) {
    const weight = normalizeOverrideWeight(row?.weight);
    if (weight === null) continue;
    out[id] = { weight, memo: String(row?.memo ?? ''), by: String(row?.by ?? ''), at: String(row?.at ?? '') };
  }
  return out;
}

/** 자동 값 문서의 weights → 숫자만 */
export function weightsFromDoc(data: Record<string, unknown> | undefined): Record<string, number> {
  const raw = (data?.weights ?? {}) as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const [id, value] of Object.entries(raw)) {
    const w = Number(value);
    if (Number.isFinite(w) && w >= 0) out[id] = w;
  }
  return out;
}

/** 자동 값 위에 직접 값을 덮는다 */
export function mergeExposureWeights(
  autoWeights: Record<string, number>,
  overrides: Record<string, Pick<ExposureOverride, 'weight'>>
): Record<string, number> {
  const out: Record<string, number> = { ...autoWeights };
  for (const [id, row] of Object.entries(overrides)) out[id] = row.weight;
  return out;
}

function db() {
  return admin.firestore();
}

export async function loadExposureState(month: string): Promise<ExposureState & { autoDoc: Record<string, unknown> | null }> {
  const [autoSnap, overrideSnap] = await Promise.all([
    db().collection(EXPOSURE_COLLECTION).doc(month).get(),
    db().collection(OVERRIDE_COLLECTION).doc(month).get(),
  ]);
  const autoDoc = autoSnap.exists ? (autoSnap.data() as Record<string, unknown>) : null;
  const autoWeights = weightsFromDoc(autoDoc ?? undefined);
  const overrides = overridesFromDoc(overrideSnap.data());
  return { month, autoWeights, overrides, weights: mergeExposureWeights(autoWeights, overrides), autoDoc };
}

/** null 이면 그 업체 직접 값을 지운다 */
export async function saveOverride(
  month: string,
  companyId: string,
  weight: number | null,
  memo: string,
  by: string
): Promise<void> {
  const ref = db().collection(OVERRIDE_COLLECTION).doc(month);
  const field = new admin.firestore.FieldPath('companies', companyId);
  if (weight === null) {
    await ref.set({ month }, { merge: true });
    await ref.update(field, admin.firestore.FieldValue.delete());
    return;
  }
  await ref.set({ month }, { merge: true });
  await ref.update(field, { weight, memo, by, at: new Date().toISOString() });
}

/**
 * 그 달 값을 손님 사이트(current)에 낸다. 자동 값 문서가 없으면(확정 전) 직접 값만 쓰고,
 * 나머지 업체는 손님 사이트에서 1로 본다.
 */
export async function publishCurrentExposure(month: string): Promise<ExposureState> {
  const state = await loadExposureState(month);
  const base = state.autoDoc ?? { judgedMonth: null, badgeCompanyId: null, confirmedAt: null };
  await db()
    .collection(EXPOSURE_COLLECTION)
    .doc('current')
    .set({
      ...base,
      appliesMonth: month,
      weights: state.weights,
      autoWeights: state.autoWeights,
      overrideCompanyIds: Object.keys(state.overrides).sort(),
      publishedAt: new Date().toISOString(),
    });
  return { month, autoWeights: state.autoWeights, overrides: state.overrides, weights: state.weights };
}
