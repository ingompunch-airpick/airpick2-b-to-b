import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CompanyParkingLot } from '../types';
import { buildParkingTypeChoices, intakeParkingTypeChoices } from './parkingLot';

const lots: CompanyParkingLot[] = [
  { id: 'in1', type: 'indoor', name: '실내(센텀)', parkingAddress: '' },
  { id: 'in2', type: 'indoor', name: '실내2', parkingAddress: '' },
  { id: 'out1', type: 'outdoor', name: '실외1', parkingAddress: '' },
];

test('입고: 실내 예약이면 실내 주차장만 고를 수 있다', () => {
  const all = buildParkingTypeChoices({ lots, showIndoor: true, showOutdoor: true });
  assert.deepEqual(intakeParkingTypeChoices(all, true).map((c) => c.id), ['in1', 'in2']);
});

test('입고: 야외 예약이면 야외 주차장만 고를 수 있다', () => {
  const all = buildParkingTypeChoices({ lots, showIndoor: true, showOutdoor: true });
  assert.deepEqual(intakeParkingTypeChoices(all, false).map((c) => c.id), ['out1']);
});

test('입고: 업체에 그 유형이 없으면(예전 데이터) 전부 보여 준다', () => {
  const outdoorOnly = buildParkingTypeChoices({
    lots: [{ id: 'out1', type: 'outdoor', name: '실외1', parkingAddress: '' }],
    showIndoor: false,
    showOutdoor: true,
  });
  assert.deepEqual(intakeParkingTypeChoices(outdoorOnly, true).map((c) => c.id), ['out1']);
});
