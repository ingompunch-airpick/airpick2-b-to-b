/** 방문 기록 키 — 경로 이름 합치기, 처음 페이지 주소 정리 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVisitSource, landingKey, landingPathFromKey, parseVisitBody, kstDay } = require('../lib/visits/visitKeys.js');

test('ChatGPT·Perplexity 등은 한 이름으로', () => {
  assert.equal(normalizeVisitSource('chatgpt.com'), 'chatgpt');
  assert.equal(normalizeVisitSource('chatgpt'), 'chatgpt');
  assert.equal(normalizeVisitSource('perplexity.ai'), 'perplexity');
  assert.equal(normalizeVisitSource('guide_terminal2-valet'), 'guide_terminal2-valet');
  assert.equal(normalizeVisitSource(''), null);
});

test('처음 페이지 주소 → 키', () => {
  assert.equal(landingKey('/'), 'home');
  assert.equal(landingKey('/guides/terminal2-valet/'), 'guides>terminal2-valet');
  assert.equal(landingKey('/partners/wawa/index.html'), 'partners>wawa');
  assert.equal(landingKey('/pricing/?utm_source=chatgpt.com'), 'pricing');
  assert.equal(landingKey('/again/T2-outdoor-202612100930-202612131800'), 'again>t2-outdoor-202612100930-202612131800');
  assert.equal(landingKey('/a/b/c/d/e/'), null);
  assert.equal(landingKey('https://evil.example/'), null);
  assert.equal(landingKey('/<script>/'), null);
  assert.equal(landingPathFromKey('guides>terminal2-valet'), '/guides/terminal2-valet/');
  assert.equal(landingPathFromKey('home'), '/');
});

test('요청 본문', () => {
  assert.deepEqual(parseVisitBody('{"source":"chatgpt.com","path":"/guides/valet-price/","kind":"visit"}'), {
    source: 'chatgpt',
    landing: 'guides>valet-price',
    kind: 'visit',
  });
  assert.equal(parseVisitBody({ source: 'chatgpt', path: '???', kind: 'landing' }), null);
  assert.deepEqual(parseVisitBody({ source: 'google', path: '???' }), { source: 'google', landing: null, kind: 'visit' });
  assert.equal(parseVisitBody('not json'), null);
});

test('업체 홈 방문 (scope)', () => {
  assert.deepEqual(parseVisitBody({ source: 'naver_search', path: '/fees', scope: 'wawa', kind: 'visit' }), {
    source: 'naver_search',
    landing: 'fees',
    kind: 'landing',
    scope: 'wawa',
  });
  assert.equal(parseVisitBody({ source: 'google', path: '???', scope: 'wawa' }), null);
  assert.equal(parseVisitBody({ source: 'google', path: '/', scope: '../etc' }), null);
  assert.equal(parseVisitBody({ source: 'google', path: '/', scope: 'airpick' }), null);
});

test('KST 날짜', () => {
  assert.equal(kstDay(new Date('2026-11-29T15:30:00Z')), '2026-11-30');
});

test('예약 창 단계 기록 (funnel)', () => {
  const { parseFunnelBody } = require('../lib/visits/visitKeys.js');
  assert.deepEqual(
    parseFunnelBody('{"kind":"funnel","step":"invalid","from":"chatgpt.com","fields":["tel","car_number","tel","phone_value"],"auto":true}'),
    { step: 'invalid', source: 'chatgpt', fields: ['tel', 'car_number'], auto: true }
  );
  assert.deepEqual(parseFunnelBody({ kind: 'funnel', step: 'open' }), {
    step: 'open',
    source: 'direct',
    fields: [],
    auto: false,
  });
  assert.equal(parseFunnelBody({ kind: 'funnel', step: 'hack' }), null);
  assert.equal(parseFunnelBody({ source: 'google', path: '/' }), null);
  // 단계 기록은 source 가 없어서 방문으로 세지지 않는다
  assert.equal(parseVisitBody({ kind: 'funnel', step: 'open', from: 'chatgpt' }), null);
});
