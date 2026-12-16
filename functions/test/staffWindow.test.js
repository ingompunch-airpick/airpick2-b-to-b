/** 직원 접수(ST)·예약 바꾸기 창구: 화면이 보낸 값 검사와 확인 규칙. 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  readStaffOptions,
  overrideCovers,
  makeBookingNo,
  WindowError,
} = require('../lib/reservations/createReservation.js');
const { readScheduleChanges, checksFor } = require('../lib/reservations/changeReservation.js');

function code(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof WindowError);
    return err.code;
  }
  return 'none';
}

test('직원 옵션: 금액·이유·예약 ID 모양 검사', () => {
  const o = readStaffOptions({
    operator: '김기사',
    manualPrice: 55000,
    overrideReasons: ['capacity_full', 'free_pass', 'capacity_full'],
    scheduleBlockOverride: true,
    reservationId: 'res_1797300000000_0123456789abcdef',
  });
  assert.equal(o.operator, '김기사');
  assert.equal(o.manualPrice, 55000);
  assert.deepEqual(o.overrideReasons, ['capacity_full']);
  assert.equal(o.scheduleBlockOverride, true);
  assert.equal(o.reservationId, 'res_1797300000000_0123456789abcdef');

  const empty = readStaffOptions({ manualPrice: '55000', reservationId: '../reservations/x' });
  assert.equal(empty.manualPrice, null);
  assert.equal(empty.reservationId, '');
  assert.equal(empty.operator, '업체 직원');
  assert.deepEqual(empty.overrideReasons, []);
});

test('직원이 확인한 이유가 서버가 걸린 이유를 덮을 때만 통과', () => {
  assert.equal(overrideCovers('parking_full', ['capacity_full']), true);
  assert.equal(overrideCovers('hour_full', ['capacity_full']), true);
  assert.equal(overrideCovers('closed', ['lead_closed']), true);
  assert.equal(overrideCovers('closed', ['capacity_full']), false);
  assert.equal(overrideCovers('parking_full', ['lead_closed']), false);
  assert.equal(overrideCovers('day_full', []), false);
});

test('직원 접수 예약번호: ST-월일-4자리', () => {
  assert.equal(makeBookingNo('ST', new Date('2026-12-16T03:00:00Z'), () => 0), 'ST-1216-2222');
});

test('예약 바꾸기: 일정 칸만, 모양이 틀리면 막는다', () => {
  const c = readScheduleChanges({
    arrivalDate: '2026-12-24',
    arrivalTime: '18:30:00',
    isIndoor: false,
    userName: '바꾸면 안 됨',
    totalPrice: 1,
  });
  assert.deepEqual(c, { arrivalDate: '2026-12-24', arrivalTime: '18:30', isIndoor: false });
  assert.equal(code(() => readScheduleChanges({ departureDate: '2026-1-2' })), 'bad_date');
  assert.equal(code(() => readScheduleChanges({ departureTime: '25:00' })), 'bad_time');
  assert.equal(code(() => readScheduleChanges({ arrivalTerminal: 'T3' })), 'bad_terminal');
  assert.equal(code(() => readScheduleChanges({ userName: 'x' })), 'nothing_to_change');
});

test('예약 바꾸기 검사 범위: 연장은 자리만, 입고 전 입고일 변경은 전부, 입고한 차는 자리만', () => {
  assert.deepEqual(checksFor({ arrivalDate: '2026-12-24' }, 'pending'), {
    policy: false,
    parking: true,
    hourly: false,
    daily: false,
  });
  assert.deepEqual(checksFor({ departureDate: '2026-12-20', departureTime: '09:00' }, 'pending'), {
    policy: true,
    parking: true,
    hourly: true,
    daily: true,
  });
  assert.deepEqual(checksFor({ departureTime: '09:00' }, 'pending_in'), {
    policy: true,
    parking: false,
    hourly: true,
    daily: false,
  });
  assert.deepEqual(checksFor({ departureDate: '2026-12-20', arrivalDate: '2026-12-25' }, 'completed_in'), {
    policy: false,
    parking: true,
    hourly: false,
    daily: false,
  });
  assert.deepEqual(checksFor({ isIndoor: true }, 'pending'), {
    policy: false,
    parking: true,
    hourly: false,
    daily: false,
  });
});
