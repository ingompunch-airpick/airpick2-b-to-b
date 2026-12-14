import { collection, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { adminMoveSettlementMemos } from './adminCompanyApi';
import { ensurePlatformAdminAuth } from './firebaseAuth';
import type { PayoutAccount } from '../utils/b2cCommission';

/**
 * 업체별 정산 메모 — 본사만 읽는 companyHqPrivate 문서 (공개 업체 문서에 두지 않음).
 * 반환값: 구독 해제 함수
 */
export function subscribeSettlementMemos(onChange: (memos: Record<string, string>) => void): () => void {
  return onSnapshot(
    collection(db, 'companyHqPrivate'),
    (snap) => {
      const memos: Record<string, string> = {};
      snap.forEach((d) => {
        const memo = d.data()?.settlementMemo;
        if (typeof memo === 'string') memos[d.id] = memo;
      });
      onChange(memos);
    },
    (err) => console.warn('[hqPrivate] settlement memos subscribe failed', err)
  );
}

let movedThisSession = false;
/** 본사 화면이 처음 열릴 때 한 번 — 예전 공개 메모 정리 */
export function moveLegacySettlementMemosOnce(): void {
  if (movedThisSession) return;
  movedThisSession = true;
  adminMoveSettlementMemos().catch((err) => {
    movedThisSession = false;
    console.warn('[hqPrivate] legacy settlement memo move failed', err);
  });
}

/**
 * 업체 지급 계좌(은행·계좌번호·예금주) — 같은 본사 전용 문서. 지급대행 없이 직접 이체할 때 쓴다.
 * 반환값: 구독 해제 함수
 */
export function subscribePayoutAccounts(
  onChange: (byCompany: Record<string, PayoutAccount>) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    collection(db, 'companyHqPrivate'),
    (snap) => {
      const out: Record<string, PayoutAccount> = {};
      snap.forEach((d) => {
        const data = d.data() || {};
        if (data.payoutBank || data.payoutAccount || data.payoutHolder) {
          out[d.id] = {
            payoutBank: typeof data.payoutBank === 'string' ? data.payoutBank : null,
            payoutAccount: typeof data.payoutAccount === 'string' ? data.payoutAccount : null,
            payoutHolder: typeof data.payoutHolder === 'string' ? data.payoutHolder : null,
          };
        }
      });
      onChange(out);
    },
    (err) => onError?.(err)
  );
}

export async function savePayoutAccount(companyId: string, account: PayoutAccount): Promise<void> {
  await ensurePlatformAdminAuth();
  const clean = (v: unknown, max: number) => {
    const t = String(v ?? '').trim().slice(0, max);
    return t || null;
  };
  const digits = String(account.payoutAccount ?? '').replace(/[^0-9-]/g, '').slice(0, 30);
  await setDoc(
    doc(db, 'companyHqPrivate', companyId),
    {
      payoutBank: clean(account.payoutBank, 30),
      payoutAccount: digits || null,
      payoutHolder: clean(account.payoutHolder, 40),
      payoutUpdatedAt: new Date().toISOString(),
      payoutUpdatedBy: auth.currentUser?.email || '',
    },
    { merge: true }
  );
}
