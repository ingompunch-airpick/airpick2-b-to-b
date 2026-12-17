import * as admin from 'firebase-admin';
import { randomBytes } from 'crypto';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

import { quotePrice, pricingCompanyFromDoc, type Handoff, type Terminal } from '../pricing/quote';
import { enforceBookingPolicyOnCreate } from '../bookingPolicy';
import { enforceParkingCapacityOnCreate } from '../parkingCapacity';
import { enforceHourlyCapacityOnCreate } from '../hourlyCapacity';
import { enforceDailyIntakeOnCreate } from '../dailyIntakeCapacity';
import { parkingCapCompanyDocId } from '../parkingOccupancy';
import { recordServerError } from '../ops/errorReports';
import { staffCanAccessCompany } from './staffAccess';
import {
  bookingRateDoc,
  bookingRateKeys,
  bookingRateRef,
  nextBookingRate,
} from './bookingRateLimit';
import {
  changeReservationThroughWindow,
  readScheduleChanges,
  reservationCompanyId,
} from './changeReservation';

/**
 * 예약 만들기 창구 (2026-12-15, 기초 공사 3단계).
 *
 * 화면은 "이 업체·날짜·차·사람으로 예약해 주세요"만 보낸다.
 * 서버가 요금 계산 → 마감·자리 확인 → 예약번호 발급 → 저장을 한 번에 하고,
 * 하나라도 안 되면 저장하지 않고 이유를 돌려준다.
 *
 * - 같은 업체 예약은 reservationLocks/{업체} 문서로 줄을 세워, 마지막 한 자리를 두 명이 동시에 잡지 못한다.
 * - 같은 요청(requestId)을 두 번 보내도 예약은 하나만 생긴다.
 * - 저장 형식(칸 이름)은 손님 사이트가 직접 저장하던 것과 똑같다. 알림톡·시트·통계는 지금처럼 트리거가 한다.
 * - 되돌리기 스위치: ops/bookingWindow 의 enabled 를 false 로 두면 window_off 를 돌려주고, 화면은 옛 길(직접 저장)로 간다.
 *
 * 받는 곳: 손님 사이트(airpick-b2c, AP-) · 업체 홈페이지(homepage, HP-) · 직원 현장·전화 접수(b2b, ST-) (12/16).
 * 업체 홈페이지는 예전처럼 비밀번호 없이(접수증 링크로 확인) 받고, 인계 방식·공항은 예전 저장 칸 그대로 둔다.
 * 직원 접수는 로그인한 그 업체 직원·본사만. 마감·만차여도 직원이 확인하면 받고(누가·왜 기록), 금액을 직접 정할 수 있다.
 * 예약 바꾸기(날짜·연장·실내외·터미널)는 changeReservation.ts — 같은 서버 함수가 action: 'change' 로 받는다.
 */

export const WINDOW_MARK_COLLECTION = 'reservationWindow';
const LOCK_COLLECTION = 'reservationLocks';
const REQUEST_COLLECTION = 'reservationRequests';
const NUMBER_COLLECTION = 'reservationNumbers';

const CHANNELS = {
  'airpick-b2c': { prefix: 'AP' },
  homepage: { prefix: 'HP' },
  b2b: { prefix: 'ST' },
} as const;
type Channel = keyof typeof CHANNELS;

/** 헷갈리는 0·O·1·I 를 뺀 글자 — 손님 사이트 bookingNo.ts 와 같다 */
const SUFFIX_CHARS = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export class WindowError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(code);
  }
}

function kstMonthDay(now = new Date()): string {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return `${String(kst.getUTCMonth() + 1).padStart(2, '0')}${String(kst.getUTCDate()).padStart(2, '0')}`;
}

export function makeBookingNo(prefix: string, now = new Date(), rand: () => number = Math.random): string {
  let suffix = '';
  for (let i = 0; i < 4; i++) suffix += SUFFIX_CHARS[Math.floor(rand() * SUFFIX_CHARS.length)];
  return `${prefix}-${kstMonthDay(now)}-${suffix}`;
}

function newReservationId(): string {
  return `res_${Date.now()}_${randomBytes(8).toString('hex')}`;
}

