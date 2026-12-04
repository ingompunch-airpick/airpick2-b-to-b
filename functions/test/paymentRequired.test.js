/** 결제 대상 판단 — live 라도 결제를 고른 화면의 예약만 결제 대기로 잡는다. 업체 id 는 지어낸 값. */
process.env.PAYMENT_MODE = 'live';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isPaymentRequired, isAwaitingPayment } = require('../lib/payments/config.js');

test('live: 결제 단계에서 만든 예약만 결제 대상', () => {
  assert.equal(isPaymentRequired({ createdBy: 'airpick-b2c', companyId: 'sample', paymentRequested: true }), true);
});

test('live: 옛 화면(결제 단계 없음) 예약은 결제 대기로 잡지 않는다', () => {
  const legacy = { createdBy: 'airpick-b2c', companyId: 'sample' };
  assert.equal(isPaymentRequired(legacy), false);
  assert.equal(isAwaitingPayment(legacy), false);
});

test('업체 직접 예약은 결제 대상이 아니다', () => {
  assert.equal(isPaymentRequired({ createdBy: 'partner', companyId: 'sample', paymentRequested: true }), false);
});

test('결제 채널이 모드와 다르면 확정하지 않는다 (live↔TEST, test↔LIVE)', () => {
  const { paymentChannelMismatch } = require('../lib/payments/config.js');
  assert.equal(paymentChannelMismatch('live', 'LIVE'), false);
  assert.equal(paymentChannelMismatch('live', 'TEST'), true);
  assert.equal(paymentChannelMismatch('test', 'TEST'), false);
  assert.equal(paymentChannelMismatch('test', 'LIVE'), true);
  assert.equal(paymentChannelMismatch('live', undefined), false);
});
