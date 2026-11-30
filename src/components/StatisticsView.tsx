import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useReservationRange, rangeAroundToday, monthRange } from '../contexts/ReservationRangeContext';
import { 
  Coins, 
  Power, 
  ChevronLeft, 
  ChevronRight, 
  Info, 
  Check, 
  Car, 
  ClipboardList,
  ShieldCheck,
  CheckCircle2,
  Search,
  CreditCard,
  ShieldAlert,
  PlaneTakeoff,
  PlaneLanding,
} from 'lucide-react';
import { motion } from 'motion/react';
import { Company, Reservation } from '../types';
import { AIRPICK_HQ_ID, isAirpickHeadquarters } from '../constants/platform';
import {
  adminStatusBadgeClass,
  isAdmitted,
  isCompletedOut,
  isParked,
  statusToLabel,
} from '../utils/reservationStatus';
import { normalizeDateString } from '../utils/reservationNormalize';
import { getKSTDateOnlyString, kstBusinessDay, shiftYmd, toKSTDateOnlyString } from '../utils/kstDate';
import {
  fetchHqMonthSnapshot,
  monthStillInApp,
} from '../lib/hqMonthSnapshot';
import {
  companyMonthSnapshotId,
  fetchCompanyMonthSnapshot,
} from '../lib/companyMonthSnapshot';
import type { HqMonthLedger } from '../lib/hqMonthLedgerApi';
import CustomerVisitBadge from './CustomerVisitBadge';
import DateNavBar from './DateNavBar';
import {
  aggregateBookingSourceMetrics,
  aggregateGroupedBookingSourceMetrics,
  bookingSourceLabel,
  groupedBookingSourceBadgeClass,
  groupedBookingSourceLabel,
  GROUPED_SOURCE_ROWS,
  toGroupedBookingSource,
  resolveBookingSourceFromReservation,
} from '../utils/bookingSource';
import {
  attachPerCompanyCustomerMix,
  buildHqCompanyRows,
  buildHqTodayCompanyRows,
  computePerCompanyCustomerMix,
  exitDateYmd,
  filterAdmittedInMonth,
  filterSettledInMonth,
  monthLabelFromPrefix,
  shiftMonthPrefix,
} from '../utils/hqAnalytics';
import {
  B2C_COMMISSION_START_YMD,
  buildB2cCommissionRows,
  monthPeriod,
  sumB2cCommissionRows,
} from '../utils/b2cCommission';
import HqAcquisitionView from './HqAcquisitionView';
import HqCommissionSettlementView from './HqCommissionSettlementView';
import MetaField from './MetaField';
import {
  isMultiOperatorScope,
  resolveOperatorBrandLabel,
} from '../utils/operatorBrandLabel';
import { isWawaCompany } from '../utils/pricing';
import {
  parkingCrmLabel,
  resolveCompanyLotsForReservation,
} from '../utils/parkingLot';

import CustomDatePickerModal from './CustomDatePickerModal';

function reservationMatchesCompanyId(r: Reservation, companyId: string): boolean {
  const want = String(companyId || '').trim().toLowerCase();
  if (!want) return false;
  if (want === 'wawa') return isWawaCompany(r.companyId, r.companyName);
  return String(r.companyId || '')
    .trim()
    .toLowerCase() === want;
}

function reservationDepartureOn(r: Reservation, ymd: string): boolean {
  return normalizeDateString(r.departureDate) === ymd;
}

/** 이번 달 누적: 해당 월 입고일 중 오늘(포함)까지 — 미래 예약 금액 제외 */
function reservationDepartureInMonthThrough(
  r: Reservation,
  monthPrefix: string,
  throughYmd: string
): boolean {
  const dep = normalizeDateString(r.departureDate);
  if (!dep.startsWith(monthPrefix)) return false;
  return dep <= throughYmd;
}

function reservationExitOn(r: Reservation, ymd: string): boolean {
  const exitDate = r.actualExitTime
    ? normalizeDateString(r.actualExitTime.slice(0, 10))
    : normalizeDateString(r.arrivalDate);
  return exitDate === ymd;
}

/** 선택일 실제 입고 처리 — actualParkingTime 또는 checkedInAt(KST) */
function reservationCheckedInOn(r: Reservation, ymd: string): boolean {
  if (r.actualParkingTime) {
    return normalizeDateString(r.actualParkingTime.slice(0, 10)) === ymd;
  }
  if (r.checkedInAt) {
    return toKSTDateOnlyString(r.checkedInAt) === ymd;
  }
  return false;
}

/** 취소 시각 — `YYYY-MM-DD HH:mm:ss`(KST) 또는 ISO. 없으면 updatedAt */
function reservationCancelledOnMonth(r: Reservation, monthPrefix: string, throughYmd: string): boolean {
  const raw = (r.cancelledAt || r.updatedAt || '').trim();
  if (!raw) return false;
  const ymd = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : toKSTDateOnlyString(raw);
  if (!ymd.startsWith(monthPrefix)) return false;
  return ymd <= throughYmd;
}

/** 선택일 예약 = 해당일(KST) 접수(createdAt)한 건 */
function isTodayReserveRow(r: Reservation, ymd: string): boolean {
  return toKSTDateOnlyString(r.createdAt) === ymd;
}

interface StatisticsViewProps {
  reservations: Reservation[];
  allReservations?: Reservation[];
  companies?: Company[];
  companyName?: string;
  isSuperAdmin?: boolean;
  currentCompanyId?: string;
  blockedDates?: string[];
  onSaveBlockedDates?: (dates: string[]) => void;
  /** 당일예약 등 클릭 → 통일 상세(작업대) */
  onEditReservation?: (res: Reservation) => void;
}

