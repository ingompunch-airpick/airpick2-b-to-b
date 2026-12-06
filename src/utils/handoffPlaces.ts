import type { Company, HandoffType, Reservation } from '../types';
import { usesItchaPickupGuide } from './itchaPickupGuide';
import { readParkingProducts } from './parkingProducts';

export type HandoffPlace = {
  handoff: HandoffType;
  terminal: 'T1' | 'T2';
  /** 접수증·지도에 보이는 짧은 이름 */
  name: string;
  /** 검색·복사에 쓰는 주소성 문구 */
  address: string;
  lat: number;
  lng: number;
};

/**
 * 인천공항 고정 픽업 지점.
 * 좌표는 터미널 인근 대표점 — 앱 길찾기용. 밋앤그릿은 업체별로 나중에.
 */
/** 출국장(커브) — 터미널 대표점 */
const ICN_T1_CURB = { lat: 37.4485, lng: 126.4512 };
const ICN_T2_CURB = { lat: 37.46874, lng: 126.4334 };

/**
 * 드랍오프 내비 목적지 = 단기주차장 지하2층(네이버 POI).
 * H26·서편146은 주차 후 도보 만남 지점이라 차로 길찾기 목적지가 아님.
 */
const ICN_T1_DROP = { lat: 37.4485958, lng: 126.4556568 }; // 단기주차장 지하2층
const ICN_T2_DROP = { lat: 37.4683746, lng: 126.4304702 }; // 단기주차장(내비용)

