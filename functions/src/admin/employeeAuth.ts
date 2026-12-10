import * as admin from 'firebase-admin';
import { HttpsError } from 'firebase-functions/v2/https';

/**
 * 직원 로그인 계정 uid — verifyPartnerLogin 이 커스텀 토큰을 만들 때와 같은 규칙이어야 한다.
 */
export function employeeAuthUid(companyId: string, employeeId: string): string {
  return `emp_${companyId}_${employeeId}`.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 128);
}

/**
 * 직원 목록에서 빠졌거나 비밀번호가 바뀐 직원의 로그인을 끊는다.
 * 이미 로그인한 폰도 늦어도 1시간 안에(토큰 갱신 때) 로그아웃된다.
 * 데이터 접근은 Firestore 규칙(employeeIds)이 바로 막는다.
 */
export async function revokeEmployeeSessions(
  companyId: string,
  employeeIds: string[]
): Promise<number> {
  let revoked = 0;
  for (const id of employeeIds) {
    const uid = employeeAuthUid(companyId, id);
    try {
      await admin.auth().revokeRefreshTokens(uid);
      revoked += 1;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      // 한 번도 로그인하지 않은 직원은 계정이 없다 — 끊을 것도 없음
      if (code !== 'auth/user-not-found') {
        console.warn('[revokeEmployeeSessions] revoke failed', { companyId, id, code });
      }
    }
  }
  return revoked;
}

/** 업체 마스터 로그인 계정 uid — verifyPartnerLogin 과 같은 규칙 */
export function masterAuthUid(companyId: string): string {
  return `partner_${companyId}`;
}

/** 마스터 비밀번호가 바뀌면 그 업체 마스터로 로그인한 기기를 끊는다 (늦어도 1시간 안에 토큰 갱신이 거절됨) */
export async function revokeMasterSessions(companyId: string): Promise<boolean> {
  try {
    await admin.auth().revokeRefreshTokens(masterAuthUid(companyId));
    return true;
  } catch (err) {
    const code = (err as { code?: string })?.code || '';
    if (code !== 'auth/user-not-found') {
      console.warn('[revokeMasterSessions] revoke failed', { companyId, code });
    }
    return false;
  }
}

type PartnerToken = { uid?: string; auth_time?: number; partnerCompanyId?: unknown; employeeId?: unknown };

/**
 * 업체·직원 토큰으로 함수를 부를 때 — 토큰이 아직 유효해도(최대 1시간)
 * 지운 직원이거나 끊긴 로그인(직원 삭제·비밀번호 변경)이면 거절한다.
 */
export async function assertPartnerSessionActive(uid: string, token: PartnerToken): Promise<void> {
  const companyId = typeof token.partnerCompanyId === 'string' ? token.partnerCompanyId : '';
  if (!companyId) return;
  const denied = () =>
    new HttpsError('permission-denied', '로그인이 끝난 계정입니다. 다시 로그인해 주세요.');

  if (typeof token.employeeId === 'string' && token.employeeId) {
    const snap = await admin.firestore().doc(`companies/${companyId}`).get();
    const ids = snap.get('employeeIds');
    if (Array.isArray(ids) && !ids.includes(token.employeeId)) throw denied();
  }

  const user = await admin.auth().getUser(uid).catch(() => null);
  const validAfterMs = user?.tokensValidAfterTime ? Date.parse(user.tokensValidAfterTime) : 0;
  const authTimeMs = (Number(token.auth_time) || 0) * 1000;
  if (validAfterMs && authTimeMs && authTimeMs < validAfterMs) throw denied();
}
