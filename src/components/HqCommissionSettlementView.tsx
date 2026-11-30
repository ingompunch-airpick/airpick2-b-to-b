/**
 * 본사 대시보드 · 정산 탭
 * B2C 출고완료만 · 2026-12-31 접수분까지 건당 5,000원 · 2027-01-01 접수분부터 19.5%(업체별 요율)
 * 월별 = 현장 결제 청구용 · 반월 = 온라인 결제 지급용
 */
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import type { Company, Reservation } from '../types';
import { getKSTDateOnlyString, toKSTDateOnlyString } from '../utils/kstDate';
import { isOnlinePaid } from '../utils/paymentStatus';
import {
  saveSettlementStatus,
  subscribeSettlementStatus,
  type HqSettlementStatus,
} from '../lib/hqSettlementStatus';
import { monthLabelFromPrefix, shiftMonthPrefix } from '../utils/hqAnalytics';
import {
  B2C_COMMISSION_START_YMD,
  buildB2cCommissionRows,
  buildCommissionCsv,
  commissionKindLabel,
  downloadCommissionCsv,
  listB2cCommissionBookings,
  periodKey,
  rateLabelPercent,
  sumAffiliateCustomerDiscountInMonth,
  sumB2cCommissionRows,
  type B2cCommissionCompanyRow,
  type CommissionPeriod,
} from '../utils/b2cCommission';

type Props = {
  reservations: Reservation[];
  companies: Company[];
  monthPrefix: string;
  onMonthPrefixChange: (next: string) => void;
};

type ViewMode = 'month' | 'half';

function halfLabel(half: 1 | 2): string {
  return half === 1 ? '1~15일' : '16일~말일';
}

/** 반월 출고분 지급일 — 1~15일분은 다음 달 1일, 16일~말일분은 다음 달 15일 */
function halfPayoutLabel(monthPrefix: string, half: 1 | 2): string {
  const next = shiftMonthPrefix(monthPrefix, 1);
  const m = parseInt(next.slice(5, 7), 10);
  return `${m}월 ${half === 1 ? 1 : 15}일 지급 (휴일이면 다음 영업일)`;
}

/** ISO 시각 → 한국 날짜 「12/5」 */
function kstMd(iso?: string | null): string {
  const ymd = toKSTDateOnlyString(iso || '');
  if (!ymd) return '';
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
}

/** 기간 마감 뒤 청구일·입금(지급) 기한 (YYYY-MM-DD). 휴일은 따지지 않음 */
function settlementDue(period: CommissionPeriod): { endYmd: string; billDue: string; payDue: string } {
  const next = shiftMonthPrefix(period.monthPrefix, 1);
  if (period.kind === 'month') {
    const [y, m] = period.monthPrefix.split('-').map(Number);
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { endYmd: end, billDue: `${next}-05`, payDue: `${next}-10` };
  }
  const [y, m] = period.monthPrefix.split('-').map(Number);
  const end =
    period.half === 1
      ? `${period.monthPrefix}-15`
      : new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const pay = `${next}-${period.half === 1 ? '01' : '15'}`;
  return { endYmd: end, billDue: pay, payDue: pay };
}

