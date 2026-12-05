import type { Company, Reservation } from '../types';
import { isAirpickHeadquarters } from '../constants/platform';
import { isAirpickB2CBooking } from './bookingSource';
import { normalizeDateString } from './reservationNormalize';
import { exitDateYmd } from './hqAnalytics';
import { isWawaCompany } from './pricing';
import { toKSTDateOnlyString } from './kstDate';
import { isOnlinePaid } from './paymentStatus';

/** 에어픽 B2C 수수료 집계 시작 (KST 달력일, 입고일 기준) */
export const B2C_COMMISSION_START_YMD = '2026-11-01';

/**
 * 수수료는 결제 방식으로 나눈다 (2026-12-01 대표 결정)
 * - 현장 결제 예약: 건당 5,000원 (부가세 별도)
 * - 온라인 결제 예약(에어픽 결제): 기준 정가 × 업체 요율 (부가세 포함, 1차 19.5%)
 */
/** 현장 결제 건당 수수료 — 부가세 별도 */
export const B2C_FLAT_FEE_WON = 5000;
/** 기본 요율 — 19.5% (부가세 포함). 온라인 결제 예약에 적용 */
export const B2C_COMMISSION_RATE = 0.195;
/**
 * 예전 입력 칸 기본값(15%). 업체 정보를 저장하면 자동으로 들어갔던 값이라
 * 15%가 저장돼 있어도 기본 요율로 본다. (2026-11-30 대표 결정)
 */
const LEGACY_DEFAULT_RATE = 0.15;

export type CommissionKind = 'flat' | 'rate';

export function reservationListPrice(r: Reservation): number {
  const total = Math.max(0, Math.round(Number(r.totalPrice) || 0));
  const coupon = Math.max(0, Math.round(Number(r.signupCouponWon) || 0));
  const points = Math.max(0, Math.round(Number(r.pointSpentWon) || 0));
  const listed = Math.max(0, Math.round(Number(r.listPrice) || 0));
  if (listed > 0) return Math.max(listed, total);
  return total + coupon + points;
}

/** 가입 쿠폰 최대 (B2C SIGNUP_COUPON_WON 과 같게) */
export const SIGNUP_COUPON_MAX_WON = 5000;

/**
 * 수수료 기준 정가(할증 포함) — 서버 금액 검사(priceCheck)가 기본 요금이 더 높다고 했으면 기본 요금.
 * 손님 화면이 보낸 정가가 낮게 들어와도 수수료가 줄지 않게 (2026-11-14 대표 결정: 직접 확인 없이 자동 적용)
 */
export function reservationCommissionBase(r: Reservation): number {
  const list = reservationListPrice(r);
  const expected = Math.max(0, Math.round(Number(r.priceCheck?.expectedCoreWon) || 0));
  return r.priceCheck?.ok === false ? Math.max(list, expected) : list;
}

/** 에어픽이 부담하는 가입 쿠폰 — 규칙 안 금액만 (카카오 첫 예약 · 최대 5,000원) */
export function reservationSignupCouponWon(r: Reservation): number {
  const coupon = Math.max(0, Math.round(Number(r.signupCouponWon) || 0));
  const capped = Math.min(coupon, SIGNUP_COUPON_MAX_WON);
  const allowed = r.priceCheck?.couponAllowedWon;
  if (r.priceCheck?.ok === false && typeof allowed === 'number') {
    return Math.max(0, Math.min(capped, Math.round(allowed)));
  }
  return capped;
}

/** 에어픽이 부담하는 포인트 */
export function reservationPointWon(r: Reservation): number {
  return Math.max(0, Math.round(Number(r.pointSpentWon) || 0));
}

/** 서버 기준으로 바꿔 계산했는지 (정산표 「기본 요금 기준」 꼬리표) */
export function commissionAdjusted(r: Reservation): boolean {
  if (r.priceCheck?.ok !== false) return false;
  const rawCoupon = Math.max(0, Math.round(Number(r.signupCouponWon) || 0));
  return (
    reservationCommissionBase(r) !== reservationListPrice(r) ||
    reservationSignupCouponWon(r) !== rawCoupon
  );
}

/** 0~1로 정규화. 19.5 입력 시 0.195. 범위 밖·NaN이면 기본 19.5% */
export function resolveCommissionRate(raw?: number | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return B2C_COMMISSION_RATE;
  if (n === 0) return 0;
  if (n > 0 && n <= 1) return n;
  if (n > 1 && n <= 100) return n / 100;
  return B2C_COMMISSION_RATE;
}

