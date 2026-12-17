/** 예약 문서 보관 기간 — 출고 후 5년 (점검 서-13). 날짜는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PURGE_RESERVATION_DOCUMENTS,
  RESERVATION_DATA_RETENTION_DAYS,
  PHOTO_STORAGE_RETENTION_DAYS,
  resolvePurgeSchedule,
} = require('../lib/retention.js');

test('예약 문서는 출고 후 5년 뒤에 지운다', () => {
  assert.equal(PURGE_RESERVATION_DOCUMENTS, true);
  assert.equal(RESERVATION_DATA_RETENTION_DAYS, 1827);
  const s = resolvePurgeSchedule({ status: 'completed_out', completedOutAt: '2026-12-20T03:00:00.000Z' });
  // 윤년(2028)이 끼어도 5년이 지난 뒤
  assert.ok(s.dataPurgeAt >= '2031-12-20T03:00:00.000Z');
  assert.ok(s.dataPurgeAt < '2031-12-23T00:00:00.000Z');
});

test('사진은 지금처럼 출고 10일 뒤', () => {
  assert.equal(PHOTO_STORAGE_RETENTION_DAYS, 10);
  const s = resolvePurgeSchedule({ status: 'completed_out', completedOutAt: '2026-12-20T03:00:00.000Z' });
  assert.equal(s.storagePurgeAt, '2026-12-30T03:00:00.000Z');
});

test('출고 전 예약은 지울 날짜가 없다', () => {
  assert.equal(resolvePurgeSchedule({ status: 'completed_in' }), null);
});