const PLACES: Record<'drop' | 'curb', Record<'T1' | 'T2', HandoffPlace>> = {
  drop: {
    T1: {
      handoff: 'drop',
      terminal: 'T1',
      name: '인천공항 1터미널 단기주차장 지하2층',
      address: '인천광역시 영종구 공항로 272 제1여객터미널 단기주차장 지하2층 H26',
      ...ICN_T1_DROP,
    },
    T2: {
      handoff: 'drop',
      terminal: 'T2',
      name: '인천공항 2터미널 단기주차장 2층',
      address: '인천광역시 영종구 제2터미널대로 446 제2여객터미널 단기주차장 2층 서편 146',
      ...ICN_T2_DROP,
    },
  },
  curb: {
    T1: {
      handoff: 'curb',
      terminal: 'T1',
      name: '인천공항 1터미널 3층 출국장',
      address: '인천광역시 영종구 공항로 272 제1여객터미널 3층 출국장',
      ...ICN_T1_CURB,
    },
    T2: {
      handoff: 'curb',
      terminal: 'T2',
      name: '인천공항 2터미널 3층 출국장',
      address: '인천광역시 영종구 제2터미널대로 446 제2여객터미널 3층 출국장',
      ...ICN_T2_CURB,
    },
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

export function normalizeHandoffType(raw: unknown): HandoffType | null {
  return raw === 'curb' || raw === 'drop' || raw === 'meet_greet' ? raw : null;
}

/**
 * 접수할 때 저장할 인계 방식 — 업체 상품대로 (에어픽 사이트와 같은 규칙).
 * 그 터미널·주차장에 출국장 상품(+출국장 요금 칸)이 있으면 출국장, 없으면 단기주차장.
 */
export function companyDefaultHandoff(
  company: Partial<Company> | null | undefined,
  isIndoor: boolean,
  terminalRaw?: string | null
): HandoffType | null {
  if (!company) return null;
  if (usesItchaPickupGuide(company.id)) return 'drop';
  const terminal = normalizeTerminal(terminalRaw);
  const lot = isIndoor ? 'indoor' : 'outdoor';
  const products = readParkingProducts(company).filter(
    (p) =>
      !p.hidden &&
      p.lot === lot &&
      (!terminal || p.terminal === 'both' || p.terminal === terminal)
  );
  const curbFee = terminal === 'T2' ? company.valetFeeT2 : company.valetFeeT1;
  if (products.some((p) => p.curb) && typeof curbFee === 'number') return 'curb';
  if (products.some((p) => p.drop)) return 'drop';
  if (products.some((p) => p.meetGreet)) return 'meet_greet';
  return null;
}

/** 업체 앱·웹 뱃지 · 시트 「인계」 열 — 짧은 이름 */
export const HANDOFF_SHORT_LABEL: Record<HandoffType, string> = {
  curb: '출국장',
  drop: '단기주차장',
  meet_greet: '지정 픽업지',
};

/** 예약 카드 뱃지: 「출국장 · T2」. 방식을 알 수 없으면 null */
export function handoffBadgeText(
  reservation: Pick<
    Reservation,
    'companyId' | 'faceToFace' | 'valetFee' | 'parkingProductId' | 'dropFee' | 'handoffType' | 'departureTerminal'
  >,
  company?: Company | null
): string | null {
  const type = resolveReceiptHandoffType(reservation, company);
  if (!type) return null;
  const terminal = normalizeTerminal(reservation.departureTerminal);
  return terminal ? `${HANDOFF_SHORT_LABEL[type]} · ${terminal}` : HANDOFF_SHORT_LABEL[type];
}

/**
 * 입고 방식 — 손님이 고른 방식이 먼저, 기록이 없을 때만 업체 상품으로 추정.
 * 서버 알림톡(functions/src/alimtalk/handoffLabels.ts)과 같은 규칙.
 * 0) 확정값(handoffType)  1) 잇차 계열 = 드랍  2) 대면(faceToFace·발렛비) = 출국장
 * 3) 고른 주차 상품·드랍 비용  4) 기록 없음 = 업체 상품(여러 개면 드랍 우선)
 */
export function resolveReceiptHandoffType(
  reservation: Pick<
    Reservation,
    'companyId' | 'faceToFace' | 'valetFee' | 'parkingProductId' | 'dropFee' | 'handoffType'
  >,
  company?: Company | null
): HandoffType | null {
  // 0) 업체가 예약 상세에서 정한 값 · 접수 때 저장한 값
  const fixed = normalizeHandoffType(reservation.handoffType);
  if (fixed) return fixed;

  if (usesItchaPickupGuide(reservation.companyId || company?.id)) return 'drop';

  if (reservation.faceToFace === true || Number(reservation.valetFee) > 0) return 'curb';

  const products = readParkingProducts(company);

  const productId = String(reservation.parkingProductId || '').trim();
  if (productId) {
    const chosen = products.find((p) => p.id === productId);
    if (chosen) {
      if (chosen.drop) return 'drop';
      if (chosen.meetGreet) return 'meet_greet';
      if (chosen.curb) return 'curb';
    }
  }

  if (Number(reservation.dropFee) > 0) return 'drop';

  const visible = products.filter((p) => !p.hidden);
  if (visible.length === 0) return null;

  const hasCurb = visible.some((p) => p.curb);
  const hasDrop = visible.some((p) => p.drop);
  const hasGreet = visible.some((p) => p.meetGreet);

  if (hasDrop && !hasCurb && !hasGreet) return 'drop';
  if (hasCurb && !hasDrop && !hasGreet) return 'curb';
  if (hasGreet && !hasDrop && !hasCurb) return 'meet_greet';
  // 기록 없는 예약에서 여러 개면 드랍 우선(가유·시즌·안녕 계열 외 혼합 대비)
  if (hasDrop) return 'drop';
  if (hasCurb) return 'curb';
  if (hasGreet) return 'meet_greet';
  return null;
}

export function resolveHandoffPlace(
  handoff: HandoffType | null | undefined,
  terminalRaw?: string | null
): HandoffPlace | null {
  if (!handoff || handoff === 'meet_greet') return null;
  const terminal = normalizeTerminal(terminalRaw);
  if (!terminal) return null;
  return PLACES[handoff][terminal];
}

/** 웹 폴백 — elat/elng/etext 는 도착지 전용 파라미터 */
export function naverDirectionsWebUrl(place: HandoffPlace): string {
  const q = new URLSearchParams({
    menu: 'route',
    elat: String(place.lat),
    elng: String(place.lng),
    etext: place.name,
    pathType: '0',
  });
  return `https://map.naver.com/index.nhn?${q.toString()}`;
}

/**
 * 네이버 지도 앱 길찾기 (도착지 = dlat/dlng/dname).
 * `/p/directions` 경로형은 앱에서 경유지로 열리는 경우가 있어 앱 스킴을 우선한다.
 */
export function naverDirectionsAppUrl(place: HandoffPlace): string {
  const q = new URLSearchParams({
    dlat: String(place.lat),
    dlng: String(place.lng),
    dname: place.name,
    appname: 'airpick-reservation.web.app',
  });
  return `nmap://route/car?${q.toString()}`;
}

/** <a href> 용 — 웹 URL. 모바일은 openNaverDirections 권장 */
export function naverDirectionsUrl(place: HandoffPlace): string {
  return naverDirectionsWebUrl(place);
}

/** 모바일은 앱 스킴(도착지 명시) → 실패 시 웹 */
export function openNaverDirections(place: HandoffPlace): void {
  const web = naverDirectionsWebUrl(place);
  const isMobile = /iPhone|iPad|iPod|Android/i.test(
    typeof navigator !== 'undefined' ? navigator.userAgent : ''
  );
  if (!isMobile) {
    window.open(web, '_blank', 'noopener,noreferrer');
    return;
  }
  const started = Date.now();
  window.location.href = naverDirectionsAppUrl(place);
  window.setTimeout(() => {
    if (Date.now() - started < 1800) {
      window.location.href = web;
    }
  }, 900);
}

export function kakaoDirectionsUrl(place: HandoffPlace): string {
  return `https://map.kakao.com/link/to/${encodeURIComponent(place.name)},${place.lat},${place.lng}`;
}

export function tmapDirectionsUrl(place: HandoffPlace): string {
  const q = new URLSearchParams({
    name: place.name,
    lon: String(place.lng),
    lat: String(place.lat),
  });
  return `https://www.tmap.co.kr/tmap2/mobile/tmap.jsp?${q.toString()}`;
}
