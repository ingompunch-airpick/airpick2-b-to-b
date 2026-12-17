/**
 * Firestore·Storage 규칙 테스트 — 이 PC의 로컬 에뮬레이터에서만 돈다.
 * 운영 프로젝트에 닿지 않도록 demo- 프로젝트로 실행한다: npm run test:rules (Java 21 이상 필요)
 */
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';

const PROJECT_ID = 'demo-airpick-rules';
const IMAGE = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const ORIGINALS = [
  'companies/alpha/documents/business_registration_1.jpg',
  'companies/alpha/documents/parking_contract_1.jpg',
  'companies/alpha/insurance/certificate_1.jpg',
  'companyDocuments/alpha/incoming/1_0.jpg',
];
const PUBLIC_COPIES = [
  'companyPublicDocs/alpha/business_registration/1_0_copy.jpg',
  'companyPublicDocs/alpha/insurance/1_0_copy.jpg',
];
const CONTRACT_IN_PUBLIC = 'companyPublicDocs/alpha/parking_contract/1_0_copy.jpg';
const SUB_COMPANY_ORIGINAL = 'companyDocuments/alpha_sub/incoming/1_0.jpg';
const PARKING_PHOTO = 'companies/alpha/parking/1_0.jpg';
const GAMMA_PHOTO = 'reservations/gamma/g1/images/car.jpg';

let env: RulesTestEnvironment;

const hq = () =>
  env.authenticatedContext('hq_user', { email: 'ingompunch@gmail.com', email_verified: true });
/** 본사 주소지만 이메일 인증을 안 한 계정 (점검 서-8) */
const hqUnverified = () =>
  env.authenticatedContext('hq_unverified', { email: 'drive5746@gmail.com', email_verified: false });
const staff = (companyId: string) =>
  env.authenticatedContext(`partner_${companyId}`, {
    partnerCompanyId: companyId,
    partnerRole: 'master',
  });
const employee = (companyId: string, employeeId: string) =>
  env.authenticatedContext(`emp_${companyId}_${employeeId}`, {
    partnerCompanyId: companyId,
    partnerRole: 'driver',
    employeeId,
  });
/** 손님 화면의 익명 로그인 */
const guest = () => env.authenticatedContext('anonymous_guest');
const nobody = () => env.unauthenticatedContext();

const open = (ctx: RulesTestContext, path: string) => ctx.storage().ref(path).getDownloadURL();
const list = (ctx: RulesTestContext, path: string) => ctx.storage().ref(path).listAll();
const upload = (ctx: RulesTestContext, path: string, contentType = 'image/jpeg') =>
  ctx
    .storage()
    .ref(path)
    .put(IMAGE, { contentType })
    .then(() => undefined);

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
    storage: { rules: readFileSync('storage.rules', 'utf8') },
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.doc('companies/alpha').set({ id: 'alpha', name: '알파주차', valetFeeT1: 0 });
    await db.doc('companies/beta').set({ id: 'beta', name: '베타주차' });
    await db
      .doc('companies/alpha_sub')
      .set({ id: 'alpha_sub', name: '알파 2호점', parentCompanyId: 'alpha' });
    await db.doc('passwordAttemptLimits/reservation_pin_abc').set({ fails: 1 });
    // 직원 e_a 만 남아 있고 e_b 는 지워진 업체
    await db.doc('companies/gamma').set({ id: 'gamma', name: '감마주차', employeeIds: ['e_a'] });
    await db.doc('reservations/g1').set({ companyId: 'gamma', status: 'pending' });
    await ctx.storage().ref(GAMMA_PHOTO).put(IMAGE, { contentType: 'image/jpeg' });
    for (const path of [
      ...ORIGINALS,
      ...PUBLIC_COPIES,
      CONTRACT_IN_PUBLIC,
      SUB_COMPANY_ORIGINAL,
      PARKING_PHOTO,
    ]) {
      await ctx.storage().ref(path).put(IMAGE, { contentType: 'image/jpeg' });
    }
  });
});

after(async () => {
  await env.cleanup();
});

test('서류 원본은 본사와 해당 업체 직원만 연다', async () => {
  for (const path of ORIGINALS) {
    await assertSucceeds(open(hq(), path));
    await assertSucceeds(open(staff('alpha'), path));
    await assertFails(open(staff('beta'), path));
    await assertFails(open(guest(), path));
    await assertFails(open(nobody(), path));
  }
});

