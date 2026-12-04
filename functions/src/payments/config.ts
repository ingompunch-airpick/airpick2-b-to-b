import { defineSecret, defineString } from 'firebase-functions/params';

/**
 * 실결제 설정.
 * PAYMENT_MODE: off(결제 없음, 지금처럼 현장 결제) / test(손님이 결제를 고르고 테스트 업체일 때만) / live(에어픽 사이트 예약 전부 결제)
 */
export const paymentModeParam = defineString('PAYMENT_MODE', { default: 'off' });
/** 포트원 상점 ID (공개값) — 결제 조회 결과가 우리 상점 것인지 확인 */
export const portoneStoreIdParam = defineString('PORTONE_STORE_ID', { default: '' });
/** 포트원 V2 API 시크릿 — 대표가 secrets:set 으로 직접 넣는다 */
export const portoneApiSecret = defineSecret('PORTONE_API_SECRET');
/** 포트원 웹훅 시크릿 */
export const portoneWebhookSecret = defineSecret('PORTONE_WEBHOOK_SECRET');

/**
 * 결제 대기 — 지나면 자동 취소.
 * 대표 결정: 2026-11-27 15분 → 2026-12-04 30분 (지금은 만차가 없어 넉넉히. 연말·설에 마감이 생기면 15분으로 줄인다)
 */
export const PAYMENT_HOLD_MINUTES = 30;
/** 환불: 맡기는 시간 기준 (B2C APP_CONFIG.refund 와 같게) */
export const FULL_REFUND_HOURS = 24;
export const LATE_REFUND_RATIO = 0.5;
/** test 모드에서 결제를 받는 업체 */
export const PAYMENT_TEST_COMPANY_IDS = ['demo'];

export const B2C_SOURCE = 'airpick-b2c';

export type PaymentMode = 'off' | 'test' | 'live';

export function currentPaymentMode(): PaymentMode {
  const v = String(paymentModeParam.value() || '').trim().toLowerCase();
  return v === 'live' || v === 'test' ? v : 'off';
}

/**
 * 결제 채널(포트원 TEST/LIVE)이 지금 모드와 다른지.
 * live 인데 테스트 채널로 결제됐으면 돈이 안 들어왔는데 예약이 확정되고,
 * test 인데 실연동 채널이면 진짜 돈이 빠진다 — 둘 다 확정하지 않고 취소한다.
 * 채널 정보가 없으면 판단하지 않는다.
 */
export function paymentChannelMismatch(mode: PaymentMode, channelType?: string | null): boolean {
  const t = String(channelType || '').trim().toUpperCase();
  if (!t) return false;
  if (mode === 'live') return t !== 'LIVE';
  if (mode === 'test') return t !== 'TEST';
  return false;
}

/**
 * 이 예약이 온라인 결제 대상인지. 생성 트리거·결제 준비가 같은 답을 내야 한다.
 */
export function isPaymentRequired(data: FirebaseFirestore.DocumentData | undefined): boolean {
  if (!data) return false;
  if (String(data.createdBy || '') !== B2C_SOURCE) return false;
  const mode = currentPaymentMode();
  // live 에서도 결제를 고른 화면(paymentRequested)만 결제 대기로 잡는다.
  // 서비스워커가 옛 화면(결제 단계 없음)을 한 번 더 띄운 손님은 결제를 고를 수 없는데,
  // 그 예약까지 결제 대기로 잡으면 알림이 막힌 채 결제 대기 시간이 지나면 조용히 취소된다.
  // 옛 화면이 다 바뀐 뒤(2주쯤) 결제 없는 접수를 막을지는 따로 정한다.
  if (mode === 'live') return data.paymentRequested === true;
  if (mode === 'test') {
    return (
      data.paymentRequested === true &&
      PAYMENT_TEST_COMPANY_IDS.includes(String(data.companyId || '').trim())
    );
  }
  return false;
}

/** 결제 대기 중(아직 돈이 안 들어옴) — 알림톡·업체 알림 보류 */
export function isAwaitingPayment(data: FirebaseFirestore.DocumentData | undefined): boolean {
  if (!data) return false;
  const status = (data.payment as { status?: string } | undefined)?.status;
  if (status === 'awaiting') return true;
  // 생성 직후 트리거가 payment 를 붙이기 전
  return !data.payment && isPaymentRequired(data);
}