export default function HqCommissionSettlementView({
  reservations,
  companies,
  monthPrefix,
  onMonthPrefixChange,
}: Props) {
  const todayYmd = getKSTDateOnlyString();
  const monthMax = todayYmd.slice(0, 7);
  const todayHalf: 1 | 2 = parseInt(todayYmd.slice(8, 10), 10) <= 15 ? 1 : 2;
  const [mode, setMode] = useState<ViewMode>('month');
  const [half, setHalf] = useState<1 | 2>(1);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showDetail, setShowDetail] = useState(false);
  const [statusById, setStatusById] = useState<Record<string, HqSettlementStatus>>({});
  const [statusError, setStatusError] = useState('');
  const [savingId, setSavingId] = useState('');
  /** 온라인 결제 예약이 하나라도 생기기 전(결제 오픈 전)에는 반월 보기를 숨긴다 */
  const hasOnline = useMemo(() => reservations.some((r) => isOnlinePaid(r)), [reservations]);

  const period: CommissionPeriod = useMemo(
    () => (mode === 'month' ? { kind: 'month', monthPrefix } : { kind: 'half', monthPrefix, half }),
    [mode, monthPrefix, half]
  );

  const canGoNext =
    mode === 'month'
      ? monthPrefix < monthMax
      : monthPrefix < monthMax || (monthPrefix === monthMax && half < todayHalf);

  const goPrev = () => {
    setFocusId(null);
    if (mode === 'month' || half === 1) {
      onMonthPrefixChange(shiftMonthPrefix(monthPrefix, -1));
      if (mode === 'half') setHalf(2);
    } else {
      setHalf(1);
    }
  };
  const goNext = () => {
    if (!canGoNext) return;
    setFocusId(null);
    if (mode === 'month' || half === 2) {
      onMonthPrefixChange(shiftMonthPrefix(monthPrefix, 1));
      if (mode === 'half') setHalf(1);
    } else {
      setHalf(2);
    }
  };
  const switchMode = (next: ViewMode) => {
    setFocusId(null);
    setMode(next);
    if (next === 'half') setHalf(monthPrefix === monthMax ? todayHalf : 1);
  };

  const started = monthPrefix >= B2C_COMMISSION_START_YMD.slice(0, 7);
  const rows = useMemo(
    () => (started ? buildB2cCommissionRows(reservations, period, companies) : []),
    [started, reservations, period, companies]
  );
  const sum = useMemo(() => sumB2cCommissionRows(rows), [rows]);
  const affiliateSum = useMemo(
    () => sumAffiliateCustomerDiscountInMonth(reservations, monthPrefix),
    [reservations, monthPrefix]
  );
  const bookings = useMemo(
    () =>
      focusId ? listB2cCommissionBookings(reservations, period, focusId, companies) : [],
    [focusId, reservations, period, companies]
  );

  const exportCsv = (companyId?: string) => {
    const list = listB2cCommissionBookings(reservations, period, companyId, companies);
    if (list.length === 0) return;
    const suffix = companyId || 'all';
    downloadCommissionCsv(
      `airpick-commission-${periodKey(period)}-${suffix}.csv`,
      buildCommissionCsv(list, period)
    );
  };

  const pKey = periodKey(period);
  useEffect(() => {
    setStatusById({});
    setStatusError('');
    try {
      return subscribeSettlementStatus(
        pKey,
        (map) => setStatusById(map),
        () => setStatusError('청구·입금 기록을 불러오지 못했습니다.')
      );
    } catch {
      setStatusError('청구·입금 기록을 불러오지 못했습니다.');
      return undefined;
    }
  }, [pKey]);

  const due = settlementDue(period);
  const periodEnded = todayYmd > due.endYmd;

  const saveStatus = async (
    companyId: string,
    patch: Pick<HqSettlementStatus, 'billedAt' | 'billedWon' | 'paidAt' | 'paidWon'>
  ) => {
    setSavingId(companyId);
    setStatusError('');
    try {
      await saveSettlementStatus(pKey, companyId, patch);
    } catch (err) {
      setStatusError(
        err instanceof Error && /permission/i.test(err.message)
          ? '저장 권한이 없습니다. 규칙(firestore:rules) 배포가 필요해요.'
          : '저장하지 못했습니다. 잠시 후 다시 눌러 주세요.'
      );
    } finally {
      setSavingId('');
    }
  };

  const doneCount = rows.filter((r) => {
    const amount = mode === 'month' ? r.billWon : r.partnerPayoutWon;
    return amount === 0 || Boolean(statusById[r.id]?.paidAt);
  }).length;
  const unpaidWon = rows.reduce((acc, r) => {
    const st = statusById[r.id];
    return st?.paidAt || r.billWon <= 0 ? acc : acc + r.billWon;
  }, 0);

  const periodLabel =
    mode === 'month'
      ? monthLabelFromPrefix(monthPrefix)
      : `${monthLabelFromPrefix(monthPrefix)} ${halfLabel(half)}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[15px] font-black text-fuchsia-300 tracking-wider">B2C 수수료 정산</p>
          <p className="text-[13px] text-zinc-400 font-bold mt-1">
            에어픽 앱 예약 · 출고 완료일 기준 · 수수료율은 부가세 포함{' '}
            <button
              type="button"
              onClick={() => setShowDetail((v) => !v)}
              className="text-zinc-500 underline underline-offset-2 hover:text-white"
            >
              {showDetail ? '접기' : '자세히'}
            </button>
          </p>
          {showDetail ? (
            <p className="text-[13px] text-zinc-500 font-bold mt-1.5 leading-relaxed max-w-xl">
              업체 홈페이지·현장 예약은 수수료 없음 · 2026-12-31 접수분까지 건당 5,000원,
              2027-01-01 접수분부터 정가(할증 포함)×업체 요율(1차 19.5%, 부가세 포함) · 12월 건당 5,000원은
              부가세 500원 별도 · 쿠폰·포인트는 에어픽 부담(청구에서 빼 줌) · 세무 처리는 세무사 확인 전
            </p>
          ) : null}
        </div>
        <div className="flex flex-col items-end gap-1.5">
          {hasOnline || mode === 'half' ? (
          <div className="flex items-center gap-1 bg-neutral-900/80 border border-neutral-800 rounded-xl p-1">
            {(['month', 'half'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => switchMode(m)}
                className={`px-2.5 py-1 rounded-lg text-[12px] font-black ${
                  mode === m ? 'bg-fuchsia-500/20 text-fuchsia-200' : 'text-zinc-400 hover:text-white'
                }`}
              >
                {m === 'month' ? '월별 · 현장 결제' : '반월 · 온라인 결제'}
              </button>
            ))}
          </div>
          ) : null}
          <div className="flex items-center gap-1 bg-neutral-900/80 border border-neutral-800 rounded-xl px-1.5 py-1">
            <button
              type="button"
              onClick={goPrev}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800"
              aria-label="이전 기간"
            >
              <ChevronLeft size={16} />
            </button>
            <span className="text-[15px] font-black text-white font-mono px-2 min-w-[5.5rem] text-center">
              {periodLabel}
            </span>
            <button
              type="button"
              disabled={!canGoNext}
              onClick={goNext}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 disabled:opacity-30"
              aria-label="다음 기간"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      </div>

      <p className="text-[13px] text-zinc-500 font-bold">
        {mode === 'month'
          ? '현장 결제 건 · 업체가 손님에게 받은 뒤 수수료 청구 (말일 기준 다음 달 5일 청구·10일 입금)'
          : `온라인 결제 건 · 토스페이먼츠 지급대행 · ${halfPayoutLabel(monthPrefix, half)}`}
      </p>

      {!started ? (
        <p className="text-[14px] text-zinc-500 font-bold py-6 text-center">
          {B2C_COMMISSION_START_YMD.slice(0, 7)}부터 집계합니다.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {mode === 'month' ? (
              <>
                <Kpi
                  label="청구할 돈 (부가세 포함)"
                  value={`${sum.billReceivableWon.toLocaleString()}원`}
                  sub={`${sum.count}건 · 건당 ${sum.flatCount} · 요율 ${sum.rateCount}`}
                  tone="fuchsia"
                />
                <Kpi
                  label="에어픽 줄 돈"
                  value={`${sum.billPayableWon.toLocaleString()}원`}
                  sub="쿠폰·포인트가 수수료보다 큰 업체"
                  tone={sum.billPayableWon > 0 ? 'amber' : undefined}
                />
              </>
            ) : (
              <>
                <Kpi
                  label="업체에 보낼 돈"
                  value={`${sum.partnerPayoutWon.toLocaleString()}원`}
                  sub="정가 − 수수료(부가세 포함)"
                  tone="fuchsia"
                />
                <Kpi
                  label="쿠폰·포인트 (에어픽 부담)"
                  value={`${(sum.couponWon + sum.pointWon).toLocaleString()}원`}
                  sub={`쿠폰 ${sum.couponWon.toLocaleString()} · 포인트 ${sum.pointWon.toLocaleString()}`}
                />
              </>
            )}
            <Kpi
              label="수수료 (부가세 포함)"
              value={`${sum.chargeWon.toLocaleString()}원`}
              sub={`그중 부가세 ${sum.vatWon.toLocaleString()}`}
            />
            <Kpi
              label={mode === 'month' ? '입금 확인' : '지급 완료'}
              value={`${doneCount}/${rows.length}곳`}
              sub={
                mode === 'month'
                  ? unpaidWon > 0
                    ? `아직 ${unpaidWon.toLocaleString()}원`
                    : '남은 금액 없음'
                  : `지급일 ${due.payDue.slice(5).replace('-', '/')}`
              }
              tone={
                mode === 'month' && unpaidWon > 0 && todayYmd > due.payDue ? 'amber' : undefined
              }
            />
          </div>
          {statusError ? (
            <p className="text-[13px] text-rose-300 font-bold">{statusError}</p>
          ) : null}

          {affiliateSum > 0 && mode === 'month' ? (
            <p className="text-[13px] text-zinc-500 font-bold">
              제휴 링크 고객할인 합 {affiliateSum.toLocaleString()}원 · 상세는 마케팅 제휴
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-zinc-500 font-bold">
              업체 {rows.length}곳 · 출고 완료가 바뀌면 숫자도 바뀌어요
            </p>
            <button
              type="button"
              disabled={sum.count === 0}
              onClick={() => exportCsv()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-black border border-neutral-700 text-zinc-200 hover:bg-neutral-800 disabled:opacity-40"
            >
              <Download size={14} />
              전체 CSV
            </button>
          </div>

          {rows.length === 0 ? (
            <p className="text-[14px] text-zinc-500 font-bold py-8 text-center">
              {mode === 'month'
                ? '이달 출고 완료된 에어픽(B2C) 현장 결제 예약이 없습니다.'
                : '이 기간에 출고 완료된 에어픽(B2C) 온라인 결제 예약이 없습니다.'}
            </p>
          ) : (
            <div className="space-y-2">
              {rows.map((row) => {
                const open = focusId === row.id;
                return (
                  <div
                    key={row.id}
                    className={`rounded-2xl border px-3.5 py-3 ${
                      open
                        ? 'border-fuchsia-500/40 bg-fuchsia-500/5'
                        : 'border-neutral-800 bg-[#121214]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setFocusId((p) => (p === row.id ? null : row.id))}
                      className="w-full text-left flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="text-[15px] font-black text-white truncate block">
                          {row.name}
                        </span>
                        <span className="text-[13px] text-zinc-500 font-bold font-mono">
                          {rowKindSummary(row)}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <NetAmount net={mode === 'month' ? row.billWon : row.partnerPayoutWon} payout={mode === 'half'} />
                        <span className="text-[13px] text-zinc-500 font-bold">
                          {open ? '접기' : '건별 · CSV'}
                        </span>
                      </div>
                    </button>

                    {mode === 'month' ? (
                      <div className="grid grid-cols-4 gap-2 mt-2.5">
                        <Mini label="수수료(부가세 포함)" value={row.chargeWon} accent />
                        <Mini label="그중 부가세" value={row.vatWon} />
                        <Mini label="쿠폰·포인트" value={row.couponWon + row.pointWon} minus />
                        <Mini label="청구 합계" value={row.billWon} green />
                      </div>
                    ) : (
                      <div className="grid grid-cols-4 gap-2 mt-2.5">
                        <Mini label="정가" value={row.listRevenue} />
                        <Mini label="수수료(부가세 포함)" value={row.chargeWon} accent />
                        <Mini label="쿠폰·포인트" value={row.couponWon + row.pointWon} minus />
                        <Mini label="보낼 돈" value={row.partnerPayoutWon} green />
                      </div>
                    )}

                    <StatusBar
                      mode={mode}
                      billWon={mode === 'month' ? row.billWon : row.partnerPayoutWon}
                      status={statusById[row.id]}
                      periodEnded={periodEnded}
                      todayYmd={todayYmd}
                      billDue={due.billDue}
                      payDue={due.payDue}
                      saving={savingId === row.id}
                      onSave={(patch) => saveStatus(row.id, patch)}
                    />

                    {open ? (
                      <div className="mt-3 space-y-2 border-t border-neutral-800 pt-3">
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => exportCsv(row.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-black border border-neutral-700 text-zinc-300 hover:bg-neutral-800"
                          >
                            <Download size={12} />
                            이 업체 CSV
                          </button>
                        </div>
                        {bookings.map((b) => (
                          <div
                            key={b.id}
                            className="rounded-xl bg-neutral-950/80 border border-neutral-800 px-2.5 py-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[13px] font-black text-white truncate">
                                  {b.carNumber}
                                </span>
                                <span
                                  className={`text-[12px] font-black px-1.5 py-0.5 rounded-md shrink-0 ${
                                    b.kind === 'flat'
                                      ? 'bg-sky-500/15 text-sky-300'
                                      : 'bg-fuchsia-500/15 text-fuchsia-300'
                                  }`}
                                >
                                  {commissionKindLabel(b.kind, b.rate)}
                                </span>
                              </span>
                              <span className="text-[13px] text-zinc-500 font-mono shrink-0">
                                접수 {b.createdYmd.slice(5)} · 출고 {b.exitYmd.slice(5)}
                              </span>
                            </div>
                            <div className="grid grid-cols-4 gap-1 mt-1.5 text-[13px] font-mono">
                              <span className="text-zinc-400">
                                정가 {b.baseWon.toLocaleString()}
                              </span>
                              <span className="text-fuchsia-300">
                                수수료 {b.feeWon.toLocaleString()}
                              </span>
                              <span className="text-zinc-500">
                                쿠폰·P{' '}
                                {b.couponWon + b.pointWon > 0
                                  ? `−${(b.couponWon + b.pointWon).toLocaleString()}`
                                  : '0'}
                              </span>
                              <span className="text-right">
                                <NetAmount net={b.netWon} small />
                              </span>
                            </div>
                            {b.estimatedPricing ? (
                              <p className="text-[13px] text-amber-500/80 font-bold mt-1">
                                정가·쿠폰 필드 없음 · totalPrice로 추정
                              </p>
                            ) : null}
                            {b.adjusted ? (
                              <p className="text-[13px] text-zinc-500 font-bold mt-1">
                                기본 요금 기준 · 서버 계산으로 정산
                              </p>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function rowKindSummary(row: B2cCommissionCompanyRow): string {
  const parts: string[] = [];
  if (row.flatCount > 0) parts.push(`건당 ${row.flatCount}건`);
  if (row.rateCount > 0) parts.push(`${rateLabelPercent(row.rate)}% ${row.rateCount}건`);
  return parts.join(' · ');
}

/** 양수 = 에어픽 받을 돈, 음수 = 에어픽 줄 돈 (payout이면 업체에 보낼 돈) */
function NetAmount({ net, small, payout }: { net: number; small?: boolean; payout?: boolean }) {
  const size = small ? 'text-[13px]' : 'text-[15px] font-black block';
  if (payout) {
    return <span className={`${size} text-emerald-300 font-mono`}>보낼 돈 {net.toLocaleString()}원</span>;
  }
  if (net < 0) {
    return (
      <span className={`${size} text-amber-300 font-mono`}>
        줄 돈 {Math.abs(net).toLocaleString()}원
      </span>
    );
  }
  return (
    <span className={`${size} text-fuchsia-300 font-mono`}>
      {small ? '받을 ' : ''}
      {net.toLocaleString()}원
    </span>
  );
}

function Kpi({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  tone?: 'fuchsia' | 'amber';
}) {
  const box =
    tone === 'fuchsia'
      ? 'bg-fuchsia-500/10 border-fuchsia-500/25'
      : tone === 'amber'
        ? 'bg-amber-500/10 border-amber-500/25'
        : 'bg-[#121214] border-neutral-800';
  const labelColor =
    tone === 'fuchsia' ? 'text-fuchsia-300' : tone === 'amber' ? 'text-amber-300' : 'text-zinc-400';
  const valueColor =
    tone === 'fuchsia' ? 'text-fuchsia-200' : tone === 'amber' ? 'text-amber-200' : 'text-white';
  return (
    <div className={`rounded-2xl border px-3 py-3 ${box}`}>
      <span className={`text-[13px] font-bold block ${labelColor}`}>{label}</span>
      <span className={`text-lg sm:text-xl font-black font-mono tracking-tight ${valueColor}`}>
        {value}
      </span>
      {sub ? (
        <span className="text-[13px] text-zinc-500 font-bold font-mono block mt-0.5">{sub}</span>
      ) : null}
    </div>
  );
}

function Mini({
  label,
  value,
  accent,
  green,
  minus,
}: {
  label: string;
  value: number;
  accent?: boolean;
  green?: boolean;
  minus?: boolean;
}) {
  return (
    <div>
      <span className="text-[13px] text-zinc-500 font-bold block">{label}</span>
      <span
        className={`text-[15px] font-black font-mono ${
          accent ? 'text-fuchsia-300' : green ? 'text-emerald-300' : 'text-zinc-200'
        }`}
      >
        {minus && value > 0 ? '−' : ''}
        {value.toLocaleString()}
      </span>
    </div>
  );
}

/** 업체별 청구·입금(지급) 단계 — 월별: 청구함 → 입금 확인, 반월·줄 돈: 지급 완료 한 번 */
function StatusBar({
  mode,
  billWon,
  status,
  periodEnded,
  todayYmd,
  billDue,
  payDue,
  saving,
  onSave,
}: {
  mode: 'month' | 'half';
  billWon: number;
  status?: HqSettlementStatus;
  periodEnded: boolean;
  todayYmd: string;
  billDue: string;
  payDue: string;
  saving: boolean;
  onSave: (patch: Pick<HqSettlementStatus, 'billedAt' | 'billedWon' | 'paidAt' | 'paidWon'>) => void;
}) {
  const now = () => new Date().toISOString();
  const chip = (text: string, tone: 'zinc' | 'amber' | 'rose' | 'emerald' | 'fuchsia') => {
    const cls = {
      zinc: 'bg-neutral-800 text-zinc-300',
      amber: 'bg-amber-500/15 text-amber-300',
      rose: 'bg-rose-500/15 text-rose-300',
      emerald: 'bg-emerald-500/15 text-emerald-300',
      fuchsia: 'bg-fuchsia-500/15 text-fuchsia-200',
    }[tone];
    return (
      <span key={text} className={`text-[12px] font-black px-2 py-0.5 rounded-md ${cls}`}>
        {text}
      </span>
    );
  };
  const button = (label: string, onClick: () => void, primary = true) => (
    <button
      type="button"
      disabled={saving}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`px-2.5 py-1 rounded-lg text-[12px] font-black border disabled:opacity-40 ${
        primary
          ? 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-100 hover:bg-fuchsia-500/25'
          : 'border-neutral-700 text-zinc-400 hover:text-white'
      }`}
    >
      {saving ? '저장 중…' : label}
    </button>
  );

  const chips: ReactElement[] = [];
  const actions: ReactElement[] = [];
  const paid = Boolean(status?.paidAt);
  const billed = Boolean(status?.billedAt);

  if (billWon === 0) {
    chips.push(chip('정산할 금액 없음', 'zinc'));
  } else if (!periodEnded) {
    chips.push(chip(mode === 'month' ? '기간이 끝나면 청구' : '기간이 끝나면 지급', 'zinc'));
  } else if (paid) {
    chips.push(
      chip(
        `${mode === 'month' && billWon > 0 ? '입금 확인' : '지급 완료'} ${kstMd(status?.paidAt)}`,
        'emerald'
      )
    );
    if (status?.paidWon != null && status.paidWon !== Math.abs(billWon)) {
      chips.push(chip(`확인 때 ${status.paidWon.toLocaleString()}원 · 지금 ${Math.abs(billWon).toLocaleString()}원`, 'amber'));
    }
    actions.push(button('되돌리기', () => onSave({ paidAt: null, paidWon: null }), false));
  } else if (mode === 'half' || billWon < 0) {
    // 에어픽이 보내는 돈 — 한 번에 「지급 완료」
    chips.push(chip(`에어픽이 ${Math.abs(billWon).toLocaleString()}원 보낼 차례`, 'fuchsia'));
    if (todayYmd > payDue) chips.push(chip('지급일 지남', 'rose'));
    actions.push(button('지급 완료', () => onSave({ paidAt: now(), paidWon: Math.abs(billWon) })));
  } else if (billed) {
    chips.push(chip(`청구 ${kstMd(status?.billedAt)} · ${Number(status?.billedWon || 0).toLocaleString()}원`, 'fuchsia'));
    if (status?.billedWon != null && status.billedWon !== billWon) {
      chips.push(chip(`청구 뒤 금액 바뀜 · 지금 ${billWon.toLocaleString()}원`, 'amber'));
    }
    if (todayYmd > payDue) chips.push(chip('미입금', 'rose'));
    actions.push(button('되돌리기', () => onSave({ billedAt: null, billedWon: null }), false));
    actions.push(button('입금 확인', () => onSave({ paidAt: now(), paidWon: billWon })));
  } else {
    chips.push(chip(`청구 전 · ${billDue.slice(5).replace('-', '/')}까지`, todayYmd > billDue ? 'rose' : 'zinc'));
    actions.push(button('청구함', () => onSave({ billedAt: now(), billedWon: billWon })));
  }

  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-800/70 pt-2.5">
      <div className="flex flex-wrap items-center gap-1.5">{chips}</div>
      {actions.length ? <div className="flex items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}
