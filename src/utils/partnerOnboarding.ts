import type {
  Company,
  CompanyBusinessRegistration,
  CompanyInsurance,
  CompanyParkingLot,
  CompanyServiceStandard,
  ServiceStandardItem,
} from '../types';
import {
  DEFAULT_PARTNER_PROFILE,
  listCompanyParkingLots,
  type FacilityType,
  type PartnerParkingLotForm,
  type PartnerProfileInput,
} from './companyProfile';

/**
 * 입점 계약 링크(contract 레포 partner.html)에서 업체가 동의 후 작성한 「업체 서비스 기준표」.
 * 서버(submitPartnerStandard)가 계약 동의를 확인하고 partnerOnboarding/{계약번호}에 저장한다.
 * 이 파일은 그 값을 업체 등록 화면·기존 업체 빈 칸 채우기로 옮기는 규칙만 둔다.
 */

/** 기준표 한 줄 (업체 문서 serviceStandard 와 같은 모양) */
export type OnboardingItem = ServiceStandardItem;
export type { CompanyServiceStandard };

export interface OnboardingLot {
  type: 'indoor' | 'outdoor';
  name: string;
  address: string;
  minutes: string;
}

/** 계약 링크에 저장된 계약 내용 (서버가 계약 링크에서 직접 읽어 온 값) */
export interface OnboardingContract {
  cName?: string;
  cCeo?: string;
  cTel?: string;
  cAddr?: string;
  cEmail?: string;
  cBizNo?: string;
  cMailNo?: string;
  cManage?: string;
  cAi?: string;
  airport?: string;
  fee?: string;
  tier?: string;
  joinFee?: string;
  joinFeeNote?: string;
  deposit?: string;
  depositNote?: string;
  appFee?: string;
  appFeeNote?: string;
  hosting?: string;
  /** 홈페이지 수 — '0'이면 사용 안 함, 없으면 1곳 */
  hostingCount?: string;
  hostingNote?: string;
  period?: string;
  agreedAt?: string;
}

export type OnboardingStatus = 'new' | 'applied' | 'hold';

export interface PartnerOnboarding {
  /** 계약번호 */
  id: string;
  contract: OnboardingContract;
  items: OnboardingItem[];
  lots: OnboardingLot[];
  status: OnboardingStatus;
  /** 반영한 뒤 업체가 기준표를 다시 고침 */
  changedAfterApply: boolean;
  appliedCompanyId: string;
  appliedMode: '' | 'create' | 'fill';
  appliedAtMs: number;
  submittedAtMs: number;
  updatedAtMs: number;
  hqNote: string;
}

/** 손님·AI에 쓰지 않는 칸 (담당자 이름·연락처) */
export const ONBOARDING_PRIVATE_SECTION = '기본 정보';

export function onboardingValue(ob: Pick<PartnerOnboarding, 'items'>, key: string): string {
  return String(ob.items.find((i) => i.k === key)?.v || '').trim();
}

export function onboardingChoice(ob: Pick<PartnerOnboarding, 'items'>, key: string): string {
  const hit = ob.items.find((i) => i.k === key);
  return String(hit?.c || hit?.v || '').trim();
}

export function onboardingAirport(contract: OnboardingContract): 'ICN' | 'GMP' {
  return /김포|GMP/i.test(String(contract.airport || '')) ? 'GMP' : 'ICN';
}

export function onboardingFacilityType(lots: OnboardingLot[]): FacilityType | null {
  const indoor = lots.some((l) => l.type === 'indoor');
  const outdoor = lots.some((l) => l.type === 'outdoor');
  if (indoor && outdoor) return 'mixed';
  if (indoor) return 'indoor';
  if (outdoor) return 'outdoor';
  return null;
}

/** 이름이 비면 실내1·실외1 … 순서로 붙인다 (등록 화면 규칙과 같게 「실외」) */
export function onboardingParkingLotForms(
  lots: OnboardingLot[],
  coords: Record<number, { lat: number; lng: number }> = {}
): PartnerParkingLotForm[] {
  const counters = { indoor: 0, outdoor: 0 };
  const used = new Set<string>();
  // coords 는 원래 순서(lots 배열 번호) 기준
  return lots
    .map((l, idx) => ({ l, idx }))
    .filter(({ l }) => l.address.trim() || l.name.trim())
    .map(({ l, idx }) => {
      counters[l.type] += 1;
      let name = l.name.trim();
      if (!name || used.has(name)) {
        const prefix = l.type === 'indoor' ? '실내' : '실외';
        let n = counters[l.type];
        while (used.has(`${prefix}${n}`)) n += 1;
        name = `${prefix}${n}`;
      }
      used.add(name);
      const c = coords[idx];
      return {
        id: `lot_onb_${idx + 1}`,
        type: l.type,
        name,
        parkingAddress: l.address.trim(),
        lat: c ? String(c.lat) : '',
        lng: c ? String(c.lng) : '',
      };
    });
}

