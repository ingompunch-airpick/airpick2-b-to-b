import * as admin from 'firebase-admin';
import { logger } from 'firebase-functions';
import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { COMPANY_ID_RE, PLATFORM_ADMIN_EMAILS } from './constants';
import {
  resolveEmployeeForVerify,
  resolveLoginPasswordForVerify,
} from './companySecrets';
import {
  partnerCompanyBucket,
  partnerMasterCheckBucket,
  RateLimitedError,
  releasePasswordAttempt,
  reservePasswordAttempt,
} from '../api/passwordAttemptLimit';
import { assertPartnerSessionActive, employeeAuthUid, masterAuthUid } from './employeeAuth';

type LoginLock = Parameters<typeof reservePasswordAttempt>[0];

/**
 * 비밀번호를 대조하기 전에 시도 1회를 먼저 센다 (맞으면 releaseLoginAttempts 로 되돌린다).
 * 잠금에 걸렸으면 화면에 보여 줄 오류로 바꾼다.
 */
async function reserveLoginAttempt(args: LoginLock): Promise<void> {
  try {
    await reservePasswordAttempt(args);
  } catch (err) {
    if (err instanceof RateLimitedError) {
      const minutes = Math.max(1, Math.ceil(err.retryAfterSec / 60));
      throw new HttpsError(
        'resource-exhausted',
        `로그인 시도가 너무 많습니다. ${minutes}분 뒤 다시 시도해 주세요.`
      );
    }
    throw err;
  }
}

/** 먼저 센 시도를 되돌린다. 되돌리기에 실패해도 로그인 결과는 바꾸지 않는다 */
async function releaseLoginAttempts(locks: LoginLock[]): Promise<void> {
  await Promise.all(
    locks.map((lock) =>
      releasePasswordAttempt(lock).catch((e) =>
        logger.warn('partner_login_release_failed', { err: String(e) })
      )
    )
  );
}

function isPlatformAdminToken(request: CallableRequest): boolean {
  const email =
    typeof request.auth?.token?.email === 'string'
      ? request.auth.token.email.trim().toLowerCase()
      : '';
  return !!email && (PLATFORM_ADMIN_EMAILS as readonly string[]).includes(email);
}

async function tryIssueCustomToken(input: {
  uid: string;
  companyId: string;
  partnerRole: 'master' | 'admin' | 'driver';
  employeeId?: string;
  employeeName?: string;
}): Promise<string> {
  try {
    const claims: Record<string, string> = {
      partnerCompanyId: input.companyId,
      partnerRole: input.partnerRole,
    };
    if (input.employeeId) claims.employeeId = input.employeeId;
    if (input.employeeName) claims.employeeName = input.employeeName;
    return await admin.auth().createCustomToken(input.uid, claims);
  } catch (err) {
    console.error('[verifyPartnerLogin] createCustomToken failed:', err);
    throw new HttpsError(
      'failed-precondition',
      '업체 로그인 권한 토큰을 발급하지 못했습니다. 본사에 IAM(Service Account Token Creator) 설정을 요청해 주세요.'
    );
  }
}

function companyPublicFields(companyId: string, company: Record<string, unknown>) {
  return {
    companyId,
    name: String(company.name || companyId),
    phone: typeof company.phone === 'string' ? company.phone : '',
    representative:
      typeof company.representative === 'string' ? company.representative : '',
    status: company.status === 'suspended' ? ('suspended' as const) : ('active' as const),
    is_indoor: company.is_indoor !== false,
    supports_indoor: company.supports_indoor !== false,
    supports_outdoor: company.supports_outdoor === true,
    image_url: typeof company.image_url === 'string' ? company.image_url : '',
  };
}

/**
 * Gate 로그인: 업체 마스터 또는 직원.
 * customToken 필수 — 없으면 예약 list 권한이 없어 대시보드가 비게 됨.
 */
