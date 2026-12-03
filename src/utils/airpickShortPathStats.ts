/**
 * 에어픽 B2C 짧은 경로(에어픽.kr/long1 등) — 예약 + 방문 집계.
 * 홈 명함 QR(acquisitionClicks)과 분리. createdBy=airpick-b2c 만.
 */
import type { Reservation } from '../types';
import { isAirpickB2CBooking } from './bookingSource';
import { getKSTDateOnlyString, shiftYmd, toKSTDateOnlyString } from './kstDate';
import { isCancelled } from './reservationStatus';

/** range = 고른 기간 (fromYmd ~ todayYmd 자리의 끝 날짜). 하루면 둘이 같다 */
export type ShortPathPeriod = 'last7' | 'month' | 'range';

export const SHORT_PATH_NONE = '(경로 없음)';

export type ShortPathRow = {
  source: string;
  label: string;
  /** 예약 건수 */
  count: number;
  /** 방문 수 (경로 유입) */
  visits: number;
  pct: number;
};

export type ShortPathStats = {
  total: number;
  withPath: number;
  withoutPath: number;
  visitTotal: number;
  rows: ShortPathRow[];
  fromYmd: string;
  toYmd: string;
};

const ORGANIC_SOURCE_LABELS: Record<string, string> = {
  partner_page: '에어픽 업체 소개 페이지',
  'partner-home': '업체 홈페이지 (예전 이름)',
  naver_ad: '네이버 광고',
  naver_search: '네이버 검색',
  naver_blog: '네이버 블로그',
  naver_cafe: '네이버 카페',
  google: '구글',
  chatgpt: 'ChatGPT 답변',
  chatgpt_ad: 'ChatGPT 광고',
  ai_agent: 'AI 비서·에이전트',
  perplexity: 'Perplexity',
  claude: 'Claude',
  gemini: 'Gemini',
  copilot: 'Copilot',
  youtube: '유튜브',
  kakao: '카카오',
  direct: '직접 방문',
};

/**
 * 같은 곳을 가리키는 이름을 하나로 (B2C acquisition.ts 와 같은 표).
 * ChatGPT 답변은 utm_source=chatgpt.com(→chatgpt_com)과 referrer(chatgpt) 두 줄로 갈라졌었다.
 * ChatGPT 광고(chatgpt_ad)는 따로 센다 — 11/29 전에는 광고 방문도 chatgpt 에 섞여 있다.
 */
const SOURCE_ALIASES: Record<string, string> = {
  chatgpt_com: 'chatgpt',
  chat_openai_com: 'chatgpt',
  openai_com: 'chatgpt',
  ref_chatgpt_com: 'chatgpt',
  perplexity_ai: 'perplexity',
  www_perplexity_ai: 'perplexity',
  ref_www_perplexity_ai: 'perplexity',
  claude_ai: 'claude',
  ref_claude_ai: 'claude',
  gemini_google_com: 'gemini',
  ref_gemini_google_com: 'gemini',
  copilot_microsoft_com: 'copilot',
  ref_copilot_microsoft_com: 'copilot',
};

export function canonicalShortPathSource(source: string): string {
  return SOURCE_ALIASES[source] || source;
}

/**
 * 예약의 경로 키. 예전 예약은 광고도 chatgpt 로 남았지만 광고 클릭 번호(oppref)가
 * acquisitionClickId 에 있으므로 광고로 다시 나눈다.
 */
export function reservationSourceKey(r: Pick<Reservation, 'acquisitionSource' | 'acquisitionClickId'>): string {
  const source = canonicalShortPathSource(String(r.acquisitionSource || '').trim());
  if (source === 'chatgpt' && String(r.acquisitionClickId || '').trim()) return 'chatgpt_ad';
  return source;
}

/** 방문 수 표의 별칭 키를 합친다 */
export function mergeSourceCounts(bySource: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, n] of Object.entries(bySource)) {
    const k = canonicalShortPathSource(key);
    out[k] = (out[k] || 0) + n;
  }
  return out;
}

