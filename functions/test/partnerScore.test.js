/**
 * 에어픽 운영 점수 계산. 실행: cd functions && npm test
 * 예약·차량번호는 모두 지어낸 값이다.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeMonthScores, kstMs } = require('../lib/partnerScore/compute.js');

const MONTH = '2026-12';
/** 1월 1일 13시 — 12월 확정 시점 */
const CONFIRM_AT = kstMs('2027-01-01', '13:00');

let seq = 0;
/** 12월 10일 10시 맡김 · 12월 13일 찾음 · 30분 뒤 입고완료 · 사진 4장 · 주차장 선택 · 찾는 날 출고완료 */
function good(companyId, over = {}) {
  seq += 1;
  return {
    id: `r${seq}`,
    companyId,
    airpick: true,
    status: 'completed_out',
    departureYmd: '2026-12-10',
    departureHm: '10:00',
    arrivalYmd: '2026-12-13',
    checkInMs: kstMs('2026-12-10', '10:30'),
    checkOutMs: kstMs('2026-12-13', '18:00'),
    photoCount: 4,
    hasParkingLot: true,
    cancelledBy: '',
    cancelledMs: null,
    carTail: '0000',
    price: 40000,
    ...over,
  };
}

function many(companyId, n, over = {}) {
  return Array.from({ length: n }, () => good(companyId, over));
}

/** 2026-06 에어픽 입고 1건 — 신규 업체(첫 입고 2개월 100점)가 아니게 */
function oldVisit(companyId, over = {}) {
  return good(companyId, {
    departureYmd: '2026-06-10',
    arrivalYmd: '2026-06-13',
    checkInMs: kstMs('2026-06-10', '10:30'),
    checkOutMs: kstMs('2026-06-13', '18:00'),
    ...over,
  });
}

function run(reservations, reviews = [], companies, nowMs = CONFIRM_AT, month = MONTH, history) {
  const ids = companies || [...new Set(reservations.map((r) => r.companyId))];
  return computeMonthScores({
    month,
    nowMs,
    companies: ids.map((id) => ({ id, name: id })),
    reservations,
    reviews,
    history: history ?? ids.map((id) => oldVisit(id)),
  });
}

function pick(result, id) {
  return result.companies.find((c) => c.companyId === id);
}

test('모두 잘 처리하면 100점 + 거래액 1위 5 = 105, 1등 가중치 5·배지', () => {
  const r = run(many('a', 6));
  const a = pick(r, 'a');
  assert.equal(a.score, 105);
  assert.equal(a.newPartner, false);
  assert.equal(a.items.revisit.points, 30); // 2027-03 전에는 만점
  assert.equal(a.items.volume.amount, 240000);
  assert.equal(a.items.volume.points, 5);
  assert.equal(a.status, 'ranked');
  assert.equal(a.rank, 1);
  assert.equal(a.weight, 5);
  assert.equal(a.badge, true);
  assert.equal(a.misses.length, 0);
});

test('사진 1장·주차장 안 고름은 비율만큼 깎이고 부족한 예약 목록에 남는다', () => {
  const rows = [...many('a', 8), good('a', { photoCount: 1 }), good('a', { hasParkingLot: false })];
  const a = pick(run(rows), 'a');
  assert.equal(a.items.photo.ok, 9);
  assert.equal(a.items.photo.total, 10);
  assert.equal(a.items.photo.points, 13.5);
  assert.equal(a.items.parking.points, 9);
  assert.equal(a.status, 'ranked'); // 90% ≥ 80%
  assert.deepEqual(
    a.misses.map((m) => m.kind).sort(),
    ['parking', 'photo']
  );
});

test('사진 80% 미만이면 기준 미달(가중치 0)', () => {
  const rows = [...many('a', 7), ...many('a', 3, { photoCount: 0 })];
  const a = pick(run(rows), 'a');
  assert.equal(a.minimum.photo, false);
  assert.equal(a.status, 'below');
  assert.equal(a.weight, 0);
  assert.equal(a.rank, null);
});

