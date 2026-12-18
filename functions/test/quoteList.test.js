/**
 * 견적 주소(/quote) — 목록·맡기는 방식·금액이 손님 사이트와 같은지.
 *
 * 정답표(test/fixtures/quoteParity.json)는 손님 사이트 코드로 뽑은 것이다
 * (airpick-b2c: npx tsx scripts/dev-quote-parity.ts ../airpick2-b-to-b/functions/test/fixtures/quoteParity.json).
 * 손님 사이트의 요금·상품·목록 규칙을 바꾸면 정답표를 다시 뽑고, 여기서 어긋나는 서버 규칙을 맞춘다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseQuoteQuery,
  buildQuoteRows,
  listableCompany,
  handoffFor,
  bookingPath,
} = require('../lib/pricing/quoteList.js');
const {
  renderQuoteHtml,
  renderQuoteJson,
  renderQuoteErrorHtml,
  renderQuoteErrorJson,
  breakdownText,
} = require('../lib/pricing/quoteHtml.js');
const {
  applyAvailability,
  capacityDocIds,
  capacitySnapshotFromDocs,
  isSoldOut,
  needsCapacity,
} = require('../lib/pricing/quoteAvailability.js');
const parity = require('./fixtures/quoteParity.json');

/** 테스트의 「오늘」 — 한국 시간 2026-12-18 */
const NOW = new Date('2026-12-18T03:00:00Z');
const DOCS = Object.entries(parity.docs).map(([id, data]) => ({ id, data }));

function search(query) {
  const parsed = parseQuoteQuery(query, NOW);
  assert.ok(parsed.ok, JSON.stringify(parsed.error));
  return parsed.search;
}

const line = (r) =>
  `${r.companyId}|${r.name}|${r.terminal}|${r.lot}|${r.handoff}|${r.quote.total}|${r.available === false ? 'soldout' : 'open'}`;

test('정답표: 손님 사이트와 업체·맡기는 방식·총액·만차가 한 줄도 다르지 않다', () => {
  assert.ok(parity.cases.length >= 70);
  const nowMs = parity.nowMs;
  const docsById = new Map(DOCS.map((d) => [d.id, d.data]));
  let rows = 0;
  let soldOut = 0;
  for (const c of parity.cases) {
    const parsed = parseQuoteQuery({ in: c.in, out: c.out }, new Date(nowMs));
    assert.ok(parsed.ok, `${c.in} ~ ${c.out}`);
    const priced = buildQuoteRows(DOCS, parsed.search);
    const got = applyAvailability(priced, docsById, new Map(), parsed.search, nowMs).map(line).sort();
    assert.deepEqual(got, [...c.rows].sort(), `${c.in} ~ ${c.out}`);
    rows += got.length;
    soldOut += got.filter((l) => l.endsWith('|soldout')).length;
  }
  assert.ok(rows >= 1800, `대조한 줄 수 ${rows}`);
  assert.ok(soldOut >= 600, `만차 줄 수 ${soldOut}`);
});

test('만차 줄은 예약 가능한 줄 뒤로 간다 (그 안은 금액순)', () => {
  const nowMs = parity.nowMs;
  const parsed = parseQuoteQuery({ in: '2027-01-02T10:00', out: '2027-01-05T10:00' }, new Date(nowMs));
  const rows = applyAvailability(
    buildQuoteRows(DOCS, parsed.search),
    new Map(DOCS.map((d) => [d.id, d.data])),
    new Map(),
    parsed.search,
    nowMs
  );
  const firstSold = rows.findIndex((r) => r.available === false);
  assert.ok(firstSold > 0);
  assert.ok(rows.slice(firstSold).every((r) => r.available === false));
  const open = rows.slice(0, firstSold);
  for (let i = 1; i < open.length; i += 1) assert.ok(open[i - 1].quote.total <= open[i].quote.total);
});

// ── 대수 한도 (손님 사이트 src/lib/capacityCheck.ts capacityBlockNote 와 같은 계산) ──
const TRIP = { inDate: '2027-01-11', inTime: '10:30', outDate: '2027-01-14', outTime: '10:00', terminal: 'T1', lot: 'outdoor' };
const NOW_MS = Date.UTC(2026, 11, 18, 3, 0);
const cap = (over = {}) => ({ dayHours: {}, dayTotal: 0, occupancy: {}, ...over });

