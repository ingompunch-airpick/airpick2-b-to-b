import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { PLATFORM_ADMIN_EMAILS } from '../admin/constants';

/** 한 번에 지급·회수할 수 있는 최대 포인트 — 잘못 친 숫자(0 하나 더)를 막는다 */
const MAX_ADJUST_WON = 100_000;
const REASON_MAX = 100;

/**
 * 본사 포인트 지급·회수 (대표 결정 2026-12-02).
 * - 이용약관 제11조 제4항: 부정 적립·삭제된 후기로 적립한 포인트 회수, 보상 지급 등.
 * - 사유는 꼭 남긴다. 처리한 본사 계정은 uid(byUid)로만 남긴다 — 기록은 회원 본인도 읽을 수 있어 메일 주소는 두지 않는다.
 * - 회수는 남은 잔액까지만. 탈퇴한 회원은 손대지 않는다.
 */
export const adjustMemberPoints = onCall(
  { region: 'asia-northeast3', maxInstances: 5 },
  async (request) => {
    const email =
      typeof request.auth?.token?.email === 'string'
        ? request.auth.token.email.trim().toLowerCase()
        : '';
    if (!email || !(PLATFORM_ADMIN_EMAILS as readonly string[]).includes(email)) {
      throw new HttpsError('permission-denied', '본사 계정만 포인트를 지급·회수할 수 있습니다.');
    }

    const data = (request.data ?? {}) as Record<string, unknown>;
    const uid = String(data.uid ?? '').trim();
    const kind = data.kind === 'grant' || data.kind === 'revoke' ? data.kind : null;
    const won = Math.floor(Number(data.won) || 0);
    const reason = String(data.reason ?? '').trim().slice(0, REASON_MAX);
    const reservationId = String(data.reservationId ?? '').trim().slice(0, 120);

    if (!uid || uid.length > 128 || uid.includes('/')) {
      throw new HttpsError('invalid-argument', '회원을 다시 골라 주세요.');
    }
    if (!kind) throw new HttpsError('invalid-argument', '지급인지 회수인지 골라 주세요.');
    if (won < 1 || won > MAX_ADJUST_WON) {
      throw new HttpsError(
        'invalid-argument',
        `포인트는 1P부터 ${MAX_ADJUST_WON.toLocaleString('ko-KR')}P까지 입력할 수 있어요.`
      );
    }
    if (reason.length < 2) throw new HttpsError('invalid-argument', '사유를 적어 주세요.');

    const db = admin.firestore();
    const accRef = db.doc(`pointAccounts/${uid}`);
    const memberRef = db.doc(`members/${uid}`);

    const balance = await db.runTransaction(async (tx) => {
      const [accSnap, memberSnap] = await Promise.all([tx.get(accRef), tx.get(memberRef)]);
      if (typeof accSnap.data()?.memberDeletedAt === 'string') {
        throw new HttpsError('failed-precondition', '탈퇴한 회원이라 포인트를 바꿀 수 없어요.');
      }
      if (!memberSnap.exists && !accSnap.exists) {
        throw new HttpsError('not-found', '회원 정보를 찾지 못했어요.');
      }
      const current = Math.floor(Number(accSnap.data()?.balance) || 0);
      if (kind === 'revoke' && won > current) {
        throw new HttpsError(
          'failed-precondition',
          `남은 포인트(${current.toLocaleString('ko-KR')}P)보다 많이 회수할 수 없어요.`
        );
      }
      const delta = kind === 'grant' ? won : -won;
      const next = current + delta;
      const now = new Date().toISOString();
      tx.set(accRef, { uid, balance: next, updatedAt: now }, { merge: true });
      tx.set(accRef.collection('entries').doc(), {
        type: kind,
        won: delta,
        reason,
        by: 'hq',
        byUid: request.auth?.uid ?? '',
        ...(reservationId ? { reservationId } : {}),
        balanceAfter: next,
        at: now,
      });
      return next;
    });

    return { ok: true, balance };
  }
);
