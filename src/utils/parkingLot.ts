import type { Company, CompanyParkingLot, Reservation } from '../types';
import { listCompanyParkingLots } from './companyProfile';
import { isNotYetAdmitted } from './reservationStatus';

/**
 * 현장·배차표용 주차장 표기.
 * parkingLotId → lot 이름 우선. 구역(B-12)만 있으면 lot명 · 구역.
 */
export function formatParkingLotLabel(
  res: {
    parkingLotId?: string | null;
    parkingSpace?: string | null;
    isIndoor?: boolean | null;
  },
  lots: CompanyParkingLot[] = []
): string {
  const lot = findParkingLot(lots, res.parkingLotId);
  const space = String(res.parkingSpace || '').trim();
  const zone = space && !isGenericParkingSpaceLabel(space) ? space : '';

  if (lot?.name) {
    if (zone && zone !== lot.name) return `${lot.name} · ${zone}`;
    return lot.name;
  }

  if (zone) return zone;
  if (res.isIndoor === false) return '야외';
  if (res.isIndoor === true) return '실내';
  return '미배정';
}

const GENERIC_LOT_NAME = /^(실내|실외|야외)\s*\d*$/;
const TYPED_LOT_NAME = /^(실내|실외|야외)/;

/**
 * 손님에게 보일 주차장 이름 (서버 functions/src/reservations/companyPlaces.ts 와 같은 규칙).
 * 「실내1」→「실내」, 「수린나」→「실내(수린나)」, 「실내(A)」→ 그대로.
 */
export function lotDisplayName(lot: Pick<CompanyParkingLot, 'type' | 'name'>): string {
  const typeWord = lot.type === 'outdoor' ? '야외' : '실내';
  const name = String(lot.name || '').trim();
  if (!name || GENERIC_LOT_NAME.test(name)) return typeWord;
  if (TYPED_LOT_NAME.test(name)) return name;
  return `${typeWord}(${name})`;
}

/** 구역명에서 요금/시설 타입 추정 (실내* → indoor) */
export function inferLotFacilityType(
  lotLabel: string
): 'indoor' | 'outdoor' | null {
  const s = lotLabel.trim();
  if (!s || s === '미배정') return null;
  if (/^실외|야외|outdoor/i.test(s)) return 'outdoor';
  if (/^실내|indoor/i.test(s)) return 'indoor';
  return null;
}

export function isGenericParkingSpaceLabel(space: string): boolean {
  const s = space.trim();
  return /^(실내|실외|야외)\s*주차장?$/i.test(s) || s === '미지정';
}

export function findParkingLot(
  lots: CompanyParkingLot[],
  lotId?: string | null
): CompanyParkingLot | undefined {
  const id = String(lotId || '').trim();
  if (!id) return undefined;
  return lots.find((l) => l.id === id);
}

export function lotsForIndoorPreference(
  lots: CompanyParkingLot[],
  isIndoor: boolean
): CompanyParkingLot[] {
  const wanted: 'indoor' | 'outdoor' = isIndoor ? 'indoor' : 'outdoor';
  const matched = lots.filter((l) => l.type === wanted);
  return matched.length > 0 ? matched : lots;
}

/** 주차 유형 UI 선택지 — lot이 있으면 실내1·야외1…, 없으면 실내/야외 */
export type ParkingTypeChoice =
  | { kind: 'lot'; id: string; label: string; isIndoor: boolean }
  | { kind: 'type'; id: 'indoor' | 'outdoor'; label: string; isIndoor: boolean };

export function buildParkingTypeChoices(input: {
  lots: CompanyParkingLot[];
  showIndoor: boolean;
  showOutdoor: boolean;
}): ParkingTypeChoice[] {
  const indoorLots = input.lots.filter((l) => l.type === 'indoor');
  const outdoorLots = input.lots.filter((l) => l.type === 'outdoor');
  const choices: ParkingTypeChoice[] = [];

  if (input.showIndoor) {
    if (indoorLots.length > 0) {
      for (const lot of indoorLots) {
        choices.push({
          kind: 'lot',
          id: lot.id,
          label: lot.name || '실내',
          isIndoor: true,
        });
      }
    } else {
      choices.push({ kind: 'type', id: 'indoor', label: '실내', isIndoor: true });
    }
  }

  if (input.showOutdoor) {
    if (outdoorLots.length > 0) {
      for (const lot of outdoorLots) {
        choices.push({
          kind: 'lot',
          id: lot.id,
          label: lot.name || '야외',
          isIndoor: false,
        });
      }
    } else {
      choices.push({ kind: 'type', id: 'outdoor', label: '야외', isIndoor: false });
    }
  }

  return choices;
}

