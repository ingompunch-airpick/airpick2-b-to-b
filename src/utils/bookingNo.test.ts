import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingNoMatches, normalizeBookingNoInput, displayBookingNo } from './bookingNo';
import { reservationMatchesKeyword } from './reservationSearch';

test('예약번호 입력 정규화', () => {
  assert.equal(normalizeBookingNoInput('ap-1201-k7pq'), 'AP-1201-K7PQ');
  assert.equal(normalizeBookingNoInput('AP1201K7PQ'), 'AP-1201-K7PQ');
  assert.equal(normalizeBookingNoInput(' ap 1201 k7pq '), 'AP-1201-K7PQ');
  assert.equal(normalizeBookingNoInput('AP-1201-K7P0'), ''); // 0 은 안 씀
  assert.equal(normalizeBookingNoInput('12가3456'), '');
});

test('예약번호 부분 검색', () => {
  const no = 'AP-0812-6K7Q';
  assert.ok(bookingNoMatches(no, 'AP-0812-6K7Q'));
  assert.ok(bookingNoMatches(no, 'ap0812'));
  assert.ok(bookingNoMatches(no, '08126K7Q'));
  assert.ok(bookingNoMatches(no, '6k7q'));
  // 숫자 4개는 차량·전화 뒷자리라 예약번호로 보지 않음
  assert.equal(bookingNoMatches(no, '8126'), false);
  assert.equal(bookingNoMatches(no, '0812'), false);
  assert.equal(bookingNoMatches(no, 'AP-0813'), false);
});

test('통합 검색에 예약번호 포함', () => {
  const res = { userName: '홍길동', carNumber: '12가3456', bookingNo: 'AP-1201-K7PQ' };
  assert.ok(reservationMatchesKeyword(res, 'AP-1201-K7PQ'));
  assert.ok(reservationMatchesKeyword(res, 'k7pq'));
  assert.ok(reservationMatchesKeyword(res, '3456'));
  assert.equal(reservationMatchesKeyword(res, 'AP-1202'), false);
});

test('표시: 형식 맞는 번호만', () => {
  assert.equal(displayBookingNo({ bookingNo: 'ap-1201-k7pq' }), 'AP-1201-K7PQ');
  assert.equal(displayBookingNo({ bookingNo: 'res_123' }), '');
  assert.equal(displayBookingNo({}), '');
});