export default function StatisticsView({ 
  reservations = [], 
  allReservations = [],
  companies = [],
  companyName = '에어픽',
  isSuperAdmin = false,
  currentCompanyId = AIRPICK_HQ_ID,
  blockedDates = [],
  onSaveBlockedDates,
  onEditReservation,
}: StatisticsViewProps) {
  // ── 접수내역 CRM 상태 (합친 섹션) ──────────────────────────
  const [crmSearch, setCrmSearch] = useState('');
  const [crmTab, setCrmTab] = useState<'today_reserve' | 'today_parked' | 'today_released'>('today_reserve');
  const [crmDatePickerOpen, setCrmDatePickerOpen] = useState(false);  
  /** 파트너 입·출차 요약 월 (YYYY-MM) — 좌우로 넘김 */
  const [summaryMonthPrefix, setSummaryMonthPrefix] = useState(() =>
    getKSTDateOnlyString().substring(0, 7)
  );
  const [companyMonthSnap, setCompanyMonthSnap] = useState<{
    month: string;
    companyId: string;
    status: 'loading' | 'ready' | 'missing';
    revenue: number;
    reserved: number;
    admitted: number;
    settled: number;
    cancelled: number;
    airpick: number;
    homepage: number;
    onsite: number;
  } | null>(null);
  const [hqMonthPrefix, setHqMonthPrefix] = useState(() => getKSTDateOnlyString().substring(0, 7));
  const [hqTab, setHqTab] = useState<'today' | 'month' | 'acquisition' | 'settlement'>(
    'today'
  );
  /** 오늘 탭 · 업체 카드 펼침 */
  const [hqTodayFocusId, setHqTodayFocusId] = useState<string | null>(null);
  const [hqSnapshot, setHqSnapshot] = useState<{
    month: string;
    status: 'loading' | 'ready' | 'missing';
    data: HqMonthLedger | null;
  } | null>(null);
  // Year/Month for the integrated Day Closing Calendar in Partner view
  const [currentYear, setCurrentYear] = useState<number>(() => {
    const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return kstDate.getUTCFullYear();
  });
  const [currentMonth, setCurrentMonth] = useState<number>(() => {
    const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return kstDate.getUTCMonth(); // 0-indexed
  });

  const monthsKR = [
    '1월', '2월', '3월', '4월', '5월', '6월',
    '7월', '8월', '9월', '10월', '11월', '12월'
  ];

  // KST Date string helper
  const getKSTDateString = () => getKSTDateOnlyString();

  const [todayStr, setTodayStr] = useState(() => getKSTDateString());
  /** CRM 조회일 — 기본 오늘, 사용자가 다른 날 선택 가능 */
  const [crmDate, setCrmDate] = useState(() => getKSTDateString());
  /** 본사 「일별」 탭이 보는 날 — 새벽 5시 전에는 전날. ◀ ▶로 지난 날도 본다 */
  const [hqDay, setHqDay] = useState(() => kstBusinessDay());
  const hqDayDefaultRef = useRef(hqDay);
  // 실시간 창 밖 날짜를 고르면 그 기간만 불러옴 (docs/work/reservation-load-plan.md)
  {
    const [cf, ct] = rangeAroundToday(crmDate, 30, 1);
    useReservationRange(cf, ct);
    const [sf, st] = monthRange(summaryMonthPrefix);
    useReservationRange(sf, st);
    const [hf, ht] = monthRange(hqMonthPrefix);
    useReservationRange(hf, ht);
    const [df, dt] = rangeAroundToday(hqDay, 1, 1);
    useReservationRange(df, dt);
  }

  // 본사 일별: 기본 날짜(영업일)가 바뀌면, 그 날을 보고 있을 때만 따라간다 — 지난 날을 보는 중이면 유지
  useEffect(() => {
    const id = setInterval(() => {
      const next = kstBusinessDay();
      const prevDefault = hqDayDefaultRef.current;
      if (next === prevDefault) return;
      hqDayDefaultRef.current = next;
      setHqDay((cur) => (cur === prevDefault ? next : cur));
    }, 30_000);
    return () => clearInterval(id);
  }, []);
  const currentMonthPrefix = todayStr.substring(0, 7); // "2026-05"

  const multiOperatorScope = useMemo(
    () => isMultiOperatorScope(currentCompanyId || '', companies),
    [currentCompanyId, companies]
  );

  /** 방문 순번용 — visible + 전체 목록 합쳐 같은 번호 이력을 빠뜨리지 않음 */
  const visitOrdinalPool = useMemo(() => {
    const byId = new Map<string, Reservation>();
    for (const r of allReservations) {
      if (r?.id) byId.set(String(r.id), r);
    }
    for (const r of reservations) {
      if (r?.id) byId.set(String(r.id), r);
    }
    return [...byId.values()];
  }, [allReservations, reservations]);

  // Automatically refresh date-related views when midnight KST rolls over
  useEffect(() => {
    const checkDateRollOver = () => {
      const currentTodayKST = getKSTDateString();
      setTodayStr((prevDate) => {
        if (prevDate !== currentTodayKST) {
          console.log(`[Statistics Rollover] Midnight passed! Updating todayStr from ${prevDate} to ${currentTodayKST}`);
          const prevYear = parseInt(prevDate.substring(0, 4), 10);
          const prevMonth = parseInt(prevDate.substring(5, 7), 10) - 1; // 0-indexed
          const curYear = parseInt(currentTodayKST.substring(0, 4), 10);
          const curMonth = parseInt(currentTodayKST.substring(5, 7), 10) - 1;

          setCurrentYear((cy) => cy === prevYear ? curYear : cy);
          setCurrentMonth((cm) => cm === prevMonth ? curMonth : cm);
          // CRM이 “오늘”을 보고 있을 때만 따라감 — 과거 조회 중이면 유지
          setCrmDate((crm) => (crm === prevDate ? currentTodayKST : crm));
          return currentTodayKST;
        }
        return prevDate;
      });
    };

    const intervalId = setInterval(checkDateRollOver, 10000);
    return () => clearInterval(intervalId);
  }, []);

  // 주차접수 현황은 오늘 이후 조회 불가
  useEffect(() => {
    if (crmDate > todayStr) setCrmDate(todayStr);
  }, [crmDate, todayStr]);

  const hqDashboard =
    isSuperAdmin && (!currentCompanyId || isAirpickHeadquarters(currentCompanyId));

  useEffect(() => {
    if (
      !hqDashboard ||
      (hqTab !== 'month' && hqTab !== 'settlement') ||
      monthStillInApp(hqMonthPrefix, todayStr)
    )
      return;
    let cancelled = false;
    setHqSnapshot({ month: hqMonthPrefix, status: 'loading', data: null });
    fetchHqMonthSnapshot(hqMonthPrefix, companies)
      .then((data) => {
        if (cancelled) return;
        setHqSnapshot({ month: hqMonthPrefix, status: data ? 'ready' : 'missing', data });
      })
      .catch(() => {
        if (!cancelled) setHqSnapshot({ month: hqMonthPrefix, status: 'missing', data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [hqDashboard, hqTab, hqMonthPrefix, todayStr, companies]);

  useEffect(() => {
    if (hqDashboard) return;
    const companyId = companyMonthSnapshotId(currentCompanyId);
    if (!companyId || companyId === 'airpick' || summaryMonthPrefix >= todayStr.slice(0, 7)) {
      return;
    }
    let cancelled = false;
    setCompanyMonthSnap({
      month: summaryMonthPrefix,
      companyId,
      status: 'loading',
      revenue: 0,
      reserved: 0,
      admitted: 0,
      settled: 0,
      cancelled: 0,
      airpick: 0,
      homepage: 0,
      onsite: 0,
    });
    fetchCompanyMonthSnapshot(companyId, summaryMonthPrefix)
      .then((row) => {
        if (cancelled) return;
        setCompanyMonthSnap({
          month: summaryMonthPrefix,
          companyId,
          status: row ? 'ready' : 'missing',
          revenue: row?.revenue || 0,
          reserved: row?.reserved || 0,
          admitted: row?.admitted || 0,
          settled: row?.settled || 0,
          cancelled: row?.cancelled || 0,
          airpick: row?.airpick || 0,
          homepage: row?.homepage || 0,
          onsite: row?.onsite || 0,
        });
      })
      .catch(() => {
        if (!cancelled) {
          setCompanyMonthSnap({
            month: summaryMonthPrefix,
            companyId,
            status: 'missing',
            revenue: 0,
            reserved: 0,
            admitted: 0,
            settled: 0,
            cancelled: 0,
            airpick: 0,
            homepage: 0,
            onsite: 0,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [hqDashboard, currentCompanyId, summaryMonthPrefix, todayStr]);

  // ── Partner-scope derived data ────────────────────────────
  // 훅은 반드시 조기 return 이전에 무조건 호출되어야 함(에어픽 본사 ↔ 입점 업체 전환 시 훅 순서 고정)
  const activeReservations = reservations.filter(r => r.status !== 'cancelled');
  const salesMonthIsNow = summaryMonthPrefix === currentMonthPrefix;
  const salesMonthThrough = useMemo(() => {
    if (salesMonthIsNow) return todayStr;
    const [y, m] = summaryMonthPrefix.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return `${summaryMonthPrefix}-${String(lastDay).padStart(2, '0')}`;
  }, [summaryMonthPrefix, salesMonthIsNow, todayStr]);

  const todaySourceMetrics = useMemo(
    () =>
      aggregateGroupedBookingSourceMetrics(activeReservations, (r) =>
        reservationDepartureOn(r, todayStr)
      ),
    [activeReservations, todayStr]
  );

  const monthSourceMetrics = useMemo(
    () =>
      aggregateGroupedBookingSourceMetrics(activeReservations, (r) =>
        reservationDepartureInMonthThrough(r, summaryMonthPrefix, salesMonthThrough)
      ),
    [activeReservations, summaryMonthPrefix, salesMonthThrough]
  );

  // Helper matching reservation list dynamically to each major node
  const getCompanyReservations = (allResList: Reservation[], compId: string) => {
    const list = allResList || [];
    return list.filter(r => {
      const rCompId = String(r.companyId || '').toLowerCase().trim();
      const rCompName = String(r.companyName || '')
        .toLowerCase()
        .replace(/\s+/g, '')
        .trim();
      const targetId = String(compId || '')
        .toLowerCase()
        .trim();
      
      if (targetId === 'gayu' || targetId === 'gayu_partner') {
        return rCompId === 'gayu' || rCompId === 'gayu_partner' || rCompName.includes('가유');
      }
      return rCompId === targetId || rCompName.includes(targetId);
    });
  };

  // --- Rendering Path A: Master Headquarters Integrated Control Dashboard (isSuperAdmin === true and focusing on HQ) ---
  if (isSuperAdmin && (!currentCompanyId || isAirpickHeadquarters(currentCompanyId))) {
    // 1. Calculate Aggregated Master Stats across ALL companies (Real-time summed values)
    const localMergedRes: Reservation[] = [];
    const seenIds = new Set<string>();
    
    // Grab all reservations from the passed allReservations prop (Firestore)
    (allReservations || []).forEach(r => {
      if (r && r.id) {
        seenIds.add(r.id);
        localMergedRes.push(r);
      }
    });

    const masterActiveRes = localMergedRes.filter(r => r.status !== 'cancelled');

    // Sum today's total revenue
    const masterTodaySales = masterActiveRes
      .filter(r => reservationDepartureOn(r, hqDay))
      .reduce((sum, r) => sum + (r.totalPrice || 0), 0);

    // Sum today's total check-in count
    const masterTodayAdmitted = masterActiveRes.filter(r =>
      reservationDepartureOn(r, hqDay) && isAdmitted(r.status)
    ).length;

    // Sum today's total check-out count
    const masterTodayExited = masterActiveRes.filter(r =>
      reservationExitOn(r, hqDay) && r.status === 'completed_out'
    ).length;

    /** 지금 영업일(또는 달력상 오늘)을 볼 때만 「주차중」 같은 현재 숫자를 보여준다 */
    const hqDayIsLive = hqDay === hqDayDefaultRef.current || hqDay === todayStr;
    const hqDayLabel =
      hqDay === todayStr
        ? '오늘'
        : hqDay === shiftYmd(todayStr, -1)
          ? '어제'
          : `${Number(hqDay.slice(5, 7))}/${Number(hqDay.slice(8, 10))}`;
    const masterParkedNow = masterActiveRes.filter((r) => isParked(r.status)).length;

    const hqMonthMax = todayStr.substring(0, 7);
    const hqCanGoNext = hqMonthPrefix < hqMonthMax;

    const hqMonthAdmitted = filterAdmittedInMonth(masterActiveRes, hqMonthPrefix);
    const hqMonthSettled = filterSettledInMonth(masterActiveRes, hqMonthPrefix);

    const hqMonthSourceMetrics = aggregateGroupedBookingSourceMetrics(hqMonthAdmitted);
    const hqMonthTotalAdmitted = hqMonthAdmitted.length;
    const hqMonthTotalSettled = hqMonthSettled.length;

    const hqCompanyRows = attachPerCompanyCustomerMix(
      buildHqCompanyRows(hqMonthAdmitted, companies, hqMonthSettled),
      computePerCompanyCustomerMix(masterActiveRes, hqMonthAdmitted)
    );
    const hqCommissionRows =
      hqMonthPrefix >= B2C_COMMISSION_START_YMD.slice(0, 7)
        ? buildB2cCommissionRows(masterActiveRes, monthPeriod(hqMonthPrefix), companies)
        : [];
    const hqCommissionSum = sumB2cCommissionRows(hqCommissionRows);
    const hqTodayCompanyRows = buildHqTodayCompanyRows(masterActiveRes, hqDay, companies);
    const hqTodayFocusRows =
      hqTodayFocusId == null
        ? []
        : masterActiveRes.filter((r) => {
            if (!reservationMatchesCompanyId(r, hqTodayFocusId)) return false;
            return (
              toKSTDateOnlyString(r.createdAt) === hqDay ||
              normalizeDateString(r.departureDate) === hqDay ||
              (exitDateYmd(r) === hqDay && r.status === 'completed_out') ||
              (hqDayIsLive && isParked(r.status))
            );
          });
    // 상단 접수 = 업체별 접수 합 (집계 기준 불일치로 4 vs 3 나는 것 방지)
    const masterTodayReservations = hqTodayCompanyRows.reduce((s, row) => s + row.received, 0);

    const keptLive = monthStillInApp(hqMonthPrefix, todayStr);
    const pastReady =
      !keptLive && hqSnapshot?.month === hqMonthPrefix && hqSnapshot.status === 'ready'
        ? hqSnapshot.data
        : null;
    const pastLoading =
      !keptLive && (!hqSnapshot || hqSnapshot.month !== hqMonthPrefix || hqSnapshot.status === 'loading');
    const useLiveTotals = keptLive || (!pastLoading && !pastReady);
    const shownAdmitted = useLiveTotals
      ? hqMonthTotalAdmitted
      : pastReady
        ? pastReady.admittedCount
        : pastLoading
          ? null
          : 0;
    const shownSettled = useLiveTotals
      ? hqMonthTotalSettled
      : pastReady
        ? pastReady.settledCount
        : pastLoading
          ? null
          : 0;
    const shownSourceCounts = useLiveTotals
      ? {
          'airpick-b2c': hqMonthSourceMetrics['airpick-b2c'].count,
          other: hqMonthSourceMetrics.other.count,
        }
      : pastReady
        ? { 'airpick-b2c': pastReady.sources.airpick, other: pastReady.sources.other }
        : { 'airpick-b2c': 0, other: 0 };
    const shownCompanyRows = useLiveTotals ? hqCompanyRows : pastReady ? pastReady.companies : [];

    const hqMonthPicker = (
      <div className="flex items-center gap-1.5 bg-[#1C1C1E] border border-neutral-800/50 rounded-xl p-1">
        <button
          type="button"
          onClick={() => setHqMonthPrefix((p) => shiftMonthPrefix(p, -1))}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors"
          aria-label="이전 달"
        >
          <ChevronLeft size={18} />
        </button>
        <input
          type="month"
          value={hqMonthPrefix}
          max={hqMonthMax}
          onChange={(e) => {
            const v = e.target.value;
            if (v) setHqMonthPrefix(v);
          }}
          className="bg-transparent text-[15px] font-black text-amber-400 font-mono text-center min-w-[8.5rem] outline-none [color-scheme:dark]"
        />
        <button
          type="button"
          disabled={!hqCanGoNext}
          onClick={() => hqCanGoNext && setHqMonthPrefix((p) => shiftMonthPrefix(p, 1))}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
          aria-label="다음 달"
        >
          <ChevronRight size={18} />
        </button>
      </div>
    );

    const hqTodaySourceMetrics = aggregateBookingSourceMetrics(
      masterActiveRes,
      (r) => toKSTDateOnlyString(r.createdAt) === hqDay
    );

    const hqDayPicker = (
      <div className="flex items-center gap-2">
        <div className="flex flex-1 items-center gap-1.5 bg-[#1C1C1E] border border-neutral-800/50 rounded-xl p-1">
          <button
            type="button"
            onClick={() => setHqDay((d) => shiftYmd(d, -1))}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors"
            aria-label="전날"
          >
            <ChevronLeft size={18} />
          </button>
          <input
            type="date"
            value={hqDay}
            max={todayStr}
            onChange={(e) => {
              const v = e.target.value;
              if (v) setHqDay(v > todayStr ? todayStr : v);
            }}
            aria-label="볼 날짜"
            className="flex-1 bg-transparent text-[15px] font-black text-amber-400 font-mono text-center outline-none [color-scheme:dark]"
          />
          <button
            type="button"
            disabled={hqDay >= todayStr}
            onClick={() => setHqDay((d) => (d >= todayStr ? d : shiftYmd(d, 1)))}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
            aria-label="다음 날"
          >
            <ChevronRight size={18} />
          </button>
        </div>
        {hqDay !== hqDayDefaultRef.current ? (
          <button
            type="button"
            onClick={() => setHqDay(hqDayDefaultRef.current)}
            className="shrink-0 rounded-xl border border-neutral-800 bg-[#1C1C1E] px-3 py-2.5 text-[14px] font-black text-zinc-200 hover:text-white"
          >
            지금
          </button>
        ) : null}
      </div>
    );

    const hqTabs = [
      { id: 'today' as const, label: '일별' },
      { id: 'month' as const, label: '월간' },
      { id: 'acquisition' as const, label: '유입' },
      { id: 'settlement' as const, label: '정산' },
    ];

    return (
      <div className="min-h-screen bg-neutral-950 text-white p-4 pb-24 font-sans space-y-4 animate-fade-in">
        <div className="flex items-center justify-between px-1 select-none">
          <h2 className="text-[15px] font-black tracking-tight text-white">
            에어픽 <span className="text-amber-500">본사</span>
          </h2>
          <span className="text-[13px] text-zinc-500 font-mono font-bold">{todayStr}</span>
        </div>

        <div className="flex p-1 bg-[#1C1C1E] rounded-xl border border-neutral-800/40 select-none">
          {hqTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setHqTab(t.id)}
              className={`flex-1 py-2 rounded-lg text-[13px] font-black transition-all ${
                hqTab === t.id
                  ? 'bg-amber-500 text-neutral-950 shadow-sm'
                  : 'text-zinc-500 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {hqTab === 'today' && (
          <div className="space-y-3">
            {hqDayPicker}
            {hqDay === shiftYmd(todayStr, -1) && hqDayIsLive ? (
              <p className="px-1 text-[13px] font-bold text-zinc-500">
                새벽 5시 전이라 어제 영업을 보여줘요. 5시가 지나면 오늘로 넘어가요.
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { label: '당일 예약', value: `${masterTodayReservations}건` },
                { label: '입차', value: `${masterTodayAdmitted}대` },
                { label: '출차', value: `${masterTodayExited}대` },
                { label: '주차중 (지금)', value: hqDayIsLive ? `${masterParkedNow}대` : '—' },
              ].map((item) => (
                <div
                  key={item.label}
                  className="bg-[#121214] border border-neutral-800/80 rounded-2xl px-4 py-3.5"
                >
                  <span className="text-[13px] text-zinc-500 font-bold block">{item.label}</span>
                  <span className="text-xl font-black text-amber-400 font-mono tracking-tight">
                    {item.value}
                  </span>
                </div>
              ))}
            </div>
            <div className="bg-[#121214] border border-neutral-800/80 rounded-2xl px-4 py-3.5 flex items-center justify-between">
              <span className="text-[13px] text-zinc-500 font-bold">{hqDayLabel} 매출 · 입고일 기준</span>
              <span className="text-lg font-black text-white font-mono">
                {masterTodaySales.toLocaleString()}원
              </span>
            </div>
            <div className="bg-[#121214] border border-neutral-800/80 rounded-2xl px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[13px] text-zinc-500 font-bold">{hqDayLabel} 접수</span>
              {(
                [
                  ['airpick-b2c', 'text-fuchsia-300'],
                  ['homepage', 'text-sky-300'],
                  ['b2b', 'text-amber-300'],
                ] as const
              ).map(([key, tone]) => (
                <span key={key} className={`text-[14px] font-black font-mono ${tone}`}>
                  {bookingSourceLabel(key)} {hqTodaySourceMetrics[key].count}
                </span>
              ))}
              <button
                type="button"
                onClick={() => setHqTab('acquisition')}
                className="ml-auto text-[13px] font-black text-zinc-500 hover:text-white"
              >
                유입 →
              </button>
            </div>
            {hqTodayCompanyRows.length === 0 ? (
              <p className="px-4 py-6 text-center text-[15px] text-zinc-500 font-bold">
                등록된 입점업체가 없습니다.
              </p>
            ) : (
              <div className="space-y-2.5">
                {hqTodayCompanyRows.map((row) => {
                  const open = hqTodayFocusId === row.id;
                  const metrics = [
                    { label: '당일 예약', value: row.received },
                    { label: '입차', value: row.admitted },
                    { label: '출차', value: row.exited },
                    { label: '주차중', value: hqDayIsLive ? row.parked : null },
                  ];
                  return (
                    <div
                      key={row.id}
                      className={`bg-[#121214] border rounded-2xl px-4 py-3.5 space-y-2.5 ${
                        open ? 'border-amber-500/40' : 'border-neutral-800/80'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setHqTodayFocusId((prev) => (prev === row.id ? null : row.id))
                        }
                        className="w-full text-left flex items-center justify-between gap-2"
                      >
                        <span className="text-[15px] font-black text-white block truncate">
                          {row.name}
                        </span>
                        <span
                          className={`text-[14px] font-black font-mono shrink-0 ${
                            row.sales > 0 ? 'text-white' : 'text-zinc-600'
                          }`}
                        >
                          {row.sales.toLocaleString()}원
                        </span>
                      </button>
                      <p className="text-[13px] text-zinc-500 font-bold">
                        접수 앱 {row.airpick} · 홈 {row.homepage} · 현장 {row.onsite}
                      </p>
                      <div className="grid grid-cols-4 gap-1.5">
                        {metrics.map((m) => (
                          <div
                            key={m.label}
                            className="rounded-xl bg-neutral-900/80 border border-neutral-800 px-2 py-2 text-center"
                          >
                            <span className="text-[13px] text-zinc-500 font-bold block">{m.label}</span>
                            <span
                              className={`text-base font-black font-mono tracking-tight ${
                                m.value != null && m.value > 0 ? 'text-amber-400' : 'text-zinc-600'
                              }`}
                            >
                              {m.value ?? '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                      {open ? (
                        <div className="space-y-1.5 pt-1 border-t border-neutral-800">
                          {hqTodayFocusRows.length === 0 ? (
                            <p className="text-[13px] text-zinc-500 font-bold py-2">
                              {hqDayLabel} 관련 예약이 없습니다.
                            </p>
                          ) : (
                            hqTodayFocusRows.map((r) => (
                              <button
                                key={r.id}
                                type="button"
                                onClick={() => onEditReservation?.(r)}
                                className="w-full text-left rounded-xl bg-neutral-900/70 border border-neutral-800 px-3 py-2 flex items-center justify-between gap-2"
                              >
                                <span className="min-w-0">
                                  <span className="text-[14px] font-black text-white block truncate">
                                    {r.carNumber || '—'}
                                  </span>
                                  <span className="text-[13px] text-zinc-500 font-bold">
                                    {statusToLabel(r.status)} ·{' '}
                                    {(r.totalPrice || 0).toLocaleString()}원
                                  </span>
                                </span>
                                <span className="text-[13px] text-zinc-500 font-mono shrink-0">
                                  {normalizeDateString(r.departureDate).slice(5)}→
                                  {normalizeDateString(r.arrivalDate).slice(5)}
                                </span>
                              </button>
                            ))
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {hqTab === 'month' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between px-1 gap-2">
              <h3 className="text-[15px] font-black text-zinc-400">합계</h3>
              {hqMonthPicker}
            </div>

            <div className="bg-[#121214] rounded-[22px] border border-neutral-800/80 p-4 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className="text-[13px] text-zinc-500 font-bold block">입고</span>
                  <div className="text-3xl font-black text-amber-400 font-mono tracking-tight mt-0.5">
                    {shownAdmitted == null ? '…' : shownAdmitted}
                    <span className="text-lg ml-0.5">대</span>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-[13px] text-zinc-500 font-bold block">출고</span>
                  <div className="text-3xl font-black text-emerald-400 font-mono tracking-tight mt-0.5">
                    {shownSettled == null ? '…' : shownSettled}
                    <span className="text-lg ml-0.5">건</span>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {GROUPED_SOURCE_ROWS.map(({ key, label }) => {
                  const count = shownSourceCounts[key];
                  const pct = (shownAdmitted || 0) > 0
                    ? Math.round((count / (shownAdmitted || 0)) * 100)
                    : 0;
                  return (
                    <div key={key} className="flex items-center gap-2">
                      <span className="shrink-0 text-[13px] text-zinc-400 font-bold w-12">
                        {label}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="h-1.5 bg-neutral-800 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              key === 'airpick-b2c' ? 'bg-fuchsia-500' : 'bg-sky-500'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                      <span className="text-[13px] text-zinc-400 font-mono w-10 text-right shrink-0">
                        {count}대
                      </span>
                      <span className="text-[13px] text-zinc-300 font-bold font-mono w-[4.5rem] text-right shrink-0">
                        {pct}%
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2.5">
              {shownCompanyRows.length === 0 ? (
                <p className="px-4 py-6 text-center text-[15px] text-zinc-500 font-bold">
                  {pastLoading ? '…' : '등록된 입점업체가 없습니다.'}
                </p>
              ) : (
                shownCompanyRows.map((row) => {
                  const metrics = [
                    { label: '에어픽', value: row.airpick, tone: 'text-fuchsia-300' },
                    { label: '홈', value: row.homepage, tone: 'text-sky-300' },
                    { label: '현장', value: row.onsite, tone: 'text-zinc-200' },
                    { label: '입고', value: row.total, tone: 'text-white' },
                  ];
                  const newC = row.newCustomers ?? 0;
                  const retC = row.returningCustomers ?? 0;
                  const mixTotal = newC + retC;
                  const showMix = useLiveTotals && mixTotal > 0;
                  return (
                    <div
                      key={row.id}
                      className="bg-[#121214] border border-neutral-800/80 rounded-2xl px-4 py-3.5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[15px] font-black text-white block truncate min-w-0">
                          {row.name}
                        </span>
                        <div className="text-right shrink-0">
                          <span className="text-[13px] text-emerald-500/80 font-bold block">
                            출고
                          </span>
                          <span
                            className={`text-base font-black font-mono tracking-tight ${
                              row.settled > 0 ? 'text-emerald-400' : 'text-zinc-600'
                            }`}
                          >
                            {row.settled}
                            <span className="text-[13px] font-bold ml-0.5">건</span>
                          </span>
                        </div>
                      </div>
                      {showMix ? (
                        <p className="text-[13px] font-bold text-zinc-400">
                          신규{' '}
                          <span className="text-sky-300 font-mono">{newC}</span>
                          {' · '}
                          재방문{' '}
                          <span className="text-amber-300 font-mono">{retC}</span>
                          {mixTotal > 0 ? (
                            <span className="text-zinc-500 font-mono">
                              {' '}
                              ({Math.round((retC / mixTotal) * 100)}%)
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                      <div className="grid grid-cols-4 gap-1.5">
                        {metrics.map((m) => (
                          <div
                            key={m.label}
                            className="rounded-xl bg-neutral-900/80 border border-neutral-800 px-2 py-2 text-center"
                          >
                            <span className="text-[13px] text-zinc-500 font-bold block">{m.label}</span>
                            <span
                              className={`text-base font-black font-mono tracking-tight ${
                                m.value > 0 ? m.tone : 'text-zinc-600'
                              }`}
                            >
                              {m.value}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <button
              type="button"
              onClick={() => setHqTab('settlement')}
              className="w-full text-left bg-[#121214] border border-fuchsia-500/25 rounded-[22px] p-4 hover:border-fuchsia-500/40 transition-colors"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-[15px] font-black text-fuchsia-300 tracking-wider">B2C 수수료 정산</p>
                </div>
                <div className="text-right shrink-0">
                  <span className="text-lg font-black text-fuchsia-200 font-mono block">
                    {hqMonthPrefix < B2C_COMMISSION_START_YMD.slice(0, 7)
                      ? '—'
                      : `${hqCommissionSum.netWon.toLocaleString()}원`}
                  </span>
                  <span className="text-[13px] text-zinc-500 font-bold">
                    {hqCommissionSum.count}건 · 정산 →
                  </span>
                </div>
              </div>
            </button>
          </div>
        )}

        {hqTab === 'settlement' && (
          <HqCommissionSettlementView
            reservations={masterActiveRes}
            companies={companies}
            monthPrefix={hqMonthPrefix}
            onMonthPrefixChange={setHqMonthPrefix}
          />
        )}

        {hqTab === 'acquisition' && (
          <HqAcquisitionView companies={companies} reservations={masterActiveRes} />
        )}
      </div>
    );
  }

  // --- Rendering Path B: B2B Partner Owner Dashboard (isSuperAdmin === false) ---
  // Real-time calculated statistics from active reservations
  const realTodaySales = activeReservations
    .filter(r => reservationDepartureOn(r, todayStr))
    .reduce((sum, r) => sum + (r.totalPrice || 0), 0);

  const realMonthSales = activeReservations
    .filter((r) => reservationDepartureInMonthThrough(r, summaryMonthPrefix, salesMonthThrough))
    .reduce((sum, r) => sum + (r.totalPrice || 0), 0);

  const todaySales = realTodaySales;
  const pastCompanySnap =
    !salesMonthIsNow &&
    companyMonthSnap?.month === summaryMonthPrefix &&
    companyMonthSnap.companyId === companyMonthSnapshotId(currentCompanyId)
      ? companyMonthSnap
      : null;
  const monthSales =
    pastCompanySnap?.status === 'ready'
      ? pastCompanySnap.revenue
      : pastCompanySnap?.status === 'loading'
        ? null
        : realMonthSales;

  // 총 입고·총 출고 = 그달 예정 입고일·출고일. 이번 달도 오늘 이후 예정을 포함한다.
  const totalAdmitted = activeReservations.filter((r) =>
    normalizeDateString(r.departureDate).startsWith(summaryMonthPrefix)
  ).length;
  const totalExited = activeReservations.filter((r) =>
    normalizeDateString(r.arrivalDate).startsWith(summaryMonthPrefix)
  ).length;
  // 총 예약 = 당일 예약과 동일: 그달에 접수(createdAt, KST)된 건. 입고일과 별개.
  const totalReserved = activeReservations.filter((r) =>
    toKSTDateOnlyString(r.createdAt).startsWith(summaryMonthPrefix)
  ).length;
  const totalCancelled = reservations.filter(
    (r) => r.status === 'cancelled' && reservationCancelledOnMonth(r, summaryMonthPrefix, salesMonthThrough)
  ).length;
  const shownMonthReserved =
    pastCompanySnap?.status === 'ready' ? pastCompanySnap.reserved : totalReserved;
  const shownMonthAdmitted =
    pastCompanySnap?.status === 'ready' ? pastCompanySnap.admitted : totalAdmitted;
  const shownMonthExited =
    pastCompanySnap?.status === 'ready' ? pastCompanySnap.settled : totalExited;
  const shownMonthCancelled =
    pastCompanySnap?.status === 'ready' ? pastCompanySnap.cancelled : totalCancelled;
  const summaryMonthMax = todayStr.substring(0, 7);
  const canGoNextSummary = summaryMonthPrefix < summaryMonthMax;

  // 현재 주차 중(재차) 대수 — 입고 완료했지만 아직 출차하지 않은 차량
  const parkedNow = activeReservations.filter(r => isParked(r.status)).length;

  const partnerMonthAdmitted = filterAdmittedInMonth(activeReservations, summaryMonthPrefix);
  const partnerMixId = (() => {
    const id = String(currentCompanyId || '')
      .trim()
      .toLowerCase();
    if (isWawaCompany(id, companyName)) return 'wawa';
    return id;
  })();
  const partnerMix =
    summaryMonthPrefix === currentMonthPrefix || pastCompanySnap?.status !== 'ready'
      ? computePerCompanyCustomerMix(activeReservations, partnerMonthAdmitted).get(partnerMixId)
      : undefined;

  // Calendar dates generator for integrated blockout control
  const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
  const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
  const totalDays = new Date(currentYear, currentMonth + 1, 0).getDate();
  const calendarCells: { dateStr: string | null; dayNum: number | null }[] = [];

  for (let i = 0; i < firstDayIndex; i++) {
    calendarCells.push({ dateStr: null, dayNum: null });
  }

  for (let d = 1; d <= totalDays; d++) {
    const mm = String(currentMonth + 1).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    const dateStr = `${currentYear}-${mm}-${dd}`;
    calendarCells.push({ dateStr, dayNum: d });
  }

  // Month navigation
  const handlePrevMonth = () => {
    if (currentMonth === 0) {
      setCurrentMonth(11);
      setCurrentYear(currentYear - 1);
    } else {
      setCurrentMonth(currentMonth - 1);
    }
  };

  const handleNextMonth = () => {
    if (currentMonth === 11) {
      setCurrentMonth(0);
      setCurrentYear(currentYear + 1);
    } else {
      setCurrentMonth(currentMonth + 1);
    }
  };

  const handleToggleBlockedDate = (cellDate: string) => {
    if (!onSaveBlockedDates) return;
    const isBlocked = blockedDates.includes(cellDate);
    let nextBlocked: string[];
    
    if (isBlocked) {
      nextBlocked = blockedDates.filter(d => d !== cellDate);
    } else {
      nextBlocked = [...blockedDates, cellDate];
    }
    
    onSaveBlockedDates(nextBlocked);
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-4 pb-24 font-sans space-y-5 animate-fade-in">
      
      {/* Header */}
      <div className="flex items-center gap-3 px-1 select-none">
        <div className="p-2.5 bg-[#1C1C1E] border border-neutral-800 rounded-xl text-amber-500">
          <ShieldCheck size={20} />
        </div>
        <div>
          <h2 className="text-[15px] font-black tracking-tight text-white">{companyName} 매장 대시보드</h2>
        </div>
      </div>

      {/* 💳 Sales Statistics Card */}
      <div className="bg-gradient-to-br from-[#121214] via-[#121214] to-[#1C1C1F] p-4.5 rounded-[22px] border border-neutral-800/80 shadow-lg space-y-4">
        <div className="flex items-center justify-between">
          <span className="text-[13px] font-black text-zinc-400 tracking-wider flex items-center gap-1.5">
            <Coins size={14} className="text-amber-500" />
            매출 통계
          </span>
          <div className="flex items-center gap-1 bg-[#1C1C1E] border border-neutral-800/50 rounded-xl p-0.5">
            <button
              type="button"
              onClick={() => setSummaryMonthPrefix((p) => shiftMonthPrefix(p, -1))}
              className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors"
              aria-label="이전 달"
            >
              <ChevronLeft size={14} />
            </button>
            <input
              type="month"
              value={summaryMonthPrefix}
              max={summaryMonthMax}
              onChange={(e) => {
                const v = e.target.value;
                if (v && v <= summaryMonthMax) setSummaryMonthPrefix(v);
              }}
              className="bg-transparent text-[13px] font-black text-amber-400 font-mono text-center min-w-[7rem] outline-none [color-scheme:dark]"
              aria-label="매출 조회 월"
            />
            <button
              type="button"
              disabled={!canGoNextSummary}
              onClick={() => canGoNextSummary && setSummaryMonthPrefix((p) => shiftMonthPrefix(p, 1))}
              className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
              aria-label="다음 달"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>

        <div className="pt-1.5 space-y-4">
          {salesMonthIsNow && (
            <>
              <div>
                <span className="text-[14px] text-[#8E8E93] font-bold block mb-0.5">오늘 매출 · 입고일</span>
                <div className="text-2xl font-black text-amber-400 tracking-tight font-mono">
                  {todaySales.toLocaleString()}원
                </div>
              </div>
              <div className="h-px bg-neutral-800/40" />
            </>
          )}

          <div className="flex justify-between items-center text-[13px] font-mono">
            <div>
              <span className="text-[14px] text-[#8E8E93] font-bold block mb-0.5">
                {monthLabelFromPrefix(summaryMonthPrefix)} 누적
                {salesMonthIsNow ? ' · 오늘까지' : ''}
              </span>
              <span className={`${salesMonthIsNow ? 'text-base' : 'text-2xl text-amber-400'} font-black tracking-tight`}>
                {monthSales == null ? '…' : `${monthSales.toLocaleString()}원`}
              </span>
            </div>
          </div>

          {partnerMix && partnerMix.newCustomers + partnerMix.returningCustomers > 0 ? (
            <>
              <div className="h-px bg-neutral-800/40" />
              <p className="text-[14px] font-bold text-zinc-400">
                신규{' '}
                <span className="text-sky-300 font-mono">{partnerMix.newCustomers}</span>
                {' · '}
                재방문{' '}
                <span className="text-amber-300 font-mono">{partnerMix.returningCustomers}</span>
                <span className="text-zinc-500 font-mono">
                  {' '}
                  (
                  {Math.round(
                    (partnerMix.returningCustomers /
                      (partnerMix.newCustomers + partnerMix.returningCustomers)) *
                      100
                  )}
                  %)
                </span>
              </p>
            </>
          ) : null}

          <div className="h-px bg-neutral-800/40" />

          <div className="space-y-3">
            <span className="text-[14px] text-[#8E8E93] font-bold block">유입별</span>
            {(salesMonthIsNow ? ['today', 'month'] as const : ['month'] as const).map((period) => {
              const snapReady = period === 'month' && pastCompanySnap?.status === 'ready';
              const otherCount = snapReady
                ? pastCompanySnap.homepage + pastCompanySnap.onsite
                : 0;
              const mixedSources = snapReady && pastCompanySnap.airpick > 0 && otherCount > 0;
              const metrics = snapReady
                ? {
                    'airpick-b2c': {
                      count: pastCompanySnap.airpick,
                      revenue: otherCount === 0 ? pastCompanySnap.revenue : 0,
                    },
                    other: {
                      count: otherCount,
                      revenue: pastCompanySnap.airpick === 0 ? pastCompanySnap.revenue : 0,
                    },
                  }
                : period === 'today'
                  ? todaySourceMetrics
                  : monthSourceMetrics;
              const totalRev = mixedSources
                ? metrics['airpick-b2c'].count + metrics.other.count
                : GROUPED_SOURCE_ROWS.reduce((s, row) => s + metrics[row.key].revenue, 0);
              const monthNum = parseInt(summaryMonthPrefix.split('-')[1], 10);
              const title = period === 'today'
                ? '오늘'
                : salesMonthIsNow
                  ? `${monthNum}월 · 오늘까지`
                  : `${monthNum}월 전체`;
              return (
                <div key={period} className="space-y-2">
                  <div className="text-[13px]">
                    <span className="text-zinc-500 font-bold">{title}</span>
                  </div>
                  <div className="space-y-1.5">
                    {GROUPED_SOURCE_ROWS.map(({ key, label }) => {
                      const { count, revenue } = metrics[key];
                      const pct = totalRev > 0
                        ? Math.round(((mixedSources ? count : revenue) / totalRev) * 100)
                        : 0;
                      return (
                        <div key={`${period}-${key}`} className="flex items-center gap-2">
                          <span
                            className={`shrink-0 text-xs font-black px-1.5 py-0.5 rounded border ${groupedBookingSourceBadgeClass(key)}`}
                          >
                            {label}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="h-1.5 bg-neutral-800 rounded-full overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  key === 'airpick-b2c' ? 'bg-fuchsia-500' : 'bg-sky-500'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                          <span className="text-[13px] text-zinc-400 font-mono shrink-0 w-16 text-right">
                            {count}건
                          </span>
                          <span className="text-[13px] text-zinc-200 font-bold font-mono shrink-0 w-20 text-right">
                            {mixedSources ? '' : `${revenue.toLocaleString()}원`}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── 접수내역 CRM (합친 섹션) ────────────────────────── */}
      {(() => {
        const activeRes = reservations.filter(r => r.status !== 'cancelled');
        const crmCounts = {
          today_reserve: activeRes.filter(r => isTodayReserveRow(r, crmDate)).length,
          today_parked: activeRes.filter(
            (r) => reservationCheckedInOn(r, crmDate) && isAdmitted(r.status)
          ).length,
          today_released: activeRes.filter(r =>
            r.status === 'completed_out' && reservationExitOn(r, crmDate)
          ).length,
        };
        const crmFiltered = (() => {
          const q = crmSearch.trim().toLowerCase().replace(/[ㄱ-ㅎㅏ-ㅣ\s]+$/, '');
          if (q) {
            return activeRes.filter(r =>
              (r.carNumber || '').toLowerCase().includes(q) ||
              (r.userName || '').toLowerCase().includes(q)
            );
          }
          return activeRes.filter(r => {
            if (crmTab === 'today_reserve') return isTodayReserveRow(r, crmDate);
            if (crmTab === 'today_parked') {
              return reservationCheckedInOn(r, crmDate) && isAdmitted(r.status);
            }
            if (crmTab === 'today_released') {
              return r.status === 'completed_out' && reservationExitOn(r, crmDate);
            }
            return false;
          });
        })();

        const getStatusBadge = (status: string) => (
          <span className={`text-xs font-bold px-2 py-0.5 rounded-lg border ${adminStatusBadgeClass(status)}`}>
            {statusToLabel(status, 'admin')}
          </span>
        );

        return (
          <div className="space-y-3 pt-1 border-t border-neutral-800/60">
            <h3 className="px-0.5 text-[13px] text-zinc-400 font-black tracking-wider flex items-center gap-1.5">
              <ClipboardList size={13} className="text-amber-500" />
              주차접수 현황
            </h3>

            {/* CRM 조회일 */}
            <DateNavBar
              selectedDate={crmDate}
              onChangeDate={setCrmDate}
              onOpenCalendar={() => setCrmDatePickerOpen(true)}
              maxDate={todayStr}
            />

            {/* 검색 */}
            <div className="relative">
              <Search size={13} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                type="text"
                placeholder="차량번호 또는 고객명 검색…"
                value={crmSearch}
                onChange={(e) => setCrmSearch(e.target.value)}
                className="w-full bg-[#1C1C1E] border border-neutral-800/60 text-[13px] rounded-xl pl-9 pr-4 py-2.5 text-white placeholder-zinc-500 outline-none focus:border-amber-500/80 transition-all font-semibold"
              />
            </div>

            {/* 탭 */}
            <div className="grid grid-cols-3 gap-1.5 p-1 bg-neutral-900 rounded-xl border border-neutral-800/50 select-none text-center">
              {([
                { key: 'today_reserve', label: '당일 예약', color: 'bg-amber-500 text-neutral-950', count: crmCounts.today_reserve },
                { key: 'today_parked',  label: '주차 완료', color: 'bg-[#A855F7] text-white',      count: crmCounts.today_parked },
                { key: 'today_released',label: '출차 완료', color: 'bg-[#22C55E] text-white',      count: crmCounts.today_released },
              ] as const).map(({ key, label, color, count }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => { setCrmTab(key); setCrmSearch(''); }}
                  className={`py-2 rounded-lg text-[13px] font-bold transition-all flex flex-col items-center gap-0.5 leading-tight ${
                    crmTab === key && !crmSearch ? color + ' shadow-sm' : 'text-zinc-400 hover:text-white hover:bg-neutral-800/40'
                  }`}
                >
                  <span>{label}</span>
                  <span className="text-[13px] font-mono font-extrabold">{count}건</span>
                </button>
              ))}
            </div>

            {/* 리스트 */}
            {crmFiltered.length === 0 ? (
              <div className="text-center py-8 bg-[#1C1C1E] rounded-2xl border border-neutral-850">
                <ShieldAlert size={24} className="mx-auto text-zinc-600 mb-2" />
                <p className="text-[13px] text-zinc-500 font-bold">해당 조건의 접수 내역이 없습니다.</p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {crmFiltered.map((res, idx) => {
                  const space = parkingCrmLabel(
                    res,
                    resolveCompanyLotsForReservation(companies, res.companyId)
                  );
                  const operatorBrandLabel = resolveOperatorBrandLabel(
                    res,
                    companies,
                    multiOperatorScope
                  );
                  return (
                    <div
                      key={`${res.id}-${idx}`}
                      role={onEditReservation ? 'button' : undefined}
                      tabIndex={onEditReservation ? 0 : undefined}
                      onClick={() => onEditReservation?.(res)}
                      onKeyDown={(e) => {
                        if (!onEditReservation) return;
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onEditReservation(res);
                        }
                      }}
                      className="bg-[#1C1C1E] border border-neutral-800/80 rounded-2xl p-3.5 space-y-2 hover:border-neutral-700/80 cursor-pointer transition-all active:scale-[0.99]"
                    >
                      <div className="flex justify-between items-center">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[13px] font-black text-white font-mono">{res.carNumber}</span>
                          <span className="text-[13px] text-zinc-500 truncate">{res.carModel}</span>
                          <CustomerVisitBadge reservation={res} pool={visitOrdinalPool} />
                          {(() => {
                            const grouped = toGroupedBookingSource(resolveBookingSourceFromReservation(res));
                            if (grouped === 'other') return null;
                            return (
                              <span
                                className={`text-xs font-black px-1.5 py-0.5 rounded border shrink-0 ${groupedBookingSourceBadgeClass(grouped)}`}
                              >
                                {groupedBookingSourceLabel(grouped)}
                              </span>
                            );
                          })()}
                        </div>
                        {getStatusBadge(res.status)}
                      </div>
                      {operatorBrandLabel ? (
                        <MetaField label="업체" value={operatorBrandLabel} />
                      ) : null}
                      <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[14px]">
                        <div className="text-zinc-500">입고: <span className="text-zinc-300 font-mono">{res.departureDate} {res.departureTime}</span></div>
                        <div className="text-zinc-500">주차: <span className="text-zinc-300 font-mono">{space}</span></div>
                        <div className="text-zinc-500">고객: <span className="text-zinc-300">{res.userName}</span></div>
                        <div className="text-zinc-500">금액: <span className="text-amber-400 font-black font-mono">{(res.totalPrice||0).toLocaleString()}원</span></div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {/* 📊 월별 흐름 */}
      <div className="space-y-3 pt-1 border-t border-neutral-800/60">
        <div className="flex items-center justify-between gap-2 px-1 select-none">
          <h3 className="text-[13px] text-zinc-400 font-extrabold tracking-wider uppercase shrink-0">
            입·출차 요약
          </h3>
          <div className="flex items-center gap-1 bg-[#1C1C1E] border border-neutral-800/50 rounded-xl p-1">
            <button
              type="button"
              onClick={() => setSummaryMonthPrefix((p) => shiftMonthPrefix(p, -1))}
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors"
              aria-label="이전 달"
            >
              <ChevronLeft size={16} />
            </button>
            <input
              type="month"
              value={summaryMonthPrefix}
              max={summaryMonthMax}
              onChange={(e) => {
                const v = e.target.value;
                if (v && v <= summaryMonthMax) setSummaryMonthPrefix(v);
              }}
              className="bg-transparent text-[13px] font-black text-amber-400 font-mono text-center min-w-[7.5rem] outline-none [color-scheme:dark]"
              aria-label="조회 월"
            />
            <button
              type="button"
              disabled={!canGoNextSummary}
              onClick={() =>
                canGoNextSummary && setSummaryMonthPrefix((p) => shiftMonthPrefix(p, 1))
              }
              className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
              aria-label="다음 달"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between px-1 select-none">
            <p className="text-[13px] text-zinc-500 font-bold">
              {monthLabelFromPrefix(summaryMonthPrefix)}
            </p>
          </div>

          {/* 현재 재차(주차 중) + 월 요약 */}
          <div className="grid grid-cols-4 gap-2 select-none">
            <div className="col-span-1 bg-[#1C1C1E] border border-neutral-800/40 rounded-2xl p-3 flex flex-col justify-center">
              <span className="text-[13px] text-zinc-500 font-bold tracking-wider leading-tight">주차 중</span>
              <span className="text-xl font-black text-white font-mono leading-none mt-1">
                {parkedNow}<span className="text-[14px] ml-0.5">대</span>
              </span>
            </div>
            <div className="col-span-3 bg-[#1C1C1E] border border-neutral-800/40 rounded-2xl p-3 grid grid-cols-4 gap-1 items-center">
              <div className="text-center">
                <span className="text-[13px] text-zinc-500 font-bold block tracking-wider leading-tight">예약</span>
                <span className="text-[15px] font-black text-white font-mono">{shownMonthReserved}</span>
              </div>
              <div className="text-center border-l border-neutral-800/60">
                <span className="text-[13px] text-zinc-500 font-bold block tracking-wider leading-tight">입고</span>
                <span className="text-[15px] font-black text-white font-mono">{shownMonthAdmitted}</span>
              </div>
              <div className="text-center border-l border-neutral-800/60">
                <span className="text-[13px] text-zinc-500 font-bold block tracking-wider leading-tight">출고</span>
                <span className="text-[15px] font-black text-white font-mono">{shownMonthExited}</span>
              </div>
              <div className="text-center border-l border-neutral-800/60">
                <span className="text-[13px] text-zinc-500 font-bold block tracking-wider leading-tight">취소</span>
                <span className="text-[15px] font-black text-rose-400 font-mono">{shownMonthCancelled}</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <CustomDatePickerModal
        isOpen={crmDatePickerOpen}
        onClose={() => setCrmDatePickerOpen(false)}
        initialValue={crmDate}
        onSelect={(dateStr) => {
          setCrmDate(dateStr > todayStr ? todayStr : dateStr);
          setCrmDatePickerOpen(false);
        }}
        title="CRM 조회일 선택"
        maxDate={todayStr}
      />

    </div>
  );
}
