import * as admin from 'firebase-admin';
import { staffCancelRefundRatio } from '../payments/refundPolicy';

/** 사용 단위. 클라이언트 접수 화면과 같아야 한다. (대표 결정 2026-12-02, 이전 5,000) */
export const POINT_STEP_WON = 1000;

/*
 * 포인트 적립 종료 (대표 결정 2026-12-14): 출고·후기 1,000P 적립과 그 되돌리기를 없앴다.
 * 남은 포인트는 상품권으로 지급하고 잔액을 정리한다(이용약관 제11조).
 * 사용(접수 시 차감)·취소 시 환원·복구 시 재차감·본사 지급/회수는 그대로 둔다.
 */

function kakaoUid(data: FirebaseFirestore.DocumentData): string | null {
  const uid = String(data.userId || '').trim();
  if (!uid || uid === 'guest') return null;
  if (data.memberProvider !== 'kakao') return null;
  return uid;
}

function accountRef(uid: string) {
  return admin.firestore().doc(`pointAccounts/${uid}`);
}

/** 포인트는 에어픽 사이트 예약에만 쓰고 쌓는다 (업체 앱·홈페이지 예약 제외) */
function isAirpickB2cBooking(data: FirebaseFirestore.DocumentData): boolean {
  return String(data.createdBy || '').trim() === 'airpick-b2c';
}

/**
 * 실제 카카오 회원인지 members 문서로 확인한다.
 * 예약 문서의 memberProvider·userId 는 손님 브라우저가 넣는 값이라 그것만 믿으면
 * 아무 계정이나 「카카오 회원」으로 꾸며 포인트를 쓰거나 받을 수 있다.
 * 트랜잭션 안에서 쓰기 전에 불러야 한다(읽기 먼저).
 */
async function verifiedKakaoUid(
  tx: FirebaseFirestore.Transaction,
  data: FirebaseFirestore.DocumentData
): Promise<string | null> {
  const uid = kakaoUid(data);
  if (!uid) return null;
  const member = await tx.get(admin.firestore().doc(`members/${uid}`));
  if (!member.exists || String(member.data()?.provider || '') !== 'kakao') return null;
  return uid;
}

/** 탈퇴한 회원 — 포인트가 소멸했으니 적립·회수·환원을 더 하지 않는다. */
function isDeletedAccount(acc: FirebaseFirestore.DocumentSnapshot): boolean {
  return typeof acc.data()?.memberDeletedAt === 'string';
}

/**
 * 접수 문서의 totalPrice 는 포인트 적용 전 금액이다.
 * 잔액이 되면 그 금액을 빼고 pointSpentWon 을 남긴다. 아니면 금액을 그대로 둔다.
 * 반환값은 알림톡·시트가 읽을 문서다.
 */
export async function settlePointSpendOnCreate(
  reservationId: string,
  after: FirebaseFirestore.DocumentData
): Promise<FirebaseFirestore.DocumentData> {
  const db = admin.firestore();
  const ref = db.doc(`reservations/${reservationId}`);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return after;
    const current = snap.data() || {};
    if (current.pointSpendSettled === true) return current;

    const requested = Math.floor(Number(current.pointSpendWon) || 0);
    const forged =
      typeof current.pointsEarnedWon === 'number' ||
      current.pointRefunded === true ||
      requested > 0;
    // pointSpentWon(쓴 포인트)도 서버만 쓰는 값 — 손님이 넣어 오면 지운다
    if (
      !forged &&
      !('pointSpendWon' in current) &&
      !('pointsEarnedWon' in current) &&
      !('pointSpentWon' in current)
    ) {
      return current;
    }

    const updates: Record<string, unknown> = { pointSpendSettled: true };
    if ('pointsEarnedWon' in current) {
      updates.pointsEarnedWon = admin.firestore.FieldValue.delete();
    }
    if ('pointRefunded' in current) {
      updates.pointRefunded = admin.firestore.FieldValue.delete();
    }

    const uid = isAirpickB2cBooking(current) ? await verifiedKakaoUid(tx, current) : null;
    const gross = Math.max(0, Math.floor(Number(current.totalPrice) || 0));
    const stepOk = requested >= POINT_STEP_WON && requested % POINT_STEP_WON === 0 && requested <= gross;
    let applied = 0;

    if (uid && stepOk) {
      const accRef = accountRef(uid);
      const accSnap = await tx.get(accRef);
      const balance = Math.floor(Number(accSnap.data()?.balance) || 0);
      if (balance >= requested) {
        applied = requested;
        const nextBalance = balance - requested;
        const now = new Date().toISOString();
        tx.set(accRef, { uid, balance: nextBalance, updatedAt: now }, { merge: true });
        tx.set(accRef.collection('entries').doc(`spend_${reservationId}`), {
          type: 'spend',
          won: -requested,
          reservationId,
          balanceAfter: nextBalance,
          at: now,
        });
        updates.totalPrice = gross - requested;
        updates.pointSpentWon = requested;
      }
    }

    updates.pointSpendWon = admin.firestore.FieldValue.delete();
    if (applied === 0 && 'pointSpentWon' in current) {
      updates.pointSpentWon = admin.firestore.FieldValue.delete();
    }

    tx.update(ref, updates as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>);

    const next: FirebaseFirestore.DocumentData = { ...current, pointSpendSettled: true };
    delete next.pointSpendWon;
    delete next.pointsEarnedWon;
    delete next.pointRefunded;
    if (applied > 0) {
      next.totalPrice = gross - requested;
      next.pointSpentWon = requested;
    } else {
      delete next.pointSpentWon;
    }
    return next;
  });
}

