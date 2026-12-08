import * as admin from 'firebase-admin';

import type { BookingSource } from '../sheets/bookingSource';
import { DEFAULT_COMPANY_PHONE, type AlimtalkEventType } from './constants';
import type { AlimtalkConfig } from './shared';
import {
  BUCKS_CHANNEL_PLUS_FRIEND_ID,
  BUCKS_RESERVE_BUTTON_NAME,
  BUCKS_RESERVE_TEMPLATE_BODY,
  BUCKS_RESERVE_TEMPLATE_CODE,
  BUCKS_RESERVE_TEMPLATE_TITLE,
} from './bucksReserveTemplate';
import {
  ASIA_RESERVE_BUTTON_NAME,
  ASIA_RESERVE_TEMPLATE_BODY,
  ASIA_RESERVE_TEMPLATE_CODE,
} from './asiaReserveTemplate';
import {
  WAWA_RESERVE_TEMPLATE_BODY,
  WAWA_RESERVE_TEMPLATE_CODE,
} from './wawaReserveTemplate';

/** 콘솔 코드 → 리포에 고정한 본문. Firestore body 가 있으면 그쪽이 우선. */
const KNOWN_TEMPLATE_BODIES: Record<string, string> = {
  [WAWA_RESERVE_TEMPLATE_CODE]: WAWA_RESERVE_TEMPLATE_BODY,
  // 예전 Firestore 값(밑줄) — 콘솔은 영문·숫자만 허용
  wawa_reserve: WAWA_RESERVE_TEMPLATE_BODY,
  [BUCKS_RESERVE_TEMPLATE_CODE]: BUCKS_RESERVE_TEMPLATE_BODY,
  [ASIA_RESERVE_TEMPLATE_CODE]: ASIA_RESERVE_TEMPLATE_BODY,
};

const KNOWN_TEMPLATE_TITLES: Record<string, string> = {
  [BUCKS_RESERVE_TEMPLATE_CODE]: BUCKS_RESERVE_TEMPLATE_TITLE,
};

const ALL_EVENTS: AlimtalkEventType[] = ['reserve', 'remind', 'checkin', 'checkout'];
const ALL_SOURCES: BookingSource[] = ['airpick-b2c', 'homepage', 'b2b'];

/**
 * companies/{id}.alimtalk 은 **업체 채널(홈·현장)** 전용.
 * 에어픽 B2C(@airpickup / reservation3·remind)는 이 문서와 무관하게 전 업체 발송.
 *
 * companies/{id}.alimtalk = {
 *   enabled: true,                         // 업체 채널 ON
 *   sources: ['homepage', 'b2b'],          // 홈·현장만 (airpick-b2c 키는 레거시, 발송 게이트 아님)
 *   events: ['reserve', 'checkin', 'checkout'],
 *   channel: { plusFriendId: '@업체채널' },
 *   templates: { reserve: { code: 'wawareserve', body: '...' } }
 * }
 */
const DEFAULT_SOURCES: BookingSource[] = ['airpick-b2c', 'homepage', 'b2b'];

export interface CompanyAlimtalkChannel {
  plusFriendId?: string;
  senderKey?: string;
}

/**
 * 업체 전용 템플릿. 업체마다 양식이 달라서 본문을 코드에 두지 않고
 * Firestore 에 둔다. body 는 NCP 콘솔에 검수 승인된 본문과 글자 하나까지
 * 같아야 한다(다르면 발송 시 3028).
 */
export interface CompanyAlimtalkTemplate {
  code: string;
  title?: string;
  body: string;
  /** 콘솔에 등록한 버튼명 — 다르면 발송 거부된다 */
  buttonName?: string;
}

export interface CompanyAlimtalkSettings {
  enabled: boolean;
  sources: BookingSource[];
  events: AlimtalkEventType[];
  phone: string;
  /** 업체 전용 카카오 채널 — 미설정이면 전역 발신프로필 사용 */
  channel?: CompanyAlimtalkChannel;
  /** 업체 전용 템플릿 — 미설정이면 에어픽 공용 템플릿 사용 */
  templates?: Partial<Record<AlimtalkEventType, CompanyAlimtalkTemplate>>;
  /**
   * 업체 설정을 끝내 못 읽었거나 업체 문서가 없음 — 이때는 보내지 않는다.
   * (예전엔 에어픽 채널·1545-5746 기본값으로 나가서, 꺼 둔 업체 손님에게도 엉뚱한 번호로 갔다)
   */
  unavailable?: boolean;
}

function parseStringList<T extends string>(raw: unknown, allowed: T[], fallback: T[]): T[] {
  if (!Array.isArray(raw)) return fallback;
  const picked = raw
    .map((v) => String(v ?? '').trim().toLowerCase())
    .filter((v): v is T => (allowed as string[]).includes(v));
  return picked.length > 0 ? picked : fallback;
}

function parseChannel(raw: unknown): CompanyAlimtalkChannel | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const plusFriendId = String(obj.plusFriendId ?? '').trim();
  const senderKey = String(obj.senderKey ?? '').trim();
  if (!plusFriendId && !senderKey) return undefined;
  return {
    ...(plusFriendId ? { plusFriendId } : {}),
    ...(senderKey ? { senderKey } : {}),
  };
}

