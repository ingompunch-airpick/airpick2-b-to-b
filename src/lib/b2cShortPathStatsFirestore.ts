import { collection, documentId, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';
import { getKSTDateOnlyString, shiftYmd } from '../utils/kstDate';
import {
  shortPathRange,
  type ShortPathPeriod,
} from '../utils/airpickShortPathStats';

export type B2cShortPathDayStat = {
  date: string;
  pageViews: number;
  sources: Record<string, number>;
  nQueries: Record<string, number>;
  /** 방문 기기 { mobile, pc } — 2026-12-03부터 */
  devices: Record<string, number>;
};

function countFromUnknown(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.floor(value));
  return 0;
}

function sourcesFromUnknown(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const n = countFromUnknown(raw);
    if (n > 0) out[key] = n;
  }
  return out;
}

/** 최근 약 2달 분량 — 월간·7일 토글에 충분 */
export async function fetchB2cShortPathDays(
  todayYmd = getKSTDateOnlyString()
): Promise<B2cShortPathDayStat[]> {
  await ensurePlatformAdminAuth();
  const start = shiftYmd(todayYmd, -62);
  const snap = await getDocs(
    query(
      collection(db, 'b2cShortPathStats', 'airpick', 'days'),
      where(documentId(), '>=', start),
      where(documentId(), '<=', todayYmd)
    )
  );
  return snap.docs.map((item) => {
    const data = item.data() as {
      pageViews?: unknown;
      sources?: unknown;
      nQueries?: unknown;
      devices?: unknown;
    };
    return {
      date: item.id,
      pageViews: countFromUnknown(data.pageViews),
      sources: sourcesFromUnknown(data.sources),
      nQueries: sourcesFromUnknown(data.nQueries),
      devices: sourcesFromUnknown(data.devices),
    };
  });
}

export function sumB2cShortPathVisits(
  days: B2cShortPathDayStat[],
  period: ShortPathPeriod,
  monthPrefix: string,
  todayYmd = getKSTDateOnlyString(),
  rangeFromYmd?: string
): {
  pageViews: number;
  bySource: Record<string, number>;
  byNQuery: Record<string, number>;
  byDevice: Record<string, number>;
} {
  const { fromYmd, toYmd } = shortPathRange(period, monthPrefix, todayYmd, rangeFromYmd);
  const bySource: Record<string, number> = {};
  const byNQuery: Record<string, number> = {};
  const byDevice: Record<string, number> = {};
  let pageViews = 0;
  for (const day of days) {
    if (day.date < fromYmd || day.date > toYmd) continue;
    pageViews += day.pageViews;
    for (const [key, n] of Object.entries(day.sources)) {
      bySource[key] = (bySource[key] || 0) + n;
    }
    for (const [key, n] of Object.entries(day.nQueries || {})) {
      byNQuery[key] = (byNQuery[key] || 0) + n;
    }
    for (const [key, n] of Object.entries(day.devices || {})) {
      byDevice[key] = (byDevice[key] || 0) + n;
    }
  }
  return { pageViews, bySource, byNQuery, byDevice };
}

/** 예약 창 단계 — 날짜별 (Functions recordVisit 이 씀, 11/30부터) */
export type B2cFunnelDayStat = {
  date: string;
  /** open · invalid · confirm · done · fail */
  steps: Record<string, number>;
  bySource: Record<string, Record<string, number>>;
  /** 틀린 칸 이름 → 수 */
  invalid: Record<string, number>;
  /** 자동 입력(에이전트·로봇)으로 보이는 단계 수 */
  auto: Record<string, number>;
};

export async function fetchB2cFunnelDays(
  todayYmd = getKSTDateOnlyString()
): Promise<B2cFunnelDayStat[]> {
  await ensurePlatformAdminAuth();
  const start = shiftYmd(todayYmd, -62);
  const snap = await getDocs(
    query(
      collection(db, 'b2cShortPathStats', 'airpick', 'funnel'),
      where(documentId(), '>=', start),
      where(documentId(), '<=', todayYmd)
    )
  );
  return snap.docs.map((item) => {
    const data = item.data() as Record<string, unknown>;
    const bySource: Record<string, Record<string, number>> = {};
    const raw = data.bySource;
    if (raw && typeof raw === 'object') {
      for (const [source, steps] of Object.entries(raw as Record<string, unknown>)) {
        const counts = sourcesFromUnknown(steps);
        if (Object.keys(counts).length) bySource[source] = counts;
      }
    }
    return {
      date: item.id,
      steps: sourcesFromUnknown(data.steps),
      bySource,
      invalid: sourcesFromUnknown(data.invalid),
      auto: sourcesFromUnknown(data.auto),
    };
  });
}

/** 처음 들어온 페이지 — 날짜별 { 경로 이름: { 페이지 키: 수 } } (Functions recordVisit 이 씀) */
export type B2cLandingDayStat = {
  date: string;
  bySource: Record<string, Record<string, number>>;
};

export async function fetchB2cLandingDays(
  todayYmd = getKSTDateOnlyString()
): Promise<B2cLandingDayStat[]> {
  await ensurePlatformAdminAuth();
  const start = shiftYmd(todayYmd, -62);
  const snap = await getDocs(
    query(
      collection(db, 'b2cShortPathStats', 'airpick', 'landings'),
      where(documentId(), '>=', start),
      where(documentId(), '<=', todayYmd)
    )
  );
  return snap.docs.map((item) => {
    const raw = (item.data() as { bySource?: unknown }).bySource;
    const bySource: Record<string, Record<string, number>> = {};
    if (raw && typeof raw === 'object') {
      for (const [source, pages] of Object.entries(raw as Record<string, unknown>)) {
        const counts = sourcesFromUnknown(pages);
        if (Object.keys(counts).length) bySource[source] = counts;
      }
    }
    return { date: item.id, bySource };
  });
}
