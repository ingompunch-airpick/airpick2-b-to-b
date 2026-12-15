/**
 * 예약 요금 계산 — 서버 한 곳 (기초 공사 1단계, 2026-12-15).
 *
 * 지금 손님이 실제로 보는 금액(손님 사이트 utils/pricing.ts getPriceBreakdown + lib/companies.ts 필드 읽기
 * + 제휴 할인)과 1원도 다르지 않게 옮겼다. 손님 사이트를 이 계산으로 갈아탈 때 금액이 바뀌지 않게 하기 위해서다.
 * 직원 앱·업체 홈페이지 계산과 다른 점은 test/pricingQuote.test.js 의 「다른 계산과 차이」 표에 적어 둔다.
 *
 * 순수 함수만 둔다(Firestore·시간대 의존 없음) — 같은 입력이면 어디서 불러도 같은 금액.
 */

export type Terminal = 'T1' | 'T2';
/** 대면 인계(발렛비) · 비대면 입고(비대면 추가요금) · 둘 다 아님 */
export type Handoff = 'face' | 'drop' | 'none';

/** Firestore companies 문서에서 요금에 쓰는 칸만 읽은 것 (손님 사이트 lib/companies.ts 와 같은 규칙) */
export interface PricingCompany {
  id: string;
  name: string;
  pricingProfile?: string;
  base_price: number;
  extra_day_price: number;
  base_days: number;
  outdoorBasePrice?: number;
  outdoorBaseDays?: number;
  outdoorExtraPrice?: number;
  indoorBasePrice?: number;
  indoorBaseDays?: number;
  indoorExtraPrice?: number;
  surchargeStartTime?: string;
  surchargeEndTime?: string;
  surchargePrice?: number;
  t2Surcharge?: number;
  peakStartTime?: string;
  peakEndTime?: string;
  peakSurcharge?: number;
  valetFeeT1?: number;
  valetFeeT2?: number;
  dropFeeT1?: number;
  dropFeeT2?: number;
}

export interface QuoteInput {
  company: PricingCompany;
  /** YYYY-MM-DD */
  departureDate: string;
  /** HH:mm */
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  isIndoor: boolean;
  departureTerminal: Terminal;
  arrivalTerminal: Terminal;
  handoff: Handoff;
  /** 제휴 링크 손님 할인(원). 업체 소속·제휴 여부는 부르는 쪽이 판단 */
  affiliateDiscountWon?: number;
}

export interface Quote {
  days: number;
  isIndoor: boolean;
  basePrice: number;
  baseDays: number;
  extraDays: number;
  extraAmount: number;
  nightSurcharge: number;
  /** 'in' = 맡기는 시각, 'out' = 찾는 시각 */
  nightParts: Array<'in' | 'out'>;
  t2Surcharge: number;
  peakSurcharge: number;
  valetFee: number;
  dropFee: number;
  /** 할인 전 합계 (= 정가) */
  listPrice: number;
  affiliateDiscountWon: number;
  /** 손님이 낼 금액 */
  total: number;
}

const num = (v: unknown): number | undefined => Number(v) || undefined;
const str = (v: unknown): string | undefined => (v ? String(v) : undefined);
const feeNum = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

