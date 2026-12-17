/** 점검 홈-10·홈-20 — 값은 지어낸 것 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { toReceiptPublic } = require('../lib/reservations/receiptPublic.js');
const { parseCompanyAlimtalkSettings } = require('../lib/alimtalk/companyPolicy.js');

test('접수증 응답에 예약번호가 들어간다', () => {
  assert.equal(toReceiptPublic('res_1', { bookingNo: 'HP-1217-ABCD' }).bookingNo, 'HP-1217-ABCD');
  assert.equal(toReceiptPublic('res_1', {}).bookingNo, undefined);
});

test('업체 전화가 없거나 예전에 잘못 채워진 1545-5746 이면 에어픽 고객센터', () => {
  assert.equal(parseCompanyAlimtalkSettings({}).phone, '0507-1328-5746');
  assert.equal(parseCompanyAlimtalkSettings({ phone: '1545-5746' }).phone, '0507-1328-5746');
  assert.equal(parseCompanyAlimtalkSettings({ phone: '010-1111-2222' }).phone, '010-1111-2222');
});
