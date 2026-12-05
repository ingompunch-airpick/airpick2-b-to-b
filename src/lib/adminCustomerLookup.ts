import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
} from 'firebase/firestore';
import { db } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';
import type { CustomerVisitDoc } from './customerVisit';
import type { Reservation } from '../types';
import { formatPhoneDisplay, normalizePhoneDigits } from '../utils/phone';
import { normalizeDocsArray } from '../utils/reservationNormalize';
import { normalizeBookingNoInput } from '../utils/bookingNo';

export type HqCustomerLookupResult = {
  phoneKey: string;
  phoneDisplay: string;
  customer: CustomerVisitDoc | null;
  reservations: Reservation[];
};

function phoneVariants(phoneKey: string): string[] {
  const display = formatPhoneDisplay(phoneKey);
  const set = new Set<string>([phoneKey, display]);
  if (phoneKey.length === 11) {
    set.add(`${phoneKey.slice(0, 3)}-${phoneKey.slice(3, 7)}-${phoneKey.slice(7)}`);
  }
  return Array.from(set).filter(Boolean);
}

async function fetchReservationsByPhone(phoneKey: string): Promise<Reservation[]> {
  const variants = phoneVariants(phoneKey);
  const byId = new Map<string, Reservation>();

  // Firestore `in` 최대 10개 — 변형은 보통 2~3개
  const q = query(
    collection(db, 'reservations'),
    where('phone', 'in', variants.slice(0, 10))
  );
  const snap = await getDocs(q);
  for (const d of snap.docs) {
    const [row] = normalizeDocsArray([{ id: d.id, ...d.data() }]);
    if (row?.id) byId.set(row.id, row);
  }

  return Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
}

function normalizeCarNumber(raw: string): string {
  return String(raw || '').trim().replace(/\s+/g, '');
}

function carNumberTailOf(raw: string): string | null {
  const digits = normalizeCarNumber(raw).replace(/\D/g, '');
  if (digits.length < 4) return null;
  return digits.slice(-4);
}

async function addReservationSnap(
  byId: Map<string, Reservation>,
  field: 'carNumberTail' | 'carNumber',
  value: string
): Promise<void> {
  const q = query(collection(db, 'reservations'), where(field, '==', value));
  const snap = await getDocs(q);
  for (const d of snap.docs) {
    const [row] = normalizeDocsArray([{ id: d.id, ...d.data() }]);
    if (row?.id) byId.set(row.id, row);
  }
}

async function fetchReservationsByCar(raw: string): Promise<Reservation[]> {
  const byId = new Map<string, Reservation>();
  const compact = normalizeCarNumber(raw);
  const tail = carNumberTailOf(raw);
  const isSuffixOnly = /^\d{4}$/.test(compact);

  if (isSuffixOnly && tail) {
    await addReservationSnap(byId, 'carNumberTail', tail);
    await addReservationSnap(byId, 'carNumber', compact);
  } else {
    if (compact) await addReservationSnap(byId, 'carNumber', compact);
    if (raw.trim() && raw.trim() !== compact) {
      await addReservationSnap(byId, 'carNumber', raw.trim());
    }
    if (tail) await addReservationSnap(byId, 'carNumberTail', tail);
  }

  return Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
  );
}

export async function lookupCustomerByPhone(
  rawPhone: string
): Promise<HqCustomerLookupResult> {
  await ensurePlatformAdminAuth();

  const phoneKey = normalizePhoneDigits(rawPhone);
  if (!phoneKey || phoneKey.length < 10 || !phoneKey.startsWith('01')) {
    throw new Error('휴대폰 번호를 확인해 주세요. (예: 01012345678)');
  }

  const customerSnap = await getDoc(doc(db, 'customers', phoneKey));
  const customer = customerSnap.exists()
    ? ({ ...(customerSnap.data() as CustomerVisitDoc), phoneKey } as CustomerVisitDoc)
    : null;

  let reservations = await fetchReservationsByPhone(phoneKey);

  const lastId = String(customer?.lastReservationId || '').trim();
  if (lastId && !reservations.some((r) => r.id === lastId)) {
    const lastSnap = await getDoc(doc(db, 'reservations', lastId));
    if (lastSnap.exists()) {
      const [row] = normalizeDocsArray([{ id: lastSnap.id, ...lastSnap.data() }]);
      if (row) reservations = [row, ...reservations];
    }
  }

  return {
    phoneKey,
    phoneDisplay: customer?.phoneDisplay || formatPhoneDisplay(phoneKey),
    customer,
    reservations: reservations.slice(0, 50),
  };
}

/** 차량번호 전체 또는 끝 4자리로 예약 조회 */
export async function lookupCustomerByCar(
  rawCar: string
): Promise<HqCustomerLookupResult> {
  await ensurePlatformAdminAuth();

  const compact = normalizeCarNumber(rawCar);
  const tail = carNumberTailOf(rawCar);
  if (!compact || (!tail && compact.length < 4)) {
    throw new Error('차량번호 전체 또는 숫자 끝 4자리를 입력해 주세요. (예: 31소3456 / 3456)');
  }

  const reservations = await fetchReservationsByCar(rawCar);
  const label = tail ? `차량 ·${tail}` : `차량 ${compact}`;
  if (reservations.length === 0) {
    return {
      phoneKey: '',
      phoneDisplay: label,
      customer: null,
      reservations: [],
    };
  }

  const firstPhone = normalizePhoneDigits(String(reservations[0]?.phone || ''));
  if (firstPhone.length >= 10 && firstPhone.startsWith('01')) {
    try {
      const byPhone = await lookupCustomerByPhone(firstPhone);
      const merged = new Map<string, Reservation>();
      for (const r of [...byPhone.reservations, ...reservations]) {
        if (r?.id) merged.set(r.id, r);
      }
      return {
        ...byPhone,
        reservations: Array.from(merged.values())
          .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
          .slice(0, 50),
      };
    } catch {
      /* 전화 조회 실패 시 차량 결과만 */
    }
  }

  return {
    phoneKey: firstPhone,
    phoneDisplay: firstPhone ? formatPhoneDisplay(firstPhone) : label,
    customer: null,
    reservations: reservations.slice(0, 50),
  };
}