test('대수 한도: 시간당 입고 — 그 시(時)에 한도만큼 차면 만차', () => {
  const data = { hourlyCapEnabled: true, maxCarsPerHour: 2 };
  assert.equal(needsCapacity(data), true);
  assert.equal(isSoldOut(data, TRIP, cap({ dayHours: { 10: 2 } }), NOW_MS), true);
  assert.equal(isSoldOut(data, TRIP, cap({ dayHours: { 10: 1 } }), NOW_MS), false);
  assert.equal(isSoldOut(data, { ...TRIP, inTime: '11:00' }, cap({ dayHours: { 10: 5 } }), NOW_MS), false);
  // 꺼져 있으면 보지 않는다
  assert.equal(isSoldOut({ hourlyCapEnabled: false, maxCarsPerHour: 2 }, TRIP, cap({ dayHours: { 10: 9 } }), NOW_MS), false);
});

test('대수 한도: 하루 입고 — 그날 합계가 한도면 만차', () => {
  const data = { dailyIntakeCapEnabled: true, maxCarsPerDay: 5 };
  assert.equal(isSoldOut(data, TRIP, cap({ dayTotal: 5 }), NOW_MS), true);
  assert.equal(isSoldOut(data, TRIP, cap({ dayTotal: 4 }), NOW_MS), false);
});

test('대수 한도: 동시 주차 — 실내·야외 따로 한도면 그쪽만, 맡기는 날~찾는 날 중 하루라도 차면 만차', () => {
  const data = { parkingCapEnabled: true, maxParkedCarsIndoor: 80, maxParkedCarsOutdoor: 5 };
  const full12 = cap({ occupancy: { '2027-01-12': { indoor: 10, outdoor: 5 } } });
  assert.equal(isSoldOut(data, TRIP, full12, NOW_MS), true); // 야외, 1/12 포함
  assert.equal(isSoldOut(data, { ...TRIP, lot: 'indoor' }, full12, NOW_MS), false);
  assert.equal(isSoldOut(data, { ...TRIP, inDate: '2027-01-13', outDate: '2027-01-15' }, full12, NOW_MS), false);
  // 합쳐서 한도 하나
  const one = { parkingCapEnabled: true, maxParkedCars: 10 };
  assert.equal(isSoldOut(one, { ...TRIP, lot: 'indoor' }, cap({ occupancy: { '2027-01-14': { indoor: 6, outdoor: 4 } } }), NOW_MS), true);
  assert.equal(isSoldOut(one, TRIP, cap({ occupancy: { '2027-01-14': { indoor: 6, outdoor: 3 } } }), NOW_MS), false);
  assert.equal(needsCapacity({ parkingCapEnabled: true }), false); // 한도 숫자가 없으면 꺼진 것
});

test('집계 문서 합치기: 와와 별칭을 모두 더하고, 합계가 없으면 시간대를 더한다', () => {
  assert.deepEqual(capacityDocIds('wawa'), ['wawa', 'wawa_valet', '와와', '와와발렛']);
  assert.deepEqual(capacityDocIds('bucks'), ['bucks']);
  const snap = capacitySnapshotFromDocs(
    [{ hours: { 10: 1, 11: '2' }, total: 3 }, undefined, { hours: { 10: 2 } }],
    [{ days: { '2027-01-12': { indoor: 1, outdoor: 2 } } }, { days: { '2027-01-12': { outdoor: 3 } } }]
  );
  assert.deepEqual(snap.dayHours, { 10: 3, 11: 2 });
  assert.equal(snap.dayTotal, 5);
  assert.deepEqual(snap.occupancy['2027-01-12'], { indoor: 1, outdoor: 5 });
});

test('집계를 읽지 못하면 대수 한도는 통과시킨다 (예약할 때 서버가 다시 본다)', () => {
  const data = { hourlyCapEnabled: true, maxCarsPerHour: 1 };
  assert.equal(isSoldOut(data, TRIP, null, NOW_MS), false);
});

test('목록에서 빠지는 업체: 숨김·정지·예약 중단·시험 업체·요금 미설정', () => {
  const listed = DOCS.filter((d) => listableCompany(d.id, d.data)).map((d) => d.id).sort();
  assert.deepEqual(listed, [...parity.listed].sort());
  for (const id of ['season', 'demo', 'airpick', 'stopped', 'closed', 'apclosed', 'notpartner', 'nofee']) {
    assert.ok(!listed.includes(id), id);
  }
  const rows = buildQuoteRows(DOCS, search({ in: '2027-01-11T10:00', out: '2027-01-14T10:00' }));
  const ids = new Set(rows.map((r) => r.companyId));
  for (const id of ['season', 'demo', 'airpick', 'stopped', 'closed', 'apclosed', 'notpartner', 'nofee', 'noproducts']) {
    assert.ok(!ids.has(id), id);
  }
});

