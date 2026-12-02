import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { kakaoSubOf, recordDeletedMemberCoupon } from './deletedMembers';

/** 진행 중으로 보는 상태 — 이 예약이 끝나야 탈퇴할 수 있다 */
const ACTIVE = new Set(['pending', 'pending_in', 'completed_in', 'request_out']);

function won(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * 카카오 회원 탈퇴 (손님 사이트 마이페이지).
 * - 진행 중인 예약이 있으면 막는다 (끝난 뒤 탈퇴).
 * - 가입 쿠폰을 쓴 회원만 해시로 남겨 재가입 쿠폰을 막는다.
 * - 회원 정보·광고 동의 기록을 지우고 로그인 계정을 삭제한다.
 * - 포인트는 소멸한다. 잔액·적립 내역을 지우고, 탈퇴 표시만 남겨 이후 적립이 다시 생기지 않게 한다
 *   (이용약관 제11조 제7항, 개인정보처리방침 제3조).
 * - 예약·결제 기록은 개인정보처리방침의 보관 기간 동안 남는다 (예약 문서는 건드리지 않음).
 */
export const deleteMyAccount = onCall({ region: 'asia-northeast3', maxInstances: 5 }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  if (request.auth.token.firebase?.sign_in_provider !== 'oidc.kakao') {
    throw new HttpsError('permission-denied', '카카오 회원만 탈퇴할 수 있습니다.');
  }
  const uid = request.auth.uid;
  const db = admin.firestore();

  const reservations = await db.collection('reservations').where('userId', '==', uid).limit(200).get();
  const active = reservations.docs.filter((d) => {
    const data = d.data();
    if (!ACTIVE.has(String(data.status || ''))) return false;
    return (data.payment as { status?: string } | undefined)?.status !== 'awaiting';
  });
  if (active.length > 0) {
    throw new HttpsError(
      'failed-precondition',
      '진행 중인 예약이 있어 지금은 탈퇴할 수 없어요. 예약이 끝난 뒤 탈퇴해 주세요.'
    );
  }

  const couponUsed = reservations.docs.some((d) => {
    const data = d.data();
    if (won(data.signupCouponWon) === 0) return false;
    const cancelled = /cancel/i.test(String(data.status || ''));
    const refundRatio = (data.paymentRefund as { ratio?: number } | undefined)?.ratio;
    return !cancelled || (typeof refundRatio === 'number' && refundRatio < 1);
  });

  const memberRef = db.collection('members').doc(uid);
  const member = await memberRef.get();
  if (couponUsed) {
    const latestPhone = reservations.docs.map((d) => String(d.data().phone || '')).find(Boolean) || '';
    await recordDeletedMemberCoupon(await kakaoSubOf(uid), String(member.data()?.phone || latestPhone));
  }

  const logs = await memberRef.collection('consentLogs').limit(500).get();
  const batch = db.batch();
  logs.docs.forEach((d) => batch.delete(d.ref));
  batch.delete(memberRef);
  const pointAccountRef = db.collection('pointAccounts').doc(uid);
  batch.set(pointAccountRef, { uid, balance: 0, memberDeletedAt: new Date().toISOString() });
  await batch.commit();

  await db.recursiveDelete(pointAccountRef.collection('entries')).catch((err) => {
    console.error('[deleteMyAccount] point entries delete failed', {
      uid,
      err: err instanceof Error ? err.message : String(err),
    });
  });

  await admin.auth().deleteUser(uid).catch((err) => {
    console.error('[deleteMyAccount] auth delete failed', { uid, err: err instanceof Error ? err.message : String(err) });
    throw new HttpsError('internal', '탈퇴를 마치지 못했습니다. 잠시 후 다시 시도해 주세요.');
  });

  console.log('[deleteMyAccount] done', { uid, couponUsed, reservations: reservations.size });
  return { ok: true };
});