/** companies 문서 → 요금 칸. 0·빈 값은 「없음」으로 본다 (손님 사이트와 같게) */
export function pricingCompanyFromDoc(id: string, data: Record<string, unknown>): PricingCompany {
  return {
    id,
    name: String(data.name || ''),
    pricingProfile: str(data.pricingProfile),
    base_price: Number(data.base_price) || 15000,
    extra_day_price: Number(data.extra_day_price) || 5000,
    base_days: Number(data.base_days) || 1,
    outdoorBasePrice: num(data.outdoorBasePrice),
    outdoorBaseDays: num(data.outdoorBaseDays),
    outdoorExtraPrice: num(data.outdoorExtraPrice),
    indoorBasePrice: num(data.indoorBasePrice),
    indoorBaseDays: num(data.indoorBaseDays),
    indoorExtraPrice: num(data.indoorExtraPrice),
    surchargeStartTime: str(data.surchargeStartTime),
    surchargeEndTime: str(data.surchargeEndTime),
    surchargePrice: num(data.surchargePrice),
    t2Surcharge: num(data.t2Surcharge),
    peakStartTime: str(data.peakStartTime),
    peakEndTime: str(data.peakEndTime),
    peakSurcharge: num(data.peakSurcharge),
    valetFeeT1: feeNum(data.valetFeeT1),
    valetFeeT2: feeNum(data.valetFeeT2),
    dropFeeT1: feeNum(data.dropFeeT1),
    dropFeeT2: feeNum(data.dropFeeT2),
  };
}

// ── 업체별 고정 규칙 (요금표를 설정으로 옮기기 전까지 여기 한 곳에만) ──────────────

/** 와와: 요금 칸이 비었을 때만 쓰는 기본값 (companies/wawa 실제 설정, 2026-11-14 확인) */
const WAWA_DEFAULTS = {
  outdoorBasePrice: 40000,
  outdoorBaseDays: 2,
  outdoorExtraPrice: 5000,
  indoorBasePrice: 40000,
  indoorBaseDays: 2,
  indoorExtraPrice: 10000,
  base_price: 40000,
  base_days: 2,
  extra_day_price: 5000,
  surchargePrice: 20000,
  surchargeStartTime: '19:00',
  surchargeEndTime: '04:55',
  t2Surcharge: 0,
};

export function isWawaCompany(id: string, name: string): boolean {
  const i = id.trim().toLowerCase();
  const nm = name.trim().toLowerCase();
  return i === 'wawa' || i === 'wawa_valet' || nm.includes('wawa') || name.includes('와와');
}

export function isGayuCompany(id: string, name: string): boolean {
  const i = id.trim().toLowerCase();
  const nm = name.trim().toLowerCase();
  return i === 'gayu' || i === 'gayu_valet' || i === 'gy' || nm.includes('gayu') || name.includes('가유');
}

/** 가유 요금표 — 1T: 3일 40,000 + 4일째부터 5,000/일 · 2T: 4일 50,000, 5일 60,000 + 6일째부터 5,000/일 */
export function gayuBasePrice(totalDays: number, t2: boolean): number {
  if (totalDays <= 0) return 0;
  if (t2) {
    if (totalDays <= 4) return 50000;
    return 60000 + (totalDays - 5) * 5000;
  }
  if (totalDays <= 3) return 40000;
  return 40000 + (totalDays - 3) * 5000;
}

function withPartnerDefaults(p: PricingCompany): PricingCompany {
  if (isGayuCompany(p.id, p.name)) {
    return {
      ...p,
      pricingProfile: 'gayu-pricing',
      surchargePrice: Number(p.surchargePrice) || 10000,
      surchargeStartTime: p.surchargeStartTime || '19:00',
      surchargeEndTime: p.surchargeEndTime || '05:00',
    };
  }
  if (!isWawaCompany(p.id, p.name)) return p;
  const d = WAWA_DEFAULTS;
  return {
    ...p,
    outdoorBasePrice: Number(p.outdoorBasePrice) || d.outdoorBasePrice,
    outdoorBaseDays: Number(p.outdoorBaseDays) || d.outdoorBaseDays,
    outdoorExtraPrice: Number(p.outdoorExtraPrice) || d.outdoorExtraPrice,
    indoorBasePrice: Number(p.indoorBasePrice) || d.indoorBasePrice,
    indoorBaseDays: Number(p.indoorBaseDays) || d.indoorBaseDays,
    indoorExtraPrice: Number(p.indoorExtraPrice) || d.indoorExtraPrice,
    base_price: Number(p.base_price) || d.base_price,
    base_days: Number(p.base_days) || d.base_days,
    extra_day_price: Number(p.extra_day_price) || d.extra_day_price,
    surchargePrice: Number(p.surchargePrice) || d.surchargePrice,
    surchargeStartTime: p.surchargeStartTime || d.surchargeStartTime,
    surchargeEndTime: p.surchargeEndTime || d.surchargeEndTime,
    t2Surcharge: Number.isFinite(Number(p.t2Surcharge)) ? Number(p.t2Surcharge) : d.t2Surcharge,
  };
}

