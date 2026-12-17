import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Company } from '../types';
import {
  applyPartnerProfileToCompany,
  normalizeLotPhotos,
  readPartnerProfileFromCompany,
  MAX_LOT_PHOTOS,
} from './companyProfile';

const base: Company = {
  id: 'bucks',
  name: '주차벅스',
  is_indoor: true,
  supports_indoor: true,
  supports_outdoor: true,
  base_price: 0,
  extra_day_price: 0,
  base_days: 1,
  rating: 0,
  reviews_count: 0,
  features: [],
  image_url: '',
  terminals: ['T1', 'T2'],
};

test('주차장 사진: 빈 값·중복 제거, 주차장 한 곳에 1장', () => {
  assert.deepEqual(normalizeLotPhotos(['', 'a', 'a', 'b']), ['a']);
  assert.equal(MAX_LOT_PHOTOS, 1);
  assert.deepEqual(normalizeLotPhotos(undefined), []);
});

test('주차장 사진: 업체 문서 → 폼 → 업체 문서로 그대로 돌아온다', () => {
  const company = {
    ...base,
    facilityType: 'mixed',
    parkingLots: [
      { id: 'in1', type: 'indoor', name: '실내1', parkingAddress: '주소1', photos: ['https://x/in.jpg'] },
      { id: 'out1', type: 'outdoor', name: '실외1', parkingAddress: '주소2', photoUrls: ['https://x/out.jpg'] },
    ],
  } as unknown as Company;
  const form = readPartnerProfileFromCompany(company);
  assert.deepEqual(form.parkingLots.find((l) => l.id === 'in1')?.photos, ['https://x/in.jpg']);
  assert.deepEqual(form.parkingLots.find((l) => l.id === 'out1')?.photos, ['https://x/out.jpg']);

  const saved = applyPartnerProfileToCompany(company, form);
  assert.deepEqual(saved.parkingLots?.find((l) => l.id === 'out1')?.photos, ['https://x/out.jpg']);
});

test('주차장 사진: 올리지 못한 미리보기(data:)는 문서에 넣지 않고, 사진이 없으면 칸도 없다', () => {
  const form = readPartnerProfileFromCompany({ ...base, facilityType: 'mixed' } as unknown as Company);
  form.parkingLots = [
    { id: 'o', type: 'outdoor', name: '실외1', parkingAddress: '주소', lat: '', lng: '', photos: ['data:image/jpeg;base64,AA'] },
    { id: 'i', type: 'indoor', name: '실내1', parkingAddress: '주소', lat: '', lng: '' },
  ];
  const saved = applyPartnerProfileToCompany(base, form);
  const out = saved.parkingLots?.find((l) => l.id === 'o');
  const ind = saved.parkingLots?.find((l) => l.id === 'i');
  assert.equal(out?.photos, undefined);
  assert.equal(ind && 'photos' in ind, false);
});
