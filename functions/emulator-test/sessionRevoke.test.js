// 로컬 에뮬레이터(Firestore·Auth·Storage, demo- 프로젝트)에서 지운 직원·바뀐 마스터 비밀번호의 기존 로그인이 끊기는지 확인한다
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('에뮬레이터 안에서만 실행한다 (npm run test:emulator)');
const PROJECT = 'demo-airpick-rules';
const BUCKET = `${PROJECT}.appspot.com`;
process.env.FIREBASE_AUTH_EMULATOR_HOST ||= '127.0.0.1:9099';
process.env.FIREBASE_STORAGE_EMULATOR_HOST ||= '127.0.0.1:9199';

const admin = require('firebase-admin');
admin.initializeApp({ projectId: PROJECT, storageBucket: BUCKET });
const db = admin.firestore();
const lib = (p) => require(path.join(__dirname, '../lib', p));
const { verifyPartnerLogin } = lib('admin/verifyPartnerLogin');
const { upsertCompanyEmployees } = lib('admin/upsertCompanyEmployees');
const { adminUpsertCompany } = lib('admin/upsertCompany');
const { assertPartnerSessionActive } = lib('admin/employeeAuth');

// 업체 앱이 쓰는 웹 SDK 그대로 (저장소 루트의 firebase 패키지)
const web = createRequire(path.join(__dirname, '../../package.json'));
const { initializeApp, deleteApp } = web('firebase/app');
const { getAuth, connectAuthEmulator, signInWithCustomToken } = web('firebase/auth');
const { getFirestore, connectFirestoreEmulator, collection, query, where, getDocs, doc, getDoc } = web('firebase/firestore');
const { getStorage, connectStorageEmulator, ref, getMetadata } = web('firebase/storage');

const CO = 'revco';
const STAFF = [
  { id: 'e_rv_a', loginId: 'rv_a', password: 'rv-a-pw', name: '직원A', role: 'driver' },
  { id: 'e_rv_b', loginId: 'rv_b', password: 'rv-b-pw', name: '직원B', role: 'driver' },
];
const PHOTO = `reservations/${CO}/rv1/images/car.jpg`;
const devices = [];

/** 기기 하나: 로그인한 웹 앱 */
async function device(loginId, password) {
  const res = await verifyPartnerLogin.run({ data: { loginId, password }, rawRequest: { headers: {} } });
  const app = initializeApp({ projectId: PROJECT, apiKey: 'demo-key', storageBucket: BUCKET }, `d${devices.length}`);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const fs = getFirestore(app);
  connectFirestoreEmulator(fs, ...process.env.FIRESTORE_EMULATOR_HOST.split(':').map((v, i) => (i ? Number(v) : v)));
  const st = getStorage(app);
  connectStorageEmulator(st, ...process.env.FIREBASE_STORAGE_EMULATOR_HOST.split(':').map((v, i) => (i ? Number(v) : v)));
  const cred = await signInWithCustomToken(auth, res.customToken);
  devices.push(app);
  const outcome = (p) => p.then(() => 'ok', (e) => e.code || String(e));
  return {
    user: cred.user,
    list: () => outcome(getDocs(query(collection(fs, 'reservations'), where('companyId', '==', CO)))),
    get: () => outcome(getDoc(doc(fs, 'reservations', 'rv1'))),
    photo: () => outcome(getMetadata(ref(st, PHOTO))),
    // 운영 Firebase 는 끊긴 로그인의 토큰 갱신을 거절한다. Auth 에뮬레이터는 갱신을 막지 않아 끊김 여부(checkRevoked)로 확인한다
    revoked: () =>
      cred.user.getIdToken().then((t) => admin.auth().verifyIdToken(t, true)).then(() => 'ok', (e) => e.code || String(e)),
    claims: async () => (await cred.user.getIdTokenResult()).claims,
  };
}

const active = (d) =>
  d.claims().then((c) => assertPartnerSessionActive(d.user.uid, c)).then(() => 'ok', (e) => e.code || String(e));

