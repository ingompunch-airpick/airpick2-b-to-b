import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  type Timestamp,
} from 'firebase/firestore';
import { db } from '../firebase';
import type {
  OnboardingContract,
  OnboardingItem,
  OnboardingLot,
  OnboardingStatus,
  PartnerOnboarding,
} from '../utils/partnerOnboarding';

/** 입점 계약 링크에서 낸 계약·기준표 — 서버(submitPartnerStandard)가 만들고 본사는 반영 표시만 */
export const PARTNER_ONBOARDING = 'partnerOnboarding';

function toMs(v: unknown): number {
  const t = v as Timestamp | undefined;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : 0;
}

function asItems(v: unknown): OnboardingItem[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x && typeof x === 'object')
    .map((x) => {
      const r = x as Record<string, unknown>;
      return {
        sec: String(r.sec || ''),
        k: String(r.k || ''),
        l: String(r.l || ''),
        v: String(r.v || ''),
        ...(r.c ? { c: String(r.c) } : {}),
      };
    });
}

function asLots(v: unknown): OnboardingLot[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x) => x && typeof x === 'object')
    .map((x) => {
      const r = x as Record<string, unknown>;
      return {
        type: r.type === 'outdoor' ? 'outdoor' : 'indoor',
        name: String(r.name || ''),
        address: String(r.address || ''),
        minutes: String(r.minutes || ''),
      };
    });
}

function normalizeStatus(v: unknown): OnboardingStatus {
  return v === 'applied' || v === 'hold' ? v : 'new';
}

/** 「처리할 것」 — 메뉴 숫자와 계약·기준표 목록이 같은 규칙을 쓴다 */
export function isOnboardingTodo(r: { status?: unknown; changedAfterApply?: unknown }): boolean {
  const status = normalizeStatus(r.status);
  return status === 'new' || (status === 'applied' && r.changedAfterApply === true);
}

export function subscribePartnerOnboarding(
  onData: (rows: PartnerOnboarding[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(collection(db, PARTNER_ONBOARDING), orderBy('updatedAt', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onData(
        snap.docs.map((d) => {
          const x = d.data();
          return {
            id: d.id,
            contract: (x.contract && typeof x.contract === 'object' ? x.contract : {}) as OnboardingContract,
            items: asItems(x.items),
            lots: asLots(x.lots),
            status: normalizeStatus(x.status),
            changedAfterApply: x.changedAfterApply === true,
            appliedCompanyId: String(x.appliedCompanyId || ''),
            appliedMode: x.appliedMode === 'create' || x.appliedMode === 'fill' ? x.appliedMode : '',
            appliedAtMs: toMs(x.appliedAt),
            submittedAtMs: toMs(x.submittedAt),
            updatedAtMs: toMs(x.updatedAt),
            hqNote: String(x.hqNote || ''),
          };
        })
      );
    },
    (err) => onError?.(err)
  );
}

/** 사이드 메뉴 빨간 숫자 — 새로 냈거나 반영 뒤 고친 기준표 */
export function subscribePendingOnboardingCount(onCount: (n: number) => void): () => void {
  const q = query(collection(db, PARTNER_ONBOARDING), orderBy('updatedAt', 'desc'), limit(100));
  return onSnapshot(
    q,
    (snap) =>
      onCount(
        snap.docs.filter((d) => isOnboardingTodo(d.data())).length
      ),
    () => onCount(0)
  );
}

export async function markOnboardingApplied(
  id: string,
  companyId: string,
  mode: 'create' | 'fill',
  by: string
): Promise<void> {
  await updateDoc(doc(db, PARTNER_ONBOARDING, id), {
    status: 'applied',
    appliedCompanyId: companyId,
    appliedMode: mode,
    appliedAt: serverTimestamp(),
    changedAfterApply: false,
    hqUpdatedAt: serverTimestamp(),
    hqUpdatedBy: by,
  });
}

export async function setOnboardingStatus(id: string, status: OnboardingStatus, by: string): Promise<void> {
  await updateDoc(doc(db, PARTNER_ONBOARDING, id), {
    status,
    hqUpdatedAt: serverTimestamp(),
    hqUpdatedBy: by,
  });
}