test('숨긴 상품·받지 않는 터미널은 줄이 없다', () => {
  const doc = (id) => parity.docs[id];
  assert.equal(handoffFor('asia', doc('asia'), 'T1', 'outdoor'), null); // 야외 상품 숨김
  assert.equal(handoffFor('asia', doc('asia'), 'T1', 'indoor'), 'drop');
  assert.equal(handoffFor('t1only', doc('t1only'), 'T2', 'indoor'), null);
  assert.equal(handoffFor('gayu', doc('gayu'), 'T1', 'indoor'), null);
  assert.equal(handoffFor('wawa', doc('wawa'), 'T2', 'indoor'), 'face');
  // 대면 상품이어도 그 터미널 대면 요금 칸이 없으면 출국장 인계가 아니다
  assert.equal(handoffFor('legacyface', doc('legacyface'), 'T2', 'indoor'), 'none');
  assert.equal(handoffFor('meetnofee', doc('meetnofee'), 'T1', 'outdoor'), 'none');
});

test('금액 낮은 순으로 정렬하고, 조건을 좁히면 그 줄만 나온다', () => {
  const all = buildQuoteRows(DOCS, search({ in: '2027-01-11T10:00', out: '2027-01-14T10:00' }));
  for (let i = 1; i < all.length; i += 1) assert.ok(all[i - 1].quote.total <= all[i].quote.total);
  const narrowed = buildQuoteRows(
    DOCS,
    search({ terminal: 't2', parking: '실내', in: '2027-01-11T10:00', out: '2027-01-14T10:00' })
  );
  assert.ok(narrowed.length > 0);
  assert.ok(narrowed.every((r) => r.terminal === 'T2' && r.lot === 'indoor'));
  const one = buildQuoteRows(DOCS, search({ partner: 'bucks', in: '2027-01-11T10:00', out: '2027-01-14T10:00' }));
  assert.deepEqual([...new Set(one.map((r) => r.companyId))], ['bucks']);
  // 숨긴·시험 업체는 직접 지정해도 나오지 않는다
  for (const partner of ['demo', 'season', 'stopped']) {
    assert.equal(buildQuoteRows(DOCS, search({ partner, in: '2027-01-11T10:00', out: '2027-01-14T10:00' })).length, 0);
  }
});

test('주소 칸 검사: 빠진 날짜·틀린 날짜·지난 날짜·범위 밖', () => {
  const code = (q) => {
    const r = parseQuoteQuery(q, NOW);
    return r.ok ? 'ok' : r.error.code;
  };
  assert.equal(code({}), 'missing_dates');
  assert.equal(code({ in: '2027-01-11T10:00' }), 'missing_dates');
  assert.equal(code({ in: '내일', out: '모레' }), 'bad_date');
  assert.equal(code({ in: '2027-02-30T10:00', out: '2027-03-02T10:00' }), 'bad_date');
  assert.equal(code({ in: '2027-01-11T25:00', out: '2027-01-12T10:00' }), 'bad_date');
  assert.equal(code({ in: '2026-12-17T10:00', out: '2026-12-20T10:00' }), 'past');
  assert.equal(code({ in: '2026-12-18T10:00', out: '2026-12-20T10:00' }), 'ok'); // 오늘은 된다
  assert.equal(code({ in: '2027-01-11T10:00', out: '2027-01-11T09:00' }), 'out_before_in');
  assert.equal(code({ in: '2027-01-11T10:00', out: '2027-01-10T10:00' }), 'out_before_in');
  assert.equal(code({ in: '2027-06-20T10:00', out: '2027-06-22T10:00' }), 'ok'); // 184일째
  assert.equal(code({ in: '2027-06-21T10:00', out: '2027-06-23T10:00' }), 'too_far');
  assert.equal(code({ in: '2027-01-11T10:00', out: '2027-04-11T10:00' }), 'ok'); // 90일 차이
  assert.equal(code({ in: '2027-01-11T10:00', out: '2027-04-12T10:00' }), 'too_long');
});