function newReceiptToken(): string {
  return randomBytes(6).toString('hex');
}

function str(value: unknown, max: number): string {
  if (value === null || value === undefined) return '';
  return String(value).trim().slice(0, max);
}

function won(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(/,/g, ''));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.round(n), 1_000_000);
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 화면이 보낸 값에서 손님이 정할 수 있는 칸만 골라 검사한다. 금액·상태·번호·작성자는 서버가 정한다 */
export function readCustomerFields(raw: Record<string, unknown>) {
  const companyId = str(raw.companyId, 80);
  const departureDate = str(raw.departureDate, 10);
  const arrivalDate = str(raw.arrivalDate, 10);
  const departureTime = str(raw.departureTime, 5);
  const arrivalTime = str(raw.arrivalTime, 5);
  const departureTerminal = str(raw.departureTerminal, 2) as Terminal;
  const arrivalTerminal = (str(raw.arrivalTerminal, 2) || departureTerminal) as Terminal;

  if (!companyId || /[/]/.test(companyId)) throw new WindowError(400, 'bad_company');
  if (!YMD.test(departureDate) || !YMD.test(arrivalDate)) throw new WindowError(400, 'bad_date');
  if (!HM.test(departureTime) || !HM.test(arrivalTime)) throw new WindowError(400, 'bad_time');
  if (!['T1', 'T2'].includes(departureTerminal) || !['T1', 'T2'].includes(arrivalTerminal)) {
    throw new WindowError(400, 'bad_terminal');
  }
  if (`${arrivalDate} ${arrivalTime}` <= `${departureDate} ${departureTime}`) {
    throw new WindowError(400, 'bad_order');
  }

  const userName = str(raw.userName, 40);
  const phone = str(raw.phone, 20);
  const carNumber = str(raw.carNumber, 20);
  const carModel = str(raw.carModel, 40);
  if (!userName || !phone || !carNumber) throw new WindowError(400, 'missing_customer');
  const phoneDigits = phone.replace(/\D/g, '');
  if (phoneDigits.length < 9 || phoneDigits.length > 12) throw new WindowError(400, 'bad_phone');

  return {
    companyId,
    departureDate,
    departureTime,
    departureTerminal,
    arrivalDate,
    arrivalTime,
    arrivalTerminal,
    isIndoor: raw.isIndoor !== false,
    userName,
    phone,
    carNumber,
    carModel,
    carNumberTail: str(raw.carNumberTail, 4),
    departureFlight: str(raw.departureFlight, 20),
    arrivalFlight: str(raw.arrivalFlight, 20),
    departureAirline: str(raw.departureAirline, 40),
    arrivalAirline: str(raw.arrivalAirline, 40),
    destination: str(raw.destination, 60),
    customerNotes: str(raw.customerNotes, 2000),
    reservationPassword: str(raw.reservationPassword, 4),
    faceToFace: raw.faceToFace === true,
    parkingProductId: str(raw.parkingProductId, 60),
    affiliateCode: str(raw.affiliateCode, 40).toLowerCase(),
    marketingOptIn: raw.marketingOptIn === true,
    payOnline: raw.payOnline === true,
    heardFrom: str(raw.heardFrom, 80),
    acquisitionDevice: raw.acquisitionDevice === 'pc' ? 'pc' : 'mobile',
    internalTest: raw.internalTest === true,
    acquisition: readAcquisition(raw.acquisition),
    handoffType: HANDOFF_TYPES.has(str(raw.handoffType, 20)) ? str(raw.handoffType, 20) : '',
  };
}

/** 업체 홈페이지가 업체 상품대로 정해 보내는 인계 방식 — 요금에는 안 들어간다(예전 홈페이지와 같게) */
const HANDOFF_TYPES = new Set(['curb', 'drop', 'meet_greet']);

