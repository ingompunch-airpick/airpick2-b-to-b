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

/** 본사 앱이 열릴 때 한 번 부른다 — 남은 공개 정산 메모를 모두 옮긴다 */
export const adminMoveSettlementMemos = onCall(
  { region: 'us-central1', memory: '256MiB', timeoutSeconds: 120 },
  async (request) => {
    const adminUser = assertPlatformAdmin(request);
    const actor = { uid: adminUser.uid, email: adminUser.email };
    const snap = await admin.firestore().collection('companies').get();
    let moved = 0;
    for (const doc of snap.docs) {
      if (await moveLegacySettlementMemo(doc.id, doc.data(), actor)) moved += 1;
    }
    return { ok: true as const, moved };
  }
);
