import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { COMPANY_ID_RE } from './constants';
import { writeCompanyEmployees, readSecretEmployees } from './companySecrets';
import { assertCanManageEmployees } from './verifyPartnerLogin';
import { legacyPasswordsFromPublic, planEmployeeSave } from './employeeSavePlan';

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

    await writeCompanyEmployees(companyId, employees);
    return {
      ok: true as const,
      companyId,
      count: employees.length,
      skipped,
      employees: employees.map((e) => ({ id: e.id, name: e.name, loginId: e.loginId, role: e.role })),
    };
  }
);
