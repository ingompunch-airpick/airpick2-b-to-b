import type { Company } from '../types';
import { needsTerminalSurcharge } from './airport';

/** wawavalet.com 과 동일한 와와 요금 (기본 4만 = 2일까지 / 3일째부터 실외 5천·실내 1만 / 야간 입·출고 각 2만 19~05) */
export const WAWA_FEE_DEFAULTS: Partial<Company> = {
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

export function isWawaCompany(companyId?: string, companyName?: string): boolean {
  const id = (companyId || '').trim().toLowerCase();
  const name = (companyName || '').trim().toLowerCase();
  return (
    id === 'wawa' ||
    id === 'wawa_valet' ||
    name.includes('wawa') ||
    companyName?.includes('와와') === true
  );
}

export function isGayuCompany(companyId?: string, companyName?: string): boolean {
  const id = (companyId || '').trim().toLowerCase();
  const name = (companyName || '').trim().toLowerCase();
  return (
    id === 'gayu' ||
    id === 'gayu_valet' ||
    id === 'gy' ||
    name.includes('gayu') ||
    companyName?.includes('가유') === true
  );
}

/**
 * 가유 요금표 — B2C 예약 금액과 같아야 한다(airpick-b2c pricingProfiles).
 * 1터미널: 3일 40,000 + 4일째부터 5,000/일 · 2터미널: 4일까지 50,000, 5일 60,000 + 6일째부터 5,000/일
 */
export function gayuBasePrice(totalDays: number, isT2: boolean): number {
  if (totalDays <= 0) return 0;
  if (isT2) {
    if (totalDays <= 4) return 50000;
    return 60000 + (totalDays - 5) * 5000;
  }
  if (totalDays <= 3) return 40000;
  return 40000 + (totalDays - 3) * 5000;
}

/** Firestore·로컬에 값이 없을 때 와와 기본 요금 채움 */
export function mergePartnerPricing<T extends object>(
  partner: T,
  companyId?: string
): T {
  const p = partner as Record<string, unknown>;
  if (!isWawaCompany(companyId, String(p.name || ''))) {
    return partner;
  }
  const d = WAWA_FEE_DEFAULTS;
  /** 명시적 0은 존중하고, 값이 없거나 숫자가 아닐 때만 기본값 */
  const num = (v: unknown, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    ...partner,
    outdoorBasePrice: num(p.outdoorBasePrice, d.outdoorBasePrice) || d.outdoorBasePrice,
    outdoorBaseDays: num(p.outdoorBaseDays, d.outdoorBaseDays) || d.outdoorBaseDays,
    outdoorExtraPrice: num(p.outdoorExtraPrice, d.outdoorExtraPrice) || d.outdoorExtraPrice,
    indoorBasePrice: num(p.indoorBasePrice, d.indoorBasePrice) || d.indoorBasePrice,
    indoorBaseDays: num(p.indoorBaseDays, d.indoorBaseDays) || d.indoorBaseDays,
    indoorExtraPrice: num(p.indoorExtraPrice, d.indoorExtraPrice) || d.indoorExtraPrice,
    base_price: num(p.base_price, d.base_price) || d.base_price,
    base_days: num(p.base_days, d.base_days) || d.base_days,
    extra_day_price: num(p.extra_day_price, d.extra_day_price) || d.extra_day_price,
    surchargePrice: num(p.surchargePrice, d.surchargePrice) || d.surchargePrice,
    surchargeStartTime: (p.surchargeStartTime as string) || d.surchargeStartTime,
    surchargeEndTime: (p.surchargeEndTime as string) || d.surchargeEndTime,
    t2Surcharge: num(p.t2Surcharge, d.t2Surcharge),
  } as T;
}

/** 입차일~출차일 **포함** 일수 (홈페이지·현장 정산과 맞춤) */
export function getParkingDayCount(start: string, end: string): number {
  const parseDay = (val: string): Date | null => {
    if (!val) return null;
    let clean = val.trim();
    if (clean.includes('T')) clean = clean.split('T')[0];
    else if (clean.includes(' ')) clean = clean.split(' ')[0];
    clean = clean.replace(/[\.\/]/g, '-');
    const parts = clean.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    return new Date(parts[0], parts[1] - 1, parts[2]);
  };

  const s = parseDay(start);
  const e = parseDay(end);
  if (!s || !e) return 1;

  s.setHours(0, 0, 0, 0);
  e.setHours(0, 0, 0, 0);
  const diff = Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24));
  return Math.max(1, diff + 1);
}

