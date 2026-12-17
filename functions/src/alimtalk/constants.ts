/** NHN Cloud @airpickup 템플릿 코드 — 콘솔 등록값과 일치 */
export const ALIMTALK_TEMPLATE_CODES = {
  reserve: 'airpick_reserve',
  remind: 'airpick_remind',
  checkin: 'airpick_checkin',
  checkout: 'airpick_checkout',
  /** 업체 취소·결항·환불된 손님 취소 안내 (에어픽 B2C만) */
  cancel: 'airpick_cancel',
} as const;

export type AlimtalkEventType = keyof typeof ALIMTALK_TEMPLATE_CODES;

/** B2B Hosting 접수증·보관증 (알림톡 접수증 보기) */
export const RECEIPT_PUBLIC_ORIGIN = 'https://airpick-reservation.web.app';

/** 출고 후기·가는 길 — B2C 에어픽.kr */
export const REVIEW_PUBLIC_ORIGIN = 'https://www.에어픽.kr';
export const DIRECTIONS_PUBLIC_ORIGIN = 'https://www.에어픽.kr';

/** 업체 전화를 등록하지 않았을 때만 쓰는 번호 — 에어픽 고객센터 (점검 홈-20, 12/17) */
export const DEFAULT_COMPANY_PHONE = '0507-1328-5746';

export const NHN_ALIMTALK_API_BASE =
  'https://kakaotalk-bizmessage.api.nhncloudservice.com/alimtalk/v2.3';

/** 네이버 클라우드 SENS 알림톡 v2 */
export const NCP_ALIMTALK_API_BASE = 'https://sens.apigw.ntruss.com';
