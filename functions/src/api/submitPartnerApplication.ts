import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import nodemailer from 'nodemailer';

/**
 * 에어픽.kr /partner 「입점 상담 신청」 → partnerApplications 저장 + 본사 메일.
 * B2C firebase.json `/api/partner-application` 이 이 함수로 연결된다.
 * (2026-11-14 B2C 저장소에서 옮김 — 그동안 배포가 빠져 404였음)
 */
const MEMO_MAX = 1000;
/** 오류 보고 메일과 같은 설정(gmailUser·appPassword·to) 사용 */
const MAIL_DOC = 'opsSecrets/errorMail';

/**
 * 에어픽.kr /partnership/ 제휴 문의 (2026-12-06).
 * body.type 이 'ad'(광고 제휴) 또는 'affiliate'(홍보 파트너 사전 신청)이면
 * partnershipInquiries 에 따로 저장한다 — 본사 앱 「입점 신청」 목록·숫자에 섞이지 않게.
 * type 이 없으면 지금까지처럼 입점 상담 신청(partnerApplications).
 */
type InquiryType = 'ad' | 'affiliate';
const INQUIRY_LABEL: Record<InquiryType, string> = {
  ad: '광고 제휴',
  affiliate: '홍보 파트너',
};
const ALLOWED_SLOTS = ['홈 배너', '가이드 글 안 상자', '예약 완료 화면', '상담 후 결정'];

function clean(v: unknown, max: number): string {
  return String(v ?? '').trim().slice(0, max);
}

async function mailConfig(): Promise<{ gmailUser: string; appPassword: string; to: string } | null> {
  const config = (await admin.firestore().doc(MAIL_DOC).get()).data() || {};
  const gmailUser = String(config.gmailUser || '').trim();
  const appPassword = String(config.appPassword || '').replace(/\s+/g, '');
  const to = String(config.to || gmailUser).trim();
  if (!gmailUser || !appPassword || !to) return null;
  return { gmailUser, appPassword, to };
}

async function notifyHqInquiry(q: {
  id: string;
  type: InquiryType;
  companyName: string;
  contactName: string;
  phone: string;
  email: string;
  slots: string[];
  period: string;
  channels: string;
  memo: string;
}): Promise<void> {
  const cfg = await mailConfig();
  if (!cfg) {
    logger.warn('[partnershipInquiry] mail not configured', { id: q.id });
    return;
  }
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: cfg.gmailUser, pass: cfg.appPassword },
  });
  const label = INQUIRY_LABEL[q.type];
  const who = q.type === 'ad' ? q.companyName : q.contactName;
  const lines =
    q.type === 'ad'
      ? [
          `회사명: ${q.companyName}`,
          `담당자: ${q.contactName}`,
          `연락처: ${formatPhone(q.phone)}`,
          `이메일: ${q.email || '(없음)'}`,
          `희망 자리: ${q.slots.length ? q.slots.join(', ') : '(선택 안 함)'}`,
          `희망 기간: ${q.period || '(없음)'}`,
          `광고 내용: ${q.memo || '(없음)'}`,
        ]
      : [
          `이름: ${q.contactName}`,
          `연락처: ${formatPhone(q.phone)}`,
          `이메일: ${q.email || '(없음)'}`,
          `홍보 채널: ${q.channels}`,
          `홍보 방법: ${q.memo || '(없음)'}`,
        ];
  await transport.sendMail({
    from: `에어픽 제휴 문의 <${cfg.gmailUser}>`,
    to: cfg.to,
    subject: `[${label}] ${who} — 에어픽 제휴 문의`,
    text: [
      `에어픽.kr 제휴 문의 페이지에서 「${label}」 신청이 들어왔습니다.`,
      '',
      ...lines,
      '',
      `신청 번호: ${q.id} (Firestore partnershipInquiries)`,
    ].join('\n'),
  });
}

function digitsPhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

function formatPhone(d: string): string {
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return d;
}

