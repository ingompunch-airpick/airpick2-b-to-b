/**
 * 본사 수수료 정산 — 업체별 「청구함」·「입금 확인(지급 완료)」 기록.
 * Firestore `hqSettlements/{기간키}__{업체id}` (본사 관리자만 읽기·쓰기, firestore.rules)
 */
import { collection, doc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';

export type HqSettlementStatus = {
  periodKey: string;
  companyId: string;
  /** 청구한 시각(ISO) · 그때 청구 합계 */
  billedAt?: string | null;
  billedWon?: number | null;
  /** 입금 확인(또는 에어픽이 지급 완료)한 시각(ISO) · 그때 금액 */
  paidAt?: string | null;
  paidWon?: number | null;
  updatedAt?: string;
  updatedBy?: string;
};

const COLLECTION = 'hqSettlements';

export function settlementDocId(periodKey: string, companyId: string): string {
  return `${periodKey}__${companyId}`;
}

/** 기간 하나의 업체별 기록을 실시간으로 받는다. 돌려준 함수로 해제 */
export function subscribeSettlementStatus(
  periodKey: string,
  onChange: (byCompany: Record<string, HqSettlementStatus>) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(collection(db, COLLECTION), where('periodKey', '==', periodKey));
  return onSnapshot(
    q,
    (snap) => {
      const out: Record<string, HqSettlementStatus> = {};
      snap.forEach((d) => {
        const data = d.data() as HqSettlementStatus;
        if (data?.companyId) out[data.companyId] = data;
      });
      onChange(out);
    },
    (err) => onError?.(err)
  );
}

/**
 * 청구·입금 기록 바꾸기. null을 넣으면 그 단계를 되돌린다.
 * 예) { billedAt: now, billedWon: 11000 } / { paidAt: null, paidWon: null }
 */
export async function saveSettlementStatus(
  periodKey: string,
  companyId: string,
  patch: Pick<HqSettlementStatus, 'billedAt' | 'billedWon' | 'paidAt' | 'paidWon'>
): Promise<void> {
  await ensurePlatformAdminAuth();
  await setDoc(
    doc(db, COLLECTION, settlementDocId(periodKey, companyId)),
    {
      periodKey,
      companyId,
      ...patch,
      updatedAt: new Date().toISOString(),
      updatedBy: auth.currentUser?.email || '',
    },
    { merge: true }
  );
}
