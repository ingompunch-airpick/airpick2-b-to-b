import { doc, getDoc } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functionsSeoul } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';

/** functions/src/partnerScore/compute.ts 의 CompanyScore 와 같은 모양 (Functions만 씀) */
export type OpsMissKind = 'photo' | 'parking' | 'speed' | 'checkout' | 'cancel' | 'review';

export type OpsMiss = {
  kind: OpsMissKind;
  reservationId: string;
  ymd: string;
  carTail?: string;
  note: string;
  blocking?: boolean;
};

export type OpsRatioItem = { ok: number; total: number; points: number; max: number };

export type OpsCompanyScore = {
  companyId: string;
  companyName: string;
  month: string;
  strict: boolean;
  airpickIntakes: number;
  checkedIn: number;
  /** 에어픽 첫 입고 2개월 안 — 점수를 100점으로 본다 */
  newPartner?: boolean;
  items: {
    /** 에어픽 재방문 — 2026-12 개정 전 기록에는 없다 */
    revisit?: { returning: number; total: number; points: number; max: number; applied: boolean };
    photo: OpsRatioItem;
    parking: OpsRatioItem;
    speed: OpsRatioItem;
    checkout: OpsRatioItem;
    review: { low: number; points: number; max: number };
    /**
     * 업체가 앱에서 누른 취소 전부(12/17부터 — 그 전 기록은 업체 사정만).
     * weighted: 임박(24시간 안) 2건으로 센 값 · partnerCount·partnerWeighted·onsite: 업체 사정만(기준 미달용)
     */
    cancel: {
      count: number;
      weighted?: number;
      late?: number;
      onsite?: number;
      partnerCount?: number;
      partnerWeighted?: number;
      points: number;
      max: number;
    };
    /** 앱 거래액 — 금액은 그 업체·본사만, 다른 업체와는 순위만 비교 */
    volume: { amount: number; count: number; ownCount: number; rank: number | null; points: number };
  };
  score: number;
  /** 본사가 더하거나 뺀 점수 (12/17 전 기록에는 없다) */
  adjustment?: number;
  /** false면 그달은 최소 기준을 보지 않았다(첫 달) */
  minimumApplied?: boolean;
  /** score: 점수 순 · volume: 앱 거래액 순(첫 달) */
  rankBy?: 'score' | 'volume';
  minimum: {
    ratio: number;
    photo: boolean;
    parking: boolean;
    checkoutOpen: number;
    checkout: boolean;
    cancelMax: number;
    cancel: boolean;
  };
  status: 'ranked' | 'few' | 'below';
  rank: number | null;
  rankedCount: number;
  weight: number;
  badge: boolean;
  misses: OpsMiss[];
  missTotal: number;
  final: boolean;
  trial: boolean;
  computedAt: string;
};

export type OpsMonthRow = {
  companyId: string;
  companyName: string;
  score: number;
  adjustment?: number;
  status: OpsCompanyScore['status'];
  rank: number | null;
  weight: number;
  badge: boolean;
  airpickIntakes: number;
  checkedIn: number;
  missTotal: number;
  volumeAmount?: number;
  volumeRank?: number | null;
};

export type OpsMonthSummary = {
  month: string;
  strict: boolean;
  minimumApplied?: boolean;
  rankBy?: 'score' | 'volume';
  final: boolean;
  trial: boolean;
  computedAt: string;
  companies: OpsMonthRow[];
};

/** functions SCORE_START_MONTH 와 같게 */
export const OPS_SCORE_START_MONTH = '2026-11';

export function kstMonth(offset = 0): string {
  const now = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  return d.toISOString().slice(0, 7);
}

export function monthLabel(month: string): string {
  return `${Number(month.slice(5, 7))}월`;
}

export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}

/** 업체 하나의 그달 점수. 계산 전이면 null */
export async function fetchCompanyScore(
  companyId: string,
  month: string
): Promise<OpsCompanyScore | null> {
  const id = companyId.trim();
  if (!id || !/^\d{4}-\d{2}$/.test(month)) return null;
  const snap = await getDoc(doc(db, 'partnerScores', id, 'months', month));
  return snap.exists() ? (snap.data() as OpsCompanyScore) : null;
}

/** 본사 — 그달 전체 업체 순위 */
export async function fetchScoreMonth(month: string): Promise<OpsMonthSummary | null> {
  await ensurePlatformAdminAuth();
  const snap = await getDoc(doc(db, 'partnerScoreMonths', month));
  return snap.exists() ? (snap.data() as OpsMonthSummary) : null;
}

/** 본사 — 지금 다시 계산 (이번 달: 진행 중 · 지난달: 확정) */
export async function recomputeScoreMonth(month: string): Promise<void> {
  await ensurePlatformAdminAuth();
  const call = httpsCallable<{ month: string }, unknown>(functionsSeoul, 'recomputePartnerScores');
  await call({ month });
}

export type OpsScoreAdjustment = { points: number; memo: string; by: string; at: string };

/** 본사 — 그달 점수 조정 목록 (메모 포함, 본사만) */
export async function fetchScoreAdjustments(month: string): Promise<Record<string, OpsScoreAdjustment>> {
  await ensurePlatformAdminAuth();
  const call = httpsCallable<{ month: string }, { adjustments?: Record<string, OpsScoreAdjustment> }>(
    functionsSeoul,
    'partnerScoreAdjustment'
  );
  const out = await call({ month });
  return out.data?.adjustments ?? {};
}

/** 본사 — 업체 점수 조정 저장(0이면 지움). 저장한 뒤 서버가 그달 점수를 다시 계산한다 */
export async function saveScoreAdjustment(
  month: string,
  companyId: string,
  points: number,
  memo: string
): Promise<Record<string, OpsScoreAdjustment>> {
  await ensurePlatformAdminAuth();
  const call = httpsCallable<
    { month: string; companyId: string; points: number; memo: string },
    { adjustments?: Record<string, OpsScoreAdjustment> }
  >(functionsSeoul, 'partnerScoreAdjustment');
  const out = await call({ month, companyId, points, memo });
  return out.data?.adjustments ?? {};
}

/** 추천순 「내 값」 (12/19) — functions/src/partnerScore/exposureOverride.ts 와 같은 모양 */
export type ExposureOverride = { weight: number; memo: string; by: string; at: string };
export type ExposureState = {
  month: string;
  autoWeights: Record<string, number>;
  overrides: Record<string, ExposureOverride>;
  weights: Record<string, number>;
};
export const EXPOSURE_OVERRIDE_MAX = 5;

/** 본사 — 그 달(이번 달 또는 다음 달) 추천순 자동 값·내 값 */
export async function fetchExposureState(month: string): Promise<ExposureState> {
  await ensurePlatformAdminAuth();
  const call = httpsCallable<{ month: string }, ExposureState>(functionsSeoul, 'partnerExposureOverride');
  const out = await call({ month });
  return out.data;
}

/** 본사 — 내 값 저장(weight null 이면 지움). 이번 달이면 손님 사이트에 바로, 다음 달이면 1일부터 */
export async function saveExposureOverride(
  month: string,
  companyId: string,
  weight: number | null,
  memo: string
): Promise<ExposureState> {
  await ensurePlatformAdminAuth();
  const call = httpsCallable<
    { month: string; companyId: string; weight: number | null; memo: string },
    ExposureState
  >(functionsSeoul, 'partnerExposureOverride');
  const out = await call({ month, companyId, weight, memo });
  return out.data;
}
