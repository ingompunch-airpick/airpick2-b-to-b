import * as admin from 'firebase-admin';
import { createHash } from 'crypto';
import { logger } from 'firebase-functions';

export const RATE_LIMITED = 'rate_limited' as const;

const COLLECTION = 'passwordAttemptLimits';

/**
 * lookup·cancel·review: 손님
 * partner_login: 업체 앱 로그인 계정(아이디) / partner_login_company: 같은 업체 로그인 실패 합계 (안전장치)
 * partner_master_check: 직원 관리 때 마스터 비밀번호 확인
 */
export type PasswordAttemptAction =
  | 'lookup'
  | 'cancel'
  | 'review'
  | 'partner_login'
  | 'partner_login_company'
  | 'partner_master_check'
  | 'affiliate_login';

type Policy = {
  maxFails: number;
  blockMs: number;
  /** IP 버킷도 같이 볼지 — X-Forwarded-For 는 보내는 쪽이 바꿀 수 있어 대상 기준 잠금에는 쓰지 않는다 */
  useIp: boolean;
  /** 마지막 실패 뒤 이 시간이 지나면 실패 횟수를 다시 0부터 센다 */
  windowMs?: number;
  /** windowMs 를 마지막 실패가 아니라 첫 실패부터 잰다 (띄엄띄엄 쌓인 실패로 잠기지 않게) */
  fixedWindow?: boolean;
};

/** 대상(조회값·예약·업체) 기준 잠금 — 5회 실패 시 30분 */
const TARGET_LOCK: Policy = {
  maxFails: 5,
  blockMs: 30 * 60 * 1000,
  useIp: false,
  windowMs: 30 * 60 * 1000,
};

const MIN = 60 * 1000;

const POLICY: Record<PasswordAttemptAction, Policy> = {
  lookup: TARGET_LOCK,
  cancel: TARGET_LOCK,
  review: TARGET_LOCK,
  /** 업체 로그인은 계정마다 30분 안에 5회 실패 시 그 계정만 10분 잠금 (고객 요청 2026-12-10) */
  partner_login: { maxFails: 5, blockMs: 10 * MIN, useIp: false, windowMs: 30 * MIN, fixedWindow: true },
  /** 안전장치 — 같은 업체로 30분 안에 30회 실패하면 업체 전체 로그인 10분 잠금 */
  partner_login_company: { maxFails: 30, blockMs: 10 * MIN, useIp: false, windowMs: 30 * MIN, fixedWindow: true },
  partner_master_check: TARGET_LOCK,
  /** 제휴 실적 로그인은 10회·10분 잠금 (대표 결정 2026-12-02) */
  affiliate_login: { maxFails: 10, blockMs: 10 * 60 * 1000, useIp: true },
};

export type AttemptBucket = { scope: string; key: string };

/** 예약 1건의 비밀번호 실패 버킷 — 조회·취소·후기 작성이 같이 쓴다 */
export function reservationPinBucket(reservationId: string): AttemptBucket {
  return { scope: 'reservation_pin', key: reservationId };
}

/** 업체 1곳의 로그인 실패 합계 버킷 — 그 업체 마스터·직원 로그인 실패를 모두 더한다 */
export function partnerCompanyBucket(companyId: string): AttemptBucket {
  return { scope: 'partner_company', key: companyId };
}

/** 직원 관리 때 마스터 비밀번호 확인 버킷 — 업체 기준 5회 30분 */
export function partnerMasterCheckBucket(companyId: string): AttemptBucket {
  return { scope: 'partner_master_check', key: companyId };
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
  /** fixedWindow 정책의 첫 실패 시각 */
  windowStartedAt?: string;
  /** Firestore TTL 정책을 켜면 이 시각 뒤에 문서가 지워진다 (선택) */
  expireAt?: FirebaseFirestore.Timestamp;
};

type LimitState = { fails: number; blockedUntilMs: number; windowStartMs?: number };

/** 끝난 잠금과 오래된 실패를 걷어 낸 지금 상태 */
function currentState(data: LimitDoc, policy: Policy, now: number): LimitState {
  let fails = Math.max(0, Math.floor(Number(data.fails) || 0));
  let blockedUntilMs = Number(data.blockedUntilMs) || 0;
  if (blockedUntilMs && blockedUntilMs <= now) {
    fails = 0;
    blockedUntilMs = 0;
  }
  const lastMs = Date.parse(String(data.updatedAt || '')) || 0;
  const startMs = Date.parse(String(data.windowStartedAt || '')) || lastMs;
  const fromMs = policy.fixedWindow ? startMs : lastMs;
  if (!blockedUntilMs && policy.windowMs && fromMs && now - fromMs > policy.windowMs) fails = 0;
  if (!policy.fixedWindow) return { fails, blockedUntilMs };
  return { fails, blockedUntilMs, windowStartMs: fails > 0 ? startMs || now : 0 };
}

/** 시도 1회를 센 뒤의 상태. 이미 잠겨 있으면 null (세지 않는다) */
export function countedAttempt(
  action: PasswordAttemptAction,
  data: LimitDoc,
  now: number
): LimitState | null {
  const policy = POLICY[action];
  const state = currentState(data, policy, now);
  if (state.blockedUntilMs > now) return null;
  const fails = Math.min(state.fails + 1, policy.maxFails);
  const next = { fails, blockedUntilMs: fails >= policy.maxFails ? now + policy.blockMs : 0 };
  return policy.fixedWindow ? { ...next, windowStartMs: state.windowStartMs || now } : next;
}

