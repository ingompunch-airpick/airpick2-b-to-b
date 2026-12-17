import type { CancelledBy } from '../types';

/** B2B 에서 업체·본사가 취소할 때 고르는 항목 (손님 앱 직접 취소·결제 초과는 서버가 따로 남김) */
export const STAFF_CANCEL_CHOICES: {
  by: Extract<CancelledBy, 'customer_request' | 'partner' | 'void'>;
  label: string;
  hint: string;
}[] = [
  { by: 'customer_request', label: '손님 요청', hint: '손님이 전화·문자로 부탁함 · 결제했으면 손님 취소와 같은 환불 (누른 시각이 맡기기 24시간 전이면 전액, 그 뒤 50%) · 운영 점수 취소에 들어가요' },
  { by: 'partner', label: '업체 사정', hint: '자리 부족·기사 부족 등 업체 사정 · 결제했으면 전액 환불 · 운영 점수 취소와 최소 기준에 들어가요' },
  { by: 'void', label: '테스트·잘못 등록', hint: '실제 예약이 아님 · 에어픽 예약이면 운영 점수 취소에 들어가요' },
];

export function cancelledByLabel(by: string | undefined | null): string | null {
  switch (by) {
    case 'customer':
      return '손님 직접 취소';
    case 'customer_request':
      return '손님 요청';
    case 'partner':
      return '업체 사정';
    case 'flight_cancelled':
      // 예전 예약에 남은 값 — 12/17부터 고를 수 없다 (결항도 일반 기준)
      return '출국편 결항';
    case 'void':
      return '테스트·잘못 등록';
    case 'payment_timeout':
    case 'payment_late_full':
      return '결제 시간 초과';
    default:
      return null;
  }
}
