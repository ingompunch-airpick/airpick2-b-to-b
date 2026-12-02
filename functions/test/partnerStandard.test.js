/** 입점 계약 링크 기준표 제출값 검사. 업체 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isAgreedPartnerContract,
  normalizeContractId,
  pickContract,
  sanitizeStandardPayload,
} = require('../lib/api/partnerStandardPayload.js');

test('계약번호는 대문자·숫자·하이픈만', () => {
  assert.equal(normalizeContractId(' gp-abc123 '), 'GP-ABC123');
  assert.equal(normalizeContractId('../x'), '');
  assert.equal(normalizeContractId(''), '');
});

test('기준표 — 키 모양·중복·길이를 본다', () => {
  const ok = sanitizeStandardPayload({
    items: [
      { sec: '맡길 때', k: 'meetT1', l: '만나는 장소', v: '3층 6번 출구', c: '' },
      { sec: '운영', k: 'hours', l: '운영 시간', v: '24시간', c: '24시간' },
    ],
    lots: [
      { type: 'indoor', name: '실내1', address: '인천 중구 1', minutes: '7' },
      { type: 'outdoor', name: '', address: '', minutes: '' },
    ],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.items.length, 2);
  assert.equal(ok.items[0].c, undefined);
  assert.equal(ok.items[1].c, '24시간');
  assert.equal(ok.lots.length, 1, '빈 주차장 줄은 버린다');

  assert.deepEqual(sanitizeStandardPayload({ items: [] }), { ok: false, error: 'invalid_items' });
  assert.equal(
    sanitizeStandardPayload({
      items: [
        { sec: 'a', k: 'x', l: 'b', v: '' },
        { sec: 'a', k: 'x', l: 'b', v: '' },
      ],
    }).error,
    'invalid_item_key'
  );
  assert.equal(
    sanitizeStandardPayload({ items: [{ sec: 'a', k: '$bad', l: 'b', v: '' }] }).error,
    'invalid_item_key'
  );
  assert.equal(
    sanitizeStandardPayload({
      items: [{ sec: 'a', k: 'x', l: 'b', v: '' }],
      lots: [{ type: 'roof', address: '1' }],
    }).error,
    'invalid_lots'
  );
  const long = sanitizeStandardPayload({ items: [{ sec: 'a', k: 'x', l: 'b', v: 'ㄱ'.repeat(5000) }] });
  assert.equal(long.items[0].v.length, 1500);
});

test('동의를 마친 입점 계약만 받는다', () => {
  const data = { airport: '인천국제공항', fee: '19.5%', cName: '테스트주차' };
  assert.equal(isAgreedPartnerContract({ ok: true, status: '동의완료', data }), true);
  assert.equal(isAgreedPartnerContract({ ok: true, status: '대기', data }), false);
  assert.equal(isAgreedPartnerContract({ ok: false, status: '동의완료', data }), false);
  assert.equal(
    isAgreedPartnerContract({ ok: true, status: '동의완료', kind: '광고', data }),
    false,
    '광고 계약'
  );
  assert.equal(
    isAgreedPartnerContract({ ok: true, status: '동의완료', data: { amount: '10만원', cName: 'x' } }),
    false
  );
});

test('계약 내용 — 등록에 쓰는 칸만 남긴다', () => {
  const c = pickContract({ cName: ' 테스트 ', fee: '19.5%', pin: '1234', ua: 'x', cAi: '동의' });
  assert.deepEqual(c, { cName: '테스트', cAi: '동의', fee: '19.5%' });
});
