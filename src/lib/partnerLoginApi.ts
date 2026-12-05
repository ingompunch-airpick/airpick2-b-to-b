import { httpsCallable } from 'firebase/functions';
import { signInWithCustomToken } from 'firebase/auth';
import { auth, functions } from '../firebase';
import type { Employee } from '../types';

export interface VerifyPartnerLoginResult {
  ok: true;
  kind: 'master' | 'employee';
  customToken?: string | null;
  companyId: string;
  name: string;
  phone: string;
  representative: string;
  status: 'active' | 'suspended';
  is_indoor: boolean;
  supports_indoor: boolean;
  supports_outdoor: boolean;
  image_url: string;
  employeeId?: string;
  employeeName?: string;
  employeeRole?: 'admin' | 'driver';
}

function callableErrorMessage(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as { message?: string; code?: string };
    if (typeof e.message === 'string' && e.message.trim()) {
      if (e.message === 'INTERNAL' || e.message.includes('internal')) {
        return '서버 로그인 처리 중 오류가 났습니다. 잠시 후 다시 시도해 주세요.';
      }
      return e.message;
    }
  }
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 가맹점 마스터·직원 Gate 로그인 — custom token 필수 */
export async function verifyPartnerLogin(input: {
  loginId: string;
  password: string;
}): Promise<VerifyPartnerLoginResult> {
  const call = httpsCallable<
    { loginId: string; password: string },
    VerifyPartnerLoginResult
  >(functions, 'verifyPartnerLogin');
  try {
    const result = await call({
      loginId: input.loginId.trim(),
      password: input.password,
    });
    const data = result.data;
    const token = typeof data.customToken === 'string' ? data.customToken.trim() : '';
    if (!token) {
      throw new Error(
        '업체 로그인 권한 토큰이 없습니다. 본사에 IAM 설정을 요청한 뒤 다시 로그인해 주세요.'
      );
    }
    try {
      await signInWithCustomToken(auth, token);
    } catch (tokenErr) {
      console.error('signInWithCustomToken failed:', tokenErr);
      throw new Error(
        '업체 권한 로그인에 실패했습니다. 잠시 후 다시 시도해 주세요.'
      );
    }
    return data;
  } catch (err) {
    throw new Error(callableErrorMessage(err));
  }
}

export type UpsertEmployeesResult = {
  ok: true;
  companyId: string;
  count: number;
  /** 서버에 비밀번호가 없어 목록에서 뺀 직원 loginId (예전 서버는 이 값을 보내지 않음) */
  skipped?: string[];
  /** 서버에 실제로 저장된 직원 목록 (비밀번호 제외) */
  employees?: Pick<Employee, 'id' | 'name' | 'loginId' | 'role'>[];
};

/**
 * 직원 목록 저장 (비밀번호 → secrets).
 * 권한은 Gate 로그인 시 발급된 Auth 토큰 기준 — 마스터 비번을 브라우저에 저장하지 않음.
 */
export type EmployeeChange =
  | { type: 'add'; employee: Employee }
  | { type: 'remove'; employeeId: string; loginId?: string };

export async function upsertCompanyEmployees(input: {
  companyId: string;
  employees: Employee[];
  /** 이번에 바꾸는 한 명. 서버는 이것만 반영하고 목록 전체로 덮어쓰지 않는다 */
  op: EmployeeChange;
  masterPassword?: string;
}): Promise<UpsertEmployeesResult> {
  const call = httpsCallable<
    {
      companyId: string;
      employees: Employee[];
      op: EmployeeChange;
      masterPassword?: string;
    },
    UpsertEmployeesResult
  >(functions, 'upsertCompanyEmployees');
  try {
    const result = await call({
      companyId: input.companyId,
      op: input.op,
      masterPassword: input.masterPassword?.trim() || undefined,
      employees: input.employees.map((e) => ({
        id: e.id,
        name: e.name,
        loginId: e.loginId,
        password: e.password || '',
        role: e.role || 'driver',
      })),
    });
    return result.data;
  } catch (err) {
    throw new Error(callableErrorMessage(err));
  }
}
