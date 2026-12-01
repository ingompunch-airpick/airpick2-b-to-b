/**
 * 사업자등록증 다시 읽기 — 저장소 주소 → 파일 경로 검사. 실행: cd functions && npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { storagePathFromUrl } = require('../lib/documents/rereadBusiness.js');

const BUCKET = 'airpick-reservation.firebasestorage.app';
const url = (path, bucket = BUCKET) =>
  `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=x`;

test('이 업체 폴더의 사업자등록증 주소는 경로로 바뀐다', () => {
  assert.equal(
    storagePathFromUrl(url('companies/wawa/documents/business_registration_1.jpg'), BUCKET, 'wawa'),
    'companies/wawa/documents/business_registration_1.jpg'
  );
  assert.equal(
    storagePathFromUrl(url('companyDocuments/asia/a.pdf'), BUCKET, 'asia'),
    'companyDocuments/asia/a.pdf'
  );
});

test('다른 업체·다른 버킷·이상한 주소는 읽지 않는다', () => {
  assert.equal(storagePathFromUrl(url('companies/bucks/documents/b.jpg'), BUCKET, 'wawa'), null);
  assert.equal(storagePathFromUrl(url('companies/wawa/documents/b.jpg', 'other-bucket'), BUCKET, 'wawa'), null);
  assert.equal(storagePathFromUrl(url('companies/wawa/../bucks/b.jpg'), BUCKET, 'wawa'), null);
  assert.equal(storagePathFromUrl('https://example.com/b.jpg', BUCKET, 'wawa'), null);
  assert.equal(storagePathFromUrl(url('reservations/wawa/r1/images/1.jpg'), BUCKET, 'wawa'), null);
});