test('판정월 2027-03부터는 90% 기준', () => {
  const at = kstMs('2027-04-01', '13:00');
  const rows = many('a', 9, {
    departureYmd: '2027-03-10',
    arrivalYmd: '2027-03-13',
    checkInMs: kstMs('2027-03-10', '10:30'),
    checkOutMs: kstMs('2027-03-13', '18:00'),
  });
  rows.push(good('a', {
    departureYmd: '2027-03-10',
    arrivalYmd: '2027-03-13',
    checkInMs: kstMs('2027-03-10', '10:30'),
    checkOutMs: kstMs('2027-03-13', '18:00'),
    photoCount: 1,
  }));
  rows.push(good('a', {
    departureYmd: '2027-03-11',
    arrivalYmd: '2027-03-13',
    checkInMs: kstMs('2027-03-11', '10:30'),
    checkOutMs: kstMs('2027-03-13', '18:00'),
    photoCount: 1,
  }));
  const a = pick(run(rows, [], ['a'], at, '2027-03'), 'a');
  assert.equal(a.strict, true);
  assert.equal(a.minimum.ratio, 0.9);
  assert.equal(a.status, 'below'); // 9/11 = 82%
});

test('입고 처리 속도: 3시간 안 통과 · 넘기면 감점 · 안 누르면 감점 · 시각 모르면 제외', () => {
  const rows = [
    ...many('a', 5),
    good('a', { checkInMs: kstMs('2026-12-10', '13:00') }), // 정확히 3시간 → 통과
    good('a', { checkInMs: kstMs('2026-12-10', '14:30') }), // 4시간 30분
    good('a', { status: 'pending', checkInMs: null, checkOutMs: null, arrivalYmd: '2027-01-05' }),
    good('a', { checkInMs: null }), // 입고완료인데 누른 시각 없음 → 재지 않음
  ];
  const a = pick(run(rows), 'a');
  assert.equal(a.items.speed.total, 8);
  assert.equal(a.items.speed.ok, 6);
  assert.equal(a.items.speed.points, 7.5);
  const notes = a.misses.filter((m) => m.kind === 'speed').map((m) => m.note).sort();
  assert.deepEqual(notes, ['맡기는 시각 4시간 30분 뒤 입고완료', '입고완료 안 누름']);
});

test('출고: 찾는 날 안 통과 · 다음 날 정오 전 늦음(감점만) · 정오 넘김·안 누름은 미처리 → 기준 미달', () => {
  const late = good('a', { checkOutMs: kstMs('2026-12-14', '01:00') });
  const base = [...many('a', 5), late];
  let a = pick(run(base), 'a');
  assert.equal(a.items.checkout.ok, 5);
  assert.equal(a.items.checkout.total, 6);
  assert.equal(a.minimum.checkoutOpen, 0);
  assert.equal(a.status, 'ranked');

  const open = good('a', { status: 'completed_in', checkOutMs: null });
  a = pick(run([...base, open]), 'a');
  assert.equal(a.minimum.checkoutOpen, 1);
  assert.equal(a.status, 'below');
  assert.ok(a.misses.some((m) => m.kind === 'checkout' && m.blocking && m.note === '출고완료 안 누름'));

  // 찾는 날 다음 날 오전 — 아직 미처리 아님
  const now = kstMs('2026-12-14', '09:00');
  a = pick(run([...many('a', 5), good('a', { status: 'completed_in', checkOutMs: null })], [], ['a'], now), 'a');
  assert.equal(a.minimum.checkoutOpen, 0);
  assert.equal(a.items.checkout.total, 6);
});

test('찾는 날이 아직 안 온 예약은 출고 계산에 넣지 않는다', () => {
  const now = kstMs('2026-12-12', '13:00');
  const a = pick(run(many('a', 5, { status: 'completed_in', checkOutMs: null }), [], ['a'], now), 'a');
  assert.equal(a.items.checkout.total, 0);
  assert.equal(a.items.checkout.points, 10);
  assert.equal(a.minimum.checkoutOpen, 0);
});

