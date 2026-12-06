import * as admin from 'firebase-admin';
import { HANDOFF_SHEET_LABEL, resolveHandoffType } from '../alimtalk/handoffLabels';

/**
 * 예약 한 건의 「인계 방식」·「주차장」 표시 — 시트 열·주차 완료 알림톡 #{보관방식}.
 * 업체 문서(상품·주차장 목록)는 잠깐 캐시한다 (시트 일괄 동기화에서 같은 업체를 여러 번 읽지 않게).
 */

type CompanyPlaceData = {
  products: Array<Record<string, unknown>>;
  lots: Array<{ id?: unknown; type?: unknown; name?: unknown }>;
};

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; data: CompanyPlaceData }>();

export async function fetchCompanyPlaceData(companyId: unknown): Promise<CompanyPlaceData> {
  const id = String(companyId || '').trim();
  const empty: CompanyPlaceData = { products: [], lots: [] };
  if (!id) return empty;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  try {
    const snap = await admin.firestore().doc(`companies/${id}`).get();
    const raw = snap.data() || {};
    const data: CompanyPlaceData = {
      products: Array.isArray(raw.parkingProducts) ? raw.parkingProducts : [],
      lots: Array.isArray(raw.parkingLots) ? raw.parkingLots : [],
    };
    cache.set(id, { at: Date.now(), data });
    return data;
  } catch (err) {
    console.warn('[companyPlaces] company read failed', {
      companyId: id,
      err: err instanceof Error ? err.message : String(err),
    });
    return empty;
  }
}

const GENERIC_LOT_NAME = /^(실내|실외|야외)\s*\d*$/;
const TYPED_LOT_NAME = /^(실내|실외|야외)/;

/**
 * 업체 주차장 이름 → 손님에게 보일 이름.
 * 「실내1」처럼 번호만 붙은 이름은 「실내」, 「수린나」는 「실내(수린나)」, 「실내(A)」는 그대로.
 */
export function lotDisplayName(lot: { type?: unknown; name?: unknown }): string {
  const typeWord = lot.type === 'outdoor' ? '야외' : '실내';
  const name = String(lot.name || '').trim();
  if (!name || GENERIC_LOT_NAME.test(name)) return typeWord;
  if (TYPED_LOT_NAME.test(name)) return name;
  return `${typeWord}(${name})`;
}

/** 입고 때 고른 주차장 이름. 안 골랐으면 null */
export function assignedLotLabel(
  data: Record<string, unknown>,
  lots: CompanyPlaceData['lots']
): string | null {
  const lotId = String(data.parkingLotId || '').trim();
  if (!lotId) return null;
  const lot = lots.find((l) => String(l.id || '').trim() === lotId);
  return lot ? lotDisplayName(lot) : null;
}

/** 주차 완료 알림톡 #{보관방식} — 고른 주차장 이름, 없으면 실내/야외 */
export function storageLabel(
  data: Record<string, unknown>,
  lots: CompanyPlaceData['lots']
): string {
  return assignedLotLabel(data, lots) || (data.isIndoor === false ? '야외' : '실내');
}

/** 시트 「인계」 열 — 알림톡·가는 길과 같은 규칙 */
export function handoffSheetLabel(
  data: Record<string, unknown>,
  products: CompanyPlaceData['products']
): string {
  const type = resolveHandoffType(String(data.companyId || ''), products, {
    handoffType: typeof data.handoffType === 'string' ? data.handoffType : undefined,
    faceToFace: data.faceToFace === true,
    valetFee: Number(data.valetFee) || 0,
    parkingProductId: String(data.parkingProductId || ''),
    dropFee: Number(data.dropFee) || 0,
  });
  return type ? HANDOFF_SHEET_LABEL[type] : '-';
}

/** 시트 행에 넣을 「인계」·「주차장」 */
export async function sheetPlaceExtras(
  data: Record<string, unknown>
): Promise<{ handoffLabel: string; parkingLotLabel: string }> {
  const company = await fetchCompanyPlaceData(data.companyId);
  return {
    handoffLabel: handoffSheetLabel(data, company.products),
    parkingLotLabel: assignedLotLabel(data, company.lots) || '-',
  };
}
