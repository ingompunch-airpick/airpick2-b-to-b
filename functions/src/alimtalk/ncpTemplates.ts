import type { AlimtalkEventType } from './constants';
import type { AlimtalkTemplateParams } from './types';

/**
 * NCP 콘솔에 등록·검수된 템플릿 본문과 동일해야 함 (한 글자·줄바꿈까지).
 * 변수는 #{이름} 형식 — 발송 전 치환.
 *
 * 본문은 「템플릿 코드」로 고른다. 어떤 코드를 쓸지는 functions/.env 의
 * NCP_ALIMTALK_TEMPLATE_* 값이 정하므로, 새 템플릿으로 바꾸거나 되돌릴 때 .env 한 줄만 바꾸면 된다.
 *
 * 강조 유형이 「기본형」인 템플릿은 title 을 보내지 않는다 (강조표기형만 제목이 있다).
 */
type NcpTemplateBody = { title?: string; body: string };

const RESERVATION3: NcpTemplateBody = {
  // 에어픽_예약완료_강조2 — 강조표기형. 버튼: 접수증 보기 · 가는 길 보기
  title: '[에어픽] 예약 완료',
  body: `#{고객명}님, #{차량번호} 예약이 접수되었습니다.

■ 업체: #{업체명}
■ 입고: #{인도일시}
■ 터미널: #{출발터미널}
■ 입고 방식: #{입고방식}
■ 만남 장소: #{픽업안내}
■ 연락처: #{업체연락처}

※ 공항 도착 30분 전 업체로 꼭 전화 주세요.
※ 결제·취소는 접수증, 지도 길찾기는 「가는 길 보기」에서 확인하세요.`,
};

/**
 * 에어픽_예약완료_결제전 — 2026-12-07 검수 완료. 기본형(제목 없음), 본문 261자.
 * 버튼: 내 예약 보기(/my?r=#{토큰}) · 가는 길(/directions/#{토큰})
 */
const RESERVATION4: NcpTemplateBody = {
  body: `#{고객명}님, #{차량번호} 예약이 접수되었습니다.

■ 업체: #{업체명}
■ 입고: #{인도일시}
■ 터미널: #{출발터미널}
■ 입고 방식: #{입고방식}
■ 만남 장소: #{픽업안내}
■ 연락처: #{업체연락처}

[결제 안내]
■ 요금: #{금액}
■ 결제 방법: #{결제방법}

※ 입금하실 때 입금자명은 예약자 이름으로 해 주세요.
※ 공항 도착 30분 전 업체로 전화 주시면 만남 시간을 맞춰 드려요.
※ 취소·변경은 「내 예약 보기」에서 확인하세요.`,
};

/**
 * 에어픽_예약완료_결제후 — 검수 완료. 기본형(제목 없음).
 * 버튼: 내 예약 보기(/my?r=#{토큰}) · 가는 길(/directions/#{토큰})
 * 2026-12-08 대표 콘솔 캡처와 대조함 (본문·버튼).
 */
const RESERVATION5: NcpTemplateBody = {
  body: `#{고객명}님, #{차량번호} 예약과 결제가 완료되었습니다.

■ 업체: #{업체명}
■ 입고: #{인도일시}
■ 터미널: #{출발터미널}
■ 입고 방식: #{입고방식}
■ 만남 장소: #{픽업안내}
■ 결제: #{결제금액} 결제 완료
■ 연락처: #{업체연락처}

※ 공항 도착 30분 전 업체로 전화 주시면 만남 시간을 맞춰 드려요.
※ 취소·환불은 「내 예약 보기」에서 확인하세요.`,
};

const REMIND: NcpTemplateBody = {
  title: '[에어픽] 내일 입고 안내',
  body: `#{고객명}님, #{차량번호} 예약을 확인해 주세요.

■ 업체: #{업체명}
■ 입고: #{인도일시}
■ 터미널: #{출발터미널}
■ 이용 방법: #{입고방식}
■ 만남 장소: #{픽업안내}
■ 연락처: #{업체연락처}

※ 탑승 터미널을 한 번 더 확인해 주세요.
※ 공항 도착 30분 전 업체로 꼭 전화 주세요.
※ 귀중품은 미리 챙겨 주세요.
※ 길은 「가는 길 보기」에서 지도로 확인하세요.`,
};

