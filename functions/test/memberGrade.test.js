/** 에어픽 등급 — 최근 1년, 출고 완료 회원 예약, 맡긴 날~찾은 날 전부, 차마다 따로. 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeMemberGrade, parkingDays } = require('../lib/members/grade.js');

const NOW = new Date('2026-12-14T03:00:00Z'); // 한국 12/14 낮
const base = { userId: 'u1', memberProvider: 'kakao', status: 'checked_out' };
const r = (dep, arr, extra = {}) => ({ ...base, departureDate: dep, arrivalDate: arr, ...extra });

test('맡긴 날~찾은 날 전부 센다 (12/1~12/5 = 5일)', () => {
  assert.equal(parkingDays(r('2026-12-01', '2026-12-05')), 5);
  assert.equal(parkingDays(r('2026-12-01', '2026-12-01')), 1);
});

test('10일이면 실버 2%, 20일이면 골드 3%', () => {
  assert.equal(computeMemberGrade([r('2026-11-01', '2026-11-10')], 'u1', NOW).gradeId, 'silver');
  const g = computeMemberGrade([r('2026-11-01', '2026-11-10'), r('2026-10-01', '2026-10-10')], 'u1', NOW);
  assert.equal(g.gradeId, 'gold');
  assert.equal(g.discountRate, 0.03);
});

test('같은 날 두 대면 각각 센다', () => {
  const g = computeMemberGrade([r('2026-11-01', '2026-11-05'), r('2026-11-01', '2026-11-05')], 'u1', NOW);
  assert.equal(g.days, 10);
});

test('출고 전·취소·비회원 접수·남의 예약·1년 지난 예약은 빼고 센다', () => {
  const rows = [
    r('2026-12-01', '2026-12-03'),
    r('2026-12-01', '2026-12-03', { status: 'completed_in' }),
    r('2026-12-01', '2026-12-03', { status: 'cancelled' }),
    r('2026-12-01', '2026-12-03', { memberProvider: undefined }),
    r('2026-12-01', '2026-12-03', { userId: 'u2' }),
    r('2025-11-01', '2025-11-30'),
  ];
  const g = computeMemberGrade(rows, 'u1', NOW);
  assert.equal(g.days, 3);
  assert.equal(g.gradeId, 'basic');
  assert.equal(g.nextGradeName, '실버');
  assert.equal(g.daysToNext, 7);
});