/** 만나는 장소 → 픽업지 안내 한 줄 */
export function onboardingPickupLocation(ob: Pick<PartnerOnboarding, 'items'>): string {
  const t1 = onboardingValue(ob, 'meetT1');
  const t2 = onboardingValue(ob, 'meetT2');
  return [t1 ? `1터미널: ${t1}` : '', t2 ? `2터미널: ${t2}` : ''].filter(Boolean).join(' / ');
}

export function onboardingInsurance(ob: Pick<PartnerOnboarding, 'items'>): {
  provider: string;
  productName: string;
  coverageLimitText: string;
} {
  return {
    provider: onboardingValue(ob, 'insProvider'),
    productName: onboardingValue(ob, 'insProduct'),
    coverageLimitText: onboardingValue(ob, 'insLimit'),
  };
}

export function onboardingBusinessRegistration(contract: OnboardingContract): CompanyBusinessRegistration {
  const out: CompanyBusinessRegistration = {};
  const set = (k: keyof CompanyBusinessRegistration, v?: string) => {
    const s = String(v || '').trim();
    if (s) out[k] = s;
  };
  set('name', contract.cName);
  set('number', contract.cBizNo);
  set('representative', contract.cCeo);
  set('address', contract.cAddr);
  set('email', contract.cEmail);
  set('mailOrderNumber', contract.cMailNo);
  return out;
}

/** 호스팅 — 1곳당 요금 × 홈페이지 수 (계약 페이지 표시와 같게) */
export function onboardingHosting(contract: OnboardingContract): string {
  const per = String(contract.hosting || '').trim();
  const raw = String(contract.hostingCount ?? '').trim();
  const n = raw === '' ? 1 : parseInt(raw, 10);
  if (n === 0) return '사용 안 함';
  if (!per) return '';
  if (!(n > 1)) return per;
  const won = parseInt(per.replace(/[^0-9]/g, ''), 10);
  const total = won > 0 ? ` = ${per.replace(/[0-9][0-9,]*/, (won * n).toLocaleString('ko-KR'))}` : '';
  return `${per} × ${n}곳${total}`;
}

