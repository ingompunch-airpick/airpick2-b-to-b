# 홈페이지 · B2B · B2C Firebase 연동

**홈페이지(wawavalet.com) · B2B 기사앱(`airpick2-b-to-b`) · B2C 고객앱(`airpick-b2c`)** 은 모두 **같은 Firebase 프로젝트** `airpick-reservation` 의 **같은 컬렉션** `reservations` 를 사용합니다.

| 앱 | repo | 예약 생성 | 예약 처리 |
|----|------|-----------|-----------|
| B2C 에어픽 | `airpick-b2c` | 고객 비교·예약 (`createdBy: 'airpick-b2c'`) | — |
| 와와 홈페이지 | 별도 | 고객 예약 (`createdBy: 'homepage'`) | — |
| B2B | `airpick2-b-to-b` | 현장 접수 | 입고·출고·결제·사진 |

제휴 업체 마스터 데이터는 Firestore `companies/{id}` — **B2B에서 등록**하면 B2C·홈페이지가 같은 요금·마감 정보를 읽습니다.  
B2C 구조 설명: GitHub 형제 폴더 `airpick-b2c/README.md`

| 항목 | 값 |
|------|-----|
| 프로젝트 ID | `airpick-reservation` |
| 설정 파일(앱·복사용) | 루트 `firebase-applet-config.json`, `firebase-config.homepage.json` |
| 예약 컬렉션 | `reservations/{id}` |
| 와와 업체 문서 | `companies/wawa` (`isOpen`, `blockedDates`, 요금 필드) |

## 동작 요약

1. **홈페이지에서 예약** → `reservations` 에 문서 생성 → B2B 앱 로그인 시 `onSnapshot` 으로 **입고예정**에 표시
2. **앱 현장 접수** → 동일 컬렉션에 `setDoc` → 홈페이지도 같은 DB를 보면 동일 예약 조회 가능
3. **앱에서 상태·결제·사진 변경** → `updateDoc` → 실시간 반영

B2B 앱은 홈페이지 필드 별칭을 자동 매핑합니다 (`entryDate`→`departureDate`, `exitDate`→`arrivalDate` 등). 구현: `src/App.tsx` 의 `normalizeDocsArray`.

## Firebase Console 설정 (필수)

1. **Authentication → Sign-in method → Anonymous** → 사용 설정
2. **Authentication → Settings → Authorized domains** → `wawavalet.com` (및 로컬 테스트용 `localhost`) 추가
3. **Firestore** → 기본 DB 사용 (앱에 `firestoreDatabaseId` 없음)
4. 규칙: `firestore.rules` · `storage.rules` — 인증 필수(Anonymous 포함). 상세: [FIRESTORE_RULES.md](./FIRESTORE_RULES.md)

## 홈페이지에서 예약 저장 (필수 필드)

`companyId` 는 반드시 **`wawa`** (또는 비워두면 앱이 와와로 처리).

```javascript
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously } from 'firebase/auth';
import { getFirestore, doc, setDoc, getDoc } from 'firebase/firestore';

const firebaseConfig = { /* firebase-config.homepage.json 과 동일 */ };

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

async function assertBookingAllowed(departureDate, arrivalDate) {
  const companySnap = await getDoc(doc(db, 'companies', 'wawa'));
  const data = companySnap.data() || {};
  if (data.isOpen === false) {
    throw new Error('현재 전체 예약이 마감되었습니다.');
  }
  const blocked = data.blockedDates || [];
  // YYYY-MM-DD 입고일이 마감이면 거부 (출고일·중간일은 검사하지 않음 — B2B/B2C/Functions 정본)
  // ...
}

export async function submitHomepageReservation(form) {
  await signInAnonymously(auth);
  await assertBookingAllowed(form.departureDate, form.arrivalDate);

  const id = `res_${Date.now()}`;
  await setDoc(doc(db, 'reservations', id), {
    userId: auth.currentUser.uid,
    companyId: 'wawa',
    companyName: '와와',
    userName: form.userName,
    carModel: form.carModel,
    carNumber: form.carNumber,
    phone: form.phone,
    departureDate: form.departureDate,      // YYYY-MM-DD
    departureTime: form.departureTime,      // HH:mm
    departureTerminal: form.departureTerminal, // 'T1' | 'T2'
    arrivalDate: form.arrivalDate,
    arrivalTime: form.arrivalTime,
    arrivalTerminal: form.arrivalTerminal,
    totalPrice: form.totalPrice,
    status: 'pending',
    createdAt: new Date().toISOString(),
    createdBy: 'homepage',
    paymentMethod: 'unpaid',
    isIndoor: form.isIndoor ?? true,
    scratchPhotos: { synced: false },
    // 항공·여행 (B2B 앱 표시용 — 필드명을 정확히 맞추는 것을 권장)
    departureAirline: form.departureAirline,
    departureFlight: form.departureFlight,
    arrivalAirline: form.arrivalAirline,
    arrivalFlight: form.arrivalFlight,
    destination: form.destination,
  });
  return id;
}
```

