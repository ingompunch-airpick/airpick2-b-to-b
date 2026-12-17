import * as admin from 'firebase-admin';
import {
  extractCommissionTerms,
  extractSettlementMemo,
  moveLegacyCompanyPrivate,
  writeCommissionTerms,
  writeSettlementMemo,
} from './settlementMemo';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { assertPlatformAdmin } from './assertPlatformAdmin';
import {
  ALLOWED_COMPANY_CREATE_EXTRA_KEYS,
  ALLOWED_COMPANY_PATCH_KEYS,
  COMPANY_ID_RE,
  PROTECTED_COMPANY_IDS,
} from './constants';
import { omitUndefinedDeep } from './omitUndefined';
import { revokeMasterSessions } from './employeeAuth';
import {
  resolveLoginPasswordForVerify,
  stripPasswordFromCompanyDoc,
  writeCompanyLoginPassword,
} from './companySecrets';
import { applySheetsRuntimeEnv } from '../sheets/runtimeEnv';
import { ledgerTargetForCompany } from '../sheets/companyLedger';
import { ensureLedgerTab, renameLedgerTab } from '../sheets/syncReservation';
import { sheetsServiceAccountJson } from '../sheets/params';

type UpsertMode = 'create' | 'update';

interface AdminUpsertCompanyRequest {
  mode?: UpsertMode;
  companyId?: unknown;
  patch?: unknown;
  document?: unknown;
}

function pickAllowedFields(
  raw: unknown,
  allowedKeys: readonly string[],
  label: string
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpsError('invalid-argument', `${label} 객체가 필요합니다.`);
  }
  const allowed = new Set<string>(allowedKeys);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!allowed.has(key)) continue;
    if (value === undefined) continue;
    out[key] = value;
  }
  if (Object.keys(out).length === 0) {
    throw new HttpsError('invalid-argument', '저장할 필드가 없습니다.');
  }
  return out;
}

function extractPassword(fields: Record<string, unknown>): string | null {
  if (typeof fields.password !== 'string') return null;
  const trimmed = fields.password.trim();
  delete fields.password;
  return trimmed || null;
}

const HOMEPAGE_CHANNEL_KEY_RE = /^[a-z0-9_-]{1,40}$/;
const RESERVED_HOMEPAGE_CHANNEL_KEYS = new Set([
  'admin',
  'intro',
  'guide',
  'fees',
  'faq',
  'assets',
  'brand',
  'images',
  'videos',
]);

function sanitizeHomepageVisitChannels(value: unknown): { key: string; label: string }[] {
  if (!Array.isArray(value) || value.length > 8) {
    throw new HttpsError('invalid-argument', '측정 항목은 8개까지입니다.');
  }
  const seen = new Set<string>();
  const out: { key: string; label: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      throw new HttpsError('invalid-argument', '측정 항목 형식이 올바르지 않습니다.');
    }
    const raw = item as { key?: unknown; label?: unknown };
    const key = String(raw.key || '').trim().toLowerCase();
    const label = String(raw.label || '').trim();
    if (!HOMEPAGE_CHANNEL_KEY_RE.test(key) || RESERVED_HOMEPAGE_CHANNEL_KEYS.has(key)) {
      throw new HttpsError('invalid-argument', '측정 주소는 영문과 숫자만 쓸 수 있습니다.');
    }
    if (!label || label.length > 24) {
      throw new HttpsError('invalid-argument', '측정 이름을 확인해 주세요.');
    }
    if (seen.has(key)) {
      throw new HttpsError('invalid-argument', '같은 측정 주소가 이미 있습니다.');
    }
    seen.add(key);
    out.push({ key, label });
  }
  return out;
}

/**
 * 본사 companies 생성·수정.
 * password 는 companies/{id}/secrets/login 에만 저장 (공개 문서 비노출).
 */
