import test from 'node:test';
import assert from 'node:assert/strict';
import { cameFromHomepage, companyHomepageUrl } from './companyHomepageUrl';

test('업체 홈 주소: 저장한 도메인 → 코드 등록 도메인 → 없음', () => {
  const saved = { id: 'bucks', partnerHomepage: { enabled: true, updatedAt: '', config: { domains: ['parkingbucks.kr'], domainWww: ['parkingbucks.kr'] } } };
  assert.equal(companyHomepageUrl(saved), 'https://www.parkingbucks.kr');
  assert.equal(companyHomepageUrl({ id: 'wawa' }), 'https://wawavalet.com');
  assert.equal(companyHomepageUrl({ id: 'demo' }), '');
  assert.equal(companyHomepageUrl(null), '');
});

test('그 업체 홈에서 바로 왔을 때만 뒤로 가기', () => {
  assert.ok(cameFromHomepage('https://www.wawavalet.com/fees', 'https://wawavalet.com'));
  assert.ok(!cameFromHomepage('https://blog.naver.com/x', 'https://wawavalet.com'));
  assert.ok(!cameFromHomepage(null, 'https://wawavalet.com'));
});