test('취소 점수: 업체가 누른 취소는 사유와 상관없이 센다 · 취소로는 미달이 되지 않는다 (12/19)', () => {
  // 12/28 맡김 예약을 12/20(8일 전)에 취소 — 임박 아님, 규칙 바꾼 뒤
  const cancel = (by) =>
    good('a', {
      status: 'cancelled',
      cancelledBy: by,
      departureYmd: '2026-12-28',
      arrivalYmd: '2026-12-30',
      cancelledMs: kstMs('2026-12-20', '09:00'),
    });
  // 업체 사정 1 + 손님 요청 1 → 점수엔 2건(0점), 미달은 업체 사정 1건이라 통과 · 손님 셀프 취소는 안 셈
  let a = pick(run([...many('a', 6), cancel('partner'), cancel('customer_request'), cancel('customer')]), 'a');
  assert.equal(a.items.cancel.count, 2);
  assert.equal(a.items.cancel.partnerCount, 1);
  assert.equal(a.items.cancel.points, 0);
  assert.equal(a.status, 'ranked');
  // 손님 요청 1건 → 2.5점
  a = pick(run([...many('a', 6), cancel('customer_request')]), 'a');
  assert.equal(a.items.cancel.points, 2.5);
  assert.ok(a.misses.some((m) => m.kind === 'cancel' && m.note.startsWith('손님 요청 취소') && !m.blocking));
  // 테스트·잘못 등록도 센다
  a = pick(run([...many('a', 6), cancel('void')]), 'a');
  assert.equal(a.items.cancel.count, 1);
  // 손님 요청이 여러 건이어도 추천순에서 빠지지는 않는다
  a = pick(run([...many('a', 6), cancel('customer_request'), cancel('customer_request'), cancel('customer_request')]), 'a');
  assert.equal(a.items.cancel.points, 0);
  assert.equal(a.minimum.cancel, true);
  assert.equal(a.status, 'ranked');
  // 업체 사정 2건 → 미달
  a = pick(run([...many('a', 6), cancel('partner'), cancel('partner')]), 'a');
  assert.equal(a.items.cancel.points, 0);
  assert.equal(a.minimum.cancel, true);
  assert.equal(a.status, 'ranked');
  // 결제 시간 초과(서버 취소)는 안 셈
  a = pick(run([...many('a', 6), cancel('payment_timeout')]), 'a');
  assert.equal(a.items.cancel.count, 0);
});

test('규칙을 바꾸기 전(12/18 전) 손님 요청 취소는 세지 않는다 · 업체 사정은 그대로', () => {
  const at = (by, ymd) =>
    good('a', { status: 'cancelled', cancelledBy: by, cancelledMs: kstMs(ymd, '09:00') });
  let a = pick(run([...many('a', 6), at('customer_request', '2026-12-17')]), 'a');
  assert.equal(a.items.cancel.count, 0);
  a = pick(run([...many('a', 6), at('customer_request', '2026-12-18')]), 'a');
  assert.equal(a.items.cancel.count, 1);
  a = pick(run([...many('a', 6), at('partner', '2026-12-03')]), 'a');
  assert.equal(a.items.cancel.partnerCount, 1);
});

test('후기: 1~3점 한 건마다 −5, 다른 달 후기는 안 셈', () => {
  const reviews = [
    { id: 'v1', companyId: 'a', rating: 3, createdMs: kstMs('2026-12-20', '10:00') },
    { id: 'v2', companyId: 'a', rating: 5, createdMs: kstMs('2026-12-20', '10:00') },
    { id: 'v3', companyId: 'a', rating: 1, createdMs: kstMs('2026-11-30', '23:00') },
  ];
  const a = pick(run(many('a', 6), reviews), 'a');
  assert.equal(a.items.review.low, 1);
  assert.equal(a.items.review.points, 15);
});