/** 업체 요율 — 저장값 없거나 예전 기본값 15%면 기본 19.5% */
export function companyCommissionRate(company?: Company | null): number {
  const raw = company?.commissionRate;
  if (raw === undefined || raw === null || (raw as unknown) === '') return B2C_COMMISSION_RATE;
  const rate = resolveCommissionRate(raw);
  if (Math.abs(rate - LEGACY_DEFAULT_RATE) < 1e-9) return B2C_COMMISSION_RATE;
  return rate;
}

export function rateLabelPercent(rate: number): string {
  const pct = Math.round(resolveCommissionRate(rate) * 1000) / 10;
  return String(pct);
}

/** 예약 접수일 (KST). createdAt 이 없거나 깨졌으면 입고일 */
export function reservationCreatedKstYmd(r: Reservation): string {
  return toKSTDateOnlyString(r.createdAt) || normalizeDateString(r.departureDate);
}

/** 현장 결제 = 건당, 온라인 결제 = 요율 */
export function commissionKind(r: Reservation): CommissionKind {
  return isOnlinePaid(r) ? 'rate' : 'flat';
}

export function commissionKindLabel(kind: CommissionKind, rate: number): string {
  return kind === 'flat'
    ? `건당 ${B2C_FLAT_FEE_WON.toLocaleString()}원`
    : `${rateLabelPercent(rate)}%`;
}

export type CommissionBreakdown = {
  kind: CommissionKind;
  /** 적용 요율 (건당이면 참고용) */
  rate: number;
  /** 기준 정가(할증 포함) */
  baseWon: number;
  /** 수수료 — 건당 5,000원 또는 기준 정가 × 요율 */
  feeWon: number;
  couponWon: number;
  pointWon: number;
  /** 수수료 − 쿠폰 − 포인트. 음수면 에어픽이 업체에 줄 돈 */
  netWon: number;
  /** 에어픽 받을 돈 (netWon 이 양수일 때) */
  receivableWon: number;
  /** 에어픽이 업체에 줄 돈 (netWon 이 음수일 때, 양수로) */
  payableWon: number;
  /** 업체 몫 = 기준 정가 − 수수료 (쿠폰·포인트는 에어픽 부담이라 업체 몫 그대로) */
  partnerPayoutWon: number;
};

/**
 * 에어픽 B2C 예약 1건 수수료. 홈페이지·업체 직접 등록 예약은 0.
 * @param companyRate 업체 요율 — 온라인 결제 예약에만 적용
 */
export function computeCommission(
  r: Reservation,
  companyRate: number = B2C_COMMISSION_RATE
): CommissionBreakdown {
  const kind = commissionKind(r);
  const rate = resolveCommissionRate(companyRate);
  const baseWon = reservationCommissionBase(r);
  if (!isAirpickB2CBooking(r.createdBy)) {
    return {
      kind,
      rate,
      baseWon,
      feeWon: 0,
      couponWon: 0,
      pointWon: 0,
      netWon: 0,
      receivableWon: 0,
      payableWon: 0,
      partnerPayoutWon: baseWon,
    };
  }
  // 소수점 오차 없이: 요율을 만분율 정수로 바꿔 계산 (19.5% → 1950)
  const rateBp = Math.round(rate * 10000);
  const feeWon = kind === 'flat' ? B2C_FLAT_FEE_WON : Math.floor((baseWon * rateBp) / 10000);
  const couponWon = reservationSignupCouponWon(r);
  const pointWon = reservationPointWon(r);
  const netWon = feeWon - couponWon - pointWon;
  return {
    kind,
    rate,
    baseWon,
    feeWon,
    couponWon,
    pointWon,
    netWon,
    receivableWon: Math.max(0, netWon),
    payableWon: Math.max(0, -netWon),
    partnerPayoutWon: Math.max(0, baseWon - feeWon),
  };
}

export function companyIdAndName(r: Reservation): { id: string; name: string } {
  const rawId = String(r.companyId || '').trim();
  const rawName = String(r.companyName || '').trim();
  if (isWawaCompany(rawId, rawName)) {
    return { id: 'wawa', name: '와와발렛' };
  }
  const id = (rawId || rawName || 'unknown').toLowerCase().trim();
  const name = rawName || rawId || '미지정';
  return { id, name };
}

function rateByCompanyId(companies: Company[] | undefined, companyId: string): number {
  if (!companies?.length) return B2C_COMMISSION_RATE;
  const want = companyId.trim().toLowerCase();
  const found = companies.find((c) => String(c.id || '').trim().toLowerCase() === want);
  return companyCommissionRate(found);
}

