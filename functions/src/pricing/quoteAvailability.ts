/**
 * 견적 주소(/quote) 만차·마감 — 손님 목록이 「만차」로 보여 주는 경우를 같은 규칙으로 가린다 (2026-12-18).
 *
 * 순수 함수만 둔다. Firestore 는 api/quotePage 가 읽어 넘긴다.
 * 예약을 만들거나 막는 서버 코드(bookingPolicy·parkingCapacity 등)는 고치지 않는다. 날짜 마감 규칙만 그대로 불러 쓴다.
 *
 * 손님 사이트에서 옮긴 곳:
 *  - 업체 마감 규칙: airpick-b2c src/utils/bookingPolicy.ts checkCompanyForSearch,
 *    src/lib/companies.ts withAirpickClosures(에어픽 사이트만 막은 날 합치기)
 *  - 대수 한도: airpick-b2c src/lib/capacityCheck.ts capacityBlockNote
 *    (capacity/{업체}__{날짜} 시간대별·합계, parkingOccupancy/{업체} 날짜별 실내·야외 대수)
 * 손님 사이트 규칙을 바꾸면 여기와 test/fixtures/quoteParity.json(dev-quote-parity.ts 로 다시 뽑음)을 같이 바꾼다.
 *
 * 화면에는 이유 없이 「만차」만 보여 준다(대표 결정 12-08).
 */
import { matchScheduleBlock } from '../scheduleBlock';
import type { Terminal } from './quote';
import type { Lot, QuoteRow, QuoteSearch } from './quoteList';

/** 와와 계열 — 집계 문서의 업체 ID 별칭을 합산 (손님 사이트 expandCompanyIds 와 같게) */
const WAWA_ALIASES = ['wawa', 'wawa_valet', '와와', '와와발렛'];

export function capacityDocIds(companyId: string): string[] {
  const norm = companyId.trim().toLowerCase();
  if (!norm) return [];
  if (norm === 'wawa' || norm === 'wawa_valet') return [...WAWA_ALIASES];
  return [companyId.trim()];
}

/** 한 업체·한 입고일의 집계 — 별칭 문서를 합친 값 */
export interface CapacitySnapshot {
  /** 입고 시각(시)별 대수 — 키는 '0'~'23' */
  dayHours: Record<string, number>;
  /** 그날 입고 대수 합 */
  dayTotal: number;
  /** 날짜별 주차 대수 */
  occupancy: Record<string, { indoor: number; outdoor: number }>;
}

type Doc = Record<string, unknown>;

function ymdList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .map((v) => String(v || '').trim().slice(0, 10))
    .filter((v) => /^\d{4}-\d{2}-\d{2}$/.test(v));
}

function capNumber(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(999, Math.floor(n));
}

function maxCarsPerHour(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(999, Math.floor(n)));
}

function leadHours(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(24, Math.floor(n)));
}

function kstYmd(nowMs: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
}

/** 입고 N시간 전 마감이 지났는지 (입고 시각은 한국 시간) */
function intakeLeadClosed(inDate: string, inTime: string, hours: number, nowMs: number): boolean {
  const d = inDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const t = inTime.match(/^(\d{2}):(\d{2})$/);
  if (!d || !t || hours <= 0) return false;
  const intakeMs = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]) - 9, Number(t[2]));
  return nowMs >= intakeMs - hours * 3600_000;
}

/** 입고일이 막힌 날인지 — 실내·야외 따로 막은 날 + 에어픽 사이트만 막은 날 */
function intakeDateBlocked(data: Doc, indoor: boolean, inDate: string): boolean {
  const indoorDates = ymdList(data.blockedDatesIndoor);
  const outdoorDates = ymdList(data.blockedDatesOutdoor);
  const apIndoor = ymdList(data.airpickBlockedDatesIndoor) ?? [];
  const apOutdoor = ymdList(data.airpickBlockedDatesOutdoor) ?? [];
  let sideIndoor = indoorDates;
  let sideOutdoor = outdoorDates;
  if (apIndoor.length || apOutdoor.length) {
    const both = ymdList(data.blockedDates) ?? [];
    const split = Array.isArray(data.blockedDatesIndoor) || Array.isArray(data.blockedDatesOutdoor);
    sideIndoor = [...(split ? indoorDates ?? [] : both), ...apIndoor];
    sideOutdoor = [...(split ? outdoorDates ?? [] : both), ...apOutdoor];
  }
  if (Array.isArray(sideIndoor) || Array.isArray(sideOutdoor)) {
    return ((indoor ? sideIndoor : sideOutdoor) ?? []).includes(inDate);
  }
  // 따로 막은 값이 없으면 예전 blockedDates (손님 사이트는 문자열을 그대로 비교한다)
  const legacy = Array.isArray(data.blockedDates) ? (data.blockedDates as unknown[]) : [];
  return legacy.some((v) => v === inDate);
}

function hourlyActive(data: Doc): boolean {
  return data.hourlyCapEnabled === true && maxCarsPerHour(data.maxCarsPerHour) > 0;
}

function dailyActive(data: Doc): boolean {
  return data.dailyIntakeCapEnabled === true && capNumber(data.maxCarsPerDay) > 0;
}

function parkingActive(data: Doc): boolean {
  return (
    data.parkingCapEnabled === true &&
    (capNumber(data.maxParkedCars) > 0 || capNumber(data.maxParkedCarsIndoor) > 0 || capNumber(data.maxParkedCarsOutdoor) > 0)
  );
}

/** 대수 한도가 켜져 있어 집계 문서를 읽어야 하는 업체인지 */
export function needsCapacity(data: Doc): boolean {
  return hourlyActive(data) || dailyActive(data) || parkingActive(data);
}

