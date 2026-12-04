import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { COMPANY_ID_RE } from './constants';
import { writeCompanyEmployees, readSecretEmployees } from './companySecrets';
import { assertCanManageEmployees } from './verifyPartnerLogin';
import { employeeIdsToLogOut, legacyPasswordsFromPublic, planEmployeeSave } from './employeeSavePlan';
import { revokeEmployeeSessions } from './employeeAuth';

/**
 * 업체 직원 목록 저장 — 비밀번호는 secrets, 공개 문서에는 id/name/loginId/role 만.
 */
export const upsertCompanyEmployees = onCall(
  {
    region: 'us-central1',
    memory: '256MiB',
    timeoutSeconds: 60,
  },
  async (request) => {
    const data = (request.data ?? {}) as {
      companyId?: unknown;
      employees?: unknown;
      masterPassword?: unknown;
    };
    const companyId =
      typeof data.companyId === 'string' ? data.companyId.trim().toLowerCase() : '';
    if (!COMPANY_ID_RE.test(companyId)) {
      throw new HttpsError('invalid-argument', 'companyId 형식이 올바르지 않습니다.');
    }

    const masterPassword =
      typeof data.masterPassword === 'string' ? data.masterPassword : undefined;
    await assertCanManageEmployees(request, companyId, masterPassword);

    const existingSecrets = await readSecretEmployees(companyId);
    const secretPasswords = new Map(existingSecrets.map((e) => [e.loginId, e.password]));
    const companySnap = await admin.firestore().collection('companies').doc(companyId).get();
    const legacyPasswords = legacyPasswordsFromPublic(companySnap.data()?.employees);

    const plan = planEmployeeSave(data.employees, secretPasswords, legacyPasswords);
    if (!plan.ok) {
      throw new HttpsError('invalid-argument', plan.error);
    }
    const { employees, skipped } = plan;
    if (skipped.length > 0) {
      console.warn('[upsertCompanyEmployees] 비밀번호 없는 직원 제외', { companyId, skipped });
    }

    // 저장 전 직원: secrets + 예전 공개 목록에만 남은 직원(비밀번호 없는 직원 포함)
    const publicBefore = Array.isArray(companySnap.data()?.employees)
      ? (companySnap.data()?.employees as Record<string, unknown>[])
      : [];
    const before: { id: string; password?: string }[] = existingSecrets.map((e) => ({
      id: e.id,
      password: e.password,
    }));
    for (const p of publicBefore) {
      const id = typeof p?.id === 'string' ? p.id.trim() : '';
      if (id && !before.some((b) => b.id === id)) before.push({ id });
    }

    await writeCompanyEmployees(companyId, employees);

    // 빠진 직원·비밀번호가 바뀐 직원은 이미 로그인한 기기도 끊는다
    const logOutIds = employeeIdsToLogOut(before, employees);
    const loggedOut = logOutIds.length ? await revokeEmployeeSessions(companyId, logOutIds) : 0;

    return {
      ok: true as const,
      companyId,
      count: employees.length,
      skipped,
      loggedOut,
      employees: employees.map((e) => ({ id: e.id, name: e.name, loginId: e.loginId, role: e.role })),
    };
  }
);
