import * as admin from 'firebase-admin';

import { quotePrice, pricingCompanyFromDoc, type Handoff, type Terminal } from '../pricing/quote';
import { enforceBookingPolicyOnCreate } from '../bookingPolicy';
import { enforceParkingCapacityOnCreate } from '../parkingCapacity';
import { enforceHourlyCapacityOnCreate } from '../hourlyCapacity';
import { enforceDailyIntakeOnCreate } from '../dailyIntakeCapacity';
import { parkingCapCompanyDocId } from '../parkingOccupancy';
import { WindowError, overrideCovers, type StaffOptions } from './createReservation';

/**
 * 예약 바꾸기 창구 (2026-12-16, 기초 공사 3단계 마무리).
 *
 * 직원이 날짜·시각·연장·실내외·터미널을 바꾸면 서버가
 * 1) 바뀐 것에 해당하는 마감·자리만 다시 확인하고 (자기 예약은 한 번만 센다)
 * 2) 요금을 다시 계산해 (직원이 정한 금액·수동 금액·결제 완료 금액은 그대로)
 * 3) 일정·요금을 한 번에 저장한다.
 * 걸리면 저장하지 않고 이유를 돌려주고, 직원이 확인하면(override) 기록을 남기고 저장한다.
 *
 * 이름·연락처·메모 같은 다른 칸은 지금처럼 화면이 저장한다 (규칙이 직원 수정 칸을 막아 둠).
 */

const LOCK_COLLECTION = 'reservationLocks';
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

export type ScheduleChanges = {
  departureDate?: string;
  departureTime?: string;
  arrivalDate?: string;
  arrivalTime?: string;
  isIndoor?: boolean;
  departureTerminal?: Terminal;
  arrivalTerminal?: Terminal;
};

/** 화면이 보낸 바꿀 칸 — 일정 칸만, 모양 검사 */
export function readScheduleChanges(raw: unknown): ScheduleChanges {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: ScheduleChanges = {};
  for (const key of ['departureDate', 'arrivalDate'] as const) {
    if (o[key] === undefined) continue;
    const v = String(o[key]).trim();
    if (!YMD.test(v)) throw new WindowError(400, 'bad_date');
    out[key] = v;
  }
  for (const key of ['departureTime', 'arrivalTime'] as const) {
    if (o[key] === undefined) continue;
    const v = String(o[key]).trim().slice(0, 5);
    if (!HM.test(v)) throw new WindowError(400, 'bad_time');
    out[key] = v;
  }
  for (const key of ['departureTerminal', 'arrivalTerminal'] as const) {
    if (o[key] === undefined) continue;
    const v = String(o[key]).trim();
    if (v !== 'T1' && v !== 'T2') throw new WindowError(400, 'bad_terminal');
    out[key] = v;
  }
  if (o.isIndoor !== undefined) out.isIndoor = o.isIndoor !== false;
  if (!Object.keys(out).length) throw new WindowError(400, 'nothing_to_change');
  return out;
}

function hhmm(value: unknown): string {
  return String(value || '').trim().slice(0, 5);
}

/** 예전 startDate·endDate 가 공백 구분이면 공백 유지 (직원 화면 reservationPatchGuard 와 같게) */
function joinSchedule(date: string, time: string, existing: unknown): string {
  const s = String(existing || '');
  const space = !s || (s.includes(' ') && !s.includes('T'));
  return space ? `${date} ${time || '00:00'}` : `${date}T${time || '00:00'}`;
}

/**
 * 바뀐 것에 해당하는 검사만 — 출고만 늘렸는데 입고 시간대 한도·몇 시간 전 마감으로 막히지 않게.
 * 이미 입고한 차(주차 중·출고 요청·출고 완료)는 입고 쪽 검사(마감·시간대·하루 한도)를 하지 않는다 — 지난 일을 고치는 것.
 */
