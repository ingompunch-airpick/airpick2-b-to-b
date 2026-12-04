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
