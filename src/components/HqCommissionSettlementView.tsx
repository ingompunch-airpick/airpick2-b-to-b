/**
 * 본사 대시보드 · 정산 탭 — 업체별 월 정산서 (계약서 제17조③, 2026-12-03 대표 최종)
 * 지난달 1일~말일 출고 완료분(B2C)을 한 장으로:
 * - 업체 → 에어픽, 다음 달 5일까지: 현장 결제 수수료(건당 5,000원 + 부가세) + 월 이용료 등
 * - 에어픽 → 업체, 다음 달 10일: 온라인 결제 이용요금 − 수수료(부가세 포함) + 현장 결제 할인·포인트 보전 ± 조정
 *   5일까지 안 낸 금액은 10일 지급액에서 뺀다.
 * 지급: 지급대행 없이 에어픽 계좌에서 직접 이체(2026-12-05 대표 결정) — 업체 계좌는 본사 전용 문서에 두고,
 *   「이체 목록」 CSV를 은행 대량이체에 옮겨 붙인다.
 */
import { useEffect, useMemo, useState, type ReactElement } from 'react';
import { ChevronLeft, ChevronRight, Copy, Download } from 'lucide-react';
import type { Company, Reservation } from '../types';
import { getKSTDateOnlyString, toKSTDateOnlyString } from '../utils/kstDate';
import {
  saveSettlementStatus,
  subscribeSettlementStatus,
  type HqSettlementPatch,
  type HqSettlementStatus,
} from '../lib/hqSettlementStatus';
import { monthLabelFromPrefix, shiftMonthPrefix } from '../utils/hqAnalytics';
import { savePayoutAccount, subscribePayoutAccounts } from '../lib/hqPrivateFirestore';
import {
  B2C_COMMISSION_START_YMD,
  buildCommissionCsv,
  buildMonthlyStatementRows,
  buildPayoutCsv,
  buildStatementText,
  commissionKindLabel,
  downloadCommissionCsv,
  hasPayoutAccount,
  listMonthStatementBookings,
  monthPeriod,
  rateLabelPercent,
  settleStatement,
  statementSchedule,
  sumAffiliateCustomerDiscountInMonth,
  sumMonthlyStatements,
  type MonthlyStatementRow,
  type PayoutAccount,
  type StatementExtras,
} from '../utils/b2cCommission';

type Props = {
  reservations: Reservation[];
  companies: Company[];
  monthPrefix: string;
  onMonthPrefixChange: (next: string) => void;
};

/** ISO 시각 → 한국 날짜 「12/5」 */
function kstMd(iso?: string | null): string {
  const ymd = toKSTDateOnlyString(iso || '');
  if (!ymd) return '';
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
}

