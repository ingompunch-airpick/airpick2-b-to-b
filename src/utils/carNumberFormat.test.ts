import test from 'node:test';
import assert from 'node:assert/strict';
import { isLikelyCarNumber } from './carNumberFormat';

test('차량번호 형식: 손님 사이트와 같은 규칙 (값은 지어낸 것)', () => {
  for (const ok of ['12가3456', '123가 4567', '서울12가3456', ' 12 가 3456 ']) assert.ok(isLikelyCarNumber(ok), ok);
  for (const bad of ['', '1234', '12가345', 'abc1234', '12가34567']) assert.ok(!isLikelyCarNumber(bad), bad);
});
