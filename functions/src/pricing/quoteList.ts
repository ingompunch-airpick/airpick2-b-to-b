/**
 * 견적 목록 — 날짜·터미널·실내/야외를 받아 업체별 총액을 만든다 (견적 주소 /quote 용, 2026-12-18).
 *
 * 순수 함수만 둔다(Firestore·현재 시각 의존 없음 — 시각은 받는 쪽이 넘긴다).
 * 금액은 pricing/quote 의 quotePrice 를 그대로 부른다. 여기서 새로 계산하지 않는다.
 *
 * 「어느 업체가 목록에 나오는지·어떻게 맡기는지」는 손님 사이트와 같은 규칙을 옮긴 것:
 *  - 목록 제외: airpick-b2c src/lib/parkingCompare.ts, src/App.tsx, scripts/generate-pricing.ts(companyFromFirestore)
 *  - 상품·맡기는 방식: airpick-b2c src/utils/parkingProducts.ts (findParkingProduct, handoffSearchForCompany)
 *  - 주소 칸 읽기: airpick-b2c src/utils/bookingSearchFromQuery.ts
 * 손님 사이트 규칙을 바꾸면 여기와 test/quoteList.test.js 의 정답표(airpick-b2c scripts/dev-quote-parity.ts 로 뽑음)를 같이 바꾼다.
 *
 * 만차·날짜별 마감은 quoteAvailability.ts 가 따로 붙인다(12/18 2단계).
 */
import {
  quotePrice,
  pricingCompanyFromDoc,
  isGayuCompany,
  type Handoff,
  type Quote,
  type Terminal,
} from './quote';

export type Lot = 'indoor' | 'outdoor';

/** 손님 목록에 나오지 않는 내부·시험용 업체 (손님 사이트 src/App.tsx, lib/paymentMode.ts 와 같게) */
export const NOT_LISTED_COMPANY_IDS = new Set(['airpick', 'air25', 'demo']);
/** 맡기는 날은 오늘부터 6개월(184일 근사) 안 — bookingPolicy.ts B2C_MAX_ADVANCE_DAYS 와 같게 */
export const MAX_ADVANCE_DAYS = 184;
/** 한 번에 최대 90일 — bookingPolicy.ts B2C_MAX_STAY_DAY_DIFF 와 같게 */
export const MAX_STAY_DAY_DIFF = 90;
/** 시각을 안 넣었을 때 쓰는 시각 */
export const DEFAULT_TIME = '10:00';

export interface QuoteSearch {
  terminals: Terminal[];
  lots: Lot[];
  inDate: string;
  inTime: string;
  outDate: string;
  outTime: string;
  /** 주소에 시각이 없어 DEFAULT_TIME 으로 계산했는지 */
  timeAssumed: boolean;
  /** 한 업체만 볼 때 */
  partnerId: string;
  /** 예약 링크에 붙일 경로 표시 */
  src: string;
}

export type QuoteQueryErrorCode =
  | 'missing_dates'
  | 'bad_date'
  | 'past'
  | 'out_before_in'
  | 'too_far'
  | 'too_long';

export interface QuoteQueryError {
  code: QuoteQueryErrorCode;
  message: string;
}

export interface QuoteRow {
  companyId: string;
  name: string;
  terminal: Terminal;
  lot: Lot;
  handoff: Handoff;
  quote: Quote;
  /** 손님 목록 기준 예약 가능 여부 (quoteAvailability.applyAvailability 가 붙인다). 없으면 가능으로 본다 */
  available?: boolean;
}

const ERROR_MESSAGES: Record<QuoteQueryErrorCode, string> = {
  missing_dates: '차를 맡기는 시각(in)과 찾는 시각(out)을 넣어 주세요.',
  bad_date: '날짜를 읽지 못했어요. 2027-01-15T10:00 형식(한국 시간)으로 넣어 주세요.',
  past: '맡기는 날이 지난 날짜예요. 오늘 이후 날짜로 넣어 주세요.',
  out_before_in: '찾는 시각이 맡기는 시각보다 앞이에요.',
  too_far: '예약은 맡기는 날 6개월 전부터 할 수 있어요.',
  too_long: '한 번에 최대 90일까지 예약할 수 있어요.',
};

function first(value: unknown): string {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v.trim() : '';
}

function parseTerminal(raw: string): Terminal | null {
  const v = raw.toUpperCase();
  if (v === 'T1' || v === '1') return 'T1';
  if (v === 'T2' || v === '2') return 'T2';
  return null;
}

function parseLot(raw: string): Lot | null {
  const v = raw.toLowerCase();
  if (['indoor', 'in', '실내', 'true', '1'].includes(v)) return 'indoor';
  if (['outdoor', 'out', '야외', 'false', '0'].includes(v)) return 'outdoor';
  return null;
}

