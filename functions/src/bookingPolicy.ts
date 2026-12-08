import * as admin from 'firebase-admin';
import { rejectNewReservation } from './rejectNewReservation';

/** 와와 옛 별칭 — 문서는 companies/wawa 하나지만 예전 예약 업체 칸에 남아 있음 */
const WAWA_LEGACY_IDS = new Set(['wawa_valet', '와와', '와와발렛']);
import { matchScheduleBlock, scheduleBlockOverrideHonored } from './scheduleBlock';

type PolicyCompany = {
  isOpen?: boolean;
  blockedDates?: unknown;
  blockedDatesIndoor?: unknown;
  blockedDatesOutdoor?: unknown;
  sameDayBookingBlocked?: boolean;
  bookingLeadHours?: number;
  scheduleBlocks?: unknown;
  /** 에어픽 사이트 예약만 막기 — 업체 홈페이지·전화 접수는 그대로 */
  airpickClosed?: boolean;
  airpickBlockedDatesIndoor?: unknown;
  airpickBlockedDatesOutdoor?: unknown;
  /** 에어픽 사이트 예약만 실내·야외 따로 마감 (기간 없음) */
  airpickClosedIndoor?: boolean;
  airpickClosedOutdoor?: boolean;
  /** 업체 홈페이지 예약만 실내·야외 따로 마감 (기간 없음). 전화·현장 접수는 그대로 */
  homepageClosedIndoor?: boolean;
  homepageClosedOutdoor?: boolean;
};

function closedDates(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalizeYmd(item)).filter(Boolean);
}

function sideClosed(company: PolicyCompany, indoor: boolean, day: string): boolean {
  const split = Array.isArray(company.blockedDatesIndoor) || Array.isArray(company.blockedDatesOutdoor);
  const dates = split
    ? closedDates(indoor ? company.blockedDatesIndoor : company.blockedDatesOutdoor)
    : closedDates(company.blockedDates);
  return dates.includes(day);
}

/** 업체 홈페이지 예약만 막은 종류인지 (기간 없음) */
export function homepageSideClosed(company: PolicyCompany, indoor: boolean): boolean {
  return indoor ? company.homepageClosedIndoor === true : company.homepageClosedOutdoor === true;
}

/** 에어픽 사이트 예약만 막은 날(입고일)인지 — 실내·야외 따로 */
export function airpickSideClosed(company: PolicyCompany, indoor: boolean, day: string): boolean {
  if (company.airpickClosed === true) return true;
  if (indoor ? company.airpickClosedIndoor === true : company.airpickClosedOutdoor === true) return true;
  const dates = closedDates(indoor ? company.airpickBlockedDatesIndoor : company.airpickBlockedDatesOutdoor);
  return dates.includes(day);
}

function statusIsCancelled(status: unknown): boolean {
  const s = String(status || '')
    .trim()
    .toLowerCase();
  return s === 'cancelled' || s === '취소';
}

function normalizeYmd(value: unknown): string {
  const s = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return '';
}

/** Asia/Seoul YYYY-MM-DD */
function kstTodayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function normalizeLeadHours(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(24, Math.floor(n)));
}

function intakeLeadClosed(departureDate: string, departureTime: string, leadHours: number): boolean {
  const dateM = departureDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const timeM = departureTime.match(/^(\d{2}):(\d{2})$/);
  if (!dateM || !timeM || leadHours <= 0) return false;
  const intakeMs = Date.UTC(
    Number(dateM[1]),
    Number(dateM[2]) - 1,
    Number(dateM[3]),
    Number(timeM[1]) - 9,
    Number(timeM[2]),
    0,
    0
  );
  return Date.now() >= intakeMs - leadHours * 60 * 60 * 1000;
}

function resolveDepartureDate(data: FirebaseFirestore.DocumentData): string {
  return normalizeYmd(data.departureDate) || normalizeYmd(data.entryDate) || '';
}

const AIRPICK_B2C_CREATED_BY = 'airpick-b2c';
/** Rules와 동일 근사 — 달력 6개월 ≈ 184일 */
const B2C_MAX_ADVANCE_DAYS = 184;
/** 출고 − 입고 달력 일수 상한 */
const B2C_MAX_STAY_DAY_DIFF = 90;

