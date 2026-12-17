import { collection, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import type { Company } from '../types';
import { adminMoveSettlementMemos } from './adminCompanyApi';

/** 본사 전용 문서 한 장 — 정산 메모·수수료율·정산 방식 (점검 손-3: 공개 업체 문서에 두지 않음) */
export type HqPrivateTerms = {
  settlementMemo?: string;
  commissionRate?: number;
  commissionMode?: 'invoice' | 'withhold';
};

/** 본사 전용 문서 전체 구독. 반환값: 구독 해제 함수 */
export function subscribeHqPrivate(onChange: (rows: Record<string, HqPrivateTerms>) => void): () => void {
  return onSnapshot(
    collection(db, 'companyHqPrivate'),
    (snap) => {
      const rows: Record<string, HqPrivateTerms> = {};
      snap.forEach((d) => {
        const data = d.data() || {};
        const row: HqPrivateTerms = {};
        if (typeof data.settlementMemo === 'string') row.settlementMemo = data.settlementMemo;
        if (typeof data.commissionRate === 'number' && Number.isFinite(data.commissionRate)) {
          row.commissionRate = data.commissionRate;
        }
        if (data.commissionMode === 'invoice' || data.commissionMode === 'withhold') {
          row.commissionMode = data.commissionMode;
        }
        rows[d.id] = row;
      });
      onChange(rows);
    },
    (err) => console.warn('[hqPrivate] subscribe failed', err)
  );
}

/**
 * 업체 목록에 본사 전용 수수료율·정산 방식을 붙인다 (본사 화면 계산용).
 * 본사 문서 값이 먼저, 없으면 아직 옮기지 않은 예전 공개 값.
 */
export function withHqCommissionTerms(companies: Company[], rows: Record<string, HqPrivateTerms>): Company[] {
  return companies.map((c) => {
    const row = rows[c.id];
    if (!row || (row.commissionRate === undefined && row.commissionMode === undefined)) return c;
    return {
      ...c,
      ...(row.commissionRate !== undefined ? { commissionRate: row.commissionRate } : {}),
      ...(row.commissionMode !== undefined ? { commissionMode: row.commissionMode } : {}),
    };
  });
}

/**
 * 업체별 정산 메모 — 본사만 읽는 companyHqPrivate 문서 (공개 업체 문서에 두지 않음).
 * 반환값: 구독 해제 함수
 */
export function subscribeSettlementMemos(onChange: (memos: Record<string, string>) => void): () => void {
  return subscribeHqPrivate((rows) => {
    const memos: Record<string, string> = {};
    for (const [id, row] of Object.entries(rows)) {
      if (typeof row.settlementMemo === 'string') memos[id] = row.settlementMemo;
    }
    onChange(memos);
  });
}

let movedThisSession = false;
/** 본사 화면이 처음 열릴 때 한 번 — 예전 공개 메모·수수료율·계약서 주소 정리 */
export function moveLegacySettlementMemosOnce(): void {
  if (movedThisSession) return;
  movedThisSession = true;
  adminMoveSettlementMemos().catch((err) => {
    movedThisSession = false;
    console.warn('[hqPrivate] legacy settlement memo move failed', err);
  });
}