/** 업체 이름 표시 — 직원 화면 utils/companyDisplay.ts formatPartnerDisplayName 과 같다 (홈페이지 예약 저장용) */
export function partnerDisplayName(name: string, companyId: string): string {
  const id = companyId.trim().toLowerCase();
  const raw = name.trim();
  if (id === 'wawa' || id === 'wawa_valet' || raw.includes('와와')) return '와와발렛';
  if (id === 'gayu' || id === 'gayu_partner' || raw.includes('가유')) return '가유';
  if (id === 'airpick') return '에어픽';
  return (
    raw
      .replace(/🏢\s*/g, '')
      .replace(/\(본사\)/g, '')
      .replace(/\(직영\)/g, '')
      .replace(/주차장/g, '')
      .replace(/\s+/g, ' ')
      .trim() || companyId || raw || '업체'
  );
}

/** 직원 화면 utils/airport.ts normalizeAirportId 와 같다 */
function airportId(value: unknown): 'ICN' | 'GMP' {
  return String(value || '').trim().toUpperCase() === 'GMP' ? 'GMP' : 'ICN';
}

/** 직원이 확인하고 넘긴 이유 — 직원 화면 SearchReceptionView 의 askOverride 이유와 같다 */
const OVERRIDE_REASONS = new Set([
  'side_closed',
  'company_closed',
  'same_day_blocked',
  'lead_closed',
  'capacity_full',
  'schedule_block',
  /** 서버가 마감으로 본 것을 직원이 확인 (화면이 미리 못 잡은 경우) */
  'policy_closed',
]);

/** 서버가 걸린 이유 → 직원이 이미 확인한 이유 중 하나면 통과 */
export const BLOCK_COVERED_BY: Record<string, string[]> = {
  closed: ['side_closed', 'company_closed', 'same_day_blocked', 'lead_closed', 'schedule_block', 'policy_closed'],
  parking_full: ['capacity_full'],
  hour_full: ['capacity_full'],
  day_full: ['capacity_full'],
};

export function overrideCovers(block: string, reasons: string[]): boolean {
  return (BLOCK_COVERED_BY[block] || []).some((r) => reasons.includes(r));
}

export type StaffOptions = {
  /** 접수한 사람 이름 (직원 이름 · 업체 마스터 · 본사 마스터) */
  operator: string;
  /** 직원이 정한 금액. 없으면 서버 계산 */
  manualPrice: number | null;
  /** 직원이 확인하고 넘긴 이유들 */
  overrideReasons: string[];
  /** 일정 막기 확인 (관리자) */
  scheduleBlockOverride: boolean;
  /** 화면이 미리 정한 예약 ID — 연결이 끊겨 예전 길로 저장해도 같은 문서가 되게 */
  reservationId: string;
  /** 예약 바꾸기: 직원이 금액을 자동 계산으로 둠 (예전 수동 금액이었어도 다시 계산) */
  autoPrice: boolean;
};

export function readStaffOptions(raw: unknown): StaffOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const manual = typeof o.manualPrice === 'number' && Number.isFinite(o.manualPrice) ? won(o.manualPrice) : null;
  const reasons = Array.isArray(o.overrideReasons)
    ? [...new Set(o.overrideReasons.map((r) => String(r)).filter((r) => OVERRIDE_REASONS.has(r)))]
    : [];
  const id = str(o.reservationId, 60);
  return {
    operator: str(o.operator, 40) || '업체 직원',
    manualPrice: manual,
    overrideReasons: reasons,
    scheduleBlockOverride: o.scheduleBlockOverride === true,
    reservationId: /^res_\d{10,16}_[0-9a-f]{16}$/.test(id) ? id : '',
    autoPrice: o.autoPrice === true,
  };
}

function readAcquisition(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, string> = {};
  let n = 0;
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (n >= 30) break;
    if (!/^acquisition[A-Za-z]{1,40}$/.test(key) || typeof v !== 'string') continue;
    const text = v.trim().slice(0, 300);
    if (!text) continue;
    out[key] = text;
    n += 1;
  }
  return out;
}

type Product = { id?: unknown; type?: unknown; meet?: unknown; drop?: unknown };

function findProduct(company: Record<string, unknown>, id: string): Product | null {
  if (!id || !Array.isArray(company.parkingProducts)) return null;
  return (company.parkingProducts as Product[]).find((p) => p && String(p.id) === id) ?? null;
}

const SERVICE_TYPES = new Set(['valet', 'walk', 'shuttle', 'official']);

