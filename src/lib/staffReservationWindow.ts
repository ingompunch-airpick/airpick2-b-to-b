import { auth } from '../firebase';
import { RESERVATION_CREATED_BY } from '../utils/bookingSource';

/**
 * 직원 현장·전화 접수(ST-)와 예약 바꾸기를 서버 「예약 만들기 창구」로 보낸다 (2026-12-16).
 *
 * - 서버가 요금 계산 → 마감·자리 확인 → 저장을 한 번에 한다. 마감·만차면 이유를 돌려주고, 직원이 확인하면 기록을 남기고 받는다.
 * - 창구가 꺼져 있거나(ops/bookingWindow.enabled=false), 아직 배포 전이거나, 인터넷이 끊겼으면 null → 화면은 예전 길(직접 저장)로 간다.
 *   예전 길도 같은 예약 ID 를 쓰므로, 답만 못 받고 서버에 저장된 경우에도 예약이 두 건이 되지 않는다.
 */

/** 되돌리기 스위치(화면 쪽). 서버 쪽은 ops/bookingWindow.enabled */
const USE_BOOKING_WINDOW = true;
/** 폰 앱(Capacitor)에서도 같은 주소로 부르도록 함수 주소를 직접 쓴다 (다른 API 와 같게) */
const WINDOW_URL = 'https://asia-northeast3-airpick-reservation.cloudfunctions.net/createReservation';

export const BLOCK_MESSAGES: Record<string, string> = {
  closed: '업체 설정상 이 일정은 예약을 받지 않아요(마감·당일 막기·몇 시간 전 마감·일정 막기).',
  parking_full: '그 기간 주차 자리가 다 찼어요.',
  hour_full: '그 시간대 접수 한도가 다 찼어요.',
  day_full: '그날 접수 한도가 다 찼어요.',
};

/** 서버가 걸린 이유 → 직원이 확인하면 보낼 이유 (서버 BLOCK_COVERED_BY 와 짝) */
export const BLOCK_TO_OVERRIDE: Record<string, string> = {
  closed: 'policy_closed',
  parking_full: 'capacity_full',
  hour_full: 'capacity_full',
  day_full: 'capacity_full',
};

/** 마감·자리 때문에 서버가 받지 않음 — 화면이 직원에게 물어보고 다시 보낸다 */
export class StaffWindowBlockedError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(BLOCK_MESSAGES[code] || '예약을 받을 수 없는 일정이에요.');
    this.name = 'StaffWindowBlockedError';
    this.code = code;
  }
}

/** 화면 자동 계산 금액과 서버 금액이 다름 — 저장하지 않았다 */
export class StaffWindowPriceChangedError extends Error {
  readonly totalPrice: number;
  constructor(totalPrice: number) {
    super(`서버 계산 금액은 ${totalPrice.toLocaleString('ko-KR')}원이에요.`);
    this.name = 'StaffWindowPriceChangedError';
    this.totalPrice = totalPrice;
  }
}

export type StaffWindowOptions = {
  operator: string;
  manualPrice: number | null;
  overrideReasons: string[];
  scheduleBlockOverride: boolean;
  reservationId?: string;
  /** 예약 바꾸기: 직원이 금액을 자동 계산으로 둠 (예전 수동 금액이었어도 다시 계산) */
  autoPrice?: boolean;
};

