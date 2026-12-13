import * as admin from 'firebase-admin';
import { staffCancelRefundRatio } from '../payments/refundPolicy';

/** 사용 단위. 클라이언트 접수 화면과 같아야 한다. (대표 결정 2026-12-02, 이전 5,000) */
export const POINT_STEP_WON = 1000;

/** 후기 적립. 카카오 회원 예약 1건당 한 번 (대표 결정 2026-12-01). */
export const REVIEW_POINT_WON = 1000;

/** 출고 완료 적립 — 금액과 관계없이 1건당 1,000P (대표 결정 2026-12-02, 이전 5%). */
export const CHECKOUT_POINT_WON = 1000;

/**
 * 포인트 적립 종료 (대표 결정 2026-12-14). 출고·후기 적립을 더 하지 않는다.
 * 남은 포인트는 상품권으로 지급하고 잔액을 0으로 정리한다. 사용·환원·회수 로직은 그대로 둔다.
 */
export const POINT_EARNING_ENDED = true;

/** 출고 완료 적립액. 0원 예약(전액 포인트·무료)은 적립하지 않는다. */
export function pointsEarnedWon(totalPrice: number): number {
  const total = Math.max(0, Math.floor(Number(totalPrice) || 0));
  return total > 0 ? CHECKOUT_POINT_WON : 0;
}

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

async function earnOnCheckout(reservationId: string): Promise<void> {
  if (POINT_EARNING_ENDED) return;
  const db = admin.firestore();
  const ref = db.doc(`reservations/${reservationId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || String(data.status || '') !== 'completed_out') return;
    if (typeof data.pointsEarnedWon === 'number') return;
    if (!isAirpickB2cBooking(data)) return;

    const uid = await verifiedKakaoUid(tx, data);
    const earned = uid ? pointsEarnedWon(Number(data.totalPrice) || 0) : 0;
    if (!uid || earned < 1) return;

    const accRef = accountRef(uid);
    const accSnap = await tx.get(accRef);
    if (isDeletedAccount(accSnap)) return;
    const balance = Math.floor(Number(accSnap.data()?.balance) || 0);
    const nextBalance = balance + earned;
    const now = new Date().toISOString();
    tx.set(accRef, { uid, balance: nextBalance, updatedAt: now }, { merge: true });
    tx.set(accRef.collection('entries').doc(), {
      type: 'earn',
      won: earned,
      reservationId,
      balanceAfter: nextBalance,
      at: now,
    });
    tx.update(ref, { pointsEarnedWon: earned });
  });
}

/**
 * 후기 적립 — 카카오 회원이 예약한 건에만, 예약 1건당 한 번.
 * 적립 기록 문서 id 를 review_{예약id} 로 고정해 두 번 쌓이지 않게 한다.
 * 적립한 포인트(원)를 돌려준다. 대상이 아니거나 이미 받았으면 0.
 */
export async function earnOnReview(reservationId: string): Promise<number> {
  if (POINT_EARNING_ENDED) return 0;
  const db = admin.firestore();
  const ref = db.doc(`reservations/${reservationId}`);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || !isAirpickB2cBooking(data)) return 0;
    const uid = await verifiedKakaoUid(tx, data);
    if (!uid) return 0;

    const accRef = accountRef(uid);
    const entryRef = accRef.collection('entries').doc(`review_${reservationId}`);
    const [accSnap, entrySnap] = await Promise.all([tx.get(accRef), tx.get(entryRef)]);
    if (entrySnap.exists || isDeletedAccount(accSnap)) return 0;

    const balance = Math.floor(Number(accSnap.data()?.balance) || 0);
    const nextBalance = balance + REVIEW_POINT_WON;
    const now = new Date().toISOString();
    tx.set(accRef, { uid, balance: nextBalance, updatedAt: now }, { merge: true });
    tx.set(entryRef, {
      type: 'review',
      won: REVIEW_POINT_WON,
      reservationId,
      balanceAfter: nextBalance,
      at: now,
    });
    tx.update(ref, { reviewPointsWon: REVIEW_POINT_WON });
    return REVIEW_POINT_WON;
  });
}

async function reverseEarn(reservationId: string): Promise<void> {
  const db = admin.firestore();
  const ref = db.doc(`reservations/${reservationId}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data();
    if (!data || String(data.status || '') === 'completed_out') return;
    if (typeof data.pointsEarnedWon !== 'number') return;

    const earned = Math.floor(data.pointsEarnedWon);
    const uid = kakaoUid(data);
    if (uid && earned > 0) {
      const accRef = accountRef(uid);
      const accSnap = await tx.get(accRef);
      if (isDeletedAccount(accSnap)) {
        tx.update(ref, { pointsEarnedWon: admin.firestore.FieldValue.delete() });
        return;
      }
      const balance = Math.floor(Number(accSnap.data()?.balance) || 0);
      const nextBalance = balance - earned;
      const now = new Date().toISOString();
      tx.set(accRef, { uid, balance: nextBalance, updatedAt: now }, { merge: true });
      tx.set(accRef.collection('entries').doc(), {
        type: 'reverse',
        won: -earned,
        reservationId,
        balanceAfter: nextBalance,
        at: now,
      });
    }
    tx.update(ref, { pointsEarnedWon: admin.firestore.FieldValue.delete() });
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

/** 출고 완료에 적립하고, 되돌리면 빼고, 취소하면 사용한 포인트를 되돌리고, 복구하면 다시 뺀다. */
export async function syncPointsOnReservationUpdate(
  reservationId: string,
  before: FirebaseFirestore.DocumentData,
  after: FirebaseFirestore.DocumentData
): Promise<void> {
  const wasOut = String(before.status || '') === 'completed_out';
  const isOut = String(after.status || '') === 'completed_out';
  if (!wasOut && isOut) await earnOnCheckout(reservationId);
  if (wasOut && !isOut) await reverseEarn(reservationId);

  const becameCancelled = String(before.status || '') !== 'cancelled' && String(after.status || '') === 'cancelled';
  if (becameCancelled) await refundSpend(reservationId);

  const restored = String(before.status || '') === 'cancelled' && String(after.status || '') !== 'cancelled';
  if (restored) await reapplySpendOnRestore(reservationId);
}
