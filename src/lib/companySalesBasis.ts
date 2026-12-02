import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { ensureFirestoreAuth } from './firebaseAuth';

export type SalesBasis = 'checkin' | 'checkout';

/** 업체 대시보드 매출 기준 저장 (업체 문서 salesBasis) */
export async function saveCompanySalesBasis(companyId: string, basis: SalesBasis): Promise<void> {
  const id = companyId.trim();
  if (!id) return;
  await ensureFirestoreAuth();
  await setDoc(
    doc(db, 'companies', id),
    { salesBasis: basis, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}
