import * as admin from 'firebase-admin';
import { onCall, HttpsError } from 'firebase-functions/v2/https';

/**
 * 에어픽 등급 — 최근 1년 주차 일수로 정한다 (2026-12-14 대표님 결정).
 * - 출고 완료된 회원 예약만 (가입 후 회원으로 접수한 예약, memberProvider 표시)
 * - 일수: 맡긴 날 ~ 찾은 날 전부 (12/20~12/24 = 5일)
 * - 차가 두 대면 각각 센다
 * - 최근 1년: 찾은 날이 오늘 기준 365일 안
 * 할인 적용(요금 계산)도 이 함수를 써서 같은 기준을 지킨다.
 */

export const GRADE_TIERS = [
  { id: 'gold', name: '골드', minDays: 20, discountRate: 0.03 },
  { id: 'silver', name: '실버', minDays: 10, discountRate: 0.02 },
] as const;

const DONE_STATUSES = new Set(['checked_out', 'completed_out']);
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 365;

function ymd(value: unknown): string {
  const s = String(value ?? '').trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function ymdToUtc(s: string): number {
  return Date.parse(`${s}T00:00:00Z`);
}

/** 한국 날짜 기준 오늘 */
export function seoulToday(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 예약 하나의 주차 일수 (맡긴 날~찾은 날 포함). 날짜가 이상하면 0 */
export function parkingDays(row: Record<string, unknown>): number {
  const dep = ymd(row.departureDate);
  const arr = ymd(row.arrivalDate) || dep;
  if (!dep || arr < dep) return dep ? 1 : 0;
  return Math.round((ymdToUtc(arr) - ymdToUtc(dep)) / DAY_MS) + 1;
}

/** 등급에 세는 예약인지 */
export function countsForGrade(row: Record<string, unknown>, uid: string, today: string): boolean {
  if (!uid || String(row.userId ?? '') !== uid) return false;
  if (!String(row.memberProvider ?? '').trim()) return false;
  if (!DONE_STATUSES.has(String(row.status ?? ''))) return false;
  const end = ymd(row.arrivalDate) || ymd(row.departureDate);
  if (!end || end > today) return false;
  return ymdToUtc(today) - ymdToUtc(end) < WINDOW_DAYS * DAY_MS;
}

export type MemberGrade = {
  days: number;
  gradeId: 'gold' | 'silver' | 'basic';
  gradeName: string;
  discountRate: number;
  nextGradeName: string | null;
  daysToNext: number;
};

export function computeMemberGrade(
  rows: Record<string, unknown>[],
  uid: string,
  now: Date = new Date()
): MemberGrade {
  const today = seoulToday(now);
  const days = rows
    .filter((row) => countsForGrade(row, uid, today))
    .reduce((sum, row) => sum + parkingDays(row), 0);
  const tier = GRADE_TIERS.find((t) => days >= t.minDays);
  const next = [...GRADE_TIERS].reverse().find((t) => days < t.minDays);
  return {
    days,
    gradeId: tier ? tier.id : 'basic',
    gradeName: tier ? tier.name : '일반',
    discountRate: tier ? tier.discountRate : 0,
    nextGradeName: next ? next.name : null,
    daysToNext: next ? next.minDays - days : 0,
  };
}

/** 손님 사이트 마이페이지 — 로그인한 회원의 등급 */
export const getMyGrade = onCall({ region: 'asia-northeast3', maxInstances: 10 }, async (request) => {
  const provider = request.auth?.token.firebase?.sign_in_provider;
  if (!request.auth || !provider || provider === 'anonymous') {
    throw new HttpsError('unauthenticated', '로그인이 필요합니다.');
  }
  const uid = request.auth.uid;
  const snap = await admin
    .firestore()
    .collection('reservations')
    .where('userId', '==', uid)
    .limit(500)
    .get();
  return computeMemberGrade(
    snap.docs.map((d) => d.data() as Record<string, unknown>),
    uid
  );
});
