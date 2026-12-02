import { collection, doc, getDoc, getDocs, limit, orderBy, query, where } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, functionsSeoul } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';

/** B2C 카카오 회원 (Firestore members/{uid}) — 본사만 읽는다 */
export type KakaoMemberRow = {
  uid: string;
  name: string;
  phone: string;
  /** 회원 정보에 번호가 없어 최근 예약에서 가져온 번호 */
  phoneFromReservation: boolean;
  carModel: string;
  carNumber: string;
  reservationCount: number;
  marketingOptIn: boolean;
  /** 포인트 잔액(원) — pointAccounts/{uid}, 서버만 쓴다 */
  pointBalance: number;
  createdAt: string;
  updatedAt: string;
};

/** 포인트 적립·사용 기록 한 줄 (pointAccounts/{uid}/entries) */
export type PointEntryRow = {
  id: string;
  type: string;
  won: number;
  balanceAfter: number;
  reservationId: string;
  at: string;
  /** 본사 지급·회수 사유 */
  reason: string;
  /** 본사 지급·회수면 'hq' */
  by: string;
};

const MAX_MEMBERS = 5000;

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 가입 최신순 */
export async function fetchKakaoMembers(): Promise<{ rows: KakaoMemberRow[]; capped: boolean }> {
  await ensurePlatformAdminAuth();
  const [snap, pointSnap] = await Promise.all([
    getDocs(query(collection(db, 'members'), limit(MAX_MEMBERS))),
    // 잔액 문서는 적립·사용이 한 번이라도 있었던 회원만 있다
    getDocs(query(collection(db, 'pointAccounts'), limit(MAX_MEMBERS))).catch(() => null),
  ]);
  const balanceByUid = new Map<string, number>();
  pointSnap?.docs.forEach((d) => {
    balanceByUid.set(d.id, Math.floor(Number(d.data().balance) || 0));
  });
  const latestIdByUid = new Map<string, string>();
  const rows: KakaoMemberRow[] = snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    const ids = (Array.isArray(data.reservationIds) ? data.reservationIds : []).filter(
      (id): id is string => typeof id === 'string' && id.trim().length > 0
    );
    const phone = str(data.phone);
    // reservationIds 는 최근 접수가 앞(Functions 정렬)
    if (phone.replace(/\D/g, '').length < 10 && ids[0]) latestIdByUid.set(d.id, ids[0]);
    return {
      uid: d.id,
      name: str(data.name),
      phone,
      phoneFromReservation: false,
      carModel: str(data.carModel),
      carNumber: str(data.carNumber),
      reservationCount: ids.length,
      marketingOptIn: data.marketingOptIn === true,
      pointBalance: balanceByUid.get(d.id) ?? 0,
      createdAt: str(data.createdAt),
      updatedAt: str(data.updatedAt),
    };
  });
  // 회원 정보에 번호가 빠진 회원은 최근 예약의 연락처로 채워 보여 준다 (회원 문서는 안 고친다)
  const missing = [...latestIdByUid.entries()];
  for (let i = 0; i < missing.length; i += 20) {
    await Promise.all(
      missing.slice(i, i + 20).map(async ([uid, reservationId]) => {
        const res = await getDoc(doc(db, 'reservations', reservationId)).catch(() => null);
        const phone = str(res?.data()?.phone);
        if (phone.replace(/\D/g, '').length < 10) return;
        const row = rows.find((r) => r.uid === uid);
        if (row) {
          row.phone = phone;
          row.phoneFromReservation = true;
        }
      })
    );
  }
  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { rows, capped: snap.size >= MAX_MEMBERS };
}

/** 한 회원의 포인트 기록 — 최근 순, 최대 50줄 */
export async function fetchPointEntries(uid: string): Promise<PointEntryRow[]> {
  await ensurePlatformAdminAuth();
  const snap = await getDocs(
    query(collection(db, 'pointAccounts', uid, 'entries'), orderBy('at', 'desc'), limit(50))
  );
  return snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    return {
      id: d.id,
      type: str(data.type),
      won: Math.floor(Number(data.won) || 0),
      balanceAfter: Math.floor(Number(data.balanceAfter) || 0),
      reservationId: str(data.reservationId),
      at: str(data.at),
      reason: str(data.reason),
      by: str(data.by),
    };
  });
}

/** 본사 포인트 지급·회수 — 서버(adjustMemberPoints)가 잔액·기록을 함께 바꾼다. 새 잔액을 돌려준다. */
export async function adjustMemberPoints(input: {
  uid: string;
  kind: 'grant' | 'revoke';
  won: number;
  reason: string;
  reservationId?: string;
}): Promise<number> {
  await ensurePlatformAdminAuth();
  const call = httpsCallable<typeof input, { ok: boolean; balance: number }>(
    functionsSeoul,
    'adjustMemberPoints'
  );
  const res = await call(input);
  return Math.floor(Number(res.data?.balance) || 0);
}


/** 고객 조회 — 카카오 회원 한 명 (회원 정보 + 포인트 잔액) */
export type MemberCard = {
  uid: string;
  exists: boolean;
  name: string;
  phone: string;
  marketingOptIn: boolean;
  createdAt: string;
  pointBalance: number;
  deleted: boolean;
};

export async function fetchMemberCard(uid: string): Promise<MemberCard> {
  await ensurePlatformAdminAuth();
  const [m, p] = await Promise.all([
    getDoc(doc(db, 'members', uid)),
    getDoc(doc(db, 'pointAccounts', uid)).catch(() => null),
  ]);
  const data = (m.exists() ? m.data() : {}) as Record<string, unknown>;
  const acc = (p?.exists() ? p.data() : {}) as Record<string, unknown>;
  return {
    uid,
    exists: m.exists(),
    name: str(data.name),
    phone: str(data.phone),
    marketingOptIn: data.marketingOptIn === true,
    createdAt: str(data.createdAt),
    pointBalance: Math.floor(Number(acc.balance) || 0),
    deleted: typeof acc.memberDeletedAt === 'string',
  };
}

/** 예약별 후기 (본사는 숨김 후기도 읽는다) — { 예약 id: { 별점, 상태 } } */
export async function fetchReviewsByReservationIds(
  ids: string[]
): Promise<Record<string, { rating: number; status: string }>> {
  await ensurePlatformAdminAuth();
  const out: Record<string, { rating: number; status: string }> = {};
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 10) {
    const chunk = unique.slice(i, i + 10);
    const snap = await getDocs(query(collection(db, 'reviews'), where('reservationId', 'in', chunk)));
    snap.docs.forEach((d) => {
      const data = d.data() as Record<string, unknown>;
      const rid = str(data.reservationId);
      if (rid) out[rid] = { rating: Math.round(Number(data.rating) || 0), status: str(data.status) };
    });
  }
  return out;
}
