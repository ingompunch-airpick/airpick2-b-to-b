import * as admin from 'firebase-admin';
import { createHash } from 'node:crypto';
import { normalizePhoneDigits } from '../utils/phone';

/**
 * 탈퇴한 회원 중 가입 쿠폰을 쓴 사람만, 다시 가입해 쿠폰을 또 받지 못하게 최소한으로 남긴다.
 * 이름·번호 원문은 남기지 않고 해시만 (kakao:카카오 회원번호 / phone:휴대폰 숫자).
 * 클라이언트 규칙이 없어 Functions 만 읽고 쓴다.
 */
const COLLECTION = 'deletedMembers';
/** 개인정보처리방침: 탈퇴 후 1년 보관 */
const KEEP_DAYS = 365;

export function deletedMemberKey(kind: 'kakao' | 'phone', value: string): string {
  return createHash('sha256').update(`airpick:${kind}:${value}`).digest('hex');
}

function db() {
  return admin.firestore();
}

export async function kakaoSubOf(uid: string): Promise<string> {
  if (!uid) return '';
  try {
    const user = await admin.auth().getUser(uid);
    return user.providerData.find((p) => p.providerId === 'oidc.kakao')?.uid || '';
  } catch {
    return '';
  }
}

export async function recordDeletedMemberCoupon(kakaoSub: string, phone: string): Promise<void> {
  const now = Date.now();
  const at = new Date(now).toISOString();
  const expireAt = new Date(now + KEEP_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const keys: string[] = [];
  if (kakaoSub) keys.push(deletedMemberKey('kakao', kakaoSub));
  const digits = normalizePhoneDigits(phone);
  if (digits.length >= 10) keys.push(deletedMemberKey('phone', digits));
  await Promise.all(
    keys.map((key) =>
      db().collection(COLLECTION).doc(key).set({ signupCouponUsed: true, deletedAt: at, expireAt }, { merge: true })
    )
  );
}

/** 이 카카오 계정이나 번호가 탈퇴 전에 가입 쿠폰을 쓴 적이 있나 */
export async function deletedMemberUsedCoupon(uid: string, phone: unknown): Promise<boolean> {
  const keys: string[] = [];
  const sub = await kakaoSubOf(uid);
  if (sub) keys.push(deletedMemberKey('kakao', sub));
  const digits = normalizePhoneDigits(phone);
  if (digits.length >= 10) keys.push(deletedMemberKey('phone', digits));
  if (keys.length === 0) return false;
  const snaps = await Promise.all(keys.map((key) => db().collection(COLLECTION).doc(key).get()));
  return snaps.some((s) => s.exists && s.data()?.signupCouponUsed === true);
}

/** 보관 기간(1년)이 지난 탈퇴 기록 지우기 — 매일 정리 작업에서 부른다 */
export async function purgeExpiredDeletedMembers(nowIso: string): Promise<number> {
  const snap = await db().collection(COLLECTION).where('expireAt', '<=', nowIso).limit(400).get();
  if (snap.empty) return 0;
  const batch = db().batch();
  snap.docs.forEach((d) => batch.delete(d.ref));
  await batch.commit();
  return snap.size;
}