/**
 * 입고 때 기사가 고를 수 있는 주차장 — 손님이 예약한 유형(실내/야외)만 (12/17 대표 결정).
 * 유형을 바꾸려면 「예약 수정」에서 바꾼다(요금도 거기서 다시 계산).
 * 업체에 그 유형이 하나도 없으면(예전 데이터) 전부 보여 준다.
 */
export function intakeParkingTypeChoices(
  choices: ParkingTypeChoice[],
  bookedIsIndoor: boolean
): ParkingTypeChoice[] {
  const same = choices.filter((c) => c.isIndoor === bookedIsIndoor);
  return same.length > 0 ? same : choices;
}

export function isParkingTypeChoiceActive(
  choice: ParkingTypeChoice,
  selectedLotId: string,
  isIndoor: boolean
): boolean {
  if (choice.kind === 'lot') {
    if (selectedLotId) return selectedLotId === choice.id;
    return isIndoor === choice.isIndoor;
  }
  if (selectedLotId) return false;
  return isIndoor === choice.isIndoor;
}

/** 해당 등급 lot이 1곳이면 그 id, 아니면 이미 고른 값 유지 */
export function defaultParkingLotId(
  lots: CompanyParkingLot[],
  isIndoor: boolean,
  currentId?: string | null
): string {
  const current = String(currentId || '').trim();
  const pool = lotsForIndoorPreference(lots, isIndoor);
  if (current && pool.some((l) => l.id === current)) return current;
  if (pool.length === 1) return pool[0].id;
  return current;
}

/**
 * 카드 뱃지·CRM 「주차」 공통.
 * 입고 전: 실내/야외만 (parkingSpace·미지정·실내1 무시).
 * 입고 후: lot 이름 → 없으면 실내/야외. 구역(B-12) 있으면 「실내1 · B-12」.
 */
export function parkingFacilityBadgeLabel(
  res: Pick<Reservation, 'status' | 'isIndoor' | 'parkingLotId' | 'parkingSpace'>,
  lots: CompanyParkingLot[] = []
): { text: string; isIndoor: boolean } {
  const isIndoor = res.isIndoor !== false;
  const admitted = !isNotYetAdmitted(res.status);

  if (!admitted) {
    return { text: isIndoor ? '실내' : '야외', isIndoor };
  }

  const lot = findParkingLot(lots, res.parkingLotId);
  const lotName = lot?.name?.trim() || '';
  const facility = lotName || (isIndoor ? '실내' : '야외');
  const facilityIsIndoor = lot ? lot.type !== 'outdoor' : isIndoor;
  const space = String(res.parkingSpace || '').trim();
  const zoneOk =
    space &&
    space !== '미지정' &&
    !isGenericParkingSpaceLabel(space) &&
    space !== facility &&
    !/^실내\s*\d+/i.test(space) &&
    !/^야외\s*\d+/i.test(space) &&
    !/^실외\s*\d+/i.test(space);

  return {
    text: zoneOk ? `${facility} · ${space}` : facility,
    isIndoor: facilityIsIndoor,
  };
}

/** CRM·목록용 한 줄 (미지정 없음) */
export function parkingCrmLabel(
  res: Pick<Reservation, 'status' | 'isIndoor' | 'parkingLotId' | 'parkingSpace'>,
  lots: CompanyParkingLot[] = []
): string {
  return parkingFacilityBadgeLabel(res, lots).text;
}

export function resolveCompanyLotsForReservation(
  companies: Company[] | undefined,
  companyId: string | undefined
): CompanyParkingLot[] {
  if (!companies?.length || !companyId) return [];
  const id = companyId.trim().toLowerCase();
  const company = companies.find((c) => c.id.trim().toLowerCase() === id);
  return listCompanyParkingLots(company);
}

/** 입고 완료 시 Firestore에 넣을 주차장 필드 */
export function buildParkingAssignmentFields(input: {
  parkingLotId: string;
  parkingSpace?: string;
  lots: CompanyParkingLot[];
  fallbackIsIndoor: boolean;
}): {
  parkingLotId: string;
  parkingSpace: string;
  isIndoor: boolean;
} {
  const lot = findParkingLot(input.lots, input.parkingLotId);
  const zone = String(input.parkingSpace || '').trim();
  const space =
    zone && !isGenericParkingSpaceLabel(zone)
      ? zone
      : lot?.name || (input.fallbackIsIndoor ? '실내' : '야외');

  return {
    parkingLotId: String(input.parkingLotId || '').trim(),
    parkingSpace: space,
    isIndoor: lot ? lot.type !== 'outdoor' : input.fallbackIsIndoor,
  };
}