test('하위 업체의 원본은 대표 업체 직원도 연다', async () => {
  await assertSucceeds(open(staff('alpha'), SUB_COMPANY_ORIGINAL));
  await assertSucceeds(open(staff('alpha_sub'), SUB_COMPANY_ORIGINAL));
  await assertFails(open(staff('beta'), SUB_COMPANY_ORIGINAL));
});

test('서류 폴더 목록은 아무도 못 본다', async () => {
  const folders = [
    'companies/alpha/documents',
    'companies/alpha/insurance',
    'companyDocuments/alpha',
    'companyDocuments/alpha/incoming',
    'companyPublicDocs/alpha',
    'companyPublicDocs/alpha/business_registration',
    'companyPublicDocs/alpha/insurance',
  ];
  for (const folder of folders) {
    await assertFails(list(hq(), folder));
    await assertFails(list(staff('alpha'), folder));
    await assertFails(list(guest(), folder));
    await assertFails(list(nobody(), folder));
  }
});

test('가린 사본은 누구나 주소로 열 수 있고, 계약서 폴더는 열리지 않는다', async () => {
  for (const path of PUBLIC_COPIES) {
    await assertSucceeds(open(nobody(), path));
    await assertSucceeds(open(guest(), path));
    await assertSucceeds(open(staff('beta'), path));
  }
  await assertFails(open(nobody(), CONTRACT_IN_PUBLIC));
  await assertFails(open(staff('alpha'), CONTRACT_IN_PUBLIC));
  await assertFails(open(hq(), CONTRACT_IN_PUBLIC));
});

test('가린 사본 경로에는 본사만 사업자등록증·보험증권을 올린다', async () => {
  const target = 'companyPublicDocs/alpha/insurance/new_copy.jpg';
  await assertFails(upload(nobody(), target));
  await assertFails(upload(guest(), target));
  await assertFails(upload(staff('alpha'), target));
  await assertSucceeds(upload(hq(), target));
  await assertSucceeds(
    upload(hq(), 'companyPublicDocs/alpha/business_registration/new_copy.pdf', 'application/pdf')
  );
  await assertFails(upload(hq(), 'companyPublicDocs/alpha/parking_contract/new_copy.jpg'));
  await assertFails(upload(hq(), 'companyPublicDocs/alpha/insurance/new_copy.txt', 'text/plain'));
});

test('원본 올리기는 본사와 해당 업체만 한다', async () => {
  await assertSucceeds(upload(staff('alpha'), 'companyDocuments/alpha/incoming/2_0.jpg'));
  await assertSucceeds(
    upload(staff('alpha'), 'companyDocuments/alpha/incoming/2_1.pdf', 'application/pdf')
  );
  await assertSucceeds(upload(hq(), 'companyDocuments/alpha/incoming/2_2.jpg'));
  await assertFails(upload(staff('beta'), 'companyDocuments/alpha/incoming/2_3.jpg'));
  await assertFails(upload(guest(), 'companyDocuments/alpha/incoming/2_4.jpg'));
  await assertFails(upload(nobody(), 'companyDocuments/alpha/incoming/2_5.jpg'));
});

test('주차장 사진은 예전처럼 공개이고 해당 업체가 올린다', async () => {
  await assertSucceeds(open(nobody(), PARKING_PHOTO));
  await assertSucceeds(list(nobody(), 'companies/alpha/parking'));
  await assertSucceeds(upload(staff('alpha'), 'companies/alpha/parking/2_0.jpg'));
  await assertFails(upload(staff('beta'), 'companies/alpha/parking/2_1.jpg'));
  await assertFails(upload(guest(), 'companies/alpha/parking/2_2.jpg'));
});

test('밋앤그릿 요금을 넣은 업체 설정 저장이 허용된다', async () => {
  const save = (ctx: RulesTestContext, extra: Record<string, unknown> = {}) =>
    ctx
      .firestore()
      .doc('companies/alpha')
      .update({
        parkingProducts: [{ id: 'meet_greet', enabled: true }],
        valetFeeT1: 0,
        meetGreetFeeT1: 20000,
        meetGreetFeeT2: 25000,
        updatedAt: '2026-12-10T00:00:00.000Z',
        ...extra,
      });
  await assertSucceeds(save(staff('alpha')));
  await assertSucceeds(save(hq(), { meetGreetFeeT1: 30000 }));
  await assertFails(save(staff('beta')));
  await assertFails(save(guest()));
  await assertFails(save(nobody()));
  // 허용 목록에 없는 필드는 여전히 막힌다
  await assertFails(save(staff('alpha'), { commissionRate: 0 }));
  await assertFails(save(staff('alpha'), { status: 'active' }));
});

