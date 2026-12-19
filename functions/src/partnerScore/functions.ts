import { onSchedule } from 'firebase-functions/v2/scheduler';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { assertPlatformAdmin } from '../admin/assertPlatformAdmin';
import { kstYmd, shiftMonth } from './compute';
import { SCORE_START_MONTH, computeAndStoreMonth, runDailyPartnerScores } from './run';
import { ADJUSTMENT_LIMIT, loadAdjustments, normalizeAdjustmentPoints, saveAdjustment } from './adjustments';
import {
  OVERRIDE_MAX,
  loadExposureState,
  normalizeOverrideWeight,
  publishCurrentExposure,
  saveOverride,
} from './exposureOverride';

/**
 * 매일 13:07 KST — 이번 달 운영 점수 갱신. 매달 1일엔 지난달 순위를 확정하고
 * 손님 추천순 가중치(partnerExposure)를 낸다. 1일 정오 출고 마감이 지난 뒤라 13시.
 */
export const updatePartnerScoresDaily = onSchedule(
  {
    schedule: '7 13 * * *',
    timeZone: 'Asia/Seoul',
    region: 'asia-northeast3',
    memory: '512MiB',
    timeoutSeconds: 300,
    maxInstances: 1,
    retryCount: 1,
  },
  async () => {
    const result = await runDailyPartnerScores();
    console.log('[partnerScores]', JSON.stringify(result));
  }
);

/** 본사 「지금 다시 계산」 — 이번 달은 진행 중으로, 지난달은 확정으로 다시 계산한다. */
export const recomputePartnerScores = onCall(
  {
    region: 'asia-northeast3',
    memory: '512MiB',
    timeoutSeconds: 300,
    maxInstances: 2,
  },
  async (request) => {
    const admin = assertPlatformAdmin(request);
    const current = kstYmd(Date.now()).slice(0, 7);
    const raw = String((request.data as { month?: unknown } | null)?.month ?? '').trim();
    const month = raw || current;
    if (!/^\d{4}-\d{2}$/.test(month) || month < SCORE_START_MONTH || month > current) {
      throw new HttpsError('invalid-argument', `${SCORE_START_MONTH}부터 이번 달까지만 계산할 수 있습니다.`);
    }
    return computeAndStoreMonth(month, { final: month < current, by: admin.email });
  }
);

/**
 * 본사 점수 조정 (2026-12-17) — 본사만.
 * { month } → 그달 조정 목록(메모 포함) · { month, companyId, points, memo } → 저장하고 그달 점수를 다시 계산
 */
export const partnerScoreAdjustment = onCall(
  {
    region: 'asia-northeast3',
    memory: '512MiB',
    timeoutSeconds: 300,
    maxInstances: 2,
  },
  async (request) => {
    const admin = assertPlatformAdmin(request);
    const data = (request.data ?? {}) as { month?: unknown; companyId?: unknown; points?: unknown; memo?: unknown };
    const current = kstYmd(Date.now()).slice(0, 7);
    const month = String(data.month ?? '').trim();
    if (!/^\d{4}-\d{2}$/.test(month) || month < SCORE_START_MONTH || month > current) {
      throw new HttpsError('invalid-argument', `${SCORE_START_MONTH}부터 이번 달까지만 조정할 수 있습니다.`);
    }
    const companyId = String(data.companyId ?? '').trim();
    if (!companyId) return { adjustments: await loadAdjustments(month) };
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(companyId)) throw new HttpsError('invalid-argument', '업체를 다시 골라 주세요.');
    const points = normalizeAdjustmentPoints(data.points);
    if (points === null) {
      throw new HttpsError('invalid-argument', `조정 점수는 -${ADJUSTMENT_LIMIT}부터 +${ADJUSTMENT_LIMIT}까지예요.`);
    }
    const memo = String(data.memo ?? '').trim();
    if (points && !memo) throw new HttpsError('invalid-argument', '조정 이유를 적어 주세요.');
    await saveAdjustment(month, companyId, points, memo, admin.email || '');
    const result = await computeAndStoreMonth(month, { final: month < current, by: admin.email });
    return { result, adjustments: await loadAdjustments(month) };
  }
);

/**
 * 추천순 「내 값」 (2026-12-19 대표 요청) — 본사만. 운영 점수 순위 옆에서 업체별 추천순 값을 직접 넣는다.
 * month = 그 값을 쓰는 달(이번 달 또는 다음 달). 이번 달이면 손님 사이트에 바로 내고,
 * 다음 달이면 저장만 해 두었다가 1일 확정 때 자동 값 위에 덮는다.
 * { month } → 그 달 자동 값·내 값(이유 포함)·손님 사이트 값
 * { month, companyId, weight, memo } → 저장(weight 가 null 이면 지움)
 */
export const partnerExposureOverride = onCall(
  {
    region: 'asia-northeast3',
    memory: '256MiB',
    timeoutSeconds: 60,
    maxInstances: 2,
  },
  async (request) => {
    const admin = assertPlatformAdmin(request);
    const data = (request.data ?? {}) as { month?: unknown; companyId?: unknown; weight?: unknown; memo?: unknown };
    const current = kstYmd(Date.now()).slice(0, 7);
    const next = shiftMonth(current, 1);
    const month = String(data.month ?? '').trim() || current;
    if (month !== current && month !== next) {
      throw new HttpsError('invalid-argument', '이번 달이나 다음 달 추천순만 정할 수 있어요.');
    }
    const companyId = String(data.companyId ?? '').trim();
    if (companyId) {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(companyId)) throw new HttpsError('invalid-argument', '업체를 다시 골라 주세요.');
      const clear = data.weight === null || data.weight === undefined || data.weight === '';
      const weight = clear ? null : normalizeOverrideWeight(data.weight);
      if (!clear && weight === null) {
        throw new HttpsError('invalid-argument', `추천순 값은 0부터 ${OVERRIDE_MAX}까지 0.5 단위로 넣어 주세요.`);
      }
      const memo = String(data.memo ?? '').trim().slice(0, 200);
      if (weight !== null && !memo) throw new HttpsError('invalid-argument', '바꾸는 이유를 적어 주세요.');
      await saveOverride(month, companyId, weight, memo, admin.email || '');
      if (month === current) return publishCurrentExposure(month);
    }
    const { autoDoc: _autoDoc, ...state } = await loadExposureState(month);
    return state;
  }
);