test('앱 거래액: 에어픽·자체 예약 모두 · 입고까지 간 것만 · 순위 1위 5 · 2위 4 · 3위 3 · 그 밖 2', () => {
  const r = run([
    ...many('a', 6),
    ...many('a', 10, { airpick: false }),
    ...many('a', 5, { airpick: false, status: 'pending', checkInMs: null }), // 입고 안 함 → 안 셈
    good('a', { status: 'cancelled', cancelledBy: 'customer', cancelledMs: kstMs('2026-12-02', '09:00') }),
    ...many('b', 6),
    ...many('c', 5),
    ...many('d', 1, { airpick: false }),
  ], [], ['a', 'b', 'c', 'd', 'e']);
  assert.equal(pick(r, 'a').items.volume.amount, 640000);
  assert.equal(pick(r, 'a').items.volume.ownCount, 10);
  assert.deepEqual(
    ['a', 'b', 'c', 'd', 'e'].map((id) => [pick(r, id).items.volume.rank, pick(r, id).items.volume.points]),
    [[1, 5], [2, 4], [3, 3], [4, 2], [null, 0]]
  );
  assert.equal(pick(r, 'b').score, 104);
});

test('에어픽 입고 5건 미만은 순위 없이 가중치 1 · 출고 미처리는 그래도 미달', () => {
  let r = run([...many('a', 6), ...many('b', 4)]);
  assert.equal(pick(r, 'b').status, 'few');
  assert.equal(pick(r, 'b').weight, 1);
  assert.equal(pick(r, 'a').rankedCount, 1);
  r = run([...many('a', 6), ...many('b', 3), good('b', { status: 'completed_in', checkOutMs: null })]);
  assert.equal(pick(r, 'b').status, 'below');
  assert.equal(pick(r, 'b').weight, 0);
});

test('순위: 1등 5 · 2등 3 · 3등 2 · 80점 못 넘으면 1등도 1 · 동점은 입고 속도 순', () => {
  const slow = { checkInMs: kstMs('2026-12-10', '15:00') }; // 5시간
  let r = run([
    ...many('a', 6),
    ...many('b', 5), good('b', slow), // 속도 5/6
    ...many('c', 4), good('c', slow), good('c', slow),
  ]);
  assert.deepEqual(
    ['a', 'b', 'c'].map((id) => [pick(r, id).rank, pick(r, id).weight]),
    [[1, 5], [2, 3], [3, 2]]
  );

  // 모두 80점 아래
  const weak = { photoCount: 0, hasParkingLot: false };
  r = run([...many('a', 6, { ...weak, photoCount: 4 }), ...many('a', 0)], [], ['a']);
  // 사진 100%, 주차 0% → 주차 기준 미달이라 below
  assert.equal(pick(r, 'a').status, 'below');

  // 속도 0 · 후기 1~3점 3건 · 출고 늦음(다음 날 오전) → 100 − 10 − 15 − 10 + 거래액 5 = 70
  const weakRows = { checkInMs: kstMs('2026-12-10', '20:00'), checkOutMs: kstMs('2026-12-14', '09:00') };
  const reviews = [1, 2, 3].map((n) => ({
    id: `v${n}`, companyId: 'a', rating: 1, createdMs: kstMs('2026-12-20', '10:00'),
  }));
  r = run(many('a', 6, weakRows), reviews);
  const a = pick(r, 'a');
  assert.equal(a.score, 70);
  assert.equal(a.rank, 1);
  assert.equal(a.weight, 1);
  assert.equal(a.badge, false);

  // 동점(95) → 입고 속도 같음 → 후기 점수 높은 y가 앞 (x 후기 −5 · y 출고 3/6 늦음 −5)
  r = run(
    [
      ...many('x', 6),
      ...many('y', 3),
      ...many('y', 3, { checkOutMs: kstMs('2026-12-14', '09:00') }),
    ],
    [{ id: 'v9', companyId: 'x', rating: 2, createdMs: kstMs('2026-12-20', '10:00') }]
  );
  // 같은 거래액이라 둘 다 거래액 1위 +5
  assert.equal(pick(r, 'x').score, 100);
  assert.equal(pick(r, 'y').score, 100);
  assert.equal(pick(r, 'y').rank, 1);
  assert.equal(pick(r, 'x').rank, 2);
});

