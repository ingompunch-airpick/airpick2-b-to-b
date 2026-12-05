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

/** 서버에 지금 저장된 직원 한 명 (비밀번호가 없으면 로그인할 수 없는 예전 직원) */
export type CurrentEmployee = {
  id: string;
  loginId: string;
  password: string;
  name: string;
  role: 'admin' | 'driver';
};

/**
 * 서버에 지금 있는 직원 목록 = secrets + secrets 에 아직 없는 예전 공개 목록 직원.
 * 예전 공개 목록 직원은 공개 문서에 남은 비밀번호가 있으면 이어 쓰고, 없으면 password ''.
 */
export function currentEmployeesFrom(
  secretEmployees: { id: string; loginId: string; password: string; name: string; role: 'admin' | 'driver' }[],
  publicEmployees: unknown
): CurrentEmployee[] {
  const out: CurrentEmployee[] = secretEmployees.map((e) => ({ ...e }));
  const seen = new Set(out.map((e) => e.loginId));
  if (Array.isArray(publicEmployees)) {
    for (const row of publicEmployees) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Record<string, unknown>;
      const loginId = str(r.loginId).toLowerCase();
      if (!loginId || seen.has(loginId)) continue;
      seen.add(loginId);
      out.push({
        id: str(r.id) || `emp_${loginId}`,
        loginId,
        password: str(r.password),
        name: str(r.name) || loginId,
        role: r.role === 'admin' ? 'admin' : 'driver',
      });
    }
  }
  return out;
}

export type EmployeeOp =
  | { type: 'add'; employee: unknown }
  | { type: 'remove'; employeeId: string; loginId?: string };

/** 앱이 보낸 op 을 읽는다. 없거나 모양이 틀리면 null (예전 앱) */
export function parseEmployeeOp(raw: unknown): EmployeeOp | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.type === 'add' && r.employee && typeof r.employee === 'object') {
    return { type: 'add', employee: r.employee };
  }
  if (r.type === 'remove' && (str(r.employeeId) || str(r.loginId))) {
    return { type: 'remove', employeeId: str(r.employeeId), loginId: str(r.loginId).toLowerCase() || undefined };
  }
  return null;
}

/**
 * 직원 한 명 추가·삭제를 서버 목록에 적용한다.
 * 앱이 들고 있던 목록(오래됐을 수 있음)으로 서버 목록을 덮어쓰지 않는다.
 *
 * - op 있음(새 앱): 추가는 그 한 명만 더하고, 삭제는 그 한 명만 뺀다.
 * - op 없음(예전 앱, 전체 목록만 보냄):
 *   - 서버에 없는 직원이 목록에 있으면 「추가」로 보고 그 직원만 더한다(아무도 지우지 않음).
 *   - 추가가 없고 목록에서 빠진 직원이 정확히 한 명이면 「삭제」로 보고 그 한 명만 뺀다.
 *   - 둘 이상 빠졌으면 기기에 남은 오래된 목록으로 보고 아무도 지우지 않는다(ignoredStale).
 */
export function applyEmployeeChange(
  current: CurrentEmployee[],
  op: EmployeeOp | null,
  legacyRows: unknown
): EmployeeSavePlan & { ignoredStale?: string[] } {
  let next = current.map((e) => ({ ...e }));
  let ignoredStale: string[] | undefined;

  const addOne = (row: unknown): string | null => {
    if (!row || typeof row !== 'object') return '직원 정보가 필요합니다.';
    const r = row as Record<string, unknown>;
    const loginId = str(r.loginId).toLowerCase();
    if (!loginId) return '직원 로그인 ID가 필요합니다.';
    if (next.some((e) => e.loginId === loginId)) return `이미 있는 로그인 ID입니다: ${loginId}`;
    const password = str(r.password);
    if (!password) return '직원 비밀번호가 필요합니다.';
    let id = str(r.id) || `emp_${loginId}`;
    if (next.some((e) => e.id === id)) id = `emp_${loginId}_${Date.now()}`;
    next.push({
      id,
      loginId,
      password,
      name: str(r.name) || loginId,
      role: r.role === 'admin' ? 'admin' : 'driver',
    });
    return null;
  };

  if (op?.type === 'add') {
    const err = addOne(op.employee);
    if (err) return { ok: false, error: err };
  } else if (op?.type === 'remove') {
    const before = next.length;
    next = next.filter(
      (e) => !(e.id === op.employeeId || (!!op.loginId && e.loginId === op.loginId))
    );
    if (next.length === before) {
      // 이미 지워진 직원 — 실패로 보지 않고 지금 목록을 돌려준다
    }
  } else {
    if (!Array.isArray(legacyRows)) return { ok: false, error: 'employees 배열이 필요합니다.' };
    const rows = legacyRows.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
    const sentLogins = new Set<string>();
    for (const r of rows) {
      const loginId = str(r.loginId).toLowerCase();
      if (!loginId) return { ok: false, error: '직원 loginId가 필요합니다.' };
      if (sentLogins.has(loginId)) return { ok: false, error: `중복 loginId: ${loginId}` };
      sentLogins.add(loginId);
    }
    // 서버에 없고 비밀번호도 없는 줄은 다른 기기에서 이미 지운 직원이 기기에 남은 것 — 되살리지 않는다
    const added = rows.filter(
      (r) => !next.some((e) => e.loginId === str(r.loginId).toLowerCase()) && !!str(r.password)
    );
    const missing = next.filter((e) => !sentLogins.has(e.loginId));
    if (added.length > 0) {
      for (const r of added) {
        const err = addOne(r);
        if (err) return { ok: false, error: err };
      }
      if (missing.length) ignoredStale = missing.map((e) => e.loginId);
    } else if (missing.length === 1) {
      next = next.filter((e) => e.id !== missing[0].id);
    } else if (missing.length > 1) {
      ignoredStale = missing.map((e) => e.loginId);
    }
  }

  // 비밀번호가 어디에도 없는 예전 직원은 로그인할 수 없으므로 저장 목록에서 뺀다
  const skipped = next.filter((e) => !e.password).map((e) => e.loginId);
  const employees: PlannedEmployee[] = next
    .filter((e) => !!e.password)
    .map((e) => ({ id: e.id, loginId: e.loginId, password: e.password, name: e.name, role: e.role }));
  return { ok: true, employees, skipped, ignoredStale };
}