// ── 날짜·시간 ───────────────────────────────────────────────────────────

function ymdParts(ymd: string): [number, number, number] | null {
  let clean = String(ymd || '').trim();
  if (clean.includes('T')) clean = clean.split('T')[0];
  else if (clean.includes(' ')) clean = clean.split(' ')[0];
  clean = clean.replace(/[./]/g, '-');
  const parts = clean.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  return [parts[0], parts[1], parts[2]];
}

/** 맡기는 날~찾는 날 **포함** 일수. 날짜를 못 읽으면 1 */
export function parkingDayCount(startYmd: string, endYmd: string): number {
  const s = ymdParts(startYmd);
  const e = ymdParts(endYmd);
  if (!s || !e) return 1;
  const diff = Math.round((Date.UTC(e[0], e[1] - 1, e[2]) - Date.UTC(s[0], s[1] - 1, s[2])) / 86400000);
  return Math.max(1, diff + 1);
}

function minutesOf(hhmm: string): number {
  const [h, m] = String(hhmm || '').substring(0, 5).split(':').map(Number);
  return h * 60 + m;
}

/** 시각이 야간 구간 안인지 (자정을 넘는 구간 포함, 끝 시각은 포함 안 함) */
export function inNightWindow(hhmm: string, start: string, end: string): boolean {
  if (!hhmm || !start || !end) return false;
  const cur = minutesOf(hhmm);
  const s = minutesOf(start);
  const e = minutesOf(end);
  if ([cur, s, e].some((n) => Number.isNaN(n))) return false;
  if (s > e) return cur >= s || cur < e;
  return cur >= s && cur < e;
}

/** 맡기는 날(MM-DD)이 성수기 구간 안인지 (해를 넘는 구간 포함) */
function inPeak(departureYmd: string, start: string, end: string): boolean {
  const p = ymdParts(departureYmd);
  if (!p) return false;
  const md = `${String(p[1]).padStart(2, '0')}-${String(p[2]).padStart(2, '0')}`;
  if (start > end) return md >= start || md <= end;
  return md >= start && md <= end;
}

// ── 계산 ────────────────────────────────────────────────────────────────

/** 출국·귀국 중 한쪽이라도 제2터미널이면 터미널 할증 1회 */
export function needsT2Surcharge(dep: Terminal, arr: Terminal): boolean {
  return dep === 'T2' || arr === 'T2';
}

