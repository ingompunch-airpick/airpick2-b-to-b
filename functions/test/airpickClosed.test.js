/** 에어픽 사이트 예약만 막기 — 실내·야외 따로, 전체 스위치. 업체 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { airpickSideClosed } = require('../lib/bookingPolicy.js');

test('스위치를 켜면 실내·야외 모두 막는다', () => {
  assert.equal(airpickSideClosed({ airpickClosed: true }, true, '2026-12-20'), true);
  assert.equal(airpickSideClosed({ airpickClosed: true }, false, '2026-12-20'), true);
});

test('날짜는 실내·야외 따로', () => {
  const c = { airpickBlockedDatesIndoor: ['2026-12-20'], airpickBlockedDatesOutdoor: [] };
  assert.equal(airpickSideClosed(c, true, '2026-12-20'), true);
  assert.equal(airpickSideClosed(c, false, '2026-12-20'), false);
  assert.equal(airpickSideClosed(c, true, '2026-12-21'), false);
});

test('설정이 없으면 막지 않는다', () => {
  assert.equal(airpickSideClosed({}, true, '2026-12-20'), false);
});