test('기사는 업체 요금·영업·마감을 못 바꾸고, 대표·직원 관리자는 바꾼다', async () => {
  const set = (ctx: RulesTestContext, data: Record<string, unknown>) =>
    ctx.firestore().doc('companies/alpha').update(data);
  const adminEmployee = env.authenticatedContext('emp_alpha_e_admin', {
    partnerCompanyId: 'alpha',
    partnerRole: 'admin',
    employeeId: 'e_admin',
  });
  const oldToken = env.authenticatedContext('partner_alpha_old', { partnerCompanyId: 'alpha' });
  await assertFails(set(employee('alpha', 'e_old'), { isOpen: false }));
  await assertFails(set(employee('alpha', 'e_old'), { base_price: 1000 }));
  await assertFails(set(employee('alpha', 'e_old'), { blockedDates: ['2026-12-31'] }));
  await assertSucceeds(set(adminEmployee, { isOpen: false }));
  await assertSucceeds(set(staff('alpha'), { base_price: 30000 }));
  await assertSucceeds(set(hq(), { blockedDates: ['2026-12-31'] }));
  // 역할 기록이 없는 예전 로그인은 지금처럼 통과
  await assertSucceeds(set(oldToken, { isOpen: true }));
});

test('잠금 기록은 클라이언트에서 읽거나 쓸 수 없다', async () => {
  const path = 'passwordAttemptLimits/reservation_pin_abc';
  for (const ctx of [hq(), staff('alpha'), guest(), nobody()]) {
    await assertFails(ctx.firestore().doc(path).get());
    await assertFails(ctx.firestore().doc(path).set({ fails: 0 }));
    await assertFails(ctx.firestore().doc(path).delete());
  }
});

test('지운 직원은 남은 토큰으로도 예약·차량 사진·서류를 못 연다', async () => {
  const removed = employee('gamma', 'e_b');
  const listed = employee('gamma', 'e_a');
  const reservations = (ctx: RulesTestContext) =>
    ctx.firestore().collection('reservations').where('companyId', '==', 'gamma').get();

  await assertFails(reservations(removed));
  await assertFails(removed.firestore().doc('reservations/g1').get());
  await assertFails(open(removed, GAMMA_PHOTO));
  await assertFails(upload(removed, 'reservations/gamma/g1/images/new.jpg'));

  await assertSucceeds(reservations(listed));
  await assertSucceeds(open(listed, GAMMA_PHOTO));
  await assertSucceeds(open(staff('gamma'), GAMMA_PHOTO));
  // employeeIds 가 아직 없는 예전 업체 문서는 직원 토큰을 그대로 받는다
  await assertSucceeds(open(employee('alpha', 'e_old'), ORIGINALS[0]));
});

test('본사 주소라도 이메일 인증을 안 했으면 본사 권한이 없다', async () => {
  await assertFails(open(hqUnverified(), ORIGINALS[0]));
  await assertFails(hqUnverified().firestore().doc('companyHqPrivate/alpha').get());
  await assertSucceeds(hq().firestore().doc('companyHqPrivate/alpha').get());
});

test('제휴 공개 문서에는 전화·메모를 못 넣고, 본사 전용 문서는 본사만 읽는다', async () => {
  const base = {
    code: 'tester',
    name: '테스트 제휴',
    status: 'active',
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    marketingBudgetWon: 10000,
    customerDiscountWon: 5000,
    referrerCreditWon: 5000,
  };
  await assertFails(hq().firestore().doc('affiliates/tester').set({ ...base, phone: '010-0000-0000' }));
  await assertSucceeds(hq().firestore().doc('affiliates/tester').set(base));
  await assertSucceeds(nobody().firestore().doc('affiliates/tester').get());

  const priv = { phone: '010-0000-0000', memo: '본사 메모', updatedAt: base.updatedAt };
  await assertSucceeds(hq().firestore().doc('affiliatePrivate/tester').set(priv));
  await assertFails(hq().firestore().doc('affiliatePrivate/tester').set({ ...priv, budget: 1 }));
  await assertFails(nobody().firestore().doc('affiliatePrivate/tester').get());
  await assertFails(guest().firestore().doc('affiliatePrivate/tester').get());
  await assertFails(staff('alpha').firestore().doc('affiliatePrivate/tester').get());
  await assertFails(hqUnverified().firestore().doc('affiliatePrivate/tester').get());
  await assertSucceeds(hq().firestore().doc('affiliatePrivate/tester').get());
});
