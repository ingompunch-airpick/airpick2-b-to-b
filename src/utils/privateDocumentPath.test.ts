import assert from 'node:assert/strict';
import test from 'node:test';
import { privateDocumentPath } from './privateDocumentPath';

const url = (path: string, query = '?alt=media&token=t') =>
  `https://firebasestorage.googleapis.com/v0/b/bucket/o/${encodeURIComponent(path)}${query}`;

test('원본 보관 경로만 비공개 서류로 본다', () => {
  assert.equal(
    privateDocumentPath(url('companies/wawa/documents/business_registration_1.jpg')),
    'companies/wawa/documents/business_registration_1.jpg'
  );
  assert.equal(
    privateDocumentPath(url('companies/wawa/insurance/certificate_1.jpg')),
    'companies/wawa/insurance/certificate_1.jpg'
  );
  assert.equal(
    privateDocumentPath(url('companyDocuments/wawa/incoming/1_0.pdf')),
    'companyDocuments/wawa/incoming/1_0.pdf'
  );
});

test('공개 사본·주차장 사진·다른 주소는 그대로 둔다', () => {
  assert.equal(privateDocumentPath(url('companyPublicDocs/wawa/insurance/1_0_a.jpg', '?alt=media')), null);
  assert.equal(privateDocumentPath(url('companies/wawa/parking/1_0.jpg')), null);
  assert.equal(privateDocumentPath(url('companies/wawa/../bucks/documents/a.jpg')), null);
  assert.equal(privateDocumentPath('https://example.com/companies/wawa/documents/a.jpg'), null);
  assert.equal(privateDocumentPath('data:image/jpeg;base64,AAAA'), null);
  assert.equal(privateDocumentPath(undefined), null);
});