export function checksFor(
  changes: ScheduleChanges,
  status: string
): { policy: boolean; parking: boolean; hourly: boolean; daily: boolean } {
  const parked = ['completed_in', 'request_out', 'completed_out'].includes(status);
  const depMoved = changes.departureDate !== undefined || changes.departureTime !== undefined;
  return {
    policy: !parked && (depMoved || changes.departureTerminal !== undefined),
    parking:
      changes.departureDate !== undefined || changes.arrivalDate !== undefined || changes.isIndoor !== undefined,
    hourly: !parked && depMoved,
    daily: !parked && changes.departureDate !== undefined,
  };
}

function handoffOf(data: Record<string, unknown>): Handoff {
  if (data.faceToFace === true) return 'face';
  if (typeof data.parkingProductId === 'string' && data.parkingProductId) return 'drop';
  return 'none';
}

function wonOf(value: unknown): number {
  const n = Math.floor(Number(value) || 0);
  return n > 0 ? n : 0;
}

export type ChangeInput = {
  reservationId: string;
  changes: ScheduleChanges;
  staff: StaffOptions;
};

export type ChangeResult = {
  id: string;
  totalPrice: number;
  /** 결제 완료·수동 금액이라 금액을 그대로 둠 */
  priceKept: boolean;
};

/** 예약을 읽어 업체 ID 를 돌려준다 (직원 확인용). 없으면 404 */
export async function reservationCompanyId(reservationId: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(reservationId)) throw new WindowError(400, 'bad_reservation');
  const snap = await admin.firestore().collection('reservations').doc(reservationId).get();
  if (!snap.exists) throw new WindowError(404, 'reservation_not_found');
  return String(snap.data()?.companyId || '');
}

