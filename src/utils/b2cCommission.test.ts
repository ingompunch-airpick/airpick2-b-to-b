/** 실행: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Company, Reservation } from '../types';
import {
  buildB2cCommissionRows,
  buildCommissionCsv,
  buildMonthlyStatementRows,
  buildPayoutCsv,
  buildStatementText,
  commissionKindLabel,
  companyCommissionRate,
  computeCommission,
  filterB2cCommissionEligible,
  hasPayoutAccount,
  listMonthStatementBookings,
  monthPeriod,
  settleStatement,
  statementSchedule,
} from './b2cCommission';

/** 테스트용 업체 요율 19.5% */
const RATE = 0.195;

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

const paid = { payment: { status: 'paid' } } as Partial<Reservation>;

test('현장 결제 = 건당 5,000원 (접수일과 무관)', () => {
  for (const at of ['2026-12-31T23:59', '2027-01-01T00:00', '2027-06-01T10:00']) {
    const c = computeCommission(booking({ createdAt: kst(at) }), RATE);
    assert.equal(c.kind, 'flat');
    assert.equal(c.feeWon, 5000);
    assert.equal(c.partnerPayoutWon, 35000);
  }
});

test('온라인 결제 = 정가 × 19.5% (접수일과 무관)', () => {
  for (const at of ['2026-12-20T10:00', '2027-01-01T00:00']) {
    const c = computeCommission(booking({ ...paid, createdAt: kst(at) }), RATE);
    assert.equal(c.kind, 'rate');
    assert.equal(c.feeWon, 7800); // 40,000 × 19.5%
    assert.equal(c.partnerPayoutWon, 32200);
  }
});

test('19.5%는 원 단위 버림', () => {
  const c = computeCommission(booking({ ...paid, listPrice: 45555, totalPrice: 45555 }), RATE);
  assert.equal(c.feeWon, 8883); // 45,555 × 0.195 = 8,883.2
});

test('쿠폰 5,000원 · 현장 결제 건당 → 에어픽 받을 돈 0, 줄 돈 0', () => {
  const c = computeCommission(booking({ signupCouponWon: 5000, totalPrice: 35000 }), RATE);
  assert.equal(c.feeWon, 5000);
  assert.equal(c.couponWon, 5000);
  assert.equal(c.netWon, 0);
  assert.equal(c.receivableWon, 0);
  assert.equal(c.payableWon, 0);
  assert.equal(c.partnerPayoutWon, 35000); // 업체 몫은 쿠폰과 무관
});

test('쿠폰 5,000원 + 포인트 2,000원 · 현장 결제 → 에어픽이 업체에 2,000원', () => {
  const c = computeCommission(
    booking({ signupCouponWon: 5000, pointSpentWon: 2000, totalPrice: 33000 }),
    RATE
  );
  assert.equal(c.netWon, -2000);
  assert.equal(c.receivableWon, 0);
  assert.equal(c.payableWon, 2000);
});

test('쿠폰 5,000원 · 온라인 결제 요율 → 7,800 − 5,000 = 2,800원', () => {
  const c = computeCommission(booking({ ...paid, signupCouponWon: 5000, totalPrice: 35000 }), RATE);
  assert.equal(c.feeWon, 7800);
  assert.equal(c.netWon, 2800);
});

test('업체 홈페이지 예약 = 수수료 0원', () => {
  const c = computeCommission(booking({ createdBy: 'homepage', signupCouponWon: 5000 }), RATE);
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
  const c = computeCommission(booking({ createdBy: 'b2b' }), RATE);
  assert.equal(c.feeWon, 0);
  assert.equal(c.netWon, 0);
});

