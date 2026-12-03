import { useEffect, useMemo, useState } from 'react';
import type { Reservation } from '../types';
import {
  aggregateAirpickShortPaths,
  aggregateBookingFunnel,
  aggregateDeviceSplit,
  aggregateLandingPages,
  aggregatePowerLinkQueries,
  type ShortPathPeriod,
} from '../utils/airpickShortPathStats';
import { getKSTDateOnlyString } from '../utils/kstDate';
import {
  fetchB2cFunnelDays,
  fetchB2cLandingDays,
  fetchB2cShortPathDays,
  sumB2cShortPathVisits,
  type B2cFunnelDayStat,
  type B2cLandingDayStat,
  type B2cShortPathDayStat,
} from '../lib/b2cShortPathStatsFirestore';

const PERIODS: { id: ShortPathPeriod; label: string }[] = [
  { id: 'last7', label: '최근 7일' },
  { id: 'month', label: '이번 달' },
];

function shortDate(ymd: string): string {
  const [, month, day] = ymd.split('-');
  return `${Number(month)}/${Number(day)}`;
}

export default function HqAirpickShortPaths({
  reservations,
  monthPrefix,
  period: periodProp,
  hidePeriodToggle = false,
  range,
}: {
  reservations: Reservation[];
  /** YYYY-MM — 「이번 달」집계용 */
  monthPrefix: string;
  /** 부모가 기간을 넘기면 토글 숨김 가능 */
  period?: ShortPathPeriod;
  hidePeriodToggle?: boolean;
  /** 부모가 고른 기간 (YYYY-MM-DD). 주면 그 기간으로 센다 — 하루면 from=to */
  range?: { fromYmd: string; toYmd: string };
}) {
  const todayYmd = getKSTDateOnlyString();
  const [periodLocal, setPeriodLocal] = useState<ShortPathPeriod>('month');
  const period: ShortPathPeriod = range ? 'range' : periodProp ?? periodLocal;
  /** 집계 기간 — 기간을 받으면 그 끝 날짜, 아니면 오늘. 불러오기는 늘 오늘 기준 */
  const endYmd = range ? range.toYmd : todayYmd;
  const startYmd = range?.fromYmd;
  const [visitDays, setVisitDays] = useState<B2cShortPathDayStat[] | null>(null);
  const [landingDays, setLandingDays] = useState<B2cLandingDayStat[]>([]);
  const [funnelDays, setFunnelDays] = useState<B2cFunnelDayStat[] | null>(null);
  const [openLanding, setOpenLanding] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchB2cShortPathDays(todayYmd)
      .then((rows) => {
        if (!cancelled) setVisitDays(rows);
      })
      .catch(() => {
        if (!cancelled) setVisitDays([]);
      });
    // 규칙 배포 전이면 읽기가 막힌다 — 빈 표로 둔다
    fetchB2cLandingDays(todayYmd)
      .then((rows) => {
        if (!cancelled) setLandingDays(rows);
      })
      .catch(() => {
        if (!cancelled) setLandingDays([]);
      });
    fetchB2cFunnelDays(todayYmd)
      .then((rows) => {
        if (!cancelled) setFunnelDays(rows);
      })
      .catch(() => {
        if (!cancelled) setFunnelDays([]);
      });
    return () => {
      cancelled = true;
    };
  }, [todayYmd]);

  const visitSum = useMemo(
    () =>
      sumB2cShortPathVisits(visitDays || [], period, monthPrefix, endYmd, startYmd),
    [visitDays, period, monthPrefix, endYmd, startYmd]
  );

  const stats = useMemo(
    () =>
      aggregateAirpickShortPaths(reservations, {
        period,
        monthPrefix,
        todayYmd: endYmd,
        fromYmd: startYmd,
        visitBySource: visitSum.bySource,
        visitTotal: visitSum.pageViews,
      }),
    [reservations, period, monthPrefix, endYmd, startYmd, visitSum]
  );

  // PC·모바일 나눠 보기 (광고 입찰 판단용, 2026-12-03부터 기록)
  const deviceSplit = useMemo(
    () =>
      aggregateDeviceSplit(reservations, {
        period,
        monthPrefix,
        todayYmd: endYmd,
        fromYmd: startYmd,
        visitByDevice: visitSum.byDevice,
      }),
    [reservations, period, monthPrefix, endYmd, startYmd, visitSum]
  );

  const funnel = useMemo(
    () =>
      aggregateBookingFunnel({
        period,
        monthPrefix,
        todayYmd: endYmd,
        fromYmd: startYmd,
        funnelDays: funnelDays || [],
      }),
    [period, monthPrefix, endYmd, startYmd, funnelDays]
  );

  const powerLinkRows = useMemo(
    () =>
      aggregatePowerLinkQueries(reservations, {
        period,
        monthPrefix,
        todayYmd: endYmd,
        fromYmd: startYmd,
        visitByQuery: visitSum.byNQuery,
      }),
    [reservations, period, monthPrefix, endYmd, startYmd, visitSum]
  );

  const landingGroups = useMemo(
    () =>
      aggregateLandingPages(reservations, {
        period,
        monthPrefix,
        todayYmd: endYmd,
        fromYmd: startYmd,
        landingDays,
      }),
    [reservations, period, monthPrefix, endYmd, startYmd, landingDays]
  );

  return (
    <div className="bg-[#121214] border border-fuchsia-500/20 rounded-[22px] p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-[13px] font-black text-fuchsia-300 tracking-wider">에어픽 짧은 경로</p>
          <p className="text-[13px] text-zinc-500 font-bold mt-1 leading-relaxed">
            방문 + 예약 · /long1·?src=·검색·referrer 분류 · 최초유입 30일 · 접수일·방문일(KST)
          </p>
        </div>
        {!hidePeriodToggle ? (
          <div className="flex bg-neutral-900/80 p-1 rounded-xl border border-neutral-800 gap-0.5">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPeriodLocal(p.id)}
                className={`px-2.5 py-1.5 text-[12px] font-black rounded-lg transition-all ${
                  period === p.id
                    ? 'bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-500/30'
                    : 'text-zinc-500 hover:text-zinc-300 border border-transparent'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <p className="text-[13px] text-zinc-600 font-bold px-0.5">
        {stats.fromYmd === stats.toYmd
          ? shortDate(stats.fromYmd)
          : `${shortDate(stats.fromYmd)} – ${shortDate(stats.toYmd)}`}
        {period === 'last7' ? ' · 오늘 기준' : ''}
      </p>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-amber-500/10 border border-amber-500/20 px-3 py-2.5">
          <span className="text-[13px] text-amber-300 font-bold block">방문 합</span>
          <span className="text-xl font-black text-amber-100 font-mono">
            {visitDays === null ? '…' : stats.visitTotal}
            <span className="text-[15px] ml-0.5">회</span>
          </span>
        </div>
        <div className="rounded-xl bg-fuchsia-500/10 border border-fuchsia-500/20 px-3 py-2.5">
          <span className="text-[13px] text-fuchsia-300 font-bold block">예약 합</span>
          <span className="text-xl font-black text-fuchsia-100 font-mono">
            {stats.total}
            <span className="text-[15px] ml-0.5">건</span>
          </span>
        </div>
      </div>

      {/* 기기별 — 모바일·PC 방문·예약·전환 */}
      <div className="rounded-xl bg-neutral-900/80 border border-neutral-800 px-3 py-2.5">
        <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-4 gap-y-1.5 items-baseline text-[13px]">
          <span className="text-zinc-500 font-bold">기기별</span>
          <span className="text-zinc-600 font-bold text-right w-12">방문</span>
          <span className="text-zinc-600 font-bold text-right w-12">예약</span>
          <span className="text-zinc-600 font-bold text-right w-14">전환</span>
          {deviceSplit.rows.map((row) => (
            <div key={row.device} className="contents">
              <span className="text-zinc-200 font-black">{row.label}</span>
              <span className="text-amber-300 font-mono font-black text-right w-12">
                {visitDays === null ? '…' : row.visits}
              </span>
              <span className="text-fuchsia-300 font-mono font-black text-right w-12">{row.bookings}</span>
              <span className="text-emerald-300 font-mono font-black text-right w-14">
                {row.visits > 0 ? `${((row.bookings / row.visits) * 100).toFixed(1)}%` : '—'}
              </span>
            </div>
          ))}
        </div>
        {deviceSplit.bookingsWithoutDevice > 0 ? (
          <p className="mt-1.5 text-[12px] text-zinc-600 font-bold">
            기기 기록 전 예약 {deviceSplit.bookingsWithoutDevice}건은 빠져 있어요 (12/3부터 기록)
          </p>
        ) : null}
      </div>

      {/* 예약 창 단계 — 어디서 멈추는지 */}
      <div className="rounded-xl bg-neutral-900/80 border border-neutral-800 px-3 py-2.5 space-y-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[13px] text-zinc-400 font-black">예약 창 단계</span>
          <span className="text-[12px] text-zinc-600 font-bold">11/30부터 기록</span>
        </div>
        {funnelDays === null ? (
          <p className="text-[13px] text-zinc-600 font-bold">불러오는 중…</p>
        ) : funnel.steps.open === 0 ? (
          <p className="text-[13px] text-zinc-600 font-bold">이 기간엔 기록이 없어요.</p>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-1.5 text-center">
              {(
                [
                  ['창 열기', funnel.steps.open, null],
                  ['입력 끝(확인)', funnel.steps.confirm, funnel.steps.open],
                  ['예약 완료', funnel.steps.done, funnel.steps.confirm],
                ] as const
              ).map(([label, n, base]) => (
                <div key={label} className="rounded-lg bg-neutral-950/60 px-2 py-1.5">
                  <span className="block text-[12px] text-zinc-500 font-bold">{label}</span>
                  <span className="block text-lg font-black font-mono text-zinc-100">{n}</span>
                  <span className="block text-[12px] font-mono font-bold text-emerald-300/90">
                    {base ? `앞 단계의 ${base > 0 ? ((n / base) * 100).toFixed(0) : 0}%` : '\u00a0'}
                  </span>
                </div>
              ))}
            </div>
            <p className="text-[12px] text-zinc-500 font-bold leading-relaxed">
              창 연 사람 중 완료 {((funnel.steps.done / funnel.steps.open) * 100).toFixed(1)}% · 칸 오류{' '}
              {funnel.steps.invalid} · 접수 실패 {funnel.steps.fail}
              {funnel.auto.open > 0 ? ` · 자동 입력(에이전트 등) 열기 ${funnel.auto.open}` : ''}
            </p>
            {funnel.invalidFields.length > 0 ? (
              <p className="text-[12px] text-zinc-400 font-bold leading-relaxed">
                <span className="text-zinc-500">막힌 칸 </span>
                {funnel.invalidFields
                  .slice(0, 6)
                  .map((f) => `${f.label} ${f.count}`)
                  .join(' · ')}
              </p>
            ) : null}
            {funnel.rows.length > 0 ? (
              <div className="grid grid-cols-[1fr_auto_auto_auto_auto] gap-x-3 gap-y-1 items-baseline text-[13px] pt-1 border-t border-neutral-800">
                <span className="text-zinc-600 font-bold">경로</span>
                <span className="text-zinc-600 font-bold text-right w-9">열기</span>
                <span className="text-zinc-600 font-bold text-right w-9">확인</span>
                <span className="text-zinc-600 font-bold text-right w-9">완료</span>
                <span className="text-zinc-600 font-bold text-right w-12">완료율</span>
                {funnel.rows.map((row) => (
                  <div key={row.source} className="contents">
                    <span className="text-zinc-200 font-black truncate min-w-0">{row.label}</span>
                    <span className="text-zinc-300 font-mono font-black text-right w-9">{row.open}</span>
                    <span className="text-zinc-300 font-mono font-black text-right w-9">{row.confirm}</span>
                    <span className="text-fuchsia-300 font-mono font-black text-right w-9">{row.done}</span>
                    <span className="text-emerald-300 font-mono font-black text-right w-12">
                      {row.open > 0 ? `${((row.done / row.open) * 100).toFixed(0)}%` : '—'}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            <p className="text-[12px] text-zinc-600 font-bold leading-relaxed">
              같은 탭에서 같은 업체 창은 한 번만 셉니다. 업체 여러 곳 창을 열면 열기는 그만큼 늘어요.
            </p>
          </>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-neutral-900/80 border border-neutral-800 px-3 py-2.5">
          <span className="text-[13px] text-zinc-400 font-bold block">경로 있는 예약</span>
          <span className="text-lg font-black text-zinc-100 font-mono">
            {stats.withPath}
            <span className="text-[15px] ml-0.5">건</span>
          </span>
        </div>
        <div className="rounded-xl bg-neutral-900/80 border border-neutral-800 px-3 py-2.5">
          <span className="text-[13px] text-zinc-400 font-bold block">경로 없는 예약</span>
          <span className="text-lg font-black text-zinc-100 font-mono">
            {stats.withoutPath}
            <span className="text-[15px] ml-0.5">건</span>
          </span>
        </div>
      </div>

      {stats.rows.length === 0 ? (
        <p className="text-[13px] text-zinc-500 font-bold py-2 px-0.5">
          {visitDays === null
            ? '불러오는 중…'
            : '이 기간에 방문·예약이 없습니다.'}
        </p>
      ) : (
        <div className="space-y-2">
          <div className="grid grid-cols-[1fr_3.25rem_3.25rem] gap-1 px-0.5">
            <span className="text-[13px] text-zinc-600 font-bold">경로</span>
            <span className="text-[13px] text-zinc-600 font-bold text-right">방문</span>
            <span className="text-[13px] text-zinc-600 font-bold text-right">예약</span>
          </div>
          {stats.rows.map((row) => (
            <div
              key={row.source}
              className="grid grid-cols-[1fr_3.25rem_3.25rem] gap-1 items-center"
            >
              <span className="text-[13px] text-zinc-300 font-bold truncate min-w-0">
                {row.label}
              </span>
              <span
                className={`text-[13px] font-mono font-black text-right ${
                  row.visits > 0 ? 'text-amber-400' : 'text-zinc-700'
                }`}
              >
                {row.visits > 0 ? row.visits : '—'}
              </span>
              <span
                className={`text-[13px] font-mono font-black text-right ${
                  row.count > 0 ? 'text-fuchsia-300' : 'text-zinc-700'
                }`}
              >
                {row.count > 0 ? row.count : '—'}
              </span>
            </div>
          ))}
        </div>
      )}

      <div className="space-y-2 pt-2 border-t border-neutral-800">
        <p className="text-[13px] text-fuchsia-300/80 font-black tracking-wider">처음 들어온 페이지</p>
        <p className="text-[13px] text-zinc-500 font-bold leading-relaxed">
          경로마다 손님이 처음 본 페이지와, 그 페이지로 시작해 예약한 수. 가이드·업체·요금 페이지 방문은 11/29부터 셉니다.
        </p>
        {landingGroups.length === 0 ? (
          <p className="text-[13px] text-zinc-600 font-bold">아직 모인 기록이 없습니다.</p>
        ) : (
          landingGroups.map((group) => {
            const open = openLanding === group.source;
            return (
              <div key={group.source} className="rounded-xl bg-neutral-900/60 border border-neutral-800">
                <button
                  type="button"
                  onClick={() => setOpenLanding(open ? null : group.source)}
                  aria-expanded={open}
                  className="w-full grid grid-cols-[1fr_3.25rem_3.25rem] gap-1 items-center px-3 py-2 text-left"
                >
                  <span className="text-[13px] text-zinc-200 font-black truncate min-w-0">
                    {open ? '▾ ' : '▸ '}
                    {group.label}
                  </span>
                  <span className="text-[13px] font-mono font-black text-right text-amber-400">
                    {group.visits > 0 ? group.visits : '—'}
                  </span>
                  <span className="text-[13px] font-mono font-black text-right text-fuchsia-300">
                    {group.bookings > 0 ? group.bookings : '—'}
                  </span>
                </button>
                {open ? (
                  <div className="px-3 pb-2 space-y-1">
                    {group.pages.map((page) => (
                      <div key={page.key} className="grid grid-cols-[1fr_3.25rem_3.25rem] gap-1 items-center">
                        <span className="text-[13px] text-zinc-400 font-bold truncate min-w-0">{page.label}</span>
                        <span
                          className={`text-[13px] font-mono font-black text-right ${
                            page.visits > 0 ? 'text-amber-400/80' : 'text-zinc-700'
                          }`}
                        >
                          {page.visits > 0 ? page.visits : '—'}
                        </span>
                        <span
                          className={`text-[13px] font-mono font-black text-right ${
                            page.bookings > 0 ? 'text-fuchsia-300/80' : 'text-zinc-700'
                          }`}
                        >
                          {page.bookings > 0 ? page.bookings : '—'}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {powerLinkRows.length > 0 ? (
        <div className="space-y-2 pt-2 border-t border-neutral-800">
          <p className="text-[13px] text-fuchsia-300/80 font-black tracking-wider">
            파워링크 검색어 (n_query)
          </p>
          <div className="grid grid-cols-[1fr_3.25rem_3.25rem] gap-1 px-0.5">
            <span className="text-[13px] text-zinc-600 font-bold">검색어</span>
            <span className="text-[13px] text-zinc-600 font-bold text-right">방문</span>
            <span className="text-[13px] text-zinc-600 font-bold text-right">예약</span>
          </div>
          {powerLinkRows.map((row) => (
            <div
              key={row.query}
              className="grid grid-cols-[1fr_3.25rem_3.25rem] gap-1 items-center"
            >
              <span className="text-[13px] text-zinc-300 font-bold truncate min-w-0">
                {row.query}
              </span>
              <span
                className={`text-[13px] font-mono font-black text-right ${
                  row.visits > 0 ? 'text-amber-400' : 'text-zinc-700'
                }`}
              >
                {row.visits > 0 ? row.visits : '—'}
              </span>
              <span
                className={`text-[13px] font-mono font-black text-right ${
                  row.bookings > 0 ? 'text-fuchsia-300' : 'text-zinc-700'
                }`}
              >
                {row.bookings > 0 ? row.bookings : '—'}
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
