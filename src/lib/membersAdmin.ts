import { collection, getDocs, limit, query } from 'firebase/firestore';
import { db } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';

/** B2C 카카오 회원 (Firestore members/{uid}) — 본사만 읽는다 */
export type KakaoMemberRow = {
  uid: string;
  name: string;
  phone: string;
  carModel: string;
  carNumber: string;
  reservationCount: number;
  marketingOptIn: boolean;
  createdAt: string;
  updatedAt: string;
};

const MAX_MEMBERS = 5000;

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 가입 최신순 */
export async function fetchKakaoMembers(): Promise<{ rows: KakaoMemberRow[]; capped: boolean }> {
  await ensurePlatformAdminAuth();
  const snap = await getDocs(query(collection(db, 'members'), limit(MAX_MEMBERS)));
  const rows: KakaoMemberRow[] = snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    const ids = Array.isArray(data.reservationIds) ? data.reservationIds : [];
    return {
      uid: d.id,
      name: str(data.name),
      phone: str(data.phone),
      carModel: str(data.carModel),
      carNumber: str(data.carNumber),
      reservationCount: ids.filter((id) => typeof id === 'string' && id.trim()).length,
      marketingOptIn: data.marketingOptIn === true,
      createdAt: str(data.createdAt),
      updatedAt: str(data.updatedAt),
    };
  });
  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { rows, capped: snap.size >= MAX_MEMBERS };
}
