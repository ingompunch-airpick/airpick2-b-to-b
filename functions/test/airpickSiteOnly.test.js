const test = require('node:test');
const assert = require('node:assert/strict');
const { isAirpickSiteReservation } = require('../lib/reservations/publicReservation');

test('에어픽 예약만 에어픽 사이트 조회·취소에 나온다', () => {
  assert.equal(isAirpickSiteReservation({ createdBy: 'airpick-b2c' }), true);
  assert.equal(isAirpickSiteReservation({ createdBy: ' Airpick-B2C ' }), true);
});

test('업체 홈페이지·직원 접수 예약은 나오지 않는다', () => {
  assert.equal(isAirpickSiteReservation({ createdBy: 'homepage' }), false);
  assert.equal(isAirpickSiteReservation({ createdBy: 'b2b' }), false);
  assert.equal(isAirpickSiteReservation({ createdBy: 'partner-api' }), false);
});

test('표시가 없는 옛 예약은 그대로 나온다', () => {
  assert.equal(isAirpickSiteReservation({}), true);
  assert.equal(isAirpickSiteReservation({ createdBy: '' }), true);
  assert.equal(isAirpickSiteReservation(undefined), true);
});