export function shortPathLabel(source: string): string {
  if (!source || source === SHORT_PATH_NONE) return '경로 없음';
  if (ORGANIC_SOURCE_LABELS[source]) return ORGANIC_SOURCE_LABELS[source];
  if (source.startsWith('heard_')) return `알게된 경로 · ${source.slice(6)}`;
  if (source.startsWith('ref_')) return `유입 · ${source.slice(4).replace(/_/g, '.')}`;
  return source;
}

export function shortPathRange(
  period: ShortPathPeriod,
  monthPrefix: string,
  todayYmd = getKSTDateOnlyString(),
  rangeFromYmd?: string
): { fromYmd: string; toYmd: string } {
  if (period === 'range') {
    const from = rangeFromYmd && rangeFromYmd <= todayYmd ? rangeFromYmd : todayYmd;
    return { fromYmd: from, toYmd: todayYmd };
  }
  if (period === 'last7') {
    return { fromYmd: shiftYmd(todayYmd, -6), toYmd: todayYmd };
  }
  const isCurrent = monthPrefix === todayYmd.slice(0, 7);
  if (isCurrent) {
    return { fromYmd: `${monthPrefix}-01`, toYmd: todayYmd };
  }
  const [y, m] = monthPrefix.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();
  return {
    fromYmd: `${monthPrefix}-01`,
    toYmd: `${monthPrefix}-${String(lastDay).padStart(2, '0')}`,
  };
}

/** 취소 제외 · B2C만 · createdAt(KST) 기간 · acquisitionSource + 방문 */
export function aggregateAirpickShortPaths(
  reservations: Reservation[],
  opts: {
    period: ShortPathPeriod;
    monthPrefix: string;
    todayYmd?: string;
    /** period=range 일 때 시작 날짜 */
    fromYmd?: string;
    visitBySource?: Record<string, number>;
    visitTotal?: number;
  }
): ShortPathStats {
  const todayYmd = opts.todayYmd || getKSTDateOnlyString();
  const { fromYmd, toYmd } = shortPathRange(opts.period, opts.monthPrefix, todayYmd, opts.fromYmd);
  const visitBySource = mergeSourceCounts(opts.visitBySource || {});
  const counts = new Map<string, number>();
  let total = 0;
  let withPath = 0;
  let withoutPath = 0;

  for (const r of reservations) {
    if (isCancelled(r.status)) continue;
    if (!isAirpickB2CBooking(r.createdBy)) continue;
    const ymd = toKSTDateOnlyString(r.createdAt);
    if (!ymd || ymd < fromYmd || ymd > toYmd) continue;
    const raw = reservationSourceKey(r);
    const heard = String(r.heardFrom || '').trim();
    const key = raw || (heard ? `heard_${heard}` : SHORT_PATH_NONE);
    counts.set(key, (counts.get(key) || 0) + 1);
    total += 1;
    if (raw || heard) withPath += 1;
    else withoutPath += 1;
  }

  const keys = new Set<string>([...counts.keys(), ...Object.keys(visitBySource)]);
  // 방문만 있고 예약 없는 경로도 행으로
  for (const key of Object.keys(visitBySource)) {
    if (!counts.has(key)) counts.set(key, 0);
  }

  const visitTotal =
    opts.visitTotal ??
    Object.values(visitBySource).reduce((s, n) => s + n, 0);

  const rows: ShortPathRow[] = [...keys]
    .map((source) => {
      const count = counts.get(source) || 0;
      const visits = source === SHORT_PATH_NONE ? 0 : visitBySource[source] || 0;
      return {
        source,
        label: shortPathLabel(source),
        count,
        visits,
        pct: total > 0 ? Math.round((count / total) * 100) : 0,
      };
    })
    .filter((row) => row.count > 0 || row.visits > 0)
    .sort((a, b) => {
      if (a.source === SHORT_PATH_NONE) return 1;
      if (b.source === SHORT_PATH_NONE) return -1;
      const aScore = a.visits + a.count;
      const bScore = b.visits + b.count;
      return bScore - aScore || b.count - a.count || a.source.localeCompare(b.source);
    });

  return { total, withPath, withoutPath, visitTotal, rows, fromYmd, toYmd };
}