/**
 * 정산 기간 (출고 완료일 기준)
 * - month: 한 달 · 현장 결제 건 (매월 말일 기준 다음 달 5일 청구)
 * - half: 반월 · 온라인 결제 건 (1~15일분 → 다음 달 1일, 16~말일분 → 다음 달 15일 지급)
 */
export type CommissionPeriod =
  | { kind: 'month'; monthPrefix: string }
  | { kind: 'half'; monthPrefix: string; half: 1 | 2 };

export function monthPeriod(monthPrefix: string): CommissionPeriod {
  return { kind: 'month', monthPrefix };
}

export function periodKey(p: CommissionPeriod): string {
  return p.kind === 'month' ? p.monthPrefix : `${p.monthPrefix}-H${p.half}`;
}

/** B2C · 출고완료 · 수수료 시작일 이후 입고 */
function isCommissionBooking(r: Reservation): boolean {
  if (r.status !== 'completed_out') return false;
  if (!isAirpickB2CBooking(r.createdBy)) return false;
  const dep = normalizeDateString(r.departureDate);
  if (dep && dep < B2C_COMMISSION_START_YMD) return false;
  return true;
}

function exitInPeriod(r: Reservation, p: CommissionPeriod): boolean {
  const ymd = exitDateYmd(r);
  if (!ymd.startsWith(p.monthPrefix)) return false;
  if (p.kind === 'month') return true;
  const day = parseInt(ymd.slice(8, 10), 10);
  if (!Number.isFinite(day)) return false;
  return p.half === 1 ? day <= 15 : day >= 16;
}

/** 기간 안 수수료 대상 — 월별은 현장 결제 건, 반월은 온라인 결제 건 */
export function filterB2cCommissionEligible(
  reservations: Reservation[],
  period: CommissionPeriod
): Reservation[] {
  return reservations.filter((r) => {
    if (!isCommissionBooking(r)) return false;
    if (!exitInPeriod(r, period)) return false;
    const online = isOnlinePaid(r);
    return period.kind === 'half' ? online : !online;
  });
}

export type B2cCommissionTotals = {
  count: number;
  flatCount: number;
  rateCount: number;
  listRevenue: number;
  feeWon: number;
  couponWon: number;
  pointWon: number;
  /** 에어픽 받을 돈 합 */
  receivableWon: number;
  /** 에어픽이 업체에 줄 돈 합 */
  payableWon: number;
  /** 받을 돈 − 줄 돈 */
  netWon: number;
  /**
   * 업체 몫 — 업체 행·합계에서는 정가 − 부가세 포함 수수료 (계약서 제17조 ②).
   * 예약 1건(computeCommission)에서는 부가세 전: 정가 − 수수료.
   */
  partnerPayoutWon: number;
  /** 현장 결제 건당 수수료 합 (부가세 별도) */
  flatFeeWon: number;
  /** 요율 수수료 합 (부가세 포함) */
  rateFeeWon: number;
  /** 부가세를 더한 수수료 = 수수료 + 현장 결제 건당분 부가세 (요율분은 이미 포함) */
  chargeWon: number;
  /** 수수료 안의 부가세 — 건당분은 10% 더함(원 미만 버림), 요율분은 포함액에서 나눔 */
  vatWon: number;
  /** 청구 합계 = 부가세 포함 수수료 − 쿠폰 − 포인트. 음수면 에어픽이 업체에 줄 돈 */
  billWon: number;
  /** 청구 합계가 양수일 때 (에어픽이 받을 돈, 부가세 포함) */
  billReceivableWon: number;
  /** 청구 합계가 음수일 때 양수로 (에어픽이 줄 돈) */
  billPayableWon: number;
};

export type B2cCommissionCompanyRow = B2cCommissionTotals & {
  id: string;
  name: string;
  /** 업체 요율 (온라인 결제 예약에 적용) */
  rate: number;
};

function emptyTotals(): B2cCommissionTotals {
  return {
    count: 0,
    flatCount: 0,
    rateCount: 0,
    listRevenue: 0,
    feeWon: 0,
    couponWon: 0,
    pointWon: 0,
    receivableWon: 0,
    payableWon: 0,
    netWon: 0,
    partnerPayoutWon: 0,
    flatFeeWon: 0,
    rateFeeWon: 0,
    chargeWon: 0,
    vatWon: 0,
    billWon: 0,
    billReceivableWon: 0,
    billPayableWon: 0,
  };
}

/** 부가세 별도 금액의 부가세 — 10%, 원 미만 버림 (현장 결제 건당 수수료) */
export function commissionVatWon(feeWon: number): number {
  return Math.floor(Math.max(0, feeWon) / 10);
}

