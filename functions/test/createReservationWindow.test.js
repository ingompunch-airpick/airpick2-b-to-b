/** 예약 만들기 창구: 화면이 보낸 값 검사와 예약번호 모양. 값은 지어낸 것. */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  readCustomerFields,
  makeBookingNo,
  WindowError,
  partnerDisplayName,
} = require('../lib/reservations/createReservation.js');

const ok = {
  companyId: 'demo',
  departureDate: '2026-12-20',
  departureTime: '10:00',
  departureTerminal: 'T1',
  arrivalDate: '2026-12-24',
  arrivalTime: '18:30',
  arrivalTerminal: 'T2',
  isIndoor: true,
  userName: '홍길동',
  phone: '010-1234-5678',
  carNumber: '12가3456',
  carModel: '아반떼',
  reservationPassword: '1234',
};

function code(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof WindowError);
    return err.code;
  }
  return 'none';
}

test('정상 값은 그대로, 귀국 터미널이 없으면 출국 터미널', () => {
  const f = readCustomerFields(ok);
  assert.equal(f.companyId, 'demo');
  assert.equal(f.arrivalTerminal, 'T2');
  assert.equal(readCustomerFields({ ...ok, arrivalTerminal: '' }).arrivalTerminal, 'T1');
  assert.equal(f.isIndoor, true);
  assert.equal(readCustomerFields({ ...ok, isIndoor: false }).isIndoor, false);
});

test('금액·상태·작성자·번호는 화면이 보내도 받지 않는다', () => {
  const f = readCustomerFields({
    ...ok,
    totalPrice: 1,
    listPrice: 1,
    status: 'completed_out',
    createdBy: 'b2b',
    bookingNo: 'AP-0101-AAAA',
    userId: 'someone',
  });
  for (const key of ['totalPrice', 'listPrice', 'status', 'createdBy', 'bookingNo', 'userId']) {
    assert.equal(key in f, false, key);
  }
});

test('날짜·시간·터미널·순서가 이상하면 막는다', () => {
  assert.equal(code(() => readCustomerFields({ ...ok, departureDate: '2026-1-2' })), 'bad_date');
  assert.equal(code(() => readCustomerFields({ ...ok, departureTime: '25:00' })), 'bad_time');
  assert.equal(code(() => readCustomerFields({ ...ok, departureTerminal: 'T3' })), 'bad_terminal');
  assert.equal(
    code(() => readCustomerFields({ ...ok, arrivalDate: '2026-12-20', arrivalTime: '09:00' })),
    'bad_order'
  );
  assert.equal(code(() => readCustomerFields({ ...ok, companyId: 'a/b' })), 'bad_company');
});

test('이름·연락처·차량번호는 꼭 있어야 한다', () => {
  assert.equal(code(() => readCustomerFields({ ...ok, userName: ' ' })), 'missing_customer');
  assert.equal(code(() => readCustomerFields({ ...ok, phone: 'abc' })), 'bad_phone');
  assert.equal(readCustomerFields({ ...ok, phone: '010 1234 5678' }).phone, '010 1234 5678');
});

test('유입 칸은 acquisition 으로 시작하는 글자만, 길이 제한', () => {
  const f = readCustomerFields({
    ...ok,
    acquisition: { acquisitionSource: 'naver', hack: 'x', acquisitionMedium: 5, acquisitionCampaign: 'a'.repeat(400) },
  });
  assert.deepEqual(Object.keys(f.acquisition).sort(), ['acquisitionCampaign', 'acquisitionSource']);
  assert.equal(f.acquisition.acquisitionCampaign.length, 300);
});

test('예약번호: AP-월일(한국 시각)-4자리, 헷갈리는 글자 없음', () => {
  // 12/15 15:30 UTC = 12/16 00:30 한국
  const no = makeBookingNo('AP', new Date('2026-12-15T15:30:00Z'));
  assert.match(no, /^AP-1216-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  for (let i = 0; i < 200; i++) assert.doesNotMatch(makeBookingNo('HP').slice(8), /[01IO]/);
  assert.match(makeBookingNo('ST'), /^ST-\d{4}-/);
});

test('저장 전 예약도 시간·하루 한도에 한 대로 센다 (창구 미리 보기)', () => {
  const fs = require('node:fs');
  const hourly = fs.readFileSync(require.resolve('../lib/hourlyCapacity.js'), 'utf8');
  const daily = fs.readFileSync(require.resolve('../lib/dailyIntakeCapacity.js'), 'utf8');
  assert.match(hourly, /byId\.set\(reservationId, data\)/);
  assert.match(daily, /if \(!seen\.has\(reservationId\)\)\s*used \+= 1/);
});

test('업체 홈페이지: 인계 방식은 정해진 세 가지만 받는다', () => {
  assert.equal(readCustomerFields({ ...ok, handoffType: 'curb' }).handoffType, 'curb');
  assert.equal(readCustomerFields({ ...ok, handoffType: 'meet_greet' }).handoffType, 'meet_greet');
  assert.equal(readCustomerFields({ ...ok, handoffType: 'free_upgrade' }).handoffType, '');
  assert.equal(readCustomerFields(ok).handoffType, '');
});

test('업체 홈페이지: 업체 이름 표시는 직원 화면과 같다', () => {
  assert.equal(partnerDisplayName('와와 발렛', 'wawa'), '와와발렛');
  assert.equal(partnerDisplayName('가유 주차대행', 'gayu'), '가유');
  assert.equal(partnerDisplayName('🏢 주차벅스 주차대행(본사)', 'bucks'), '주차벅스 주차대행');
  assert.equal(partnerDisplayName('', 'demo'), 'demo');
});

test('업체 홈페이지 예약번호: HP-월일-4자리', () => {
  const no = makeBookingNo('HP', new Date('2026-12-16T03:00:00Z'), () => 0);
  assert.equal(no, 'HP-1216-2222');
});
