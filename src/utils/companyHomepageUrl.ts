import type { Company } from '../types';

/**
 * 업체 홈페이지 주소 — /h/ 예약 화면의 「업체 홈으로」 버튼용 (점검 홈-9, 2026-12-17).
 * 업체 홈페이지 관리 화면에 저장한 도메인이 먼저, 없으면 템플릿 코드에 등록된 도메인
 * (airpick-partner-homepage functions/index.js HOSTS·CANONICAL 과 같게).
 * 둘 다 없으면 빈 값 — 버튼을 숨긴다.
 */
const CODE_HOMEPAGES: Record<string, string> = {
  gayu: 'https://gayouparking.com',
  hi: 'https://hiairparking.com',
  season: 'https://valetseason.com',
  wawa: 'https://wawavalet.com',
  asia: 'https://asiavalet.com',
};

function bareHost(raw: unknown): string {
  const text = String(raw ?? '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./i, '')
    .toLowerCase();
  return /^[a-z0-9.-]+\.[a-z0-9-]{2,}$/.test(text) ? text : '';
}

export function companyHomepageUrl(company: Pick<Company, 'id' | 'partnerHomepage'> | null | undefined): string {
  if (!company) return '';
  const config = (company.partnerHomepage?.config ?? {}) as Record<string, unknown>;
  const domains = Array.isArray(config.domains) ? config.domains : [];
  const legacy = Array.isArray(config.customDomains) ? config.customDomains : [];
  const first = bareHost(domains[0] ?? legacy[0]);
  if (first) {
    const www = Array.isArray(config.domainWww) && config.domainWww.some((d) => bareHost(d) === first);
    return `https://${www ? 'www.' : ''}${first}`;
  }
  return CODE_HOMEPAGES[String(company.id || '').trim().toLowerCase()] ?? '';
}

/** 손님이 바로 그 업체 홈페이지에서 왔는지 — 그렇다면 뒤로 가기(스크롤 위치 유지) */
export function cameFromHomepage(referrer: string | null, homepageUrl: string): boolean {
  if (!referrer || !homepageUrl) return false;
  try {
    return bareHost(new URL(referrer).hostname) === bareHost(new URL(homepageUrl).hostname);
  } catch {
    return false;
  }
}
