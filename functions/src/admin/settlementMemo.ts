import * as admin from 'firebase-admin';
import { onCall } from 'firebase-functions/v2/https';
import { assertPlatformAdmin } from './assertPlatformAdmin';

/**
 * 정산 메모(입점비·보증금·수수료·호스팅 같은 계약 조건)는 본사만 읽는 문서에 둔다.
 * companies 문서는 손님 사이트가 읽는 공개 문서라 여기에 두면 누구나 볼 수 있다. (2026-12-02)
 */
export const HQ_PRIVATE_COLLECTION = 'companyHqPrivate';
const MAX_MEMO_LENGTH = 4000;

export function hqPrivateRef(companyId: string) {
  return admin.firestore().collection(HQ_PRIVATE_COLLECTION).doc(companyId);
}

/** 들어온 필드에서 settlementMemo 를 빼 낸다 (없으면 null) */
export function extractSettlementMemo(fields: Record<string, unknown>): string | null {
  if (!('settlementMemo' in fields)) return null;
  const raw = fields.settlementMemo;
  delete fields.settlementMemo;
  return typeof raw === 'string' ? raw.trim().slice(0, MAX_MEMO_LENGTH) : '';
}

export async function writeSettlementMemo(
  companyId: string,
  memo: string,
  actor: { uid: string; email?: string | null }
): Promise<void> {
  await hqPrivateRef(companyId).set(
    {
      settlementMemo: memo,
      updatedAt: new Date().toISOString(),
      updatedBy: { uid: actor.uid, email: actor.email ?? null },
    },
    { merge: true }
  );
}

/**
 * 공개 문서에 남은 예전 정산 메모를 본사 문서로 옮기고 공개 쪽은 지운다.
 * 본사 문서에 이미 메모가 있으면(더 최신) 덮어쓰지 않는다. 여러 번 불러도 같다.
 */
export async function moveLegacySettlementMemo(
  companyId: string,
  publicData: FirebaseFirestore.DocumentData | undefined,
  actor: { uid: string; email?: string | null }
): Promise<boolean> {
  if (!publicData || !('settlementMemo' in publicData)) return false;
  const legacy = typeof publicData.settlementMemo === 'string' ? publicData.settlementMemo.trim() : '';
  const priv = await hqPrivateRef(companyId).get();
  const hasPrivate = typeof priv.data()?.settlementMemo === 'string';
  if (legacy && !hasPrivate) await writeSettlementMemo(companyId, legacy, actor);
  await admin
    .firestore()
    .collection('companies')
    .doc(companyId)
    .update({ settlementMemo: admin.firestore.FieldValue.delete() });
  return true;
}

/**
 * 수수료율·정산 방식 — 본사 전용 문서(companyHqPrivate)에 둔다 (점검 손-3, 12/17).
 * 공개 업체 문서에 두면 다른 업체도 요율을 볼 수 있다. 결제·정산 코드는 여기서 읽는다.
 */
export type CommissionMode = 'invoice' | 'withhold';
export type CommissionTerms = { commissionRate?: number | null; commissionMode?: CommissionMode };

/** 0~1 요율. 19.5 처럼 % 로 오면 0.195. 비었거나 범위 밖이면 null(요율 미입력) */
export function normalizeCommissionRate(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n <= 1) return n;
  if (n <= 100) return n / 100;
  return null;
}

/** 들어온 필드에서 수수료율·정산 방식을 빼 낸다 (둘 다 없으면 null) */
export function extractCommissionTerms(fields: Record<string, unknown>): CommissionTerms | null {
  if (!('commissionRate' in fields) && !('commissionMode' in fields)) return null;
  const out: CommissionTerms = {};
  if ('commissionRate' in fields) {
    out.commissionRate = normalizeCommissionRate(fields.commissionRate);
    delete fields.commissionRate;
  }
  if ('commissionMode' in fields) {
    out.commissionMode = fields.commissionMode === 'withhold' ? 'withhold' : 'invoice';
    delete fields.commissionMode;
  }
  return out;
}

export async function writeCommissionTerms(
  companyId: string,
  terms: CommissionTerms,
  actor: { uid: string; email?: string | null }
): Promise<void> {
  const data: Record<string, unknown> = {
    updatedAt: new Date().toISOString(),
    updatedBy: { uid: actor.uid, email: actor.email ?? null },
  };
  if ('commissionRate' in terms) {
    data.commissionRate =
      terms.commissionRate === null || terms.commissionRate === undefined
        ? admin.firestore.FieldValue.delete()
        : terms.commissionRate;
  }
  if (terms.commissionMode) data.commissionMode = terms.commissionMode;
  await hqPrivateRef(companyId).set(data, { merge: true });
}

/** 공개 업체 문서에서 지울 칸 — 정산 메모·수수료율·정산 방식·예전 주차장 계약서 주소 */
export function legacyPublicPrivateFields(publicData: FirebaseFirestore.DocumentData | undefined): string[] {
  if (!publicData) return [];
  const keys = ['settlementMemo', 'commissionRate', 'commissionMode'].filter((k) => k in publicData);
  const docs = publicData.verificationDocuments;
  if (docs && typeof docs === 'object' && 'parkingContractUrl' in docs) {
    keys.push('verificationDocuments.parkingContractUrl');
  }
  return keys;
}

/**
 * 공개 문서에 남은 수수료율·정산 방식을 본사 문서로 옮기고, 예전 주차장 계약서 주소(원본 파일 링크)를 지운다.
 * 본사 문서에 이미 값이 있으면(더 최신) 덮어쓰지 않는다. 여러 번 불러도 같다. 정산 메모는 moveLegacySettlementMemo.
 */
export async function moveLegacyCompanyPrivate(
  companyId: string,
  publicData: FirebaseFirestore.DocumentData | undefined,
  actor: { uid: string; email?: string | null }
): Promise<boolean> {
  const memoMoved = await moveLegacySettlementMemo(companyId, publicData, actor);
  const keys = legacyPublicPrivateFields(publicData).filter((k) => k !== 'settlementMemo');
  if (!keys.length) return memoMoved;

  const priv = (await hqPrivateRef(companyId).get()).data() || {};
  const copy: CommissionTerms = {};
  const legacyRate = normalizeCommissionRate(publicData?.commissionRate);
  if (legacyRate !== null && !('commissionRate' in priv)) copy.commissionRate = legacyRate;
  if (
    (publicData?.commissionMode === 'invoice' || publicData?.commissionMode === 'withhold') &&
    !('commissionMode' in priv)
  ) {
    copy.commissionMode = publicData.commissionMode;
  }
  if (Object.keys(copy).length) await writeCommissionTerms(companyId, copy, actor);

  const del: Record<string, unknown> = {};
  for (const k of keys) del[k] = admin.firestore.FieldValue.delete();
  await admin.firestore().collection('companies').doc(companyId).update(del);
  return true;
}

/** 본사 앱이 열릴 때 한 번 부른다 — 남은 공개 정산 메모·수수료율·예전 계약서 주소를 모두 옮긴다 */
export const adminMoveSettlementMemos = onCall(
  { region: 'us-central1', memory: '256MiB', timeoutSeconds: 120 },
  async (request) => {
    const adminUser = assertPlatformAdmin(request);
    const actor = { uid: adminUser.uid, email: adminUser.email };
    const snap = await admin.firestore().collection('companies').get();
    let moved = 0;
    for (const doc of snap.docs) {
      if (await moveLegacyCompanyPrivate(doc.id, doc.data(), actor)) moved += 1;
    }
    return { ok: true as const, moved };
  }
);
