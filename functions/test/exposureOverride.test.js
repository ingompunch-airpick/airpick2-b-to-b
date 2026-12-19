/** 이달 추천순 직접 정하기 (12/19) — 값 검사와 덮어쓰기 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeOverrideWeight,
  overridesFromDoc,
  weightsFromDoc,
  mergeExposureWeights,
} = require('../lib/partnerScore/exposureOverride.js');

test('노출 값은 0~5, 0.5 단위만', () => {
  assert.equal(normalizeOverrideWeight(2.5), 2.5);
  assert.equal(normalizeOverrideWeight('3'), 3);
  assert.equal(normalizeOverrideWeight(0), 0);
  assert.equal(normalizeOverrideWeight(5), 5);
  assert.equal(normalizeOverrideWeight(5.5), null);
  assert.equal(normalizeOverrideWeight(-1), null);
  assert.equal(normalizeOverrideWeight(2.3), null);
  assert.equal(normalizeOverrideWeight('abc'), null);
  assert.equal(normalizeOverrideWeight(''), null);
  assert.equal(normalizeOverrideWeight(null), null);
});

test('직접 값은 그 업체만 덮고 나머지는 자동 값 그대로', () => {
  const auto = { wawa: 3, bucks: 2, asia: 1, gayu: 1, hi: 1 };
  const merged = mergeExposureWeights(auto, { bucks: { weight: 2.5 }, asia: { weight: 2 } });
  assert.deepEqual(merged, { wawa: 3, bucks: 2.5, asia: 2, gayu: 1, hi: 1 });
  assert.deepEqual(auto, { wawa: 3, bucks: 2, asia: 1, gayu: 1, hi: 1 }, '자동 값은 바뀌지 않음');
});

test('자동 값에 없는 업체(신규)도 직접 값을 넣을 수 있음', () => {
  assert.deepEqual(mergeExposureWeights({ wawa: 3 }, { newco: { weight: 4 } }), { wawa: 3, newco: 4 });
});

test('저장 문서에서 이상한 값은 버림', () => {
  const doc = {
    companies: {
      bucks: { weight: 2.5, memo: '현장 점검', by: 'a@b.c', at: 't' },
      asia: { weight: 9, memo: 'x' },
      hi: { weight: 'nope' },
    },
  };
  const out = overridesFromDoc(doc);
  assert.deepEqual(Object.keys(out), ['bucks']);
  assert.equal(out.bucks.memo, '현장 점검');
  assert.deepEqual(overridesFromDoc(undefined), {});
  assert.deepEqual(weightsFromDoc({ weights: { wawa: 3, bad: 'x', neg: -1 } }), { wawa: 3 });
});
