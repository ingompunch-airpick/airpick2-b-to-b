/**
 * 업체 서비스 기준표 제출값 검사 (firebase 의존 없음 — test/ 에서 바로 부른다).
 * 문항은 계약 페이지(contract 레포 partner.html)의 STD 목록이 정본이라,
 * 여기서는 키 모양·길이·개수만 본다. 문항을 바꿔도 함수 배포가 필요 없다.
 */

export interface StandardItem {
  sec: string;
  k: string;
  l: string;
  v: string;
  c?: string;
}

export interface StandardLot {
  type: 'indoor' | 'outdoor';
  name: string;
  address: string;
  minutes: string;
}

export const CONTRACT_ID_RE = /^[A-Z0-9-]{4,40}$/;
const ITEM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9]{0,31}$/;
const MAX_ITEMS = 80;
const MAX_LOTS = 12;

const str = (v: unknown, max: number) => String(v ?? '').replace(/\u0000/g, '').trim().slice(0, max);

export function normalizeContractId(raw: unknown): string {
  const id = String(raw ?? '').trim().toUpperCase();
  return CONTRACT_ID_RE.test(id) ? id : '';
}

export function sanitizeStandardPayload(
  body: unknown
): { ok: true; items: StandardItem[]; lots: StandardLot[] } | { ok: false; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > MAX_ITEMS) {
    return { ok: false, error: 'invalid_items' };
  }
  const seen = new Set<string>();
  const items: StandardItem[] = [];
  for (const raw of b.items) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_items' };
    const r = raw as Record<string, unknown>;
    const k = String(r.k ?? '');
    if (!ITEM_KEY_RE.test(k) || seen.has(k)) return { ok: false, error: 'invalid_item_key' };
    seen.add(k);
    const item: StandardItem = {
      sec: str(r.sec, 30),
      k,
      l: str(r.l, 160),
      v: str(r.v, 1500),
    };
    const c = str(r.c, 60);
    if (c) item.c = c;
    if (!item.sec || !item.l) return { ok: false, error: 'invalid_items' };
    items.push(item);
  }

  const lotsRaw = Array.isArray(b.lots) ? b.lots : [];
  if (lotsRaw.length > MAX_LOTS) return { ok: false, error: 'too_many_lots' };
  const lots: StandardLot[] = [];
  for (const raw of lotsRaw) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'invalid_lots' };
    const r = raw as Record<string, unknown>;
    const type = r.type === 'outdoor' ? 'outdoor' : r.type === 'indoor' ? 'indoor' : null;
    if (!type) return { ok: false, error: 'invalid_lots' };
    const lot: StandardLot = {
      type,
      name: str(r.name, 30),
      address: str(r.address, 200),
      minutes: str(r.minutes, 20),
    };
    if (!lot.address && !lot.name) continue;
    lots.push(lot);
  }

  const size = JSON.stringify({ items, lots }).length;
  if (size > 60_000) return { ok: false, error: 'too_large' };
  return { ok: true, items, lots };
}

/** 계약 링크(Apps Script)에서 읽은 계약 — 등록에 쓰는 칸만 */
export const CONTRACT_KEYS = [
  'cName',
  'cCeo',
  'cTel',
  'cAddr',
  'cEmail',
  'cBizNo',
  'cMailNo',
  'cManage',
  'cAi',
  'airport',
  'fee',
  'tier',
  'joinFee',
  'joinFeeNote',
  'deposit',
  'depositNote',
  'appFee',
  'appFeeNote',
  'hosting',
  'hostingCount',
  'hostingNote',
  'period',
  'agreedAt',
] as const;

export function pickContract(data: unknown): Record<string, string> {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const k of CONTRACT_KEYS) {
    const v = str(d[k], 300);
    if (v) out[k] = v;
  }
  return out;
}

/**
 * 동의를 마친 「입점」 계약인지.
 * 광고 계약(ad.html)은 공항·수수료 칸이 없고 kind가 '광고'라 걸러진다.
 */
export function isAgreedPartnerContract(resp: unknown): boolean {
  const r = (resp && typeof resp === 'object' ? resp : {}) as Record<string, unknown>;
  if (r.ok !== true || r.status !== '동의완료') return false;
  const data = (r.data && typeof r.data === 'object' ? r.data : {}) as Record<string, unknown>;
  const kind = String(r.kind ?? data.kind ?? '');
  if (kind && kind !== '입점') return false;
  return !!(str(data.fee, 300) || str(data.airport, 300)) && !!str(data.cName, 300);
}