/** 걸린 검사 → 손님에게 보여 줄 이유 */
async function firstBlock(id: string, data: Record<string, unknown>): Promise<string | null> {
  const dry = { dryRun: true };
  if (await enforceBookingPolicyOnCreate(id, data, dry)) return 'closed';
  if (await enforceParkingCapacityOnCreate(id, data, dry)) return 'parking_full';
  if (await enforceHourlyCapacityOnCreate(id, data, dry)) return 'hour_full';
  if (await enforceDailyIntakeOnCreate(id, data, dry)) return 'day_full';
  return null;
}

/** 손님 사이트(airpick-b2c) 예약 — 12/15 창구 첫 버전 그대로 */
function customerSiteReservation(
  input: WindowInput,
  f: WindowInput['fields'],
  ctx: { member: boolean; companyName: string; quote: ReturnType<typeof quotePrice>; product: Product | null; affiliate: { code: string; customerDiscountWon: number; referrerCreditWon: number } | null; receiptToken: string; now: Date }
): Record<string, unknown> {
  const { member, companyName, quote, product, affiliate, receiptToken, now } = ctx;
  const reservation: Record<string, unknown> = {
    userId: input.uid || 'guest',
    ...(member ? { memberProvider: 'kakao' } : {}),
    companyId: f.companyId,
    companyName,
    userName: f.userName,
    carModel: f.carModel,
    carNumber: f.carNumber,
    ...(f.carNumberTail ? { carNumberTail: f.carNumberTail } : {}),
    phone: f.phone,
    departureDate: f.departureDate,
    departureTime: f.departureTime,
    departureTerminal: f.departureTerminal,
    arrivalDate: f.arrivalDate,
    arrivalTime: f.arrivalTime,
    arrivalTerminal: f.arrivalTerminal,
    totalPrice: quote.total,
    listPrice: quote.listPrice,
    status: 'pending',
    createdAt: now.toISOString(),
    createdBy: input.channel,
    receiptToken,
    paymentMethod: 'unpaid',
    ...(f.payOnline ? { paymentRequested: true } : {}),
    isIndoor: quote.isIndoor,
    scratchPhotos: { synced: false },
    departureFlight: f.departureFlight,
    arrivalFlight: f.arrivalFlight,
    serviceType: product && SERVICE_TYPES.has(String(product.type)) ? String(product.type) : 'valet',
    acquisitionDevice: f.acquisitionDevice,
    ...f.acquisition,
  };
  if (f.departureAirline) reservation.departureAirline = f.departureAirline;
  if (f.arrivalAirline) reservation.arrivalAirline = f.arrivalAirline;
  if (f.destination) reservation.destination = f.destination;
  if (f.customerNotes) reservation.customerNotes = f.customerNotes;
  if (!member && f.reservationPassword) reservation.reservationPassword = f.reservationPassword;
  if (f.faceToFace) {
    reservation.faceToFace = true;
    if (quote.valetFee > 0) reservation.valetFee = quote.valetFee;
    reservation.handoffType = 'curb';
  } else if (product) {
    reservation.handoffType = 'drop';
  }
  if (product) {
    reservation.parkingProductId = String(product.id);
    if (quote.dropFee > 0) reservation.dropFee = quote.dropFee;
  }
  if (affiliate) {
    reservation.affiliateCode = affiliate.code;
    reservation.affiliateCustomerDiscountWon = quote.affiliateDiscountWon;
    reservation.affiliateReferrerCreditWon = affiliate.referrerCreditWon;
  }
  if (f.marketingOptIn) reservation.marketingOptIn = true;
  if (f.heardFrom) reservation.heardFrom = f.heardFrom;
  if (f.internalTest) reservation.internalTest = true;
  return reservation;
}

/**
 * 업체 홈페이지(/h/업체) 예약 — 예전 HomepageBookingPage 가 직접 저장하던 칸과 같게.
 * 금액만 서버가 정하고, 예약번호(HP-)가 새로 붙는다.
 */
