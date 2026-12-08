/** 결제 전 예약 완료(reservation4)·입고 완료(checkin1) — 등록 본문과 코드 변수·버튼이 맞는지. 예약 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { renderNcpTemplateContent, templateVariableNames } = require('../lib/alimtalk/ncpTemplates.js');
const { buildReserveParams, buildCheckinParams, depositGuideText } = require('../lib/alimtalk/templateParams.js');
const { resolveAlimtalkButtons } = require('../lib/alimtalk/sendReservationAlimtalk.js');

const r = {
  id: 'r1',
  userName: '홍길동',
  carNumber: '12가 3456',
  companyName: '데모주차',
  departureDate: '2026-12-20',
  departureTime: '07:00',
  departureTerminal: 'T1',
  arrivalDate: '2026-12-25',
  arrivalTime: '18:35',
  arrivalFlight: 'ke 123',
  totalPrice: 55000,
  receiptLinkCode: 'abc123def456',
};
const options = { companyName: '데모주차', companyPhone: '010-1234-5678', handoffMethod: '대면', pickupGuide: '출국장 3층' };

function assertAllFilled(code, params) {
  for (const name of templateVariableNames(code)) {
    assert.ok(params[name] !== undefined && params[name] !== '', `${code} #{${name}} 비어 있음`);
  }
  const out = renderNcpTemplateContent(code, null, params);
  assert.ok(out, code);
  assert.ok(!/#\{/.test(out.content), `${code} 치환 안 된 변수: ${out.content}`);
  return out;
}

test('reservation4: 모든 변수 채움, 제목 없음(기본형), 요금·결제 방법', () => {
  const params = buildReserveParams(r, options, '', { info: null });
  const out = assertAllFilled('reservation4', params);
  assert.equal(out.title, undefined);
  assert.match(out.content, /■ 요금: 55,000원/);
  assert.match(out.content, /■ 결제 방법: 업체가 예약 확인 후 입금 방법 안내/);
});

test('reservation4 템플릿 본문 261자 (콘솔 등록본과 같음)', () => {
  const out = renderNcpTemplateContent('reservation4', null, {});
  assert.equal(out.content.length, 261);
});

test('checkin1 템플릿 본문 269자, 제목 없음, 모든 변수 채움', () => {
  assert.equal(renderNcpTemplateContent('checkin1', null, {}).content.length, 269);
  const out = assertAllFilled('checkin1', buildCheckinParams(r, '010-1234-5678', '', new Date(), '실내(수린나)'));
  assert.equal(out.title, undefined);
});

test('reservation3 은 그대로 (되돌리기용)', () => {
  const out = assertAllFilled('reservation3', buildReserveParams(r, options));
  assert.equal(out.title, '[에어픽] 예약 완료');
});

test('결제 방법 문구: 본사 확인 계좌만, 현장 결제, 나머지는 안내 문구', () => {
  assert.equal(depositGuideText(null), '업체가 예약 확인 후 입금 방법 안내');
  assert.equal(
    depositGuideText({ method: 'account', bankName: '카카오뱅크', accountNumber: '3333-01-2345678', accountHolder: '홍길동', verified: false }),
    '업체가 예약 확인 후 입금 방법 안내'
  );
  assert.equal(
    depositGuideText({ method: 'account', bankName: '카카오뱅크', accountNumber: '3333-01-2345678', accountHolder: '홍길동', verified: true }),
    '카카오뱅크 3333-01-2345678 (예금주 홍길동) 입금'
  );
  assert.equal(depositGuideText({ method: 'onsite', verified: false }), '차 맡길 때 현장에서 결제');
});

test('버튼: reservation4 = 내 예약 보기 · 가는 길 / reservation3 = 접수증 보기 · 가는 길 보기 / checkin1 = 입고 사진 보기', () => {
  const b4 = resolveAlimtalkButtons('reserve', r, 'reservation4');
  assert.deepEqual(b4.map((b) => b.name), ['내 예약 보기', '가는 길']);
  assert.equal(b4[0].linkMo, 'https://www.에어픽.kr/my?r=abc123def456');
  assert.equal(b4[1].linkMo, 'https://www.에어픽.kr/directions/abc123def456');
  const b3 = resolveAlimtalkButtons('reserve', r, 'reservation3');
  assert.deepEqual(b3.map((b) => b.name), ['접수증 보기', '가는 길 보기']);
  const c = resolveAlimtalkButtons('checkin', r, 'checkin1');
  assert.deepEqual(c.map((b) => b.name), ['입고 사진 보기']);
});

test('결제 완료 에어픽 예약만 reservation5 (.env RESERVE_PAID 가 있을 때)', () => {
  const { paidReserveTemplateCode } = require('../lib/alimtalk/sendReservationAlimtalk.js');
  const paid = { ...r, payment: { status: 'paid', amount: 55000 } };
  delete process.env.NCP_ALIMTALK_TEMPLATE_RESERVE_PAID;
  assert.equal(paidReserveTemplateCode('reserve', 'airpick-b2c', paid, 'ncp'), '');
  process.env.NCP_ALIMTALK_TEMPLATE_RESERVE_PAID = 'reservation5';
  assert.equal(paidReserveTemplateCode('reserve', 'airpick-b2c', paid, 'ncp'), 'reservation5');
  assert.equal(paidReserveTemplateCode('reserve', 'airpick-b2c', r, 'ncp'), '');
  assert.equal(paidReserveTemplateCode('reserve', 'airpick-b2c', { ...r, payment: { status: 'awaiting', amount: 55000 } }, 'ncp'), '');
  assert.equal(paidReserveTemplateCode('reserve', 'partner-home', paid, 'ncp'), '');
  assert.equal(paidReserveTemplateCode('remind', 'airpick-b2c', paid, 'ncp'), '');
  delete process.env.NCP_ALIMTALK_TEMPLATE_RESERVE_PAID;
});

test('reservation5 본문 216자 (콘솔 캡처 12-08)', () => {
  assert.equal(renderNcpTemplateContent('reservation5', null, {}).content.length, 216);
});

test('reservation5: 모든 변수 채움, 결제 금액은 실제 결제액', () => {
  const paid = { ...r, totalPrice: 60000, payment: { status: 'paid', amount: 55000 } };
  const out = assertAllFilled('reservation5', buildReserveParams(paid, options, '', undefined, true));
  assert.equal(out.title, undefined);
  assert.match(out.content, /■ 결제: 55,000원 결제 완료/);
  assert.deepEqual(resolveAlimtalkButtons('reserve', r, 'reservation5').map((b) => b.name), ['내 예약 보기', '가는 길']);
});
