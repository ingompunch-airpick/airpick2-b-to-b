import type { AlimtalkTemplateParams, ReservationSnapshot } from './types';
import { buildAgainSearchPath, buildReceiptUrl, resolveReceiptPathCode } from './receiptUrl';
import { staffCancelRefundRatio } from '../payments/refundPolicy';

/**
 * NHN 신규 계정 제한(-1028): 변수 치환 시 14자 초과 불가.
 * 접수증 경로는 `#{토큰}`(≤12) + 템플릿 버튼 URL 조합.
 * NCP 공용(reservation3/remind) 본문 변수는 클램프하지 않는다.
 */
const MAX_TOKEN_LEN = 14;

export function clampAlimtalkValue(value: string, max = MAX_TOKEN_LEN): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max);
}

function baseParams(reservation: ReservationSnapshot): Pick<
  AlimtalkTemplateParams,
  '고객명' | '차량번호' | '토큰'
> {
  const pathCode = resolveReceiptPathCode(reservation);
  return {
    고객명: (reservation.userName || '').trim() || '고객',
    차량번호: (reservation.carNumber || '-').replace(/\s+/g, '') || '-',
    ...(pathCode ? { 토큰: clampAlimtalkValue(pathCode) } : {}),
  };
}

/** 본문 변수용 — 긴 URL 대신 짧은 문구 (실제 URL은 WL 버튼) */
const RECEIPT_LINK_PLACEHOLDER = '버튼확인';
const REVIEW_LINK_PLACEHOLDER = '후기작성';

export type AirpickDetailParamOptions = {
  companyName: string;
  companyPhone: string;
  handoffMethod: string;
  pickupGuide: string;
};

/** companies/{id}/paymentInfo/deposit — 앱 src/utils/depositInfo.ts 와 같은 모양 */
export type DepositInfoSnapshot = {
  method?: string;
  bankName?: string;
  accountNumber?: string;
  accountHolder?: string;
  verified?: boolean;
};

/**
 * reservation4 「#{결제방법}」 — 앱 depositGuideText 와 같은 규칙.
 * 계좌가 틀리면 돈 사고라 본사가 확인한 계좌만 내보낸다.
 */
export function depositGuideText(info: DepositInfoSnapshot | null | undefined): string {
  // 현장 결제는 돈이 계좌로 가지 않아 본사 확인 없이 바로 쓴다
  if (info?.method === 'onsite') return '차 맡길 때 현장에서 결제';
  const bank = String(info?.bankName || '').trim();
  const account = String(info?.accountNumber || '').trim();
  const holder = String(info?.accountHolder || '').trim();
  if (!info || info.verified !== true || info.method !== 'account' || !bank || !account || !holder) {
    return '업체가 예약 확인 후 입금 방법 안내';
  }
  return `${bank} ${account} (예금주 ${holder}) 입금`;
}

const TERMINAL_LABELS: Record<string, string> = {
  T1: '제1여객터미널',
  T2: '제2여객터미널',
  DOM: '국내선',
  INT: '국제선',
};

function terminalLabel(raw?: string): string {
  const key = (raw || '').trim().toUpperCase();
  if (!key) return '-';
  return TERMINAL_LABELS[key] || raw!.trim();
}

/** "2026-09-24" + "07:00" → "2026년 9월 24일 07:00분" */
function dateTimeLabel(date?: string, time?: string): string {
  const d = (date || '').trim();
  const t = (time || '').trim();
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(d);
  const datePart = m ? `${m[1]}년 ${Number(m[2])}월 ${Number(m[3])}일` : d;
  if (!datePart) return t || '-';
  return t ? `${datePart} ${t}분` : datePart;
}

function priceLabel(value?: number): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return '-';
  return `${n.toLocaleString('ko-KR')}원`;
}

function firstFilled(...values: (string | undefined)[]): string {
  for (const v of values) {
    const t = (v || '').trim();
    if (t) return t;
  }
  return '-';
}

function parkingTypeLabel(isIndoor?: boolean): string {
  if (isIndoor === false) return '실외';
  return '실내';
}

function airpickDetailParams(
  reservation: ReservationSnapshot,
  options: AirpickDetailParamOptions
): AlimtalkTemplateParams {
  return {
    ...baseParams(reservation),
    업체명: firstFilled(options.companyName, reservation.companyName),
    인도일시: dateTimeLabel(reservation.departureDate, reservation.departureTime),
    출발터미널: terminalLabel(reservation.departureTerminal),
    입고방식: firstFilled(options.handoffMethod),
    픽업안내: firstFilled(options.pickupGuide),
    업체연락처: firstFilled(options.companyPhone.replace(/\s+/g, '')),
    접수증링크: RECEIPT_LINK_PLACEHOLDER,
  };
}

