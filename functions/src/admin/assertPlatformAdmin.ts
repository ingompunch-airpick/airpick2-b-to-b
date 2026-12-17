import { HttpsError } from 'firebase-functions/v2/https';
import type { CallableRequest } from 'firebase-functions/v2/https';
import { isPlatformAdminClaims } from './constants';

export function assertPlatformAdmin(request: CallableRequest): {
  uid: string;
  email: string;
} {
  const auth = request.auth;
  if (!auth) {
    throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  }
  const email = typeof auth.token.email === 'string' ? auth.token.email.trim().toLowerCase() : '';
  if (!isPlatformAdminClaims(auth.token)) {
    throw new HttpsError('permission-denied', '본사 관리자만 수행할 수 있습니다. (이메일 인증한 본사 계정)');
  }
  return { uid: auth.uid, email };
}
