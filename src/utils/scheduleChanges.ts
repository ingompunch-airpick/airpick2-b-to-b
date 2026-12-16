import type { Reservation } from '../types';

/** 일정 칸 — 바뀌면 서버 「예약 바꾸기」 창구가 자리·요금을 다시 본다 (12/16) */
export const SCHEDULE_KEYS = [
  'departureDate',
  'departureTime',
  'arrivalDate',
  'arrivalTime',
  'isIndoor',
  'departureTerminal',
  'arrivalTerminal',
] as const;

function scheduleValue(key: (typeof SCHEDULE_KEYS)[number], value: unknown): string {
  if (key === 'isIndoor') return value === false ? 'outdoor' : 'indoor';
  const v = String(value ?? '').trim();
  return key.endsWith('Time') ? v.slice(0, 5) : v;
}

/** 터미널이 비어 있던 예전 예약은 출국 T1·귀국=출국 터미널로 본다 (화면 기본값과 같게) */
function currentValue(current: Reservation, key: (typeof SCHEDULE_KEYS)[number]): unknown {
  if (key === 'departureTerminal') return current.departureTerminal || 'T1';
  if (key === 'arrivalTerminal') return current.arrivalTerminal || current.departureTerminal || 'T1';
  return current[key];
}

/** 화면이 보낸 칸 중 지금 예약과 실제로 다른 일정 칸만 (화면은 안 바뀐 칸도 같이 보낸다) */
export type ScheduleChangeFields = Partial<{
  departureDate: string;
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  isIndoor: boolean;
  departureTerminal: string;
  arrivalTerminal: string;
}>;

export function changedScheduleFields(current: Reservation, patch: Partial<Reservation>): ScheduleChangeFields {
  const out: Record<string, unknown> = {};
  for (const key of SCHEDULE_KEYS) {
    const next = patch[key];
    if (next === undefined) continue;
    if (scheduleValue(key, next) === scheduleValue(key, currentValue(current, key))) continue;
    out[key] = key === 'isIndoor' ? next !== false : key.endsWith('Time') ? String(next).slice(0, 5) : next;
  }
  return out as ScheduleChangeFields;
}