/** 야간 할증 시간대 여부 (start/end 교차 자정 구간 지원) */
export function checkIsNightSurcharge(
  timeStr: string,
  startTime: string,
  endTime: string
): boolean {
  try {
    if (!timeStr || !startTime || !endTime) return false;

    let timePart = '';
    if (timeStr.includes('T')) {
      timePart = timeStr.split('T')[1];
    } else if (timeStr.includes(' ')) {
      timePart = timeStr.trim().split(/\s+/)[1] || '';
    } else if (timeStr.includes(':')) {
      timePart = timeStr;
    }

    if (!timePart) return false;

    const hourStr = timePart.substring(0, 5);
    const [h, m] = hourStr.split(':').map(Number);
    if (isNaN(h) || isNaN(m)) return false;
    const currentMinutes = h * 60 + m;

    const [sth, stm] = startTime.split(':').map(Number);
    const startTimeMinutes = sth * 60 + stm;

    const [eth, etm] = endTime.split(':').map(Number);
    const endTimeMinutes = eth * 60 + etm;

    if (isNaN(startTimeMinutes) || isNaN(endTimeMinutes)) return false;

    if (startTimeMinutes > endTimeMinutes) {
      return currentMinutes >= startTimeMinutes || currentMinutes < endTimeMinutes;
    }
    return currentMinutes >= startTimeMinutes && currentMinutes < endTimeMinutes;
  } catch (err) {
    console.warn('Time boundaries evaluation error:', err);
    return false;
  }
}

export function getCalculatePrice(
  company: Company,
  start: string,
  end: string,
  indoor = true,
  /** true면 터미널 이동 할증(t2Surcharge) 적용 — needsTerminalSurcharge()로 계산 */
  isT2 = false
): number {
  if (!company) return 0;
  const priced = mergePartnerPricing(company, company.id);
  const diffDays = getParkingDayCount(start, end);

  if (isGayuCompany(company.id, company.name)) {
    const nightStart = priced.surchargeStartTime || '19:00';
    const nightEnd = priced.surchargeEndTime || '05:00';
    const nightFee = Number(priced.surchargePrice) || 10000;
    let total = gayuBasePrice(diffDays, isT2);
    if (checkIsNightSurcharge(start, nightStart, nightEnd)) total += nightFee;
    if (checkIsNightSurcharge(end, nightStart, nightEnd)) total += nightFee;
    return total;
  }

  let basePrice = 0;
  let extraPrice = 0;
  let baseDays = 0;

  if (indoor) {
    basePrice = priced.indoorBasePrice ?? priced.base_price ?? 0;
    baseDays = priced.indoorBaseDays ?? priced.base_days ?? 0;
    extraPrice = priced.indoorExtraPrice ?? priced.extra_day_price ?? 0;
  } else {
    basePrice = priced.outdoorBasePrice ?? priced.base_price ?? 0;
    baseDays = priced.outdoorBaseDays ?? priced.base_days ?? 0;
    extraPrice = priced.outdoorExtraPrice ?? priced.extra_day_price ?? 0;
  }

  let calculated = Number(basePrice) || 0;
  const cleanBaseDays = Number(baseDays) || 0;
  const cleanExtraPrice = Number(extraPrice) || 0;

  if (diffDays > cleanBaseDays) {
    calculated += (diffDays - cleanBaseDays) * cleanExtraPrice;
  }

  if (isT2 && priced.t2Surcharge) {
    calculated += Number(priced.t2Surcharge) || 0;
  }

  if (priced.surchargePrice && priced.surchargeStartTime && priced.surchargeEndTime) {
    const charge = Number(priced.surchargePrice) || 0;
    const isStartNight = checkIsNightSurcharge(start, priced.surchargeStartTime, priced.surchargeEndTime);
    const isEndNight = checkIsNightSurcharge(end, priced.surchargeStartTime, priced.surchargeEndTime);
    if (isStartNight) calculated += charge;
    if (isEndNight) calculated += charge;
  }

  if (priced.peakSurcharge && priced.peakStartTime && priced.peakEndTime) {
    try {
      const checkInDateObj = new Date(start);
      const mm = String(checkInDateObj.getMonth() + 1).padStart(2, '0');
      const dd = String(checkInDateObj.getDate()).padStart(2, '0');
      const checkInMD = `${mm}-${dd}`;

      let isPeak = false;
      if (priced.peakStartTime > priced.peakEndTime) {
        if (checkInMD >= priced.peakStartTime || checkInMD <= priced.peakEndTime) {
          isPeak = true;
        }
      } else if (checkInMD >= priced.peakStartTime && checkInMD <= priced.peakEndTime) {
        isPeak = true;
      }

      if (isPeak) {
        calculated += Number(priced.peakSurcharge) || 0;
      }
    } catch (err) {
      console.warn('Peak surcharge calculation failed:', err);
    }
  }

  return calculated;
}