/** 집계 문서(별칭별) → 한 업체 값. 읽지 못한 문서는 undefined 로 넘긴다 */
export function capacitySnapshotFromDocs(capacityDocs: Array<Doc | undefined>, occupancyDocs: Array<Doc | undefined>): CapacitySnapshot {
  const dayHours: Record<string, number> = {};
  let dayTotal = 0;
  for (const data of capacityDocs) {
    if (!data) continue;
    const hours = (data.hours && typeof data.hours === 'object' ? data.hours : {}) as Record<string, unknown>;
    for (const [key, value] of Object.entries(hours)) {
      const n = Number(value);
      if (Number.isFinite(n)) dayHours[key] = (dayHours[key] ?? 0) + n;
    }
    const total = Number(data.total);
    dayTotal += Number.isFinite(total)
      ? total
      : Object.values(hours).reduce<number>((sum, v) => sum + (Number(v) || 0), 0);
  }
  const occupancy: CapacitySnapshot['occupancy'] = {};
  for (const data of occupancyDocs) {
    if (!data) continue;
    const days = (data.days && typeof data.days === 'object' ? data.days : {}) as Record<string, { indoor?: unknown; outdoor?: unknown }>;
    for (const [day, cell] of Object.entries(days)) {
      const prev = occupancy[day] ?? { indoor: 0, outdoor: 0 };
      occupancy[day] = {
        indoor: prev.indoor + (Number(cell?.indoor) || 0),
        outdoor: prev.outdoor + (Number(cell?.outdoor) || 0),
      };
    }
  }
  return { dayHours, dayTotal, occupancy };
}

function datesInRange(startYmd: string, endYmd: string): string[] {
  const [y1, m1, d1] = startYmd.split('-').map(Number);
  const [y2, m2, d2] = endYmd.split('-').map(Number);
  const start = Date.UTC(y1, m1 - 1, d1);
  const end = Date.UTC(y2, m2 - 1, d2);
  const out: string[] = [];
  for (let t = start; t <= end && out.length < 400; t += 86400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface TripLeg {
  inDate: string;
  inTime: string;
  outDate: string;
  outTime: string;
  terminal: Terminal;
  lot: Lot;
}

/**
 * 손님 목록이 이 줄을 「만차」로 보여 주는지.
 * cap 이 없으면(대수 한도가 꺼져 있거나 집계를 읽지 못함) 대수 한도는 통과 — 손님 사이트도 읽기 실패는 통과시키고, 예약할 때 서버가 다시 본다.
 */
export function isSoldOut(data: Doc, trip: TripLeg, cap: CapacitySnapshot | null, nowMs: number): boolean {
  const indoor = trip.lot === 'indoor';
  // 업체 마감 규칙 (전체 예약 중단은 목록에서 이미 뺐다)
  if (data.sameDayBookingBlocked === true && trip.inDate === kstYmd(nowMs)) return true;
  if (intakeLeadClosed(trip.inDate, trip.inTime, leadHours(data.bookingLeadHours), nowMs)) return true;
  if (intakeDateBlocked(data, indoor, trip.inDate)) return true;
  if (
    matchScheduleBlock(data.scheduleBlocks, {
      departureDate: trip.inDate,
      departureTime: trip.inTime,
      departureTerminal: trip.terminal,
      arrivalDate: trip.outDate,
      arrivalTime: trip.outTime,
      arrivalTerminal: trip.terminal,
    })
  ) {
    return true;
  }

  // 대수 한도 — 집계 문서로 미리 본 것
  if (!cap) return false;
  if (hourlyActive(data)) {
    const hour = Number(trip.inTime.slice(0, 2));
    if (Number.isInteger(hour) && hour >= 0 && hour <= 23 && (cap.dayHours[String(hour)] ?? 0) >= maxCarsPerHour(data.maxCarsPerHour)) {
      return true;
    }
  }
  if (dailyActive(data) && cap.dayTotal >= capNumber(data.maxCarsPerDay)) return true;
  if (data.parkingCapEnabled === true) {
    const split = capNumber(data.maxParkedCarsIndoor) > 0 || capNumber(data.maxParkedCarsOutdoor) > 0;
    const limit = split ? capNumber(indoor ? data.maxParkedCarsIndoor : data.maxParkedCarsOutdoor) : capNumber(data.maxParkedCars);
    if (limit > 0) {
      for (const day of datesInRange(trip.inDate, trip.outDate)) {
        const cell = cap.occupancy[day];
        if (!cell) continue;
        const used = split ? (indoor ? cell.indoor : cell.outdoor) : cell.indoor + cell.outdoor;
        if (used >= limit) return true;
      }
    }
  }
  return false;
}

/** 줄마다 만차 여부를 붙이고, 예약할 수 있는 줄을 먼저 (그 안의 금액순은 그대로) */
export function applyAvailability(
  rows: QuoteRow[],
  docsById: Map<string, Doc>,
  caps: Map<string, CapacitySnapshot>,
  search: QuoteSearch,
  nowMs: number
): QuoteRow[] {
  const marked = rows.map((row) => {
    const data = docsById.get(row.companyId) ?? {};
    const soldOut = isSoldOut(
      data,
      { inDate: search.inDate, inTime: search.inTime, outDate: search.outDate, outTime: search.outTime, terminal: row.terminal, lot: row.lot },
      caps.get(row.companyId) ?? null,
      nowMs
    );
    return { ...row, available: !soldOut };
  });
  return [...marked.filter((r) => r.available), ...marked.filter((r) => !r.available)];
}
