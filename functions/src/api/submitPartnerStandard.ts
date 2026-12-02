import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import nodemailer from 'nodemailer';
import {
  isAgreedPartnerContract,
  normalizeContractId,
  pickContract,
  sanitizeStandardPayload,
} from './partnerStandardPayload';

/**
 * 입점 계약 링크에서 「업체 서비스 기준표」 제출·불러오기.
 * - 계약 페이지: https://ingompunch-airpick.github.io/contract/partner.html?id=계약번호
 * - 저장: partnerOnboarding/{계약번호} (본사만 읽음, 쓰기는 이 함수만)
 * - 계약 동의 여부는 계약 링크 저장소(Apps Script)에서 직접 확인한다. 동의 전·광고 계약은 받지 않는다.
 * 본사 앱 「입점 신청 → 계약·기준표」에서 새 업체 등록·기존 업체 빈 칸 채우기에 쓴다.
 */

const CONTRACT_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbxLXB43pKJLlV7cQ033Lh9-DQomUPT3h5y9dMRDcM9_ixgFRc2wrH72QF_g5o7wOlAp/exec';
const COLLECTION = 'partnerOnboarding';
/** 같은 계약번호로 고쳐 낼 수 있는 횟수 */
const MAX_SUBMITS = 60;
const MAIL_DOC = 'opsSecrets/errorMail';

async function fetchContract(id: string): Promise<unknown> {
  const res = await fetch(`${CONTRACT_SCRIPT_URL}?id=${encodeURIComponent(id)}`, {
    redirect: 'follow',
    signal: AbortSignal.timeout(12_000),
  });
  if (!res.ok) throw new Error(`contract_http_${res.status}`);
  return res.json();
}

async function notifyHq(id: string, companyName: string, again: boolean): Promise<void> {
  const config = (await admin.firestore().doc(MAIL_DOC).get()).data() || {};
  const gmailUser = String(config.gmailUser || '').trim();
  const appPassword = String(config.appPassword || '').replace(/\s+/g, '');
  const to = String(config.to || gmailUser).trim();
  if (!gmailUser || !appPassword || !to) return;
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: gmailUser, pass: appPassword },
  });
  await transport.sendMail({
    from: `에어픽 입점 계약 <${gmailUser}>`,
    to,
    subject: `[에어픽] ${again ? '기준표 수정' : '계약 동의·기준표 제출'} — ${companyName}`,
    text: [
      again
        ? `${companyName}에서 반영한 뒤 기준표를 다시 고쳤습니다.`
        : `${companyName}에서 입점 계약에 동의하고 업체 서비스 기준표를 냈습니다.`,
      '',
      '본사 앱 「입점 신청 → 계약·기준표」에서 확인하고 등록하거나 빈 칸을 채워 주세요.',
      `계약번호: ${id}`,
    ].join('\n'),
  });
}

function toMs(v: unknown): number {
  const t = v as admin.firestore.Timestamp | undefined;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : 0;
}

export const submitPartnerStandard = onRequest(
  {
    region: 'asia-northeast3',
    cors: ['https://ingompunch-airpick.github.io'],
    memory: '256MiB',
    timeoutSeconds: 30,
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    const ref = (id: string) => admin.firestore().collection(COLLECTION).doc(id);

    if (req.method === 'GET') {
      const id = normalizeContractId(req.query.id);
      if (!id) {
        res.status(400).json({ ok: false, error: 'invalid_id' });
        return;
      }
      const snap = await ref(id).get();
      if (!snap.exists) {
        res.status(200).json({ ok: true, items: null, lots: [] });
        return;
      }
      const d = snap.data() || {};
      res.status(200).json({
        ok: true,
        items: Array.isArray(d.items) ? d.items : [],
        lots: Array.isArray(d.lots) ? d.lots : [],
        updatedAtMs: toMs(d.updatedAt),
      });
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({ ok: false, error: 'method_not_allowed' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = normalizeContractId(body.id);
    if (!id) {
      res.status(400).json({ ok: false, error: 'invalid_id' });
      return;
    }
    const payload = sanitizeStandardPayload(body);
    if (!payload.ok) {
      res.status(400).json({ ok: false, error: payload.error });
      return;
    }

    let contractResp: unknown;
    try {
      contractResp = await fetchContract(id);
    } catch (err) {
      logger.warn('[partnerStandard] contract check failed', {
        id,
        err: err instanceof Error ? err.message : String(err),
      });
      res.status(502).json({ ok: false, error: 'contract_check_failed' });
      return;
    }
    if (!isAgreedPartnerContract(contractResp)) {
      res.status(409).json({ ok: false, error: 'not_agreed' });
      return;
    }
    const contract = pickContract((contractResp as { data?: unknown }).data);

    let notify: { again: boolean } | null = null;
    try {
      await admin.firestore().runTransaction(async (tx) => {
        const snap = await tx.get(ref(id));
        const prev = snap.exists ? snap.data() || {} : null;
        const count = Number(prev?.submitCount || 0);
        if (count >= MAX_SUBMITS) throw new Error('too_many_submits');
        const now = admin.firestore.FieldValue.serverTimestamp();
        const wasApplied = prev?.status === 'applied';
        tx.set(
          ref(id),
          {
            contractId: id,
            contract,
            items: payload.items,
            lots: payload.lots,
            status: prev ? prev.status || 'new' : 'new',
            changedAfterApply: wasApplied ? true : !!prev?.changedAfterApply,
            submitCount: count + 1,
            ...(prev ? {} : { submittedAt: now }),
            updatedAt: now,
          },
          { merge: true }
        );
        if (!prev) notify = { again: false };
        else if (wasApplied && !prev.changedAfterApply) notify = { again: true };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'too_many_submits') {
        res.status(429).json({ ok: false, error: 'too_many_submits' });
        return;
      }
      logger.error('[partnerStandard] save failed', { id, err: msg });
      res.status(500).json({ ok: false, error: 'server_error' });
      return;
    }

    const n = notify as { again: boolean } | null;
    if (n) {
      try {
        await notifyHq(id, contract.cName || '업체', n.again);
      } catch (err) {
        logger.error('[partnerStandard] mail failed', {
          id,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    logger.info('partner_standard_saved', { id });
    res.status(200).json({ ok: true, updatedAtMs: Date.now() });
  }
);
