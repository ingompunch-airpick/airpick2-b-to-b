/** 후기 공개용 차량번호 — 지어낸 번호 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { publicCarMask, maskCarNumber } = require('../lib/utils/carNumber.js');

test('앞 첫 글자와 한글만 남긴다', () => {
  assert.equal(publicCarMask('123가4567'), '1**가****');
  assert.equal(publicCarMask('12가 4567'), '1*가****');
  assert.equal(publicCarMask('서울12가3456'), '서***가****');
  assert.equal(maskCarNumber('123가4567'), '1**가****');
});

test('이미 가린 값에 다시 써도 같은 결과', () => {
  assert.equal(publicCarMask('123가45**'), '1**가****');
  assert.equal(publicCarMask('1**가****'), '1**가****');
});

test('한글이 없거나 비면', () => {
  assert.equal(publicCarMask(''), '');
  assert.equal(publicCarMask('ABC1234'), 'A******');
});
