import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

import { quotePrice, pricingCompanyFromDoc, type Handoff, type Terminal } from '../pricing/quote';
import { enforceBookingPolicyOnCreate } from '../bookingPolicy';
import { enforceParkingCapacityOnCreate } from '../parkingCapacity';
import { enforceHourlyCapacityOnCreate } from '../hourlyCapacity';
import { enforceDailyIntakeOnCreate } from '../dailyIntakeCapacity';
import { parkingCapCompanyDocId } from '../parkingOccupancy';
import { recordServerError } from '../ops/errorReports';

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
 * 지금은 손님 사이트(airpick-b2c)만 받는다. 업체 홈페이지(HP)·직원 접수(ST)는 다음 단계.
 */

export const WINDOW_MARK_COLLECTION = 'reservationWindow';
const LOCK_COLLECTION = 'reservationLocks';
const REQUEST_COLLECTION = 'reservationRequests';
const NUMBER_COLLECTION = 'reservationNumbers';

const CHANNELS = {
  'airpick-b2c': { prefix: 'AP' },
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
  const rand = Array.from(require('crypto').randomBytes(8) as Buffer, (b: number) =>
    b.toString(16).padStart(2, '0')
  ).join('');
  return `res_${Date.now()}_${rand}`;
}

function newReceiptToken(): string {
  return (require('crypto').randomBytes(6) as Buffer).toString('hex');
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
  if (!/^[0-9-]{9,20}$/.test(phone)) throw new WindowError(400, 'bad_phone');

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
    departureFlight: str(raw.departureFlight, 12),
    arrivalFlight: str(raw.arrivalFlight, 12),
    departureAirline: str(raw.departureAirline, 40),
    arrivalAirline: str(raw.arrivalAirline, 40),
    destination: str(raw.destination, 60),
    customerNotes: str(raw.customerNotes, 500),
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

export type WindowInput = {
  uid: string;
  signInProvider: string;
  channel: Channel;
  requestId: string;
  expectedTotal: number | null;
  fields: ReturnType<typeof readCustomerFields>;
};

export type WindowResult = {
  id: string;
  bookingNo: string;
  totalPrice: number;
  listPrice: number;
  repeated?: boolean;
};

export async function createReservationThroughWindow(input: WindowInput): Promise<WindowResult> {
  const db = admin.firestore();
  const f = input.fields;
  const member = Boolean(input.signInProvider) && input.signInProvider !== 'anonymous';
  if (!member && !/^\d{4}$/.test(f.reservationPassword)) throw new WindowError(400, 'missing_password');

  const companySnap = await db.collection('companies').doc(f.companyId).get();
  if (!companySnap.exists) throw new WindowError(404, 'company_not_found');
  const company = (companySnap.data() || {}) as Record<string, unknown>;
  const companyName = str(company.name, 80) || f.companyId;

  // 인계 방식·상품 — 손님 사이트 BookingModal 과 같은 규칙
  const product = findProduct(company, f.parkingProductId);
  const handoff: Handoff = f.faceToFace ? 'face' : product ? 'drop' : 'none';

  let affiliate: { code: string; customerDiscountWon: number; referrerCreditWon: number } | null = null;
  if (f.affiliateCode && company.isAirpickPartner !== false && /^[a-z0-9_-]+$/.test(f.affiliateCode)) {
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

  // 손님이 화면에서 본 금액과 다르면 저장하지 않고 새 금액을 알려 준다
  if (input.expectedTotal !== null && input.expectedTotal !== quote.total) {
    throw new WindowError(409, 'price_changed', { totalPrice: quote.total, listPrice: quote.listPrice });
  }

  const now = new Date();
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
    receiptToken: newReceiptToken(),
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

  const requestRef = db
    .collection(REQUEST_COLLECTION)
    .doc(`${input.uid}_${input.requestId}`.slice(0, 200));
  const lockRef = db.collection(LOCK_COLLECTION).doc(parkingCapCompanyDocId(f.companyId) || f.companyId);
  const prefix = CHANNELS[input.channel].prefix;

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
        repeated: true,
      };
    }

    const id = newReservationId();
    // 업체 줄을 잡은 뒤에 센다 — 같은 업체 다른 요청은 이 트랜잭션이 끝날 때까지 기다렸다가 다시 센다
    const blocked = await firstBlock(id, reservation);
    if (blocked) throw new WindowError(409, blocked);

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
    tx.set(requestRef, {
      reservationId: id,
      bookingNo,
      totalPrice: quote.total,
      listPrice: quote.listPrice,
      createdAt: stamp,
    });
    tx.set(lockRef, { lastAt: stamp, lastId: id });
    return { id, bookingNo, totalPrice: quote.total, listPrice: quote.listPrice };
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
  { region: 'asia-northeast3', cors: true, concurrency: 20 },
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
      const expected = body.expectedTotal;
      const result = await createReservationThroughWindow({
        uid: decoded.uid,
        signInProvider: String(decoded.firebase?.sign_in_provider || ''),
        channel: channel as Channel,
        requestId,
        expectedTotal: typeof expected === 'number' && Number.isFinite(expected) ? Math.round(expected) : null,
        fields: readCustomerFields((body.reservation ?? {}) as Record<string, unknown>),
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
