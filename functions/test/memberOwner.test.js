/** 회원은 로그인, 비회원은 비밀번호 — 취소·후기 본인 확인. 아이디는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { isMemberReservation, tokenOwnsMemberReservation } = require('../lib/reservations/memberOwner.js');

const memberRes = { userId: 'uid-kim', memberProvider: 'kakao' };
const guestRes = { userId: 'uid-anon-1' };

test('회원으로 접수한 예약은 본인 회원 로그인이면 연다', () => {
  assert.equal(tokenOwnsMemberReservation({ uid: 'uid-kim', signInProvider: 'oidc.kakao' }, memberRes), true);
});

test('구글 등 다른 회원 로그인이어도 본인이면 연다', () => {
  assert.equal(tokenOwnsMemberReservation({ uid: 'uid-kim', signInProvider: 'google.com' }, memberRes), true);
});

test('남의 회원 예약은 열지 않는다', () => {
  assert.equal(tokenOwnsMemberReservation({ uid: 'uid-lee', signInProvider: 'oidc.kakao' }, memberRes), false);
});

test('임시(익명) 로그인은 본인 확인으로 쓰지 않는다', () => {
  assert.equal(tokenOwnsMemberReservation({ uid: 'uid-kim', signInProvider: 'anonymous' }, memberRes), false);
});

test('비회원 예약은 같은 아이디로 로그인해도 비밀번호로만 (익명 → 카카오 연결)', () => {
  assert.equal(isMemberReservation(guestRes), false);
  assert.equal(tokenOwnsMemberReservation({ uid: 'uid-anon-1', signInProvider: 'oidc.kakao' }, guestRes), false);
});

test('로그인 정보가 없으면 열지 않는다', () => {
  assert.equal(tokenOwnsMemberReservation(null, memberRes), false);
  assert.equal(isMemberReservation({ userId: 'guest', memberProvider: 'kakao' }), false);
});
