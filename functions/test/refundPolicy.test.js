/** 업체·본사 취소 환불 비율. 날짜는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { staffCancelRefundRatio } = require('../lib/payments/refundPolicy.js');

const at = (iso) => new Date(iso);

test('손님 요청: 24시간 전 100% · 맡기기 전 50% · 지나면 0', () => {
  const r = (iso) => staffCancelRefundRatio('customer_request', '2026-12-10', '09:30', at(iso));
  assert.equal(r('2026-12-09T09:30:00+09:00'), 1);
  assert.equal(r('2026-12-09T09:31:00+09:00'), 0.5);
  assert.equal(r('2026-12-10T09:29:00+09:00'), 0.5);
  assert.equal(r('2026-12-10T09:30:00+09:00'), 0);
});

test('업체 사정·결항·결제 늦어 마감은 언제든 전액', () => {
  for (const by of ['partner', 'flight_cancelled', 'payment_late_full', 'void']) {
    assert.equal(staffCancelRefundRatio(by, '2026-12-10', '09:30', at('2026-12-10T12:00:00+09:00')), 1);
  }
});

test('맡기는 날짜가 없으면 손님에게 불리하지 않게 전액', () => {
  assert.equal(staffCancelRefundRatio('customer_request', '', '', at('2026-12-10T12:00:00+09:00')), 1);
});