function homepageReservation(
  input: WindowInput,
  f: WindowInput['fields'],
  ctx: { company: Record<string, unknown>; quote: ReturnType<typeof quotePrice>; receiptToken: string; now: Date }
): Record<string, unknown> {
  const { company, quote, receiptToken, now } = ctx;
  const reservation: Record<string, unknown> = {
    userId: input.uid || 'guest',
    companyId: f.companyId,
    companyName: partnerDisplayName(str(company.name, 80), f.companyId),
    airport: airportId(company.airport),
    userName: f.userName,
    phone: f.phone,
    carModel: f.carModel,
    carNumber: f.carNumber.replace(/\s+/g, ''),
    departureDate: f.departureDate,
    departureTime: f.departureTime,
    departureTerminal: f.departureTerminal,
    arrivalDate: f.arrivalDate,
    arrivalTime: f.arrivalTime,
    arrivalTerminal: f.arrivalTerminal,
    totalPrice: quote.total,
    status: 'pending',
    createdAt: now.toISOString(),
    createdBy: 'homepage',
    receiptToken,
    paymentMethod: 'unpaid',
    isIndoor: quote.isIndoor,
    startDate: `${f.departureDate} ${f.departureTime}`,
    endDate: `${f.arrivalDate} ${f.arrivalTime}`,
    scratchPhotos: { synced: false },
    departureAirline: f.departureAirline,
    departureFlight: f.departureFlight.toUpperCase(),
    arrivalAirline: f.arrivalAirline,
    arrivalFlight: f.arrivalFlight.toUpperCase(),
    ...f.acquisition,
  };
  if (f.handoffType) reservation.handoffType = f.handoffType;
  if (f.destination) reservation.destination = f.destination;
  if (f.customerNotes) {
    reservation.customerNotes = f.customerNotes;
    reservation.userRequest = f.customerNotes;
  }
  if (f.internalTest) reservation.internalTest = true;
  return reservation;
}

/**
 * 직원 현장·전화 접수(createdBy b2b) — 예전 SearchReceptionView 가 직접 저장하던 칸과 같게.
 * 금액은 서버 계산, 직원이 정했으면 그 금액(priceManual). 예약번호(ST-)가 새로 붙는다.
 */
function staffReservation(
  input: WindowInput,
  f: WindowInput['fields'],
  ctx: {
    company: Record<string, unknown>;
    quote: ReturnType<typeof quotePrice>;
    receiptToken: string;
    now: Date;
    staff: StaffOptions;
  }
): Record<string, unknown> {
  const { company, quote, receiptToken, now, staff } = ctx;
  const totalPrice = staff.manualPrice !== null ? staff.manualPrice : quote.total;
  const at = now.toISOString();
  const reservation: Record<string, unknown> = {
    userId: input.uid || 'anonymous_guest',
    companyId: f.companyId,
    companyName: partnerDisplayName(str(company.name, 80), f.companyId) || str(company.name, 80),
    airport: airportId(company.airport),
    userName: f.userName,
    carModel: f.carModel,
    carNumber: f.carNumber,
    phone: f.phone,
    departureDate: f.departureDate,
    departureTime: f.departureTime,
    departureTerminal: f.departureTerminal,
    arrivalDate: f.arrivalDate,
    arrivalTime: f.arrivalTime,
    arrivalTerminal: f.arrivalTerminal,
    totalPrice,
    priceManual: staff.manualPrice !== null && staff.manualPrice !== quote.total,
    status: 'pending',
    createdAt: at,
    createdBy: 'b2b',
    createdByOperator: staff.operator,
    updatedBy: staff.operator,
    paymentMethod: 'unpaid',
    receiptCode: `177020${Math.floor(1000 + Math.random() * 9000)}_BEIAKF`,
    receiptToken,
    scratchPhotos: { synced: false },
    isIndoor: quote.isIndoor,
    startDate: `${f.departureDate} ${f.departureTime}`,
    endDate: `${f.arrivalDate} ${f.arrivalTime}`,
  };
  if (staff.scheduleBlockOverride) reservation.scheduleBlockOverride = true;
  if (staff.overrideReasons.length) {
    reservation.intakeOverride = { reasons: staff.overrideReasons, by: staff.operator, at };
  }
  if (f.handoffType) reservation.handoffType = f.handoffType;
  if (f.departureAirline) reservation.departureAirline = f.departureAirline;
  if (f.departureFlight) reservation.departureFlight = f.departureFlight;
  if (f.arrivalAirline) reservation.arrivalAirline = f.arrivalAirline;
  if (f.arrivalFlight) reservation.arrivalFlight = f.arrivalFlight;
  if (f.destination) reservation.destination = f.destination;
  if (f.customerNotes) {
    reservation.customerNotes = f.customerNotes;
    reservation.userRequest = f.customerNotes;
  }
  if (/^\d{4}$/.test(f.reservationPassword)) reservation.reservationPassword = f.reservationPassword;
  return reservation;
}