/**
 * 에어픽 B2C 예약완료 — reservation3, 또는 결제 전 reservation4 (deposit 을 넘기면 요금·결제 방법까지).
 * reservation3 본문에는 #{금액}·#{결제방법} 이 없어 넣어도 영향 없다.
 */
export function buildReserveParams(
  reservation: ReservationSnapshot,
  options: AirpickDetailParamOptions,
  _receiptUrl: string = buildReceiptUrl(reservation),
  deposit?: { info: DepositInfoSnapshot | null },
  paid = false
): AlimtalkTemplateParams {
  const params = airpickDetailParams(reservation, options);
  if (paid) {
    // reservation5 #{결제금액} — 실제 결제된 금액 (없으면 예약 총액)
    const amount = Number(reservation.payment?.amount);
    return { ...params, 결제금액: priceLabel(amount > 0 ? amount : reservation.totalPrice) };
  }
  if (!deposit) return params;
  return {
    ...params,
    금액: priceLabel(reservation.totalPrice),
    결제방법: depositGuideText(deposit.info),
  };
}

/** 에어픽 B2C 전날 리마인드 (remind) */
export function buildRemindParams(
  reservation: ReservationSnapshot,
  options: AirpickDetailParamOptions
): AlimtalkTemplateParams {
  return airpickDetailParams(reservation, options);
}

/** 지금 한국 시각 — 「12월 2일 06:48」. 주차 완료 알림톡은 업체가 사진 등록(입고 완료)을 누른 순간 나간다. */
function nowKstLabel(now: Date = new Date()): string {
  const k = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const hh = String(k.getUTCHours()).padStart(2, '0');
  const mm = String(k.getUTCMinutes()).padStart(2, '0');
  return `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 ${hh}:${mm}`;
}

/** "2026-12-21" + "18:35" → 「12월 21일 18:35」 (주차일시와 같은 꼴) */
function monthDayTimeLabel(date?: string, time?: string): string {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec((date || '').trim());
  if (!m) return '-';
  const t = (time || '').trim();
  return `${Number(m[2])}월 ${Number(m[3])}일${t ? ` ${t}` : ''}`;
}

export function buildCheckinParams(
  reservation: ReservationSnapshot,
  companyPhone: string,
  _receiptUrl: string = buildReceiptUrl(reservation),
  now: Date = new Date(),
  /** 입고 때 고른 주차장 이름(「실내(수린나)」) — 없으면 실내/야외 */
  storage?: string
): AlimtalkTemplateParams {
  const flight = (reservation.arrivalFlight || '').replace(/\s+/g, '').toUpperCase();
  return {
    ...baseParams(reservation),
    고객명: clampAlimtalkValue(reservation.userName?.trim() || '고객'),
    차량번호: clampAlimtalkValue((reservation.carNumber || '-').replace(/\s+/g, '')),
    업체명: firstFilled(reservation.companyName),
    주차일시: nowKstLabel(now),
    보관방식: (storage || '').trim() || (reservation.isIndoor === false ? '야외' : '실내'),
    귀국일시: monthDayTimeLabel(reservation.arrivalDate, reservation.arrivalTime),
    귀국터미널: terminalLabel(reservation.arrivalTerminal || reservation.departureTerminal),
    귀국편: flight || '미등록',
    업체연락처: firstFilled(companyPhone.replace(/\s+/g, '')),
  };
}

/**
 * 업체 전용 상세 템플릿용 변수.
 * NHN 14자 제한은 NCP 에 없어서 클램프하지 않는다.
 */