/** 부가세 포함 금액 안의 부가세 — 포함액 − 공급가액(포함액 ÷ 1.1, 반올림) (요율 수수료) */
export function includedVatWon(grossWon: number): number {
  const g = Math.max(0, grossWon);
  return g - Math.round(g / 1.1);
}

/** 업체 행 마무리 — 세금계산서 한 장(업체·기간) 기준 부가세·청구 합계·업체 몫 */
function finalizeCompanyRow(row: B2cCommissionTotals): void {
  const flatVat = commissionVatWon(row.flatFeeWon);
  row.chargeWon = row.feeWon + flatVat;
  row.vatWon = flatVat + includedVatWon(row.rateFeeWon);
  row.billWon = row.chargeWon - row.couponWon - row.pointWon;
  row.billReceivableWon = Math.max(0, row.billWon);
  row.billPayableWon = Math.max(0, -row.billWon);
  row.partnerPayoutWon = Math.max(0, row.listRevenue - row.chargeWon);
}

function addBreakdown(acc: B2cCommissionTotals, c: CommissionBreakdown): void {
  acc.count += 1;
  if (c.kind === 'flat') acc.flatCount += 1;
  else acc.rateCount += 1;
  acc.listRevenue += c.baseWon;
  acc.feeWon += c.feeWon;
  if (c.kind === 'flat') acc.flatFeeWon += c.feeWon;
  else acc.rateFeeWon += c.feeWon;
  acc.couponWon += c.couponWon;
  acc.pointWon += c.pointWon;
  acc.receivableWon += c.receivableWon;
  acc.payableWon += c.payableWon;
  acc.netWon += c.netWon;
  acc.partnerPayoutWon += c.partnerPayoutWon;
}

export function buildB2cCommissionRows(
  reservations: Reservation[],
  period: CommissionPeriod,
  companies?: Company[]
): B2cCommissionCompanyRow[] {
  const eligible = filterB2cCommissionEligible(reservations, period);
  const map = new Map<string, B2cCommissionCompanyRow>();

  for (const c of companies || []) {
    if (!c.id || isAirpickHeadquarters(c.id)) continue;
    const id = String(c.id).toLowerCase().trim();
    map.set(id, {
      id,
      name: String(c.name || c.id).trim() || c.id,
      rate: companyCommissionRate(c),
      ...emptyTotals(),
    });
  }

  for (const r of eligible) {
    const { id, name } = companyIdAndName(r);
    const rate = rateByCompanyId(companies, id);
    let row = map.get(id);
    if (!row) {
      row = { id, name, rate, ...emptyTotals() };
      map.set(id, row);
    }
    addBreakdown(row, computeCommission(r, rate));
  }

  for (const row of map.values()) finalizeCompanyRow(row);

  return [...map.values()]
    .filter((r) => r.count > 0)
    .sort(
      (a, b) =>
        b.netWon - a.netWon || b.count - a.count || a.name.localeCompare(b.name, 'ko')
    );
}

export function sumB2cCommissionRows(rows: B2cCommissionCompanyRow[]): B2cCommissionTotals {
  const acc = emptyTotals();
  for (const r of rows) {
    acc.count += r.count;
    acc.flatCount += r.flatCount;
    acc.rateCount += r.rateCount;
    acc.listRevenue += r.listRevenue;
    acc.feeWon += r.feeWon;
    acc.couponWon += r.couponWon;
    acc.pointWon += r.pointWon;
    acc.receivableWon += r.receivableWon;
    acc.payableWon += r.payableWon;
    acc.netWon += r.netWon;
    acc.partnerPayoutWon += r.partnerPayoutWon;
    acc.flatFeeWon += r.flatFeeWon;
    acc.rateFeeWon += r.rateFeeWon;
    acc.chargeWon += r.chargeWon;
    acc.vatWon += r.vatWon;
    acc.billWon += r.billWon;
    acc.billReceivableWon += r.billReceivableWon;
    acc.billPayableWon += r.billPayableWon;
  }
  return acc;
}

export type B2cCommissionBookingRow = CommissionBreakdown & {
  id: string;
  companyId: string;
  companyName: string;
  createdYmd: string;
  exitYmd: string;
  carNumber: string;
  online: boolean;
  /** 온라인 결제 번호(포트원 paymentId = 토스 주문번호) · 실제 결제 금액 · 결제일 — 토스 정산내역과 맞춰 보는 값 */
  paymentId: string;
  paidWon: number;
  paidYmd: string;
  /** signupCouponWon / listPrice 필드가 예약에 없음 */
  estimatedPricing: boolean;
  /** 서버 기본 요금·인정 쿠폰 기준으로 바꿔 계산함 */
  adjusted: boolean;
};

