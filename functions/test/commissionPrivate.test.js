/** 수수료율·정산 방식은 본사 전용 문서로 (점검 손-3). 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractCommissionTerms,
  normalizeCommissionRate,
  legacyPublicPrivateFields,
} = require('../lib/admin/settlementMemo.js');

test('저장할 때 수수료율·정산 방식은 공개 칸에서 빠진다', () => {
  const patch = { name: '알파주차', commissionRate: 0.195, commissionMode: 'invoice' };
  const terms = extractCommissionTerms(patch);
  assert.deepEqual(terms, { commissionRate: 0.195, commissionMode: 'invoice' });
  assert.deepEqual(patch, { name: '알파주차' });
});

test('수수료율이 없으면 아무것도 빼지 않는다', () => {
  const patch = { name: '알파주차' };
  assert.equal(extractCommissionTerms(patch), null);
  assert.deepEqual(patch, { name: '알파주차' });
});

test('요율은 0~1로 맞춘다. 19.5는 0.195, 비었거나 이상하면 미입력', () => {
  assert.equal(normalizeCommissionRate(0.21), 0.21);
  assert.equal(normalizeCommissionRate(19.5), 0.195);
  assert.equal(normalizeCommissionRate(''), null);
  assert.equal(normalizeCommissionRate(null), null);
  assert.equal(normalizeCommissionRate(-1), null);
  assert.equal(normalizeCommissionRate(150), null);
});

test('정산 방식은 invoice·withhold 둘만', () => {
  assert.equal(extractCommissionTerms({ commissionMode: 'withhold' }).commissionMode, 'withhold');
  assert.equal(extractCommissionTerms({ commissionMode: 'cash' }).commissionMode, 'invoice');
});

test('공개 문서에서 지울 칸: 메모·요율·방식·예전 계약서 주소', () => {
  const keys = legacyPublicPrivateFields({
    name: '알파주차',
    settlementMemo: '입점비 면제',
    commissionRate: 0.195,
    commissionMode: 'invoice',
    verificationDocuments: { businessRegistrationUrl: 'copy', parkingContractUrl: 'original' },
  });
  assert.deepEqual(keys, [
    'settlementMemo',
    'commissionRate',
    'commissionMode',
    'verificationDocuments.parkingContractUrl',
  ]);
  assert.deepEqual(
    legacyPublicPrivateFields({ name: '베타주차', verificationDocuments: { businessRegistrationUrl: 'copy' } }),
    []
  );
});
