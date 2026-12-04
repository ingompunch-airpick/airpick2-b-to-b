/** 직원 목록 저장 계획. 업체·직원 정보는 지어낸 값. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  planEmployeeSave,
  legacyPasswordsFromPublic,
} = require('../lib/admin/employeeSavePlan.js');

test('기존 직원 비밀번호는 secrets 에서 가져오고, 새 직원은 보낸 비밀번호를 쓴다', () => {
  const plan = planEmployeeSave(
    [
      { id: 'emp_1', loginId: 'Kim01', name: '김기사', role: 'driver', password: '' },
      { id: 'emp_2', loginId: 'lee02', name: '이기사', role: 'admin', password: 'new-pass' },
    ],
    new Map([['kim01', 'saved-pass']]),
    new Map()
  );
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.skipped, []);
  assert.deepEqual(
    plan.employees.map((e) => [e.loginId, e.password, e.role]),
    [
      ['kim01', 'saved-pass', 'driver'],
      ['lee02', 'new-pass', 'admin'],
    ]
  );
});

test('secrets 에 없으면 예전 공개 문서 비밀번호로 이어 쓴다', () => {
  const legacy = legacyPasswordsFromPublic([
    { loginId: 'park03', password: 'old-pass' },
    { loginId: 'choi04' },
  ]);
  const plan = planEmployeeSave([{ loginId: 'park03', name: '박기사' }], new Map(), legacy);
  assert.equal(plan.ok, true);
  assert.equal(plan.employees[0].password, 'old-pass');
});

test('비밀번호가 어디에도 없는 직원은 빼고 나머지는 저장한다 (전체 실패 X)', () => {
  const plan = planEmployeeSave(
    [
      { loginId: 'ghost01', name: '유령' },
      { loginId: 'new05', name: '새기사', password: '1234' },
    ],
    new Map(),
    new Map()
  );
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.skipped, ['ghost01']);
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['new05']);
});

test('loginId 중복·빈 값은 막는다', () => {
  assert.equal(
    planEmployeeSave([{ loginId: 'a1', password: 'x' }, { loginId: 'A1', password: 'y' }], new Map(), new Map()).ok,
    false
  );
  assert.equal(planEmployeeSave([{ loginId: ' ', password: 'x' }], new Map(), new Map()).ok, false);
  assert.equal(planEmployeeSave('nope', new Map(), new Map()).ok, false);
});

const { employeeIdsToLogOut } = require('../lib/admin/employeeSavePlan.js');

test('목록에서 빠진 직원과 비밀번호가 바뀐 직원만 로그인을 끊는다', () => {
  const before = [
    { id: 'emp_a', password: 'p1' }, // 그대로
    { id: 'emp_b', password: 'p2' }, // 삭제
    { id: 'emp_c', password: 'p3' }, // 비밀번호 변경
    { id: 'emp_d' }, // 비밀번호가 없어 저장에서 빠진 예전 직원
  ];
  const after = [
    { id: 'emp_a', password: 'p1' },
    { id: 'emp_c', password: 'new' },
    { id: 'emp_e', password: 'p5' }, // 새 직원
  ];
  assert.deepEqual(employeeIdsToLogOut(before, after).sort(), ['emp_b', 'emp_c', 'emp_d']);
});

test('바뀐 게 없으면 아무도 끊지 않는다', () => {
  const list = [{ id: 'emp_a', password: 'p1' }];
  assert.deepEqual(employeeIdsToLogOut(list, list), []);
});