async function notifyHq(app: {
  id: string;
  companyName: string;
  contactName: string;
  phone: string;
  memo: string;
}): Promise<void> {
  const config = (await admin.firestore().doc(MAIL_DOC).get()).data() || {};
  const gmailUser = String(config.gmailUser || '').trim();
  const appPassword = String(config.appPassword || '').replace(/\s+/g, '');
  const to = String(config.to || gmailUser).trim();
  if (!gmailUser || !appPassword || !to) {
    logger.warn('[partnerApplication] mail not configured', { id: app.id });
    return;
  }
  const transport = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: gmailUser, pass: appPassword },
  });
  await transport.sendMail({
    from: `에어픽 입점 신청 <${gmailUser}>`,
    to,
    subject: `[에어픽] 입점 상담 신청 — ${app.companyName}`,
    text: [
      '에어픽.kr 파트너 페이지에서 입점 상담 신청이 들어왔습니다.',
      '',
      `업체명: ${app.companyName}`,
      `담당자: ${app.contactName}`,
      `연락처: ${formatPhone(app.phone)}`,
      `메모: ${app.memo || '(없음)'}`,
      '',
      `신청 번호: ${app.id} (Firestore partnerApplications)`,
    ].join('\n'),
  });
}

export const submitPartnerApplication = onRequest(
  { region: 'asia-northeast3', cors: true },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'method_not_allowed' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;

    const rawType = String(body.type ?? '').trim();
    if (rawType === 'ad' || rawType === 'affiliate') {
      const type: InquiryType = rawType;
      const q = {
        type,
        companyName: clean(body.companyName, 120),
        contactName: clean(body.contactName, 80),
        phone: digitsPhone(String(body.phone ?? '')).slice(0, 15),
        email: clean(body.email, 120),
        slots: Array.isArray(body.slots)
          ? body.slots.map((x) => String(x)).filter((x) => ALLOWED_SLOTS.includes(x))
          : [],
        period: clean(body.period, 80),
        channels: clean(body.channels, 600),
        memo: clean(body.memo, MEMO_MAX),
      };
      if (!q.contactName || !q.phone || (type === 'ad' && !q.companyName) || (type === 'affiliate' && !q.channels)) {
        res.status(400).json({ error: 'missing_fields' });
        return;
      }
      if (q.phone.length < 9 || q.phone.length > 11) {
        res.status(400).json({ error: 'invalid_phone' });
        return;
      }
      if (body.consent !== true) {
        res.status(400).json({ error: 'consent_required' });
        return;
      }
      try {
        const ref = await admin.firestore().collection('partnershipInquiries').add({
          ...q,
          companyName: q.companyName || null,
          email: q.email || null,
          period: q.period || null,
          channels: q.channels || null,
          memo: q.memo || null,
          privacyConsent: true,
          status: 'new',
          source: 'www.partnership',
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        logger.info('partnership_inquiry_created', { id: ref.id, type });
        try {
          await notifyHqInquiry({ id: ref.id, ...q });
        } catch (err) {
          logger.error('[partnershipInquiry] mail failed', {
            id: ref.id,
            err: err instanceof Error ? err.message : String(err),
          });
        }
        res.status(200).json({ ok: true, id: ref.id });
      } catch (err) {
        logger.error('partnership_inquiry_failed', err);
        res.status(500).json({ error: 'server_error' });
      }
      return;
    }
    const companyName = String(body.companyName ?? '').trim().slice(0, 120);
    const contactName = String(body.contactName ?? '').trim().slice(0, 80);
    const phone = digitsPhone(String(body.phone ?? '')).slice(0, 15);
    const memo = String(body.memo ?? '').trim().slice(0, MEMO_MAX);

    if (!companyName || !contactName || !phone) {
      res.status(400).json({ error: 'missing_fields' });
      return;
    }
    if (phone.length < 9 || phone.length > 11) {
      res.status(400).json({ error: 'invalid_phone' });
      return;
    }

    try {
      const ref = await admin.firestore().collection('partnerApplications').add({
        companyName,
        contactName,
        phone,
        memo: memo || null,
        status: 'new',
        source: 'www.join',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      logger.info('partner_application_created', { id: ref.id });
      try {
        await notifyHq({ id: ref.id, companyName, contactName, phone, memo });
      } catch (err) {
        // 메일 실패해도 신청은 저장됨 — 오류 보고로 남김
        logger.error('[partnerApplication] mail failed', {
          id: ref.id,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      res.status(200).json({ ok: true, id: ref.id });
    } catch (err) {
      logger.error('partner_application_failed', err);
      res.status(500).json({ error: 'server_error' });
    }
  }
);
