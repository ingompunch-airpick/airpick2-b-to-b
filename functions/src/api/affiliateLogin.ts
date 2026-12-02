import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import {
  assertPasswordAttemptAllowed,
  clientIpFromRequest,
  RateLimitedError,
  recordPasswordFailure,
} from './passwordAttemptLimit';

const CODE_RE = /^[a-z0-9_]{3,16}$/;

async function tryIssueAffiliateToken(code: string): Promise<string> {
  try {
    return await admin.auth().createCustomToken(`affiliate_${code}`, {
      role: 'affiliate',
      affiliateCode: code,
    });
  } catch (err) {
    console.error('[affiliateLogin] createCustomToken failed:', err);
    throw new HttpsError(
      'failed-precondition',
      '제휴 로그인 토큰을 발급하지 못했습니다. 본사에 IAM 설정을 요청해 주세요.'
    );
  }
}

/**
 * 제휴 실적 포털 로그인 — 코드 + 비밀번호 → custom token.
 * 주차 Gate / companies 계정과 무관.
 */
export const affiliateLogin = onCall(
  {
    region: 'us-central1',
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (request) => {
    const data = (request.data ?? {}) as { code?: unknown; password?: unknown };
    const code =
      typeof data.code === 'string' ? data.code.trim().toLowerCase() : '';
    const password = typeof data.password === 'string' ? data.password.trim() : '';

    if (!CODE_RE.test(code) || !password) {
      throw new HttpsError('invalid-argument', '코드와 비밀번호를 입력하세요.');
    }

    // 비밀번호 대입 막기 — IP·코드별 10회 틀리면 10분 잠금
    const ip = clientIpFromRequest(
      (request.rawRequest ?? {}) as Parameters<typeof clientIpFromRequest>[0]
    );
    try {
      await assertPasswordAttemptAllowed({ action: 'affiliate_login', ip, valueKey: code });
    } catch (err) {
      if (err instanceof RateLimitedError) {
        const minutes = Math.max(1, Math.ceil(err.retryAfterSec / 60));
        throw new HttpsError('resource-exhausted', `로그인 시도가 너무 많습니다. ${minutes}분 뒤 다시 시도해 주세요.`);
      }
      throw err;
    }
    const failLogin = async (): Promise<never> => {
      await recordPasswordFailure({ action: 'affiliate_login', ip, valueKey: code }).catch((e) =>
        console.warn('[affiliateLogin] failure record skipped', e)
      );
      // 없는 코드와 틀린 비밀번호를 같은 응답으로 — 어떤 코드가 있는지 알아낼 수 없게
      throw new HttpsError('permission-denied', '제휴 코드 또는 비밀번호가 올바르지 않습니다.');
    };
    const db = admin.firestore();
    const [affSnap, secretSnap] = await Promise.all([
      db.doc(`affiliates/${code}`).get(),
      db.doc(`affiliateSecrets/${code}`).get(),
    ]);

    if (!affSnap.exists) {
      return failLogin();
    }

    const aff = affSnap.data() || {};
    if (String(aff.status || '') === 'suspended') {
      throw new HttpsError(
        'permission-denied',
        '이 제휴 계정은 정지되었습니다. 본사에 문의해 주세요.'
      );
    }

    const expected =
      typeof secretSnap.data()?.password === 'string'
        ? String(secretSnap.data()?.password).trim()
        : '';
    if (!expected || expected !== password) {
      return failLogin();
    }

    const customToken = await tryIssueAffiliateToken(code);
    return {
      ok: true as const,
      customToken,
      code,
      name: String(aff.name || code),
    };
  }
);
