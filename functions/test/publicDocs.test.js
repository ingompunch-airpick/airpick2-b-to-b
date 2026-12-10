const assert = require('node:assert/strict');
const test = require('node:test');

const { publicDocPath, publicDocUrl } = require('../lib/documents/analyzeDocuments.js');
const { storagePathFromUrl } = require('../lib/documents/rereadBusiness.js');

test('가린 사본은 사업자등록증·보험증권만 업체별 공개 경로에 둔다', () => {
  assert.match(
    publicDocPath('wawa', 'business_registration', 'jpg', 0),
    /^companyPublicDocs\/wawa\/business_registration\/\d+_0_[0-9a-f-]{36}\.jpg$/
  );
  assert.match(
    publicDocPath('wawa', 'insurance_certificate', 'pdf', 2),
    /^companyPublicDocs\/wawa\/insurance\/\d+_2_[0-9a-f-]{36}\.pdf$/
  );
  assert.equal(publicDocPath('wawa', 'insurance_other', 'jpg', 0), null);
  assert.equal(publicDocPath('wawa', 'other', 'jpg', 0), null);
});

test('공개 사본 주소에는 다운로드 토큰이 없고 다시 읽기 대상 경로로 인정된다', () => {
  const path = publicDocPath('wawa', 'business_registration', 'jpg', 0);
  const url = publicDocUrl('bucket.appspot.com', path);
  assert.equal(
    url,
    `https://firebasestorage.googleapis.com/v0/b/bucket.appspot.com/o/${encodeURIComponent(path)}?alt=media`
  );
  assert.ok(!url.includes('token='));
  assert.equal(storagePathFromUrl(url, 'bucket.appspot.com', 'wawa'), path);
  assert.equal(storagePathFromUrl(url, 'bucket.appspot.com', 'bucks'), null);
});