test.before(async () => {
  await db.doc(`companies/${CO}`).set({ name: '세션주차', status: 'active', employeeIds: STAFF.map((e) => e.id) });
  await db.doc(`companies/${CO}/secrets/login`).set({ password: 'master-pw', employees: STAFF });
  await db.doc('reservations/rv1').set({ companyId: CO, status: 'pending', userName: '홍길동', phone: '01012345678' });
  await admin.storage().bucket().file(PHOTO).save(Buffer.from('jpg'), { contentType: 'image/jpeg' });
});

test.after(async () => {
  await Promise.all(devices.map((app) => deleteApp(app)));
  await db.recursiveDelete(db.doc(`companies/${CO}`));
  await db.doc('reservations/rv1').delete();
  await db.recursiveDelete(db.collection('passwordAttemptLimits'));
});

test('직원 B를 지우면 B 기기는 예약·사진을 못 읽고, 직원 A와 마스터는 그대로', async () => {
  const a = await device('rv_a', 'rv-a-pw');
  const b = await device('rv_b', 'rv-b-pw');
  const master = await device(CO, 'master-pw');
  for (const d of [a, b, master]) {
    assert.equal(await d.list(), 'ok');
    assert.equal(await d.photo(), 'ok');
  }

  const masterClaims = await master.claims();
  await new Promise((r) => setTimeout(r, 1100)); // 끊는 시각은 초 단위
  const removed = await upsertCompanyEmployees.run({
    data: { companyId: CO, op: { type: 'remove', employeeId: 'e_rv_b' } },
    auth: { uid: master.user.uid, token: masterClaims },
    rawRequest: { headers: {} },
  });
  assert.equal(removed.loggedOut, 1);

  // B 기기: 이미 받은 토큰(최대 1시간 유효)으로도 바로 막힌다
  assert.equal(await b.list(), 'permission-denied');
  assert.equal(await b.get(), 'permission-denied');
  assert.equal(await b.photo(), 'storage/unauthorized');
  assert.equal(await active(b), 'permission-denied');
  // 로그인 자체가 끊김 → 운영에서는 토큰 갱신이 거절돼 앱이 로그아웃한다
  assert.equal(await b.revoked(), 'auth/id-token-revoked');

  for (const d of [a, master]) {
    assert.equal(await d.list(), 'ok');
    assert.equal(await d.get(), 'ok');
    assert.equal(await d.photo(), 'ok');
    assert.equal(await active(d), 'ok');
    assert.equal(await d.revoked(), 'ok');
  }
  // 지운 B는 다시 로그인할 수도 없다
  await assert.rejects(verifyPartnerLogin.run({ data: { loginId: 'rv_b', password: 'rv-b-pw' }, rawRequest: { headers: {} } }));
});

test('본사가 마스터 비밀번호를 바꾸면 예전 마스터 로그인이 끊긴다', async () => {
  const master = await device(CO, 'master-pw');
  const staff = await device('rv_a', 'rv-a-pw');
  assert.equal(await active(master), 'ok');

  // 같은 비밀번호로 저장하면 끊지 않는다
  const hq = { uid: 'hq', token: { email: 'ingompunch@gmail.com', email_verified: true } };
  await adminUpsertCompany.run({ data: { mode: 'update', companyId: CO, patch: { password: 'master-pw' } }, auth: hq, rawRequest: { headers: {} } });
  assert.equal(await master.revoked(), 'ok');

  await new Promise((r) => setTimeout(r, 1100)); // 끊는 시각은 초 단위
  await adminUpsertCompany.run({ data: { mode: 'update', companyId: CO, patch: { password: 'new-master-pw' } }, auth: hq, rawRequest: { headers: {} } });
  assert.equal(await active(master), 'permission-denied');
  assert.equal(await master.revoked(), 'auth/id-token-revoked');
  assert.equal(await active(staff), 'ok');
  assert.equal(await staff.revoked(), 'ok');

  const again = await device(CO, 'new-master-pw');
  assert.equal(await again.list(), 'ok');
});