function newRequestId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 보내고 답 받기. 예전 길로 가야 하면(꺼짐·배포 전·인터넷 끊김) null */
async function post(body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> } | null> {
  if (!USE_BOOKING_WINDOW) return null;
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return null;

  let res: Response | null = null;
  for (let attempt = 0; attempt < 2 && !res; attempt++) {
    const token = await user.getIdToken();
    try {
      res = await fetch(WINDOW_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
    } catch {
      if (attempt === 1) return null; // 인터넷이 끊김 — 예전 길(폰에 먼저 저장했다가 올리기)로
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
  if (!res) return null;
  let json: Record<string, unknown> = {};
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    json = {};
  }
  const error = String(json.error ?? '');
  if (error === 'window_off' || (res.status === 404 && !error)) return null;
  return { status: res.status, json };
}

function throwFor(json: Record<string, unknown>): never {
  const error = String(json.error ?? '');
  if (error in BLOCK_MESSAGES) throw new StaffWindowBlockedError(error);
  if (error === 'price_changed') throw new StaffWindowPriceChangedError(Number(json.totalPrice) || 0);
  if (error === 'not_staff') throw new Error('이 업체 직원 로그인이 아니라 저장할 수 없어요. 다시 로그인해 주세요.');
  if (error === 'bad_order') throw new Error('출고 시각이 입고 시각보다 뒤여야 해요.');
  if (error === 'bad_phone') throw new Error('연락처를 다시 확인해 주세요.');
  if (error === 'cancelled') throw new Error('취소된 예약은 일정을 바꿀 수 없어요.');
  if (error === 'reservation_not_found') throw new Error('예약을 찾지 못했어요. 새로고침 후 다시 해 주세요.');
  if (error === 'id_taken') throw new Error('같은 접수가 이미 저장됐어요. 타임라인에서 확인해 주세요.');
  throw new Error('저장하지 못했어요. 잠시 후 다시 해 주세요.');
}

export type StaffIntakeFields = {
  companyId: string;
  userName: string;
  phone: string;
  carModel: string;
  carNumber: string;
  departureDate: string;
  departureTime: string;
  departureTerminal: string;
  arrivalDate: string;
  arrivalTime: string;
  arrivalTerminal: string;
  isIndoor: boolean;
  departureAirline: string;
  departureFlight: string;
  arrivalAirline: string;
  arrivalFlight: string;
  destination: string;
  customerNotes: string;
  reservationPassword: string;
  handoffType: string | null;
};

export type StaffIntakeResult = { id: string; bookingNo: string; totalPrice: number; receiptToken: string };

/** 직원 현장·전화 접수를 창구로. 같은 접수를 다시 보내도(같은 requestKey) 예약은 하나 */
export async function submitStaffIntakeThroughWindow(
  fields: StaffIntakeFields,
  options: StaffWindowOptions,
  expectedTotal: number,
  requestId: string = newRequestId()
): Promise<StaffIntakeResult | null> {
  const reservation: Record<string, unknown> = { ...fields };
  if (!fields.handoffType) delete reservation.handoffType;
  const reply = await post({
    channel: RESERVATION_CREATED_BY.B2B,
    requestId,
    expectedTotal,
    reservation,
    staff: options,
  });
  if (!reply) return null;
  const { status, json } = reply;
  if (status >= 200 && status < 300 && typeof json.id === 'string' && typeof json.bookingNo === 'string') {
    return {
      id: json.id,
      bookingNo: json.bookingNo,
      totalPrice: Number(json.totalPrice) || 0,
      receiptToken: typeof json.receiptToken === 'string' ? json.receiptToken : '',
    };
  }
  throwFor(json);
}

export { newRequestId as newStaffRequestId };

export type ScheduleChanges = Partial<{
  departureDate: string;
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  isIndoor: boolean;
  departureTerminal: string;
  arrivalTerminal: string;
}>;

export type ChangeResult = { id: string; totalPrice: number; priceKept: boolean };

/** 예약 바꾸기(일정·연장·실내외·터미널)를 창구로 */
export async function changeScheduleThroughWindow(
  reservationId: string,
  changes: ScheduleChanges,
  options: StaffWindowOptions
): Promise<ChangeResult | null> {
  const reply = await post({ action: 'change', reservationId, changes, staff: options });
  if (!reply) return null;
  const { status, json } = reply;
  if (status >= 200 && status < 300 && typeof json.id === 'string') {
    return {
      id: json.id,
      totalPrice: Number(json.totalPrice) || 0,
      priceKept: json.priceKept === true,
    };
  }
  throwFor(json);
}
