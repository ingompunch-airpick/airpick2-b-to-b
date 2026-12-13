import * as admin from 'firebase-admin';
import { rejectNewReservation } from './rejectNewReservation';

const WAWA_ALIASES = ['wawa', 'wawa_valet', '와와', '와와발렛'];

type CapCompany = {
  parkingCapEnabled?: boolean;
  maxParkedCars?: number;
  maxParkedCarsIndoor?: number;
  maxParkedCarsOutdoor?: number;
};

function normalizeMaxParkedCars(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(999, Math.floor(n)));
}

function isParkingCapActive(company: CapCompany | undefined): boolean {
  if (!company || company.parkingCapEnabled !== true) return false;
  return (
    normalizeMaxParkedCars(company.maxParkedCars) > 0 ||
    normalizeMaxParkedCars(company.maxParkedCarsIndoor) > 0 ||
    normalizeMaxParkedCars(company.maxParkedCarsOutdoor) > 0
  );
}

function usesSplitCap(company: CapCompany): boolean {
  return (
    normalizeMaxParkedCars(company.maxParkedCarsIndoor) > 0 ||
    normalizeMaxParkedCars(company.maxParkedCarsOutdoor) > 0
  );
}

function capForIndoor(company: CapCompany, indoor: boolean): number {
  if (usesSplitCap(company)) {
    return normalizeMaxParkedCars(indoor ? company.maxParkedCarsIndoor : company.maxParkedCarsOutdoor);
  }
  return normalizeMaxParkedCars(company.maxParkedCars);
}

function expandCompanyIds(companyId: string): string[] {
  const norm = (companyId || '').trim().toLowerCase();
  if (norm === 'wawa' || norm === 'wawa_valet') return [...WAWA_ALIASES];
  return companyId.trim() ? [companyId.trim()] : [];
}

function normalizeYmd(value: unknown): string {
  const s = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return '';
}

function statusOccupies(status: unknown): boolean {
  const s = String(status || '')
    .trim()
    .toLowerCase();
  if (!s) return true;
  if (s === 'cancelled' || s === '취소') return false;
  if (
    s === 'completed_out' ||
    s === '출차완료' ||
    s === '인도완료' ||
    s === '출고완료'
  ) {
    return false;
  }
  return true;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map((n) => parseInt(n, 10));
  if (!y || !m || !d) return ymd;
  const next = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return next.toISOString().slice(0, 10);
}

function eachYmdInclusive(start: string, end: string): string[] {
  if (!start) return [];
  const last = end && end >= start ? end : start;
  const out: string[] = [];
  let cur = start;
  for (let i = 0; i < 400 && cur <= last; i++) {
    out.push(cur);
    if (cur === last) break;
    cur = shiftYmd(cur, 1);
  }
  return out;
}

function occupiesDay(
  row: FirebaseFirestore.DocumentData,
  day: string
): boolean {
  if (!statusOccupies(row.status)) return false;
  const dep = normalizeYmd(row.departureDate) || normalizeYmd(row.entryDate);
  if (!dep) return false;
  const arr =
    normalizeYmd(row.arrivalDate) ||
    normalizeYmd(row.exitDate) ||
    normalizeYmd(row.endDate) ||
    dep;
  const end = arr >= dep ? arr : dep;
  return dep <= day && day <= end;
}

/**
 * 신규 예약이 동시 주차 한도(만차)를 넘으면 즉시 취소.
 * 점유: 입고일~출고일, 취소·출고완료 제외.
 */
export async function enforceParkingCapacityOnCreate(
  reservationId: string,
  data: FirebaseFirestore.DocumentData,
  /** dryRun: 넘치는지만 보고 문서는 지우지 않는다 (늦게 들어온 결제 되살리기용) */
  opts: { dryRun?: boolean } = {}
): Promise<boolean> {
  const companyId = String(data.companyId || '').trim();
  const departureDate =
    normalizeYmd(data.departureDate) || normalizeYmd(data.entryDate);
  const arrivalDate =
    normalizeYmd(data.arrivalDate) ||
    normalizeYmd(data.exitDate) ||
    normalizeYmd(data.endDate) ||
    departureDate;
  if (!companyId || !departureDate) return false;
  if (!statusOccupies(data.status)) return false;

  const db = admin.firestore();
  const companySnap = await db.collection('companies').doc(companyId).get();
  const company = (companySnap.data() || {}) as CapCompany;
  if (!isParkingCapActive(company)) return false;

  const indoor = data.isIndoor !== false;
  const split = usesSplitCap(company);
  const max = capForIndoor(company, indoor);
  if (max <= 0) return false;

  const rangeEnd = arrivalDate && arrivalDate >= departureDate ? arrivalDate : departureDate;
  const days = eachYmdInclusive(departureDate, rangeEnd);
  if (!days.length) return false;

  // 겹칠 수 있는 예약만 읽는다: 출고일(arrivalDate)이 새 예약 입고일 이후인 것.
  // (예전엔 departureDate <= rangeEnd 로 그 업체의 지난 예약 전체를 매번 읽어, 예약이 쌓일수록 읽기가 늘었음 — 2026-12-14)
  // 출고일이 비어 있는 옛 문서는 입고일 하루만 차지하므로 따로 한 번 더 읽어 합친다.
  const ids = expandCompanyIds(companyId);
  const snaps = (
    await Promise.all(
      ids.map((id) =>
        Promise.all([
          db
            .collection('reservations')
            .where('companyId', '==', id)
            .where('arrivalDate', '>=', departureDate)
            .get(),
          db
            .collection('reservations')
            .where('companyId', '==', id)
            .where('arrivalDate', '==', '')
            .get(),
        ])
      )
    )
  ).flat();

  const byId = new Map<string, FirebaseFirestore.DocumentData>();
  for (const snap of snaps) {
    for (const doc of snap.docs) {
      byId.set(doc.id, doc.data());
    }
  }
  // 방금 생성된 문서 포함 보장
  byId.set(reservationId, data);

  let fullDate = '';
  for (const day of days) {
    let used = 0;
    for (const row of byId.values()) {
      if (split && (row.isIndoor !== false) !== indoor) continue;
      if (occupiesDay(row, day)) used += 1;
    }
    if (used > max) {
      fullDate = day;
      break;
    }
  }

  if (!fullDate) return false;

  if (opts.dryRun) return true;
  await rejectNewReservation(
    reservationId,
    'parkingCapacity',
    `company=${companyId} full=${fullDate} max=${max}`
  );
  return true;
}
