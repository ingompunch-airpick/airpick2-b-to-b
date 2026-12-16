import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import type { Company, Reservation } from '../types';
import { ensureFirestoreAuth } from './firebaseAuth';
import { formatPhoneDisplay } from '../utils/phone';
import { enrichReservationWritePatch } from '../utils/reservationPatchGuard';
import { SCHEDULE_KEYS, changedScheduleFields } from '../utils/scheduleChanges';
import {
  BLOCK_TO_OVERRIDE,
  StaffWindowBlockedError,
  changeScheduleThroughWindow,
  type ChangeResult,
  type ScheduleChanges,
} from './staffReservationWindow';

export { ensureFirestoreAuth, ensurePlatformAdminAuth } from './firebaseAuth';

/** B2B·홈페이지 공통 업체 ID (와와) */
export const WAWA_COMPANY_ID = 'wawa';

/**
 * 예약 문서 ID — 시각 + 추측 불가 난수(16자).
 * 예전 `res_{밀리초}` 는 같은 밀리초에 덮어쓰이고, 시각만 알면 ID를 맞힐 수 있었다.
 */
export function createReservationId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `res_${Date.now()}_${rand}`;
}

/** Firestore는 undefined 필드 값을 거부함 — 빈 항공·메모 등 미입력 시 setDoc 실패 원인 */
export function stripUndefinedFields<T extends Record<string, unknown>>(obj: T): T {
  const out = { ...obj };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

/** 시트·화면 모두 010-1234-1234. 숫자만 넣어도 하이픈을 붙인다. */
function withNormalizedPhone<T extends Record<string, unknown>>(payload: T): T {
  if (typeof payload.phone !== 'string') return payload;
  const formatted = formatPhoneDisplay(payload.phone);
  if (!formatted || formatted === '-') return payload;
  return { ...payload, phone: formatted };
}

/** 저장할 때와 같은 모양의 연락처 (창구로 보낼 때도 예전 직접 저장과 같게) */
export function phoneForSave(phone: string): string {
  return String(withNormalizedPhone({ phone }).phone);
}

/**
 * 일정을 서버 창구로 바꾼다. 마감·만차면 직원에게 묻고, 확인하면 기록을 남기고 바꾼다.
 * 'declined' = 직원이 취소, null = 창구를 못 써서 예전 길로.
 */
async function changeScheduleWithConfirm(
  id: string,
  changes: ScheduleChanges,
  operator: string,
  price: { manualPrice: number | null; autoPrice: boolean }
): Promise<ChangeResult | 'declined' | null> {
  const reasons: string[] = [];
  for (let round = 0; round < 4; round++) {
    try {
      return await changeScheduleThroughWindow(id, changes, {
        operator,
        manualPrice: price.manualPrice,
        overrideReasons: reasons,
        scheduleBlockOverride: false,
        autoPrice: price.autoPrice,
      });
    } catch (err) {
      if (!(err instanceof StaffWindowBlockedError)) throw err;
      const ok = window.confirm(`${err.message}\n\n그래도 이 일정으로 바꿀까요? (누가 바꿨는지 기록이 남아요)`);
      if (!ok) return 'declined';
      const reason = BLOCK_TO_OVERRIDE[err.code] || 'capacity_full';
      if (reasons.includes(reason)) throw err;
      reasons.push(reason);
    }
  }
  return null;
}

export async function persistReservation(
  id: string,
  payload: Omit<Reservation, 'id'>
): Promise<void> {
  await ensureFirestoreAuth();
  const clean = stripUndefinedFields(
    withNormalizedPhone(payload as Record<string, unknown>)
  );
  await setDoc(doc(db, 'reservations', id), clean);
}

async function loadCompanyForPrice(companyId?: string): Promise<Company | null> {
  const id = (companyId || '').trim();
  if (!id) return null;
  try {
    const snap = await getDoc(doc(db, 'companies', id));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as object) } as Company;
  } catch {
    return null;
  }
}

/**
 * 예약 부분 업데이트.
 * 일정·실내외 등이 바뀌면 서버 문서 기준으로 요금/start·endDate/inboundFlight를 자동 보정한다.
 * 일정이 실제로 바뀌면(12/16) 서버 「예약 바꾸기」 창구가 자리·요금을 다시 보고 일정·요금을 저장하고,
 * 이름·연락처·메모 같은 나머지 칸만 여기서 저장한다. 창구를 못 쓰면(꺼짐·인터넷 끊김) 예전처럼 전부 여기서 저장한다.
 * 직원이 마감·만차 확인에서 「취소」를 누르면 아무것도 저장하지 않고 ReservationChangeDeclinedError 를 던진다.
 */
export class ReservationChangeDeclinedError extends Error {
  constructor() {
    super('일정 변경을 취소했어요. 저장하지 않았어요.');
    this.name = 'ReservationChangeDeclinedError';
  }
}

export async function patchReservation(
  id: string,
  payload: Partial<Reservation>,
  options?: {
    /** true면 요금 자동재계산 생략 (관리자 수동 수납 등) */
    skipPriceEnrich?: boolean;
    company?: Company | null;
  }
): Promise<void> {
  await ensureFirestoreAuth();
  let patch: Record<string, unknown> = { ...payload };
  let current: Reservation | null = null;
  let company: Company | null = null;

  try {
    const snap = await getDoc(doc(db, 'reservations', id));
    if (snap.exists()) {
      current = { id: snap.id, ...(snap.data() as object) } as Reservation;
      company =
        options?.company !== undefined
          ? options.company ?? null
          : await loadCompanyForPrice(current.companyId);
      const enriched = enrichReservationWritePatch(current, payload, company);
      if (options?.skipPriceEnrich) {
        if (payload.totalPrice !== undefined) {
          enriched.totalPrice = payload.totalPrice;
        } else {
          delete enriched.totalPrice;
        }
      }
      patch = enriched;
    }
  } catch (err) {
    console.warn('[patchReservation] enrich skipped:', err);
  }

  if (current) {
    const changes = changedScheduleFields(current, payload);
    if (Object.keys(changes).length) {
      const manualPrice =
        (payload.priceManual === true || options?.skipPriceEnrich) && payload.totalPrice !== undefined
          ? Math.max(0, Math.round(Number(payload.totalPrice) || 0))
          : null;
      const operator = String(payload.updatedBy || '').trim() || '업체 직원';
      const changed = await changeScheduleWithConfirm(id, changes, operator, {
        manualPrice,
        autoPrice: payload.priceManual === false,
      });
      if (changed === 'declined') throw new ReservationChangeDeclinedError();
      if (changed) {
        // 일정·요금·start/endDate 는 서버가 저장했다 — 나머지 칸만
        const rest: Partial<Reservation> = { ...payload };
        for (const key of [...SCHEDULE_KEYS, 'totalPrice', 'priceManual', 'startDate', 'endDate'] as const) {
          delete (rest as Record<string, unknown>)[key];
        }
        const restPatch = enrichReservationWritePatch(
          { ...current, ...changes } as Reservation,
          rest,
          company
        );
        const meaningful = Object.keys(restPatch).filter((k) => k !== 'updatedAt' && k !== 'updatedBy');
        if (meaningful.length) {
          const clean = stripUndefinedFields(withNormalizedPhone(restPatch));
          await updateDoc(doc(db, 'reservations', id), clean);
        }
        return;
      }
    }
  }

  const clean = stripUndefinedFields(withNormalizedPhone(patch));
  await updateDoc(doc(db, 'reservations', id), clean);
}