/** 먼저 센 1회를 되돌린 뒤의 상태. 그 1회 때문에 걸린 잠금이면 함께 푼다 */
export function releasedAttempt(
  action: PasswordAttemptAction,
  data: LimitDoc,
  now: number
): LimitState {
  const policy = POLICY[action];
  const state = currentState(data, policy, now);
  const fails = Math.max(0, state.fails - 1);
  const next = { fails, blockedUntilMs: fails < policy.maxFails ? 0 : state.blockedUntilMs };
  return policy.fixedWindow ? { ...next, windowStartMs: fails > 0 ? state.windowStartMs : 0 } : next;
}

const KEEP_MS = 24 * 60 * 60 * 1000;

function limitDoc(state: LimitState, now: number): LimitDoc {
  return {
    fails: state.fails,
    ...(state.blockedUntilMs ? { blockedUntilMs: state.blockedUntilMs } : {}),
    ...(state.windowStartMs ? { windowStartedAt: new Date(state.windowStartMs).toISOString() } : {}),
    updatedAt: new Date(now).toISOString(),
    expireAt: admin.firestore.Timestamp.fromMillis(Math.max(state.blockedUntilMs, now) + KEEP_MS),
  };
}

type AttemptArgs = {
  action: PasswordAttemptAction;
  ip?: string;
  /** 조회값·아이디 등 — 없으면 extra 버킷만 본다 */
  valueKey?: string;
  extra?: AttemptBucket[];
};

/** 한 번에 세는 버킷 상한 (트랜잭션 쓰기 한도 안쪽) */
const MAX_BUCKETS = 200;
/** 조회 한 번에 비밀번호를 대조하는 예약 수 상한 — 조회값 버킷 1개를 뺀 나머지 */
export const MAX_PIN_CANDIDATES = MAX_BUCKETS - 1;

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

/**
 * 버킷마다 시도 1회를 센다 (읽기와 쓰기가 한 트랜잭션).
 * rejectIfLocked 면 잠긴 버킷이 하나라도 있을 때 아무것도 세지 않고 RateLimitedError.
 */
async function countAttempt(args: AttemptArgs, rejectIfLocked: boolean): Promise<void> {
  const policy = POLICY[args.action];
  const buckets = bucketsFor(args);
  if (!buckets.length) return;
  const refs = buckets.map(bucketRef);
  const locked: string[] = [];

  await admin.firestore().runTransaction(async (tx) => {
    locked.length = 0;
    const now = Date.now();
    const snaps = await tx.getAll(...refs);
    const next = snaps.map((snap) =>
      countedAttempt(args.action, (snap.data() || {}) as LimitDoc, now)
    );
    if (rejectIfLocked && next.some((state) => !state)) {
      const untils = snaps.map((snap) => Number((snap.data() as LimitDoc | undefined)?.blockedUntilMs) || 0);
      throw new RateLimitedError(remainingBlockSec(Math.max(...untils), now));
    }
    next.forEach((state, i) => {
      if (!state) return;
      if (state.blockedUntilMs) locked.push(buckets[i].scope);
      tx.set(refs[i], limitDoc(state, now));
    });
  });

  if (locked.length) {
    logger.warn('password_attempt_locked', {
      action: args.action,
      scopes: locked,
      blockMinutes: Math.round(policy.blockMs / 60000),
    });
  }
}

/**
 * 비밀번호를 대조하기 전에 시도 1회를 먼저 센다.
 * 확인과 기록이 한 트랜잭션이라, 동시에 여러 번 보내도 잠금 전에 통과하는 시도가 정책 횟수를 넘지 못한다.
 * 비밀번호가 맞으면 releasePasswordAttempt 로 되돌리고, 틀리면 그대로 실패 1회로 남는다.
 */
export async function reservePasswordAttempt(args: AttemptArgs): Promise<void> {
  await countAttempt(args, true);
}

/** 비밀번호가 맞았을 때 — reservePasswordAttempt 로 먼저 센 1회를 되돌린다 */
export async function releasePasswordAttempt(args: AttemptArgs): Promise<void> {
  const buckets = bucketsFor(args);
  if (!buckets.length) return;
  const refs = buckets.map(bucketRef);
  await admin.firestore().runTransaction(async (tx) => {
    const now = Date.now();
    const snaps = await tx.getAll(...refs);
    snaps.forEach((snap, i) => {
      if (!snap.exists) return;
      const state = releasedAttempt(args.action, (snap.data() || {}) as LimitDoc, now);
      if (state.fails === 0 && !state.blockedUntilMs) tx.delete(refs[i]);
      else tx.set(refs[i], limitDoc(state, now));
    });
  });
}

/** 비밀번호 실패 1회 기록 (대조한 뒤에 적는 방식 — 제휴 로그인). 정책의 횟수에 닿으면 그 버킷을 잠근다. */
export async function recordPasswordFailure(args: AttemptArgs): Promise<void> {
  await countAttempt(args, false);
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
