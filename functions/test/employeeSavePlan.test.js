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

const {
  applyEmployeeChange,
  currentEmployeesFrom,
  parseEmployeeOp,
} = require('../lib/admin/employeeSavePlan.js');

const server = [
  { id: 'emp_a', loginId: 'kim01', password: 'p1', name: '김기사', role: 'driver' },
  { id: 'emp_b', loginId: 'lee02', password: 'p2', name: '이기사', role: 'driver' },
  { id: 'emp_c', loginId: 'park03', password: 'p3', name: '박기사', role: 'admin' }, // 다른 기기에서 방금 추가
];

test('새 앱 추가: 서버 목록에 한 명만 더한다', () => {
  const plan = applyEmployeeChange(server, parseEmployeeOp({
    type: 'add', employee: { id: 'emp_d', loginId: 'Choi04', password: 'p4', name: '최기사' },
  }), undefined);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['kim01', 'lee02', 'park03', 'choi04']);
});

test('새 앱 삭제: 그 한 명만 뺀다', () => {
  const plan = applyEmployeeChange(server, parseEmployeeOp({ type: 'remove', employeeId: 'emp_b' }), undefined);
  assert.deepEqual(plan.employees.map((e) => e.id), ['emp_a', 'emp_c']);
});

test('예전 앱 추가: 오래된 목록(박기사 없음)이 와도 박기사를 지우지 않는다', () => {
  const stale = [
    { id: 'emp_a', loginId: 'kim01' },
    { id: 'emp_b', loginId: 'lee02' },
    { id: 'emp_d', loginId: 'choi04', password: 'p4', name: '최기사' },
  ];
  const plan = applyEmployeeChange(server, null, stale);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['kim01', 'lee02', 'park03', 'choi04']);
  assert.deepEqual(plan.ignoredStale, ['park03']);
});

test('예전 앱 삭제: 한 명만 빠졌으면 그 한 명 삭제', () => {
  const plan = applyEmployeeChange(server, null, [
    { id: 'emp_a', loginId: 'kim01' },
    { id: 'emp_c', loginId: 'park03' },
  ]);
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['kim01', 'park03']);
});

test('예전 앱 삭제인데 둘 이상 빠졌으면(오래된 목록) 아무도 지우지 않는다', () => {
  const plan = applyEmployeeChange(server, null, [{ id: 'emp_a', loginId: 'kim01' }]);
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['kim01', 'lee02', 'park03']);
  assert.deepEqual(plan.ignoredStale, ['lee02', 'park03']);
});

test('추가 때 같은 로그인 ID·빈 비밀번호는 막는다', () => {
  assert.equal(applyEmployeeChange(server, parseEmployeeOp({ type: 'add', employee: { loginId: 'KIM01', password: 'x' } })).ok, false);
  assert.equal(applyEmployeeChange(server, parseEmployeeOp({ type: 'add', employee: { loginId: 'new9' } })).ok, false);
});

test('예전 공개 목록에만 있는 직원도 현재 목록에 포함한다 (비밀번호 없으면 skipped)', () => {
  const cur = currentEmployeesFrom([server[0]], [
    { id: 'emp_a', loginId: 'kim01' },
    { id: 'emp_x', loginId: 'old01', password: 'legacy' },
    { id: 'emp_y', loginId: 'ghost' },
  ]);
  const plan = applyEmployeeChange(cur, parseEmployeeOp({ type: 'remove', employeeId: 'nope' }));
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['kim01', 'old01']);
  assert.deepEqual(plan.skipped, ['ghost']);
});

test('예전 앱 목록에 이미 지운 직원(비밀번호 없음)이 남아 있어도 새 직원 추가는 된다', () => {
  const plan = applyEmployeeChange(server, null, [
    { id: 'emp_a', loginId: 'kim01' },
    { id: 'emp_b', loginId: 'lee02' },
    { id: 'emp_c', loginId: 'park03' },
    { id: 'emp_z', loginId: 'deleted9' },
    { id: 'emp_d', loginId: 'choi04', password: 'p4' },
  ]);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.employees.map((e) => e.loginId), ['kim01', 'lee02', 'park03', 'choi04']);
});
