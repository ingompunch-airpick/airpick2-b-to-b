/**
 * 견적 주소 — 날짜·터미널·실내/야외를 넣으면 업체별 총액과 예약 링크를 글자로 돌려준다 (2026-12-18).
 *
 * 손님 사이트 호스팅이 /quote (사람·AI가 읽는 페이지), /api/quote (JSON) 를 이 함수로 넘긴다.
 * 예약 화면은 자바스크립트로 그려져서, 스크립트를 실행하지 못하는 AI 비서는 날짜별 요금을 읽지 못했다.
 *
 * - 읽기 전용. 예약·결제를 만들거나 바꾸지 않는다. 금액은 pricing/quote 계산을 그대로 쓴다.
 * - 받는 값은 터미널·실내/야외·날짜·시각·업체 ID뿐. 개인정보를 받지 않고, IP·요청 내용을 저장하지 않는다.
 * - 만차·날짜별 마감은 손님 목록과 같은 규칙으로 가린다(12/18 2단계, pricing/quoteAvailability).
 *   대수 한도는 손님 사이트가 읽는 집계 문서(capacity, parkingOccupancy)만 읽는다. 예약 문서는 읽지 않는다.
 * - 업체 문서는 1분 기억해 두고, 응답은 1분 동안 같은 주소에 다시 쓰이게 한다(만차가 자주 바뀐다).
 * - 하루 호출 수만 quoteStats/{날짜} 에 센다(부른 곳 종류별).
 */
import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

import { buildQuoteRows, kstYmd, parseQuoteQuery, type QuoteRow, type QuoteSearch } from '../pricing/quoteList';
import {
  applyAvailability,
  capacityDocIds,
  capacitySnapshotFromDocs,
  needsCapacity,
  type CapacitySnapshot,
} from '../pricing/quoteAvailability';
import {
  renderQuoteErrorHtml,
  renderQuoteErrorJson,
  renderQuoteHtml,
  renderQuoteJson,
} from '../pricing/quoteHtml';

const COMPANY_CACHE_MS = 60_000;
const STATS_COLLECTION = 'quoteStats';

type CompanyDoc = { id: string; data: Record<string, unknown> };
let companyCache: { at: number; docs: CompanyDoc[] } | null = null;

async function loadCompanies(): Promise<CompanyDoc[]> {
  const now = Date.now();
  if (companyCache && now - companyCache.at < COMPANY_CACHE_MS) return companyCache.docs;
  const snap = await admin.firestore().collection('companies').get();
  const docs = snap.docs.map((d) => ({ id: d.id, data: (d.data() || {}) as Record<string, unknown> }));
  companyCache = { at: now, docs };
  return docs;
}

/**
 * 대수 한도가 켜진 업체만 집계 문서를 읽는다 (업체마다 입고일 capacity 문서 + parkingOccupancy 문서, 별칭 포함).
 * 읽기에 실패하면 그 업체는 대수 한도를 통과시킨다 — 손님 사이트와 같고, 예약할 때 서버가 다시 본다.
 */
async function loadCapacity(
  rows: QuoteRow[],
  docsById: Map<string, Record<string, unknown>>,
  search: QuoteSearch
): Promise<Map<string, CapacitySnapshot>> {
  const caps = new Map<string, CapacitySnapshot>();
  const ids = [...new Set(rows.map((r) => r.companyId))].filter((id) => needsCapacity(docsById.get(id) ?? {}));
  if (!ids.length) return caps;
  const db = admin.firestore();
  await Promise.all(
    ids.map(async (id) => {
      try {
        const aliases = capacityDocIds(id);
        const refs = [
          ...aliases.map((a) => db.collection('capacity').doc(`${a}__${search.inDate}`)),
          ...aliases.map((a) => db.collection('parkingOccupancy').doc(a)),
        ];
        const snaps = await db.getAll(...refs);
        const data = snaps.map((snap) => (snap.exists ? (snap.data() as Record<string, unknown>) : undefined));
        caps.set(id, capacitySnapshotFromDocs(data.slice(0, aliases.length), data.slice(aliases.length)));
      } catch (err) {
        logger.warn('quotePage: 집계 문서 읽기 실패 — 대수 한도 통과', { companyId: id, err: String(err) });
      }
    })
  );
  return caps;
}

