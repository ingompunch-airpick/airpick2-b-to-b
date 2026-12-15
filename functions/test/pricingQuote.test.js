/**
 * 서버 요금 계산(pricing/quote) 정답 금액표.
 * 업체 설정은 2026-12-15 에 손님 사이트가 읽는 companies 문서의 요금 칸을 그대로 옮긴 것.
 * 금액은 손님 사이트 계산(getPriceBreakdown)과 12,000개 무작위 경우에서 1원도 다르지 않음을 따로 확인했다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { quotePrice, pricingCompanyFromDoc, parkingDayCount, inNightWindow } = require('../lib/pricing/quote.js');

const DOCS = {
  wawa: { name: '와와 발렛', base_price: 40000, base_days: 2, extra_day_price: 5000, indoorBasePrice: 40000, indoorBaseDays: 2, indoorExtraPrice: 10000, outdoorBasePrice: 40000, outdoorBaseDays: 2, outdoorExtraPrice: 5000, surchargePrice: 20000, surchargeStartTime: '19:00', surchargeEndTime: '04:55', t2Surcharge: 0, valetFeeT1: 0, valetFeeT2: 0, peakSurcharge: 0, peakStartTime: '', peakEndTime: '' },
  bucks: { name: '주차벅스 주차대행', base_price: 40000, base_days: 2, extra_day_price: 5000, indoorBasePrice: 40000, indoorBaseDays: 2, indoorExtraPrice: 10000, outdoorBasePrice: 40000, outdoorBaseDays: 2, outdoorExtraPrice: 5000, surchargePrice: 15000, surchargeStartTime: '19:00', surchargeEndTime: '04:55', t2Surcharge: 10000, valetFeeT1: 0, valetFeeT2: 0 },
  asia: { name: '아시아 주차대행', base_price: 40000, base_days: 2, extra_day_price: 10000, indoorBasePrice: 40000, indoorBaseDays: 2, indoorExtraPrice: 10000, outdoorBasePrice: 15000, outdoorBaseDays: 1, outdoorExtraPrice: 5000, surchargePrice: 20000, surchargeStartTime: '19:00', surchargeEndTime: '04:55', t2Surcharge: 0 },
  gayu: { name: '가유 주차대행', base_price: 40000, base_days: 3, extra_day_price: 5000, indoorBasePrice: 0, indoorBaseDays: 0, indoorExtraPrice: 0, outdoorBasePrice: 40000, outdoorBaseDays: 3, outdoorExtraPrice: 5000, surchargePrice: 10000, surchargeStartTime: '19:00', surchargeEndTime: '04:55', t2Surcharge: 10000 },
  hi: { name: '안녕 주차대행', parentCompanyId: 'gayu', base_price: 40000, base_days: 3, extra_day_price: 5000, indoorBasePrice: 0, indoorBaseDays: 0, indoorExtraPrice: 0, outdoorBasePrice: 40000, outdoorBaseDays: 3, outdoorExtraPrice: 5000, surchargePrice: 10000, surchargeStartTime: '19:00', surchargeEndTime: '04:55', t2Surcharge: 10000 },
  season: { name: '시즌주차대행', parentCompanyId: 'gayu', base_price: 40000, base_days: 3, extra_day_price: 5000, indoorBasePrice: 30000, indoorBaseDays: 1, indoorExtraPrice: 10000, outdoorBasePrice: 40000, outdoorBaseDays: 3, outdoorExtraPrice: 5000, surchargePrice: 10000, surchargeStartTime: '19:00', surchargeEndTime: '04:55', t2Surcharge: 10000 },
};

function q(id, over = {}, docOver = {}) {
  return quotePrice({
    company: pricingCompanyFromDoc(id, { ...DOCS[id], ...docOver }),
    departureDate: '2026-12-15',
    departureTime: '10:00',
    arrivalDate: '2026-12-18',
    arrivalTime: '10:00',
    isIndoor: true,
    departureTerminal: 'T1',
    arrivalTerminal: 'T1',
    handoff: 'none',
    ...over,
  });
}

test('일수: 맡기는 날~찾는 날 포함, 해·달 넘김', () => {
  assert.equal(parkingDayCount('2026-12-15', '2026-12-15'), 1);
  assert.equal(parkingDayCount('2026-12-15', '2026-12-18'), 4);
  assert.equal(parkingDayCount('2026-12-30', '2027-01-02'), 4);
  assert.equal(parkingDayCount('2027-02-27', '2027-03-02'), 4);
  assert.equal(parkingDayCount('', '2026-12-18'), 1);
});

test('야간 구간: 19:00 포함, 04:55 미포함, 자정 넘김', () => {
  assert.equal(inNightWindow('19:00', '19:00', '04:55'), true);
  assert.equal(inNightWindow('18:59', '19:00', '04:55'), false);
  assert.equal(inNightWindow('00:30', '19:00', '04:55'), true);
  assert.equal(inNightWindow('04:54', '19:00', '04:55'), true);
  assert.equal(inNightWindow('04:55', '19:00', '04:55'), false);
});

test('와와: 기본 2일 40,000 + 실내 10,000/일·야외 5,000/일, 야간 각 20,000, 터미널 할증 없음', () => {
  assert.equal(q('wawa').total, 60000);
  assert.equal(q('wawa', { isIndoor: false }).total, 50000);
  assert.equal(q('wawa', { departureTime: '23:30' }).total, 80000);
  assert.equal(q('wawa', { departureTime: '23:30', arrivalTime: '04:54' }).total, 100000);
  assert.equal(q('wawa', { arrivalTime: '04:55' }).total, 60000);
  assert.equal(q('wawa', { departureTerminal: 'T2', arrivalTerminal: 'T2' }).total, 60000);
  // 요금 칸이 비어도 와와 기본값
  assert.equal(q('wawa', {}, { indoorExtraPrice: null, indoorBasePrice: null }).total, 60000);
});

test('주차벅스: 귀국만 제2터미널이어도 터미널 할증 10,000 한 번', () => {
  assert.equal(q('bucks', { arrivalDate: '2026-12-16' }).total, 40000);
  assert.equal(q('bucks', { arrivalDate: '2026-12-16', arrivalTerminal: 'T2' }).total, 50000);
  assert.equal(q('bucks', { arrivalDate: '2026-12-16', departureTerminal: 'T2', arrivalTerminal: 'T2' }).total, 50000);
  assert.equal(q('bucks', { departureTime: '19:00' }).total, 75000);
});

test('아시아: 야외 1일 15,000 + 5,000/일', () => {
  assert.equal(q('asia', { isIndoor: false, arrivalDate: '2026-12-15' }).total, 15000);
  assert.equal(q('asia', { isIndoor: false, arrivalDate: '2026-12-17' }).total, 25000);
  assert.equal(q('asia').total, 60000);
});

test('가유: 업체 요금표(고정) — 제2터미널 4일 50,000, 5일 60,000', () => {
  assert.equal(q('gayu', { arrivalDate: '2026-12-17' }).total, 40000);
  assert.equal(q('gayu').total, 45000);
  assert.equal(q('gayu', { arrivalTerminal: 'T2' }).total, 50000);
  assert.equal(q('gayu', { arrivalTerminal: 'T2', arrivalDate: '2026-12-19' }).total, 60000);
  assert.equal(q('gayu', { departureTime: '19:00' }).total, 55000);
  assert.equal(q('gayu', { arrivalTime: '04:55' }).total, 45000);
  assert.equal(q('gayu', { isIndoor: true }).isIndoor, false);
});

test('가유 밑의 안녕·시즌은 가유 고정표가 아니라 각자 요금 칸으로 계산 (제2터미널 4일 55,000)', () => {
  assert.equal(q('hi', { isIndoor: false }).total, 45000);
  assert.equal(q('hi', { isIndoor: false, arrivalTerminal: 'T2' }).total, 55000);
  assert.equal(q('season', { arrivalDate: '2026-12-15' }).total, 30000);
  assert.equal(q('season', { arrivalDate: '2026-12-17' }).total, 50000);
});

test('발렛비는 대면일 때, 비대면 추가요금은 비대면일 때만, 맡기는 터미널 기준', () => {
  const doc = { valetFeeT1: 5000, valetFeeT2: 10000, dropFeeT1: 3000, dropFeeT2: 5000 };
  assert.equal(q('bucks', { handoff: 'face' }, doc).total, 60000 + 5000);
  assert.equal(q('bucks', { handoff: 'face', departureTerminal: 'T2' }, doc).total, 60000 + 10000 + 10000);
  assert.equal(q('bucks', { handoff: 'drop' }, doc).total, 60000 + 3000);
  assert.equal(q('bucks', { handoff: 'none' }, doc).total, 60000);
});

test('성수기 할증: 맡기는 날 기준, 해를 넘는 구간', () => {
  const peak = { peakSurcharge: 10000, peakStartTime: '12-20', peakEndTime: '01-05' };
  assert.equal(q('bucks', { departureDate: '2027-01-03', arrivalDate: '2027-01-06' }, peak).total, 70000);
  assert.equal(q('bucks', { departureDate: '2027-01-06', arrivalDate: '2027-01-09' }, peak).total, 60000);
});

test('제휴 할인: 합계에서 빼고, 합계보다 크면 0원', () => {
  const r = q('wawa', { affiliateDiscountWon: 3000 });
  assert.equal(r.listPrice, 60000);
  assert.equal(r.affiliateDiscountWon, 3000);
  assert.equal(r.total, 57000);
  assert.equal(q('wawa', { affiliateDiscountWon: 999999 }).total, 0);
});

test('명세 합이 합계와 맞는다', () => {
  for (const id of Object.keys(DOCS)) {
    for (const over of [{}, { arrivalTerminal: 'T2' }, { departureTime: '23:00', isIndoor: false }]) {
      const r = q(id, over);
      const sum = r.basePrice + r.extraAmount + r.nightSurcharge + r.t2Surcharge + r.peakSurcharge + r.valetFee + r.dropFee;
      assert.equal(sum, r.listPrice, `${id} ${JSON.stringify(over)}`);
    }
  }
});