async function refundSpend(reservationId: string): Promise<void> {
  const db = admin.firestore();
  const ref = db.doc(`reservations/${reservationId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || String(data.status || '') !== 'cancelled') return;
    if (data.pointRefunded === true) return;

    // 결제 예약을 부분 환불했으면 포인트도 같은 비율만 (대표 결정 2026-11-27)
    // 업체가 받은 손님 요청 취소는 결제 환불이 이 직후에 기록되므로 같은 규정으로 미리 계산한다
    const refundRatio =
      typeof data.paymentRefund?.ratio === 'number'
        ? Math.max(0, Math.min(1, data.paymentRefund.ratio))
        : data.payment?.status === 'paid'
          ? staffCancelRefundRatio(data.cancelledBy, data.departureDate, data.departureTime)
          : 1;
    const uid = kakaoUid(data);
    // 실제로 빠져나간 포인트(spend_ 기록)만 돌려준다 — 예약 문서 숫자만 믿으면 꾸민 값으로 포인트가 생긴다
    let spentRecorded = 0;
    if (uid) {
      const spendEntry = await tx.get(accountRef(uid).collection('entries').doc(`spend_${reservationId}`));
      spentRecorded = spendEntry.exists ? Math.max(0, -Math.floor(Number(spendEntry.data()?.won) || 0)) : 0;
    }
    const spentOnDoc = Math.floor(Number(data.pointSpentWon) || 0);
    const spent = Math.floor(Math.min(spentOnDoc, spentRecorded) * refundRatio);
    if (uid && spent > 0) {
      const accRef = accountRef(uid);
      const accSnap = await tx.get(accRef);
      if (isDeletedAccount(accSnap)) {
        tx.update(ref, { pointRefunded: true });
        return;
      }
      const balance = Math.floor(Number(accSnap.data()?.balance) || 0);
      const nextBalance = balance + spent;
      const now = new Date().toISOString();
      tx.set(accRef, { uid, balance: nextBalance, updatedAt: now }, { merge: true });
      tx.set(accRef.collection('entries').doc(`refund_${reservationId}`), {
        type: 'refund',
        won: spent,
        reservationId,
        balanceAfter: nextBalance,
        at: now,
      });
    }
    if (spent > 0 || Number(data.pointSpentWon) > 0) tx.update(ref, { pointRefunded: true });
  });
}

/**
 * 취소했다가 업체가 「접수 복구」하면 — 취소 때 손님에게 돌려준 포인트를 다시 뺀다 (대표 결정 2026-12-02).
 * 예약은 포인트 할인된 금액 그대로 살아나므로, 돌려준 포인트를 그대로 두면 두 번 쓰게 된다.
 */
async function reapplySpendOnRestore(reservationId: string): Promise<void> {
  const db = admin.firestore();
  const ref = db.doc(`reservations/${reservationId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || String(data.status || '') === 'cancelled') return;
    if (data.pointRefunded !== true) return;

    const uid = kakaoUid(data);
    if (uid) {
      const accRef = accountRef(uid);
      const [refundSnap, accSnap] = await Promise.all([
        tx.get(accRef.collection('entries').doc(`refund_${reservationId}`)),
        tx.get(accRef),
      ]);
      const refunded = refundSnap.exists ? Math.max(0, Math.floor(Number(refundSnap.data()?.won) || 0)) : 0;
      if (refunded > 0 && !isDeletedAccount(accSnap)) {
        const balance = Math.floor(Number(accSnap.data()?.balance) || 0);
        const taken = Math.min(balance, refunded);
        const nextBalance = balance - taken;
        const now = new Date().toISOString();
        tx.set(accRef, { uid, balance: nextBalance, updatedAt: now }, { merge: true });
        tx.set(accRef.collection('entries').doc(), {
          type: 'restore',
          won: -taken,
          reservationId,
          balanceAfter: nextBalance,
          at: now,
        });
      }
    }
    tx.update(ref, { pointRefunded: admin.firestore.FieldValue.delete() });
  });
}

/** 취소하면 사용한 포인트를 되돌리고, 복구하면 다시 뺀다. (출고 적립은 2026-12-14 종료) */
export async function syncPointsOnReservationUpdate(
  reservationId: string,
  before: FirebaseFirestore.DocumentData,
  after: FirebaseFirestore.DocumentData
): Promise<void> {
  const becameCancelled = String(before.status || '') !== 'cancelled' && String(after.status || '') === 'cancelled';
  if (becameCancelled) await refundSpend(reservationId);

  const restored = String(before.status || '') === 'cancelled' && String(after.status || '') !== 'cancelled';
  if (restored) await reapplySpendOnRestore(reservationId);
}