/** 기간 수수료 건별 — companyId 없으면 전체 */
export function listB2cCommissionBookings(
  reservations: Reservation[],
  period: CommissionPeriod,
  companyId?: string,
  companies?: Company[]
): B2cCommissionBookingRow[] {
  const want = String(companyId || '')
    .trim()
    .toLowerCase();
  return filterB2cCommissionEligible(reservations, period)
    .filter((r) => {
      if (!want) return true;
      return companyIdAndName(r).id === want;
    })
    .map((r) => {
      const { id, name } = companyIdAndName(r);
      const rate = rateByCompanyId(companies, id);
      const hasList = Number(r.listPrice) > 0;
      const hasCouponField =
        r.signupCouponWon !== undefined && r.signupCouponWon !== null;
      return {
        ...computeCommission(r, rate),
        id: String(r.id || ''),
        companyId: id,
        companyName: name,
        createdYmd: reservationCreatedKstYmd(r),
        exitYmd: exitDateYmd(r),
        carNumber: String(r.carNumber || '').trim() || '—',
        online: isOnlinePaid(r),
        paymentId: isOnlinePaid(r) ? String(r.payment?.paymentId || '').trim() : '',
        paidWon: isOnlinePaid(r) ? Math.max(0, Math.round(Number(r.payment?.amount) || 0)) : 0,
        paidYmd: isOnlinePaid(r) ? toKSTDateOnlyString(r.payment?.paidAt || '') : '',
        estimatedPricing: !hasList && !hasCouponField,
        adjusted: commissionAdjusted(r),
      };
    })
    .sort(
      (a, b) =>
        b.exitYmd.localeCompare(a.exitYmd) || a.carNumber.localeCompare(b.carNumber, 'ko')
    );
}

/** 월간 제휴(어필리에이트) 고객 할인 합 — B2C 출고완료 (결제 방식 무관) */
export function sumAffiliateCustomerDiscountInMonth(
  reservations: Reservation[],
  monthPrefix: string
): number {
  const period = monthPeriod(monthPrefix);
  return reservations
    .filter((r) => isCommissionBooking(r) && exitInPeriod(r, period))
    .reduce((sum, r) => {
      const n = Math.max(0, Math.round(Number(r.affiliateCustomerDiscountWon) || 0));
      return sum + n;
    }, 0);
}

/** 정산 명세 CSV (UTF-8 BOM) */
export function buildCommissionCsv(
  bookings: B2cCommissionBookingRow[],
  period: CommissionPeriod
): string {
  const header = [
    '기간',
    '업체ID',
    '업체명',
    '예약ID',
    '차량번호',
    '접수일',
    '출고일',
    '결제',
    '수수료종류',
    '정가',
    '수수료',
    '가입쿠폰',
    '포인트',
    '에어픽받을돈',
    '에어픽줄돈',
    '업체몫',
    '결제번호',
    '결제금액',
    '결제일',
  ];
  const lines = [header.join(',')];
  for (const b of bookings) {
    lines.push(
      [
        periodKey(period),
        b.companyId,
        csvEscape(b.companyName),
        b.id,
        csvEscape(b.carNumber),
        b.createdYmd,
        b.exitYmd,
        b.online ? '온라인' : '현장',
        csvEscape(commissionKindLabel(b.kind, b.rate)),
        b.baseWon,
        b.feeWon,
        b.couponWon,
        b.pointWon,
        b.receivableWon,
        b.payableWon,
        b.partnerPayoutWon,
        b.paymentId,
        b.online ? b.paidWon : '',
        b.paidYmd,
      ].join(',')
    );
  }
  return `﻿${lines.join('\n')}`;
}

