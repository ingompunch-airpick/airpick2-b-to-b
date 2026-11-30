import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import type { Request } from 'firebase-functions/v2/https';
import { kstDay, parseFunnelBody, parseVisitBody, type FunnelBody, type VisitBody } from './visitKeys';

/** 하루 문서 하나가 너무 커지지 않게 — 넘으면 이미 있는 키만 센다 */
const MAX_SOURCES_PER_DAY = 70;
const MAX_LANDINGS_PER_SOURCE = 150;

/** 하루 방문(days)·처음 페이지(landings) 문서에 1씩 더한다 */
async function countVisit(base: string, visit: VisitBody) {
  const db = admin.firestore();
  const day = kstDay();
  const daysRef = db.doc(`${base}/days/${day}`);
  const landingsRef = db.doc(`${base}/landings/${day}`);
  const inc = admin.firestore.FieldValue.increment(1);
  const updatedAt = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const [daysSnap, landingsSnap] = await Promise.all([tx.get(daysRef), tx.get(landingsRef)]);
    if (visit.kind === 'visit') {
      const sources = (daysSnap.get('sources') || {}) as Record<string, unknown>;
      const known = visit.source in sources || Object.keys(sources).length < MAX_SOURCES_PER_DAY;
      tx.set(
        daysRef,
        known ? { pageViews: inc, updatedAt, sources: { [visit.source]: inc } } : { pageViews: inc, updatedAt },
        { merge: true }
      );
    }
    if (visit.landing) {
      const bySource = (landingsSnap.get('bySource') || {}) as Record<string, Record<string, unknown>>;
      const pages = bySource[visit.source] || {};
      const sourceOk = visit.source in bySource || Object.keys(bySource).length < MAX_SOURCES_PER_DAY;
      const pageOk = visit.landing in pages || Object.keys(pages).length < MAX_LANDINGS_PER_SOURCE;
      if (sourceOk && pageOk) {
        tx.set(landingsRef, { updatedAt, bySource: { [visit.source]: { [visit.landing]: inc } } }, { merge: true });
      }
    }
  });
}

function readBody(req: Request): unknown {
  if (req.method !== 'POST') return null;
  return req.body && Object.keys(req.body).length ? req.body : req.rawBody?.toString('utf8');
}

function readVisit(req: Request): VisitBody | null {
  const raw = readBody(req);
  return raw == null ? null : parseVisitBody(raw);
}

/** 하루 소스가 너무 많아지지 않게 — 넘으면 단계 합계만 센다 */
const MAX_FUNNEL_SOURCES_PER_DAY = 60;

/**
 * 예약 창 단계 → b2cShortPathStats/airpick/funnel/{날짜}
 * steps.{단계}, bySource.{경로}.{단계}, invalid.{칸}, auto.{단계}
 */
async function countFunnel(funnel: FunnelBody) {
  const db = admin.firestore();
  const ref = db.doc(`b2cShortPathStats/airpick/funnel/${kstDay()}`);
  const inc = admin.firestore.FieldValue.increment(1);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const bySource = (snap.get('bySource') || {}) as Record<string, unknown>;
    const sourceOk = funnel.source in bySource || Object.keys(bySource).length < MAX_FUNNEL_SOURCES_PER_DAY;
    const patch: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
      steps: { [funnel.step]: inc },
    };
    if (sourceOk) patch.bySource = { [funnel.source]: { [funnel.step]: inc } };
    if (funnel.fields.length) patch.invalid = Object.fromEntries(funnel.fields.map((f) => [f, inc]));
    if (funnel.auto) patch.auto = { [funnel.step]: inc };
    tx.set(ref, patch, { merge: true });
  });
}

/**
 * 정적 페이지(가이드·업체·요금 등) 방문과 처음 들어온 페이지를 센다.
 * - kind=visit  : 정적 페이지로 바로 들어온 유입. 방문 표(days)와 처음 페이지(landings) 둘 다.
 * - kind=landing: 앱 화면으로 들어온 유입. 방문은 앱이 이미 세므로 처음 페이지만.
 * 손님 정보는 받지 않는다 (경로 이름·주소만).
 */
export const recordVisit = onRequest(
  { region: 'asia-northeast3', memory: '256MiB', timeoutSeconds: 10, maxInstances: 5 },
  async (req, res) => {
    // 예약 창 단계 기록 (B2C bookingFunnel) — 방문 수에는 넣지 않는다
    const funnel = parseFunnelBody(readBody(req));
    if (funnel) {
      try {
        await countFunnel(funnel);
      } catch (err) {
        logger.warn('recordFunnel_failed', { err: String(err).slice(0, 200) });
      }
      res.status(204).end();
      return;
    }
    const visit = readVisit(req);
    // 업체 홈 기록(scope)은 recordPartnerVisit 만 받는다
    if (visit && !visit.scope) {
      try {
        await countVisit('b2cShortPathStats/airpick', visit);
      } catch (err) {
        logger.warn('recordVisit_failed', { err: String(err).slice(0, 200) });
      }
    }
    res.status(req.method === 'POST' ? 204 : 405).end();
  }
);

/**
 * 업체 홈(wawavalet.com 등) 처음 들어온 페이지 → partnerHomepageStats/{업체}/landings/{날짜}.
 * 방문 수는 업체 홈이 days 에 직접 센다. 업체가 따로 등록할 것은 없다.
 */
export const recordPartnerVisit = onRequest(
  { region: 'asia-northeast3', memory: '256MiB', timeoutSeconds: 10, maxInstances: 5 },
  async (req, res) => {
    const visit = readVisit(req);
    if (visit?.scope && visit.landing) {
      try {
        // 없는 업체 id로 문서가 쌓이지 않게
        const company = await admin.firestore().doc(`companies/${visit.scope}`).get();
        if (company.exists) await countVisit(`partnerHomepageStats/${visit.scope}`, visit);
      } catch (err) {
        logger.warn('recordPartnerVisit_failed', { err: String(err).slice(0, 200) });
      }
    }
    res.status(req.method === 'POST' ? 204 : 405).end();
  }
);
