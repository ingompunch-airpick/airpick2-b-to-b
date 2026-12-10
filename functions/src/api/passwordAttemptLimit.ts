import * as admin from 'firebase-admin';
import { createHash } from 'crypto';
import { logger } from 'firebase-functions';

export const RATE_LIMITED = 'rate_limited' as const;

const COLLECTION = 'passwordAttemptLimits';

/** lookup·cancel: 손님 / partner_login: 업체 앱 로그인 */
export type PasswordAttemptAction = 'lookup' | 'cancel' | 'partner_login' | 'affiliate_login';

type Policy = {
  maxFails: number;
  blockMs: number;
  /** IP 버킷도 같이 볼지 — X-Forwarded-For 는 보내는 쪽이 바꿀 수 있어 대상 기준 잠금에는 쓰지 않는다 */
  useIp: boolean;
  /** 마지막 실패 뒤 이 시간이 지나면 실패 횟수를 다시 0부터 센다 */
  windowMs?: number;
};

/** 대상(조회값·예약·업체) 기준 잠금 — 5회 실패 시 30분 */
const TARGET_LOCK: Policy = {
  maxFails: 5,
  blockMs: 30 * 60 * 1000,
  useIp: false,
  windowMs: 30 * 60 * 1000,
};

const POLICY: Record<PasswordAttemptAction, Policy> = {
  lookup: TARGET_LOCK,
  cancel: TARGET_LOCK,
  /** 업체 앱 로그인 — IP·아이디별 10회 실패 시 5분 */
  partner_login: { maxFails: 10, blockMs: 5 * 60 * 1000, useIp: true },
  /** 제휴 실적 로그인은 10회·10분 잠금 (대표 결정 2026-12-02) */
  affiliate_login: { maxFails: 10, blockMs: 10 * 60 * 1000, useIp: true },
};

export type AttemptBucket = { scope: string; key: string };

/** 예약 1건의 비밀번호 실패 버킷 — 조회·취소가 같이 쓴다 */
export function reservationPinBucket(reservationId: string): AttemptBucket {
  return { scope: 'reservation_pin', key: reservationId };
}

/** 업체 1곳의 로그인 실패 버킷 — 마스터·직원 로그인, 직원 관리 비밀번호 확인이 같이 쓴다 */
export function partnerCompanyBucket(companyId: string): AttemptBucket {
  return { scope: 'partner_company', key: companyId };
}

export class RateLimitedError extends Error {
  readonly code = RATE_LIMITED;
  readonly retryAfterSec: number;
  constructor(retryAfterSec: number) {
    super(RATE_LIMITED);
    this.name = 'RateLimitedError';
    this.retryAfterSec = Math.max(1, retryAfterSec);
  }
}

function docId(scope: string, key: string): string {
  const digest = createHash('sha256')
    .update(`${scope}|${key}`)
    .digest('hex')
    .slice(0, 40);
  return `${scope}_${digest}`;
}

function normalizeKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .slice(0, 80);
}

/** X-Forwarded-For 첫 주소 · 없으면 unknown */
export function clientIpFromRequest(req: {
  headers?: Record<string, string | string[] | undefined>;
  ip?: string;
}): string {
  const raw = req.headers?.['x-forwarded-for'] ?? req.headers?.['X-Forwarded-For'];
  const ff = Array.isArray(raw) ? raw[0] : raw;
  if (typeof ff === 'string' && ff.trim()) {
    return ff.split(',')[0].trim().slice(0, 64);
  }
  if (typeof req.ip === 'string' && req.ip.trim()) return req.ip.trim().slice(0, 64);
  return 'unknown';
}

type LimitDoc = {
  fails?: number;
  blockedUntilMs?: number;
  updatedAt?: string;
};

type AttemptArgs = {
  action: PasswordAttemptAction;
  ip?: string;
  /** 조회값·아이디 등 — 없으면 extra 버킷만 본다 */
  valueKey?: string;
  extra?: AttemptBucket[];
};

/** 한 번에 실패를 적는 버킷 상한 (트랜잭션 쓰기 한도 안쪽) */
const MAX_BUCKETS = 200;

function remainingBlockSec(blockedUntilMs: number, now: number): number {
  return Math.ceil((blockedUntilMs - now) / 1000);
}

