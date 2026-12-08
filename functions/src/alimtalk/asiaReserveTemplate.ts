/**
 * 아시아주차대행 홈페이지·현장 예약완료 알림톡.
 * NCP 콘솔(@아시아주차대행 / asiareserve, 2026-11-16 검수 완료) 본문과 글자 하나까지 같아야 한다(다르면 3028).
 * 에어픽 B2C 예약은 이 템플릿을 쓰지 않는다.
 */
export const ASIA_RESERVE_TEMPLATE_CODE = 'asiareserve';
export const ASIA_RESERVE_BUTTON_NAME = '접수증 보기';
export const ASIA_CHANNEL_PLUS_FRIEND_ID = '@아시아주차대행';

export const ASIA_RESERVE_TEMPLATE_BODY = `#{고객명} 고객님 차량 예약이 정상 처리 되었습니다.

차종 : #{차종}
차량 번호 : #{차량번호}
여객터미널 : #{출발터미널}
차량 인도 : #{인도일시}
출발 편명 : #{출발편명}
출발항공사 : #{출발항공사}
여객터미널 : #{도착터미널}
도착 : #{도착일시}
도착 편명 : #{도착편명}
도착항공사 : #{도착항공사}
여행지 : #{여행지}
차량 위치 : #{차량위치}
금액 : #{금액}

차량 인도일 30분전에 연락부탁드립니다.

문의전화
010-4786-5243`;
