import * as admin from 'firebase-admin';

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