function ymdUtcMs(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/**
 * B2C(airpick-b2c)만: 입고 6개월(184일 근사)·주차 90일.
 * 홈페이지·B2B createdBy는 건드리지 않음.
 * @returns true면 거절(문서 삭제)됨
 */
async function enforceAirpickB2cBookingWindow(
  reservationId: string,
  data: FirebaseFirestore.DocumentData
): Promise<boolean> {
  if (String(data.createdBy || '').trim() !== AIRPICK_B2C_CREATED_BY) return false;

  const departureDate = resolveDepartureDate(data);
  const arrivalDate = normalizeYmd(data.arrivalDate);
  if (!departureDate || !arrivalDate) {
    await rejectNewReservation(reservationId, 'bookingWindow', 'missing dates');
    return true;
  }
  if (arrivalDate < departureDate) {
    await rejectNewReservation(
      reservationId,
      'bookingWindow',
      `order dep=${departureDate} arr=${arrivalDate}`
    );
    return true;
  }

  const depMs = ymdUtcMs(departureDate);
  const arrMs = ymdUtcMs(arrivalDate);
  if (depMs == null || arrMs == null) {
    await rejectNewReservation(reservationId, 'bookingWindow', 'bad ymd');
    return true;
  }

  const todayYmd = kstTodayYmd();
  const todayMs = ymdUtcMs(todayYmd);
  if (todayMs == null) return false;

  const advanceDays = Math.round((depMs - todayMs) / (24 * 60 * 60 * 1000));
  if (advanceDays > B2C_MAX_ADVANCE_DAYS) {
    await rejectNewReservation(
      reservationId,
      'bookingWindow',
      `advance dep=${departureDate} days=${advanceDays}`
    );
    return true;
  }

  const stayDiff = Math.round((arrMs - depMs) / (24 * 60 * 60 * 1000));
  if (stayDiff > B2C_MAX_STAY_DAY_DIFF) {
    await rejectNewReservation(
      reservationId,
      'bookingWindow',
      `stay dep=${departureDate} arr=${arrivalDate} diff=${stayDiff}`
    );
    return true;
  }

  return false;
}

/**
 * 신규 예약이 업체 마감·입고일 blockedDates·당일차단에 걸리면 문서를 지운다.
 * 홈페이지/B2C 클라이언트가 검사를 빼먹어도 서버 백스톱.
 * blockedDates는 입고일 하루 전체. scheduleBlocks는 입고·출고, 터미널, 시간 구간.
 * @returns true면 거절됨 → 푸시·알림톡·시트 스킵
 */
export async function enforceBookingPolicyOnCreate(
  reservationId: string,
  data: FirebaseFirestore.DocumentData
): Promise<boolean> {
  if (statusIsCancelled(data.status)) return false;

  if (await enforceAirpickB2cBookingWindow(reservationId, data)) return true;

  const companyId = String(data.companyId || '').trim();
  // 업체가 없는 예약은 아무 업체도 못 본다 → 받지 않는다 (예전엔 통과, 2026-12-08)
  if (!companyId) {
    console.error('[bookingPolicy] reservation without companyId', reservationId);
    await rejectNewReservation(reservationId, 'bookingPolicy', 'no companyId');
    return true;
  }

  const companySnap = await admin.firestore().collection('companies').doc(companyId).get();
  if (!companySnap.exists && !WAWA_LEGACY_IDS.has(companyId.toLowerCase())) {
    console.error('[bookingPolicy] unknown company', { reservationId, companyId });
    await rejectNewReservation(reservationId, 'bookingPolicy', `unknown company=${companyId}`);
    return true;
  }
  if (!companySnap.exists) return false;

  const departureDate = resolveDepartureDate(data);
  if (!departureDate) return false;
  const company = (companySnap.data() || {}) as PolicyCompany;

  if (company.isOpen === false) {
    await rejectNewReservation(reservationId, 'bookingPolicy', `closed company=${companyId}`);
    return true;
  }

  if (company.sameDayBookingBlocked === true && departureDate === kstTodayYmd()) {
    await rejectNewReservation(
      reservationId,
      'bookingPolicy',
      `same-day company=${companyId} dep=${departureDate}`
    );
    return true;
  }

  const lead = normalizeLeadHours(company.bookingLeadHours);
  if (lead > 0) {
    const departureTime = String(data.departureTime || '').trim().slice(0, 5);
    if (intakeLeadClosed(departureDate, departureTime, lead)) {
      await rejectNewReservation(
        reservationId,
        'bookingPolicy',
        `lead company=${companyId} dep=${departureDate} ${departureTime} lead=${lead}`
      );
      return true;
    }
  }

  if (sideClosed(company, data.isIndoor !== false, departureDate)) {
    await rejectNewReservation(
      reservationId,
      'bookingPolicy',
      `blocked company=${companyId} dep=${departureDate}`
    );
    return true;
  }

  if (
    String(data.createdBy || '').trim() === 'homepage' &&
    homepageSideClosed(company, data.isIndoor !== false)
  ) {
    await rejectNewReservation(
      reservationId,
      'bookingPolicy',
      `homepage-closed company=${companyId} side=${data.isIndoor !== false ? 'indoor' : 'outdoor'}`
    );
    return true;
  }

  if (
    String(data.createdBy || '').trim() === 'airpick-b2c' &&
    airpickSideClosed(company, data.isIndoor !== false, departureDate)
  ) {
    await rejectNewReservation(
      reservationId,
      'bookingPolicy',
      `airpick-closed company=${companyId} dep=${departureDate}`
    );
    return true;
  }

  if (scheduleBlockOverrideHonored(data)) return false;

  const hit = matchScheduleBlock(company.scheduleBlocks, data);
  if (!hit) return false;

  await rejectNewReservation(
    reservationId,
    'bookingPolicy',
    `schedule company=${companyId} ${hit.leg} ${hit.date} ${hit.terminal}`
  );
  return true;
}
