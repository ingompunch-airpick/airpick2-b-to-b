/**
 * 본사 내부 설정 — 테스트 예약을 가려낼 내부 전화번호.
 * Firestore `hqInternal/config` (본사 관리자만 읽기·쓰기, firestore.rules)
 */
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';
import { normalizePhoneDigits } from '../utils/phone';

const REF = () => doc(db, 'hqInternal', 'config');
export const INTERNAL_PHONES_MAX = 30;

export function subscribeInternalPhones(
  onChange: (phones: string[]) => void,
  onError?: (err: Error) => void
): () => void {
  return onSnapshot(
    REF(),
    (snap) => {
      const raw = snap.exists() ? (snap.data() as { phones?: unknown }).phones : [];
      onChange(Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : []);
    },
    (err) => onError?.(err)
  );
}

export async function saveInternalPhones(phones: string[]): Promise<void> {
  await ensurePlatformAdminAuth();
  const clean = Array.from(
    new Set(phones.map((p) => normalizePhoneDigits(p)).filter((d) => d.length >= 10))
  ).slice(0, INTERNAL_PHONES_MAX);
  await setDoc(REF(), {
    phones: clean,
    updatedAt: new Date().toISOString(),
    updatedBy: auth.currentUser?.uid || '',
  });
}