export function buildPartnerDetailParams(
  reservation: ReservationSnapshot
): AlimtalkTemplateParams {
  return {
    ...baseParams(reservation),
    고객명: (reservation.userName || '').trim() || '고객',
    차량번호: (reservation.carNumber || '-').replace(/\s+/g, ''),
    차종: firstFilled(reservation.carModel),
    업체명: firstFilled(reservation.companyName),
    출발터미널: terminalLabel(reservation.departureTerminal),
    도착터미널: terminalLabel(reservation.arrivalTerminal),
    인도일시: dateTimeLabel(reservation.departureDate, reservation.departureTime),
    도착일시: dateTimeLabel(reservation.arrivalDate, reservation.arrivalTime),
    출발편명: firstFilled(reservation.departureFlight, reservation.entryFlight),
    출발항공사: firstFilled(reservation.departureAirline, reservation.entryAirline),
    도착편명: firstFilled(reservation.arrivalFlight, reservation.exitFlight),
    도착항공사: firstFilled(reservation.arrivalAirline, reservation.exitAirline),
    여행지: firstFilled(reservation.destination),
    차량위치: reservation.isIndoor === false ? '실외주차' : '실내주차',
    주차유형: parkingTypeLabel(reservation.isIndoor),
    금액: priceLabel(reservation.totalPrice),
    접수증링크: RECEIPT_LINK_PLACEHOLDER,
  };
}

export function buildCheckoutParams(
  reservation: ReservationSnapshot,
  companyPhone: string,
  _receiptUrl: string = buildReceiptUrl(reservation)
): AlimtalkTemplateParams {
  return {
    ...baseParams(reservation),
    고객명: clampAlimtalkValue(reservation.userName?.trim() || '고객'),
    차량번호: clampAlimtalkValue((reservation.carNumber || '-').replace(/\s+/g, '')),
    예약ID: clampAlimtalkValue(String(reservation.id || '').trim(), 40),
    접수증링크: REVIEW_LINK_PLACEHOLDER,
    업체연락처: clampAlimtalkValue(companyPhone.replace(/\s+/g, '')),
  };
}

function wonLabel(n: number): string {
  return `${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;
}

const PAID_STATUSES = new Set(['paid', 'refunded', 'partial_refunded']);

/**
 * 취소 안내 알림톡을 보낼지·무슨 말로 보낼지.
 * 업체 사정·결항·늦은 결제는 늘 보내고, 손님 쪽 취소는 결제한 돈이 있을 때만 보낸다.
 * 테스트·결제 대기 만료는 보내지 않는다. null = 보내지 않음.
 */
export function cancelNotice(
  reservation: Pick<
    ReservationSnapshot,
    'cancelledBy' | 'payment' | 'paymentRefund' | 'departureDate' | 'departureTime'
  >,
  at = new Date()
): { reason: string; refund: string } | null {
  const by = String(reservation.cancelledBy || '');
  const p = reservation.payment || {};
  const paidAmount = Number(p.amount) || 0;
  const paid = PAID_STATUSES.has(String(p.status || '')) && paidAmount > 0;
  const full = paid ? `결제하신 ${wonLabel(paidAmount)} 전액 환불` : '결제 전 예약이라 환불할 금액이 없어요';
  switch (by) {
    case 'partner':
      return { reason: '업체 사정', refund: full };
    case 'flight_cancelled':
      return { reason: '출국편 결항', refund: full };
    case 'payment_late_full':
      return paid ? { reason: '결제가 늦어 자리가 마감됨', refund: full } : null;
    case 'customer':
    case 'customer_request': {
      if (!paid) return null;
      const recorded = Number(reservation.paymentRefund?.won);
      // 손님 직접 취소는 환불 뒤 취소로 바뀌어 금액이 이미 있다.
      // 업체가 받은 손님 요청은 같은 규정의 환불이 뒤따른다 (업체가 누른 시각 기준).
      const ratio =
        by === 'customer_request'
          ? staffCancelRefundRatio(by, reservation.departureDate, reservation.departureTime, at)
          : 0;
      const refundWon = Number.isFinite(recorded) ? recorded : Math.floor(paidAmount * ratio);
      return {
        reason: by === 'customer' ? '직접 취소' : '고객 요청',
        refund: refundWon > 0 ? `${wonLabel(refundWon)} 환불` : '환불 규정상 환불 금액이 없어요',
      };
    }
    default:
      return null;
  }
}

/** 에어픽 B2C 예약 취소 안내 (cancel) */
export function buildCancelParams(
  reservation: ReservationSnapshot,
  companyName: string
): AlimtalkTemplateParams {
  const notice = cancelNotice(reservation);
  return {
    ...baseParams(reservation),
    고객명: clampAlimtalkValue(reservation.userName?.trim() || '고객'),
    차량번호: clampAlimtalkValue((reservation.carNumber || '-').replace(/\s+/g, '')),
    업체명: firstFilled(companyName, reservation.companyName),
    인도일시: dateTimeLabel(reservation.departureDate, reservation.departureTime),
    취소사유: notice?.reason || '-',
    환불안내: notice?.refund || '-',
    검색: buildAgainSearchPath(reservation),
  };
}