export const verifyPartnerLogin = onCall(
  {
    region: 'us-central1',
    memory: '512MiB',
    timeoutSeconds: 60,
  },
  async (request) => {
    const data = (request.data ?? {}) as { loginId?: unknown; password?: unknown };
    const loginId =
      typeof data.loginId === 'string' ? data.loginId.trim().toLowerCase() : '';
    const password = typeof data.password === 'string' ? data.password.trim() : '';

    if (!loginId || !password) {
      throw new HttpsError('invalid-argument', '아이디와 비밀번호를 입력하세요.');
    }

    // 비밀번호 대입 막기 (IP 헤더는 바꿀 수 있어 쓰지 않는다)
    // - 계정(아이디): 30분 안에 5회 실패 시 그 계정만 10분 잠금
    // - 업체: 그 업체 계정들의 실패 합계가 30분 안에 30회면 업체 전체 10분 잠금 (안전장치)
    // 대조하기 전에 먼저 세고, 로그인에 성공하거나 비밀번호와 무관한 오류면 되돌린다.
    const reserved: LoginLock[] = [];
    const releaseReserved = () => releaseLoginAttempts(reserved.splice(0));
    const reserve = async (lock: LoginLock): Promise<void> => {
      try {
        await reserveLoginAttempt(lock);
      } catch (err) {
        await releaseReserved();
        throw err;
      }
      reserved.push(lock);
    };
    const reservedCompanies = new Set<string>();
    const reserveCompany = async (id: string): Promise<void> => {
      if (reservedCompanies.has(id)) return;
      await reserve({ action: 'partner_login_company', extra: [partnerCompanyBucket(id)] });
      reservedCompanies.add(id);
    };

    await reserve({ action: 'partner_login', valueKey: loginId });
    /** 비밀번호가 틀린 업체 — 실패 로그에 남긴다 */
    let failedCompanyId = '';
    const failLogin = async (error: HttpsError): Promise<never> => {
      logger.warn('partner_login_failed', {
        loginId,
        companyId: failedCompanyId || null,
        reason: error.code,
      });
      throw error;
    };

    const db = admin.firestore();

    // 1) 업체 마스터 (companyId 또는 업체명)
    let companyId = loginId;
    let snap = COMPANY_ID_RE.test(companyId)
      ? await db.collection('companies').doc(companyId).get()
      : null;

    if (!snap || !snap.exists) {
      const all = await db.collection('companies').get();
      const matched = all.docs.find((d) => {
        const name = String(d.data()?.name || '')
          .trim()
          .toLowerCase();
        return name === loginId || d.id.toLowerCase() === loginId;
      });
      if (matched) {
        companyId = matched.id;
        snap = matched;
      }
    }

    if (snap?.exists) {
      const company = snap.data() || {};
      if (company.isOperatorPrimary === false && company.parentCompanyId) {
        await releaseReserved();
        throw new HttpsError(
          'failed-precondition',
          '하위 업체 ID는 로그인할 수 없습니다. 대표 업체 ID로 로그인하세요.'
        );
      }
      if (company.status === 'suspended') {
        await releaseReserved();
        throw new HttpsError(
          'permission-denied',
          '해당 제휴업체 계정은 최고관리자에 의해 [정지] 처리되었습니다.'
        );
      }
      await reserveCompany(companyId);
      const expected = await resolveLoginPasswordForVerify(companyId);
      // 심사용 demo 도 저장된 비밀번호로만 들어온다 (예전 고정 1234·demo1234 허용은 제거)
      if (expected && expected === password) {
        await releaseReserved();
        const customToken = await tryIssueCustomToken({
          uid: masterAuthUid(companyId),
          companyId,
          partnerRole: 'master',
        });
        return {
          ok: true as const,
          kind: 'master' as const,
          customToken,
          ...companyPublicFields(companyId, company as Record<string, unknown>),
        };
      }
      console.warn('[verifyPartnerLogin] master password mismatch', {
        loginId,
        companyId,
        passwordLen: password.length,
      });
      failedCompanyId = companyId;
    }

    // 2) 직원
    const all = await db.collection('companies').get();
    for (const docSnap of all.docs) {
      const cid = docSnap.id;
      const company = docSnap.data() || {};
      if (company.status === 'suspended') continue;
      if (company.isOperatorPrimary === false && company.parentCompanyId) continue;

      const emp = await resolveEmployeeForVerify(cid, loginId);
      if (!emp) continue;
      await reserveCompany(cid);
      if (emp.password !== password) {
        failedCompanyId = cid;
        return failLogin(new HttpsError('permission-denied', '보안 비밀번호가 일치하지 않습니다.'));
      }

      await releaseReserved();
      const customToken = await tryIssueCustomToken({
        uid: employeeAuthUid(cid, emp.id),
        companyId: cid,
        partnerRole: emp.role,
        employeeId: emp.id,
        employeeName: emp.name,
      });

      return {
        ok: true as const,
        kind: 'employee' as const,
        customToken,
        ...companyPublicFields(cid, company as Record<string, unknown>),
        employeeId: emp.id,
        employeeName: emp.name,
        employeeRole: emp.role,
      };
    }

    console.warn('[verifyPartnerLogin] no matching company/employee', {
      loginId,
      passwordLen: password.length,
    });
    return failLogin(new HttpsError('not-found', '일치하는 업체가 없거나 비밀번호가 다릅니다.'));
  }
);

export async function assertCanManageEmployees(
  request: CallableRequest,
  companyId: string,
  masterPassword?: string
): Promise<void> {
  if (isPlatformAdminToken(request)) return;

  const token = request.auth?.token;
  const tokenCompany =
    typeof token?.partnerCompanyId === 'string' ? token.partnerCompanyId : '';
  const role = typeof token?.partnerRole === 'string' ? token.partnerRole : '';
  if (tokenCompany === companyId && (role === 'master' || role === 'admin')) {
    await assertPartnerSessionActive(request.auth?.uid || '', token ?? {});
    return;
  }

  // custom token 미발급 환경: 마스터 비밀번호로 대체 인증 — 업체 기준 5회 실패 시 30분 잠금
  const pw = typeof masterPassword === 'string' ? masterPassword.trim() : '';
  if (pw) {
    const lock = {
      action: 'partner_master_check' as const,
      extra: [partnerMasterCheckBucket(companyId)],
    };
    await reserveLoginAttempt(lock);
    const expected = await resolveLoginPasswordForVerify(companyId);
    if (expected && expected === pw) {
      await releaseLoginAttempts([lock]);
      return;
    }
    logger.warn('partner_master_password_failed', { companyId });
  }

  throw new HttpsError(
    'permission-denied',
    '직원 관리 권한이 없습니다. 업체 마스터로 Gate 로그인했거나, 마스터 비밀번호를 확인하세요.'
  );
}
