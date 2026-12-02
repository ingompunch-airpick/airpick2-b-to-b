import {
  DIRECTIONS_PUBLIC_ORIGIN,
  RECEIPT_PUBLIC_ORIGIN,
  REVIEW_PUBLIC_ORIGIN,
} from './constants';
import type { ReservationSnapshot } from './types';

/** 알림톡 #{토큰} · `/r/{code}` 경로에 넣을 짧은 코드 (≤14) */
export function resolveReceiptPathCode(
  reservation: Pick<ReservationSnapshot, 'id' | 'receiptToken' | 'receiptCode' | 'receiptLinkCode'>
): string {
  const link = String(reservation.receiptLinkCode || '').trim();
  if (link && link.length <= 14) return link;

  const token = String(reservation.receiptToken || '').trim();
  if (token && token.length <= 14) return token;
  // receiptCode(화면 접수번호)는 추측 가능해 링크 키로 쓰지 않는다

  // 구형 긴 토큰 — 호출측에서 receiptLinkCode 부여 후 재호출
  return '';
}

export function resolveReceiptLookupCode(
  reservation: Pick<ReservationSnapshot, 'id' | 'receiptToken' | 'receiptCode' | 'receiptLinkCode'>
): string {
  return (
    resolveReceiptPathCode(reservation) ||
    String(reservation.receiptToken || reservation.id || '').trim()
  );
}

/**
 * B2B Hosting(`airpick-reservation.web.app`) 접수증 URL.
 * VehicleReceiptPage: `/r/{token|linkCode|id|code}`
 */
export function buildReceiptUrl(
  reservation: Pick<ReservationSnapshot, 'id' | 'receiptToken' | 'receiptCode' | 'receiptLinkCode'>,
  origin: string = RECEIPT_PUBLIC_ORIGIN
): string {
  const base = origin.replace(/\/$/, '');
  const pathCode = resolveReceiptPathCode(reservation);
  if (pathCode) {
    return `${base}/r/${encodeURIComponent(pathCode)}`;
  }

  const token = String(reservation.receiptToken || '').trim();
  if (token) {
    return `${base}/r/${encodeURIComponent(token)}`;
  }

  const id = String(reservation.id || '').trim();
  if (!id) return '';
  return `${base}/r/${encodeURIComponent(id)}`;
}

/** 주차 완료 — B2C 에어픽.kr `/my?r={토큰}` (NCP 버튼 `…/my?r=#{토큰}`). 토큰이 없으면 빈 값. */
export function buildMyReservationUrl(
  reservation: Pick<ReservationSnapshot, 'id' | 'receiptToken' | 'receiptCode' | 'receiptLinkCode'>,
  origin: string = REVIEW_PUBLIC_ORIGIN
): string {
  const pathCode = resolveReceiptPathCode(reservation);
  if (!pathCode) return '';
  const base = origin.replace(/\/$/, '');
  return `${base}/my?r=${encodeURIComponent(pathCode)}`;
}

/** 출고 후기 — B2C 에어픽.kr `/my?review=` */
export function buildReviewUrl(
  reservation: Pick<ReservationSnapshot, 'id'>,
  origin: string = REVIEW_PUBLIC_ORIGIN
): string {
  const id = String(reservation.id || '').trim();
  if (!id) return '';
  const base = origin.replace(/\/$/, '');
  return `${base}/my?review=${encodeURIComponent(id)}`;
}

/**
 * 가는 길 — NCP reservation3/remind 버튼: `…/directions/#{토큰}`.
 * 토큰 없는 URL 로 보내면 카카오 3027(버튼 불일치).
 */
export function buildDirectionsUrl(
  reservation: Pick<ReservationSnapshot, 'id' | 'receiptToken' | 'receiptCode' | 'receiptLinkCode'>,
  options: { withToken?: boolean } = {},
  origin: string = DIRECTIONS_PUBLIC_ORIGIN
): string {
  const base = origin.replace(/\/$/, '');
  const pathCode = resolveReceiptPathCode(reservation);
  if (options.withToken === false || !pathCode) return `${base}/directions`;
  return `${base}/directions/${encodeURIComponent(pathCode)}`;
}

function compactYmdHm(date?: string, time?: string): string {
  const d = String(date || '').match(/(\d{4})\D*(\d{2})\D*(\d{2})/);
  if (!d) return '';
  const t = String(time || '').match(/(\d{1,2}):(\d{2})/);
  const hhmm = t ? `${t[1].padStart(2, '0')}${t[2]}` : '1000';
  return `${d[1]}${d[2]}${d[3]}${hhmm}`;
}

/**
 * 취소 안내 「다른 업체 보기」 — 같은 터미널·주차 방식·일정으로 에어픽 목록.
 * 카카오 버튼은 `…/again/#{검색}` 으로 등록. 사이트(canonical-host.js)가 검색 주소로 바꾼다.
 * 일정이 없으면 `/again/home` → 홈.
 */
export function buildAgainSearchPath(
  reservation: Pick<
    ReservationSnapshot,
    'departureTerminal' | 'isIndoor' | 'departureDate' | 'departureTime' | 'arrivalDate' | 'arrivalTime'
  >
): string {
  const terminal = String(reservation.departureTerminal || '').toUpperCase().includes('2') ? 'T2' : 'T1';
  const dep = compactYmdHm(reservation.departureDate, reservation.departureTime);
  const arr = compactYmdHm(reservation.arrivalDate, reservation.arrivalTime);
  if (!dep || !arr) return 'home';
  return `${terminal}-${reservation.isIndoor === false ? 'outdoor' : 'indoor'}-${dep}-${arr}`;
}

export function buildAgainUrl(
  reservation: Parameters<typeof buildAgainSearchPath>[0],
  origin: string = REVIEW_PUBLIC_ORIGIN
): string {
  return `${origin.replace(/\/$/, '')}/again/${buildAgainSearchPath(reservation)}`;
}
