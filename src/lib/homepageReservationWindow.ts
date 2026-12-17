import { auth } from '../firebase';
import { RESERVATION_CREATED_BY } from '../utils/bookingSource';

/**
 * 업체 홈페이지(/h/업체) 예약을 서버 「예약 만들기 창구」로 보낸다 (2026-12-16).
 * 손님 사이트(airpick-b2c src/lib/reservations.ts submitThroughWindow)와 같은 방식이다.
 *
 * - 서버가 요금 계산 → 마감·자리 확인 → 예약번호(HP-) → 저장을 한 번에 한다.
 * - 창구가 꺼져 있거나(ops/bookingWindow.enabled=false) 아직 배포 전이면 null → 화면은 예전 길(직접 저장)로 간다.
 */

/** 되돌리기 스위치(화면 쪽). 서버 쪽은 ops/bookingWindow.enabled */
const USE_BOOKING_WINDOW = true;
const CREATE_API_PATH = '/api/reservation-create';

export type HomepageWindowResult = {
  id: string;
  bookingNo: string;
  totalPrice: number;
  receiptToken: string;
};

/** 마감·자리 때문에 받지 않음 */
export class HomepageSoldOutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HomepageSoldOutError';
  }
}

/** 화면 금액과 서버 금액이 다름 — 저장하지 않았다. 화면은 새 금액을 보여 주고 한 번 더 누르게 한다 */
export class HomepagePriceChangedError extends Error {
  readonly totalPrice: number;
  constructor(totalPrice: number) {
    super(
      `요금이 ${totalPrice.toLocaleString('ko-KR')}원으로 확인됐어요. 예약은 아직 안 됐어요. 이 금액으로 예약하려면 「예약하기」를 한 번 더 눌러 주세요.`
    );
    this.name = 'HomepagePriceChangedError';
    this.totalPrice = totalPrice;
  }
}

const SOLD_OUT_MESSAGES: Record<string, string> = {
  closed: '이 날짜는 업체가 예약을 받지 않아요.',
  suspended: '이 업체는 지금 예약을 받지 않아요.',
  parking_full: '방금 주차 자리가 다 찼어요.',
  hour_full: '방금 그 시간대 접수가 다 찼어요.',
  day_full: '방금 그날 접수가 다 찼어요.',
};

export type HomepageWindowFields = {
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
  handoffType: string | null;
};

let lastRequest: { key: string; id: string; at: number } | null = null;

function newRequestId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 창구로 예약 보내기. 예전 길로 가야 하면 null.
 * 인터넷이 끊겨 답을 못 받으면 같은 요청 번호로 한 번 더 보낸다 — 서버가 예약을 하나만 만든다.
 */
export async function submitHomepageThroughWindow(
  fields: HomepageWindowFields,
  acquisition: Record<string, string>,
  expectedTotal: number
): Promise<HomepageWindowResult | null> {
  if (!USE_BOOKING_WINDOW) return null;

  const reservation: Record<string, unknown> = { ...fields, acquisition };
  if (!fields.handoffType) delete reservation.handoffType;

  // 같은 내용을 10분 안에 다시 누르면 같은 요청 번호 — 앞 요청이 저장됐는데 답만 못 받았어도 예약이 두 건 되지 않는다
  const sameKey = JSON.stringify({ reservation, expectedTotal });
  const now = Date.now();
  if (!lastRequest || lastRequest.key !== sameKey || now - lastRequest.at > 10 * 60 * 1000) {
    lastRequest = { key: sameKey, id: newRequestId(), at: now };
  }
  const body = JSON.stringify({
    channel: RESERVATION_CREATED_BY.HOMEPAGE,
    requestId: lastRequest.id,
    expectedTotal,
    reservation,
  });

  let res: Response | null = null;
  for (let attempt = 0; attempt < 2 && !res; attempt++) {
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('접속이 잠깐 끊겼어요. 다시 눌러 주세요.');
    try {
      res = await fetch(CREATE_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
      });
    } catch {
      if (attempt === 1) {
        throw new Error(
          '인터넷 연결이 불안정해요. 예약이 이미 됐을 수 있으니 업체에 먼저 확인하고, 안 됐으면 다시 눌러 주세요.'
        );
      }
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
  if (res.ok && typeof json.id === 'string' && typeof json.bookingNo === 'string') {
    return {
      id: json.id,
      bookingNo: json.bookingNo,
      totalPrice: Number(json.totalPrice) || expectedTotal,
      receiptToken: typeof json.receiptToken === 'string' ? json.receiptToken : '',
    };
  }
  const error = String(json.error ?? '');
  // 창구가 꺼져 있거나 아직 배포 전(주소 없음)이면 예전 길로
  if (error === 'window_off' || (res.status === 404 && !error)) return null;
  if (error in SOLD_OUT_MESSAGES) throw new HomepageSoldOutError(SOLD_OUT_MESSAGES[error]);
  if (error === 'price_changed') throw new HomepagePriceChangedError(Number(json.totalPrice) || 0);
  if (error === 'bad_order') throw new Error('귀국 시각이 출국 시각보다 뒤여야 해요.');
  if (error === 'bad_phone') throw new Error('연락처를 다시 확인해 주세요.');
  if (error === 'login_required') throw new Error('접속이 잠깐 끊겼어요. 다시 눌러 주세요.');
  // 예약 상한 (서버 bookingRateLimit.ts)
  if (error === 'too_many') throw new Error('짧은 시간에 예약이 여러 번 들어와 잠시 막았어요. 1시간 뒤 다시 시도하거나 고객센터(0507-1328-5746)로 연락해 주세요.');
  throw new Error('예약 저장에 실패했습니다. 잠시 후 다시 시도해 주세요.');
}
