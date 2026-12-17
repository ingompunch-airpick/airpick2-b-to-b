import test from 'node:test';
import assert from 'node:assert/strict';
import { internalPhoneSet, internalTestReason } from './internalTest';

const phones = internalPhoneSet(['010-1234-5678', '잘못된값']);
const base = { companyId: 'wawa', phone: '01099998888' };

test('내부 테스트 예약 판별 — 데모 업체·내부 번호만 (12/17)', () => {
  assert.equal(internalTestReason(base, phones), null);
  assert.equal(internalTestReason({ ...base, companyId: 'demo' }, phones), 'demo');
  assert.equal(internalTestReason({ ...base, phone: '010-1234-5678' }, phones), 'phone');
  assert.equal(internalTestReason({ ...base, phone: '01012345678' }, phones), 'phone');
  assert.equal(phones.size, 1);
});

test('손님 브라우저 표시·이름의 「테스트」로는 빠지지 않는다', () => {
  const flagged = { ...base, internalTest: true, userName: '테스트', carNumber: 'TEST1' };
  assert.equal(internalTestReason(flagged, phones), null);
});