export type WindowInput = {
  uid: string;
  signInProvider: string;
  channel: Channel;
  requestId: string;
  expectedTotal: number | null;
  fields: ReturnType<typeof readCustomerFields>;
  /** 직원 접수(b2b)만 */
  staff?: StaffOptions;
};

export type WindowResult = {
  id: string;
  bookingNo: string;
  totalPrice: number;
  listPrice: number;
  /** 접수증 링크용 — 업체 홈페이지 완료 화면이 쓴다 */
  receiptToken: string;
  repeated?: boolean;
};

export async function createReservationThroughWindow(input: WindowInput): Promise<WindowResult> {
  const db = admin.firestore();
  const f = input.fields;
  const member = Boolean(input.signInProvider) && input.signInProvider !== 'anonymous';
  const homepage = input.channel === 'homepage';
  const staff = input.channel === 'b2b' ? input.staff ?? readStaffOptions({}) : null;
  // 업체 홈페이지·직원 접수는 예전부터 비밀번호 없이 받는다 (접수증 링크로 확인, 직원은 넣어 줄 수도 있음)
  if (!homepage && !staff && !member && !/^\d{4}$/.test(f.reservationPassword)) {
    throw new WindowError(400, 'missing_password');
  }

  const companySnap = await db.collection('companies').doc(f.companyId).get();
  if (!companySnap.exists) throw new WindowError(404, 'company_not_found');
  const company = (companySnap.data() || {}) as Record<string, unknown>;
  // 본사가 정지한 업체 — 손님 사이트·업체 홈페이지 예약을 받지 않는다 (점검 서-12).
  // 직원 접수는 아래 마감 검사에서 「업체 마감」으로 걸리고, 본사가 확인하면 넘길 수 있다
  if (!staff && company.status === 'suspended') throw new WindowError(409, 'suspended');
  const companyName = str(company.name, 80) || f.companyId;

  // 인계 방식·상품 — 손님 사이트 BookingModal 과 같은 규칙. 업체 홈페이지는 상품·대면 요금 없이 기본 요금만(예전과 같게)
  const plainChannel = homepage || Boolean(staff);
  const product = plainChannel ? null : findProduct(company, f.parkingProductId);
  const handoff: Handoff = plainChannel ? 'none' : f.faceToFace ? 'face' : product ? 'drop' : 'none';

  let affiliate: { code: string; customerDiscountWon: number; referrerCreditWon: number } | null = null;
  if (!plainChannel && f.affiliateCode && company.isAirpickPartner !== false && /^[a-z0-9_-]+$/.test(f.affiliateCode)) {
    const aff = await db.collection('affiliates').doc(f.affiliateCode).get();
    if (aff.exists && aff.data()?.status !== 'suspended') {
      affiliate = {
        code: f.affiliateCode,
        customerDiscountWon: won(aff.data()?.customerDiscountWon),
        referrerCreditWon: won(aff.data()?.referrerCreditWon),
      };
    }
  }

  const quote = quotePrice({
    company: pricingCompanyFromDoc(f.companyId, company),
    departureDate: f.departureDate,
    departureTime: f.departureTime,
    arrivalDate: f.arrivalDate,
    arrivalTime: f.arrivalTime,
    isIndoor: f.isIndoor,
    departureTerminal: f.departureTerminal,
    arrivalTerminal: f.arrivalTerminal,
    handoff,
    affiliateDiscountWon: affiliate?.customerDiscountWon ?? 0,
  });

  // 손님이 화면에서 본 금액과 다르면 저장하지 않고 새 금액을 알려 준다 (직원이 금액을 직접 정했으면 그 금액)
  if (!(staff && staff.manualPrice !== null) && input.expectedTotal !== null && input.expectedTotal !== quote.total) {
    throw new WindowError(409, 'price_changed', { totalPrice: quote.total, listPrice: quote.listPrice });
  }

  const now = new Date();
  const receiptToken = newReceiptToken();
  const reservation = staff
    ? staffReservation(input, f, { company, quote, receiptToken, now, staff })
    : homepage
      ? homepageReservation(input, f, { company, quote, receiptToken, now })
      : customerSiteReservation(input, f, { member, companyName, quote, product, affiliate, receiptToken, now });

  const requestRef = db
    .collection(REQUEST_COLLECTION)
    .doc(`${input.uid}_${input.requestId}`.slice(0, 200));
  const lockRef = db.collection(LOCK_COLLECTION).doc(parkingCapCompanyDocId(f.companyId) || f.companyId);
  const prefix = CHANNELS[input.channel].prefix;
  // 로그인 없이 부를 수 있는 창구만 상한을 센다 (bookingRateLimit.ts). 직원 접수는 세지 않는다
  const rateKeys = staff ? [] : bookingRateKeys({ uid: input.uid, phone: f.phone, companyId: f.companyId });
  const rateRefs = rateKeys.map(bookingRateRef);

  return db.runTransaction(async (tx) => {
    // 읽기 먼저 (같은 요청 · 업체 줄)
    const [prior] = await Promise.all([tx.get(requestRef), tx.get(lockRef)]);
    if (prior.exists) {
      const p = prior.data() || {};
      return {
        id: String(p.reservationId),
        bookingNo: String(p.bookingNo),
        totalPrice: Number(p.totalPrice) || 0,
        listPrice: Number(p.listPrice) || 0,
        receiptToken: String(p.receiptToken || ''),
        repeated: true,
      };
    }

    // 예약 상한 — 상한이면 저장하지 않는다. 마감·만차로 막혀 저장하지 않은 요청은 세지 않는다
    const rateNow = Date.now();
    const rateSnaps = rateRefs.length ? await tx.getAll(...rateRefs) : [];
    const rateNext = rateSnaps.map((snap, i) => nextBookingRate(rateKeys[i].scope, snap.data(), rateNow));
    const overScope = rateKeys.find((_, i) => rateNext[i] === null)?.scope;
    if (overScope) {
      logger.warn('createReservation_rate_limited', { scope: overScope, channel: input.channel, companyId: f.companyId });
      throw new WindowError(429, 'too_many');
    }

    const id = staff?.reservationId || newReservationId();
    if (staff?.reservationId) {
      const taken = await tx.get(db.collection('reservations').doc(id));
      if (taken.exists) throw new WindowError(409, 'id_taken');
    }
    // 업체 줄을 잡은 뒤에 센다 — 같은 업체 다른 요청은 이 트랜잭션이 끝날 때까지 기다렸다가 다시 센다
    const blocked = await firstBlock(id, reservation);
    // 직원 접수는 직원이 이미 확인한 이유면 받는다 (12/14 대표 결정). 아니면 이유를 돌려줘 화면이 물어보게 한다
    if (blocked && !(staff && overrideCovers(blocked, staff.overrideReasons))) {
      throw new WindowError(409, blocked);
    }

    let bookingNo = '';
    for (let i = 0; i < 8 && !bookingNo; i++) {
      const candidate = makeBookingNo(prefix, now);
      const [numberSnap, legacy] = await Promise.all([
        tx.get(db.collection(NUMBER_COLLECTION).doc(candidate)),
        tx.get(db.collection('reservations').where('bookingNo', '==', candidate).limit(1)),
      ]);
      if (!numberSnap.exists && legacy.empty) bookingNo = candidate;
    }
    if (!bookingNo) throw new WindowError(503, 'number_busy');

    const doc = { ...reservation, bookingNo };
    const stamp = now.toISOString();
    tx.create(db.collection('reservations').doc(id), doc);
    tx.create(db.collection(NUMBER_COLLECTION).doc(bookingNo), { reservationId: id, createdAt: stamp });
    tx.set(db.collection(WINDOW_MARK_COLLECTION).doc(id), { createdAt: stamp, channel: input.channel });
    // 저장한 금액 (직원이 금액을 정했으면 그 금액)
    const savedTotal = Number(reservation.totalPrice) || 0;
    tx.set(requestRef, {
      reservationId: id,
      bookingNo,
      totalPrice: savedTotal,
      listPrice: quote.listPrice,
      receiptToken,
      createdAt: stamp,
    });
    tx.set(lockRef, { lastAt: stamp, lastId: id });
    rateRefs.forEach((ref, i) => tx.set(ref, bookingRateDoc(rateKeys[i].scope, rateNext[i]!)));
    return { id, bookingNo, totalPrice: savedTotal, listPrice: quote.listPrice, receiptToken };
  });
}

