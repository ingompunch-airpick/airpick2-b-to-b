/**
 * 비밀번호 시도 잠금 — 횟수 계산. 실행: cd functions && npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { countedAttempt, releasedAttempt } = require('../lib/api/passwordAttemptLimit.js');

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-10T00:00:00.000Z');
const docAt = (state, now) => ({ ...state, updatedAt: new Date(now).toISOString() });

function failTimes(action, times, start, stepMs = 1000) {
  let doc = {};
  let now = start;
  for (let i = 0; i < times; i++) {
    now = start + i * stepMs;
    const next = countedAttempt(action, doc, now);
    if (!next) return { doc, now, rejectedAt: i };
    doc = docAt(next, now);
  }
  return { doc, now, rejectedAt: -1 };
}

test('5회째 시도에서 30분 잠기고, 잠긴 동안은 세지 않고 거절한다', () => {
  const four = failTimes('lookup', 4, T0);
  assert.equal(four.doc.fails, 4);
  assert.ok(!four.doc.blockedUntilMs);

  const five = failTimes('lookup', 5, T0);
  assert.equal(five.doc.blockedUntilMs, five.now + 30 * MIN);
  assert.equal(countedAttempt('lookup', five.doc, five.now + 29 * MIN), null);
  assert.equal(failTimes('cancel', 6, T0).rejectedAt, 5);
  assert.equal(failTimes('review', 6, T0).rejectedAt, 5);
  assert.equal(failTimes('partner_login', 6, T0).rejectedAt, 5);
});

test('잠금이 끝난 뒤에도 다시 5회 틀리면 또 잠긴다', () => {
  const first = failTimes('lookup', 5, T0);
  let doc = first.doc;
  let now = first.doc.blockedUntilMs + 1000;
  for (let i = 1; i <= 5; i++) {
    const next = countedAttempt('lookup', doc, now);
    assert.ok(next, `${i}번째 시도는 세어져야 한다`);
    assert.equal(next.fails, i);
    doc = docAt(next, now);
    now += 1000;
  }
  assert.ok(doc.blockedUntilMs > now);
  assert.equal(countedAttempt('lookup', doc, now), null);
});

test('맞은 시도는 되돌리고, 그 시도로 걸린 잠금도 함께 풀린다', () => {
  const four = failTimes('lookup', 4, T0);
  const now = four.now + 1000;
  const reserved = docAt(countedAttempt('lookup', four.doc, now), now);
  assert.ok(reserved.blockedUntilMs > now);

  const released = releasedAttempt('lookup', reserved, now + 100);
  assert.deepEqual(released, { fails: 4, blockedUntilMs: 0 });

  // 틀린 시도 5회로 걸린 잠금은 다른 시도를 되돌려도 유지된다 (동시에 6번 보낸 경우)
  const five = failTimes('lookup', 5, T0);
  assert.equal(countedAttempt('lookup', five.doc, five.now + 10), null);
  assert.ok(five.doc.blockedUntilMs > five.now);

  assert.deepEqual(releasedAttempt('lookup', {}, now), { fails: 0, blockedUntilMs: 0 });
});

test('마지막 실패 뒤 30분이 지나면 횟수를 다시 센다', () => {
  const three = failTimes('lookup', 3, T0);
  assert.equal(countedAttempt('lookup', three.doc, three.now + 29 * MIN).fails, 4);
  assert.equal(countedAttempt('lookup', three.doc, three.now + 31 * MIN).fails, 1);
});

test('제휴 로그인은 10회 10분 정책 그대로', () => {
  assert.ok(!failTimes('affiliate_login', 9, T0).doc.blockedUntilMs);
  const ten = failTimes('affiliate_login', 10, T0);
  assert.equal(ten.doc.blockedUntilMs, ten.now + 10 * MIN);
});
