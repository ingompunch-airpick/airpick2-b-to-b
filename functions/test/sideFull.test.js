/** 실내·야외 만차 스위치 — 새 예약만 막고, 직원 앱 접수는 서버가 지우지 않는다. 업체 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// firebase-admin 가짜: 업체 문서 읽기, 예약 문서 지우기만 흉내
const deleted = [];
let companyDoc = {};
const fakeDb = {
  collection: (name) => ({
    doc: (id) => ({
      get: async () => ({ exists: name === 'companies', data: () => companyDoc }),
      delete: async () => {
        deleted.push(`${name}/${id}`);
      },
      collection: () => ({ get: async () => ({ docs: [] }), doc: () => ({ delete: async () => {} }) }),
    }),
  }),
};
const adminPath = require.resolve('firebase-admin');
require.cache[adminPath] = {
  id: adminPath,
  filename: adminPath,
  loaded: true,
  exports: { firestore: Object.assign(() => fakeDb, { FieldValue: {} }) },
};

const { enforceBookingPolicyOnCreate, sideFull } = require(path.join('..', 'lib', 'bookingPolicy.js'));

const base = { companyId: 'c1', departureDate: '2027-01-10', departureTime: '10:00', arrivalDate: '2027-01-12' };

test('스위치 값 읽기', () => {
  assert.equal(sideFull({ outdoorFull: true }, false), true);
  assert.equal(sideFull({ outdoorFull: true }, true), false);
  assert.equal(sideFull({}, false), false);
});

test('야외 만차: 에어픽·업체 홈페이지 새 야외 예약은 막는다', async () => {
  companyDoc = { outdoorFull: true };
  deleted.length = 0;
  assert.equal(await enforceBookingPolicyOnCreate('r1', { ...base, isIndoor: false, createdBy: 'homepage' }), true);
  assert.equal(await enforceBookingPolicyOnCreate('r2', { ...base, isIndoor: false, createdBy: 'airpick-b2c' }), true);
  assert.deepEqual(deleted.filter((d) => d.startsWith('reservations/')), ['reservations/r1', 'reservations/r2']);
});

test('야외 만차여도 실내 예약은 받는다', async () => {
  companyDoc = { outdoorFull: true };
  deleted.length = 0;
  assert.equal(await enforceBookingPolicyOnCreate('r3', { ...base, isIndoor: true, createdBy: 'homepage' }), false);
  assert.deepEqual(deleted, []);
});

test('직원이 앱에서 넣은 예약은 만차여도 서버가 지우지 않는다 (예전 앱 보호)', async () => {
  companyDoc = { outdoorFull: true };
  deleted.length = 0;
  assert.equal(await enforceBookingPolicyOnCreate('r4', { ...base, isIndoor: false, createdBy: 'b2b' }), false);
  assert.deepEqual(deleted, []);
});