test('업체 요율: 넣은 값 그대로 · 기본값 없음 · 안 넣으면 미입력', () => {
  const ten = { id: 'demo', commissionRate: 0.1 } as Company;
  const fifteen = { id: 'demo', commissionRate: 0.15 } as Company;
  assert.equal(companyCommissionRate(fifteen), 0.15);
  assert.equal(companyCommissionRate({ id: 'demo', commissionRate: 21 } as unknown as Company), 0.21);
  assert.equal(companyCommissionRate({ id: 'demo' } as Company), null);
  const missing = computeCommission(booking(paid), null);
  assert.equal(missing.rate, null);
  assert.equal(missing.feeWon, 0);
  assert.equal(commissionKindLabel('rate', null), '요율 미입력');
  assert.equal(companyCommissionRate(ten), 0.1);
  assert.equal(computeCommission(booking(paid), companyCommissionRate(ten)).feeWon, 4000);
  // 현장 결제는 업체 요율과 관계없이 건당 5,000원
  assert.equal(computeCommission(booking(), 0.1).feeWon, 5000);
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

test('업체 행 · 월별(현장 결제): 건당 5,000원에 부가세 더해 청구', () => {
  const rows = buildB2cCommissionRows(
    [
      booking({ id: 'a', arrivalDate: '2027-01-08' }),
      booking({ id: 'b', arrivalDate: '2027-01-09', signupCouponWon: 5000 }),
      booking({ id: 'c', arrivalDate: '2027-01-10', ...paid }), // 온라인 결제 → 월별에서 빠짐
    ],
    monthPeriod('2027-01')
  );
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.count, 2);
  assert.equal(r.feeWon, 10000);
  assert.equal(r.vatWon, 1000);
  assert.equal(r.chargeWon, 11000);
  assert.equal(r.billWon, 11000 - 5000);
  assert.equal(r.partnerPayoutWon, 80000 - 11000);
});

test('업체 행 · 반월(온라인 결제): 19.5%는 부가세 포함', () => {
  const rows = buildB2cCommissionRows(
    [booking({ id: 'c', arrivalDate: '2027-01-10', ...paid })],
    { kind: 'half', monthPrefix: '2027-01', half: 1 },
    [{ id: 'demo', name: '데모', commissionRate: RATE } as Company]
  );
  const r = rows[0];
  assert.equal(r.feeWon, 7800);
  assert.equal(r.chargeWon, 7800);
  assert.equal(r.vatWon, 709); // 7,800 − round(7,800 ÷ 1.1)
  assert.equal(r.partnerPayoutWon, 40000 - 7800);
});

test('업체 행: 쿠폰·포인트가 수수료(부가세 포함)보다 크면 에어픽이 줄 돈', () => {
  const rows = buildB2cCommissionRows(
    [
      booking({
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

/* ── 월 정산서 (제17조③: 5일 납부 · 10일 지급) ── */

const outDec = (over: Partial<Reservation> = {}) =>
  booking({ departureDate: '2026-12-01', arrivalDate: '2026-12-10', ...over });

test('월 정산서 — 온라인은 지급, 현장은 5일 납부, 쿠폰·포인트 보전', () => {
  const rows = buildMonthlyStatementRows(
    [
      // 온라인 40,000원 · 19.5% → 수수료 7,800 · 업체 몫 32,200 (쿠폰은 에어픽 부담이라 몫 그대로)
      outDec({ id: 'a', ...paid, signupCouponWon: 5000, totalPrice: 35000 }),
      // 현장 2건 → 10,000 + 부가세 1,000 · 그중 1건 포인트 2,000 보전
      outDec({ id: 'b' }),
      outDec({ id: 'c', pointSpentWon: 2000, totalPrice: 38000 }),
    ],
    '2026-12',
    [{ id: 'demo', name: '데모', commissionRate: RATE } as Company],
    { demo: { otherChargeWon: 33000 } }
  );
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.onlineCount, 1);
  assert.equal(r.onlineFeeWon, 7800);
  assert.equal(r.onlinePayoutWon, 32200);
  assert.equal(r.onsiteCount, 2);
  assert.equal(r.onsiteChargeWon, 11000);
  assert.equal(r.onsiteDiscountWon, 2000);
  assert.equal(r.dueWon, 11000 + 33000);
  assert.equal(r.payoutBaseWon, 32200 + 2000);

  // 5일 납부 확인 → 그대로 지급
  assert.deepEqual(settleStatement(r, true), { deductedWon: 0, payoutWon: 34200, stillOwedWon: 0 });
  // 미납 → 지급액에서 빼고, 모자라면 남은 돈
  assert.deepEqual(settleStatement(r, false), { deductedWon: 34200, payoutWon: 0, stillOwedWon: 9800 });
});

test('월 정산서 — 예약 없어도 월 이용료·조정이 있으면 줄이 생김, 일정은 다음 달 5·10일', () => {
  const rows = buildMonthlyStatementRows([], '2026-12', [{ id: 'gayu', name: '가유' } as Company], {
    gayu: { otherChargeWon: 50000, adjustWon: -3000 },
    empty: { otherChargeWon: 0 },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, '가유');
  assert.equal(rows[0].dueWon, 50000);
  assert.equal(rows[0].payoutBaseWon, -3000);
  assert.deepEqual(statementSchedule('2026-12'), {
    endYmd: '2026-12-31',
    dueYmd: '2027-01-05',
    payYmd: '2027-01-10',
  });
  const text = buildStatementText(rows[0], '2026-12', { otherMemo: '12월 앱 이용료' });
  assert.match(text, /1월 5일까지 보내 주실 돈: 50,000원/);
  assert.match(text, /12월 앱 이용료: 50,000원/);
});

test('이체 목록 — 보낼 돈 있는 업체만, 계좌번호는 숫자만(앞 0 유지), 계좌 없으면 표시', () => {
  const rows = buildMonthlyStatementRows(
    [
      booking({ ...paid, id: 'a', companyId: 'aaa', companyName: '가' }),
      booking({ id: 'b', companyId: 'bbb', companyName: '나' }),
    ],
    '2027-01'
  );
  const items = rows.map((row) => ({ row, settlement: settleStatement(row, false) }));
  const csv = buildPayoutCsv(items, '2027-01', {
    aaa: { payoutBank: '국민', payoutAccount: '012-34-5678', payoutHolder: '가대표' },
  });
  const lines = csv.replace(/^\ufeff/, '').split('\n');
  assert.equal(lines[0].split(',')[0], '입금은행');
  assert.equal(lines.length, 2); // 현장 결제만 있는 나(지급 0원)는 빠짐
  assert.equal(lines[1], '국민,="012345678",가대표,32200,에어픽1월정산,가,aaa,2027-01,0,');
  const missing = buildPayoutCsv(items, '2027-01', {});
  assert.ok(missing.split('\n')[1].endsWith(',계좌 없음'));
  assert.equal(hasPayoutAccount({ payoutBank: '국민', payoutAccount: '--', payoutHolder: '가' }), false);
});

test('건별 CSV — 온라인 결제는 결제번호·결제금액·결제일을 붙인다', () => {
  const r = booking({
    id: 'a',
    payment: { status: 'paid', amount: 38000, paidAt: kst('2027-01-02T09:00'), paymentId: 'apabc123' },
  });
  const list = listMonthStatementBookings([r, booking({ id: 'b' })], '2027-01');
  const online = list.find((b) => b.id === 'a');
  assert.equal(online?.paymentId, 'apabc123');
  assert.equal(online?.paidWon, 38000);
  assert.equal(online?.paidYmd, '2027-01-02');
  const csv = buildCommissionCsv(list, monthPeriod('2027-01'));
  const header = csv.replace(/^\ufeff/, '').split('\n')[0].split(',');
  assert.deepEqual(header.slice(-3), ['결제번호', '결제금액', '결제일']);
  assert.ok(csv.includes(',apabc123,38000,2027-01-02'));
});
