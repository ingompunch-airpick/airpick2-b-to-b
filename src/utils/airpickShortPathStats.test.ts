import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateBookingFunnel } from './airpickShortPathStats';

test('예약 창 단계: 기간 안 날짜만 합치고 경로·막힌 칸을 센다', () => {
  const f = aggregateBookingFunnel({
    period: 'range',
    monthPrefix: '2026-12',
    todayYmd: '2026-12-03',
    fromYmd: '2026-12-02',
    funnelDays: [
      { date: '2026-12-01', steps: { open: 99 }, bySource: {}, invalid: {}, auto: {} },
      {
        date: '2026-12-02',
        steps: { open: 10, invalid: 3, confirm: 6, done: 4, fail: 1 },
        bySource: { naver_search: { open: 6, confirm: 4, done: 3 }, direct: { open: 4, confirm: 2, done: 1 } },
        invalid: { tel: 2, car_number: 1 },
        auto: { open: 1 },
      },
      {
        date: '2026-12-03',
        steps: { open: 5, confirm: 2, done: 2 },
        bySource: { naver_search: { open: 5, confirm: 2, done: 2 } },
        invalid: { tel: 1 },
        auto: {},
      },
    ],
  });
  assert.deepEqual(f.steps, { open: 15, invalid: 3, confirm: 8, done: 6, fail: 1 });
  assert.equal(f.auto.open, 1);
  assert.equal(f.rows[0].source, 'naver_search');
  assert.equal(f.rows[0].open, 11);
  assert.equal(f.rows[0].done, 5);
  assert.deepEqual(f.invalidFields.map((x) => [x.label, x.count]), [['휴대전화', 3], ['차량번호', 1]]);
});