function parseTemplates(
  raw: unknown
): Partial<Record<AlimtalkEventType, CompanyAlimtalkTemplate>> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<AlimtalkEventType, CompanyAlimtalkTemplate>> = {};

  for (const event of ALL_EVENTS) {
    const entry = obj[event];
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const codeRaw = String(e.code ?? '').trim();
    const code =
      codeRaw === 'wawa_reserve' ? WAWA_RESERVE_TEMPLATE_CODE : codeRaw;
    const body = String(e.body ?? '').trim() || KNOWN_TEMPLATE_BODIES[code] || '';
    if (!code || !body) continue;
    const title =
      String(e.title ?? '').trim() || KNOWN_TEMPLATE_TITLES[code] || '';
    const buttonName = String(e.buttonName ?? '').trim();
    out[event] = {
      code,
      body,
      ...(title ? { title } : {}),
      ...(buttonName
        ? { buttonName }
        : code === WAWA_RESERVE_TEMPLATE_CODE
          ? { buttonName: '접수증보기' }
          : code === BUCKS_RESERVE_TEMPLATE_CODE
            ? { buttonName: BUCKS_RESERVE_BUTTON_NAME }
            : code === ASIA_RESERVE_TEMPLATE_CODE
              ? { buttonName: ASIA_RESERVE_BUTTON_NAME }
              : {}),
    };
  }

  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseCompanyAlimtalkSettings(
  data: Record<string, unknown> | undefined
): CompanyAlimtalkSettings {
  const phoneRaw = data?.phone;
  const phone =
    typeof phoneRaw === 'string' && phoneRaw.trim() ? phoneRaw.trim() : DEFAULT_COMPANY_PHONE;

  const raw = data?.alimtalk;
  if (!raw || typeof raw !== 'object') {
    return { enabled: true, sources: DEFAULT_SOURCES, events: ALL_EVENTS, phone };
  }

  const obj = raw as Record<string, unknown>;
  return {
    enabled: obj.enabled !== false,
    sources: parseStringList(obj.sources, ALL_SOURCES, DEFAULT_SOURCES),
    events: parseStringList(obj.events, ALL_EVENTS, ALL_EVENTS),
    phone,
    channel: parseChannel(obj.channel),
    templates: parseTemplates(obj.templates),
  };
}

/** 와와 옛 별칭 → 실제 문서 id */
const WAWA_LEGACY_IDS = new Set(['wawa_valet', '와와', '와와발렛']);

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function fetchCompanyAlimtalkSettings(
  companyId: string | undefined
): Promise<CompanyAlimtalkSettings> {
  const rawId = String(companyId || '').trim();
  if (!rawId) {
    console.error('[alimtalk] no companyId — not sending');
    return { ...parseCompanyAlimtalkSettings(undefined), unavailable: true };
  }
  const id = WAWA_LEGACY_IDS.has(rawId.toLowerCase()) ? 'wawa' : rawId;

  let snap: FirebaseFirestore.DocumentSnapshot | null = null;
  let lastErr: unknown = null;
  for (const wait of [0, 400, 1200]) {
    if (wait) await sleep(wait);
    try {
      snap = await admin.firestore().doc(`companies/${id}`).get();
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!snap) {
    console.error('[alimtalk] company settings read failed — not sending', {
      companyId: id,
      err: lastErr instanceof Error ? lastErr.message : String(lastErr),
    });
    return { ...parseCompanyAlimtalkSettings(undefined), unavailable: true };
  }
  if (!snap.exists) {
    console.error('[alimtalk] company not found — not sending', { companyId: id });
    return { ...parseCompanyAlimtalkSettings(undefined), unavailable: true };
  }

  const settings = parseCompanyAlimtalkSettings(snap.data());
  const lower = id.toLowerCase();
  // 와와·벅스 전용 채널 — Firestore channel 누락 시 콘솔 기본값
  if (lower === 'wawa' && !settings.channel?.plusFriendId) {
    return {
      ...settings,
      channel: { ...(settings.channel || {}), plusFriendId: '@wawa0521' },
    };
  }
  if (lower === 'bucks' && !settings.channel?.plusFriendId) {
    return {
      ...settings,
      channel: {
        ...(settings.channel || {}),
        plusFriendId: BUCKS_CHANNEL_PLUS_FRIEND_ID,
      },
    };
  }
  return settings;
}

/** 업체 전용 채널이 있으면 발신 프로필만 갈아끼운다 (없으면 전역 설정 그대로) */
export function applyCompanyChannel<T extends AlimtalkConfig>(
  config: T,
  channel?: CompanyAlimtalkChannel
): T {
  if (!channel) return config;
  if (config.provider === 'ncp' && channel.plusFriendId) {
    return { ...config, plusFriendId: channel.plusFriendId };
  }
  if (config.provider === 'nhn' && channel.senderKey) {
    return { ...config, senderKey: channel.senderKey };
  }
  return config;
}
