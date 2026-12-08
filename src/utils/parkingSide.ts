import type { Company } from '../types';
import { companyParkingTypeAvailability } from './companyProfile';
import { normalizeDateString } from './reservationNormalize';

export type ParkingSide = 'indoor' | 'outdoor';

export function reservationParkingSide(isIndoor: unknown): ParkingSide {
  return isIndoor === false ? 'outdoor' : 'indoor';
}

export function companyOffersBothParkingSides(
  company?: Partial<Company> | null
): boolean {
  const sides = companyParkingTypeAvailability(company);
  return sides.indoor && sides.outdoor;
}

function dateList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => normalizeDateString(String(item ?? ''))).filter(Boolean);
}

function hasSplitCloseDates(company?: Partial<Company> | null): boolean {
  return Array.isArray(company?.blockedDatesIndoor) || Array.isArray(company?.blockedDatesOutdoor);
}

/** 그 종류가 하루 종일 막힌 날. 나누기 전에는 blockedDates가 양쪽이다. */
export function parkingSideClosedDates(
  company: Partial<Company> | null | undefined,
  side: ParkingSide
): string[] {
  if (!hasSplitCloseDates(company)) return dateList(company?.blockedDates);
  return dateList(side === 'indoor' ? company?.blockedDatesIndoor : company?.blockedDatesOutdoor);
}

/** 만차 스위치 — 기간 없이 그 종류를 막아 둠 (새 예약만) */
export function isParkingSideFull(
  company: Partial<Company> | null | undefined,
  side: ParkingSide
): boolean {
  return side === 'indoor' ? company?.indoorFull === true : company?.outdoorFull === true;
}

export function isParkingSideClosed(
  company: Partial<Company> | null | undefined,
  side: ParkingSide,
  date: string
): boolean {
  if (isParkingSideFull(company, side)) return true;
  const day = normalizeDateString(date);
  if (!day) return false;
  return parkingSideClosedDates(company, side).includes(day);
}

export function parkingSideClosedLabel(
  side: ParkingSide,
  company?: Partial<Company> | null
): string {
  if (isParkingSideFull(company, side)) return side === 'indoor' ? '실내는 지금 만차입니다.' : '야외는 지금 만차입니다.';
  return side === 'indoor' ? '실내는 이 입고일에 마감입니다.' : '야외는 이 입고일에 마감입니다.';
}