export function quotePrice(input: QuoteInput): Quote {
  const priced = withPartnerDefaults(input.company);
  const days = parkingDayCount(input.departureDate, input.arrivalDate);
  const t2 = needsT2Surcharge(input.departureTerminal, input.arrivalTerminal);

  // 발렛비·비대면 추가요금은 맡기는(출국) 터미널 기준 — 손님 사이트와 같게
  const valetFee =
    input.handoff === 'face'
      ? feeNum(input.departureTerminal === 'T2' ? priced.valetFeeT2 : priced.valetFeeT1) ?? 0
      : 0;
  const rawDrop = input.departureTerminal === 'T2' ? priced.dropFeeT2 : priced.dropFeeT1;
  const dropFee = input.handoff === 'drop' && typeof rawDrop === 'number' && rawDrop > 0 ? rawDrop : 0;

  const nightParts: Array<'in' | 'out'> = [];
  let nightSurcharge = 0;

  if (isGayuCompany(priced.id, priced.name) || priced.pricingProfile === 'gayu-pricing') {
    const baseTotal = gayuBasePrice(days, t2);
    const nightStart = priced.surchargeStartTime || '19:00';
    const nightEnd = priced.surchargeEndTime || '05:00';
    const nightFee = Number(priced.surchargePrice) || 10000;
    if (inNightWindow(input.departureTime, nightStart, nightEnd)) {
      nightSurcharge += nightFee;
      nightParts.push('in');
    }
    if (inNightWindow(input.arrivalTime, nightStart, nightEnd)) {
      nightSurcharge += nightFee;
      nightParts.push('out');
    }
    const gayuBaseDays = t2 ? 4 : 3;
    const gayuBaseAmount = t2 ? 50000 : 40000;
    const listPrice = baseTotal + nightSurcharge + valetFee + dropFee;
    return finish(input, {
      days,
      isIndoor: false,
      basePrice: Math.min(baseTotal, gayuBaseAmount),
      baseDays: gayuBaseDays,
      extraDays: Math.max(0, days - gayuBaseDays),
      extraAmount: Math.max(0, baseTotal - gayuBaseAmount),
      nightSurcharge,
      nightParts,
      t2Surcharge: 0,
      peakSurcharge: 0,
      valetFee,
      dropFee,
      listPrice,
    });
  }

  const basePrice = Number(
    input.isIndoor
      ? (priced.indoorBasePrice ?? priced.base_price ?? 0)
      : (priced.outdoorBasePrice ?? priced.base_price ?? 0)
  ) || 0;
  const baseDays = Number(
    input.isIndoor
      ? (priced.indoorBaseDays ?? priced.base_days ?? 0)
      : (priced.outdoorBaseDays ?? priced.base_days ?? 0)
  ) || 0;
  const extraUnit = Number(
    input.isIndoor
      ? (priced.indoorExtraPrice ?? priced.extra_day_price ?? 0)
      : (priced.outdoorExtraPrice ?? priced.extra_day_price ?? 0)
  ) || 0;

  const extraDays = Math.max(0, days - baseDays);
  const extraAmount = extraDays * extraUnit;

  if (priced.surchargePrice && priced.surchargeStartTime && priced.surchargeEndTime) {
    const charge = Number(priced.surchargePrice) || 0;
    if (inNightWindow(input.departureTime, priced.surchargeStartTime, priced.surchargeEndTime)) {
      nightSurcharge += charge;
      nightParts.push('in');
    }
    if (inNightWindow(input.arrivalTime, priced.surchargeStartTime, priced.surchargeEndTime)) {
      nightSurcharge += charge;
      nightParts.push('out');
    }
  }

  const t2Surcharge = t2 && priced.t2Surcharge ? Number(priced.t2Surcharge) || 0 : 0;
  const peakSurcharge =
    priced.peakSurcharge && priced.peakStartTime && priced.peakEndTime &&
    inPeak(input.departureDate, priced.peakStartTime, priced.peakEndTime)
      ? Number(priced.peakSurcharge) || 0
      : 0;

  const listPrice = basePrice + extraAmount + nightSurcharge + t2Surcharge + peakSurcharge + valetFee + dropFee;
  return finish(input, {
    days,
    isIndoor: input.isIndoor,
    basePrice,
    baseDays,
    extraDays,
    extraAmount,
    nightSurcharge,
    nightParts,
    t2Surcharge,
    peakSurcharge,
    valetFee,
    dropFee,
    listPrice,
  });
}

function finish(input: QuoteInput, q: Omit<Quote, 'affiliateDiscountWon' | 'total'>): Quote {
  const want = Math.max(0, Math.round(Number(input.affiliateDiscountWon) || 0));
  const applied = Math.min(want, q.listPrice);
  return {
    ...q,
    affiliateDiscountWon: applied,
    total: Math.max(0, Math.round(q.listPrice) - applied),
  };
}