/** 달력에 실제로 있는 날짜인지 (2027-02-30 같은 값 거름) */
function validYmd(y: number, m: number, d: number): boolean {
  if (!Number.isInteger(y) || y < 2020 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseDateTime(raw: string): { date: string; time: string | null } | null {
  const m = raw.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2}))?$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (!validYmd(y, mo, d)) return null;
  const date = `${m[1]}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (m[4] == null || m[5] == null) return { date, time: null };
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  if (hh > 23 || mm > 59) return null;
  return { date, time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` };
}

function dayDiff(fromYmd: string, toYmd: string): number {
  const [y1, m1, d1] = fromYmd.split('-').map(Number);
  const [y2, m2, d2] = toYmd.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** 한국 시간 오늘 날짜 */
export function kstYmd(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * 주소 칸 읽기. 이름·연락처 같은 다른 칸은 보지 않는다(읽지도, 돌려주지도 않는다).
 * terminal·parking 을 빼면 양쪽을 다 본다.
 */
export function parseQuoteQuery(
  query: Record<string, unknown>,
  now: Date
): { ok: true; search: QuoteSearch } | { ok: false; error: QuoteQueryError } {
  const fail = (code: QuoteQueryErrorCode) => ({ ok: false as const, error: { code, message: ERROR_MESSAGES[code] } });

  const inRaw = first(query.in);
  const outRaw = first(query.out);
  if (!inRaw || !outRaw) return fail('missing_dates');
  const inAt = parseDateTime(inRaw);
  const outAt = parseDateTime(outRaw);
  if (!inAt || !outAt) return fail('bad_date');

  const inTime = inAt.time ?? DEFAULT_TIME;
  const outTime = outAt.time ?? DEFAULT_TIME;
  const today = kstYmd(now);
  if (inAt.date < today) return fail('past');
  if (`${outAt.date}T${outTime}` <= `${inAt.date}T${inTime}`) return fail('out_before_in');
  if (dayDiff(today, inAt.date) > MAX_ADVANCE_DAYS) return fail('too_far');
  if (dayDiff(inAt.date, outAt.date) > MAX_STAY_DAY_DIFF) return fail('too_long');

  const terminal = parseTerminal(first(query.terminal));
  const lot = parseLot(first(query.parking));
  const partnerRaw = first(query.partner) || first(query.company);
  const srcRaw = first(query.src).toLowerCase();

  return {
    ok: true,
    search: {
      terminals: terminal ? [terminal] : ['T1', 'T2'],
      lots: lot ? [lot] : ['indoor', 'outdoor'],
      inDate: inAt.date,
      inTime,
      outDate: outAt.date,
      outTime,
      timeAssumed: inAt.time == null || outAt.time == null,
      partnerId: /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/.test(partnerRaw) ? partnerRaw : '',
      src: /^[a-z0-9_-]{1,40}$/.test(srcRaw) ? srcRaw : 'ai_agent',
    },
  };
}

// ── 업체·상품 (손님 사이트 규칙 그대로) ─────────────────────────────────────

interface Product {
  lot: Lot;
  terminal: Terminal | 'both';
  meet: boolean;
  drop: boolean;
  hidden: boolean;
}

const PRODUCT_TYPES = new Set(['valet', 'walk', 'shuttle', 'official']);
const PRODUCT_LIMIT = 12;

function parseProduct(raw: unknown): Product | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id || '').trim();
  const lot = r.lot === 'indoor' || r.lot === 'outdoor' ? r.lot : null;
  const terminal = r.terminal === 'T1' || r.terminal === 'T2' || r.terminal === 'both' ? r.terminal : null;
  if (!id || !PRODUCT_TYPES.has(String(r.type || '')) || !lot || !terminal) return null;
  // curb(신규) 또는 레거시 meet → 출국장 대면
  const meet = typeof r.curb === 'boolean' ? r.curb === true : r.meet === true;
  return { lot, terminal, meet, drop: r.drop === true, hidden: r.hidden === true };
}

/** 문자·이모지 정리 — 손님 사이트 displayCompanyName 과 같게 */
export function displayName(name: string): string {
  return name
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/^[\s·•\-–—]+/, '')
    .trim();
}

function hasPricingConfigured(id: string, name: string, data: Record<string, unknown>): boolean {
  if (isGayuCompany(id, name) || data.pricingProfile) return true;
  return ['outdoorBasePrice', 'indoorBasePrice', 'base_price', 'outdoorExtraPrice', 'indoorExtraPrice', 'extra_day_price'].some(
    (k) => {
      const n = Number(data[k]);
      return Number.isFinite(n) && n > 0;
    }
  );
}

/** 손님 목록에 나오고 지금 예약을 받는 업체인지 (날짜별 마감·만차는 보지 않는다) */
export function listableCompany(id: string, data: Record<string, unknown>): boolean {
  const name = String(data.name || '').trim();
  if (!name) return false;
  if (NOT_LISTED_COMPANY_IDS.has(id)) return false;
  if (String(data.status || '') === 'suspended') return false;
  if (data.listingApproved === false) return false;
  if (data.isAirpickPartner === false) return false;
  // 예약 중단 — 업체가 닫았거나(isOpen) 에어픽 예약만 닫은 경우(airpickClosed)
  if (data.isOpen === false || data.airpickClosed === true) return false;
  return hasPricingConfigured(id, name, data);
}