홈페이지가 **다른 필드명**을 써도 됩니다. 앱이 인식하는 별칭 예:

| 홈페이지(예) | 앱 표준 |
|-------------|---------|
| `entryDate`, `entryTime` | `departureDate`, `departureTime` |
| `exitDate`, `exitTime` | `arrivalDate`, `arrivalTime` |
| `name` | `userName` |
| `carNo`, `vehicleNo` | `carNumber` |
| `entryAirline`, `entryFlight` | `departureAirline`, `departureFlight` |
| `exitAirline`, `exitFlight` | `arrivalAirline`, `arrivalFlight` |
| `depFlight`, `outboundFlight`, `flightNo` | `departureFlight` |
| `arrAirline`, `inboundAirline` | `arrivalAirline` |
| `arrFlight`, `inboundFlight` | `arrivalFlight` |
| `travelDestination`, `dest` | `destination` |

## 마감(블록아웃) 연동

**단일 소스:** `companies/{업체id}.blockedDates` (+ `isOpen`)

**검사 규칙 (정본 — B2B · B2C · 홈 · Cloud Functions 동일)**

- `blockedDates`는 **입고일(`departureDate`)만** 막는다.
- 출고일·중간 보관일은 `blockedDates`에 있어도 **예약 허용**.
- 전체 마감: `isOpen === false`
- 당일 입고 차단: `sameDayBookingBlocked === true` 이고 입고일 = 오늘(KST)

| 업체 | Firestore 경로 |
|------|----------------|
| 와와 | `companies/wawa` |
| 가유 등 제휴 | `companies/gayu` … |
| 에어픽 본사 | `companies/airpick` |

> 레거시 `system_settings/config.blockedDates` 는 B2B 첫 로그인 시 `companies/airpick` 으로 **1회 자동 이전**됩니다.

앱 **예약 마감** 메뉴에서 저장하는 값:

- **전체 마감**: `companies/{id}.isOpen === false`
- **날짜별 마감**: `companies/{id}.blockedDates` → `["2026-06-01", ...]` (**입고 불가일**)
- **시간당 입고 한도**(선택, 기본 OFF): `hourlyCapEnabled: true` + `maxCarsPerHour: N`  
  → 입고 시각(`departureTime`) 기준 같은 시간대에 N대까지. 홈·`/h`·현장·에어픽이 같은 `reservations`를 세어 합산.
- **동시 주차 대수 한도**(선택, 기본 OFF): `parkingCapEnabled: true` + `maxParkedCars: N`  
  → 입고일~출고일 구간에 겹치는 차량이 N대를 넘으면 만차. `cancelled`·`completed_out` 제외. 출고 완료 시 자동 회복.

홈페이지·B2C 예약 폼 제출 **전**에 `companies/{id}` 를 읽어 **입고일만** 동일하게 막아야 합니다. 서버(`enforceBookingPolicyOnCreate`)가 백스톱입니다.  
(AI Studio 홈: Functions/rules 배포 금지 · 정책 검사는 입고일만.)

## 검증 체크리스트

- [ ] 홈 배포 사이트가 `firebase-applet-config.json` 과 **동일 projectId**
- [ ] 홈에서 예약 후 Firebase Console → `reservations` 에 문서 생성 확인
- [ ] B2B 앱 와와 로그인 → **입고예정** 탭에 동일 차량 표시
- [ ] 앱 현장 접수 후 Console·홈(조회 구현 시)에서 동일 ID 확인
- [ ] 앱에서 입고 처리 후 홈/Console에서 `status` 변경 확인

## 예제 파일

- (2026-12-17) 예전 직접 저장 예제 `integrations/wawavalet-firebase.example.js`는 지웠다. 업체 홈페이지 예약은 `/h/` 서버 창구(createReservation)로만 받는다.
