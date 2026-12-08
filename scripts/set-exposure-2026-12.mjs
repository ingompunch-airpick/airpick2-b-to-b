/**
 * 2026년 12월만: 손님 사이트 추천순 가중치를 대표 결정값으로 바꾼다.
 *   실내 1위 확률: 와와 40% · 주차벅스 30% · 아시아 30%  (4 : 3 : 3)
 *   야외는 지금과 같게 유지: 와와 50% · 가유·안녕·시즌 각 16.7%  (4 : 4/3 : 4/3 : 4/3)
 *
 * 실내·야외가 같은 가중치를 같이 쓰므로, 야외 업체를 4/3으로 맞춰야 야외 비율이 그대로다.
 * 1월 1일 13:07(KST) 자동 확정 때 12월 운영 점수로 새 가중치가 나와 원래 방식으로 돌아간다.
 * 주의: 그 전에 본사에서 「11월 다시 계산」을 누르면 이 값이 덮어써진다.
 *
 * Usage:
 *   node scripts/set-exposure-2026-12.mjs           # 지금 값과 바꿀 값만 보여 줌
 *   node scripts/set-exposure-2026-12.mjs --apply   # 저장
 *
 * Auth: GOOGLE_APPLICATION_CREDENTIALS 또는 gcloud auth application-default login
 */
import admin from 'firebase-admin';

const PROJECT_ID = 'airpick-reservation';
const MONTH = '2026-12';
const WEIGHTS = {
  wawa: 4,
  bucks: 3,
  asia: 3,
  gayu: 4 / 3,
  hi: 4 / 3,
  season: 4 / 3,
};

const apply = process.argv.includes('--apply');
admin.initializeApp({ projectId: PROJECT_ID });
const db = admin.firestore();

const current = await db.collection('partnerExposure').doc('current').get();
const data = current.data() || {};
console.log('지금 적용 달:', data.appliesMonth, '/ 가중치:', JSON.stringify(data.weights));
if (data.appliesMonth !== MONTH) {
  console.error(`current 문서가 ${MONTH} 것이 아니라 멈춥니다.`);
  process.exit(1);
}
console.log('바꿀 가중치:', JSON.stringify(WEIGHTS));

if (!apply) {
  console.log('미리 보기만 했습니다. 저장하려면 --apply 를 붙이세요.');
  process.exit(0);
}

const next = {
  ...data,
  weights: WEIGHTS,
  manualOverride: {
    by: 'ceo-decision-2026-12-08',
    note: '12월만 실내 와와40·벅스30·아시아30, 야외 유지',
    previousWeights: data.weights || {},
    at: new Date().toISOString(),
  },
};
const batch = db.batch();
batch.set(db.collection('partnerExposure').doc('current'), next);
batch.set(db.collection('partnerExposure').doc(MONTH), next);
await batch.commit();
console.log('저장했습니다. 손님 사이트는 새로 들어오는 방문부터 바로 적용됩니다(배포 필요 없음).');
