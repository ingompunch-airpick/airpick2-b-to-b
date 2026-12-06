import * as admin from 'firebase-admin';

type HandoffType = 'curb' | 'meet_greet' | 'drop';

const ITCHA_COMPANY_IDS = new Set(['gayu', 'season', 'hi']);

const METHOD_LABEL: Record<HandoffType, string> = {
  drop: '단기주차장에 세우고 내리기',
  curb: '출국장에서 기사에게 맡기기',
  meet_greet: '출국장에서 안내 후 맡기기',
};

const PLACE_LABEL: Record<'drop' | 'curb', Record<'T1' | 'T2', string>> = {
  drop: {
    T1: 'T1 단기주차장 지하2층 H26',
    T2: 'T2 단기주차장 2층 서편 146',
  },
  curb: {
    T1: '출국장 3층',
    T2: '출국장 3층',
  },
};

function normalizeTerminal(raw?: string | null): 'T1' | 'T2' | null {
  const t = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (t === 'T1' || t === '1' || t.includes('제1') || t.includes('1터미널')) return 'T1';
  if (t === 'T2' || t === '2' || t.includes('제2') || t.includes('2터미널')) return 'T2';
  return null;
}

function productOffers(
  p: { hidden?: boolean; curb?: boolean; meet?: boolean; meetGreet?: boolean; drop?: boolean },
  handoff: HandoffType
): boolean {
  if (p.hidden) return false;
  if (handoff === 'curb') return Boolean(p.curb || p.meet);
  if (handoff === 'meet_greet') return Boolean(p.meetGreet);
  return Boolean(p.drop);
}

/** 예약에 남은 손님 선택 — 에어픽 사이트 예약만 저장된다(홈페이지·현장 접수는 없음). */
export type ReservationHandoffHint = {
  /** 확정값 — 업체가 예약 상세에서 바꿨거나 접수 때 업체 상품대로 저장. 있으면 가장 먼저 */
  handoffType?: string;
  /** 손님이 「대면(출국장에서 인계)」을 고름 */
  faceToFace?: boolean;
  /** 대면 비용(발렛비) — 있으면 대면 */
  valetFee?: number;
  /** 비대면일 때 고른 주차 상품 */
  parkingProductId?: string;
  /** 드랍 비용 — 있으면 드랍(단기주차장) */
  dropFee?: number;
};

function companyFallbackHandoff(products: Array<Record<string, unknown>>): HandoffType | null {
  const visible = products.filter((p) => p.hidden !== true);
  if (visible.length === 0) return null;

  const hasCurb = visible.some((p) => productOffers(p, 'curb'));
  const hasDrop = visible.some((p) => productOffers(p, 'drop'));
  const hasGreet = visible.some((p) => productOffers(p, 'meet_greet'));

  if (hasDrop && !hasCurb && !hasGreet) return 'drop';
  if (hasCurb && !hasDrop && !hasGreet) return 'curb';
  if (hasGreet && !hasDrop && !hasCurb) return 'meet_greet';
  if (hasDrop) return 'drop';
  if (hasCurb) return 'curb';
  if (hasGreet) return 'meet_greet';
  return null;
}

/**
 * 입고 방식 — 손님이 고른 방식이 먼저, 기록이 없을 때만 업체 상품으로 추정.
 * 0) 확정값(handoffType — 업체 수정·접수 때 저장)
 * 1) 잇차 계열(가유·시즌·하이) = 드랍
 * 2) 대면(faceToFace·발렛비) = 출국장
 * 3) 고른 주차 상품(parkingProductId) · 드랍 비용
 * 4) 기록 없음(홈페이지·현장 접수·예전 예약) = 업체 상품 기준(여러 개면 드랍 우선)
 */
export function resolveHandoffType(
  companyId: string | undefined,
  products: Array<Record<string, unknown>>,
  hint: ReservationHandoffHint = {}
): HandoffType | null {
  const fixed = hint.handoffType;
  if (fixed === 'curb' || fixed === 'drop' || fixed === 'meet_greet') return fixed;

  if (ITCHA_COMPANY_IDS.has(String(companyId || '').trim().toLowerCase())) return 'drop';

  if (hint.faceToFace === true || Number(hint.valetFee) > 0) return 'curb';

  const productId = String(hint.parkingProductId || '').trim();
  if (productId) {
    const chosen = products.find((p) => String(p.id || '').trim() === productId);
    if (chosen) {
      if (chosen.drop === true) return 'drop';
      if (chosen.meetGreet === true) return 'meet_greet';
      if (chosen.curb === true || chosen.meet === true) return 'curb';
    }
  }

  if (Number(hint.dropFee) > 0) return 'drop';

  return companyFallbackHandoff(products);
}

/** 시트 「인계」 열 */
export const HANDOFF_SHEET_LABEL: Record<HandoffType, string> = {
  curb: '출국장',
  drop: '단기주차장',
  meet_greet: '지정 픽업지',
};

export type AlimtalkHandoffLabels = {
  companyName: string;
  handoffMethod: string;
  pickupGuide: string;
};

/**
 * 알림톡 #{입고방식}·#{픽업안내} — 접수증/가는길과 같은 규칙으로 채운다.
 * 손님이 고른 방식(대면=출국장 3층 / 비대면=단기주차장)을 먼저 따른다.
 * 기록이 없으면 업체 상품 기준(여러 개면 드랍 우선). 밋앤그릿은 장소 좌표가 없어 안내 문구만.
 */
export async function resolveAlimtalkHandoffLabels(
  companyId: string | undefined,
  departureTerminal?: string,
  fallbackCompanyName?: string,
  hint: ReservationHandoffHint = {}
): Promise<AlimtalkHandoffLabels> {
  let companyName = (fallbackCompanyName || '').trim();
  let products: Array<Record<string, unknown>> = [];

  if (companyId) {
    try {
      const snap = await admin.firestore().doc(`companies/${companyId}`).get();
      const data = snap.data() || {};
      if (!companyName) {
        companyName = String(data.name || data.companyName || '').trim();
      }
      if (Array.isArray(data.parkingProducts)) {
        products = data.parkingProducts as Array<Record<string, unknown>>;
      }
    } catch (err) {
      console.warn('[alimtalk] handoff company read failed', {
        companyId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const handoff = resolveHandoffType(companyId, products, hint);
  const terminal = normalizeTerminal(departureTerminal);
  const handoffMethod = handoff ? METHOD_LABEL[handoff] : '예약 업체 안내 참고';
  let pickupGuide = '가는 길 보기에서 확인';
  if (handoff === 'drop' || handoff === 'curb') {
    if (terminal) pickupGuide = PLACE_LABEL[handoff][terminal];
  } else if (handoff === 'meet_greet') {
    pickupGuide = '업체 안내 장소';
  }

  return {
    companyName: companyName || '에어픽 제휴 주차',
    handoffMethod,
    pickupGuide,
  };
}
