import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { COMPANY_ID_RE } from './constants';
import { writeCompanyEmployees, readSecretEmployees } from './companySecrets';
import { assertCanManageEmployees } from './verifyPartnerLogin';
import {
  applyEmployeeChange,
  currentEmployeesFrom,
  employeeIdsToLogOut,
  parseEmployeeOp,
} from './employeeSavePlan';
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
      op?: unknown;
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
    const companySnap = await admin.firestore().collection('companies').doc(companyId).get();
    const publicBefore = companySnap.data()?.employees;
    const current = currentEmployeesFrom(existingSecrets, publicBefore);

    // 앱이 들고 있던 목록으로 덮어쓰지 않는다 — 한 명 추가·삭제만 반영 (예전 앱은 목록 차이로 짐작)
    const op = parseEmployeeOp(data.op);
    const plan = applyEmployeeChange(current, op, data.employees);
    if (!plan.ok) {
      throw new HttpsError('invalid-argument', plan.error);
    }
    const { employees, skipped, ignoredStale } = plan;
    if (skipped.length > 0) {
      console.warn('[upsertCompanyEmployees] 비밀번호 없는 직원 제외', { companyId, skipped });
    }
    if (ignoredStale?.length) {
      console.warn('[upsertCompanyEmployees] 오래된 목록 — 빠진 직원은 지우지 않음', {
        companyId,
        ignoredStale,
        hasOp: !!op,
      });
    }

    // 새로 들어온 로그인 ID가 다른 업체 아이디·직원과 겹치면 로그인 때 다른 업체로 잡히거나 막힌다
    const currentLogins = new Set(current.map((e) => e.loginId));
    const addedLogins = employees.map((e) => e.loginId).filter((l) => !currentLogins.has(l));
    if (addedLogins.length) {
      const all = await admin.firestore().collection('companies').get();
      for (const d of all.docs) {
        const other = d.data() || {};
        const otherName = String(other.name || '').trim().toLowerCase();
        for (const login of addedLogins) {
          if (d.id.toLowerCase() === login || otherName === login) {
            throw new HttpsError('already-exists', `업체 아이디와 같은 로그인 ID는 쓸 수 없습니다: ${login}`);
          }
          if (d.id === companyId) continue;
          const others = Array.isArray(other.employees) ? (other.employees as Record<string, unknown>[]) : [];
          if (others.some((e) => String(e?.loginId || '').trim().toLowerCase() === login)) {
            throw new HttpsError('already-exists', `다른 업체가 이미 쓰는 로그인 ID입니다: ${login}`);
          }
        }
      }
    }

    // 저장 전 직원 (비밀번호 없는 예전 직원 포함)
    const before: { id: string; password?: string }[] = current.map((e) => ({
      id: e.id,
      password: e.password || undefined,
    }));

    await writeCompanyEmployees(companyId, employees);

    // 빠진 직원·비밀번호가 바뀐 직원은 이미 로그인한 기기도 끊는다
    const logOutIds = employeeIdsToLogOut(before, employees);
    const loggedOut = logOutIds.length ? await revokeEmployeeSessions(companyId, logOutIds) : 0;

    return {
      ok: true as const,
      companyId,
      count: employees.length,
      skipped,
      ignoredStale: ignoredStale ?? [],
      loggedOut,
      employees: employees.map((e) => ({ id: e.id, name: e.name, loginId: e.loginId, role: e.role })),
    };
  }
);