function csvEscape(value: string): string {
  const s = String(value || '');
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function downloadCommissionCsv(filename: string, csv: string): void {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ───────────────────────── 월 정산서 (계약서 제17조③, 2026-12-03 대표 최종) ─────────────────────────
 * 매월 10일(휴일이면 다음 영업일) 지난달 1일~말일 출고 완료분을 한 장으로 정산한다.
 * - 업체 → 에어픽, 5일까지: 현장 결제 수수료(건당 5,000원 + 부가세) + 월 이용료 등
 * - 에어픽 → 업체, 10일: 온라인 결제 이용요금 − 수수료(부가세 포함) + 현장 결제에서 손님이 쓴 에어픽 할인·포인트
 *   5일까지 안 낸 금액은 10일 지급액에서 빼고 지급. 확인된 이의 차액은 다음 정산(조정액).
 * - 온라인 결제 예약의 쿠폰·포인트는 에어픽 부담 — 업체 몫(정가 − 수수료)은 그대로.
 */

/** 정산서에 손으로 넣는 값 — 본사 기록(hqSettlements)에서 */
export type StatementExtras = {
  /** 월 이용료 등 업체가 낼 다른 돈 (부가세 포함, 0 이상) */
  otherChargeWon?: number | null;
  /** 이의·차액 조정 — 양수면 에어픽이 더 줌, 음수면 덜 줌 */
  adjustWon?: number | null;
};

export type MonthlyStatementRow = {
  id: string;
  name: string;
  rate: number;
  onlineCount: number;
  /** 온라인 결제 이용요금 합 (기준 정가, 할증 포함) */
  onlineListWon: number;
  /** 온라인 결제 수수료 합 (부가세 포함) */
  onlineFeeWon: number;
  /** 온라인 결제에서 손님이 쓴 쿠폰·포인트 (에어픽 부담 · 참고용) */
  onlineDiscountWon: number;
  /** 온라인 결제 업체 몫 = 이용요금 − 수수료 */
  onlinePayoutWon: number;
  onsiteCount: number;
  /** 현장 결제 수수료 (부가세 별도) */
  onsiteFeeWon: number;
  onsiteVatWon: number;
  /** 현장 결제 수수료 (부가세 포함) */
  onsiteChargeWon: number;
  /** 현장 결제에서 손님이 쓴 에어픽 쿠폰·포인트 — 에어픽이 업체에 보전 */
  onsiteDiscountWon: number;
  otherChargeWon: number;
  adjustWon: number;
  /** 5일까지 업체가 낼 돈 = 현장 결제 수수료(부가세 포함) + 월 이용료 등 */
  dueWon: number;
  /** 10일 지급액(미납 차감 전) = 온라인 업체 몫 + 현장 할인·포인트 보전 + 조정 */
  payoutBaseWon: number;
};

function safeWon(v: unknown): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
}

/** 출고일 기준 그 달 · 결제 방식 무관 */
function filterMonthStatementBookings(reservations: Reservation[], monthPrefix: string): Reservation[] {
  const period = monthPeriod(monthPrefix);
  return reservations.filter((r) => isCommissionBooking(r) && exitInPeriod(r, period));
}

function emptyStatementRow(id: string, name: string, rate: number): MonthlyStatementRow {
  return {
    id,
    name,
    rate,
    onlineCount: 0,
    onlineListWon: 0,
    onlineFeeWon: 0,
    onlineDiscountWon: 0,
    onlinePayoutWon: 0,
    onsiteCount: 0,
    onsiteFeeWon: 0,
    onsiteVatWon: 0,
    onsiteChargeWon: 0,
    onsiteDiscountWon: 0,
    otherChargeWon: 0,
    adjustWon: 0,
    dueWon: 0,
    payoutBaseWon: 0,
  };
}

/**
 * 업체별 월 정산서. 예약이 없어도 손으로 넣은 값(월 이용료·조정)이 있으면 줄을 만든다.
 * @param extras 업체id → 손으로 넣은 값
 */
export function buildMonthlyStatementRows(
  reservations: Reservation[],
  monthPrefix: string,
  companies?: Company[],
  extras: Record<string, StatementExtras | undefined> = {}
): MonthlyStatementRow[] {
  const map = new Map<string, MonthlyStatementRow>();
  const companyName = (id: string): string => {
    const found = (companies || []).find((c) => String(c.id || '').trim().toLowerCase() === id);
    return String(found?.name || '').trim() || id;
  };

  for (const r of filterMonthStatementBookings(reservations, monthPrefix)) {
    const { id, name } = companyIdAndName(r);
    const rate = rateByCompanyId(companies, id);
    let row = map.get(id);
    if (!row) {
      row = emptyStatementRow(id, name, rate);
      map.set(id, row);
    }
    const c = computeCommission(r, rate);
    if (c.kind === 'rate') {
      row.onlineCount += 1;
      row.onlineListWon += c.baseWon;
      row.onlineFeeWon += c.feeWon;
      row.onlineDiscountWon += c.couponWon + c.pointWon;
      row.onlinePayoutWon += Math.max(0, c.baseWon - c.feeWon);
    } else {
      row.onsiteCount += 1;
      row.onsiteFeeWon += c.feeWon;
      row.onsiteDiscountWon += c.couponWon + c.pointWon;
    }
  }

  for (const [rawId, ex] of Object.entries(extras)) {
    const id = rawId.trim().toLowerCase();
    if (!id || isAirpickHeadquarters(id)) continue;
    const other = Math.max(0, safeWon(ex?.otherChargeWon));
    const adjust = safeWon(ex?.adjustWon);
    if (other === 0 && adjust === 0 && !map.has(id)) continue;
    let row = map.get(id);
    if (!row) {
      row = emptyStatementRow(id, companyName(id), rateByCompanyId(companies, id));
      map.set(id, row);
    }
    row.otherChargeWon = other;
    row.adjustWon = adjust;
  }

  for (const row of map.values()) {
    row.onsiteVatWon = commissionVatWon(row.onsiteFeeWon);
    row.onsiteChargeWon = row.onsiteFeeWon + row.onsiteVatWon;
    row.dueWon = row.onsiteChargeWon + row.otherChargeWon;
    row.payoutBaseWon = row.onlinePayoutWon + row.onsiteDiscountWon + row.adjustWon;
  }

  return [...map.values()].sort(
    (a, b) =>
      b.payoutBaseWon - a.payoutBaseWon ||
      b.dueWon - a.dueWon ||
      a.name.localeCompare(b.name, 'ko')
  );
}

export type StatementSettlement = {
  /** 10일 지급액에서 뺀 미납 */
  deductedWon: number;
  /** 10일에 보낼 돈 */
  payoutWon: number;
  /** 빼고도 남은, 업체가 더 낼 돈 */
  stillOwedWon: number;
};

/**
 * 10일 정산 — 5일 납부를 확인했으면 그대로, 아니면 업체가 낼 돈을 지급액에서 뺀다.
 * @param duePaid 업체가 5일 납부를 마쳤는지 (본사 「납부 확인」)
 */
export function settleStatement(row: MonthlyStatementRow, duePaid: boolean): StatementSettlement {
  const deductible = duePaid ? 0 : row.dueWon;
  const net = row.payoutBaseWon - deductible;
  return {
    deductedWon: Math.min(deductible, Math.max(0, row.payoutBaseWon)),
    payoutWon: Math.max(0, net),
    stillOwedWon: Math.max(0, -net),
  };
}

export function sumMonthlyStatements(rows: MonthlyStatementRow[]): MonthlyStatementRow {
  const acc = emptyStatementRow('all', '전체', B2C_COMMISSION_RATE);
  for (const r of rows) {
    acc.onlineCount += r.onlineCount;
    acc.onlineListWon += r.onlineListWon;
    acc.onlineFeeWon += r.onlineFeeWon;
    acc.onlineDiscountWon += r.onlineDiscountWon;
    acc.onlinePayoutWon += r.onlinePayoutWon;
    acc.onsiteCount += r.onsiteCount;
    acc.onsiteFeeWon += r.onsiteFeeWon;
    acc.onsiteVatWon += r.onsiteVatWon;
    acc.onsiteChargeWon += r.onsiteChargeWon;
    acc.onsiteDiscountWon += r.onsiteDiscountWon;
    acc.otherChargeWon += r.otherChargeWon;
    acc.adjustWon += r.adjustWon;
    acc.dueWon += r.dueWon;
    acc.payoutBaseWon += r.payoutBaseWon;
  }
  return acc;
}

/** 정산 일정 — 지난달 출고분 → 다음 달 5일 납부·10일 지급 (휴일은 따지지 않음) */
export function statementSchedule(monthPrefix: string): { endYmd: string; dueYmd: string; payYmd: string } {
  const [y, m] = monthPrefix.split('-').map(Number);
  const endYmd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const next = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  return { endYmd, dueYmd: `${next}-05`, payYmd: `${next}-10` };
}

function md(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}월 ${Number(ymd.slice(8, 10))}일`;
}

/** 업체에 카톡으로 보낼 정산서 글 */
export function buildStatementText(
  row: MonthlyStatementRow,
  monthPrefix: string,
  opts: { otherMemo?: string; adjustMemo?: string } = {}
): string {
  const { dueYmd, payYmd } = statementSchedule(monthPrefix);
  const month = Number(monthPrefix.slice(5, 7));
  const won = (n: number) => `${n.toLocaleString()}원`;
  const lines: string[] = [`[에어픽] ${row.name} ${month}월 정산 (${month}월 출고 완료분)`];
  if (row.onlineCount > 0) {
    lines.push(
      `· 온라인 결제 ${row.onlineCount}건: 이용요금 ${won(row.onlineListWon)} − 수수료 ${won(row.onlineFeeWon)}(부가세 포함) = ${won(row.onlinePayoutWon)}`
    );
  }
  if (row.onsiteDiscountWon > 0) {
    lines.push(`· 현장 결제 손님이 쓴 에어픽 할인·포인트 보전: ${won(row.onsiteDiscountWon)}`);
  }
  if (row.adjustWon !== 0) {
    lines.push(`· 조정${opts.adjustMemo ? `(${opts.adjustMemo})` : ''}: ${row.adjustWon > 0 ? '+' : '−'}${won(Math.abs(row.adjustWon))}`);
  }
  lines.push(`→ ${md(payYmd)} 지급 예정: ${won(Math.max(0, row.payoutBaseWon))}`);
  if (row.dueWon > 0) {
    lines.push('');
    lines.push(`업체가 ${md(dueYmd)}까지 보내 주실 돈: ${won(row.dueWon)}`);
    if (row.onsiteCount > 0) {
      lines.push(`· 현장 결제 수수료 ${row.onsiteCount}건: ${won(row.onsiteChargeWon)}(부가세 포함)`);
    }
    if (row.otherChargeWon > 0) {
      lines.push(`· ${opts.otherMemo || '월 이용료 등'}: ${won(row.otherChargeWon)}`);
    }
    lines.push(`${md(dueYmd)}까지 입금이 확인되지 않으면 ${md(payYmd)} 지급액에서 빼고 지급해요.`);
  }
  lines.push('');
  lines.push('휴일이면 다음 영업일이에요. 이의는 지급일부터 7일 안에 알려 주세요.');
  return lines.join('\n');
}

/** 업체 지급 계좌 — 본사만 읽는 companyHqPrivate/{업체id} */
export type PayoutAccount = {
  payoutBank?: string | null;
  payoutAccount?: string | null;
  payoutHolder?: string | null;
};

/** 은행·계좌번호·예금주가 다 있는지 */
export function hasPayoutAccount(a?: PayoutAccount | null): boolean {
  return Boolean(
    String(a?.payoutBank || '').trim() &&
      String(a?.payoutAccount || '').replace(/\D/g, '') &&
      String(a?.payoutHolder || '').trim()
  );
}

/**
 * 이체 목록 CSV (UTF-8 BOM) — 지급대행 없이 에어픽 계좌에서 은행 앱 「대량이체」로 보낼 때 쓴다.
 * 보낼 돈(10일 지급액)이 있는 업체만. 계좌번호는 숫자만 남긴다(앞 0 유지를 위해 글자로).
 * 은행마다 업로드 양식 칸 순서가 달라서, 이 파일에서 은행·계좌·예금주·금액을 옮겨 붙인다.
 */
export function buildPayoutCsv(
  items: { row: MonthlyStatementRow; settlement: StatementSettlement }[],
  monthPrefix: string,
  accounts: Record<string, PayoutAccount | undefined> = {}
): string {
  const header = [
    '입금은행',
    '입금계좌',
    '예금주',
    '이체금액',
    '받는분통장표시',
    '업체명',
    '업체ID',
    '정산월',
    '미납차감',
    '계좌확인',
  ];
  const month = Number(monthPrefix.slice(5, 7));
  const lines = [header.join(',')];
  for (const { row, settlement } of items) {
    if (settlement.payoutWon <= 0) continue;
    const acc = accounts[row.id];
    const digits = String(acc?.payoutAccount || '').replace(/\D/g, '');
    lines.push(
      [
        csvEscape(String(acc?.payoutBank || '').trim()),
        digits ? `="${digits}"` : '',
        csvEscape(String(acc?.payoutHolder || '').trim()),
        settlement.payoutWon,
        csvEscape(`에어픽${month}월정산`),
        csvEscape(row.name),
        row.id,
        monthPrefix,
        settlement.deductedWon,
        hasPayoutAccount(acc) ? '' : '계좌 없음',
      ].join(',')
    );
  }
  return `\ufeff${lines.join('\n')}`;
}

/** 정산서 건별 — 결제 방식 무관, 그 달 출고분 */
export function listMonthStatementBookings(
  reservations: Reservation[],
  monthPrefix: string,
  companyId?: string,
  companies?: Company[]
): B2cCommissionBookingRow[] {
  const all = [
    ...listB2cCommissionBookings(reservations, monthPeriod(monthPrefix), companyId, companies),
    ...listB2cCommissionBookings(reservations, { kind: 'half', monthPrefix, half: 1 }, companyId, companies),
    ...listB2cCommissionBookings(reservations, { kind: 'half', monthPrefix, half: 2 }, companyId, companies),
  ];
  return all.sort(
    (a, b) => b.exitYmd.localeCompare(a.exitYmd) || a.carNumber.localeCompare(b.carNumber, 'ko')
  );
}
