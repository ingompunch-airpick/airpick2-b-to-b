/** 실행: npm test — 항공사 이름·편명 변경 (2026-12-04) */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalAirlineName,
  flightNumberHint,
  suggestedIcnTerminalForAirline,
  TRINITY_AIRLINE_NAME,
} from './icnAirlineHints';
import { isListedAirline, matchAirlineName } from './flightFields';

test('티웨이 옛 이름 → 트리니티, 1터미널·TW, 목록에 있음', () => {
  for (const n of ['티웨이항공', '트리니티항공', TRINITY_AIRLINE_NAME]) {
    assert.equal(canonicalAirlineName(n), TRINITY_AIRLINE_NAME);
    assert.equal(isListedAirline(n), true);
    assert.equal(suggestedIcnTerminalForAirline(n, '2026-12-20'), 'T1');
    assert.equal(flightNumberHint(n, 'TW201'), null);
  }
  assert.equal(matchAirlineName('트리니티항공 (Trinity Airways)'), TRINITY_AIRLINE_NAME);
});

test('아시아나 KE·OZ 둘 다, 파라타 1터미널·WE', () => {
  assert.equal(flightNumberHint('아시아나항공', 'KE5102'), null);
  assert.equal(flightNumberHint('아시아나항공', 'OZ102'), null);
  assert.equal(isListedAirline('파라타항공'), true);
  assert.equal(suggestedIcnTerminalForAirline('파라타항공', '2026-12-20'), 'T1');
  assert.equal(flightNumberHint('파라타항공', 'WE501'), null);
});

test('12월 17일 이후 옛 아시아나 편명(OZ)이면 KE로 바뀌었다고 안내', () => {
  assert.match(flightNumberHint('아시아나항공', 'OZ102', '2026-12-20') || '', /KE/);
  assert.equal(flightNumberHint('아시아나항공', 'OZ102', '2026-12-16'), null);
  assert.equal(flightNumberHint('아시아나항공', 'KE5102', '2026-12-20'), null);
});