export async function changeReservationThroughWindow(input: ChangeInput): Promise<ChangeResult> {
  const db = admin.firestore();
  const resRef = db.collection('reservations').doc(input.reservationId);
  const staff = input.staff;

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(resRef);
    if (!snap.exists) throw new WindowError(404, 'reservation_not_found');
    const current = (snap.data() || {}) as Record<string, unknown>;
    const companyId = String(current.companyId || '');
    const status = String(current.status || '');
    if (status === 'cancelled' || status === '취소') throw new WindowError(409, 'cancelled');

    const lockRef = db.collection(LOCK_COLLECTION).doc(parkingCapCompanyDocId(companyId) || companyId);
    const companyRef = db.collection('companies').doc(companyId);
    const [, companySnap] = await Promise.all([tx.get(lockRef), tx.get(companyRef)]);
    const company = (companySnap.data() || {}) as Record<string, unknown>;

    const c = input.changes;
    const next = {
      departureDate: c.departureDate ?? String(current.departureDate || ''),
      departureTime: c.departureTime ?? hhmm(current.departureTime),
      arrivalDate: c.arrivalDate ?? String(current.arrivalDate || ''),
      arrivalTime: c.arrivalTime ?? hhmm(current.arrivalTime),
      isIndoor: c.isIndoor ?? current.isIndoor !== false,
      departureTerminal: (c.departureTerminal ?? (current.departureTerminal === 'T2' ? 'T2' : 'T1')) as Terminal,
      arrivalTerminal: (c.arrivalTerminal ??
        (current.arrivalTerminal === 'T2' ? 'T2' : current.arrivalTerminal === 'T1' ? 'T1' : undefined) ??
        (current.departureTerminal === 'T2' ? 'T2' : 'T1')) as Terminal,
    };
    if (!YMD.test(next.departureDate) || !YMD.test(next.arrivalDate)) throw new WindowError(400, 'bad_date');
    if (`${next.arrivalDate} ${next.arrivalTime}` <= `${next.departureDate} ${next.departureTime}`) {
      throw new WindowError(400, 'bad_order');
    }

    // 바뀐 것에 해당하는 마감·자리만 다시 본다 — 자기 예약은 새 일정으로 한 번만 센다
    const merged = {
      ...current,
      ...next,
      startDate: `${next.departureDate} ${next.departureTime}`,
      endDate: `${next.arrivalDate} ${next.arrivalTime}`,
      ...(staff.scheduleBlockOverride ? { scheduleBlockOverride: true } : {}),
    };
    const want = checksFor(c, status);
    const dry = { dryRun: true };
    let blocked: string | null = null;
    if (want.policy && (await enforceBookingPolicyOnCreate(input.reservationId, merged, dry))) blocked = 'closed';
    else if (want.parking && (await enforceParkingCapacityOnCreate(input.reservationId, merged, dry))) blocked = 'parking_full';
    else if (want.hourly && (await enforceHourlyCapacityOnCreate(input.reservationId, merged, dry))) blocked = 'hour_full';
    else if (want.daily && (await enforceDailyIntakeOnCreate(input.reservationId, merged, dry))) blocked = 'day_full';
    if (blocked && !overrideCovers(blocked, staff.overrideReasons)) throw new WindowError(409, blocked);

    // 요금 — 직원이 정한 금액 > 수동 확정 금액 > 결제 완료 금액(차액은 결제 작업에서) > 서버 계산
    const paid = (current.payment as { status?: unknown } | undefined)?.status === 'paid';
    const patch: Record<string, unknown> = {
      ...next,
      startDate: joinSchedule(next.departureDate, next.departureTime, current.startDate),
      endDate: joinSchedule(next.arrivalDate, next.arrivalTime, current.endDate),
      updatedBy: staff.operator,
      updatedAt: new Date().toISOString(),
    };
    let priceKept = false;
    let totalPrice = wonOf(current.totalPrice);
    if (staff.manualPrice !== null) {
      totalPrice = staff.manualPrice;
      patch.totalPrice = totalPrice;
      patch.priceManual = true;
    } else if ((current.priceManual === true && !staff.autoPrice) || paid) {
      priceKept = true;
    } else {
      if (current.priceManual === true) patch.priceManual = false;
      const quote = quotePrice({
        company: pricingCompanyFromDoc(companyId, company),
        departureDate: next.departureDate,
        departureTime: next.departureTime,
        arrivalDate: next.arrivalDate,
        arrivalTime: next.arrivalTime,
        isIndoor: next.isIndoor,
        departureTerminal: next.departureTerminal,
        arrivalTerminal: next.arrivalTerminal,
        handoff: handoffOf(current),
        affiliateDiscountWon: wonOf(current.affiliateCustomerDiscountWon),
      });
      // 업체 요금이 비어 0이 나오면 받아 둔 금액을 덮지 않는다 (직원 화면과 같게)
      if (quote.listPrice > 0) {
        const pointsAndCoupon = wonOf(current.pointSpentWon) + wonOf(current.signupCouponWon);
        totalPrice = Math.max(0, quote.total - pointsAndCoupon);
        patch.totalPrice = totalPrice;
        if (current.listPrice !== undefined) patch.listPrice = quote.listPrice;
        if (current.valetFee !== undefined || quote.valetFee > 0) patch.valetFee = quote.valetFee;
        if (current.dropFee !== undefined || quote.dropFee > 0) patch.dropFee = quote.dropFee;
        if (current.affiliateCustomerDiscountWon !== undefined) {
          patch.affiliateCustomerDiscountWon = quote.affiliateDiscountWon;
        }
      } else {
        priceKept = true;
      }
    }
    if (staff.scheduleBlockOverride) patch.scheduleBlockOverride = true;
    if (blocked) {
      patch.changeOverride = { reasons: staff.overrideReasons, by: staff.operator, at: patch.updatedAt, block: blocked };
    }

    tx.update(resRef, patch as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>);
    tx.set(lockRef, { lastAt: patch.updatedAt, lastId: input.reservationId });
    return { id: input.reservationId, totalPrice, priceKept };
  });
}
