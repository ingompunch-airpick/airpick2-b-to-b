import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';

/**
 * 회원 예약 본인 확인 — 회원은 로그인, 비회원은 비밀번호 (2026-12-14).
 *
 * 회원으로 접수한 예약(memberProvider 표시)만 로그인으로 연다.
 * 비회원 예약은 같은 아이디로 로그인해도(익명 → 카카오 연결) 비밀번호로만 연다.
 * 익명(임시) 로그인은 본인 확인으로 쓰지 않는다. 카카오·구글 등 회원 로그인이면 된다.
 */

type HeaderReq = {
  get?: (name: string) => string | undefined;
  headers?: Record<string, string | string[] | undefined>;
};

/** 예약이 회원으로 접수됐는지 — 이 표시가 있으면 비밀번호가 없다 */
export function isMemberReservation(data: Record<string, unknown> | undefined): boolean {
  const provider = String(data?.memberProvider ?? '').trim();
  const owner = String(data?.userId ?? '').trim();
  return Boolean(provider) && Boolean(owner) && owner !== 'guest';
}

/** 검증된 토큰 정보로 판단 (테스트용으로 분리) */
export function tokenOwnsMemberReservation(
  token: { uid?: string; signInProvider?: string } | null,
  data: Record<string, unknown> | undefined
): boolean {
  if (!token || !token.uid) return false;
  if (!isMemberReservation(data)) return false;
  const provider = String(token.signInProvider ?? '').trim();
  if (!provider || provider === 'anonymous') return false;
  return token.uid === String(data?.userId ?? '').trim();
}

function readBearer(req: HeaderReq): string {
  const fromGet = typeof req.get === 'function' ? req.get('authorization') : undefined;
  if (fromGet) return fromGet;
  const raw = req.headers?.authorization ?? req.headers?.Authorization;
  if (Array.isArray(raw)) return String(raw[0] || '');
  return String(raw || '');
}

/** 요청의 로그인 토큰이 이 회원 예약의 주인인지 */
export async function requestOwnsMemberReservation(
  req: HeaderReq,
  data: Record<string, unknown> | undefined
): Promise<boolean> {
  if (!isMemberReservation(data)) return false;
  const match = readBearer(req).match(/^Bearer\s+(\S+)$/i);
  if (!match) return false;
  try {
    const decoded = await admin.auth().verifyIdToken(match[1]);
    return tokenOwnsMemberReservation(
      { uid: decoded.uid, signInProvider: decoded.firebase?.sign_in_provider },
      data
    );
  } catch (err) {
    logger.warn('memberOwner_token_rejected', { err });
    return false;
  }
}
