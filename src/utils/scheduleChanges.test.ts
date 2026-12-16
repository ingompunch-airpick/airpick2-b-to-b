/** 예약 바꾸기: 화면이 보낸 칸 중 실제로 바뀐 일정만 고르는지. 값은 지어낸 것. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedScheduleFields } from './scheduleChanges';
import type { Reservation } from '../types';

const current = {
  id: 'r1',
  departureDate: '2026-12-20',
  departureTime: '09:00',
  arrivalDate: '2026-12-24',
  arrivalTime: '18:30',
  isIndoor: true,
  departureTerminal: 'T1',
} as unknown as Reservation;

test('안 바뀐 칸은 빼고 바뀐 일정만', () => {
  const out = changedScheduleFields(current, {
    userName: '이름만 바꿈',
    departureDate: '2026-12-20',
    departureTime: '09:00:00',
    arrivalDate: '2026-12-26',
    arrivalTime: '18:30',
    isIndoor: true,
    departureTerminal: 'T1',
    arrivalTerminal: 'T1',
  } as Partial<Reservation>);
  assert.deepEqual(out, { arrivalDate: '2026-12-26' });
});

test('이름·메모만 고치면 일정 변경 없음', () => {
  assert.deepEqual(changedScheduleFields(current, { userName: 'x', customerNotes: 'y' } as Partial<Reservation>), {});
});

test('실내→실외, 출국 터미널 변경', () => {
  assert.deepEqual(
    changedScheduleFields(current, { isIndoor: false, departureTerminal: 'T2' } as Partial<Reservation>),
    { isIndoor: false, departureTerminal: 'T2' }
  );
});