/** 예약번호 AP-MMDD-XXXX 로 예약 1건 + 같은 손님 예약 */
export async function lookupCustomerByBookingNo(
  rawNo: string
): Promise<HqCustomerLookupResult> {
  await ensurePlatformAdminAuth();
  const bookingNo = normalizeBookingNoInput(rawNo);
  if (!bookingNo) throw new Error('예약번호를 확인해 주세요. (예: AP-1201-K7PQ)');

  const snap = await getDocs(
    query(collection(db, 'reservations'), where('bookingNo', '==', bookingNo))
  );
  const found: Reservation[] = [];
  for (const d of snap.docs) {
    const [row] = normalizeDocsArray([{ id: d.id, ...d.data() }]);
    if (row?.id) found.push(row);
  }
  if (found.length === 0) {
    return { phoneKey: '', phoneDisplay: `예약번호 ${bookingNo}`, customer: null, reservations: [] };
  }

  const firstPhone = normalizePhoneDigits(String(found[0]?.phone || ''));
  if (firstPhone.length >= 10 && firstPhone.startsWith('01')) {
    try {
      const byPhone = await lookupCustomerByPhone(firstPhone);
      const rest = byPhone.reservations.filter((r) => !found.some((f) => f.id === r.id));
      // 찾은 예약을 맨 위에
      return { ...byPhone, reservations: [...found, ...rest].slice(0, 50) };
    } catch {
      /* 전화 조회 실패 시 예약번호 결과만 */
    }
  }
  return {
    phoneKey: firstPhone,
    phoneDisplay: firstPhone ? formatPhoneDisplay(firstPhone) : `예약번호 ${bookingNo}`,
    customer: null,
    reservations: found,
  };
}

/** 「홍길동」 또는 「홍길동 12/20」 — 이름(정확히 같은 이름) + 입고·출고 날짜(월/일)로 좁히기 */
export function parseNameQuery(raw: string): { name: string; monthDay: string | null } | null {
  const parts = String(raw || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  let monthDay: string | null = null;
  const nameParts: string[] = [];
  for (const p of parts) {
    const m = p.match(/^(?:\d{4}[./-])?(\d{1,2})[./-](\d{1,2})$/);
    if (m && !monthDay) {
      monthDay = `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      continue;
    }
    nameParts.push(p);
  }
  const name = nameParts.join(' ');
  if (!name || /\d/.test(name)) return null;
  return { name, monthDay };
}

export async function lookupCustomerByName(raw: string): Promise<HqCustomerLookupResult> {
  await ensurePlatformAdminAuth();
  const parsed = parseNameQuery(raw);
  if (!parsed) throw new Error('이름을 입력해 주세요. 날짜로 좁히려면 「홍길동 12/20」처럼 입력하세요.');
  const snap = await getDocs(
    query(collection(db, 'reservations'), where('userName', '==', parsed.name))
  );
  let rows: Reservation[] = [];
  for (const d of snap.docs) {
    const [row] = normalizeDocsArray([{ id: d.id, ...d.data() }]);
    if (row?.id) rows.push(row);
  }
  if (parsed.monthDay) {
    const md = parsed.monthDay;
    rows = rows.filter(
      (r) => String(r.departureDate || '').endsWith(md) || String(r.arrivalDate || '').endsWith(md)
    );
  }
  rows.sort((a, b) => String(b.departureDate || '').localeCompare(String(a.departureDate || '')));
  // 한 사람만 나오면 그 사람 전화로 다른 예약·방문 기록까지 붙인다
  const phones = new Set(rows.map((r) => normalizePhoneDigits(String(r.phone || ''))).filter(Boolean));
  if (phones.size === 1) {
    const only = [...phones][0];
    if (only.length >= 10 && only.startsWith('01')) {
      try {
        const byPhone = await lookupCustomerByPhone(only);
        const rest = byPhone.reservations.filter((r) => !rows.some((f) => f.id === r.id));
        return { ...byPhone, reservations: [...rows, ...rest].slice(0, 50) };
      } catch {
        /* 이름 결과만 */
      }
    }
  }
  return {
    phoneKey: '',
    phoneDisplay: `이름 ${parsed.name}${parsed.monthDay ? ` · ${parsed.monthDay.replace('-', '/')}` : ''}${
      phones.size > 1 ? ` (${phones.size}명)` : ''
    }`,
    customer: null,
    reservations: rows.slice(0, 50),
  };
}

/** 예약번호(AP-…)면 예약번호, 전화(01…)면 전화, 한글·영문 이름이면 이름, 아니면 차량번호 */
export async function lookupHqCustomer(raw: string): Promise<HqCustomerLookupResult> {
  const trimmed = String(raw || '').trim();
  if (normalizeBookingNoInput(trimmed)) return lookupCustomerByBookingNo(trimmed);
  if (parseNameQuery(trimmed) && !/^\d/.test(trimmed)) return lookupCustomerByName(trimmed);
  const phoneDigits = normalizePhoneDigits(trimmed);
  if (phoneDigits.length >= 10 && phoneDigits.startsWith('01')) {
    return lookupCustomerByPhone(trimmed);
  }
  return lookupCustomerByCar(trimmed);
}
