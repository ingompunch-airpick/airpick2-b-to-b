import type { AlimtalkEvent, Reservation } from '../types';

/** 알림톡 종류 — 보내는 순서대로 */
export const ALIMTALK_EVENT_LABEL: Record<AlimtalkEvent, string> = {
  reserve: '예약 확정',
  remind: '리마인드',
  checkin: '주차 완료',
  checkout: '출고·후기',
  cancel: '취소',
};

const EVENT_ORDER: AlimtalkEvent[] = ['reserve', 'remind', 'checkin', 'checkout', 'cancel'];

const ERROR_LABEL: Record<string, string> = {
  'button link empty': '버튼 링크 없음',
  'partner template requires company channel': '업체 카카오 채널 미설정',
  'send failed': '발송 실패',
};

export function alimtalkErrorLabel(raw?: string): string {
  const t = String(raw || '').trim();
  if (!t) return '';
  return ERROR_LABEL[t] || t;
}

export type AlimtalkEntry = {
  event: AlimtalkEvent;
  label: string;
  ok: boolean;
  at: string;
  error: string;
};

/** 예약 한 건에 기록된 알림톡 (보낸 것·실패한 것만) */
export function alimtalkEntries(res: Pick<Reservation, 'alimtalkSent'>): AlimtalkEntry[] {
  const sent = res.alimtalkSent || {};
  const out: AlimtalkEntry[] = [];
  for (const event of EVENT_ORDER) {
    const rec = sent[event];
    if (!rec || (!rec.sentAt && !rec.error)) continue;
    out.push({
      event,
      label: ALIMTALK_EVENT_LABEL[event],
      ok: !rec.error,
      at: rec.sentAt || rec.claimAt || '',
      error: alimtalkErrorLabel(rec.error),
    });
  }
  return out;
}

/** KST 「12/02 10:31」 */
export function alimtalkTimeLabel(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const k = new Date(t + 9 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(k.getUTCMonth() + 1)}/${p(k.getUTCDate())} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`;
}

/** 최근 실패 목록 + 같은 기간 보낸 건수 */
export function recentAlimtalkSummary(
  reservations: Reservation[],
  sinceIso: string
): { sentCount: number; failures: Array<{ reservation: Reservation; entry: AlimtalkEntry }> } {
  let sentCount = 0;
  const failures: Array<{ reservation: Reservation; entry: AlimtalkEntry }> = [];
  for (const r of reservations) {
    for (const entry of alimtalkEntries(r)) {
      if (!entry.at || entry.at < sinceIso) continue;
      if (entry.ok) sentCount += 1;
      else failures.push({ reservation: r, entry });
    }
  }
  failures.sort((a, b) => (a.entry.at < b.entry.at ? 1 : -1));
  return { sentCount, failures };
}