/** 예약 일정·실내외·터미널 기준으로 요금 재계산 (저장 경로 공통) */
export function recalculateReservationPrice(
  res: {
    departureDate?: string;
    departureTime?: string;
    arrivalDate?: string;
    arrivalTime?: string;
    isIndoor?: boolean;
    departureTerminal?: string;
    arrivalTerminal?: string;
    companyId?: string;
    companyName?: string;
  },
  company?: Company | null,
  overrides?: {
    isIndoor?: boolean;
    departureDate?: string;
    departureTime?: string;
    arrivalDate?: string;
    arrivalTime?: string;
    departureTerminal?: string;
    arrivalTerminal?: string;
  }
): number {
  const depDate = overrides?.departureDate ?? res.departureDate ?? '';
  const arrDate = overrides?.arrivalDate ?? res.arrivalDate ?? '';
  if (!depDate || !arrDate) return 0;

  const depTime = overrides?.departureTime ?? res.departureTime ?? '00:00';
  const arrTime = overrides?.arrivalTime ?? res.arrivalTime ?? '00:00';
  const indoor = overrides?.isIndoor ?? res.isIndoor !== false;
  const depTerm = overrides?.departureTerminal ?? res.departureTerminal;
  const arrTerm = overrides?.arrivalTerminal ?? res.arrivalTerminal;

  const raw =
    company ||
    ({
      id: res.companyId,
      name: res.companyName,
    } as Company);
  const partner = mergePartnerPricing(raw, res.companyId || company?.id);
  const start = `${depDate}T${depTime}`;
  const end = `${arrDate}T${arrTime}`;
  const isT2 = companyRouteNeedsTerminalSurcharge(partner, depTerm, arrTerm);
  return getCalculatePrice(partner, start, end, indoor, isT2);
}

/** 손님이 쓴 포인트·옛 가입 쿠폰 — 예약 금액(totalPrice)에서 이미 빠져 있는 할인 */
export function reservationDiscountWon(res: {
  pointSpentWon?: number | null;
  signupCouponWon?: number | null;
}): number {
  const points = Math.max(0, Math.floor(Number(res.pointSpentWon) || 0));
  const coupon = Math.max(0, Math.floor(Number(res.signupCouponWon) || 0));
  return points + coupon;
}

/**
 * 일정·업체 요금으로 다시 계산한 「손님이 낼 금액」.
 * - 포인트·가입 쿠폰은 다시 계산해도 빼 둔다 (주차 완료·상세 저장 때 할인이 사라지지 않게)
 * - 업체 요금이 비어 0이 나오면 지금 금액을 그대로 둔다
 */
export function recalculateNetReservationPrice(
  res: Parameters<typeof recalculateReservationPrice>[0] & {
    totalPrice?: number | null;
    pointSpentWon?: number | null;
    signupCouponWon?: number | null;
  },
  company?: Company | null,
  overrides?: Parameters<typeof recalculateReservationPrice>[2]
): number {
  const gross = recalculateReservationPrice(res, company, overrides);
  if (gross <= 0) return Math.max(0, Math.floor(Number(res.totalPrice) || 0));
  return Math.max(0, gross - reservationDiscountWon(res));
}

/** 업체 airport + 출국/귀국 터미널로 이동 할증 여부 */
export function companyRouteNeedsTerminalSurcharge(
  company: Pick<Company, 'airport'> | null | undefined,
  departureTerminal?: string | null,
  arrivalTerminal?: string | null
): boolean {
  return needsTerminalSurcharge(company?.airport, departureTerminal, arrivalTerminal);
}