test('취소된 예약과 다른 달 맡김은 입고 계산에서 빠진다', () => {
  const rows = [
    ...many('a', 6),
    good('a', { status: 'cancelled', cancelledBy: 'customer', cancelledMs: kstMs('2026-12-01', '09:00'), photoCount: 0 }),
    good('a', { departureYmd: '2026-11-30', photoCount: 0 }),
  ];
  const a = pick(run(rows), 'a');
  assert.equal(a.airpickIntakes, 6);
  assert.equal(a.items.photo.total, 6);
});

test('예약 문서 → 점수용 값 (시각·사진·출처·와와 별칭)', () => {
  const { toScoreReservation, countReservationPhotos } = require('../lib/partnerScore/run.js');
  const resolve = (id, name) => (String(id).startsWith('wawa') || String(name || '').includes('와와') ? 'wawa' : id);
  const r = toScoreReservation(
    'x1',
    {
      companyId: 'wawa_valet',
      companyName: '와와발렛',
      createdBy: 'airpick-b2c',
      status: '주차완료',
      departureDate: '2026-12-10',
      departureTime: '9:30',
      arrivalDate: '2026-12-13',
      checkedInAt: '2026-12-10T01:10:00.000Z',
      images: ['a', 'b', 'c'],
      scratchPhotos: { urls: ['b', 'c', 'd'], synced: true },
      parkingLotId: 'lot1',
      carNumber: '12가 3456',
      cancelledAt: '',
    },
    resolve
  );
  assert.equal(r.companyId, 'wawa');
  assert.equal(r.airpick, true);
  assert.equal(r.status, 'completed_in');
  assert.equal(r.departureHm, '09:30');
  assert.equal(r.checkInMs, Date.parse('2026-12-10T10:10:00+09:00'));
  assert.equal(r.photoCount, 4);
  assert.equal(r.hasParkingLot, true);
  assert.equal(r.carTail, '3456');
  assert.equal(r.cancelledMs, null);

  const old = toScoreReservation(
    'x2',
    {
      companyId: 'bucks',
      createdBy: 'b2b',
      status: 'completed_out',
      actualParkingTime: '2026-12-10 10:05:00',
      actualExitTime: '2026-12-13 18:00:00',
      photoCountAtPurge: 5,
    },
    resolve
  );
  assert.equal(old.airpick, false);
  assert.equal(old.checkInMs, Date.parse('2026-12-10T10:05:00+09:00'));
  assert.equal(old.checkOutMs, Date.parse('2026-12-13T18:00:00+09:00'));
  assert.equal(old.photoCount, 5);
  assert.equal(old.price, 0);
  assert.equal(toScoreReservation('x3', { listPrice: 52000, totalPrice: 47000 }, resolve).price, 52000);
  assert.equal(toScoreReservation('x4', { totalPrice: 37000, pointSpentWon: 3000 }, resolve).price, 40000);
  assert.equal(countReservationPhotos({ scratchPhotos: { front: 'f', rear: 'r', left: '', right: 'x' } }), 3);
});

test('사진이 이미 지워져 장수를 모르는 예약은 사진 비율에서 뺀다', () => {
  const rows = [...many('a', 4), ...many('a', 3, { photoCount: null })];
  const a = pick(run(rows), 'a');
  assert.equal(a.items.photo.total, 4);
  assert.equal(a.items.photo.ok, 4);
  assert.equal(a.items.parking.total, 7);
  assert.equal(a.checkedIn, 7);
  assert.equal(a.status, 'ranked');
  const { toScoreReservation } = require('../lib/partnerScore/run.js');
  const same = (id) => id;
  assert.equal(toScoreReservation('p1', { photosPurgedAt: '2026-11-20T00:00:00Z' }, same).photoCount, null);
  assert.equal(
    toScoreReservation('p2', { photosPurgedAt: '2026-11-29T00:00:00Z', photoCountAtPurge: 4 }, same).photoCount,
    4
  );
});

