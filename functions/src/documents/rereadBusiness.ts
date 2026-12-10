import * as admin from 'firebase-admin';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';
import { PLATFORM_ADMIN_EMAILS } from '../admin/constants';
import { readDocument } from './analyzeDocuments';

/**
 * 이미 올라와 있는 사업자등록증을 다시 읽어 companies/{id}.businessRegistration 을 채운다.
 * - 본사만 부를 수 있다.
 * - 기본은 「빈 칸만 채우기」. overwrite=true 면 상호·번호·대표·주소를 서류 값으로 바꾼다.
 * - 이메일·통신판매업 신고번호는 사업자등록증에 없어서 건드리지 않는다.
 */

const MAX_COMPANIES = 30;

type BizFields = { name?: string; number?: string; representative?: string; address?: string };

function text(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function formatNumber(raw: unknown): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length !== 10) return '';
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

/** 업체 문서에서 사업자등록증 원본 주소 찾기 */
function businessDocUrl(data: Record<string, unknown>): string {
  const ver = data.verificationDocuments as Record<string, unknown> | undefined;
  const certs = data.certificates as Record<string, unknown> | undefined;
  const certBiz = certs && typeof certs.business === 'object' ? (certs.business as Record<string, unknown>) : undefined;
  return (
    text(ver?.businessRegistrationUrl, 2000) ||
    text(data.businessRegistrationUrl, 2000) ||
    text(data.businessLicenseUrl, 2000) ||
    text(certBiz?.url, 2000) ||
    text(certBiz?.src, 2000)
  );
}

/** Firebase 다운로드 주소 → 우리 버킷 안의 파일 경로. 이 업체 폴더가 아니면 읽지 않는다. */
export function storagePathFromUrl(url: string, bucketName: string, companyId: string): string | null {
  const m = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/([^/]+)\/o\/([^?#]+)/.exec(url);
  if (!m) return null;
  if (decodeURIComponent(m[1]) !== bucketName) return null;
  const path = decodeURIComponent(m[2]);
  if (path.includes('..')) return null;
  const allowed = [
    `companies/${companyId}/`,
    `companyDocuments/${companyId}/`,
    `companyPublicDocs/${companyId}/`,
  ];
  return allowed.some((p) => path.startsWith(p)) ? path : null;
}

export const rereadBusinessRegistrations = onCall(
  { region: 'asia-northeast3', memory: '1GiB', timeoutSeconds: 300, maxInstances: 2 },
  async (request) => {
    const email =
      typeof request.auth?.token?.email === 'string' ? request.auth.token.email.trim().toLowerCase() : '';
    if (!email || !(PLATFORM_ADMIN_EMAILS as readonly string[]).includes(email)) {
      throw new HttpsError('permission-denied', '본사 계정만 쓸 수 있어요.');
    }
    const data = (request.data || {}) as { companyIds?: unknown; overwrite?: unknown };
    const overwrite = data.overwrite === true;
    const db = admin.firestore();
    const bucketName = admin.storage().bucket().name;

    let ids: string[];
    if (Array.isArray(data.companyIds) && data.companyIds.length) {
      ids = data.companyIds.map((v) => String(v || '').trim()).filter((v) => /^[a-z0-9_]{1,64}$/.test(v));
    } else {
      const snap = await db.collection('companies').get();
      ids = snap.docs.filter((d) => businessDocUrl(d.data())).map((d) => d.id);
    }
    ids = [...new Set(ids)].slice(0, MAX_COMPANIES);

    const results: Array<{
      companyId: string;
      ok: boolean;
      error?: string;
      filled: string[];
      businessRegistration?: BizFields & Record<string, unknown>;
    }> = [];

    for (const companyId of ids) {
      const ref = db.doc(`companies/${companyId}`);
      const snap = await ref.get();
      if (!snap.exists) {
        results.push({ companyId, ok: false, error: '업체가 없어요.', filled: [] });
        continue;
      }
      const company = snap.data() || {};
      const url = businessDocUrl(company);
      const path = url ? storagePathFromUrl(url, bucketName, companyId) : null;
      if (!path) {
        results.push({ companyId, ok: false, error: '올린 사업자등록증이 없어요.', filled: [] });
        continue;
      }
      const read = await readDocument(path);
      const b = read.extracted?.business;
      if (!read.ok || read.extracted?.docType !== 'business_registration' || !b) {
        results.push({
          companyId,
          ok: false,
          error: read.error || '사업자등록증으로 읽히지 않았어요. 더 선명한 사진으로 다시 올려 주세요.',
          filled: [],
        });
        continue;
      }

      const found: BizFields = {
        name: text(b.name, 80),
        number: formatNumber(b.registrationNumber),
        representative: text(b.representative, 40),
        address: text(b.address, 160),
      };
      const prev = (company.businessRegistration || {}) as Record<string, unknown>;
      const update: Record<string, unknown> = {};
      const filled: string[] = [];
      for (const key of ['name', 'number', 'representative', 'address'] as const) {
        const value = found[key];
        if (!value) continue;
        const current = text(prev[key], 200);
        if (current && !overwrite) continue;
        if (current === value) continue;
        update[`businessRegistration.${key}`] = value;
        filled.push(key);
      }
      if (filled.length) {
        update['businessRegistration.updatedAt'] = new Date().toISOString();
        await ref.update(update);
      }
      logger.info('[rereadBusiness]', { companyId, filled });
      const merged: Record<string, unknown> = { ...prev };
      for (const key of filled) merged[key] = found[key as keyof BizFields];
      results.push({ companyId, ok: true, filled, businessRegistration: merged });
    }

    return { results };
  }
);
