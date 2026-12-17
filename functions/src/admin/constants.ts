/** firestore.rules `isPlatformAdmin()` · 프론트 PLATFORM_ADMIN_EMAILS 와 동일 유지 */
export const PLATFORM_ADMIN_EMAILS = [
  'drive5746@gmail.com',
  'ingompunch@gmail.com',
] as const;

/** 로그인 토큰에서 본사 판단에 쓰는 칸 */
export type PlatformAdminTokenLike = {
  email?: unknown;
  email_verified?: unknown;
  firebase?: { sign_in_provider?: unknown };
};

/**
 * 본사 계정인가 — 두 주소 중 하나이고, 이메일 인증을 마친 계정만 (점검 서-8, 12/17 대표 결정).
 * firestore.rules · storage.rules 의 isPlatformAdmin() 과 같은 조건.
 */
export function isPlatformAdminClaims(token: PlatformAdminTokenLike | null | undefined): boolean {
  if (!token) return false;
  if (String(token.firebase?.sign_in_provider || '') === 'anonymous') return false;
  const email = typeof token.email === 'string' ? token.email.trim().toLowerCase() : '';
  if (!email || !(PLATFORM_ADMIN_EMAILS as readonly string[]).includes(email)) return false;
  return token.email_verified === true;
}

export const COMPANY_ID_RE = /^[a-z0-9_]{1,64}$/;

/** 삭제 금지 — 플랫폼 본사 문서 */
export const PROTECTED_COMPANY_IDS = ['airpick'] as const;

/** 클라이언트가 Callable update로 보낼 수 있는 companies 필드 */
export const ALLOWED_COMPANY_PATCH_KEYS = [
  'name',
  'phone',
  'representative',
  'password',
  'settlementMemo',
  'status',
  'isOperatorPrimary',
  'parentCompanyId',
  'airport',
  'facilityType',
  'is_indoor',
  'supports_indoor',
  'supports_outdoor',
  'features',
  'image_url',
  'image_urls',
  'indoorParkingAddress',
  'outdoorParkingAddress',
  'indoorParkingLat',
  'indoorParkingLng',
  'outdoorParkingLat',
  'outdoorParkingLng',
  'parkingLots',
  'verificationDocuments',
  /** 통신판매 신원정보 (상호·사업자등록번호·대표·사업장 주소·이메일·통신판매업 신고번호) — 예약 전 손님에게 표시 */
  'businessRegistration',
  'insurance',
  'hasInsurance',
  'insuranceProvider',
  'insuranceLimit',
  'sharesInsurance',
  'sharesParkingLocation',
  'sharesPhotos',
  'parkingDistances',
  'parkingDistancesIndoor',
  'parkingDistancesOutdoor',
  'pickupLocation',
  /** 입점업체 마케팅 홈 설정 (airpick-partner-homepage) */
  'partnerHomepage',
  /** 홈 방문 측정 항목. 업체마다 다르게 둔다. */
  'homepageVisitChannels',
  /** 업체 홈 예약(/h/) GTM 컨테이너 ID */
  'gtmId',
  /** 에어픽 B2C 수수료율 (0~1). 홈·현장 제외 */
  'commissionRate',
  /** invoice | withhold */
  'commissionMode',
  /** 본사 업체 목록·선택 드롭다운 순서 */
  'hqListOrder',
  /** 업체별 알림톡 채널·템플릿 */
  'alimtalk',
  /** 손님 앱 노출 승인. 본사만 */
  'listingApproved',
  /** 업체 서비스 기준표 (입점 계약 링크에서 업체가 작성, 담당자 칸 제외) */
  'serviceStandard',
] as const;

/** 신규 생성 시 추가로 허용 (요금·운영 기본값 등) */
export const ALLOWED_COMPANY_CREATE_EXTRA_KEYS = [
  'id',
  'base_price',
  'extra_day_price',
  'base_days',
  'rating',
  'reviews_count',
  'terminals',
  'isOpen',
  'outdoorBasePrice',
  'outdoorBaseDays',
  'outdoorExtraPrice',
  'indoorBasePrice',
  'indoorBaseDays',
  'indoorExtraPrice',
  'surchargeStartTime',
  'surchargeEndTime',
  'surchargePrice',
  't2Surcharge',
  'peakStartTime',
  'peakEndTime',
  'peakSurcharge',
  'blockedDates',
] as const;
