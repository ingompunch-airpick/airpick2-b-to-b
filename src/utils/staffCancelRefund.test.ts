import test from 'node:test';
import assert from 'node:assert/strict';
import { staffCancelRefundMessage, staffCancelRefundRatio } from './staffCancelRefund';

const at = new Date('2026-12-10T00:00:00+09:00');

test('손님 요청 취소만 규정대로, 나머지는 전액', () => {
  assert.equal(staffCancelRefundRatio('partner', '2026-12-10', '05:00', at), 1);
  assert.equal(staffCancelRefundRatio('customer_request', '2026-12-11', '09:00', at), 1);
  assert.equal(staffCancelRefundRatio('customer_request', '2026-12-10', '09:00', at), 0.5);
  assert.equal(staffCancelRefundRatio('customer_request', '2026-12-09', '23:00', at), 0);
});

test('확인 문구', () => {
  assert.match(staffCancelRefundMessage(40000, 1), /40,000원이 전액/);
  assert.match(staffCancelRefundMessage(40000, 0.5), /20,000원\(50%\)/);
  assert.match(staffCancelRefundMessage(40000, 0), /환불되지 않습니다/);
});
