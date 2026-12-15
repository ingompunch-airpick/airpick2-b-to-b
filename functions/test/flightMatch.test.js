/** 항공편 맞추기: 날짜가 다른 같은 편명, 아시아나→대한항공 편명 바뀜. 편명·시각은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { matchArrivalForReservation } = require('../lib/flightDelay/incheonArrivals.js');
const { isFlightCandidate } = require('../lib/flightDelay/checkFlightDelays.js');

function arr(flightId, hhmm, extra = {}) {
  const n = flightId.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^([A-Z]+)0*(\d+)$/, '$1$2');
  return {
    flightId,
    normalizedFlightId: n,
    masterFlightId: '',
    scheduleHhmm: hhmm,
    estimatedHhmm: hhmm,
    remark: '',
    airline: '',
    terminalId: 'P03',
    scheduleYmd: '',
    originAirport: '',
    ...extra,
  };
}

const today = '2026-12-18';

test('편명이 같으면 맞춘다 (날짜 없는 자료는 오늘 편)', () => {
  const list = [arr('KE0094', '1430')];
  const hit = matchArrivalForReservation(list, { flightRaw: 'ke 94', arrivalDate: today, arrivalTime: '14:30', today });
  assert.equal(hit?.flightId, 'KE0094');
});

test('날짜 없는 오늘 편을 어제·내일 예약에 붙이지 않는다', () => {
  const list = [arr('KE0094', '1430')];
  for (const d of ['2026-12-17', '2026-12-19']) {
    assert.equal(matchArrivalForReservation(list, { flightRaw: 'KE94', arrivalDate: d, arrivalTime: '14:30', today }), null);
  }
});

test('날짜가 붙은 자료면 그 날짜 예약에만 맞춘다', () => {
  const list = [
    arr('KE0094', '1430', { scheduleYmd: '2026-12-18' }),
    arr('KE0094', '1430', { scheduleYmd: '2026-12-19', estimatedHhmm: '1500' }),
  ];
  const hit = matchArrivalForReservation(list, { flightRaw: 'KE94', arrivalDate: '2026-12-19', arrivalTime: '14:30', today });
  assert.equal(hit?.estimatedHhmm, '1500');
});

test('OZ 편명이 없으면 같은 시각 KE 편이 딱 하나일 때만 맞춘다', () => {
  const one = [arr('KE0712', '1810'), arr('KE0094', '1430'), arr('7C1102', '1810')];
  const hit = matchArrivalForReservation(one, { flightRaw: 'OZ1085', arrivalDate: today, arrivalTime: '18:10', today });
  assert.equal(hit?.flightId, 'KE0712');

  const two = [arr('KE0712', '1810'), arr('KE0602', '1810')];
  assert.equal(matchArrivalForReservation(two, { flightRaw: 'OZ1085', arrivalDate: today, arrivalTime: '18:10', today }), null);

  assert.equal(matchArrivalForReservation(one, { flightRaw: 'OZ1085', arrivalDate: today, arrivalTime: '18:15', today }), null);
});

test('같은 시각 KE 편이 여럿이면 여행지로 좁힌다', () => {
  const two = [
    arr('KE0712', '1810', { originAirport: '오사카/간사이' }),
    arr('KE0602', '1810', { originAirport: '홍콩' }),
  ];
  const hit = matchArrivalForReservation(two, {
    flightRaw: 'OZ1085',
    arrivalDate: today,
    arrivalTime: '18:10',
    today,
    destination: '오사카',
  });
  assert.equal(hit?.flightId, 'KE0712');
});

test('한 번 맞춘 KE 편은 찾는 시각이 바뀌어도 계속 쓴다', () => {
  const list = [arr('KE0712', '1810', { estimatedHhmm: '1840' }), arr('KE0602', '1840')];
  const hit = matchArrivalForReservation(list, {
    flightRaw: 'OZ1085',
    arrivalDate: today,
    arrivalTime: '18:40',
    today,
    trackedFlight: 'KE0712',
  });
  assert.equal(hit?.flightId, 'KE0712');
});

test('OZ 편명 그대로 자료에 있으면 그것을 쓴다 (KE 로 넘어가기 전)', () => {
  const list = [arr('OZ1085', '1810'), arr('KE0712', '1810')];
  const hit = matchArrivalForReservation(list, { flightRaw: 'OZ1085', arrivalDate: today, arrivalTime: '18:10', today });
  assert.equal(hit?.flightId, 'OZ1085');
});

test('볼 예약: 오늘은 지금처럼, 어제·내일은 주차 중인 차만', () => {
  const base = { arrivalFlight: 'KE94', airport: 'ICN' };
  assert.equal(isFlightCandidate({ ...base, arrivalDate: today, status: 'pending' }, today), true);
  assert.equal(isFlightCandidate({ ...base, arrivalDate: today, status: 'cancelled' }, today), false);
  assert.equal(isFlightCandidate({ ...base, arrivalDate: '2026-12-19', status: 'completed_in' }, today), true);
  assert.equal(isFlightCandidate({ ...base, arrivalDate: '2026-12-19', status: 'pending' }, today), false);
  assert.equal(isFlightCandidate({ ...base, arrivalDate: '2026-12-20', status: 'completed_in' }, today), false);
  assert.equal(isFlightCandidate({ ...base, arrivalFlight: '', arrivalDate: today, status: 'pending' }, today), false);
});