/** 부른 곳 종류 — 통계용 이름만 남긴다 (User-Agent 원문은 저장하지 않는다) */
export function agentKind(userAgent: string): string {
  const ua = userAgent || '';
  if (/ChatGPT-User|OAI-SearchBot|GPTBot/i.test(ua)) return 'chatgpt';
  if (/Claude-User|ClaudeBot|Claude-SearchBot|anthropic/i.test(ua)) return 'claude';
  if (/Perplexity/i.test(ua)) return 'perplexity';
  if (/Googlebot|Google-Extended|GoogleOther|Google-Agent|Gemini/i.test(ua)) return 'google';
  if (/bingbot|copilot/i.test(ua)) return 'bing';
  if (/Yeti|Naverbot/i.test(ua)) return 'naver';
  if (/kakaotalk-scrap|kakao/i.test(ua)) return 'kakao';
  if (/bot|crawl|spider|fetch|curl|python|node|axios|http/i.test(ua)) return 'other_bot';
  if (/Mozilla/i.test(ua)) return 'browser';
  return 'other';
}

async function countCall(kind: string, format: 'html' | 'json', ok: boolean): Promise<void> {
  const inc = admin.firestore.FieldValue.increment(1);
  try {
    await admin
      .firestore()
      .collection(STATS_COLLECTION)
      .doc(kstYmd(new Date()))
      .set(
        {
          total: inc,
          agents: { [kind]: inc },
          formats: { [format]: inc },
          results: { [ok ? 'ok' : 'bad_query']: inc },
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
  } catch (err) {
    logger.warn('quotePage: 호출 수 기록 실패', err);
  }
}

/** JSON 은 주소로만 고른다(/api/quote 또는 format=json) — 같은 주소는 늘 같은 형식이라 응답을 다시 쓰기 쉽다 */
function wantsJson(path: string, query: Record<string, unknown>): boolean {
  return /\/api\/quote\/?$/.test(path) || query.format === 'json';
}

export const quotePage = onRequest(
  { region: 'asia-northeast3', cors: true, maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.set('Allow', 'GET, HEAD');
      res.status(405).send('Method Not Allowed');
      return;
    }

    const query = (req.query || {}) as Record<string, unknown>;
    const json = wantsJson(req.path || '', query);
    const kind = agentKind(String(req.headers['user-agent'] || ''));
    const now = new Date();

    res.set('X-Robots-Tag', 'noindex, follow');
    res.set('X-Content-Type-Options', 'nosniff');

    const parsed = parseQuoteQuery(query, now);
    if (!parsed.ok) {
      await countCall(kind, json ? 'json' : 'html', false);
      res.set('Cache-Control', 'public, max-age=60');
      // 페이지는 200 으로 쓰는 법을 보여 준다 — 오류 코드면 본문을 버리는 AI 도구가 있어 스스로 고쳐 다시 부르지 못한다
      if (json) res.status(400).json(renderQuoteErrorJson(parsed.error, kstYmd(now)));
      else res.status(200).type('html').send(renderQuoteErrorHtml(parsed.error, kstYmd(now)));
      return;
    }

    try {
      const docs = await loadCompanies();
      const docsById = new Map(docs.map((d) => [d.id, d.data]));
      const priced = buildQuoteRows(docs, parsed.search);
      const caps = await loadCapacity(priced, docsById, parsed.search);
      const rows = applyAvailability(priced, docsById, caps, parsed.search, now.getTime());
      await countCall(kind, json ? 'json' : 'html', true);
      res.set('Cache-Control', 'public, max-age=30, s-maxage=60');
      if (json) res.status(200).json(renderQuoteJson(parsed.search, rows, now));
      else res.status(200).type('html').send(renderQuoteHtml(parsed.search, rows, now));
    } catch (err) {
      logger.error('quotePage 실패', err);
      res.set('Cache-Control', 'no-store');
      res.status(500).send('잠시 뒤 다시 시도해 주세요.');
    }
  }
);
