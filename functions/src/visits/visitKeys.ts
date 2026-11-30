/**
 * 방문 기록 키 정리 — 순수 함수 (테스트용으로 Firestore 와 분리).
 * 키 모양은 B2C acquisition.ts 의 source 와 같다.
 */

const SOURCE_RE = /^[a-z0-9_-]{1,40}$/;

/** 같은 곳을 가리키는 이름을 하나로 (B2C·본사 화면과 같은 표) */
const SOURCE_ALIASES: Record<string, string> = {
  chatgpt_com: 'chatgpt',
  chat_openai_com: 'chatgpt',
  openai_com: 'chatgpt',
  perplexity_ai: 'perplexity',
  www_perplexity_ai: 'perplexity',
  claude_ai: 'claude',
  gemini_google_com: 'gemini',
  copilot_microsoft_com: 'copilot',
};

export function normalizeVisitSource(raw: unknown): string | null {
  const source = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/\./g, '_')
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);
  if (!SOURCE_RE.test(source)) return null;
  return SOURCE_ALIASES[source] || source;
}

/**
 * 처음 들어온 페이지 → Firestore 맵 키.
 * `/guides/terminal2-valet/` → `guides>terminal2-valet`, `/` → `home`.
 * 슬래시는 키에 쓰지 않고 `>` 로 바꾼다. 이상한 주소는 null.
 */
export function landingKey(rawPath: unknown): string | null {
  let path = String(rawPath ?? '').trim();
  if (!path.startsWith('/')) return null;
  path = path.split(/[?#]/)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  path = path.toLowerCase().replace(/\/index\.html$/, '/').replace(/\/+/g, '/');
  const trimmed = path.replace(/^\/|\/$/g, '');
  if (!trimmed) return 'home';
  if (trimmed.length > 80) return null;
  if (!/^[a-z0-9가-힣_-]+(\/[a-z0-9가-힣_-]+){0,3}$/.test(trimmed)) return null;
  return trimmed.replace(/\//g, '>');
}

/** 화면 표시용 — `guides>terminal2-valet` → `/guides/terminal2-valet/` */
export function landingPathFromKey(key: string): string {
  if (key === 'home') return '/';
  return `/${key.replace(/>/g, '/')}/`;
}

/** KST 날짜 YYYY-MM-DD */
export function kstDay(at = new Date()): string {
  return new Date(at.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export type VisitBody = {
  source: string;
  landing: string | null;
  kind: 'visit' | 'landing';
  /** 업체 홈(wawavalet.com 등) 방문이면 업체 id. 없으면 에어픽 */
  scope?: string;
};

const SCOPE_RE = /^[a-z0-9_]{1,64}$/;

/** 요청 본문 → 기록할 값. 쓸 수 없으면 null */
export function parseVisitBody(body: unknown): VisitBody | null {
  let data: unknown = body;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  const source = normalizeVisitSource(obj.source);
  if (!source) return null;
  const rawScope = obj.scope == null ? '' : String(obj.scope).trim().toLowerCase();
  if (rawScope && (!SCOPE_RE.test(rawScope) || rawScope === 'airpick')) return null;
  // 업체 홈은 방문 수를 홈이 직접 세므로 처음 페이지만 받는다
  const kind = rawScope || obj.kind === 'landing' ? 'landing' : 'visit';
  const landing = landingKey(obj.path);
  if (kind === 'landing' && !landing) return null;
  return rawScope ? { source, landing, kind, scope: rawScope } : { source, landing, kind };
}

/** 예약 창 단계 — B2C src/lib/bookingFunnel.ts 와 같다 */
const FUNNEL_STEPS = ['open', 'invalid', 'confirm', 'done', 'fail'] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];

/** 틀린 칸 이름 — B2C src/utils/bookingFormCheck.ts 와 같다 */
const FUNNEL_FIELDS = new Set([
  'name',
  'tel',
  'departure_airline',
  'departure_flight',
  'return_airline',
  'return_flight',
  'car_number',
  'car_model',
]);

export type FunnelBody = {
  step: FunnelStep;
  /** 유입 경로 (방문 표와 같은 이름) */
  source: string;
  /** invalid 일 때 틀린 칸들 */
  fields: string[];
  /** 브라우저가 자동화 도구로 움직이는 중 (navigator.webdriver) */
  auto: boolean;
};

/**
 * 예약 창 단계 기록 본문. 유입 경로는 `from` 으로 온다 —
 * `source` 로 보내면 예전 함수가 방문으로 세어 버리기 때문.
 * 손님 값(이름·번호)은 받지 않는다.
 */
export function parseFunnelBody(body: unknown): FunnelBody | null {
  let data: unknown = body;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  if (obj.kind !== 'funnel') return null;
  const step = String(obj.step ?? '') as FunnelStep;
  if (!FUNNEL_STEPS.includes(step)) return null;
  const source = normalizeVisitSource(obj.from) || 'direct';
  const fields = Array.isArray(obj.fields)
    ? [...new Set(obj.fields.map((f) => String(f)).filter((f) => FUNNEL_FIELDS.has(f)))].slice(0, 8)
    : [];
  return { step, source, fields: step === 'invalid' ? fields : [], auto: obj.auto === true };
}