function bucketRef(bucket: AttemptBucket): FirebaseFirestore.DocumentReference {
  return admin
    .firestore()
    .collection(COLLECTION)
    .doc(docId(bucket.scope, normalizeKey(bucket.key) || 'empty'));
}

function bucketsFor(args: AttemptArgs): AttemptBucket[] {
  const list: AttemptBucket[] = [];
  if (POLICY[args.action].useIp) {
    list.push({ scope: `${args.action}_ip`, key: normalizeKey(args.ip ?? '') || 'unknown' });
  }
  if (args.valueKey !== undefined) {
    list.push({ scope: `${args.action}_val`, key: args.valueKey });
  }
  return [...list, ...(args.extra ?? [])].slice(0, MAX_BUCKETS);
}

/** 버킷별 남은 잠금 시간(초). 잠기지 않은 버킷은 결과에 없다 */
async function readBlocks(buckets: AttemptBucket[]): Promise<Map<number, number>> {
  const blocked = new Map<number, number>();
  if (!buckets.length) return blocked;
  const now = Date.now();
  const snaps = await admin.firestore().getAll(...buckets.map(bucketRef));
  snaps.forEach((snap, i) => {
    const until = Number((snap.data() as LimitDoc | undefined)?.blockedUntilMs) || 0;
    if (until > now) blocked.set(i, remainingBlockSec(until, now));
  });
  return blocked;
}

/**
 * 버킷 중 하나라도 잠겨 있으면 RateLimitedError.
 * 잠기지 않았으면 통과 (실패 기록은 recordPasswordFailure 에서).
 */
export async function assertPasswordAttemptAllowed(args: AttemptArgs): Promise<void> {
  const blocked = await readBlocks(bucketsFor(args));
  if (blocked.size) throw new RateLimitedError(Math.max(...blocked.values()));
}

/** 예약 id 중 지금 잠겨 있는 것 → 남은 잠금 시간(초) */
export async function blockedReservationPins(
  reservationIds: string[]
): Promise<Map<string, number>> {
  const ids = reservationIds.slice(0, MAX_BUCKETS);
  const blocked = await readBlocks(ids.map(reservationPinBucket));
  return new Map([...blocked].map(([i, sec]) => [ids[i], sec]));
}

/** 비밀번호 실패 1회 기록. 정책의 횟수에 닿으면 그 버킷을 잠근다. */
export async function recordPasswordFailure(args: AttemptArgs): Promise<void> {
  const db = admin.firestore();
  const policy = POLICY[args.action];
  const buckets = bucketsFor(args);
  if (!buckets.length) return;
  const refs = buckets.map(bucketRef);
  const locked: string[] = [];

  await db.runTransaction(async (tx) => {
    locked.length = 0;
    const now = Date.now();
    const snaps = await tx.getAll(...refs);
    for (let i = 0; i < refs.length; i++) {
      const data = snaps[i].exists ? ((snaps[i].data() || {}) as LimitDoc) : {};
      const until = Number(data.blockedUntilMs) || 0;
      let fails = Math.max(0, Math.floor(Number(data.fails) || 0));
      if (until > now) continue;
      if (until > 0 && until <= now) fails = 0;
      const lastFailMs = Date.parse(String(data.updatedAt || '')) || 0;
      if (policy.windowMs && lastFailMs && now - lastFailMs > policy.windowMs) fails = 0;
      fails += 1;
      const next: LimitDoc = {
        fails,
        updatedAt: new Date(now).toISOString(),
      };
      if (fails >= policy.maxFails) {
        next.blockedUntilMs = now + policy.blockMs;
        next.fails = 0;
        locked.push(buckets[i].scope);
      }
      tx.set(refs[i], next, { merge: true });
    }
  });

  if (locked.length) {
    logger.warn('password_attempt_locked', {
      action: args.action,
      scopes: locked,
      blockMinutes: Math.round(policy.blockMs / 60000),
    });
  }
}

export function sendRateLimited(
  res: {
    set: (k: string, v: string) => unknown;
    status: (n: number) => { json: (b: unknown) => unknown };
  },
  err: RateLimitedError
): void {
  res.set('Retry-After', String(err.retryAfterSec));
  res.set('Cache-Control', 'private, no-store');
  res.status(429).json({
    error: RATE_LIMITED,
    retryAfterSec: err.retryAfterSec,
  });
}
