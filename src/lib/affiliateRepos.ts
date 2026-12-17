import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { ensureFirestoreAuth } from './firebaseAuth';
import {
  AFFILIATE_COLLECTION,
  AFFILIATE_PRIVATE_COLLECTION,
  AFFILIATE_PRIVATE_KEYS,
  AFFILIATE_SECRETS_COLLECTION,
  DEFAULT_AFFILIATE_MARKETING_BUDGET_WON,
  assertAffiliateBudgetAllocation,
  generateAffiliatePortalPassword,
  normalizeAffiliateCode,
  normalizeAffiliateName,
  normalizeAffiliateRewardWon,
  type AffiliateDoc,
  type AffiliateStatus,
} from '../utils/affiliate';
import type { Reservation } from '../types';

export type AffiliateRow = AffiliateDoc & { id: string };

export type CreateAffiliateResult = AffiliateRow & {
  /** 등록 직후 한 번만 표시용 */
  initialPassword: string;
};


type AffiliatePrivate = { phone?: string; memo?: string; createdByEmail?: string };

function readPrivate(raw: Record<string, unknown> | undefined): AffiliatePrivate {
  if (!raw) return {};
  const out: AffiliatePrivate = {};
  if (typeof raw.phone === 'string' && raw.phone.trim()) out.phone = raw.phone.trim().slice(0, 20);
  if (typeof raw.memo === 'string' && raw.memo.trim()) out.memo = raw.memo.trim().slice(0, 200);
  if (typeof raw.createdByEmail === 'string' && raw.createdByEmail.trim()) {
    out.createdByEmail = raw.createdByEmail.trim().slice(0, 120);
  }
  return out;
}

function hasLegacyPrivate(raw: Record<string, unknown>): boolean {
  return AFFILIATE_PRIVATE_KEYS.some((k) => k in raw);
}