function supportsIndoor(id: string, name: string, data: Record<string, unknown>): boolean {
  if (isGayuCompany(id, name) || data.pricingProfile === 'gayu-pricing') return false;
  if (data.indoorPricingProfile) return true;
  return data.supports_indoor !== false;
}

function supportsOutdoor(id: string, name: string, data: Record<string, unknown>): boolean {
  if (isGayuCompany(id, name) || data.pricingProfile === 'gayu-pricing') return true;
  if (data.outdoorPricingProfile) return true;
  return data.supports_outdoor !== false;
}

function companyTerminals(data: Record<string, unknown>): string[] {
  return Array.isArray(data.terminals) ? (data.terminals as unknown[]).map(String) : ['T1', 'T2'];
}

/** 숨기지 않은 상품. 상품 칸이 없는 업체는 요금 칸으로 만든 기본 상품(대면 요금이 있으면 대면만, 없으면 비대면만) */
function visibleProducts(id: string, name: string, data: Record<string, unknown>): Product[] {
  if (Array.isArray(data.parkingProducts)) {
    return (data.parkingProducts as unknown[])
      .map(parseProduct)
      .filter((p): p is Product => p !== null)
      .slice(0, PRODUCT_LIMIT)
      .filter((p) => !p.hidden);
  }
  const terms = companyTerminals(data);
  const terminal: Product['terminal'] = terms.length === 1 && (terms[0] === 'T1' || terms[0] === 'T2') ? terms[0] : 'both';
  const meet = typeof data.valetFeeT1 === 'number' || typeof data.valetFeeT2 === 'number';
  const lots: Lot[] = [];
  if (supportsIndoor(id, name, data)) lots.push('indoor');
  if (supportsOutdoor(id, name, data)) lots.push('outdoor');
  return lots.map((lot) => ({ lot, terminal, meet, drop: !meet, hidden: false }));
}

/**
 * 그 터미널·주차장에서 이 업체에 맡기는 방식. 받지 않으면 null.
 * 출국장 상품이 있고 그 터미널 대면 요금 칸이 있으면 출국장('face'), 아니면 단기주차장.
 * 단기주차장 추가요금('drop')은 비대면 상품이 있을 때만 붙는다.
 */
export function handoffFor(
  id: string,
  data: Record<string, unknown>,
  terminal: Terminal,
  lot: Lot
): Handoff | null {
  const name = String(data.name || '').trim();
  const terms = companyTerminals(data);
  if (terms.length && !terms.includes(terminal)) return null;
  const meetFee = terminal === 'T2' ? data.valetFeeT2 : data.valetFeeT1;
  const products = visibleProducts(id, name, data).filter(
    (p) => p.lot === lot && (p.terminal === 'both' || p.terminal === terminal)
  );
  if (!products.some((p) => p.meet || p.drop)) return null;
  if (products.some((p) => p.meet) && typeof meetFee === 'number') return 'face';
  return products.some((p) => p.drop) ? 'drop' : 'none';
}

/** 업체 문서들 → 금액 낮은 순 견적 줄 */
export function buildQuoteRows(
  docs: Array<{ id: string; data: Record<string, unknown> }>,
  search: QuoteSearch
): QuoteRow[] {
  const rows: QuoteRow[] = [];
  for (const { id, data } of docs) {
    if (search.partnerId && id !== search.partnerId) continue;
    if (!listableCompany(id, data)) continue;
    const name = displayName(String(data.name || ''));
    for (const terminal of search.terminals) {
      for (const lot of search.lots) {
        const handoff = handoffFor(id, data, terminal, lot);
        if (!handoff) continue;
        const quote = quotePrice({
          company: pricingCompanyFromDoc(id, data),
          departureDate: search.inDate,
          departureTime: search.inTime,
          arrivalDate: search.outDate,
          arrivalTime: search.outTime,
          isIndoor: lot === 'indoor',
          departureTerminal: terminal,
          arrivalTerminal: terminal,
          handoff,
        });
        rows.push({ companyId: id, name, terminal, lot, handoff, quote });
      }
    }
  }
  return rows.sort(
    (a, b) =>
      a.quote.total - b.quote.total ||
      a.name.localeCompare(b.name, 'ko') ||
      a.terminal.localeCompare(b.terminal) ||
      a.lot.localeCompare(b.lot)
  );
}

/** 이 줄의 예약 화면 주소(경로) — 견적 주소와 같은 칸 이름 */
export function bookingPath(row: QuoteRow, search: QuoteSearch): string {
  return (
    `/?terminal=${row.terminal}&parking=${row.lot}` +
    `&in=${search.inDate}T${search.inTime}&out=${search.outDate}T${search.outTime}` +
    `&partner=${encodeURIComponent(row.companyId)}&src=${search.src}`
  );
}
