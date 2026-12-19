import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Gauge,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type { Company, Reservation } from '../types';
import {
  fetchCompanyScore,
  fetchScoreAdjustments,
  fetchScoreMonth,
  kstMonth,
  monthLabel,
  nextMonth,
  recomputeScoreMonth,
  saveScoreAdjustment,
  fetchExposureState,
  saveExposureOverride,
  EXPOSURE_OVERRIDE_MAX,
  type ExposureState,
  type OpsCompanyScore,
  type OpsScoreAdjustment,
  type OpsMiss,
  type OpsMissKind,
  type OpsMonthSummary,
  OPS_SCORE_START_MONTH,
} from '../lib/opsScore';
import { resolveOperatorCompanyIds } from '../utils/operatorHierarchy';
import { isWawaCompany } from '../utils/pricing';
import { isDemoCompanyId } from '../utils/hqPartnerBoard';
import { appConfirm } from './AppDialogHost';

function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

const MISS_LABEL: Record<OpsMissKind, string> = {
  photo: '입고 사진',
  parking: '주차 위치',
  speed: '입고 처리 속도',
  checkout: '출고 처리',
  cancel: '취소',
  review: '손님 후기',
};

const MISS_ORDER: OpsMissKind[] = ['checkout', 'cancel', 'photo', 'parking', 'speed', 'review'];

function pct(ok: number, total: number): string {
  return total > 0 ? `${Math.round((ok / total) * 100)}%` : '—';
}

function pts(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function manwon(won: number): string {
  if (!won) return '0원';
  if (won < 10000) return `${won.toLocaleString()}원`;
  return `${Math.round(won / 10000).toLocaleString()}만원`;
}

function shortYmd(ymd: string): string {
  return ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : '';
}

function computedLabel(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const k = new Date(ms + 9 * 60 * 60 * 1000).toISOString();
  return `${Number(k.slice(5, 7))}월 ${Number(k.slice(8, 10))}일 ${k.slice(11, 16)}`;
}

function weightLabel(weight: number): string {
  if (weight >= 5) return '맨 위에 가장 자주';
  if (weight >= 3) return '맨 위에 자주';
  if (weight === 2) return '맨 위에 조금 더 자주';
  if (weight === 1) return '돌아가며 보통';
  return '아래쪽 고정';
}

/** 그달 에어픽 예약도 앱 거래도 없음 — 점수를 보여 주지 않는다 */
function hasNoRecord(s: { airpickIntakes: number; volumeAmount?: number; items?: OpsCompanyScore['items'] }): boolean {
  const amount = s.items?.volume?.amount ?? s.volumeAmount ?? 0;
  return s.airpickIntakes === 0 && amount === 0;
}

function statusHeadline(s: OpsCompanyScore): string {
  if (hasNoRecord(s)) return '이달 에어픽 예약 기록 없음';
  if (s.status === 'below') return '기준 미달';
  if (s.status === 'few') return '순위 없음 · 에어픽 입고 5건 미만';
  const prefix = s.final ? `${monthLabel(s.month)} ` : '지금까지 ';
  const by = s.rankBy === 'volume' ? '거래액 ' : '';
  return `${prefix}${by}${s.rank}등 / ${s.rankedCount}곳`;
}

function MinimumRow({ ok, label, value }: { ok: boolean | null; label: string; value: string }) {
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <span className="flex items-center gap-2 text-[14px] text-zinc-200">
        {ok == null ? (
          <span className="w-4 h-4 rounded-full border border-zinc-600 shrink-0" />
        ) : ok ? (
          <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
        ) : (
          <XCircle size={16} className="text-rose-400 shrink-0" />
        )}
        {label}
      </span>
      <span className={cn('text-[13px] font-bold text-right', ok === false ? 'text-rose-300' : 'text-zinc-400')}>
        {value}
      </span>
    </li>
  );
}

