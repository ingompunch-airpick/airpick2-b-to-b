import * as admin from 'firebase-admin';
import { publicCarMask } from '../utils/carNumber';
import { recomputeCompanyRating } from './aggregate';

/**
 * 예전 후기의 차량번호를 공개용 모양(2**나****)으로 다시 가린다 (대표 결정 2026-11-29).
 * 공개 후기는 누구나 읽을 수 있어서, 화면만 가리지 않고 저장된 값도 바꾼다.
 * 이미 바뀐 후기는 건너뛰므로 매일 돌아도 쓰기는 처음 한 번뿐이다.
 */
export async function remaskReviewCarNumbers(): Promise<number> {
  const db = admin.firestore();
  const snap = await db.collection('reviews').where('carMask', '>', '').limit(1000).get();
  const companies = new Set<string>();
  let changed = 0;
  let batch = db.batch();
  let inBatch = 0;
  for (const doc of snap.docs) {
    const current = String(doc.get('carMask') || '');
    const next = publicCarMask(current);
    if (!next || next === current) continue;
    batch.update(doc.ref, { carMask: next });
    changed += 1;
    inBatch += 1;
    const companyId = String(doc.get('companyId') || '').trim();
    if (companyId) companies.add(companyId);
    if (inBatch >= 400) {
      await batch.commit();
      batch = db.batch();
      inBatch = 0;
    }
  }
  if (inBatch > 0) await batch.commit();
  // 업체별 공개 요약(최근 후기)도 새 값으로
  for (const companyId of companies) {
    await recomputeCompanyRating(db, companyId);
  }
  return changed;
}