/** 본사 전용 칸 읽기 — 본사가 아니면 규칙이 막으니 빈 값 */
async function readPrivateDoc(id: string): Promise<AffiliatePrivate> {
  try {
    const snap = await getDoc(doc(db, AFFILIATE_PRIVATE_COLLECTION, id));
    return snap.exists() ? readPrivate(snap.data() as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 공개 문서 예산 칸 — 규칙이 요구하는 칸을 같이 맞춘다 */
function budgetFields(row: AffiliateRow) {
  return {
    marketingBudgetWon: row.marketingBudgetWon,
    customerDiscountWon: row.customerDiscountWon,
    referrerCreditWon: row.referrerCreditWon,
  };
}

/**
 * 예전 문서: 공개 affiliates 에 있던 전화·메모·만든 계정을 본사 전용 문서로 옮기고 공개 문서에서 지운다 (점검 직-7).
 * 본사 전용 문서 저장이 실패하면 공개 문서를 지우지 않는다.
 */
async function moveLegacyPrivate(row: AffiliateRow, raw: Record<string, unknown>): Promise<void> {
  const legacy = readPrivate(raw);
  if (Object.keys(legacy).length) {
    await setDoc(
      doc(db, AFFILIATE_PRIVATE_COLLECTION, row.id),
      { ...legacy, updatedAt: new Date().toISOString() },
      { merge: true }
    );
  }
  await updateDoc(doc(db, AFFILIATE_COLLECTION, row.id), {
    ...budgetFields(row),
    updatedAt: new Date().toISOString(),
    phone: deleteField(),
    memo: deleteField(),
    createdByEmail: deleteField(),
  });
}

function coerceAffiliateDoc(
  id: string,
  raw: Record<string, unknown>,
  priv: AffiliatePrivate = {}
): AffiliateRow {
  // 본사 전용 문서가 먼저, 없으면 예전 공개 문서 값
  const legacy = readPrivate(raw);
  const phone = priv.phone ?? legacy.phone;
  const memo = priv.memo ?? legacy.memo;
  const createdByEmail = priv.createdByEmail ?? legacy.createdByEmail;
  const customerDiscountWon = normalizeAffiliateRewardWon(raw.customerDiscountWon);
  const referrerCreditWon = normalizeAffiliateRewardWon(raw.referrerCreditWon);
  const hasBudget = raw.marketingBudgetWon !== undefined && raw.marketingBudgetWon !== null;
  const marketingBudgetWon = hasBudget
    ? normalizeAffiliateRewardWon(raw.marketingBudgetWon)
    : Math.max(
        customerDiscountWon + referrerCreditWon,
        DEFAULT_AFFILIATE_MARKETING_BUDGET_WON
      );

  return {
    id,
    code: String(raw.code || id),
    name: String(raw.name || ''),
    status: raw.status === 'suspended' ? 'suspended' : 'active',
    marketingBudgetWon,
    customerDiscountWon,
    referrerCreditWon,
    createdAt: String(raw.createdAt || ''),
    updatedAt: String(raw.updatedAt || ''),
    ...(phone ? { phone } : {}),
    ...(memo ? { memo } : {}),
    ...(createdByEmail ? { createdByEmail } : {}),
  };
}

export async function listAffiliates(): Promise<AffiliateRow[]> {
  await ensureFirestoreAuth();
  const [snap, privSnap] = await Promise.all([
    getDocs(query(collection(db, AFFILIATE_COLLECTION), orderBy('createdAt', 'desc'))),
    getDocs(collection(db, AFFILIATE_PRIVATE_COLLECTION)).catch(() => null),
  ]);
  const privById = new Map<string, AffiliatePrivate>();
  privSnap?.docs.forEach((d) => privById.set(d.id, readPrivate(d.data() as Record<string, unknown>)));

  const rows = snap.docs.map((d) => {
    const raw = d.data() as Record<string, unknown>;
    const row = coerceAffiliateDoc(d.id, raw, privById.get(d.id));
    // 본사 전용 문서를 읽을 수 있을 때만 옮긴다 (규칙 배포 전이면 건너뜀)
    if (privSnap && hasLegacyPrivate(raw)) {
      void moveLegacyPrivate(row, raw).catch((err) =>
        console.warn('affiliate private move skipped', d.id, err)
      );
    }
    return row;
  });
  return rows;
}

export async function getAffiliate(code: string): Promise<AffiliateRow | null> {
  const id = normalizeAffiliateCode(code);
  if (!id) return null;
  await ensureFirestoreAuth();
  const [snap, priv] = await Promise.all([getDoc(doc(db, AFFILIATE_COLLECTION, id)), readPrivateDoc(id)]);
  if (!snap.exists()) return null;
  return coerceAffiliateDoc(snap.id, snap.data() as Record<string, unknown>, priv);
}

export async function createAffiliate(input: {
  code: string;
  name: string;
  phone?: string;
  memo?: string;
  marketingBudgetWon?: number;
  customerDiscountWon?: number;
  referrerCreditWon?: number;
}): Promise<CreateAffiliateResult> {
  const code = normalizeAffiliateCode(input.code);
  if (!code) {
    throw new Error('코드는 영문 소문자·숫자·밑줄 3~16자여야 합니다.');
  }
  const name = normalizeAffiliateName(input.name);
  if (!name) throw new Error('이름을 입력해 주세요.');

  const marketingBudgetWon = normalizeAffiliateRewardWon(
    input.marketingBudgetWon ?? DEFAULT_AFFILIATE_MARKETING_BUDGET_WON
  );
  const customerDiscountWon = normalizeAffiliateRewardWon(input.customerDiscountWon);
  const referrerCreditWon = normalizeAffiliateRewardWon(input.referrerCreditWon);
  assertAffiliateBudgetAllocation({
    marketingBudgetWon,
    customerDiscountWon,
    referrerCreditWon,
  });

  await ensureFirestoreAuth();
  const ref = doc(db, AFFILIATE_COLLECTION, code);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    throw new Error(`이미 있는 코드입니다: ${code}`);
  }

  const now = new Date().toISOString();
  const payload: AffiliateDoc = {
    code,
    name,
    status: 'active',
    marketingBudgetWon,
    customerDiscountWon,
    referrerCreditWon,
    createdAt: now,
    updatedAt: now,
  };
  // 파트너 전화·본사 메모·만든 계정은 본사만 읽는 문서에 (점검 직-7). 공개 문서는 링크 할인에 필요한 칸만
  const priv = readPrivate({
    phone: input.phone,
    memo: input.memo,
    createdByEmail: auth.currentUser?.email ?? undefined,
  });
  const initialPassword = generateAffiliatePortalPassword();
  await setDoc(ref, payload);
  if (Object.keys(priv).length) {
    try {
      await setDoc(doc(db, AFFILIATE_PRIVATE_COLLECTION, code), { ...priv, updatedAt: now });
    } catch {
      // 새 규칙 배포 전 — 예전처럼 공개 문서에 둔다. 다음에 제휴 화면을 열면 옮긴다
      await updateDoc(ref, { ...priv });
    }
  }
  // 제휴사는 affiliates(+secrets)만 생성 — companies / 업체 Gate 계정은 절대 만들지 않음
  await setDoc(doc(db, AFFILIATE_SECRETS_COLLECTION, code), {
    password: initialPassword,
    updatedAt: now,
  });
  return { id: code, ...payload, ...priv, initialPassword };
}

/** 제휴 실적 포털 비밀번호 설정·재발급 */
export async function setAffiliatePortalPassword(
  code: string,
  password: string
): Promise<void> {
  const id = normalizeAffiliateCode(code);
  const pw = String(password || '').trim();
  if (!id) throw new Error('잘못된 코드입니다.');
  if (pw.length < 4 || pw.length > 64) {
    throw new Error('비밀번호는 4~64자로 입력해 주세요.');
  }
  await ensureFirestoreAuth();
  const aff = await getDoc(doc(db, AFFILIATE_COLLECTION, id));
  if (!aff.exists()) throw new Error('제휴를 찾을 수 없습니다.');
  await setDoc(
    doc(db, AFFILIATE_SECRETS_COLLECTION, id),
    { password: pw, updatedAt: new Date().toISOString() },
    { merge: true }
  );
}

/** 비밀번호가 설정돼 있는지 (값은 반환하지 않음) */
export async function affiliatePortalPasswordSet(code: string): Promise<boolean> {
  const id = normalizeAffiliateCode(code);
  if (!id) return false;
  await ensureFirestoreAuth();
  const snap = await getDoc(doc(db, AFFILIATE_SECRETS_COLLECTION, id));
  if (!snap.exists()) return false;
  const pw = String((snap.data() as { password?: string }).password || '').trim();
  return pw.length >= 4;
}

export async function updateAffiliate(
  code: string,
  patch: {
    name?: string;
    phone?: string | null;
    memo?: string | null;
    status?: AffiliateStatus;
    marketingBudgetWon?: number;
    customerDiscountWon?: number;
    referrerCreditWon?: number;
  }
): Promise<void> {
  const id = normalizeAffiliateCode(code);
  if (!id) throw new Error('잘못된 코드입니다.');
  await ensureFirestoreAuth();

  const ref = doc(db, AFFILIATE_COLLECTION, id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('제휴를 찾을 수 없습니다.');
  const current = coerceAffiliateDoc(snap.id, snap.data() as Record<string, unknown>);

  const marketingBudgetWon =
    patch.marketingBudgetWon !== undefined
      ? normalizeAffiliateRewardWon(patch.marketingBudgetWon)
      : current.marketingBudgetWon;
  const customerDiscountWon =
    patch.customerDiscountWon !== undefined
      ? normalizeAffiliateRewardWon(patch.customerDiscountWon)
      : current.customerDiscountWon;
  const referrerCreditWon =
    patch.referrerCreditWon !== undefined
      ? normalizeAffiliateRewardWon(patch.referrerCreditWon)
      : current.referrerCreditWon;

  assertAffiliateBudgetAllocation({
    marketingBudgetWon,
    customerDiscountWon,
    referrerCreditWon,
  });

  const next: Record<string, unknown> = {
    updatedAt: new Date().toISOString(),
    marketingBudgetWon,
    customerDiscountWon,
    referrerCreditWon,
  };
  if (patch.name !== undefined) {
    const name = normalizeAffiliateName(patch.name);
    if (!name) throw new Error('이름을 입력해 주세요.');
    next.name = name;
  }
  if (patch.status !== undefined) next.status = patch.status;

  const privPatch: Record<string, unknown> = {};
  const legacy = readPrivate(snap.data() as Record<string, unknown>);
  if (legacy.createdByEmail) privPatch.createdByEmail = legacy.createdByEmail;
  if (patch.phone !== undefined) {
    privPatch.phone = patch.phone?.trim() ? patch.phone.trim().slice(0, 20) : deleteField();
  } else if (legacy.phone) {
    privPatch.phone = legacy.phone;
  }
  if (patch.memo !== undefined) {
    privPatch.memo = patch.memo?.trim() ? patch.memo.trim().slice(0, 200) : deleteField();
  } else if (legacy.memo) {
    privPatch.memo = legacy.memo;
  }
  let privSaved = true;
  if (Object.keys(privPatch).length) {
    try {
      await setDoc(
        doc(db, AFFILIATE_PRIVATE_COLLECTION, id),
        { ...privPatch, updatedAt: new Date().toISOString() },
        { merge: true }
      );
    } catch {
      privSaved = false;
    }
  }
  if (privSaved) {
    // 예전 문서에 남은 본사 전용 칸은 공개 문서에서 지운다 (점검 직-7)
    for (const key of AFFILIATE_PRIVATE_KEYS) next[key] = deleteField();
  } else {
    // 새 규칙 배포 전 — 예전처럼 공개 문서에 둔다
    if (patch.phone !== undefined) next.phone = privPatch.phone;
    if (patch.memo !== undefined) next.memo = privPatch.memo;
  }

  await updateDoc(ref, next);
}

export async function deleteAffiliate(code: string): Promise<void> {
  const id = normalizeAffiliateCode(code);
  if (!id) throw new Error('잘못된 코드입니다.');
  await ensureFirestoreAuth();
  await deleteDoc(doc(db, AFFILIATE_COLLECTION, id));
  try {
    await deleteDoc(doc(db, AFFILIATE_SECRETS_COLLECTION, id));
  } catch {
    // secrets 없으면 무시
  }
  try {
    await deleteDoc(doc(db, AFFILIATE_PRIVATE_COLLECTION, id));
  } catch {
    // 본사 전용 문서 없으면 무시
  }
}

export type AffiliateStats = {
  bookings: number;
  completedOut: number;
  cancelled: number;
  revenue: number;
};

/** B2C가 affiliateCode 를 남긴 예약을 집계 */
export function computeAffiliateStats(
  reservations: Reservation[],
  code: string,
  opts?: { sinceIso?: string }
): AffiliateStats {
  const id = normalizeAffiliateCode(code);
  const since = opts?.sinceIso ? Date.parse(opts.sinceIso) : 0;
  let bookings = 0;
  let completedOut = 0;
  let cancelled = 0;
  let revenue = 0;

  if (!id) {
    return { bookings, completedOut, cancelled, revenue };
  }

  for (const r of reservations) {
    const codeOnRes = String(r.affiliateCode || '')
      .trim()
      .toLowerCase();
    if (codeOnRes !== id) continue;
    const t = Date.parse(r.createdAt || '');
    if (since && (!Number.isFinite(t) || t < since)) continue;

    bookings += 1;
    if (r.status === 'completed_out') {
      completedOut += 1;
      const price = Number(r.totalPrice);
      if (Number.isFinite(price) && price > 0) revenue += price;
    }
    if (r.status === 'cancelled') cancelled += 1;
  }

  return { bookings, completedOut, cancelled, revenue };
}
