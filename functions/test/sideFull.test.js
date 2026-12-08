/** 접수 표(업체 홈·에어픽 × 실내·야외) — 새 예약만 막고, 직원 앱 접수는 항상 받는다. 업체 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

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

const { enforceBookingPolicyOnCreate, airpickSideClosed, homepageSideClosed } = require(path.join('..', 'lib', 'bookingPolicy.js'));

const base = { companyId: 'c1', departureDate: '2027-01-10', departureTime: '10:00', arrivalDate: '2027-01-12' };
async function run(id, extra) {
  return enforceBookingPolicyOnCreate(id, { ...base, ...extra });
}

test('칸 읽기', () => {
  assert.equal(airpickSideClosed({ airpickClosedOutdoor: true }, false, '2027-01-10'), true);
  assert.equal(airpickSideClosed({ airpickClosedOutdoor: true }, true, '2027-01-10'), false);
  assert.equal(homepageSideClosed({ homepageClosedIndoor: true }, true), true);
  assert.equal(homepageSideClosed({}, true), false);
});

test('에어픽 야외만 마감: 에어픽 야외만 막고 나머지는 받는다', async () => {
  companyDoc = { airpickClosedOutdoor: true };
  deleted.length = 0;
  assert.equal(await run('a1', { isIndoor: false, createdBy: 'airpick-b2c' }), true);
  assert.equal(await run('a2', { isIndoor: true, createdBy: 'airpick-b2c' }), false);
  assert.equal(await run('a3', { isIndoor: false, createdBy: 'homepage' }), false);
  assert.equal(await run('a4', { isIndoor: false, createdBy: 'b2b' }), false);
  assert.deepEqual(deleted, ['reservations/a1']);
});

test('업체 홈 야외만 마감: 업체 홈 야외만 막는다', async () => {
  companyDoc = { homepageClosedOutdoor: true };
  deleted.length = 0;
  assert.equal(await run('h1', { isIndoor: false, createdBy: 'homepage' }), true);
  assert.equal(await run('h2', { isIndoor: true, createdBy: 'homepage' }), false);
  assert.equal(await run('h3', { isIndoor: false, createdBy: 'airpick-b2c' }), false);
  assert.deepEqual(deleted, ['reservations/h1']);
});

test('네 칸 다 마감이어도 직원이 앱에서 넣은 예약은 받는다', async () => {
  companyDoc = {
    airpickClosedIndoor: true,
    airpickClosedOutdoor: true,
    homepageClosedIndoor: true,
    homepageClosedOutdoor: true,
  };
  deleted.length = 0;
  assert.equal(await run('s1', { isIndoor: false, createdBy: 'b2b' }), false);
  assert.equal(await run('s2', { isIndoor: true, createdBy: 'b2b' }), false);
  assert.deepEqual(deleted, []);
});
