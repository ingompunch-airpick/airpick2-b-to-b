import { buildReceiptUrl } from '../alimtalk/receiptUrl';
import { bookingSourceLabel, resolveBookingSource } from './bookingSource';
import { normalizePhoneDigits } from '../customerVisit';
import { SHEET_HEADERS } from './constants';

/** 시트 연락처 — 하이픈을 붙여 숫자로 읽히며 앞 0이 빠지지 않게 한다. */
function formatSheetPhone(phone: unknown): string {
  const digits = normalizePhoneDigits(phone);
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return typeof phone === 'string' ? phone.trim() : '';
}

export type SheetRowExtras = {
  visitCount?: number | null;
  /**
   * true면 A열(예약ID)에 손님용 예약번호(AP-…)를 쓴다.
   * 같은 번호를 가진 예약 중 가장 먼저 만든 예약만 true (bookingNoOwner) — 번호가 겹쳐도 남의 줄을 덮지 않게.
   */
  bookingNoKey?: boolean;
  /** 「인계」 열 — 출국장 / 단기주차장 (sheetPlaceExtras) */
  handoffLabel?: string;
  /** 「주차장」 열 — 입고 때 고른 업체 주차장 이름 */
  parkingLotLabel?: string;
};

const BOOKING_NO_RE = /^AP-\d{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;

/** 형식에 맞는 손님용 예약번호(AP-MMDD-XXXX). 없거나 형식이 아니면 '' */
export function validBookingNo(data: Record<string, unknown>): string {
  const no = typeof data.bookingNo === 'string' ? data.bookingNo.trim() : '';
  return BOOKING_NO_RE.test(no) ? no : '';
}

/**
 * 같은 예약번호를 가진 예약들 중 A열에 그 번호를 쓸 「주인」 — 가장 먼저 만든 문서(같으면 id 순).
 * 나중에 생긴 예약은 절대 앞설 수 없어 주인이 바뀌지 않는다.
 */
export function bookingNoOwner(docs: { id: string; createdMs: number }[]): string {
  const sorted = [...docs].sort((a, b) => a.createdMs - b.createdMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return sorted[0]?.id || '';
}

function statusLabel(status: unknown): string {
  switch (status) {
    case 'pending':
      return '예약';
    case 'pending_in':
      return '입고요청';
    case 'completed_in':
      return '입고';
    case 'request_out':
      return '출고요청';
    case 'completed_out':
      return '출차';
    case 'cancelled':
      return '취소';
    default:
      return typeof status === 'string' ? status : '미확인';
  }
}

function paymentLabel(method: unknown): string {
  switch (method) {
    case 'cash':
      return '현금';
    case 'account':
      return '계좌';
    case 'card':
      return '카드';
    case 'prepaid':
      return '선불';
    case 'paid':
      return '결제완료';
    case 'unpaid':
      return '미결제';
    default:
      return typeof method === 'string' ? method : '-';
  }
}

function formatSchedule(date?: unknown, time?: unknown): string {
  const d = typeof date === 'string' ? date.trim() : '';
  const t = typeof time === 'string' ? time.trim() : '';
  if (!d) return '-';
  return t ? `${d} ${t}` : d;
}

function str(value: unknown, fallback = '-'): string {
  if (value === null || value === undefined) return fallback;
  const s = String(value).trim();
  return s || fallback;
}

/** 시트에 보이는 시각. ISO(세계 시간)는 한국 시간으로 바꾸고, 이미 한국 시각이면 그대로 둔다. */
function formatKstDateTime(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text || text === '-') return '-';
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text)) return text.slice(0, 19);
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return text;
  return new Date(ms + 9 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
}

function firstStr(...values: unknown[]): string {
  for (const value of values) {
    const s = String(value ?? '').trim();
    if (s) return s;
  }
  return '';
}

function resolveCustomerRequest(data: Record<string, unknown>): string {
  return firstStr(data.userRequest, data.customerNotes) || '-';
}

export function buildReservationSheetRow(
  reservationId: string,
  data: Record<string, unknown>,
  extras?: SheetRowExtras
): string[] {
  const source = resolveBookingSource(
    typeof data.createdBy === 'string' ? data.createdBy : null,
    data
  );

  const receiptUrl = buildReceiptUrl({
    id: reservationId,
    receiptToken: typeof data.receiptToken === 'string' ? data.receiptToken : undefined,
    receiptCode: typeof data.receiptCode === 'string' ? data.receiptCode : undefined,
    receiptLinkCode:
      typeof data.receiptLinkCode === 'string' ? data.receiptLinkCode : undefined,
  });

  const visitCount =
    typeof extras?.visitCount === 'number' && Number.isFinite(extras.visitCount)
      ? String(extras.visitCount)
      : '-';

  const row: Record<(typeof SHEET_HEADERS)[number], string> = {
    예약ID: (extras?.bookingNoKey && validBookingNo(data)) || reservationId,
    상태: statusLabel(data.status),
    유입: bookingSourceLabel(source),
    업체ID: str(data.companyId, ''),
    고객명: str(data.userName, ''),
    연락처: formatSheetPhone(data.phone) || str(data.phone, ''),
    차량번호: str(data.carNumber, ''),
    차종: str(data.carModel, ''),
    입차예정: formatSchedule(data.departureDate, data.departureTime),
    출차예정: formatSchedule(data.arrivalDate, data.arrivalTime),
    '출국T': str(data.departureTerminal, '-'),
    '입국T': str(data.arrivalTerminal, '-'),
    출국편: str(firstStr(data.departureFlight, data.entryFlight).toUpperCase(), '-'),
    입국편: str(firstStr(data.arrivalFlight, data.exitFlight).toUpperCase(), '-'),
    출국항공사: str(firstStr(data.departureAirline, data.entryAirline), '-'),
    입국항공사: str(firstStr(data.arrivalAirline, data.exitAirline), '-'),
    여행지: str(data.destination, '-'),
    이용횟수: visitCount,
    금액: String(
      typeof data.totalPrice === 'number' ? data.totalPrice : data.totalPrice || 0
    ),
    결제: paymentLabel(data.paymentMethod),
    '실내/실외': data.isIndoor === false ? '실외' : '실내',
    예약일시: formatKstDateTime(data.createdAt),
    입고일시: formatKstDateTime(data.actualParkingTime),
    출차일시: formatKstDateTime(data.actualExitTime),
    고객요청: resolveCustomerRequest(data),
    관리자메모: str(data.adminMemo, '-'),
    접수증링크: receiptUrl || '-',
    최종동기화: formatKstDateTime(new Date().toISOString()),
    인계: extras?.handoffLabel || '-',
    주차장: extras?.parkingLotLabel || '-',
  };

  return SHEET_HEADERS.map((header) => row[header]);
}

export { SHEET_HEADERS };