/** 「2027-01-05」 → 「1/5」 */
function ymdMd(ymd: string): string {
  return `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;
}

const won = (n: number) => `${n.toLocaleString()}원`;

export default function HqCommissionSettlementView({
  reservations,
  companies,
  monthPrefix,
  onMonthPrefixChange,
}: Props) {
  const todayYmd = getKSTDateOnlyString();
  const monthMax = todayYmd.slice(0, 7);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [showDetail, setShowDetail] = useState(false);
  const [statusById, setStatusById] = useState<Record<string, HqSettlementStatus>>({});
  const [statusError, setStatusError] = useState('');
  const [savingId, setSavingId] = useState('');
  const [copiedId, setCopiedId] = useState('');
  const [accounts, setAccounts] = useState<Record<string, PayoutAccount>>({});
  const [accountSavingId, setAccountSavingId] = useState('');

  useEffect(() => {
    try {
      return subscribePayoutAccounts(
        (map) => setAccounts(map),
        () => setStatusError('업체 지급 계좌를 불러오지 못했습니다.')
      );
    } catch {
      return undefined;
    }
  }, []);

  const saveAccount = async (companyId: string, account: PayoutAccount) => {
    setAccountSavingId(companyId);
    setStatusError('');
    try {
      await savePayoutAccount(companyId, account);
    } catch (err) {
      setStatusError(
        err instanceof Error && /permission/i.test(err.message)
          ? '계좌 저장 권한이 없습니다. 규칙(firestore:rules) 배포가 필요해요.'
          : '계좌를 저장하지 못했습니다. 잠시 후 다시 눌러 주세요.'
      );
    } finally {
      setAccountSavingId('');
    }
  };

  const started = monthPrefix >= B2C_COMMISSION_START_YMD.slice(0, 7);
  const schedule = statementSchedule(monthPrefix);
  const monthEnded = todayYmd > schedule.endYmd;

  useEffect(() => {
    setStatusById({});
    setStatusError('');
    try {
      return subscribeSettlementStatus(
        monthPrefix,
        (map) => setStatusById(map),
        () => setStatusError('정산 기록을 불러오지 못했습니다.')
      );
    } catch {
      setStatusError('정산 기록을 불러오지 못했습니다.');
      return undefined;
    }
  }, [monthPrefix]);

  const extras = useMemo(() => {
    const out: Record<string, StatementExtras> = {};
    for (const [id, st] of Object.entries(statusById)) {
      out[id] = { otherChargeWon: st.otherChargeWon, adjustWon: st.adjustWon };
    }
    return out;
  }, [statusById]);

  const rows = useMemo(
    () => (started ? buildMonthlyStatementRows(reservations, monthPrefix, companies, extras) : []),
    [started, reservations, monthPrefix, companies, extras]
  );
  const settled = useMemo(
    () => rows.map((row) => ({ row, settlement: settleStatement(row, Boolean(statusById[row.id]?.paidAt)) })),
    [rows, statusById]
  );
  const sum = useMemo(() => sumMonthlyStatements(rows), [rows]);
  const payoutTotal = settled.reduce((acc, s) => acc + s.settlement.payoutWon, 0);
  const unpaidDue = rows.reduce((acc, r) => (statusById[r.id]?.paidAt ? acc : acc + r.dueWon), 0);
  const payoutDone = settled.filter((s) => s.settlement.payoutWon > 0 && statusById[s.row.id]?.payoutAt).length;
  const payoutTargets = settled.filter((s) => s.settlement.payoutWon > 0).length;
  const missingAccounts = settled.filter(
    (s) => s.settlement.payoutWon > 0 && !hasPayoutAccount(accounts[s.row.id])
  ).length;
  const affiliateSum = useMemo(
    () => sumAffiliateCustomerDiscountInMonth(reservations, monthPrefix),
    [reservations, monthPrefix]
  );
  const bookings = useMemo(
    () => (focusId ? listMonthStatementBookings(reservations, monthPrefix, focusId, companies) : []),
    [focusId, reservations, monthPrefix, companies]
  );

  const phase =
    !monthEnded
      ? { text: `${Number(monthPrefix.slice(5, 7))}월 출고분 집계 중 · 말일에 마감`, tone: 'zinc' as const }
      : todayYmd <= schedule.dueYmd
        ? { text: `업체 납부 기간 · ${ymdMd(schedule.dueYmd)}까지`, tone: 'fuchsia' as const }
        : todayYmd <= schedule.payYmd
          ? { text: `지급 준비 · ${ymdMd(schedule.payYmd)} 지급`, tone: 'fuchsia' as const }
          : { text: '지급일 지남', tone: payoutDone < payoutTargets ? ('rose' as const) : ('zinc' as const) };

  const saveStatus = async (companyId: string, patch: HqSettlementPatch) => {
    setSavingId(companyId);
    setStatusError('');
    try {
      await saveSettlementStatus(monthPrefix, companyId, patch);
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

  const copyStatement = async (row: MonthlyStatementRow) => {
    const st = statusById[row.id];
    const text = buildStatementText(row, monthPrefix, {
      otherMemo: st?.otherChargeMemo || undefined,
      adjustMemo: st?.adjustMemo || undefined,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(row.id);
      window.setTimeout(() => setCopiedId((p) => (p === row.id ? '' : p)), 2000);
      if (!st?.billedAt) {
        await saveStatus(row.id, { billedAt: new Date().toISOString(), billedWon: row.payoutBaseWon - row.dueWon });
      }
    } catch {
      setStatusError('복사하지 못했습니다. 브라우저 권한을 확인해 주세요.');
    }
  };

  const exportBookingsCsv = (companyId?: string) => {
    const list = listMonthStatementBookings(reservations, monthPrefix, companyId, companies);
    if (list.length === 0) return;
    downloadCommissionCsv(
      `airpick-statement-${monthPrefix}-${companyId || 'all'}.csv`,
      buildCommissionCsv(list, monthPeriod(monthPrefix))
    );
  };

  const exportPayoutCsv = () => {
    downloadCommissionCsv(`airpick-payout-${monthPrefix}.csv`, buildPayoutCsv(settled, monthPrefix, accounts));
  };

  const goPrev = () => {
    setFocusId(null);
    onMonthPrefixChange(shiftMonthPrefix(monthPrefix, -1));
  };
  const goNext = () => {
    if (monthPrefix >= monthMax) return;
    setFocusId(null);
    onMonthPrefixChange(shiftMonthPrefix(monthPrefix, 1));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[15px] font-black text-fuchsia-300 tracking-wider">업체 월 정산</p>
          <p className="text-[13px] text-zinc-400 font-bold mt-1">
            에어픽 앱 예약 · 출고 완료일 기준 · 다음 달 5일 납부 · 10일 지급{' '}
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
              업체가 5일까지 낼 돈 = 현장 결제 수수료(건당 5,000원 + 부가세) + 월 이용료 등 · 에어픽이 10일에 줄 돈 =
              온라인 결제 이용요금 − 수수료(요율, 부가세 포함) + 현장 결제 손님이 쓴 에어픽 할인·포인트 ± 조정 · 5일까지 안
              낸 돈은 10일 지급액에서 뺌 · 온라인 결제의 쿠폰·포인트는 에어픽 부담 · 휴일이면 다음 영업일 · 이의는 지급일부터
              7일 · 지급은 지급대행 없이 에어픽 계좌에서 직접 이체(「이체 목록」을 은행 대량이체에 옮겨 붙임) · 세무 처리는 세무사 확인 전
            </p>
          ) : null}
        </div>
        <div className="flex items-center gap-1 bg-neutral-900/80 border border-neutral-800 rounded-xl px-1.5 py-1">
          <button
            type="button"
            onClick={goPrev}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800"
            aria-label="이전 달"
          >
            <ChevronLeft size={16} />
          </button>
          <span className="text-[15px] font-black text-white font-mono px-2 min-w-[5.5rem] text-center">
            {monthLabelFromPrefix(monthPrefix)}
          </span>
          <button
            type="button"
            disabled={monthPrefix >= monthMax}
            onClick={goNext}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 disabled:opacity-30"
            aria-label="다음 달"
          >
            <ChevronRight size={16} />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Chip text={`${Number(monthPrefix.slice(5, 7))}월 출고분`} tone="zinc" />
        <Chip text={`${ymdMd(schedule.dueYmd)} 업체 납부 마감`} tone="zinc" />
        <Chip text={`${ymdMd(schedule.payYmd)} 지급`} tone="zinc" />
        <Chip text={`지금: ${phase.text}`} tone={phase.tone} />
      </div>

      {!started ? (
        <p className="text-[14px] text-zinc-500 font-bold py-6 text-center">
          {B2C_COMMISSION_START_YMD.slice(0, 7)}부터 집계합니다.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Kpi
              label={`${ymdMd(schedule.payYmd)} 지급할 돈`}
              value={won(payoutTotal)}
              sub={`지급 완료 ${payoutDone}/${payoutTargets}곳`}
              tone="fuchsia"
            />
            <Kpi
              label={`${ymdMd(schedule.dueYmd)}까지 받을 돈`}
              value={won(sum.dueWon)}
              sub={`현장 수수료 ${won(sum.onsiteChargeWon)} · 이용료 등 ${won(sum.otherChargeWon)}`}
            />
            <Kpi
              label="아직 안 낸 돈"
              value={won(unpaidDue)}
              sub={unpaidDue > 0 ? '납부 확인 전 · 10일 지급에서 차감' : '남은 금액 없음'}
              tone={unpaidDue > 0 && todayYmd > schedule.dueYmd ? 'amber' : undefined}
            />
            <Kpi
              label="수수료 (부가세 포함)"
              value={won(sum.onlineFeeWon + sum.onsiteChargeWon)}
              sub={`온라인 ${sum.onlineCount}건 · 현장 ${sum.onsiteCount}건 · 할인·P ${won(
                sum.onlineDiscountWon + sum.onsiteDiscountWon
              )}`}
            />
          </div>
          {statusError ? <p className="text-[13px] text-rose-300 font-bold">{statusError}</p> : null}

          {affiliateSum > 0 ? (
            <p className="text-[13px] text-zinc-500 font-bold">
              제휴 링크 고객할인 합 {affiliateSum.toLocaleString()}원 · 상세는 마케팅 제휴
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[13px] text-zinc-500 font-bold">
              업체 {rows.length}곳 · 출고 완료가 바뀌면 숫자도 바뀌어요
              {missingAccounts > 0 ? (
                <span className="text-amber-300"> · 지급 계좌 없는 업체 {missingAccounts}곳</span>
              ) : null}
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={payoutTargets === 0}
                onClick={exportPayoutCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-black border border-fuchsia-500/40 text-fuchsia-100 bg-fuchsia-500/10 hover:bg-fuchsia-500/20 disabled:opacity-40"
              >
                <Download size={14} />
                이체 목록
              </button>
              <button
                type="button"
                disabled={sum.onlineCount + sum.onsiteCount === 0}
                onClick={() => exportBookingsCsv()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[12px] font-black border border-neutral-700 text-zinc-200 hover:bg-neutral-800 disabled:opacity-40"
              >
                <Download size={14} />
                건별 CSV
              </button>
            </div>
          </div>

          {rows.some((row) => row.rate == null && row.onlineCount > 0) && (
            <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[13px] font-bold text-rose-300">
              수수료율을 안 넣은 업체가 있어요:{' '}
              {rows
                .filter((row) => row.rate == null && row.onlineCount > 0)
                .map((row) => row.name)
                .join(', ')}
              . 이 업체의 온라인 결제 수수료는 0원으로 잡혀 있어요. 업체 관리에서 B2C 수수료율을 넣어 주세요.
            </p>
          )}

          {rows.length === 0 ? (
            <p className="text-[14px] text-zinc-500 font-bold py-8 text-center">
              이달 출고 완료된 에어픽(B2C) 예약이 없습니다.
            </p>
          ) : (
            <div className="space-y-2">
              {settled.map(({ row, settlement }) => {
                const open = focusId === row.id;
                const st = statusById[row.id];
                return (
                  <div
                    key={row.id}
                    className={`rounded-2xl border px-3.5 py-3 ${
                      open ? 'border-fuchsia-500/40 bg-fuchsia-500/5' : 'border-neutral-800 bg-[#121214]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setFocusId((p) => (p === row.id ? null : row.id))}
                      className="w-full text-left flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <span className="text-[15px] font-black text-white truncate block">{row.name}</span>
                        <span className="text-[13px] text-zinc-500 font-bold font-mono">{rowSummary(row)}</span>
                        <span
                          className={`text-[13px] font-bold block ${
                            hasPayoutAccount(accounts[row.id])
                              ? 'text-zinc-500'
                              : settlement.payoutWon > 0
                                ? 'text-amber-300'
                                : 'text-zinc-600'
                          }`}
                        >
                          {accountLabel(accounts[row.id])}
                        </span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-[15px] font-black font-mono text-emerald-300 block">
                          지급 {won(settlement.payoutWon)}
                        </span>
                        <span className="text-[13px] text-zinc-500 font-bold">
                          {row.dueWon > 0 ? `납부 ${won(row.dueWon)} · ` : ''}
                          {open ? '접기' : '자세히'}
                        </span>
                      </div>
                    </button>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2.5">
                      <Mini label="온라인 업체 몫" value={row.onlinePayoutWon} />
                      <Mini label="할인·포인트 보전" value={row.onsiteDiscountWon} />
                      <Mini label="업체가 낼 돈(5일)" value={row.dueWon} accent />
                      <Mini label="10일 지급" value={settlement.payoutWon} green />
                    </div>

                    <StatusBar
                      row={row}
                      settlement={settlement}
                      status={st}
                      monthEnded={monthEnded}
                      todayYmd={todayYmd}
                      dueYmd={schedule.dueYmd}
                      payYmd={schedule.payYmd}
                      saving={savingId === row.id}
                      copied={copiedId === row.id}
                      onSave={(patch) => saveStatus(row.id, patch)}
                      onCopy={() => copyStatement(row)}
                    />

                    {open ? (
                      <div className="mt-3 space-y-3 border-t border-neutral-800 pt-3">
                        <PayoutAccountEditor
                          key={`acc-${row.id}-${JSON.stringify(accounts[row.id] || {})}`}
                          account={accounts[row.id]}
                          saving={accountSavingId === row.id}
                          onSave={(account) => saveAccount(row.id, account)}
                        />
                        <ExtrasEditor
                          key={`${monthPrefix}-${row.id}-${st?.updatedAt || ''}`}
                          status={st}
                          saving={savingId === row.id}
                          onSave={(patch) => saveStatus(row.id, patch)}
                        />
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => exportBookingsCsv(row.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-black border border-neutral-700 text-zinc-300 hover:bg-neutral-800"
                          >
                            <Download size={12} />
                            이 업체 건별 CSV
                          </button>
                        </div>
                        {bookings.length === 0 ? (
                          <p className="text-[13px] text-zinc-500 font-bold">이달 출고 완료 예약 없음</p>
                        ) : null}
                        {bookings.map((b) => (
                          <div
                            key={b.id}
                            className="rounded-xl bg-neutral-950/80 border border-neutral-800 px-2.5 py-2"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 min-w-0">
                                <span className="text-[13px] font-black text-white truncate">{b.carNumber}</span>
                                <span
                                  className={`text-[12px] font-black px-1.5 py-0.5 rounded-md shrink-0 ${
                                    b.online ? 'bg-fuchsia-500/15 text-fuchsia-300' : 'bg-sky-500/15 text-sky-300'
                                  }`}
                                >
                                  {b.online ? '온라인' : '현장'} · {commissionKindLabel(b.kind, b.rate)}
                                </span>
                              </span>
                              <span className="text-[13px] text-zinc-500 font-mono shrink-0">
                                접수 {b.createdYmd.slice(5)} · 출고 {b.exitYmd.slice(5)}
                              </span>
                            </div>
                            {b.online && b.paymentId ? (
                              <p className="text-[12px] text-zinc-500 font-mono mt-1 truncate">
                                결제번호 {b.paymentId} · {b.paidWon.toLocaleString()}원
                                {b.paidYmd ? ` · ${b.paidYmd.slice(5)} 결제` : ''}
                              </p>
                            ) : null}
                            <div className="grid grid-cols-4 gap-1 mt-1.5 text-[13px] font-mono">
                              <span className="text-zinc-400">정가 {b.baseWon.toLocaleString()}</span>
                              <span className="text-fuchsia-300">수수료 {b.feeWon.toLocaleString()}</span>
                              <span className="text-zinc-500">
                                할인·P{' '}
                                {b.couponWon + b.pointWon > 0
                                  ? (b.couponWon + b.pointWon).toLocaleString()
                                  : '0'}
                              </span>
                              <span className="text-right text-emerald-300">
                                {b.online ? `업체 몫 ${b.partnerPayoutWon.toLocaleString()}` : ''}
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

/** 「국민 123-45-6789 홍길동」, 없으면 안내 */
function accountLabel(a?: PayoutAccount): string {
  if (!hasPayoutAccount(a)) return '지급 계좌 없음 · 자세히에서 입력';
  return `${a?.payoutBank} ${a?.payoutAccount} ${a?.payoutHolder}`;
}

function rowSummary(row: MonthlyStatementRow): string {
  const parts: string[] = [];
  if (row.onlineCount > 0)
    parts.push(`온라인 ${row.onlineCount}건 · ${row.rate == null ? '요율 미입력' : `${rateLabelPercent(row.rate)}%`}`);
  if (row.onsiteCount > 0) parts.push(`현장 ${row.onsiteCount}건`);
  if (row.otherChargeWon > 0) parts.push('이용료 등');
  if (row.adjustWon !== 0) parts.push('조정');
  return parts.join(' · ') || '예약 없음';
}

type ChipTone = 'zinc' | 'amber' | 'rose' | 'emerald' | 'fuchsia';

function Chip({ text, tone }: { text: string; tone: ChipTone }) {
  const cls = {
    zinc: 'bg-neutral-800 text-zinc-300',
    amber: 'bg-amber-500/15 text-amber-300',
    rose: 'bg-rose-500/15 text-rose-300',
    emerald: 'bg-emerald-500/15 text-emerald-300',
    fuchsia: 'bg-fuchsia-500/15 text-fuchsia-200',
  }[tone];
  return <span className={`text-[12px] font-black px-2 py-0.5 rounded-md ${cls}`}>{text}</span>;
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
      <span className={`text-lg sm:text-xl font-black font-mono tracking-tight ${valueColor}`}>{value}</span>
      {sub ? <span className="text-[13px] text-zinc-500 font-bold font-mono block mt-0.5">{sub}</span> : null}
    </div>
  );
}

function Mini({
  label,
  value,
  accent,
  green,
}: {
  label: string;
  value: number;
  accent?: boolean;
  green?: boolean;
}) {
  return (
    <div>
      <span className="text-[13px] text-zinc-500 font-bold block">{label}</span>
      <span
        className={`text-[15px] font-black font-mono ${
          accent ? 'text-fuchsia-300' : green ? 'text-emerald-300' : 'text-zinc-200'
        }`}
      >
        {value < 0 ? '−' : ''}
        {Math.abs(value).toLocaleString()}
      </span>
    </div>
  );
}

/** 업체별 단계 — 정산서 보냄 · 5일 납부 확인 · 10일 지급 완료 */
function StatusBar({
  row,
  settlement,
  status,
  monthEnded,
  todayYmd,
  dueYmd,
  payYmd,
  saving,
  copied,
  onSave,
  onCopy,
}: {
  row: MonthlyStatementRow;
  settlement: ReturnType<typeof settleStatement>;
  status?: HqSettlementStatus;
  monthEnded: boolean;
  todayYmd: string;
  dueYmd: string;
  payYmd: string;
  saving: boolean;
  copied: boolean;
  onSave: (patch: HqSettlementPatch) => void;
  onCopy: () => void;
}) {
  const now = () => new Date().toISOString();
  const button = (label: string, onClick: () => void, primary = true, icon?: ReactElement) => (
    <button
      key={label}
      type="button"
      disabled={saving}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[12px] font-black border disabled:opacity-40 ${
        primary
          ? 'border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-100 hover:bg-fuchsia-500/25'
          : 'border-neutral-700 text-zinc-400 hover:text-white'
      }`}
    >
      {icon}
      {saving ? '저장 중…' : label}
    </button>
  );

  const chips: ReactElement[] = [];
  const actions: ReactElement[] = [];

  if (!monthEnded) {
    chips.push(<Chip key="open" text="이달 집계 중 · 말일 뒤 정산" tone="zinc" />);
  } else {
    // 정산서
    if (status?.billedAt) chips.push(<Chip key="billed" text={`정산서 보냄 ${kstMd(status.billedAt)}`} tone="zinc" />);
    actions.push(button(copied ? '복사됨' : '정산서 복사', onCopy, false, <Copy size={12} />));

    // 5일 납부
    if (row.dueWon > 0) {
      if (status?.paidAt) {
        chips.push(<Chip key="paid" text={`납부 확인 ${kstMd(status.paidAt)}`} tone="emerald" />);
        if (status.paidWon != null && status.paidWon !== row.dueWon) {
          chips.push(
            <Chip key="paid-diff" text={`확인 때 ${won(status.paidWon)} · 지금 ${won(row.dueWon)}`} tone="amber" />
          );
        }
        actions.push(button('납부 되돌리기', () => onSave({ paidAt: null, paidWon: null }), false));
      } else {
        chips.push(
          todayYmd > dueYmd ? (
            <Chip key="due" text={`미납 ${won(row.dueWon)} → 10일 지급에서 차감`} tone="rose" />
          ) : (
            <Chip key="due" text={`${ymdMd(dueYmd)}까지 납부 ${won(row.dueWon)}`} tone="fuchsia" />
          )
        );
        actions.push(button('납부 확인', () => onSave({ paidAt: now(), paidWon: row.dueWon })));
      }
    }

    // 10일 지급
    if (settlement.payoutWon > 0) {
      if (status?.payoutAt) {
        chips.push(<Chip key="payout" text={`지급 완료 ${kstMd(status.payoutAt)}`} tone="emerald" />);
        if (status.payoutWon != null && status.payoutWon !== settlement.payoutWon) {
          chips.push(
            <Chip
              key="payout-diff"
              text={`지급 때 ${won(status.payoutWon)} · 지금 ${won(settlement.payoutWon)}`}
              tone="amber"
            />
          );
        }
        actions.push(button('지급 되돌리기', () => onSave({ payoutAt: null, payoutWon: null }), false));
      } else {
        chips.push(
          <Chip
            key="payout"
            text={`${ymdMd(payYmd)} 지급 ${won(settlement.payoutWon)}${
              settlement.deductedWon > 0 ? ` (미납 ${won(settlement.deductedWon)} 뺌)` : ''
            }`}
            tone={todayYmd > payYmd ? 'rose' : 'fuchsia'}
          />
        );
        actions.push(button('지급 완료', () => onSave({ payoutAt: now(), payoutWon: settlement.payoutWon })));
      }
    } else if (row.dueWon === 0 && row.payoutBaseWon <= 0) {
      chips.push(<Chip key="none" text="정산할 금액 없음" tone="zinc" />);
    }

    if (settlement.stillOwedWon > 0) {
      chips.push(<Chip key="owed" text={`업체가 더 낼 돈 ${won(settlement.stillOwedWon)}`} tone="amber" />);
    }
  }

  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-neutral-800/70 pt-2.5">
      <div className="flex flex-wrap items-center gap-1.5">{chips}</div>
      {actions.length ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

/** 월 이용료 등 · 조정 — 손으로 넣는 값 */
function ExtrasEditor({
  status,
  saving,
  onSave,
}: {
  status?: HqSettlementStatus;
  saving: boolean;
  onSave: (patch: HqSettlementPatch) => void;
}) {
  const [other, setOther] = useState(status?.otherChargeWon ? String(status.otherChargeWon) : '');
  const [otherMemo, setOtherMemo] = useState(status?.otherChargeMemo || '');
  const [adjust, setAdjust] = useState(status?.adjustWon ? String(status.adjustWon) : '');
  const [adjustMemo, setAdjustMemo] = useState(status?.adjustMemo || '');

  const toWon = (v: string, allowMinus: boolean): number | null => {
    const cleaned = v.replace(/[^\d-]/g, '');
    if (!cleaned || cleaned === '-') return null;
    const n = parseInt(cleaned, 10);
    if (!Number.isFinite(n)) return null;
    return allowMinus ? n : Math.max(0, n);
  };

  const input =
    'w-full rounded-lg bg-neutral-950 border border-neutral-800 px-2.5 py-1.5 text-[13px] font-bold text-white placeholder:text-zinc-600 focus:outline-none focus:border-fuchsia-500/50';

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[7rem_1fr] gap-2 items-center">
        <span className="text-[13px] text-zinc-400 font-bold">월 이용료 등</span>
        <div className="grid grid-cols-2 gap-2">
          <input
            inputMode="numeric"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            placeholder="원 (부가세 포함)"
            className={input}
          />
          <input
            value={otherMemo}
            maxLength={60}
            onChange={(e) => setOtherMemo(e.target.value)}
            placeholder="메모 (정산서에 나감)"
            className={input}
          />
        </div>
        <span className="text-[13px] text-zinc-400 font-bold">조정 (±)</span>
        <div className="grid grid-cols-2 gap-2">
          <input
            inputMode="numeric"
            value={adjust}
            onChange={(e) => setAdjust(e.target.value)}
            placeholder="원 · 덜 주면 앞에 −"
            className={input}
          />
          <input
            value={adjustMemo}
            maxLength={60}
            onChange={(e) => setAdjustMemo(e.target.value)}
            placeholder="메모 (예: 11월 이의 차액)"
            className={input}
          />
        </div>
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() =>
            onSave({
              otherChargeWon: toWon(other, false),
              otherChargeMemo: otherMemo.trim() || null,
              adjustWon: toWon(adjust, true),
              adjustMemo: adjustMemo.trim() || null,
            })
          }
          className="px-3 py-1.5 rounded-lg text-[12px] font-black border border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-100 hover:bg-fuchsia-500/25 disabled:opacity-40"
        >
          {saving ? '저장 중…' : '저장'}
        </button>
      </div>
    </div>
  );
}

/** 업체 지급 계좌 — 은행·계좌번호·예금주 (본사만 보는 문서) */
function PayoutAccountEditor({
  account,
  saving,
  onSave,
}: {
  account?: PayoutAccount;
  saving: boolean;
  onSave: (account: PayoutAccount) => void;
}) {
  const [bank, setBank] = useState(account?.payoutBank || '');
  const [number, setNumber] = useState(account?.payoutAccount || '');
  const [holder, setHolder] = useState(account?.payoutHolder || '');
  const input =
    'w-full rounded-lg bg-neutral-950 border border-neutral-800 px-2.5 py-1.5 text-[13px] font-bold text-white placeholder:text-zinc-600 focus:outline-none focus:border-fuchsia-500/50';
  const changed =
    bank.trim() !== (account?.payoutBank || '') ||
    number.replace(/[^0-9-]/g, '') !== (account?.payoutAccount || '') ||
    holder.trim() !== (account?.payoutHolder || '');
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[7rem_1fr] gap-2 items-center">
        <span className="text-[13px] text-zinc-400 font-bold">지급 계좌</span>
        <div className="grid grid-cols-3 gap-2">
          <input value={bank} maxLength={30} onChange={(e) => setBank(e.target.value)} placeholder="은행 (예: 국민)" className={input} />
          <input
            inputMode="numeric"
            value={number}
            maxLength={30}
            onChange={(e) => setNumber(e.target.value.replace(/[^0-9-]/g, ''))}
            placeholder="계좌번호"
            className={input}
          />
          <input value={holder} maxLength={40} onChange={(e) => setHolder(e.target.value)} placeholder="예금주" className={input} />
        </div>
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving || !changed}
          onClick={() => onSave({ payoutBank: bank, payoutAccount: number, payoutHolder: holder })}
          className="px-3 py-1.5 rounded-lg text-[12px] font-black border border-fuchsia-500/40 bg-fuchsia-500/15 text-fuchsia-100 hover:bg-fuchsia-500/25 disabled:opacity-40"
        >
          {saving ? '저장 중…' : '계좌 저장'}
        </button>
      </div>
    </div>
  );
}