test('첫 달(2026-11)은 미달 없이 점수 순서만 — 입고 5건 미만은 순위 없음', () => {
  const nov = (over = {}) => ({
    departureYmd: '2026-11-10',
    arrivalYmd: '2026-11-13',
    checkInMs: kstMs('2026-11-10', '10:30'),
    checkOutMs: kstMs('2026-11-13', '18:00'),
    ...over,
  });
  const at = kstMs('2026-12-01', '13:00');
  const rows = [
    ...many('a', 6, nov()),
    good('a', nov({ status: 'completed_in', checkOutMs: null })), // 출고 미처리
    ...many('b', 6, nov({ photoCount: 0 })), // 사진 0%
    ...many('c', 1, nov()),
  ];
  rows.push(...many('b', 4, nov({ airpick: false }))); // b 자체 예약으로 거래액 1위
  const r = run(rows, [], ['a', 'b', 'c', 'z'], at, '2026-11');
  const a = pick(r, 'a');
  assert.equal(a.minimumApplied, false);
  assert.equal(a.minimum.checkout, false);
  assert.equal(a.rankBy, 'volume');
  // 11월은 거래액 순: b 400,000 · a 280,000 · c 40,000 · z 없음
  assert.deepEqual(
    ['b', 'a', 'c', 'z'].map((id) => [pick(r, id).status, pick(r, id).rank, pick(r, id).weight, pick(r, id).badge]),
    [['ranked', 1, 5, false], ['ranked', 2, 3, false], ['ranked', 3, 2, false], ['few', null, 1, false]]
  );
  // 12월은 다시 최소 기준을 본다
  assert.equal(pick(run(many('d', 6)), 'd').minimumApplied, true);
});

test('업체 임박 취소: 24시간 안은 2건 · 3시간 안은 현장 취소로 표시 · 미달은 아님 (12/19)', () => {
  // 맡기는 시각 12/10 10:00
  const cancelAt = (ymd, hm, by = 'partner') =>
    good('a', { status: 'cancelled', cancelledBy: by, cancelledMs: kstMs(ymd, hm) });
  let a = pick(run([...many('a', 6), cancelAt('2026-12-08', '09:00')]), 'a'); // 49시간 전
  assert.deepEqual([a.items.cancel.count, a.items.cancel.weighted, a.items.cancel.points], [1, 1, 2.5]);
  assert.equal(a.status, 'ranked');

  a = pick(run([...many('a', 6), cancelAt('2026-12-09', '20:00')]), 'a'); // 14시간 전
  assert.deepEqual([a.items.cancel.weighted, a.items.cancel.late, a.items.cancel.points], [2, 1, 0]);
  assert.equal(a.minimum.cancel, true);
  assert.equal(a.status, 'ranked');
  assert.ok(a.misses.some((m) => m.kind === 'cancel' && m.note.startsWith('임박 취소') && !m.blocking));

  a = pick(run([...many('a', 6), cancelAt('2026-12-10', '09:00')]), 'a'); // 1시간 전
  assert.equal(a.items.cancel.onsite, 1);
  assert.ok(a.misses.some((m) => m.note === '현장 취소 · 맡기는 시각 1시간 전'));
  assert.equal(a.status, 'ranked');

  // 예전 결항 취소·손님 요청은 점수엔 들어가도 현장 취소(미달)는 아니다 (12/28 맡김을 1시간 전 취소)
  a = pick(
    run([
      ...many('a', 6),
      good('a', {
        status: 'cancelled',
        cancelledBy: 'flight_cancelled',
        departureYmd: '2026-12-28',
        arrivalYmd: '2026-12-30',
        cancelledMs: kstMs('2026-12-28', '09:00'),
      }),
    ]),
    'a'
  );
  assert.equal(a.items.cancel.count, 1);
  assert.equal(a.items.cancel.onsite, 0);
  assert.equal(a.status, 'ranked');
});

