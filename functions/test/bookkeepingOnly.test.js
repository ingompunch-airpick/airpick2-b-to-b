/** 예약 저장 트리거: 기록용 칸만 바뀐 재실행은 바로 끝내고, 실제 내용이 바뀌면 그대로 처리한다. 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isServerBookkeepingOnlyChange,
  changedTopLevelKeys,
} = require('../lib/reservations/bookkeepingOnly.js');

const base = {
  companyId: 'demo',
  status: 'confirmed',
  carNumber: '12가3456',
  departureDate: '2026-12-20',
  arrivalDate: '2026-12-24',
  updatedAt: '2026-12-15T00:00:00.000Z',
};

test('새 예약과 삭제는 항상 처리한다', () => {
  assert.equal(isServerBookkeepingOnlyChange(undefined, base), false);
  assert.equal(isServerBookkeepingOnlyChange(base, undefined), false);
});

test('알림톡 발송 표시만 붙은 재실행은 끝낸다 (중복 발송 방지와 같은 칸)', () => {
  const claimed = { ...base, alimtalkSent: { confirmed: { claimAt: '2026-12-15T00:00:01.000Z' } } };
  assert.equal(isServerBookkeepingOnlyChange(base, claimed), true);
  const sent = {
    ...claimed,
    alimtalkSent: { confirmed: { sentAt: '2026-12-15T00:00:02.000Z', requestId: 'r1' } },
  };
  assert.equal(isServerBookkeepingOnlyChange(claimed, sent), true);
});

test('알림톡 실패 기록(실패 횟수 증가)은 끝내지 않는다 — 그 재실행에서 한 번 다시 보낸다', () => {
  const failed = {
    ...base,
    alimtalkSent: { confirmed: { sentAt: 't', error: 'send failed', templateCode: 'T' } },
    alimtalkFailCount: { confirmed: 1 },
  };
  assert.equal(isServerBookkeepingOnlyChange(base, failed), false);
  const { resolveAlimtalkEvents } = require('../lib/alimtalk/sendReservationAlimtalk.js');
  const pending = { id: 'r1', status: 'pending', phone: '01000000000', companyId: 'demo' };
  const pendingFailed = {
    ...pending,
    alimtalkSent: { reserve: { error: 'send failed', templateCode: 'T' } },
    alimtalkFailCount: { reserve: 1 },
  };
  // 끝내지 않으니 실제 재발송 판단까지 간다
  assert.equal(isServerBookkeepingOnlyChange(pending, pendingFailed), false);
  assert.deepEqual(resolveAlimtalkEvents(pending, pendingFailed), ['reserve']);
});

test('접수 통과·접수증 코드·가격 검사·회원 잠금 표시만 붙으면 끝낸다', () => {
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, acceptedAt: 'x' }), true);
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, receiptLinkCode: 'abc123' }), true);
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, priceCheck: { ok: false } }), true);
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, userIdLocked: true }), true);
  assert.equal(
    isServerBookkeepingOnlyChange(base, { ...base, acceptedAt: 'x', receiptLinkCode: 'abc123' }),
    true
  );
});

test('항공편 추적 기록만 바뀌면 끝내고, 출고 시각이 같이 바뀌면 처리한다', () => {
  const tracked = { ...base, flightTracking: { lastSeenAt: 't1' } };
  assert.equal(isServerBookkeepingOnlyChange(base, tracked), true);
  const moved = { ...tracked, exitTime: '18:40', updatedBy: 'flight-schedule' };
  assert.equal(isServerBookkeepingOnlyChange(base, moved), false);
});

test('비밀번호는 지운 경우만 기록용, 새로 들어오면 처리한다', () => {
  const withPw = { ...base, reservationPassword: '1234' };
  assert.equal(isServerBookkeepingOnlyChange(withPw, base), true);
  assert.equal(isServerBookkeepingOnlyChange(base, withPw), false);
});

test('시트 재시도 깨우기(sheetsSyncKickAt)는 끝내지 않는다', () => {
  const kicked = { ...base, sheetsSyncPending: true, sheetsSyncKickAt: 'k1' };
  assert.equal(isServerBookkeepingOnlyChange(base, kicked), false);
  const locked = { ...base, sheetsSyncInProgress: 'l1' };
  assert.equal(isServerBookkeepingOnlyChange(base, locked), true);
});

test('상태·날짜·결제·회원 표시처럼 실제 내용이 바뀌면 처리한다', () => {
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, status: 'completed_in' }), false);
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, arrivalDate: '2026-12-25' }), false);
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, payment: { status: 'paid' } }), false);
  assert.equal(
    isServerBookkeepingOnlyChange(base, { ...base, memberProvider: 'kakao', userIdLocked: true }),
    false
  );
  assert.equal(isServerBookkeepingOnlyChange(base, { ...base, updatedAt: 'later' }), false);
  // 기록용 칸과 실제 내용이 함께 바뀌어도 처리한다
  assert.equal(
    isServerBookkeepingOnlyChange(base, { ...base, status: 'cancelled', alimtalkSent: {} }),
    false
  );
});

test('바뀐 칸 목록은 추가·삭제·값 변경을 모두 잡는다', () => {
  assert.deepEqual(changedTopLevelKeys({ a: 1, b: 2 }, { a: 1, c: 3 }), ['b', 'c']);
  assert.deepEqual(changedTopLevelKeys({ a: { x: 1 } }, { a: { x: 2 } }), ['a']);
});