export type PowerLinkQueryRow = {
  query: string;
  visits: number;
  bookings: number;
};

/** 파워링크(n_campaign_type) · n_query별 방문·예약 */
export function aggregatePowerLinkQueries(
  reservations: Reservation[],
  opts: {
    period: ShortPathPeriod;
    monthPrefix: string;
    todayYmd?: string;
    /** period=range 일 때 시작 날짜 */
    fromYmd?: string;
    visitByQuery?: Record<string, number>;
  }
): PowerLinkQueryRow[] {
  const todayYmd = opts.todayYmd || getKSTDateOnlyString();
  const { fromYmd, toYmd } = shortPathRange(opts.period, opts.monthPrefix, todayYmd, opts.fromYmd);
  const visitByQuery = opts.visitByQuery || {};
  const bookings = new Map<string, number>();

  for (const r of reservations) {
    if (isCancelled(r.status)) continue;
    if (!isAirpickB2CBooking(r.createdBy)) continue;
    const ymd = toKSTDateOnlyString(r.createdAt);
    if (!ymd || ymd < fromYmd || ymd > toYmd) continue;
    if (!r.acquisitionNCampaignType) continue;
    const q = String(r.acquisitionNQuery || '').trim() || '(검색어 없음)';
    bookings.set(q, (bookings.get(q) || 0) + 1);
  }

  const keys = new Set<string>([...bookings.keys(), ...Object.keys(visitByQuery)]);
  return [...keys]
    .map((query) => ({
      query,
      visits: visitByQuery[query] || visitByQuery[query.replace(/\./g, '_')] || 0,
      bookings: bookings.get(query) || 0,
    }))
    .filter((row) => row.visits > 0 || row.bookings > 0)
    .sort(
      (a, b) =>
        b.visits + b.bookings - (a.visits + a.bookings) ||
        b.bookings - a.bookings ||
        a.query.localeCompare(b.query, 'ko')
    );
}