test('본사 점수 조정: 더하고 빼서 순위가 바뀐다 · 0~120점 안', () => {
  const rows = [...many('a', 6), ...many('b', 6)];
  let r = run(rows);
  const before = [pick(r, 'a').score, pick(r, 'b').score];
  r = computeMonthScores({
    month: MONTH,
    nowMs: CONFIRM_AT,
    companies: [{ id: 'a', name: 'a' }, { id: 'b', name: 'b' }],
    reservations: rows,
    reviews: [],
    history: [oldVisit('a'), oldVisit('b')],
    adjustments: { a: -10, b: 3 },
  });
  assert.equal(pick(r, 'a').adjustment, -10);
  assert.equal(pick(r, 'a').score, Math.round((before[0] - 10) * 10) / 10);
  assert.equal(pick(r, 'b').adjustment, 3);
  assert.equal(pick(r, 'b').rank, 1);
  r = computeMonthScores({
    month: MONTH,
    nowMs: CONFIRM_AT,
    companies: [{ id: 'a', name: 'a' }],
    reservations: many('a', 6),
    reviews: [],
    history: [oldVisit('a')],
    adjustments: { a: 50 },
  });
  assert.ok(pick(r, 'a').score <= 120);
});

test('에어픽 재방문: 2027-03부터 반영 · 같은 업체를 에어픽으로 다시 쓴 손님 비율 20%면 만점 · 감점 없음', () => {
  const mar = (over = {}) => ({
    departureYmd: '2027-03-10',
    arrivalYmd: '2027-03-13',
    checkInMs: kstMs('2027-03-10', '10:30'),
    checkOutMs: kstMs('2027-03-13', '18:00'),
    ...over,
  });
  const at = kstMs('2027-04-01', '13:00');
  // 그달 입고 10건 · 그중 1명은 전에 a를 에어픽으로 썼다 → 10% → 15점
  const rows = Array.from({ length: 10 }, (_, i) => good('a', mar({ customerKey: `0101000000${i}` })));
  const history = [oldVisit('a', { customerKey: '01010000000' }), oldVisit('a', { customerKey: '01099999999' })];
  let a = pick(run(rows, [], ['a'], at, '2027-03', history), 'a');
  assert.equal(a.items.revisit.applied, true);
  assert.deepEqual([a.items.revisit.returning, a.items.revisit.total, a.items.revisit.points], [1, 10, 15]);

  // 2명(20%) 이상이면 만점
  history.push(oldVisit('a', { customerKey: '01010000001' }));
  a = pick(run(rows, [], ['a'], at, '2027-03', history), 'a');
  assert.equal(a.items.revisit.points, 30);

  // 전에 다른 업체(b)를 썼던 손님 · 취소만 했던 손님은 재방문으로 안 센다
  const other = [oldVisit('a'), oldVisit('b', { customerKey: '01010000000' }),
    oldVisit('a', { customerKey: '01010000001', status: 'cancelled' })];
  a = pick(run(rows, [], ['a', 'b'], at, '2027-03', other), 'a');
  assert.equal(a.items.revisit.returning, 0);
  assert.equal(a.items.revisit.points, 0);

  // 자체 예약으로 왔던 손님이 에어픽으로 온 것 · 에어픽 손님이 자체 예약으로 다시 온 것은 재방문이 아니다
  const own = [oldVisit('a'), oldVisit('a', { customerKey: '01010000000', airpick: false }),
    oldVisit('a', { customerKey: '01010000001', airpick: false })];
  a = pick(run(rows, [], ['a'], at, '2027-03', own), 'a');
  assert.equal(a.items.revisit.returning, 0);
  const ownAgain = [...rows, good('a', mar({ customerKey: '01099999999', airpick: false }))];
  a = pick(run(ownAgain, [], ['a'], at, '2027-03', [oldVisit('a', { customerKey: '01099999999' })]), 'a');
  assert.deepEqual([a.items.revisit.returning, a.items.revisit.total], [0, 10]);

  // 2027-02까지는 측정만 하고 만점
  const feb = rows.map((r) => ({ ...r, departureYmd: '2027-02-10', arrivalYmd: '2027-02-13',
    checkInMs: kstMs('2027-02-10', '10:30'), checkOutMs: kstMs('2027-02-13', '18:00') }));
  a = pick(run(feb, [], ['a'], kstMs('2027-03-01', '13:00'), '2027-02', history), 'a');
  assert.equal(a.items.revisit.applied, false);
  assert.equal(a.items.revisit.returning, 2);
  assert.equal(a.items.revisit.points, 30);
});

