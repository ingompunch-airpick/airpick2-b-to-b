// 로컬 Firestore 에뮬레이터(demo- 프로젝트)에서 업체 로그인 잠금 기준을 실제 함수로 확인한다
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('에뮬레이터 안에서만 실행한다 (npm run test:emulator)');
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099'; // 로그인 토큰을 서명 없이 만든다

const admin = require('firebase-admin');
admin.initializeApp({ projectId: 'demo-airpick-rules' });
const db = admin.firestore();
const lib = (p) => require(path.join(__dirname, '../lib', p));
const { verifyPartnerLogin, assertCanManageEmployees } = lib('admin/verifyPartnerLogin');

const MIN = 60 * 1000;
const realNow = Date.now;
let offset = 0;
Date.now = () => realNow() + offset;

// 다른 에뮬레이터 테스트와 겹치지 않는 업체·아이디
const CO = 'lockco';
const STAFF = ['kim', 'lee', 'park', 'choi', 'jung', 'kang', 'yoon', 'jang'].map((n) => `lk_${n}`);
const [A, B] = STAFF;
const result = async (p) => {
  try {
    return (await p).kind;
  } catch (e) {
    return e.code || String(e);
  }
};
const login = (loginId, password) =>
  result(verifyPartnerLogin.run({ data: { loginId, password }, rawRequest: { headers: {} } }));
const masterCheck = (password) => result(assertCanManageEmployees({}, CO, password).then(() => ({ kind: 'ok' })));
const failTimes = async (loginId, n) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await login(loginId, `wrong-${i}`));
  return out;
};

test.beforeEach(async () => {
  offset = 0;
  await db.recursiveDelete(db.collection('passwordAttemptLimits'));
  await db.doc(`companies/${CO}`).set({ name: '잠금주차', status: 'active' });
  await db.doc(`companies/${CO}/secrets/login`).set({
    password: 'master-pw',
    employees: STAFF.map((id) => ({ id: `e_${id}`, loginId: id, password: `${id}-pw`, name: id, role: 'driver' })),
  });
});

test.after(async () => {
  Date.now = realNow;
  await db.recursiveDelete(db.doc(`companies/${CO}`));
  await db.recursiveDelete(db.collection('passwordAttemptLimits'));
});

test('직원 A가 5번 틀리면 A만 10분 잠기고, 직원 B와 마스터는 로그인된다', async () => {
  assert.deepEqual(await failTimes(A, 5), Array(5).fill('permission-denied'));
  assert.equal(await login(A, 'lk_kim-pw'), 'resource-exhausted');
  assert.equal(await login(B, 'lk_lee-pw'), 'employee');
  assert.equal(await login(CO, 'master-pw'), 'master');

  offset = 9 * MIN;
  assert.equal(await login(A, 'lk_kim-pw'), 'resource-exhausted');
  offset = 10 * MIN + 1000;
  assert.equal(await login(A, 'lk_kim-pw'), 'employee');
});

test('여러 아이디의 실패가 30분 안에 30번 쌓이면 업체 전체가 10분 잠긴다', async () => {
  // 6명이 5번씩 = 30회 (각 계정도 잠김)
  for (const id of STAFF.slice(0, 6)) await failTimes(id, 5);
  assert.equal(await login('lk_yoon', 'lk_yoon-pw'), 'resource-exhausted');
  assert.equal(await login(CO, 'master-pw'), 'resource-exhausted');

  offset = 10 * MIN + 1000;
  assert.equal(await login('lk_yoon', 'lk_yoon-pw'), 'employee');
  assert.equal(await login(CO, 'master-pw'), 'master');
});

test('29번까지는 업체가 잠기지 않고, 맞은 로그인은 합계에서 빠진다', async () => {
  for (const id of STAFF.slice(0, 5)) await failTimes(id, 5);
  await failTimes('lk_kang', 4);
  assert.equal(await login('lk_jang', 'lk_jang-pw'), 'employee');
  assert.equal(await login(CO, 'master-pw'), 'master');
});

test('없는 아이디로 틀린 시도는 업체 정보가 없어 업체 합계에 들어가지 않는다', async () => {
  for (let i = 0; i < 8; i++) await failTimes(`ghost${i}`, 5);
  assert.equal(await login('ghost0', 'x'), 'resource-exhausted');
  assert.equal(await login(CO, 'master-pw'), 'master');
});

test('직원 관리의 마스터 비밀번호 확인은 업체 기준 5회 30분 그대로', async () => {
  for (let i = 0; i < 5; i++) assert.equal(await masterCheck(`wrong-${i}`), 'permission-denied');
  assert.equal(await masterCheck('master-pw'), 'resource-exhausted');
  assert.equal(await login(CO, 'master-pw'), 'master');

  offset = 29 * MIN;
  assert.equal(await masterCheck('master-pw'), 'resource-exhausted');
  offset = 30 * MIN + 1000;
  assert.equal(await masterCheck('master-pw'), 'ok');
});

test('동시에 20번 보내도 비밀번호 대조는 5번까지만 된다', async () => {
  const out = await Promise.all(Array.from({ length: 20 }, (_, i) => login(A, `wrong-${i}`)));
  assert.equal(out.filter((c) => c === 'permission-denied').length, 5);
  assert.equal(out.filter((c) => c === 'resource-exhausted').length, 15);
  assert.equal(await login(A, 'lk_kim-pw'), 'resource-exhausted');
});