/** 트리거가 묻는다: 창구가 이미 마감·자리를 보고 만든 예약인가 */
export async function createdThroughWindow(reservationId: string): Promise<boolean> {
  const snap = await admin.firestore().collection(WINDOW_MARK_COLLECTION).doc(reservationId).get();
  return snap.exists;
}

async function windowEnabled(): Promise<boolean> {
  const snap = await admin.firestore().doc('ops/bookingWindow').get();
  return !(snap.exists && snap.data()?.enabled === false);
}

export const createReservation = onRequest(
  // 1대는 항상 깨워 둔다(첫 손님 4~9초 대기 방지, 12/16). 봇이 몰려도 서버가 끝없이 늘지 않게 상한.
  { region: 'asia-northeast3', cors: true, minInstances: 1, maxInstances: 10 },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'method_not_allowed' });
      return;
    }
    try {
      if (!(await windowEnabled())) {
        res.status(503).json({ error: 'window_off' });
        return;
      }
      const header = String(req.get('authorization') || '');
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'login_required' });
        return;
      }
      let decoded: admin.auth.DecodedIdToken;
      try {
        decoded = await admin.auth().verifyIdToken(token);
      } catch {
        res.status(401).json({ error: 'login_required' });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;

      // 예약 바꾸기 (직원·본사만)
      if (str(body.action, 20) === 'change') {
        const reservationId = str(body.reservationId, 80);
        const companyId = await reservationCompanyId(reservationId);
        if (!(await staffCanAccessCompany(decoded, companyId))) {
          res.status(403).json({ error: 'not_staff' });
          return;
        }
        const changed = await changeReservationThroughWindow({
          reservationId,
          changes: readScheduleChanges(body.changes),
          staff: readStaffOptions(body.staff),
        });
        res.status(200).json(changed);
        return;
      }

      const channel = str(body.channel, 20) || 'airpick-b2c';
      if (!(channel in CHANNELS)) {
        res.status(400).json({ error: 'bad_channel' });
        return;
      }
      const requestId = str(body.requestId, 80);
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) {
        res.status(400).json({ error: 'bad_request_id' });
        return;
      }
      const fields = readCustomerFields((body.reservation ?? {}) as Record<string, unknown>);
      // 직원 접수는 그 업체 직원·본사 로그인만
      if (channel === 'b2b' && !(await staffCanAccessCompany(decoded, fields.companyId))) {
        res.status(403).json({ error: 'not_staff' });
        return;
      }
      const expected = body.expectedTotal;
      const result = await createReservationThroughWindow({
        uid: decoded.uid,
        signInProvider: String(decoded.firebase?.sign_in_provider || ''),
        channel: channel as Channel,
        requestId,
        expectedTotal: typeof expected === 'number' && Number.isFinite(expected) ? Math.round(expected) : null,
        fields,
        ...(channel === 'b2b' ? { staff: readStaffOptions(body.staff) } : {}),
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof WindowError) {
        res.status(err.status).json({ error: err.code, ...err.extra });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.error('createReservation_failed', { message });
      await recordServerError('reservation-window', message, []).catch(() => undefined);
      res.status(500).json({ error: 'internal' });
    }
  }
);
