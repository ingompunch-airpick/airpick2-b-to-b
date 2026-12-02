import test from 'node:test';
import assert from 'node:assert/strict';
import { applySavedEmployees, skippedNotice } from './employeeSave';
import type { Employee } from '../types';

const sent: Employee[] = [
  { id: 'emp_1', name: '유령', loginId: 'ghost01', password: '', role: 'driver' },
  { id: 'emp_2', name: '새기사', loginId: 'new05', password: '1234', role: 'driver' },
];

test('서버가 준 목록으로 맞추고, 빠진 직원을 알려 준다', () => {
  const r = applySavedEmployees(sent, {
    skipped: ['ghost01'],
    employees: [{ id: 'emp_2', name: '새기사', loginId: 'new05', role: 'driver' }],
  });
  assert.deepEqual(r.skipped, ['ghost01']);
  assert.deepEqual(r.employees.map((e) => [e.loginId, e.password]), [['new05', '1234']]);
  assert.match(skippedNotice(r.skipped), /ghost01/);
});

test('예전 서버(목록 없음)면 보낸 목록 그대로', () => {
  const r = applySavedEmployees(sent, { });
  assert.equal(r.employees, sent);
  assert.deepEqual(r.skipped, []);
  assert.equal(skippedNotice([]), '');
});
