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

const STAFF = ['kim', 'lee', 'park', 'choi', 'jung', 'kang', 'yoon', 'jang'];
const result = async (p) => {
  try {
    return (await p).kind;
  } catch (e) {
    return e.code || String(e);
  }
};
const login = (loginId, password) =>
  result(verifyPartnerLogin.run({ data: { loginId, password }, rawRequest: { headers: {} } }));
const masterCheck = (password) => result(assertCanManageEmployees({}, 'alpha', password).then(() => ({ kind: 'ok' })));
const failTimes = async (loginId, n) => {
  const out = [];
  for (let i = 0; i < n; i++) out.push(await login(loginId, `wrong-${i}`));
  return out;
};

test.beforeEach(async () => {
  offset = 0;
  await db.recursiveDelete(db.collection('passwordAttemptLimits'));
  await db.doc('companies/alpha').set({ name: '하늘주차', status: 'active' });
  await db.doc('companies/alpha/secrets/login').set({
    password: 'master-pw',
    employees: STAFF.map((id) => ({ id: `e_${id}`, loginId: id, password: `${id}-pw`, name: id, role: 'driver' })),
  });
});

test('직원 A가 5번 틀리면 A만 10분 잠기고, 직원 B와 마스터는 로그인된다', async () => {
  assert.deepEqual(await failTimes('kim', 5), Array(5).fill('permission-denied'));
  assert.equal(await login('kim', 'kim-pw'), 'resource-exhausted');
  assert.equal(await login('lee', 'lee-pw'), 'employee');
  assert.equal(await login('alpha', 'master-pw'), 'master');

  offset = 9 * MIN;
  assert.equal(await login('kim', 'kim-pw'), 'resource-exhausted');
  offset = 10 * MIN + 1000;
  assert.equal(await login('kim', 'kim-pw'), 'employee');
});

test('여러 아이디의 실패가 30분 안에 30번 쌓이면 업체 전체가 10분 잠긴다', async () => {
  // 6명이 5번씩 = 30회 (각 계정도 잠김)
  for (const id of STAFF.slice(0, 6)) await failTimes(id, 5);
  assert.equal(await login('yoon', 'yoon-pw'), 'resource-exhausted');
  assert.equal(await login('alpha', 'master-pw'), 'resource-exhausted');

  offset = 10 * MIN + 1000;
  assert.equal(await login('yoon', 'yoon-pw'), 'employee');
  assert.equal(await login('alpha', 'master-pw'), 'master');
});

test('29번까지는 업체가 잠기지 않고, 맞은 로그인은 합계에서 빠진다', async () => {
  for (const id of STAFF.slice(0, 5)) await failTimes(id, 5);
  await failTimes('kang', 4);
  assert.equal(await login('jang', 'jang-pw'), 'employee');
  assert.equal(await login('alpha', 'master-pw'), 'master');
});

test('없는 아이디로 틀린 시도는 업체 정보가 없어 업체 합계에 들어가지 않는다', async () => {
  for (let i = 0; i < 8; i++) await failTimes(`ghost${i}`, 5);
  assert.equal(await login('ghost0', 'x'), 'resource-exhausted');
  assert.equal(await login('alpha', 'master-pw'), 'master');
});

test('직원 관리의 마스터 비밀번호 확인은 업체 기준 5회 30분 그대로', async () => {
  for (let i = 0; i < 5; i++) assert.equal(await masterCheck(`wrong-${i}`), 'permission-denied');
  assert.equal(await masterCheck('master-pw'), 'resource-exhausted');
  assert.equal(await login('alpha', 'master-pw'), 'master');

  offset = 29 * MIN;
  assert.equal(await masterCheck('master-pw'), 'resource-exhausted');
  offset = 30 * MIN + 1000;
  assert.equal(await masterCheck('master-pw'), 'ok');
});

test('동시에 20번 보내도 비밀번호 대조는 5번까지만 된다', async () => {
  const out = await Promise.all(Array.from({ length: 20 }, (_, i) => login('kim', `wrong-${i}`)));
  assert.equal(out.filter((c) => c === 'permission-denied').length, 5);
  assert.equal(out.filter((c) => c === 'resource-exhausted').length, 15);
  assert.equal(await login('kim', 'kim-pw'), 'resource-exhausted');
});
