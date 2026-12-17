const test = require('node:test');
const assert = require('node:assert/strict');
const {
  maskPersonName,
  maskPhoneNumber,
  publicLookupReservation,
} = require('../lib/reservations/publicReservation');
const { lookupLockKey } = require('../lib/api/lookupReservation');

test('이름은 첫 글자만 남긴다', () => {
  assert.equal(maskPersonName('홍길동'), '홍**');
  assert.equal(maskPersonName('김'), '김*');
  assert.equal(maskPersonName(''), '');
});

test('전화번호는 앞 3자리와 끝 4자리만 남긴다', () => {
  assert.equal(maskPhoneNumber('010-1234-5678'), '010-****-5678');
  assert.equal(maskPhoneNumber('01012345678'), '010-****-5678');
  assert.equal(maskPhoneNumber('+82 10-1234-5678'), '010-****-5678');
  assert.equal(maskPhoneNumber('1234'), '****');
  assert.equal(maskPhoneNumber(undefined), '');
});

test('조회 응답은 이름·전화번호를 가리고 비밀번호·토큰을 뺀다', () => {
  const out = publicLookupReservation({
    userName: '홍길동',
    phone: '010-1234-5678',
    carNumber: '12가3456',
    reservationPassword: '1234',
    receiptToken: 'abc',
    userId: 'u1',
  });
  assert.deepEqual(out, {
    userName: '홍**',
    phone: '010-****-5678',
    carNumber: '12가3456',
  });
});

test('조회 응답은 직원용 칸(메모·파트너 몫·결제 번호)을 내보내지 않는다', () => {
  const out = publicLookupReservation({
    status: 'scheduled',
    carNumber: '12가3456',
    checkedInBy: '기사 김',
    adminMemo: '손님 응대 메모',
    paymentNotes: '현장 카드',
    affiliateReferrerCreditWon: 3000,
    createdByName: '접수 직원',
    payment: { status: 'paid', amount: 47500, paymentId: 'pay_1', receiptUrl: 'https://example.com/r' },
    paymentRefund: { won: 23750, reason: '손님 요청', cancellationId: 'c1' },
  });
  assert.deepEqual(out, {
    status: 'scheduled',
    carNumber: '12가3456',
    checkedInBy: '기사 김',
    payment: { status: 'paid', amount: 47500 },
    paymentRefund: { won: 23750 },
  });
});

test('같은 조회 대상은 적는 방식이 달라도 같은 잠금 키', () => {
  assert.equal(lookupLockKey('phone', '010-1234-5678'), lookupLockKey('phone', '01012345678'));
  assert.equal(lookupLockKey('phone', '010-1234-5678'), lookupLockKey('phone', '+82 10 1234 5678'));
  assert.equal(lookupLockKey('carNumber', '12가 3456'), lookupLockKey('carNumber', '3456'));
  assert.equal(lookupLockKey('bookingNo', ' ap-2612-abcd '), 'bookingNo:AP-2612-ABCD');
  assert.notEqual(lookupLockKey('carNumber', '3456'), lookupLockKey('phone', '3456'));
});
