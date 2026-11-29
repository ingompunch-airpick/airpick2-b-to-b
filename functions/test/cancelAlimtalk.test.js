/** 취소 안내 알림톡 — 언제 보내고 무슨 말로 보내는지. 예약 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { cancelNotice, buildCancelParams } = require('../lib/alimtalk/templateParams.js');
const { buildAgainUrl, buildAgainSearchPath } = require('../lib/alimtalk/receiptUrl.js');
const { resolveAlimtalkEvents } = require('../lib/alimtalk/sendReservationAlimtalk.js');

const paid = { status: 'paid', amount: 52000 };

test('업체 사정·결항은 늘 보내고, 결제했으면 전액 환불 문구', () => {
  assert.deepEqual(cancelNotice({ cancelledBy: 'partner', payment: paid }), {
    reason: '업체 사정',
    refund: '결제하신 52,000원 전액 환불',
  });
  assert.deepEqual(cancelNotice({ cancelledBy: 'flight_cancelled' }), {
    reason: '출국편 결항',
    refund: '결제 전 예약이라 환불할 금액이 없어요',
  });
});

test('손님 쪽 취소는 결제한 돈이 있을 때만 · 테스트·결제 만료는 안 보냄', () => {
  assert.equal(cancelNotice({ cancelledBy: 'customer' }), null);
  assert.deepEqual(
    cancelNotice({ cancelledBy: 'customer', payment: { status: 'partial_refunded', amount: 52000 }, paymentRefund: { won: 26000 } }),
    { reason: '직접 취소', refund: '26,000원 환불' }
  );
  assert.deepEqual(cancelNotice({ cancelledBy: 'customer_request', payment: paid }), {
    reason: '고객 요청',
    refund: '52,000원 환불',
  });
  assert.equal(cancelNotice({ cancelledBy: 'void', payment: paid }), null);
  assert.equal(cancelNotice({ cancelledBy: 'payment_timeout' }), null);
});

test('업체가 받은 손님 요청 취소는 손님 취소와 같은 환불 규정 (업체가 누른 시각 기준)', () => {
  const r = { cancelledBy: 'customer_request', payment: paid, departureDate: '2026-12-10', departureTime: '09:30' };
  // 맡기기 이틀 전 → 전액
  assert.equal(cancelNotice(r, new Date('2026-12-08T09:30:00+09:00')).refund, '52,000원 환불');
  // 맡기기 5시간 전 → 50%
  assert.equal(cancelNotice(r, new Date('2026-12-10T04:30:00+09:00')).refund, '26,000원 환불');
  // 맡기는 시각이 지남 → 환불 없음
  assert.equal(cancelNotice(r, new Date('2026-12-10T10:00:00+09:00')).refund, '환불 규정상 환불 금액이 없어요');
  // 업체 사정은 시각과 상관없이 전액
  assert.equal(
    cancelNotice({ ...r, cancelledBy: 'partner' }, new Date('2026-12-10T10:00:00+09:00')).refund,
    '결제하신 52,000원 전액 환불'
  );
});

test('방금 취소된 예약에만 cancel 이벤트 (한 번만)', () => {
  const before = { id: 'r1', status: 'pending' };
  const after = { id: 'r1', status: 'cancelled', cancelledBy: 'partner' };
  assert.deepEqual(resolveAlimtalkEvents(before, after), ['cancel']);
  assert.deepEqual(resolveAlimtalkEvents(after, { ...after, payment: { status: 'refunded' } }), []);
  assert.deepEqual(
    resolveAlimtalkEvents(before, { ...after, alimtalkSent: { cancel: { requestId: 'x' } } }),
    []
  );
  assert.deepEqual(resolveAlimtalkEvents(before, { ...after, cancelledBy: 'void' }), []);
});

test('「다른 업체 보기」 주소는 같은 터미널·주차·일정', () => {
  const r = {
    departureTerminal: 'T2',
    isIndoor: false,
    departureDate: '2026-12-10',
    departureTime: '9:30',
    arrivalDate: '2026-12-13',
    arrivalTime: '18:00',
  };
  assert.equal(buildAgainSearchPath(r), 'T2-outdoor-202612100930-202612131800');
  assert.equal(buildAgainUrl(r), 'https://www.에어픽.kr/again/T2-outdoor-202612100930-202612131800');
  assert.equal(buildAgainSearchPath({ departureTerminal: 'T1' }), 'home');
  const params = buildCancelParams(
    { id: 'r1', userName: '홍길동', carNumber: '12가 3456', cancelledBy: 'partner', payment: paid, ...r },
    '주차벅스'
  );
  assert.equal(params.업체명, '주차벅스');
  assert.equal(params.취소사유, '업체 사정');
  assert.equal(params.차량번호, '12가3456');
  assert.equal(params.검색, 'T2-outdoor-202612100930-202612131800');
});
