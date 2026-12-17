import * as admin from 'firebase-admin';
import { isPlatformAdminClaims } from '../admin/constants';

/**
 * 이 로그인이 이 업체의 직원·본사인지 — firestore.rules 의 isPlatformAdmin / partnerCanAccessCompany 와 같은 규칙.
 * 예약 만들기 창구의 직원 접수(b2b)·예약 바꾸기에서 쓴다 (2026-12-16).
 */

const WAWA_IDS = new Set(['wawa', 'wawa_valet', '와와', '와와발렛']);
const COMPANY_ID = /^[a-z0-9_]{1,64}$/;

export type StaffToken = {
  uid: string;
  email?: string;
  email_verified?: boolean;
  firebase?: { sign_in_provider?: string };
  partnerCompanyId?: unknown;
  employeeId?: unknown;
  partnerRole?: unknown;
};

export function isPlatformAdminToken(token: StaffToken): boolean {
  return isPlatformAdminClaims(token);
}

export async function staffCanAccessCompany(token: StaffToken, companyId: string): Promise<boolean> {
  if (isPlatformAdminToken(token)) return true;
  const partnerId = typeof token.partnerCompanyId === 'string' ? token.partnerCompanyId : '';
  if (!partnerId) return false;

  const db = admin.firestore();
  // 직원 로그인은 대표 업체 문서의 employeeIds 에 아직 있어야 한다 (지운 직원 차단)
  if ('employeeId' in token && token.employeeId !== undefined) {
    const owner = await db.collection('companies').doc(partnerId).get();
    const ids = owner.data()?.employeeIds;
    if (Array.isArray(ids) && !ids.includes(token.employeeId)) return false;
  }

  if (partnerId === companyId) return true;
  if (WAWA_IDS.has(partnerId) && WAWA_IDS.has(companyId)) return true;
  if (!COMPANY_ID.test(companyId)) return false;
  const child = await db.collection('companies').doc(companyId).get();
  return child.exists && child.data()?.parentCompanyId === partnerId;
}