test('주소 칸 읽기: 시각이 없으면 10:00, 터미널·주차장을 빼면 양쪽, 모르는 칸은 무시', () => {
  const s = search({ in: '2027-1-11', out: '2027.01.14', name: '홍길동', phone: '01012345678', car: '12가3456' });
  assert.deepEqual(
    { ...s },
    {
      terminals: ['T1', 'T2'],
      lots: ['indoor', 'outdoor'],
      inDate: '2027-01-11',
      inTime: '10:00',
      outDate: '2027-01-14',
      outTime: '10:00',
      timeAssumed: true,
      partnerId: '',
      src: 'ai_agent',
    }
  );
  const t = search({ terminal: '2', parking: 'OUTDOOR', in: '2027-01-11 07:30', out: '2027-01-14T21:05', partner: 'wawa', src: 'Kakao_Tools' });
  assert.deepEqual(t.terminals, ['T2']);
  assert.deepEqual(t.lots, ['outdoor']);
  assert.equal(t.inTime, '07:30');
  assert.equal(t.outTime, '21:05');
  assert.equal(t.timeAssumed, false);
  assert.equal(t.partnerId, 'wawa');
  assert.equal(t.src, 'kakao_tools');
  // 가이드 상자에서 온 유입 표시는 가이드 주소 그대로 (하이픈 포함)
  assert.equal(search({ in: '2027-01-11T10:00', out: '2027-01-14T10:00', src: 'guide_terminal2-valet' }).src, 'guide_terminal2-valet');
  // 이상한 업체 ID·경로 표시는 버린다
  const bad = search({ partner: '<script>alert(1)</script>', src: '"><img src=x>', in: '2027-01-11T10:00', out: '2027-01-14T10:00' });
  assert.equal(bad.partnerId, '');
  assert.equal(bad.src, 'ai_agent');
});

test('예약 주소는 견적 주소와 같은 칸을 쓰고 개인정보 칸이 없다', () => {
  const s = search({ terminal: 'T1', parking: 'indoor', in: '2027-01-11T10:00', out: '2027-01-14T10:00' });
  const row = buildQuoteRows(DOCS, s).find((r) => r.companyId === 'bucks');
  assert.equal(
    bookingPath(row, s),
    '/?terminal=T1&parking=indoor&in=2027-01-11T10:00&out=2027-01-14T10:00&partner=bucks&src=ai_agent'
  );
});

test('페이지: 업체·총액·내역·예약 주소가 글자로 들어 있고 스크립트가 없다', () => {
  const s = search({ terminal: 'T1', parking: 'indoor', in: '2027-01-11T23:30', out: '2027-01-14T04:00' });
  const rows = buildQuoteRows(DOCS, s);
  const html = renderQuoteHtml(s, rows, NOW);
  const bucks = rows.find((r) => r.companyId === 'bucks');
  // 주차벅스: 기본 3일 5만 + 추가 1일 1만 + 야간 2회 2만 + 단기주차장 입고 5천
  assert.equal(bucks.quote.total, 85000);
  assert.equal(
    breakdownText(bucks.quote),
    '기본 3일 50,000원 + 추가 1일 10,000원 + 야간 20,000원(맡길 때·찾을 때) + 단기주차장 입고 5,000원'
  );
  assert.ok(html.includes('주차벅스 주차대행'));
  assert.ok(html.includes('85,000원'));
  assert.ok(html.includes('2027년 1월 11일(월) 23:30 맡김'));
  assert.ok(html.includes('partner=bucks&amp;src=ai_agent'));
  assert.ok(html.includes('남은 자리와 금액은 예약 화면에서 마지막으로 확인돼요'));
  assert.ok(html.includes('noindex'));
  assert.ok(!/<script/i.test(html));
  for (const word of ['최저가', '1위', '보장', '추천', '데모 주차대행', '시즌주차대행']) {
    assert.ok(!html.includes(word), word);
  }
});

test('페이지: 주소에 넣은 글자가 그대로 찍히지 않는다', () => {
  const s = search({
    partner: 'x"><script>alert(1)</script>',
    src: '<b>',
    terminal: '<i>',
    in: '2027-01-11T10:00',
    out: '2027-01-14T10:00',
  });
  const html = renderQuoteHtml(s, buildQuoteRows(DOCS, s), NOW);
  assert.ok(!html.includes('alert(1)'));
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('<i>'));
  // 업체 이름에 꺾쇠가 있어도 글자로만 나온다
  const evil = [{ id: 'evil', data: { name: '<img src=x onerror=1>', indoorBasePrice: 1000, indoorBaseDays: 1, indoorExtraPrice: 1 } }];
  const out = renderQuoteHtml(s, buildQuoteRows(evil, s), NOW);
  assert.ok(!out.includes('<img src=x'));
  assert.ok(out.includes('&lt;img src=x onerror=1&gt;'));
});

