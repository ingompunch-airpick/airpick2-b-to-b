/** 실행: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Company, Reservation } from '../types';
import {
  buildB2cCommissionRows,
  companyCommissionRate,
  computeCommission,
  filterB2cCommissionEligible,
  monthPeriod,
} from './b2cCommission';

/** KST 시각 → createdAt(ISO UTC). 예: kst('2026-12-31T23:59') */
const kst = (local: string) => new Date(`${local}:00+09:00`).toISOString();

function booking(over: Partial<Reservation> = {}): Reservation {
  return {
    id: 'r1',
    companyId: 'demo',
    companyName: '데모',
    createdBy: 'airpick-b2c',
    status: 'completed_out',
    departureDate: '2027-01-05',
    arrivalDate: '2027-01-08',
    listPrice: 40000,
    totalPrice: 40000,
    createdAt: kst('2027-01-01T00:00'),
    ...over,
  } as Reservation;
}

test('12/31 23:59 KST 접수 = 건당 5,000원', () => {
  const c = computeCommission(booking({ createdAt: kst('2026-12-31T23:59') }));
  assert.equal(c.kind, 'flat');
  assert.equal(c.feeWon, 5000);
  assert.equal(c.netWon, 5000);
  assert.equal(c.partnerPayoutWon, 35000);
});

test('1/1 00:00 KST 접수 = 정가 × 19.5%', () => {
  // UTC로는 12/31 15:00 — 한국 시간으로 판단해야 함
  const c = computeCommission(booking({ createdAt: kst('2027-01-01T00:00') }));
  assert.equal(c.kind, 'rate');
  assert.equal(c.feeWon, 7800); // 40,000 × 19.5%
  assert.equal(c.partnerPayoutWon, 32200);
});

test('19.5%는 원 단위 버림', () => {
  const c = computeCommission(booking({ listPrice: 45555, totalPrice: 45555 }));
  assert.equal(c.feeWon, 8883); // 45,555 × 0.195 = 8,883.2
});

test('쿠폰 5,000원 · 12월 건당 → 에어픽 받을 돈 0, 줄 돈 0', () => {
  const c = computeCommission(
    booking({ createdAt: kst('2026-12-10T12:00'), signupCouponWon: 5000, totalPrice: 35000 })
  );
  assert.equal(c.feeWon, 5000);
  assert.equal(c.couponWon, 5000);
  assert.equal(c.netWon, 0);
  assert.equal(c.receivableWon, 0);
  assert.equal(c.payableWon, 0);
  assert.equal(c.partnerPayoutWon, 35000); // 업체 몫은 쿠폰과 무관
});

test('쿠폰 5,000원 + 포인트 2,000원 · 12월 건당 → 에어픽이 업체에 2,000원', () => {
  const c = computeCommission(
    booking({
      createdAt: kst('2026-12-10T12:00'),
      signupCouponWon: 5000,
      pointSpentWon: 2000,
      totalPrice: 33000,
    })
  );
  assert.equal(c.netWon, -2000);
  assert.equal(c.receivableWon, 0);
  assert.equal(c.payableWon, 2000);
});

test('쿠폰 5,000원 · 2027 요율 → 7,800 − 5,000 = 2,800원', () => {
  const c = computeCommission(booking({ signupCouponWon: 5000, totalPrice: 35000 }));
  assert.equal(c.feeWon, 7800);
  assert.equal(c.netWon, 2800);
});

test('업체 홈페이지 예약 = 수수료 0원', () => {
  const c = computeCommission(booking({ createdBy: 'homepage', signupCouponWon: 5000 }));
  assert.equal(c.feeWon, 0);
  assert.equal(c.netWon, 0);
  assert.equal(c.payableWon, 0);
  const rows = buildB2cCommissionRows(
    [booking({ createdBy: 'homepage', arrivalDate: '2027-01-08' })],
    monthPeriod('2027-01')
  );
  assert.equal(rows.length, 0);
});

test('업체 직접 등록(b2b) 예약 = 수수료 0원', () => {
  const c = computeCommission(booking({ createdBy: 'b2b' }));
  assert.equal(c.feeWon, 0);
  assert.equal(c.netWon, 0);
});

test('업체 요율: 2027년분에만, 저장된 15%는 기본 19.5%로', () => {
  const ten = { id: 'demo', commissionRate: 0.1 } as Company;
  const fifteen = { id: 'demo', commissionRate: 0.15 } as Company;
  assert.equal(companyCommissionRate(fifteen), 0.195);
  assert.equal(companyCommissionRate({ id: 'demo' } as Company), 0.195);
  assert.equal(companyCommissionRate(ten), 0.1);
  assert.equal(computeCommission(booking(), companyCommissionRate(ten)).feeWon, 4000);
  assert.equal(
    computeCommission(booking({ createdAt: kst('2026-12-31T10:00') }), 0.1).feeWon,
    5000
  );
});

test('월별 = 현장 결제 건, 반월 = 온라인 결제 건 (출고일 15일/16일 경계)', () => {
  const onsite = booking({ id: 'a', arrivalDate: '2027-01-15' });
  const online15 = booking({ id: 'b', arrivalDate: '2027-01-15', payment: { status: 'paid' } });
  const online16 = booking({ id: 'c', arrivalDate: '2027-01-16', payment: { status: 'paid' } });
  const all = [onsite, online15, online16];
  const ids = (list: Reservation[]) => list.map((r) => r.id);
  assert.deepEqual(ids(filterB2cCommissionEligible(all, monthPeriod('2027-01'))), ['a']);
  assert.deepEqual(
    ids(filterB2cCommissionEligible(all, { kind: 'half', monthPrefix: '2027-01', half: 1 })),
    ['b']
  );
  assert.deepEqual(
    ids(filterB2cCommissionEligible(all, { kind: 'half', monthPrefix: '2027-01', half: 2 })),
    ['c']
  );
});

test('업체 행: 12월 건당은 부가세 더하고, 19.5%는 부가세 포함', () => {
  // 12월 건당 2건(10,000 + 부가세 1,000) + 1월 19.5% 1건(40,000 → 7,800, 부가세 포함 709)
  const rows = buildB2cCommissionRows(
    [
      booking({ id: 'a', createdAt: kst('2026-12-20T10:00'), arrivalDate: '2027-01-08' }),
      booking({ id: 'b', createdAt: kst('2026-12-21T10:00'), arrivalDate: '2027-01-09', signupCouponWon: 5000 }),
      booking({ id: 'c', arrivalDate: '2027-01-10' }),
    ],
    monthPeriod('2027-01')
  );
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.feeWon, 17800);
  assert.equal(r.flatFeeWon, 10000);
  assert.equal(r.rateFeeWon, 7800);
  assert.equal(r.chargeWon, 18800);
  assert.equal(r.vatWon, 1000 + 709);
  assert.equal(r.billWon, 18800 - 5000);
  assert.equal(r.billReceivableWon, 13800);
  assert.equal(r.partnerPayoutWon, 120000 - 18800);
});

test('업체 행: 쿠폰·포인트가 수수료(부가세 포함)보다 크면 에어픽이 줄 돈', () => {
  const rows = buildB2cCommissionRows(
    [
      booking({
        createdAt: kst('2026-12-20T10:00'),
        arrivalDate: '2027-01-08',
        signupCouponWon: 5000,
        pointSpentWon: 2000,
      }),
    ],
    monthPeriod('2027-01')
  );
  // 건당 5,000 + 부가세 500 − 7,000 = −1,500
  assert.equal(rows[0].billWon, -1500);
  assert.equal(rows[0].billPayableWon, 1500);
});