/** 처음 들어온 페이지 키 (Functions visits/visitKeys.ts 와 같은 규칙) */
export function landingKeyFromPath(rawPath: string | undefined | null): string | null {
  let path = String(rawPath ?? '').trim();
  if (!path.startsWith('/')) return null;
  path = path.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  path = path.toLowerCase().replace(/\/index\.html$/, '/').replace(/\/+/g, '/');
  const trimmed = path.replace(/^\/|\/$/g, '');
  if (!trimmed) return 'home';
  if (trimmed.length > 80) return null;
  if (!/^[a-z0-9가-힣_-]+(\/[a-z0-9가-힣_-]+){0,3}$/.test(trimmed)) return null;
  return trimmed.replace(/\//g, '>');
}

/** 화면 표시 — `guides>valet-price` → 「가이드 · valet-price」 */
export function landingLabel(key: string): string {
  if (key === 'home') return '홈 (앱 첫 화면)';
  const parts = key.split('>');
  const head: Record<string, string> = {
    guides: '가이드',
    partners: '업체 소개',
    pricing: '요금표',
    faq: '자주 묻는 질문',
    about: '에어픽 소개',
    facts: '에어픽 사실',
    verified: '확인 항목',
    refund: '환불 규정',
    again: '다른 업체 보기',
  };
  const first = head[parts[0]] || `/${parts[0]}`;
  return parts.length > 1 ? `${first} · ${parts.slice(1).join('/')}` : first;
}

export type LandingPageRow = { key: string; label: string; visits: number; bookings: number };
export type LandingSourceGroup = {
  source: string;
  label: string;
  visits: number;
  bookings: number;
  pages: LandingPageRow[];
};

/**
 * 경로별로 처음 들어온 페이지 — 방문(정적 페이지·앱 첫 화면)과 그 페이지로 시작한 예약.
 * 직접 방문은 뺀다 (처음 페이지를 알 수 없는 경우가 대부분).
 */
export function aggregateLandingPages(
  reservations: Reservation[],
  opts: {
    period: ShortPathPeriod;
    monthPrefix: string;
    todayYmd?: string;
    /** period=range 일 때 시작 날짜 */
    fromYmd?: string;
    landingDays: { date: string; bySource: Record<string, Record<string, number>> }[];
    maxGroups?: number;
    maxPages?: number;
  }
): LandingSourceGroup[] {
  const todayYmd = opts.todayYmd || getKSTDateOnlyString();
  const { fromYmd, toYmd } = shortPathRange(opts.period, opts.monthPrefix, todayYmd, opts.fromYmd);
  const groups = new Map<string, Map<string, { visits: number; bookings: number }>>();
  const cell = (source: string, key: string) => {
    let pages = groups.get(source);
    if (!pages) groups.set(source, (pages = new Map()));
    let c = pages.get(key);
    if (!c) pages.set(key, (c = { visits: 0, bookings: 0 }));
    return c;
  };

  for (const day of opts.landingDays) {
    if (day.date < fromYmd || day.date > toYmd) continue;
    for (const [rawSource, pages] of Object.entries(day.bySource)) {
      const source = canonicalShortPathSource(rawSource);
      if (source === 'direct') continue;
      for (const [key, n] of Object.entries(pages)) cell(source, key).visits += n;
    }
  }

  for (const r of reservations) {
    if (isCancelled(r.status)) continue;
    if (!isAirpickB2CBooking(r.createdBy)) continue;
    const ymd = toKSTDateOnlyString(r.createdAt);
    if (!ymd || ymd < fromYmd || ymd > toYmd) continue;
    const source = reservationSourceKey(r);
    if (!source || source === 'direct') continue;
    const key = landingKeyFromPath(r.acquisitionLandingPath);
    if (!key) continue;
    cell(source, key).bookings += 1;
  }

  const maxPages = opts.maxPages ?? 8;
  return [...groups.entries()]
    .map(([source, pages]) => {
      const rows = [...pages.entries()]
        .map(([key, c]) => ({ key, label: landingLabel(key), ...c }))
        .sort((a, b) => b.visits + b.bookings - (a.visits + a.bookings) || a.key.localeCompare(b.key));
      return {
        source,
        label: shortPathLabel(source),
        visits: rows.reduce((s, x) => s + x.visits, 0),
        bookings: rows.reduce((s, x) => s + x.bookings, 0),
        pages: rows.slice(0, maxPages),
      };
    })
    .sort((a, b) => b.visits + b.bookings - (a.visits + a.bookings) || a.source.localeCompare(b.source))
    .slice(0, opts.maxGroups ?? 8);
}


/** 예약 창에서 틀린 칸 — B2C bookingFormCheck 키 */
const FUNNEL_FIELD_LABELS: Record<string, string> = {
  name: '이름',
  tel: '휴대전화',
  departure_airline: '출국 항공사',
  departure_flight: '가는 편명',
  return_airline: '귀국 항공사',
  return_flight: '오는 편명',
  car_number: '차량번호',
  car_model: '차량 모델',
};

export type FunnelSteps = { open: number; invalid: number; confirm: number; done: number; fail: number };

export type BookingFunnelSummary = {
  fromYmd: string;
  toYmd: string;
  steps: FunnelSteps;
  /** 자동 입력(에이전트·로봇)으로 보이는 것 — 위 수에 포함됨 */
  auto: FunnelSteps;
  rows: ({ source: string; label: string } & FunnelSteps)[];
  invalidFields: { key: string; label: string; count: number }[];
};

function emptySteps(): FunnelSteps {
  return { open: 0, invalid: 0, confirm: 0, done: 0, fail: 0 };
}

function addSteps(into: FunnelSteps, raw: Record<string, number>) {
  for (const k of Object.keys(into) as (keyof FunnelSteps)[]) into[k] += Number(raw[k]) || 0;
}

/**
 * 예약 창 단계 합계 — 열기 → (칸 오류) → 확인 → 완료 / 실패.
 * 같은 탭에서 같은 업체 단계는 한 번만 센다(B2C bookingFunnel). 업체 여러 곳 창을 열면 열기는 그만큼.
 */
export function aggregateBookingFunnel(opts: {
  period: ShortPathPeriod;
  monthPrefix: string;
  todayYmd?: string;
  fromYmd?: string;
  funnelDays: {
    date: string;
    steps: Record<string, number>;
    bySource: Record<string, Record<string, number>>;
    invalid: Record<string, number>;
    auto: Record<string, number>;
  }[];
  maxRows?: number;
}): BookingFunnelSummary {
  const todayYmd = opts.todayYmd || getKSTDateOnlyString();
  const { fromYmd, toYmd } = shortPathRange(opts.period, opts.monthPrefix, todayYmd, opts.fromYmd);
  const steps = emptySteps();
  const auto = emptySteps();
  const bySource = new Map<string, FunnelSteps>();
  const invalid = new Map<string, number>();
  for (const day of opts.funnelDays) {
    if (day.date < fromYmd || day.date > toYmd) continue;
    addSteps(steps, day.steps);
    addSteps(auto, day.auto);
    for (const [rawSource, raw] of Object.entries(day.bySource)) {
      const source = canonicalShortPathSource(rawSource);
      let row = bySource.get(source);
      if (!row) bySource.set(source, (row = emptySteps()));
      addSteps(row, raw);
    }
    for (const [key, n] of Object.entries(day.invalid)) invalid.set(key, (invalid.get(key) || 0) + (Number(n) || 0));
  }
  const rows = [...bySource.entries()]
    .map(([source, c]) => ({ source, label: shortPathLabel(source), ...c }))
    .filter((r) => r.open > 0 || r.done > 0)
    .sort((a, b) => b.open - a.open || b.done - a.done || a.source.localeCompare(b.source))
    .slice(0, opts.maxRows ?? 10);
  const invalidFields = [...invalid.entries()]
    .filter(([, n]) => n > 0)
    .map(([key, count]) => ({ key, label: FUNNEL_FIELD_LABELS[key] || key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
  return { fromYmd, toYmd, steps, auto, rows, invalidFields };
}

export type DeviceSplitRow = {
  device: 'mobile' | 'pc';
  label: string;
  visits: number;
  bookings: number;
};

/**
 * 손님 사이트 PC·모바일 나눠 보기 (광고 입찰 판단용) — 방문은 b2cShortPathStats devices,
 * 예약은 acquisitionDevice. 2026-12-03 이전 기록에는 기기가 없어 「기기 기록 전」으로 따로 센다.
 */
export function aggregateDeviceSplit(
  reservations: Reservation[],
  opts: {
    period: ShortPathPeriod;
    monthPrefix: string;
    todayYmd?: string;
    fromYmd?: string;
    visitByDevice?: Record<string, number>;
  }
): { rows: DeviceSplitRow[]; bookingsWithoutDevice: number } {
  const todayYmd = opts.todayYmd || getKSTDateOnlyString();
  const { fromYmd, toYmd } = shortPathRange(opts.period, opts.monthPrefix, todayYmd, opts.fromYmd);
  const bookings = { mobile: 0, pc: 0 };
  let bookingsWithoutDevice = 0;
  for (const r of reservations) {
    if (isCancelled(r.status)) continue;
    if (!isAirpickB2CBooking(r.createdBy)) continue;
    const ymd = toKSTDateOnlyString(r.createdAt);
    if (!ymd || ymd < fromYmd || ymd > toYmd) continue;
    if (r.acquisitionDevice === 'mobile' || r.acquisitionDevice === 'pc') bookings[r.acquisitionDevice] += 1;
    else bookingsWithoutDevice += 1;
  }
  const visits = opts.visitByDevice || {};
  return {
    rows: [
      { device: 'mobile', label: '모바일', visits: visits.mobile || 0, bookings: bookings.mobile },
      { device: 'pc', label: 'PC', visits: visits.pc || 0, bookings: bookings.pc },
    ],
    bookingsWithoutDevice,
  };
}