test('페이지·JSON: 만차 줄은 금액·예약 버튼 없이 따로 보인다', () => {
  const nowMs = parity.nowMs;
  const parsed = parseQuoteQuery({ terminal: 'T1', parking: 'indoor', in: '2027-01-11T10:00', out: '2027-01-14T10:00' }, new Date(nowMs));
  const rows = applyAvailability(
    buildQuoteRows(DOCS, parsed.search),
    new Map(DOCS.map((d) => [d.id, d.data])),
    new Map(),
    parsed.search,
    nowMs
  );
  const wawa = rows.find((r) => r.companyId === 'wawa');
  assert.equal(wawa.available, false); // 에어픽 사이트만 막은 실내 날
  const html = renderQuoteHtml(parsed.search, rows, new Date(nowMs));
  const soldSection = html.slice(html.indexOf('id="sold-out"'));
  assert.ok(html.includes('이 일정에 만차인 곳'));
  assert.ok(soldSection.includes('와와 발렛</a> · 1터미널 · 실내 · 만차'));
  assert.ok(!html.includes('와와 발렛 예약 화면 열기'));
  assert.ok(!html.includes('partner=wawa&amp;src'));
  const json = renderQuoteJson(parsed.search, rows, new Date(nowMs));
  assert.ok(!json.partners.some((p) => p.id === 'wawa'));
  assert.deepEqual(json.soldOut.find((p) => p.id === 'wawa'), {
    available: false,
    id: 'wawa',
    name: '와와 발렛',
    terminal: 'T1',
    parking: 'indoor',
    status: '만차',
    partnerPage: 'https://www.에어픽.kr/partners/wawa/',
  });
  assert.ok(json.partners.every((p) => p.available === true && typeof p.total === 'number'));
});

test('조건에 맞는 업체가 없을 때와 주소가 틀렸을 때 안내', () => {
  const s = search({ partner: 'nobody', in: '2027-01-11T10:00', out: '2027-01-14T10:00' });
  const html = renderQuoteHtml(s, [], NOW);
  assert.ok(html.includes('이 조건으로 예약할 수 있는 업체가 지금은 없어요'));
  const parsed = parseQuoteQuery({ in: '2026-01-01T10:00', out: '2026-01-03T10:00' }, NOW);
  assert.equal(parsed.ok, false);
  const help = renderQuoteErrorHtml(parsed.error, '2026-12-18');
  assert.ok(help.includes('맡기는 날이 지난 날짜예요'));
  // 예시는 오늘 2주 뒤 날짜
  assert.ok(help.includes('in=2027-01-01T10:00&amp;out=2027-01-04T10:00'));
  const json = renderQuoteErrorJson(parsed.error, '2026-12-18');
  assert.equal(json.error, 'past');
  assert.ok(String(json.example).includes('/api/quote?terminal=T1&parking=indoor&in=2027-01-01T10:00'));
});

test('JSON: 업체별 총액·내역·예약 주소', () => {
  const s = search({ terminal: 'T2', parking: 'outdoor', in: '2027-01-11T10:00', out: '2027-01-15T10:00' });
  const json = renderQuoteJson(s, buildQuoteRows(DOCS, s), NOW);
  assert.equal(json.currency, 'KRW');
  assert.equal(json.query.days, 5);
  const gayu = json.partners.find((p) => p.id === 'gayu');
  // 가유 2터미널 5일 = 60,000원 (고정 요금표)
  assert.equal(gayu.total, 60000);
  assert.equal(gayu.handoff, 'drop-off');
  assert.equal(
    gayu.bookingUrl,
    'https://www.에어픽.kr/?terminal=T2&parking=outdoor&in=2027-01-11T10:00&out=2027-01-15T10:00&partner=gayu&src=ai_agent'
  );
  assert.equal(gayu.partnerPage, 'https://www.에어픽.kr/partners/gayu/');
  assert.ok(json.partners.every((p) => p.terminal === 'T2' && p.parking === 'outdoor'));
  assert.ok(json.notes.some((n) => n.includes('공식 주차대행 업체가 아니에요')));
  assert.ok(!JSON.stringify(json).includes('demo'));
});

test('부른 곳 종류는 이름만 남긴다', () => {
  const { agentKind } = require('../lib/api/quotePage.js');
  assert.equal(agentKind('Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot'), 'chatgpt');
  assert.equal(agentKind('Mozilla/5.0 (compatible; Claude-User/1.0; +Claude-User@anthropic.com)'), 'claude');
  assert.equal(agentKind('Mozilla/5.0 (compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)'), 'perplexity');
  assert.equal(agentKind('Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)'), 'naver');
  assert.equal(agentKind('facebookexternalhit/1.1; kakaotalk-scrap/1.0; +https://devtalk.kakao.com/t/scrap/33984'), 'kakao');
  assert.equal(agentKind('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'), 'browser');
  assert.equal(agentKind('python-requests/2.32.0'), 'other_bot');
  assert.equal(agentKind(''), 'other');
});
