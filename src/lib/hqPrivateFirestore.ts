import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { adminMoveSettlementMemos } from './adminCompanyApi';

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
