/**
 * 업체 입금 안내 — companies/{companyId}/paymentInfo/deposit
 * 결제 오픈 전 에어픽 예약 완료 알림톡(reservation4) 「결제 방법」 변수의 원본.
 * Firestore Rules(paymentInfo)와 필드·길이를 같이 맞출 것.
 */
export const DEPOSIT_INFO_DOC_ID = 'deposit';

export type DepositMethod = 'account' | 'onsite';

export interface DepositInfo {
  method: DepositMethod;
  bankName: string;
  accountNumber: string;
  accountHolder: string;
  /** 본사가 확인한 계좌만 손님에게 나간다. 업체가 저장하면 늘 false */
  verified: boolean;
  updatedBy: 'hq' | 'partner';
  updatedAt?: unknown;
}

/** 숫자와 하이픈만, 하이픈 연속·앞뒤 하이픈 정리 */
export function normalizeAccountNumber(raw: string): string {
  return String(raw || '')
    .replace(/[^\d-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 저장 전 확인 — 문제 없으면 null */
export function depositInfoError(info: Pick<DepositInfo, 'method' | 'bankName' | 'accountNumber' | 'accountHolder'>): string | null {
  if (info.method === 'onsite') return null;
  if (!info.bankName.trim()) return '은행을 입력해 주세요.';
  if (info.bankName.trim().length > 20) return '은행 이름이 너무 길어요.';
  const digits = info.accountNumber.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 20) return '계좌번호를 다시 확인해 주세요. (숫자 8~20자리)';
  if (!info.accountHolder.trim()) return '예금주를 입력해 주세요.';
  if (info.accountHolder.trim().length > 30) return '예금주 이름이 너무 길어요.';
  return null;
}

/** 알림톡 「결제 방법」 문구 — 승인 뒤 서버(functions)도 같은 규칙으로 만든다 */
export function depositGuideText(info: DepositInfo | null | undefined): string {
  // 현장 결제는 돈이 계좌로 가지 않아 본사 확인 없이 바로 쓴다
  if (info?.method === 'onsite') return '차 맡길 때 현장에서 결제';
  if (!info || !info.verified) return '업체가 예약 확인 후 입금 방법 안내';
  return `${info.bankName} ${info.accountNumber} (예금주 ${info.accountHolder}) 입금`;
}
