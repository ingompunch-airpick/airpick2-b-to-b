/** 실행: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Company } from '../types';
import {
  buildRegisterPrefill,
  onboardingSettlementMemo,
  planOnboardingFill,
  suggestOnboardingCompany,
  type PartnerOnboarding,
} from './partnerOnboarding';

const NOW = '2026-12-02T06:00:00.000Z';

function ob(over: Partial<PartnerOnboarding> = {}): PartnerOnboarding {
  return {
    id: 'GP-ABC1234',
    contract: {
      cName: '주식회사 와와발렛',
      cCeo: '홍길동',
      cTel: '010-1234-5678',
      cAddr: '인천 중구 공항로 1',
      cEmail: 'wawa@example.com',
      cBizNo: '123-45-67890',
      cMailNo: '해당 없음',
      airport: '인천국제공항',
      fee: '이용요금의 19.5% (부가세 포함)',
      tier: '1차 (2027년 3월 31일까지 입점)',
      joinFee: '3,000,000원',
      joinFeeNote: '면제 (1차 입점)',
      period: '2027년 12월 31일까지',
      agreedAt: '2026-12-02 14:10',
    },
    items: [
      { sec: '기본 정보', k: 'mgrName', l: '담당자 이름', v: '김담당' },
      { sec: '기본 정보', k: 'mgrTel', l: '담당자 연락처', v: '010-9999-0000' },
      { sec: '맡길 때', k: 'meetT1', l: '만나는 장소 (1터미널)', v: '3층 6번 출구' },
      { sec: '맡길 때', k: 'meetT2', l: '만나는 장소 (2터미널)', v: '' },
      { sec: '보험', k: 'insProvider', l: '보험사', v: 'DB손해보험' },
      { sec: '보험', k: 'insProduct', l: '상품명', v: '자동차취급업자종합보험' },
      { sec: '보험', k: 'insLimit', l: '보상 한도', v: '대인 무한 · 대물 2억 · 자차 1억' },
      { sec: '운영', k: 'hours', l: '운영 시간', v: '24시간', c: '24시간' },
    ],
    lots: [
      { type: 'indoor', name: '', address: '인천 중구 운서동 1', minutes: '7' },
      { type: 'outdoor', name: '야외A', address: '인천 중구 운서동 2', minutes: '10' },
    ],
    status: 'new',
    changedAfterApply: false,
    appliedCompanyId: '',
    appliedMode: '',
    appliedAtMs: 0,
    submittedAtMs: 1,
    updatedAtMs: 1,
    hqNote: '',
    ...over,
  };
}

function company(over: Partial<Company> = {}): Company {
  return {
    id: 'wawa',
    name: '와와발렛',
    is_indoor: true,
    supports_indoor: true,
    supports_outdoor: true,
    base_price: 0,
    extra_day_price: 0,
    base_days: 1,
    rating: 0,
    reviews_count: 0,
    features: [],
    image_url: '',
    terminals: ['T1', 'T2'],
    ...over,
  };
}

test('새 업체 등록 — 계약·기준표 값으로 등록 화면을 채운다', () => {
  const p = buildRegisterPrefill(ob(), { 0: { lat: 37.1, lng: 126.4 } }, NOW);
  assert.equal(p.name, '주식회사 와와발렛');
  assert.equal(p.representative, '홍길동');
  assert.equal(p.phone, '010-1234-5678');
  assert.equal(p.profile.airport, 'ICN');
  assert.equal(p.profile.facilityType, 'mixed');
  assert.deepEqual(
    p.profile.parkingLots.map((l) => [l.type, l.name, l.parkingAddress, l.lat]),
    [
      ['indoor', '실내1', '인천 중구 운서동 1', '37.1'],
      ['outdoor', '야외A', '인천 중구 운서동 2', ''],
    ]
  );
  assert.equal(p.profile.insuranceEnrolled, true);
  assert.equal(p.profile.insuranceProvider, 'DB손해보험');
  assert.equal(p.extras.pickupLocation, '1터미널: 3층 6번 출구');
  assert.equal(p.extras.businessRegistration?.number, '123-45-67890');
  // 담당자(기본 정보)와 빈 답은 공개 기준표에 넣지 않는다
  assert.deepEqual(
    p.extras.serviceStandard.items.map((i) => i.k),
    ['meetT1', 'insProvider', 'insProduct', 'insLimit', 'hours']
  );
  assert.match(p.memo, /^입점 계약 GP-ABC1234 · 2026-12-02 동의 · 수수료 이용요금의 19\.5%/);
  assert.match(p.memo, /입점비 3,000,000원 \(면제 \(1차 입점\)\)/);
});

test('기존 업체 — 빈 칸만 채우고 적힌 값은 그대로', () => {
  const plan = planOnboardingFill(
    company({
      phone: '032-000-0000',
      representative: '',
      pickupLocation: '',
      businessRegistration: { name: '와와', number: '123-45-67890' },
      insurance: { enrolled: true, provider: '현대해상' },
      parkingLots: [{ id: 'a', type: 'indoor', name: '실내1', parkingAddress: '기존 주소' }],
      facilityType: 'indoor',
    }),
    ob(),
    {},
    NOW
  );
  assert.equal(plan.patch.phone, undefined);
  assert.equal(plan.patch.representative, '홍길동');
  assert.equal(plan.patch.pickupLocation, '1터미널: 3층 6번 출구');
  const br = plan.patch.businessRegistration as Record<string, string>;
  assert.equal(br.name, '와와');
  assert.equal(br.number, '123-45-67890');
  assert.equal(br.email, 'wawa@example.com');
  const ins = plan.patch.insurance as Record<string, unknown>;
  assert.equal(ins.provider, '현대해상');
  assert.equal(ins.productName, '자동차취급업자종합보험');
  assert.equal(plan.patch.parkingLots, undefined);
  assert.equal(plan.patch.facilityType, undefined);
  assert.ok(plan.patch.serviceStandard);
  assert.ok(plan.items.some((i) => i.label === '서비스 기준표'));
});

test('기존 업체 — 주차장이 하나도 없으면 기준표 주차장으로 채운다', () => {
  const plan = planOnboardingFill(company(), ob(), { 1: { lat: 37.2, lng: 126.5 } }, NOW);
  const lots = plan.patch.parkingLots as Array<Record<string, unknown>>;
  assert.equal(lots.length, 2);
  assert.equal(plan.patch.indoorParkingAddress, '인천 중구 운서동 1');
  assert.equal(plan.patch.outdoorParkingLat, 37.2);
  assert.equal(plan.patch.facilityType, 'mixed');
  assert.equal((plan.patch.insurance as Record<string, unknown>).enrolled, true);
});

test('같은 업체 추천 — 사업자번호, 연락처, 이름 순', () => {
  const list = [
    company({ id: 'airpick', name: '에어픽' }),
    company({ id: 'hi', name: '안녕주차', phone: '010-1234-5678' }),
    company({ id: 'wawa', name: '와와발렛' }),
  ];
  assert.equal(suggestOnboardingCompany(list, ob()), 'hi');
  assert.equal(
    suggestOnboardingCompany(list, ob({ contract: { cName: '(주)와와 발렛', cTel: '' } })),
    'wawa'
  );
  assert.equal(
    suggestOnboardingCompany(
      [...list, company({ id: 'season', name: '시즌', businessRegistration: { number: '1234567890' } })],
      ob()
    ),
    'season'
  );
  assert.equal(suggestOnboardingCompany(list, ob({ contract: { cName: '새업체' } })), '');
});

test('정산 메모 — 비어 있는 조건은 빼고 한 줄로', () => {
  assert.equal(onboardingSettlementMemo('GP-1', { fee: '19.5%' }), '입점 계약 GP-1 · 수수료 19.5%');
});

test('호스팅 — 1곳당 요금 × 홈페이지 수', async () => {
  const { onboardingHosting } = await import('./partnerOnboarding');
  assert.equal(onboardingHosting({ hosting: '월 50,000원' }), '월 50,000원');
  assert.equal(onboardingHosting({ hosting: '월 50,000원', hostingCount: '3' }), '월 50,000원 × 3곳 = 월 150,000원');
  assert.equal(onboardingHosting({ hosting: '월 50,000원', hostingCount: '0' }), '사용 안 함');
});