export function ScoreDetail({
  score,
  reservationsById,
  onOpenReservation,
}: {
  score: OpsCompanyScore;
  reservationsById: Map<string, Reservation>;
  onOpenReservation?: (res: Reservation) => void;
}) {
  const { items, minimum } = score;
  const ratioPct = Math.round(minimum.ratio * 100);
  const ratioChecked = score.status !== 'few';
  const missesByKind = useMemo(() => {
    const map = new Map<OpsMissKind, OpsMiss[]>();
    for (const m of score.misses || []) {
      const list = map.get(m.kind);
      if (list) list.push(m);
      else map.set(m.kind, [m]);
    }
    return MISS_ORDER.filter((k) => map.has(k)).map((k) => [k, map.get(k)!] as const);
  }, [score.misses]);

  const revisit = items.revisit;
  const rows: Array<{ label: string; detail: string; points: number; max: number | null }> = [
    ...(revisit
      ? [
          {
            label: '에어픽 재방문',
            detail: revisit.applied
              ? `${revisit.returning}/${revisit.total}건 에어픽으로 다시 온 손님 (20%면 만점)`
              : `${revisit.returning}/${revisit.total}건 에어픽으로 다시 온 손님 · 2027년 3월부터 반영(지금은 만점)`,
            points: revisit.points,
            max: revisit.max,
          },
        ]
      : []),
    { label: '입고 사진', detail: `${items.photo.ok}/${items.photo.total}건 2장 이상`, points: items.photo.points, max: items.photo.max },
    { label: '주차 위치', detail: `${items.parking.ok}/${items.parking.total}건 주차장 선택`, points: items.parking.points, max: items.parking.max },
    { label: '입고 처리 속도', detail: `${items.speed.ok}/${items.speed.total}건 맡기는 시각 3시간 안`, points: items.speed.points, max: items.speed.max },
    { label: '출고 처리', detail: `${items.checkout.ok}/${items.checkout.total}건 찾는 날 안`, points: items.checkout.points, max: items.checkout.max },
    { label: '손님 후기', detail: items.review.low ? `1~3점 ${items.review.low}건` : '1~3점 후기 없음', points: items.review.points, max: items.review.max },
    {
      label: '취소',
      detail: items.cancel.count
        ? `${items.cancel.count}건${
            typeof items.cancel.partnerCount === 'number' ? ` · 그중 업체 사정 ${items.cancel.partnerCount}건` : ''
          }${items.cancel.late ? ` · 임박 ${items.cancel.late}건은 2건으로 셈` : ''}`
        : '없음',
      points: items.cancel.points,
      max: items.cancel.max,
    },
    {
      label: '앱 거래액 가산',
      detail: items.volume
        ? `${manwon(items.volume.amount)} · 입고 ${items.volume.count}건(자체 ${items.volume.ownCount}건)${items.volume.rank ? ` · 업체 중 ${items.volume.rank}위` : ''}`
        : '—',
      points: items.volume?.points ?? 0,
      max: null,
    },
    ...(score.adjustment
      ? [{ label: '본사 조정', detail: '본사가 직접 더하거나 뺀 점수', points: score.adjustment, max: null }]
      : []),
  ];

  const next = nextMonth(score.month);

  return (
    <div className="space-y-4">
      <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[13px] font-bold text-zinc-500">{score.companyName}</p>
            <p className="mt-1 text-[34px] leading-none font-black text-white">
              {hasNoRecord(score) ? '—' : pts(score.score)}
              {!hasNoRecord(score) && <span className="ml-1 text-[15px] font-bold text-zinc-500">점</span>}
            </p>
            <p
              className={cn(
                'mt-2 text-[14px] font-black',
                score.status === 'below' ? 'text-rose-300' : score.status === 'few' ? 'text-zinc-400' : 'text-amber-400'
              )}
            >
              {statusHeadline(score)}
            </p>
          </div>
          {score.badge && (
            <span className="shrink-0 inline-flex items-center gap-1 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[12px] font-black text-amber-400">
              <Award size={14} />
              이달의 기록 우수
            </span>
          )}
        </div>
        <p className="mt-3 text-[13px] text-zinc-400 leading-relaxed">
          {score.rankBy === 'volume' ? `${monthLabel(score.month)} 순위는 앱 거래액으로만 정해요. 아래 점수는 참고예요. ` : ''}
          {score.trial
            ? `${monthLabel(score.month)}은 시험 계산이에요. 손님 목록 순서에는 쓰지 않아요.`
            : score.final
              ? `${monthLabel(next)} 손님 추천순: ${weightLabel(score.weight)}`
              : `이대로 끝나면 ${monthLabel(next)} 손님 추천순: ${weightLabel(score.weight)}`}
        </p>
        {score.computedAt && (
          <p className="mt-1 text-[12px] text-zinc-600">
            {computedLabel(score.computedAt)} 기준{score.final ? ' · 확정' : ' · 매일 오후 1시에 바뀌어요'}
          </p>
        )}
      </div>

      <section className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-3">
        <h3 className="text-[14px] font-black text-white">최소 기준</h3>
        <p className="text-[12px] text-zinc-500 mt-0.5">
          {score.minimumApplied === false
            ? `${monthLabel(score.month)}은 첫 달이라 최소 기준을 적용하지 않았어요. 참고로만 보세요.`
            : '하나라도 못 넘으면 추천순 아래쪽에 고정돼요.'}
        </p>
        <ul className="mt-1 divide-y divide-neutral-800">
          <MinimumRow
            ok={ratioChecked && items.photo.total > 0 ? minimum.photo : null}
            label="입고 사진 2장 이상"
            value={`${pct(items.photo.ok, items.photo.total)} · 기준 ${ratioPct}% 이상`}
          />
          <MinimumRow
            ok={ratioChecked && items.parking.total > 0 ? minimum.parking : null}
            label="보관 주차장 선택"
            value={`${pct(items.parking.ok, items.parking.total)} · 기준 ${ratioPct}% 이상`}
          />
          <MinimumRow
            ok={minimum.checkout}
            label="출고 미처리"
            value={`${minimum.checkoutOpen}건 · 기준 0건`}
          />
          <MinimumRow
            ok={minimum.cancel}
            label="업체 사정 취소"
            value={
              items.cancel.onsite
                ? `현장 취소 ${items.cancel.onsite}건 · 기준 0건`
                : `${items.cancel.partnerWeighted ?? items.cancel.weighted ?? items.cancel.count}건 · 기준 ${minimum.cancelMax}건 이하`
            }
          />
        </ul>
        {!ratioChecked && (
          <p className="mt-1 text-[12px] text-zinc-500">
            에어픽 입고가 5건이 안 돼 사진·주차장 비율은 아직 보지 않아요.
          </p>
        )}
      </section>

      <section className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-3">
        <h3 className="text-[14px] font-black text-white">항목별 점수</h3>
        <p className="text-[12px] text-zinc-500 mt-0.5">
          에어픽 예약 {score.airpickIntakes}건 중 입고 {score.checkedIn}건 기준이에요.
        </p>
        <ul className="mt-1 divide-y divide-neutral-800">
          {rows.map((row) => (
            <li key={row.label} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-[14px] text-zinc-200">{row.label}</p>
                <p className="text-[12px] text-zinc-500">{row.detail}</p>
              </div>
              <p className="shrink-0 text-[15px] font-black text-white">
                {row.max == null ? `+${pts(row.points)}` : pts(row.points)}
                {row.max != null && <span className="text-[12px] font-bold text-zinc-500"> / {row.max}</span>}
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-3">
        <h3 className="text-[14px] font-black text-white">점수가 깎인 예약</h3>
        {missesByKind.length === 0 ? (
          <p className="py-3 text-[13px] text-zinc-500">없어요.</p>
        ) : (
          <div className="mt-2 space-y-3">
            {missesByKind.map(([kind, list]) => (
              <div key={kind}>
                <p className="text-[12px] font-black text-zinc-400">
                  {MISS_LABEL[kind]} · {list.length}건
                </p>
                <ul className="mt-1 space-y-1">
                  {list.map((m) => {
                    const res = reservationsById.get(m.reservationId);
                    const canOpen = Boolean(res && onOpenReservation);
                    return (
                      <li key={`${m.kind}-${m.reservationId}`}>
                        <button
                          type="button"
                          disabled={!canOpen}
                          onClick={() => res && onOpenReservation?.(res)}
                          className={cn(
                            'w-full flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left border',
                            m.blocking ? 'border-rose-500/30 bg-rose-500/10' : 'border-neutral-800 bg-neutral-900/60',
                            canOpen ? 'active:bg-neutral-800' : 'cursor-default'
                          )}
                        >
                          <span className="min-w-0 text-[13px] text-zinc-200">
                            <span className="font-black">{shortYmd(m.ymd)}</span>
                            {res?.userName ? ` · ${res.userName}` : ''}
                            {m.carTail ? ` · ${res?.carNumber || `··${m.carTail}`}` : ''}
                          </span>
                          <span className={cn('shrink-0 text-[12px] font-bold', m.blocking ? 'text-rose-300' : 'text-zinc-400')}>
                            {m.note}
                            {m.blocking ? ' · 미처리' : ''}
                          </span>
                          {canOpen && <ChevronRight size={14} className="shrink-0 text-zinc-600" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            {score.missTotal > (score.misses || []).length && (
              <p className="text-[12px] text-zinc-500">최근 {score.misses.length}건만 보여요 (전체 {score.missTotal}건).</p>
            )}
          </div>
        )}
      </section>

      <details className="rounded-[22px] border border-neutral-800 bg-neutral-900/40 px-4 py-3 text-[13px] text-zinc-400">
        <summary className="cursor-pointer font-black text-zinc-300">점수는 이렇게 매겨요</summary>
        <ul className="mt-2 space-y-1 leading-relaxed list-disc pl-4">
          <li>에어픽으로 받은 예약만 봐요. 맡기는 날이 그달인 예약이 기준이에요. 직접 받은(자체) 예약은 앱 거래액 가산에만 들어가요.</li>
          <li>입고 사진은 2장 이상, 주차 위치는 입고 때 보관 주차장을 고른 것이에요.</li>
          <li>입고 처리 속도는 맡기는 시각부터 입고완료를 누를 때까지 3시간 안이면 통과예요. 손님이 늦게 오면 맡기는 시각을 고쳐 주세요.</li>
          <li>출고는 찾는 날 안에 출고완료를 누르면 통과, 다음 날 정오까지 안 누르면 미처리예요.</li>
          <li>후기는 1~3점 한 건마다 5점 빠져요. 후기 개수는 점수에 넣지 않아요.</li>
          <li>배점은 에어픽 재방문 30 · 후기 20 · 입고 사진 15 · 주차 위치 10 · 입고 처리 속도 10 · 출고 처리 10 · 취소 5예요. 본사가 점수를 직접 더하거나 뺄 수 있고, 그때는 「본사 조정」으로 보여요.</li>
          <li>에어픽 재방문은 그달 에어픽 손님 중 전에 우리 업체를 에어픽으로 이용했던 손님 비율이에요. 직접 받은 예약으로 왔거나 다시 온 손님은 세지 않아요. 20%면 만점이고, 깎이는 일은 없어요. 2027년 3월 판정분부터 반영해요.</li>
          <li>에어픽 첫 입고 달과 그다음 달은 신규 업체로 100점을 드려요. 출고 미처리·업체 사정 취소 기준은 신규도 똑같이 봐요.</li>
          <li>앱 거래액은 에어픽·직접 받은 예약 모두, 그달 입고까지 간 예약 금액을 더해요. 업체 중 1위 +5 · 2위 +4 · 3위 +3 · 그 밖 +2예요. 다른 업체 금액은 보이지 않아요.</li>
          <li>취소 5점은 업체가 앱에서 누른 에어픽 예약 취소를 사유와 상관없이 모두 세요(업체 사정·손님 요청·테스트, 2026년 12월 18일 취소분부터. 그 전은 업체 사정만). 0건 5점 · 1건 2.5점 · 2건부터 0점이고, 맡기는 시각 24시간 안 취소는 2건으로 세요. 손님이 사이트에서 직접 취소한 것은 세지 않아요.</li>
          <li>최소 기준(추천순 아래쪽 고정)은 「업체 사정」 취소만 봐요. 한 달 1건까지 괜찮고, 3시간 안(손님이 오는 중·도착 후)에 업체 사정으로 취소하면 그달 바로 기준 미달이에요.</li>
          <li>순위는 매달 1일 오후에 정해져요. 1~3등은 80점 이상일 때만 맨 위에 더 자주 나와요.</li>
        </ul>
      </details>
    </div>
  );
}

/** 본사 점수 조정 (12/17) — 저장하면 서버가 그달 점수·순위를 다시 계산한다. 메모는 본사만 본다 */
function ScoreAdjustPanel({
  month,
  companyId,
  companyName,
  onSaved,
}: {
  month: string;
  companyId: string;
  companyName: string;
  onSaved: () => Promise<void>;
}) {
  const [current, setCurrent] = useState<OpsScoreAdjustment | null>(null);
  const [points, setPoints] = useState('');
  const [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  // 달·업체가 바뀌면 key 로 새로 그린다 (값을 비우는 코드가 따로 없다)
  useEffect(() => {
    let alive = true;
    void fetchScoreAdjustments(month)
      .then((all) => {
        if (!alive) return;
        const row = all[companyId] ?? null;
        setCurrent(row);
        setPoints(row ? String(row.points) : '');
        setMemo(row?.memo ?? '');
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [month, companyId]);

  const save = async (value: number) => {
    if (!Number.isFinite(value) || Math.abs(value) > 50) {
      setMessage('조정 점수는 -50부터 +50까지예요.');
      return;
    }
    if (value !== 0 && !memo.trim()) {
      setMessage('조정 이유를 적어 주세요.');
      return;
    }
    const ok = await appConfirm(
      value === 0
        ? `${companyName} ${monthLabel(month)} 점수 조정을 지울까요?\n점수와 순위를 다시 계산해요.`
        : `${companyName} ${monthLabel(month)} 점수를 ${value > 0 ? '+' : ''}${value}점 조정할까요?\n점수와 순위를 다시 계산해요. 확정된 달이면 다음 달 추천순도 바뀌어요.`,
      { okLabel: value === 0 ? '지우기' : '조정' }
    );
    if (!ok) return;
    setSaving(true);
    setMessage('');
    try {
      const all = await saveScoreAdjustment(month, companyId, value, memo.trim());
      const row = all[companyId] ?? null;
      setCurrent(row);
      setPoints(row ? String(row.points) : '');
      setMemo(row?.memo ?? '');
      await onSaved();
      setMessage(value === 0 ? '조정을 지웠어요.' : '저장하고 다시 계산했어요.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '저장하지 못했어요.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-[22px] border border-amber-500/25 bg-[#1C1C1E] px-4 py-3">
      <h3 className="text-[14px] font-black text-white">본사 점수 조정</h3>
      <p className="mt-0.5 text-[12px] text-zinc-500 leading-relaxed">
        {monthLabel(month)} 점수에 더하거나 뺄 점수예요(-50~+50). 업체 화면에는 「본사 조정」 점수만 보이고 이유는 보이지 않아요.
        {current ? ` 지금 ${current.points > 0 ? '+' : ''}${current.points}점 (${current.by || '본사'}).` : ''}
      </p>
      <div className="mt-2 flex gap-2">
        <input
          inputMode="decimal"
          value={points}
          onChange={(e) => setPoints(e.target.value.replace(/[^0-9.+-]/g, '').slice(0, 6))}
          placeholder="예: -5"
          aria-label="조정 점수"
          className="w-24 shrink-0 rounded-xl border border-neutral-700 bg-black/40 px-3 py-2 text-[15px] font-bold text-white outline-none focus:border-amber-500"
        />
        <input
          value={memo}
          onChange={(e) => setMemo(e.target.value.slice(0, 200))}
          placeholder="조정 이유 (본사만 봐요)"
          aria-label="조정 이유"
          className="min-w-0 flex-1 rounded-xl border border-neutral-700 bg-black/40 px-3 py-2 text-[14px] text-white outline-none focus:border-amber-500"
        />
      </div>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={saving || !points.trim()}
          onClick={() => void save(Number(points))}
          className="flex-1 rounded-xl bg-amber-500 py-2.5 text-[14px] font-black text-zinc-950 disabled:opacity-50"
        >
          {saving ? '저장 중…' : '저장하고 다시 계산'}
        </button>
        {current ? (
          <button
            type="button"
            disabled={saving}
            onClick={() => void save(0)}
            className="rounded-xl border border-neutral-700 px-3 py-2.5 text-[14px] font-bold text-zinc-300 disabled:opacity-50"
          >
            조정 지우기
          </button>
        ) : null}
      </div>
      {message ? <p className="mt-2 text-[13px] font-bold text-zinc-300">{message}</p> : null}
    </section>
  );
}

/** 손님 사이트 목록에 나오는 업체인지 (functions/src/pricing/quoteList.ts listableCompany 와 같은 기준, 요금 설정 검사는 뺌) */
function listedOnSite(company: Company | undefined): boolean {
  if (!company || isDemoCompanyId(company.id)) return false;
  const data = company as unknown as Record<string, unknown>;
  if (String(data.status || '') === 'suspended') return false;
  if (data.listingApproved === false || data.isAirpickPartner === false) return false;
  if (data.isOpen === false || data.airpickClosed === true) return false;
  return Boolean(String(company.name || '').trim());
}

/**
 * 이달 추천순 직접 정하기 (12/19 대표 요청) — 본사가 이번 달 업체별 노출 값을 직접 넣는다.
 * 저장하면 손님 사이트에 바로 반영되고, 다음 달 1일에 운영 점수로 정한 자동 값으로 돌아간다.
 */
function ExposureOverridePanel({ companies }: { companies: Company[] }) {
  const [state, setState] = useState<ExposureState | null>(null);
  const [loadError, setLoadError] = useState('');
  const [companyId, setCompanyId] = useState('');
  const [value, setValue] = useState('');
  const [memo, setMemo] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let alive = true;
    void fetchExposureState()
      .then((s) => {
        if (alive) setState(s);
      })
      .catch((err) => {
        if (alive) setLoadError(err instanceof Error ? err.message : '불러오지 못했어요.');
      });
    return () => {
      alive = false;
    };
  }, []);

  const byId = useMemo(() => new Map(companies.map((c) => [c.id, c])), [companies]);

  const rows = useMemo(() => {
    if (!state) return [];
    const ids = new Set<string>([...Object.keys(state.autoWeights), ...Object.keys(state.overrides)]);
    for (const c of companies) if (listedOnSite(c)) ids.add(c.id);
    const list = [...ids].map((id) => {
      const company = byId.get(id);
      return {
        id,
        name: company?.name?.trim() || id,
        listed: listedOnSite(company),
        auto: state.autoWeights[id] ?? 1,
        override: state.overrides[id] ?? null,
        applied: state.weights[id] ?? 1,
      };
    });
    const total = list.filter((r) => r.listed).reduce((sum, r) => sum + r.applied, 0);
    return list
      .map((r) => ({ ...r, topShare: r.listed && total > 0 ? Math.round((r.applied / total) * 100) : null }))
      .sort((a, b) => Number(b.listed) - Number(a.listed) || b.applied - a.applied || a.name.localeCompare(b.name, 'ko'));
  }, [state, companies, byId]);

  const pick = (id: string) => {
    setCompanyId(id);
    const row = state?.overrides[id];
    setValue(row ? String(row.weight) : '');
    setMemo(row?.memo ?? '');
    setMessage('');
  };

  const selected = rows.find((r) => r.id === companyId) ?? null;
  const monthText = state ? monthLabel(state.month) : '이번 달';

  const save = async (weight: number | null) => {
    if (!selected) {
      setMessage('업체를 골라 주세요.');
      return;
    }
    if (weight !== null) {
      const ok = Number.isFinite(weight) && weight >= 0 && weight <= EXPOSURE_OVERRIDE_MAX && Math.round(weight * 2) === weight * 2;
      if (!ok) {
        setMessage(`0부터 ${EXPOSURE_OVERRIDE_MAX}까지 0.5 단위로 넣어 주세요.`);
        return;
      }
      if (!memo.trim()) {
        setMessage('바꾸는 이유를 적어 주세요.');
        return;
      }
    }
    const confirmed = await appConfirm(
      weight === null
        ? `${selected.name} ${monthText} 직접 값을 지우고 자동 값 ${selected.auto}(으)로 돌릴까요?\n손님 사이트에 바로 반영돼요.`
        : `${selected.name} ${monthText} 노출 값을 ${weight}(으)로 바꿀까요?\n손님 사이트에 바로 반영되고, 다음 달 1일에 자동 값으로 돌아가요.`,
      { okLabel: weight === null ? '지우기' : '바꾸기' }
    );
    if (!confirmed) return;
    setSaving(true);
    setMessage('');
    try {
      const next = await saveExposureOverride(selected.id, weight, memo.trim());
      setState(next);
      const row = next.overrides[selected.id];
      setValue(row ? String(row.weight) : '');
      setMemo(row?.memo ?? '');
      setMessage(weight === null ? '자동 값으로 돌렸어요.' : '저장했어요. 손님 사이트에 바로 반영돼요.');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '저장하지 못했어요.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-[22px] border border-amber-500/25 bg-[#1C1C1E] px-4 py-3 space-y-3">
      <div>
        <h3 className="text-[14px] font-black text-white">{monthText} 추천순 직접 정하기</h3>
        <p className="mt-0.5 text-[12px] text-zinc-500 leading-relaxed">
          값이 클수록 손님 사이트 추천순 위에 자주 나와요(0이면 맨 아래, 1이 보통). 저장하면 바로 반영되고, 다음 달 1일에
          운영 점수로 정한 자동 값으로 돌아가요. 이유는 본사만 봐요. 돈을 받고 올려 주는 노출은 여기서 하지 말고 「광고」로 표시해야 해요.
        </p>
      </div>
      {loadError ? <p className="text-[13px] font-bold text-rose-300">{loadError}</p> : null}
      {!state && !loadError ? (
        <div className="flex items-center gap-2 text-[13px] text-zinc-500 font-bold">
          <Loader2 size={14} className="animate-spin" />
          불러오는 중…
        </div>
      ) : null}
      {state ? (
        <div className="rounded-2xl border border-neutral-800 divide-y divide-neutral-800 overflow-hidden">
          {rows.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => pick(r.id)}
              className={cn(
                'w-full flex items-center gap-3 px-3 py-2.5 text-left active:bg-neutral-800',
                companyId === r.id && 'bg-amber-500/10'
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-black text-white truncate">{r.name}</span>
                <span className="block text-[12px] text-zinc-500 truncate">
                  자동 {r.auto}
                  {r.override ? ` → 직접 ${r.override.weight} · ${r.override.memo}` : ''}
                  {r.listed ? '' : ' · 지금 손님 사이트에 안 나옴'}
                </span>
              </span>
              <span className="shrink-0 text-right">
                <span className={cn('block text-[17px] font-black', r.override ? 'text-amber-400' : 'text-white')}>{r.applied}</span>
                {r.topShare !== null ? <span className="block text-[11px] text-zinc-500">맨 위 {r.topShare}%</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {selected ? (
        <div className="space-y-2">
          <p className="text-[13px] font-black text-zinc-200">
            {selected.name} · 자동 값 {selected.auto}
          </p>
          <div className="flex gap-2">
            <input
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, '').slice(0, 4))}
              placeholder="예: 2.5"
              aria-label="노출 값"
              className="w-24 shrink-0 rounded-xl border border-neutral-700 bg-black/40 px-3 py-2 text-[15px] font-bold text-white outline-none focus:border-amber-500"
            />
            <input
              value={memo}
              onChange={(e) => setMemo(e.target.value.slice(0, 200))}
              placeholder="바꾸는 이유 (본사만 봐요)"
              aria-label="바꾸는 이유"
              className="min-w-0 flex-1 rounded-xl border border-neutral-700 bg-black/40 px-3 py-2 text-[14px] text-white outline-none focus:border-amber-500"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={saving || !value.trim()}
              onClick={() => void save(Number(value))}
              className="flex-1 rounded-xl bg-amber-500 py-2.5 text-[14px] font-black text-zinc-950 disabled:opacity-50"
            >
              {saving ? '저장 중…' : '저장하고 바로 반영'}
            </button>
            {selected.override ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void save(null)}
                className="rounded-xl border border-neutral-700 px-3 py-2.5 text-[14px] font-bold text-zinc-300 disabled:opacity-50"
              >
                자동 값으로
              </button>
            ) : null}
          </div>
        </div>
      ) : state ? (
        <p className="text-[12px] text-zinc-500">바꿀 업체를 눌러 주세요.</p>
      ) : null}
      {message ? <p className="text-[13px] font-bold text-zinc-300">{message}</p> : null}
    </section>
  );
}

interface OpsScoreViewProps {
  companies: Company[];
  currentCompanyId: string;
  /** 본사 홈 — 전체 업체 순위 */
  isHq: boolean;
  reservations: Reservation[];
  onOpenReservation?: (res: Reservation) => void;
}

export default function OpsScoreView({
  companies,
  currentCompanyId,
  isHq,
  reservations,
  onOpenReservation,
}: OpsScoreViewProps) {
  const months = useMemo(
    () => [kstMonth(0), kstMonth(-1)].filter((m) => m >= OPS_SCORE_START_MONTH),
    []
  );
  const [month, setMonth] = useState(months[0] || OPS_SCORE_START_MONTH);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<OpsMonthSummary | null>(null);
  const [scores, setScores] = useState<OpsCompanyScore[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const reservationsById = useMemo(() => {
    const map = new Map<string, Reservation>();
    for (const r of reservations) if (r.id) map.set(r.id, r);
    return map;
  }, [reservations]);

  const partnerIds = useMemo(() => {
    if (isHq) return [];
    const ids = new Set(resolveOperatorCompanyIds(currentCompanyId, companies));
    if (isWawaCompany(currentCompanyId)) {
      for (const c of companies) if (isWawaCompany(c.id, c.name)) ids.add(c.id);
      ids.add('wawa');
    }
    if (ids.size === 0 && currentCompanyId) ids.add(currentCompanyId);
    return [...ids];
  }, [isHq, currentCompanyId, companies]);

  const load = useCallback(async () => {
    if (month < OPS_SCORE_START_MONTH || month > kstMonth(0)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      if (isHq) {
        setSummary(await fetchScoreMonth(month));
        setScores([]);
      } else {
        const found = await Promise.all(partnerIds.map((id) => fetchCompanyScore(id, month).catch(() => null)));
        const seen = new Set<string>();
        setScores(
          found.filter((s): s is OpsCompanyScore => {
            if (!s || seen.has(s.companyId)) return false;
            seen.add(s.companyId);
            return true;
          })
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '점수를 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, [isHq, month, partnerIds]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!isHq || !selectedId) return;
    let alive = true;
    void fetchCompanyScore(selectedId, month)
      .then((s) => {
        if (alive) setScores(s ? [s] : []);
      })
      .catch(() => {
        if (alive) setScores([]);
      });
    return () => {
      alive = false;
    };
  }, [isHq, selectedId, month]);

  const recompute = async () => {
    const isPast = month !== months[0];
    if (isPast) {
      const ok = await appConfirm(
        `${monthLabel(month)} 점수를 지금 기록으로 다시 확정합니다.\n확정 순위와 다음 달 추천순 가중치가 바뀔 수 있어요.`,
        { okLabel: '다시 확정' }
      );
      if (!ok) return;
    }
    setBusy(true);
    setError('');
    try {
      await recomputeScoreMonth(month);
      await load();
      if (selectedId) setScores((await fetchCompanyScore(selectedId, month).then((s) => (s ? [s] : [])).catch(() => [])));
    } catch (err) {
      setError(err instanceof Error ? err.message : '다시 계산하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <div className="flex flex-col gap-3 bg-neutral-900/40 p-5 rounded-[22px] border border-neutral-900/60 shadow-md">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-gradient-to-br from-amber-400 to-amber-500 rounded-[18px] text-zinc-950 shadow-lg shadow-amber-500/10">
            <Gauge size={24} className="stroke-[2.5]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-black tracking-tight text-white">운영 점수</h2>
              {isHq && (
                <span className="text-[12px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-2 py-0.5 rounded-lg font-black">
                  본사
                </span>
              )}
            </div>
          </div>
        </div>
        {isHq && months.length > 0 && (
          <button
            type="button"
            onClick={() => void recompute()}
            disabled={busy || loading}
            className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-neutral-700 bg-neutral-900 text-[12px] font-black text-zinc-200 disabled:opacity-50"
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            {month === months[0] ? '지금 다시 계산' : '다시 확정'}
          </button>
        )}
      </div>
      <div className="flex gap-1.5">
        {months.map((m, i) => (
          <button
            key={m}
            type="button"
            onClick={() => {
              setMonth(m);
              setSelectedId(null);
            }}
            className={cn(
              'px-3 py-1.5 rounded-full text-[12px] font-black border',
              month === m ? 'bg-amber-500 text-neutral-950 border-amber-400' : 'bg-neutral-900 text-zinc-400 border-neutral-800'
            )}
          >
            {monthLabel(m)} {i === 0 ? '(진행 중)' : '(확정)'}
          </button>
        ))}
      </div>
    </div>
  );

  const body = (() => {
    if (months.length === 0) {
      return (
        <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-10 text-center text-[14px] text-zinc-500 font-bold leading-relaxed">
          아직 계산할 달이 없어요.
          <br />
          매일 오후 1시에 에어픽 예약 기록으로 계산해요.
        </div>
      );
    }
    if (loading) {
      return (
        <div className="flex items-center justify-center gap-2 py-16 text-zinc-500 text-[15px] font-bold">
          <Loader2 size={16} className="animate-spin" />
          불러오는 중…
        </div>
      );
    }

    if (isHq && selectedId) {
      return (
        <div className="space-y-3">
          <button
            type="button"
            onClick={() => {
              setSelectedId(null);
              setScores([]);
            }}
            className="inline-flex items-center gap-1 text-[13px] font-black text-zinc-400"
          >
            <ChevronLeft size={15} />
            전체 순위
          </button>
          {scores[0] ? (
            <>
              <ScoreDetail score={scores[0]} reservationsById={reservationsById} onOpenReservation={onOpenReservation} />
              <ScoreAdjustPanel
                key={`${month}_${selectedId}`}
                month={month}
                companyId={selectedId}
                companyName={scores[0].companyName}
                onSaved={async () => {
                  await load();
                  const s = await fetchCompanyScore(selectedId, month).catch(() => null);
                  setScores(s ? [s] : []);
                }}
              />
            </>
          ) : (
            <div className="flex items-center justify-center gap-2 py-10 text-zinc-500 text-[14px] font-bold">
              <Loader2 size={15} className="animate-spin" />
            </div>
          )}
        </div>
      );
    }

    if (isHq) {
      if (!summary) {
        return (
          <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-10 text-center text-[14px] text-zinc-500 font-bold">
            {monthLabel(month)} 점수가 아직 없어요. 「{month === months[0] ? '지금 다시 계산' : '다시 확정'}」을 누르면 바로 계산해요.
          </div>
        );
      }
      return (
        <div className="space-y-2">
          <p className="text-[12px] text-zinc-500 px-1">
            {computedLabel(summary.computedAt)} 기준
            {summary.final ? ' · 확정' : ' · 진행 중'}
            {summary.trial ? ' · 시험 계산 (추천순에 안 씀)' : ''}
            {summary.rankBy === 'volume'
              ? ' · 이달은 앱 거래액 순위'
              : summary.minimumApplied === false
              ? ' · 첫 달이라 최소 기준 없음'
              : ` · 최소 기준 ${summary.strict ? '90' : '80'}%`}
          </p>
          <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] divide-y divide-neutral-800 overflow-hidden">
            {summary.companies.map((row) => (
              <button
                key={row.companyId}
                type="button"
                onClick={() => setSelectedId(row.companyId)}
                className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-neutral-800"
              >
                <span
                  className={cn(
                    'w-14 shrink-0 text-[13px] font-black',
                    row.status === 'ranked' ? 'text-amber-400' : row.status === 'below' ? 'text-rose-300' : 'text-zinc-500'
                  )}
                >
                  {row.status === 'ranked'
                    ? `${row.rank}등`
                    : row.status === 'below'
                      ? '미달'
                      : hasNoRecord(row)
                        ? '기록 없음'
                        : '순위 없음'}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 text-[14px] font-black text-white truncate">
                    {row.companyName}
                    {row.badge && <Award size={13} className="text-amber-400 shrink-0" />}
                  </span>
                  <span className="block text-[12px] text-zinc-500">
                    입고 {row.checkedIn}건 · 거래액 {manwon(row.volumeAmount || 0)}
                    {row.volumeRank ? `(${row.volumeRank}위)` : ''} · 깎인 예약 {row.missTotal}건 · 가중치 {row.weight}
                    {row.adjustment ? ` · 본사 조정 ${row.adjustment > 0 ? '+' : ''}${row.adjustment}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-[17px] font-black text-white">
                  {hasNoRecord(row) ? '—' : pts(row.score)}
                </span>
                <ChevronRight size={15} className="shrink-0 text-zinc-600" />
              </button>
            ))}
          </div>
        </div>
      );
    }

    if (scores.length === 0) {
      return (
        <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-10 text-center text-[14px] text-zinc-500 font-bold leading-relaxed">
          {monthLabel(month)} 점수가 아직 없어요.
          <br />
          매일 오후 1시에 에어픽 예약 기록으로 계산해요.
        </div>
      );
    }

    return (
      <div className="space-y-6">
        {scores.map((s) => (
          <ScoreDetail key={s.companyId} score={s} reservationsById={reservationsById} onOpenReservation={onOpenReservation} />
        ))}
      </div>
    );
  })();

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-4 pb-24 font-sans space-y-5 animate-fade-in">
      {header}
      {error && (
        <div className="flex items-start gap-2 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-[13px] font-bold text-rose-300">
          <AlertTriangle size={15} className="shrink-0 mt-0.5" />
          {error}
        </div>
      )}
      {body}
      {isHq && !selectedId ? <ExposureOverridePanel companies={companies} /> : null}
    </div>
  );
}