async function alignCompanyLedgerTab(
  companyId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>
): Promise<void> {
  try {
    applySheetsRuntimeEnv();
    if (process.env.SHEETS_ARCHIVE_ENABLED !== 'true') return;
    const previous = await ledgerTargetForCompany(companyId, before);
    const next = await ledgerTargetForCompany(companyId, after);
    if (!next) return;
    const serviceAccountJson = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON;
    if (previous && previous.spreadsheetId === next.spreadsheetId && previous.tab !== next.tab) {
      await renameLedgerTab(next.spreadsheetId, previous.tab, next.tab, serviceAccountJson);
      return;
    }
    await ensureLedgerTab(next.spreadsheetId, next.tab, serviceAccountJson);
  } catch (err) {
    console.warn('[sheets] company tab align failed', {
      companyId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export const adminUpsertCompany = onCall(
  {
    region: 'us-central1',
    memory: '256MiB',
    timeoutSeconds: 60,
    secrets: [sheetsServiceAccountJson],
  },
  async (request) => {
    const adminUser = assertPlatformAdmin(request);
    const data = (request.data ?? {}) as AdminUpsertCompanyRequest;
    const mode: UpsertMode = data.mode === 'create' ? 'create' : 'update';

    const companyId =
      typeof data.companyId === 'string' ? data.companyId.trim().toLowerCase() : '';
    if (!COMPANY_ID_RE.test(companyId)) {
      throw new HttpsError('invalid-argument', 'companyId 형식이 올바르지 않습니다.');
    }
    if ((PROTECTED_COMPANY_IDS as readonly string[]).includes(companyId) && mode === 'create') {
      throw new HttpsError('invalid-argument', '플랫폼 본사 ID는 생성할 수 없습니다.');
    }

    const actor = {
      uid: adminUser.uid,
      email: adminUser.email,
    };
    const now = new Date().toISOString();
    const ref = admin.firestore().collection('companies').doc(companyId);

    if (mode === 'update') {
      const patch = pickAllowedFields(data.patch, ALLOWED_COMPANY_PATCH_KEYS, 'patch');
      if ('homepageVisitChannels' in patch) {
        patch.homepageVisitChannels = sanitizeHomepageVisitChannels(patch.homepageVisitChannels);
      }
      if ('hqListOrder' in patch) {
        const order = Math.floor(Number(patch.hqListOrder));
        if (!Number.isFinite(order) || order < 0 || order > 99999) {
          throw new HttpsError('invalid-argument', 'hqListOrder는 0–99999 숫자여야 합니다.');
        }
        patch.hqListOrder = order;
      }
      const password = extractPassword(patch);
      const settlementMemo = extractSettlementMemo(patch);
      const commissionTerms = extractCommissionTerms(patch);
      const snap = await ref.get();
      if (!snap.exists) {
        throw new HttpsError('not-found', `companies/${companyId} 문서가 없습니다.`);
      }

      if (password) {
        const changed = (await resolveLoginPasswordForVerify(companyId)) !== password;
        await writeCompanyLoginPassword(companyId, password);
        // 비밀번호가 바뀌면 예전 비밀번호로 로그인해 있던 마스터 기기를 끊는다
        if (changed) await revokeMasterSessions(companyId);
      }
      // 정산 메모·수수료율·정산 방식은 본사 전용 문서로 — 공개 업체 문서에는 남기지 않는다 (점검 손-3)
      await moveLegacyCompanyPrivate(companyId, snap.data(), actor);
      if (settlementMemo !== null) {
        await writeSettlementMemo(companyId, settlementMemo, actor);
      }
      if (commissionTerms) {
        await writeCommissionTerms(companyId, commissionTerms, actor);
      }

      // FieldValue.delete() 는 omitUndefinedDeep 에 넣으면 센티널이 깨짐
      const cleanPatch = omitUndefinedDeep(patch);
      await ref.set(
        {
          ...cleanPatch,
          password: admin.firestore.FieldValue.delete(),
          settlementMemo: admin.firestore.FieldValue.delete(),
          commissionRate: admin.firestore.FieldValue.delete(),
          commissionMode: admin.firestore.FieldValue.delete(),
          updatedAt: now,
          updatedBy: actor,
        },
        { merge: true }
      );
      const beforeName = String(snap.data()?.name || '');
      const afterName = typeof cleanPatch.name === 'string' ? cleanPatch.name : beforeName;
      if (afterName.trim() !== beforeName.trim()) {
        const before = (snap.data() || {}) as Record<string, unknown>;
        await alignCompanyLedgerTab(companyId, before, { ...before, ...cleanPatch, name: afterName });
      }
      return { ok: true as const, companyId, mode };
    }

    // create
    const createKeys = [
      ...ALLOWED_COMPANY_PATCH_KEYS,
      ...ALLOWED_COMPANY_CREATE_EXTRA_KEYS,
    ];
    const document = pickAllowedFields(
      data.document ?? data.patch,
      createKeys,
      'document'
    );

    const isPrimary = document.isOperatorPrimary !== false;
    const password = extractPassword(document);
    const settlementMemo = extractSettlementMemo(document);
    const commissionTerms = extractCommissionTerms(document);

    if (isPrimary) {
      if (!password) {
        throw new HttpsError('invalid-argument', '대표 업체는 password가 필요합니다.');
      }
    } else {
      const parentId =
        typeof document.parentCompanyId === 'string'
          ? document.parentCompanyId.trim().toLowerCase()
          : '';
      if (!COMPANY_ID_RE.test(parentId) || parentId === companyId) {
        throw new HttpsError('invalid-argument', '유효한 parentCompanyId가 필요합니다.');
      }
      const parentSnap = await admin.firestore().collection('companies').doc(parentId).get();
      if (!parentSnap.exists) {
        throw new HttpsError('failed-precondition', `대표 업체 ${parentId} 가 없습니다.`);
      }
      document.parentCompanyId = parentId;
      document.isOperatorPrimary = false;
    }

    const snap = await ref.get();
    if (snap.exists) {
      throw new HttpsError('already-exists', `companies/${companyId} 가 이미 있습니다.`);
    }

    if (password) {
      await writeCompanyLoginPassword(companyId, password);
    }

    const payload = omitUndefinedDeep({
      ...document,
      id: companyId,
      status: typeof document.status === 'string' ? document.status : 'active',
      listingApproved: document.listingApproved === true,
      blockedDates: Array.isArray(document.blockedDates) ? document.blockedDates : [],
      createdAt: now,
      createdBy: actor,
      updatedAt: now,
      updatedBy: actor,
    });

    await ref.set(payload);
    await stripPasswordFromCompanyDoc(companyId);
    if (settlementMemo) {
      await writeSettlementMemo(companyId, settlementMemo, actor);
    }
    if (commissionTerms) {
      await writeCommissionTerms(companyId, commissionTerms, actor);
    }

    return { ok: true as const, companyId, mode };
  }
);
