/**
 * 직원 목록 저장 계획 — 화면에서 온 목록과 서버에 있는 비밀번호를 맞춘다.
 * Firestore·HttpsError 를 쓰지 않는 순수 함수(테스트용).
 */
export type PlannedEmployee = {
  id: string;
  loginId: string;
  password: string;
  name: string;
  role: 'admin' | 'driver';
};

export type EmployeeSavePlan =
  | { ok: true; employees: PlannedEmployee[]; skipped: string[] }
  | { ok: false; error: string };

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/**
 * @param rows 화면에서 보낸 직원 목록 (비밀번호는 새로 넣은 사람만 들어 있음)
 * @param secretPasswords secrets 에 저장된 loginId → 비밀번호
 * @param legacyPasswords 예전 공개 문서(companies.employees[].password)에 남은 loginId → 비밀번호
 *
 * 어디에도 비밀번호가 없는 직원은 로그인할 수 없는 계정이므로 저장 전체를 막지 않고 목록에서 뺀다(skipped).
 * 예전에는 이런 직원 한 명 때문에 새 직원 등록·삭제가 전부 실패했다.
 */
export function planEmployeeSave(
  rows: unknown,
  secretPasswords: Map<string, string>,
  legacyPasswords: Map<string, string>
): EmployeeSavePlan {
  if (!Array.isArray(rows)) return { ok: false, error: 'employees 배열이 필요합니다.' };
  const employees: PlannedEmployee[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const loginId = str(r.loginId).toLowerCase();
    if (!loginId) return { ok: false, error: '직원 loginId가 필요합니다.' };
    if (seen.has(loginId)) return { ok: false, error: `중복 loginId: ${loginId}` };
    seen.add(loginId);
    const password =
      str(r.password) || secretPasswords.get(loginId) || legacyPasswords.get(loginId) || '';
    if (!password) {
      skipped.push(loginId);
      continue;
    }
    employees.push({
      id: str(r.id) || `emp_${loginId}`,
      loginId,
      password,
      name: str(r.name) || loginId,
      role: r.role === 'admin' ? 'admin' : 'driver',
    });
  }
  return { ok: true, employees, skipped };
}

/** companies.employees 배열에서 예전 방식으로 남은 비밀번호만 뽑는다 */
export function legacyPasswordsFromPublic(publicEmployees: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(publicEmployees)) return out;
  for (const e of publicEmployees) {
    if (!e || typeof e !== 'object') continue;
    const r = e as Record<string, unknown>;
    const loginId = str(r.loginId).toLowerCase();
    const password = str(r.password);
    if (loginId && password) out.set(loginId, password);
  }
  return out;
}

/**
 * 저장 전 직원(before)과 저장 후 직원(after)을 비교해 로그인을 끊을 직원 id.
 * - 목록에서 빠진 직원 (비밀번호가 없어 저장에서 빠진 직원 포함)
 * - 비밀번호가 바뀐 직원 (예전 비밀번호로 로그인해 둔 기기를 끊는다)
 */
export function employeeIdsToLogOut(
  before: { id: string; password?: string }[],
  after: { id: string; password: string }[]
): string[] {
  const afterById = new Map(after.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const b of before) {
    if (!b.id) continue;
    const a = afterById.get(b.id);
    if (!a) out.add(b.id);
    else if (b.password && a.password !== b.password) out.add(b.id);
  }
  return [...out];
}
