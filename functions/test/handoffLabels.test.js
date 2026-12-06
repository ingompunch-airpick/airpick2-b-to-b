/** 알림톡 입고 방식·만남 장소 — 손님이 고른 방식이 먼저. 업체 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveHandoffType } = require('../lib/alimtalk/handoffLabels.js');

const mixed = [
  { id: 'pp_drop', drop: true, curb: false, meetGreet: false },
  { id: 'pp_curb', drop: false, curb: true, meetGreet: false },
];

test('대면을 고른 손님은 드랍 상품이 있어도 출국장', () => {
  assert.equal(resolveHandoffType('demo', mixed, { faceToFace: true }), 'curb');
  assert.equal(resolveHandoffType('demo', mixed, { valetFee: 10000 }), 'curb');
});

test('비대면으로 고른 상품을 따른다', () => {
  assert.equal(resolveHandoffType('demo', mixed, { parkingProductId: 'pp_drop' }), 'drop');
  assert.equal(
    resolveHandoffType('demo', [{ id: 'pp_g', meetGreet: true }, ...mixed], { parkingProductId: 'pp_g' }),
    'meet_greet'
  );
  assert.equal(resolveHandoffType('demo', mixed, { dropFee: 5000 }), 'drop');
});

test('기록이 없으면 예전처럼 업체 상품 기준(여러 개면 드랍)', () => {
  assert.equal(resolveHandoffType('demo', mixed, {}), 'drop');
  assert.equal(resolveHandoffType('demo', [{ id: 'c', curb: true }], {}), 'curb');
  assert.equal(resolveHandoffType('demo', [], {}), null);
});

test('잇차 계열(가유·시즌·하이)은 그대로 드랍', () => {
  assert.equal(resolveHandoffType('gayu', mixed, { faceToFace: true }), 'drop');
});

test('숨긴 상품은 기록 없는 예약 추정에서 뺀다', () => {
  assert.equal(
    resolveHandoffType('demo', [{ id: 'd', drop: true, hidden: true }, { id: 'c', curb: true }], {}),
    'curb'
  );
});

test('업체가 정한 인계 방식(handoffType)이 가장 먼저 — 잇차·대면 기록보다 앞', () => {
  assert.equal(resolveHandoffType('gayu', mixed, { handoffType: 'curb' }), 'curb');
  assert.equal(resolveHandoffType('demo', mixed, { handoffType: 'drop', faceToFace: true }), 'drop');
  assert.equal(resolveHandoffType('demo', mixed, { handoffType: 'weird', faceToFace: true }), 'curb');
});
