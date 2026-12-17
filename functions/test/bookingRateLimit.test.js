/** 예약 만들기 상한 — 손님이 느끼지 못하는 선. 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { nextBookingRate, bookingRateKeys, BOOKING_RATE_POLICY } = require('../lib/reservations/bookingRateLimit.js');

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-17T03:00:00Z');

test('같은 계정은 1시간에 6건까지, 7번째는 막는다', () => {
  let doc;
  for (let i = 1; i <= 6; i++) {
    const next = nextBookingRate('uid', doc, T0 + i * MIN);
    assert.ok(next, `${i}번째`);
    assert.equal(next.count, i);
    doc = next;
  }
  assert.equal(nextBookingRate('uid', doc, T0 + 10 * MIN), null);
});

test('시간이 지나면 다시 0부터 센다', () => {
  const full = { count: BOOKING_RATE_POLICY.uid.max, windowStartMs: T0 };
  assert.equal(nextBookingRate('uid', full, T0 + 59 * MIN), null);
  assert.deepEqual(nextBookingRate('uid', full, T0 + 60 * MIN), { count: 1, windowStartMs: T0 + 60 * MIN });
});

test('업체는 10분에 20건', () => {
  const full = { count: 20, windowStartMs: T0 };
  assert.equal(nextBookingRate('company', full, T0 + 9 * MIN), null);
  assert.ok(nextBookingRate('company', full, T0 + 10 * MIN));
  assert.ok(nextBookingRate('company', { count: 19, windowStartMs: T0 }, T0 + MIN));
});

test('가족이 차 4대를 연달아 예약해도 걸리지 않는다', () => {
  let doc;
  for (let i = 0; i < 4; i++) doc = nextBookingRate('phone', doc, T0 + i * 1000);
  assert.equal(doc.count, 4);
});

test('세는 칸: 계정·연락처(숫자만)·업체. 이상한 연락처는 세지 않는다', () => {
  assert.deepEqual(
    bookingRateKeys({ uid: 'u1', phone: '010-1234-5678', companyId: 'wawa' }).map((k) => `${k.scope}:${k.key}`),
    ['uid:u1', 'phone:01012345678', 'company:wawa']
  );
  assert.deepEqual(
    bookingRateKeys({ uid: 'u1', phone: '123', companyId: 'wawa' }).map((k) => k.scope),
    ['uid', 'company']
  );
});
