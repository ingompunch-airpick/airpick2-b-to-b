/** 본사 권한 — 두 주소 + 이메일 인증 (점검 서-8). 토큰 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { isPlatformAdminClaims } = require('../lib/admin/constants.js');
const { isPlatformAdminToken } = require('../lib/reservations/staffAccess.js');

const verified = { email: 'ingompunch@gmail.com', email_verified: true, firebase: { sign_in_provider: 'password' } };

test('두 주소이고 이메일 인증을 마쳤으면 본사', () => {
  assert.equal(isPlatformAdminClaims(verified), true);
  assert.equal(isPlatformAdminClaims({ ...verified, email: 'drive5746@gmail.com' }), true);
  assert.equal(isPlatformAdminClaims({ ...verified, email: 'INGOMPUNCH@gmail.com' }), true);
});

test('이메일 인증을 안 했으면 본사가 아니다', () => {
  assert.equal(isPlatformAdminClaims({ ...verified, email_verified: false }), false);
  assert.equal(isPlatformAdminClaims({ email: 'ingompunch@gmail.com' }), false);
});

test('다른 주소·익명·빈 토큰은 본사가 아니다', () => {
  assert.equal(isPlatformAdminClaims({ ...verified, email: 'someone@gmail.com' }), false);
  assert.equal(isPlatformAdminClaims({ ...verified, firebase: { sign_in_provider: 'anonymous' } }), false);
  assert.equal(isPlatformAdminClaims(null), false);
});

test('예약 창구 직원 확인도 같은 조건', () => {
  assert.equal(isPlatformAdminToken({ uid: 'u1', ...verified }), true);
  assert.equal(isPlatformAdminToken({ uid: 'u1', ...verified, email_verified: false }), false);
});