test('신규 업체: 에어픽 첫 입고 달과 다음 달은 100점 · 입고가 적어도 순위에 · 최소 기준은 그대로', () => {
  const slow = { checkInMs: kstMs('2026-12-10', '20:00'), photoCount: 0 };
  // n은 12월이 첫 입고 (11월 기록 없음) — 사진 0장·늦은 입고여도 100점
  let r = run([...many('a', 6), ...many('n', 2, slow)], [], ['a', 'n'], CONFIRM_AT, MONTH, [oldVisit('a')]);
  const n = pick(r, 'n');
  assert.equal(n.newPartner, true);
  assert.equal(n.status, 'ranked');
  assert.equal(n.score, 100 + n.items.volume.points);
  // 11월에 첫 입고했으면 12월까지 신규
  r = run([...many('n', 2, slow)], [], ['n'], CONFIRM_AT, MONTH, [good('n', { departureYmd: '2026-11-20' })]);
  assert.equal(pick(r, 'n').newPartner, true);
  // 10월에 첫 입고했으면 12월엔 신규 아님
  r = run([...many('n', 2, slow)], [], ['n'], CONFIRM_AT, MONTH, [good('n', { departureYmd: '2026-10-20' })]);
  assert.equal(pick(r, 'n').newPartner, false);
  // 신규여도 출고 미처리는 미달
  r = run([good('n', { status: 'completed_in', checkOutMs: null })], [], ['n'], CONFIRM_AT, MONTH, []);
  assert.equal(pick(r, 'n').newPartner, true);
  assert.equal(pick(r, 'n').status, 'below');
});

test('휴대전화로 같은 손님을 알아본다 (숫자만, 9자리 미만이면 모름)', () => {
  const { toScoreReservation } = require('../lib/partnerScore/run.js');
  const same = (id) => id;
  assert.equal(toScoreReservation('k1', { phone: '010-1234-5678' }, same).customerKey, '01012345678');
  assert.equal(toScoreReservation('k2', { phone: '1234' }, same).customerKey, '');
  assert.equal(toScoreReservation('k3', {}, same).customerKey, '');
});

test('입고 사진은 2장부터 통과 · 1장·0장은 부족', () => {
  const rows = [...many('a', 4), good('a', { photoCount: 2 }), good('a', { photoCount: 1 }), good('a', { photoCount: 0 })];
  const a = pick(run(rows), 'a');
  assert.deepEqual([a.items.photo.ok, a.items.photo.total], [5, 7]);
  assert.deepEqual(
    a.misses.filter((m) => m.kind === 'photo').map((m) => m.note).sort(),
    ['사진 1장', '사진 없음']
  );
});

test('자체 예약은 앱 거래액에만 들어가고 다른 항목·건수에는 안 들어간다', () => {
  const own = { airpick: false, photoCount: 0, hasParkingLot: false, checkInMs: kstMs('2026-12-10', '20:00') };
  const a = pick(run([...many('a', 6), ...many('a', 4, own)]), 'a');
  assert.equal(a.airpickIntakes, 6);
  assert.deepEqual([a.items.photo.total, a.items.parking.total, a.items.speed.total, a.items.checkout.total], [6, 6, 6, 6]);
  assert.equal(a.misses.length, 0);
  assert.deepEqual([a.items.volume.count, a.items.volume.ownCount], [10, 4]);
});