/**
 * 에어픽_입고완료 — 2026-12-07 검수 완료. 기본형(제목 없음), 본문 269자.
 * 귀국 때는 알림톡을 따로 보내지 않으므로 귀국 안내까지 이 한 통에 담는다.
 * 버튼: 입고 사진 보기(/my?r=#{토큰})
 */
const CHECKIN1: NcpTemplateBody = {
  body: `#{고객명}님, #{차량번호} 차량이 주차되었어요.

■ 업체: #{업체명}
■ 주차 완료: #{주차일시}
■ 보관: #{보관방식}

[귀국하실 때]
■ 귀국 예정: #{귀국일시}
■ 도착 터미널: #{귀국터미널}
■ 귀국편: #{귀국편}
■ 업체 연락처: #{업체연락처}

※ 공항 도착 후 짐찾으러 가시기 전에 업체로 전화 주세요. 반납 장소와 일정 조율해드립니다.
※ 귀국 일정이 바뀌면 업체에 미리 알려 주세요.

입고 사진과 주차 위치는 아래 버튼에서 확인하실 수 있어요.`,
};

const CHECKOUT1: NcpTemplateBody = {
  title: '[에어픽] 출고 완료',
  body: `[에어픽] #{고객명}님 #{차량번호} 출고가 완료되었습니다.

서비스는 어떠셨나요?
아래 버튼에서 후기를 남겨 주세요.`,
};

const CANCEL1: NcpTemplateBody = {
  title: '[에어픽] 예약 취소 안내',
  body: `#{고객명}님, #{차량번호} 예약이 취소되었습니다.

■ 업체: #{업체명}
■ 입고 예정: #{인도일시}
■ 취소 사유: #{취소사유}
■ 환불: #{환불안내}

※ 카드 환불은 카드사에 따라 반영까지 며칠 걸릴 수 있어요.`,
};

/** 템플릿 코드 → 등록 본문 */
const NCP_TEMPLATES_BY_CODE: Record<string, NcpTemplateBody> = {
  reservation3: RESERVATION3,
  reservation4: RESERVATION4,
  reservation5: RESERVATION5,
  remind: REMIND,
  checkin1: CHECKIN1,
  checkout1: CHECKOUT1,
  cancel1: CANCEL1,
};

/** 표에 없는 코드를 .env 에 넣었을 때 — 예전처럼 이벤트 기본 본문 */
const NCP_TEMPLATE_BY_EVENT: Record<AlimtalkEventType, NcpTemplateBody> = {
  reserve: RESERVATION3,
  remind: REMIND,
  checkin: CHECKIN1,
  checkout: CHECKOUT1,
  cancel: CANCEL1,
};

/** 이 코드가 결제 전 예약 완료(reservation4) 꼴인지 — 변수·버튼이 reservation3 과 다르다 */
export function isReservation4Code(templateCode: string): boolean {
  return templateCode.trim() === 'reservation4';
}

/** 결제 후 예약 완료(reservation5) — 버튼은 reservation4 와 같은 꼴, 변수 #{결제금액} */
export function isReservation5Code(templateCode: string): boolean {
  return templateCode.trim() === 'reservation5';
}

/** 템플릿 본문에 들어 있는 #{변수} 이름들 (점검·테스트용) */
export function templateVariableNames(templateCode: string): string[] {
  const t = NCP_TEMPLATES_BY_CODE[templateCode.trim()];
  if (!t) return [];
  return Array.from(new Set(Array.from(t.body.matchAll(/#\{([^}]+)\}/g), (m) => m[1])));
}

/** `#{변수}` 치환 — 값이 없는 변수는 그대로 남겨 발송 시 불일치로 드러나게 둔다 */
export function renderTemplateBody(
  body: string,
  params: AlimtalkTemplateParams
): string {
  let content = body;
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    content = content.split(`#{${key}}`).join(String(value));
  }
  return content;
}

export function renderNcpTemplateContent(
  templateCode: string,
  eventType: AlimtalkEventType | null,
  params: AlimtalkTemplateParams
): { title?: string; content: string } | null {
  const template =
    NCP_TEMPLATES_BY_CODE[templateCode.trim()] || (eventType ? NCP_TEMPLATE_BY_EVENT[eventType] : undefined);
  if (!template) return null;
  return {
    ...(template.title ? { title: template.title } : {}),
    content: renderTemplateBody(template.body, params),
  };
}
