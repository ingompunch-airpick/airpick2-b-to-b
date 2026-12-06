/** 주차장 이름 · 시트 「인계」 — 업체 정보는 지어낸 값 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  lotDisplayName,
  storageLabel,
  handoffSheetLabel,
} = require('../lib/reservations/companyPlaces.js');

test('주차장 이름: 번호만이면 실내/야외, 고유 이름은 괄호로', () => {
  assert.equal(lotDisplayName({ type: 'indoor', name: '실내1' }), '실내');
  assert.equal(lotDisplayName({ type: 'outdoor', name: '실외1' }), '야외');
  assert.equal(lotDisplayName({ type: 'indoor', name: '수린나' }), '실내(수린나)');
  assert.equal(lotDisplayName({ type: 'indoor', name: '실내(A)' }), '실내(A)');
  assert.equal(lotDisplayName({ type: 'outdoor', name: '' }), '야외');
});

test('보관방식: 고른 주차장이 없으면 예전처럼 실내/야외', () => {
  const lots = [{ id: 'a', type: 'indoor', name: '수린나' }];
  assert.equal(storageLabel({ parkingLotId: 'a', isIndoor: true }, lots), '실내(수린나)');
  assert.equal(storageLabel({ isIndoor: false }, lots), '야외');
  assert.equal(storageLabel({ parkingLotId: 'gone', isIndoor: true }, lots), '실내');
});

test('시트 인계: 알림톡과 같은 규칙', () => {
  const curbOnly = [{ id: 'c', curb: true }];
  assert.equal(handoffSheetLabel({ companyId: 'demo' }, curbOnly), '출국장');
  assert.equal(handoffSheetLabel({ companyId: 'demo', handoffType: 'drop' }, curbOnly), '단기주차장');
  assert.equal(handoffSheetLabel({ companyId: 'demo' }, []), '-');
});