/** 정산 메모 — 계약 조건 한 줄 (업체 비밀번호와 같은 비공개 계정 문서에 저장) */
export function onboardingSettlementMemo(id: string, contract: OnboardingContract): string {
  const withNote = (v?: string, note?: string) => {
    const a = String(v || '').trim();
    const b = String(note || '').trim();
    if (!a && !b) return '';
    return b ? `${a || '-'} (${b})` : a;
  };
  const agreed = String(contract.agreedAt || '').slice(0, 10);
  const parts = [
    `입점 계약 ${id}${agreed ? ` · ${agreed} 동의` : ''}`,
    contract.fee ? `수수료 ${contract.fee}` : '',
    contract.tier ? `차수 ${contract.tier}` : '',
    withNote(contract.joinFee, contract.joinFeeNote) ? `입점비 ${withNote(contract.joinFee, contract.joinFeeNote)}` : '',
    withNote(contract.deposit, contract.depositNote) ? `보증금 ${withNote(contract.deposit, contract.depositNote)}` : '',
    withNote(contract.appFee, contract.appFeeNote) ? `앱 ${withNote(contract.appFee, contract.appFeeNote)}` : '',
    onboardingHosting(contract) ? `호스팅 ${withNote(onboardingHosting(contract), contract.hostingNote)}` : '',
    contract.period ? `기간 ${contract.period}` : '',
    contract.cManage ? `운영 ${contract.cManage}` : '',
    contract.cAi ? `AI 예약 연결 ${contract.cAi}` : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

/** companies/{id}.serviceStandard — 공개 문서라 담당자·계약번호는 넣지 않는다 */
export function onboardingServiceStandard(
  ob: Pick<PartnerOnboarding, 'items'>,
  nowIso = new Date().toISOString()
): CompanyServiceStandard {
  return {
    items: ob.items
      .filter((i) => i.sec !== ONBOARDING_PRIVATE_SECTION && String(i.v || '').trim())
      .map((i) => ({ sec: i.sec, k: i.k, l: i.l, v: String(i.v).trim(), ...(i.c ? { c: i.c } : {}) })),
    updatedAt: nowIso,
  };
}

export interface RegisterPrefill {
  onboardingId: string;
  name: string;
  representative: string;
  phone: string;
  memo: string;
  profile: PartnerProfileInput;
  /** 등록 화면에 칸이 없는 값 — 저장할 때 업체 문서에 같이 넣는다 */
  extras: {
    businessRegistration?: CompanyBusinessRegistration;
    pickupLocation?: string;
    serviceStandard: CompanyServiceStandard;
  };
}

/** 「새 업체로 등록」 — 등록 화면에 미리 채울 값 */
export function buildRegisterPrefill(
  ob: PartnerOnboarding,
  coords: Record<number, { lat: number; lng: number }> = {},
  nowIso = new Date().toISOString()
): RegisterPrefill {
  const c = ob.contract;
  const lots = onboardingParkingLotForms(ob.lots, coords);
  const facilityType = onboardingFacilityType(ob.lots) || DEFAULT_PARTNER_PROFILE.facilityType;
  const ins = onboardingInsurance(ob);
  const pickup = onboardingPickupLocation(ob);
  const br = onboardingBusinessRegistration(c);
  return {
    onboardingId: ob.id,
    name: String(c.cName || '').trim(),
    representative: String(c.cCeo || '').trim(),
    phone: String(c.cTel || '').trim(),
    memo: onboardingSettlementMemo(ob.id, c),
    profile: {
      ...DEFAULT_PARTNER_PROFILE,
      airport: onboardingAirport(c),
      facilityType,
      parkingLots: lots,
      imageUrls: [],
      insuranceEnrolled: !!ins.provider,
      insuranceProvider: ins.provider,
      insuranceProductName: ins.productName,
      insuranceCoverageLimitText: ins.coverageLimitText,
    },
    extras: {
      ...(Object.keys(br).length ? { businessRegistration: br } : {}),
      ...(pickup ? { pickupLocation: pickup } : {}),
      serviceStandard: onboardingServiceStandard(ob, nowIso),
    },
  };
}

export interface FillPlanItem {
  label: string;
  value: string;
}

export interface FillPlan {
  patch: Record<string, unknown>;
  items: FillPlanItem[];
}

const blank = (v: unknown) => !String(v ?? '').trim();

/**
 * 기존 업체 — 비어 있는 칸만 채운다. 이미 적힌 값은 건드리지 않는다.
 * 서비스 기준표(serviceStandard)는 업체가 낸 최신 내용으로 늘 새로 저장한다.
 */
export function planOnboardingFill(
  company: Company,
  ob: PartnerOnboarding,
  coords: Record<number, { lat: number; lng: number }> = {},
  nowIso = new Date().toISOString()
): FillPlan {
  const patch: Record<string, unknown> = {};
  const items: FillPlanItem[] = [];
  const c = ob.contract;

  if (blank(company.representative) && !blank(c.cCeo)) {
    patch.representative = String(c.cCeo).trim();
    items.push({ label: '대표자', value: patch.representative as string });
  }
  if (blank(company.phone) && !blank(c.cTel)) {
    patch.phone = String(c.cTel).trim();
    items.push({ label: '연락처', value: patch.phone as string });
  }

  const pickup = onboardingPickupLocation(ob);
  if (blank(company.pickupLocation) && pickup) {
    patch.pickupLocation = pickup;
    items.push({ label: '만나는 장소', value: pickup });
  }

  const br = onboardingBusinessRegistration(c);
  const curBr = (company.businessRegistration || {}) as CompanyBusinessRegistration;
  const brLabels: Record<keyof CompanyBusinessRegistration, string> = {
    name: '상호',
    number: '사업자등록번호',
    representative: '대표자(사업자)',
    address: '사업장 주소',
    email: '이메일',
    mailOrderNumber: '통신판매업 신고번호',
    updatedAt: '',
  };
  const brAdd: CompanyBusinessRegistration = {};
  for (const key of Object.keys(br) as (keyof CompanyBusinessRegistration)[]) {
    if (key === 'updatedAt') continue;
    if (blank(curBr[key]) && !blank(br[key])) {
      brAdd[key] = br[key];
      items.push({ label: brLabels[key], value: String(br[key]) });
    }
  }
  if (Object.keys(brAdd).length) {
    patch.businessRegistration = { ...curBr, ...brAdd, updatedAt: nowIso };
  }

  const ins = onboardingInsurance(ob);
  const curIns = company.insurance as CompanyInsurance | undefined;
  if (!curIns) {
    if (ins.provider) {
      patch.insurance = {
        enrolled: true,
        provider: ins.provider,
        ...(ins.productName ? { productName: ins.productName } : {}),
        ...(ins.coverageLimitText ? { coverageLimitText: ins.coverageLimitText } : {}),
        updatedAt: nowIso,
      } satisfies CompanyInsurance;
      items.push({ label: '보험사', value: ins.provider });
      if (ins.productName) items.push({ label: '보험 종류', value: ins.productName });
      if (ins.coverageLimitText) items.push({ label: '보상 한도', value: ins.coverageLimitText });
    }
  } else {
    const insAdd: Partial<CompanyInsurance> = {};
    if (blank(curIns.provider) && ins.provider) insAdd.provider = ins.provider;
    if (blank(curIns.productName) && ins.productName) insAdd.productName = ins.productName;
    if (blank(curIns.coverageLimitText) && curIns.coverageLimitWon == null && ins.coverageLimitText) {
      insAdd.coverageLimitText = ins.coverageLimitText;
    }
    if (Object.keys(insAdd).length) {
      patch.insurance = { ...curIns, ...insAdd, updatedAt: nowIso };
      if (insAdd.provider) items.push({ label: '보험사', value: insAdd.provider });
      if (insAdd.productName) items.push({ label: '보험 종류', value: insAdd.productName });
      if (insAdd.coverageLimitText) items.push({ label: '보상 한도', value: insAdd.coverageLimitText });
    }
  }

  // 주차장 — 하나도 없을 때만 (있으면 업체가 정리해 둔 목록을 지키려고 손대지 않는다)
  if (listCompanyParkingLots(company).length === 0) {
    const forms = onboardingParkingLotForms(ob.lots, coords);
    if (forms.length) {
      const lots: CompanyParkingLot[] = forms.map((f) => ({
        id: f.id,
        type: f.type,
        name: f.name,
        parkingAddress: f.parkingAddress,
        ...(f.lat ? { lat: Number(f.lat) } : {}),
        ...(f.lng ? { lng: Number(f.lng) } : {}),
      }));
      patch.parkingLots = lots;
      const indoor = lots.find((l) => l.type === 'indoor');
      const outdoor = lots.find((l) => l.type === 'outdoor');
      if (indoor && blank(company.indoorParkingAddress)) {
        patch.indoorParkingAddress = indoor.parkingAddress;
        if (indoor.lat != null) patch.indoorParkingLat = indoor.lat;
        if (indoor.lng != null) patch.indoorParkingLng = indoor.lng;
      }
      if (outdoor && blank(company.outdoorParkingAddress)) {
        patch.outdoorParkingAddress = outdoor.parkingAddress;
        if (outdoor.lat != null) patch.outdoorParkingLat = outdoor.lat;
        if (outdoor.lng != null) patch.outdoorParkingLng = outdoor.lng;
      }
      items.push({
        label: '주차장',
        value: lots.map((l) => `${l.name} ${l.parkingAddress}`.trim()).join(' / '),
      });
    }
  }
  if (!company.facilityType) {
    const ft = onboardingFacilityType(ob.lots);
    if (ft) {
      patch.facilityType = ft;
      items.push({ label: '보관 형태', value: ft === 'mixed' ? '실내+야외' : ft === 'indoor' ? '실내' : '야외' });
    }
  }

  const std = onboardingServiceStandard(ob, nowIso);
  if (std.items.length) {
    patch.serviceStandard = std;
    items.push({ label: '서비스 기준표', value: `${std.items.length}개 항목 (최신 내용으로 저장)` });
  }

  return { patch, items };
}

function normName(s: unknown): string {
  return String(s || '')
    .replace(/\(주\)|주식회사|㈜/g, '')
    .replace(/[\s·.\-_()]/g, '')
    .toLowerCase();
}

const digits = (s: unknown) => String(s || '').replace(/\D/g, '');

/** 이미 입점한 업체 중 같은 곳 추천 — 사업자번호 > 연락처 > 이름 */
export function suggestOnboardingCompany(
  companies: Company[],
  ob: Pick<PartnerOnboarding, 'contract'>
): string {
  const c = ob.contract;
  const biz = digits(c.cBizNo);
  const tel = digits(c.cTel);
  const name = normName(c.cName);
  const pool = companies.filter((co) => co.id !== 'airpick' && !co.parentCompanyId);
  if (biz.length >= 10) {
    const hit = pool.find((co) => digits(co.businessRegistration?.number) === biz);
    if (hit) return hit.id;
  }
  if (tel.length >= 9) {
    const hit = pool.find((co) => digits(co.phone) === tel);
    if (hit) return hit.id;
  }
  if (name.length >= 2) {
    const hit = pool.find((co) => {
      const a = normName(co.name);
      const b = normName(co.businessRegistration?.name);
      return (
        (a && (a.includes(name) || name.includes(a))) || (b && (b.includes(name) || name.includes(b)))
      );
    });
    if (hit) return hit.id;
  }
  return '';
}
