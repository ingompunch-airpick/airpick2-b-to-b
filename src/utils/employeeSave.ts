import type { Employee } from '../types';

type SavedResult = {
  skipped?: string[];
  employees?: Pick<Employee, 'id' | 'name' | 'loginId' | 'role'>[];
};

/**
 * 직원 저장 뒤 화면 목록을 서버에 실제로 저장된 목록으로 맞춘다.
 * 서버가 목록을 안 주면(예전 서버) 보낸 목록을 그대로 쓴다.
 */
export function applySavedEmployees(
  sent: Employee[],
  res: SavedResult | null | undefined
): { employees: Employee[]; skipped: string[] } {
  const skipped = Array.isArray(res?.skipped) ? res!.skipped.filter((s) => typeof s === 'string') : [];
  if (!Array.isArray(res?.employees)) return { employees: sent, skipped };
  const sentByLogin = new Map(sent.map((e) => [e.loginId.trim().toLowerCase(), e]));
  const employees = res!.employees.map((e) => {
    const mine = sentByLogin.get(String(e.loginId || '').trim().toLowerCase());
    return {
      id: e.id,
      name: e.name,
      loginId: e.loginId,
      role: e.role === 'admin' ? 'admin' : 'driver',
      // 방금 넣은 비밀번호는 이 화면에서만 「••••••」로 보이게 남긴다(저장소에는 남기지 않음)
      password: mine?.password || '',
    } as Employee;
  });
  return { employees, skipped };
}

export function skippedNotice(skipped: string[]): string {
  if (!skipped.length) return '';
  return `\n\n${skipped.join(', ')} 직원은 서버에 비밀번호가 없어 로그인할 수 없는 계정이라 목록에서 뺐어요. 계속 쓸 직원이면 다시 등록해 주세요.`;
}
