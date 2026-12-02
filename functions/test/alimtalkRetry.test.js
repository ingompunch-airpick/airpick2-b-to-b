/** 예약 알림톡 실패 재발송은 한 번만. 예약 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveAlimtalkEvents } = require('../lib/alimtalk/sendReservationAlimtalk.js');

const base = { id: 'r1', status: 'pending', phone: '01000000000', companyId: 'demo' };
const failed = { ...base, alimtalkSent: { reserve: { error: 'send failed', templateCode: 'T' } } };

test('첫 실패 뒤에는 한 번 다시 보낸다', () => {
  const after = { ...failed, alimtalkFailCount: { reserve: 1 } };
  assert.deepEqual(resolveAlimtalkEvents(base, after), ['reserve']);
});

test('두 번 실패하면 더 보내지 않는다 (끝없는 재시도·중복 발송 방지)', () => {
  const after = { ...failed, alimtalkFailCount: { reserve: 2 } };
  assert.deepEqual(resolveAlimtalkEvents(base, after), []);
});

test('보낸 기록이 있으면 다시 보내지 않는다', () => {
  const after = { ...base, alimtalkSent: { reserve: { requestId: 'q1', templateCode: 'T' } } };
  assert.deepEqual(resolveAlimtalkEvents(base, after), []);
});
