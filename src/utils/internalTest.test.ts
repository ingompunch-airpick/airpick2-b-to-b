import test from 'node:test';
import assert from 'node:assert/strict';
import { internalPhoneSet, internalTestReason } from './internalTest';

const phones = internalPhoneSet(['010-1234-5678', '잘못된값']);
const base = { companyId: 'wawa', phone: '01099998888', userName: '홍길동', carNumber: '12가3456' };

test('내부 테스트 예약 판별', () => {
  assert.equal(internalTestReason(base, phones), null);
  assert.equal(internalTestReason({ ...base, internalTest: true }, phones), 'flag');
  assert.equal(internalTestReason({ ...base, companyId: 'demo' }, phones), 'demo');
  assert.equal(internalTestReason({ ...base, phone: '010-1234-5678' }, phones), 'phone');
  assert.equal(internalTestReason({ ...base, phone: '01012345678' }, phones), 'phone');
  assert.equal(internalTestReason({ ...base, userName: '테스트' }, phones), 'name');
  assert.equal(internalTestReason({ ...base, carNumber: 'TEST1' }, phones), 'name');
  assert.equal(phones.size, 1);
});
