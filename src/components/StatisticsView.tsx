import { reservationMatchesKeyword } from '../utils/reservationSearch';
import { internalPhoneSet, internalTestReason } from '../utils/internalTest';
import { subscribeInternalPhones, saveInternalPhones, INTERNAL_PHONES_MAX } from '../lib/hqInternalConfig';
import { formatPhoneDisplay, normalizePhoneDigits } from '../utils/phone';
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
  isNotYetAdmitted,
  isParked,
  statusToLabel,
} from '../utils/reservationStatus';
import { normalizeDateString } from '../utils/reservationNormalize';
import { getKSTDateOnlyString, shiftYmd, toKSTDateOnlyString } from '../utils/kstDate';
import {
  companyMonthSnapshotId,
  fetchCompanyMonthSnapshot,
} from '../lib/companyMonthSnapshot';
import CustomerVisitBadge from './CustomerVisitBadge';
import DateNavBar from './DateNavBar';
import {
  aggregateGroupedBookingSourceMetrics,
  groupedBookingSourceBadgeClass,
  groupedBookingSourceLabel,
  GROUPED_SOURCE_ROWS,
  toGroupedBookingSource,
  resolveBookingSourceFromReservation,
} from '../utils/bookingSource';
import {
  buildHqTodayCompanyRows,
  computePerCompanyCustomerMix,
  exitDateYmd,
  filterAdmittedInMonth,
  monthLabelFromPrefix,
  shiftMonthPrefix,
} from '../utils/hqAnalytics';
import HqAcquisitionView from './HqAcquisitionView';
import AcquisitionFunnelView from './AcquisitionFunnelView';
import HqDateRangePicker, {
  hqDayLabel as rangeDayLabel,
  hqMonthEnd,
  hqSpanDays,
  type HqRangePreset,
} from './HqDateRangePicker';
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
import { saveCompanySalesBasis, type SalesBasis } from '../lib/companySalesBasis';
import { isOnlinePaid, isReservationUnpaid } from '../utils/paymentStatus';
import { alimtalkTimeLabel, recentAlimtalkSummary } from '../utils/alimtalkStatus';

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

function reservationExitYmd(r: Reservation): string {
  return r.actualExitTime
    ? normalizeDateString(r.actualExitTime.slice(0, 10))
    : normalizeDateString(r.arrivalDate);
}

function reservationExitOn(r: Reservation, ymd: string): boolean {
  return reservationExitYmd(r) === ymd;
}

/** 출고(찾는 날·반납 처리일)가 그 달 오늘까지인지 */
function reservationExitInMonthThrough(r: Reservation, monthPrefix: string, throughYmd: string): boolean {
  const exitYmd = reservationExitYmd(r);
  return exitYmd.startsWith(monthPrefix) && exitYmd <= throughYmd;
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

/** 숫자 아래 「에어픽 N · 홈·현장 M」 — 좁은 칸이면 두 줄 */
function SourceSplit({
  airpick,
  other,
  money,
  stacked,
}: {
  airpick: number;
  other: number;
  money?: boolean;
  stacked?: boolean;
}) {
  const fmt = (n: number) => (money ? `${n.toLocaleString()}원` : n.toLocaleString());
  return (
    <span
      className={`text-[12px] font-bold font-mono ${stacked ? 'flex flex-col leading-tight mt-0.5' : 'block'}`}
    >
      <span className={airpick > 0 ? 'text-fuchsia-300' : 'text-zinc-600'}>에어픽 {fmt(airpick)}</span>
      {stacked ? null : <span className="text-zinc-600"> · </span>}
      <span className={other > 0 ? 'text-sky-300' : 'text-zinc-600'}>홈·현장 {fmt(other)}</span>
    </span>
  );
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
  /** 매출 카드 「미납」을 눌렀을 때 — 주차접수 현황에 오늘 미납만 */
  const [crmUnpaidOnly, setCrmUnpaidOnly] = useState(false);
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
    exitRevenue: number | null;
    reserved: number;
    admitted: number;
    settled: number;
    cancelled: number;
    airpick: number;
    homepage: number;
    onsite: number;
  } | null>(null);
  const [hqMonthPrefix, setHqMonthPrefix] = useState(() => getKSTDateOnlyString().substring(0, 7));
  /** 업체 매출 기준 — 입고(기본) / 출고. 업체 문서 salesBasis */
  const companySalesBasis: SalesBasis =
    companies.find((c) => c.id === currentCompanyId)?.salesBasis === 'checkout' ? 'checkout' : 'checkin';
  const [salesBasis, setSalesBasis] = useState<SalesBasis>(companySalesBasis);
  useEffect(() => {
    setSalesBasis(companySalesBasis);
  }, [companySalesBasis]);
  const changeSalesBasis = (next: SalesBasis) => {
    if (next === salesBasis) return;
    const prev = salesBasis;
    setSalesBasis(next);
    saveCompanySalesBasis(currentCompanyId, next).catch((err) => {
      console.warn('salesBasis save failed:', err);
      setSalesBasis(prev);
      alert('매출 기준을 저장하지 못했어요. 잠시 후 다시 눌러 주세요.');
    });
  };
  const [hqTab, setHqTab] = useState<'today' | 'acquisition' | 'settlement'>('today');
  /** 오늘 탭 · 업체 카드 펼침 */
  const [hqTodayFocusId, setHqTodayFocusId] = useState<string | null>(null);
  /** 본사 통계에서 뺄 내부 전화번호 (hqInternal/config) */
  const [internalPhones, setInternalPhones] = useState<string[]>([]);
  const [internalPanelOpen, setInternalPanelOpen] = useState(false);
  const [internalPhoneInput, setInternalPhoneInput] = useState('');
  const [internalSaving, setInternalSaving] = useState(false);
  const [internalError, setInternalError] = useState('');
  useEffect(() => {
    if (!isSuperAdmin) return undefined;
    return subscribeInternalPhones(setInternalPhones, () => setInternalPhones([]));
  }, [isSuperAdmin]);
  const internalPhoneKeys = useMemo(() => internalPhoneSet(internalPhones), [internalPhones]);
  const updateInternalPhones = async (next: string[]) => {
    setInternalSaving(true);
    setInternalError('');
    try {
      await saveInternalPhones(next);
    } catch {
      setInternalError('저장하지 못했어요. 본사 계정으로 다시 로그인해 주세요.');
    } finally {
      setInternalSaving(false);
    }
  };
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
  /** 본사 「현황」 기간 — 기본은 오늘 하루(자정에 날이 바뀜, 업체 앱과 같게). 하루·기간 모두 */
  const [hqRange, setHqRange] = useState(() => {
    const d = getKSTDateOnlyString();
    return { from: d, to: d };
  });
  const hqDayDefaultRef = useRef(hqRange.from);
  // 실시간 창 밖 날짜를 고르면 그 기간만 불러옴 (docs/work/reservation-load-plan.md)
  {
    const [cf, ct] = rangeAroundToday(crmDate, 30, 1);
    useReservationRange(cf, ct);
    const [sf, st] = monthRange(summaryMonthPrefix);
    useReservationRange(sf, st);
    const [hf, ht] = monthRange(hqMonthPrefix);
    useReservationRange(hf, ht);
    // 현황 기간 — 장기 주차 출차·접수 차이를 위해 앞뒤 31일 여유 (월 통계와 같은 방식)
    useReservationRange(shiftYmd(hqRange.from, -31), shiftYmd(hqRange.to, 31));
  }

  // 본사 일별: 기본 날짜(영업일)가 바뀌면, 그 날을 보고 있을 때만 따라간다 — 지난 날을 보는 중이면 유지
  useEffect(() => {
    const id = setInterval(() => {
      const next = getKSTDateOnlyString();
      const prevDefault = hqDayDefaultRef.current;
      if (next === prevDefault) return;
      hqDayDefaultRef.current = next;
      setHqRange((cur) =>
        cur.from === prevDefault && cur.to === prevDefault ? { from: next, to: next } : cur
      );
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
      exitRevenue: null,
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
          exitRevenue: row?.exitRevenue ?? null,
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
            exitRevenue: null,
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

  // 유입별도 위 매출과 같은 기준(입고·출고)으로 — 예전엔 출고 기준을 골라도 유입별만 입고 기준이라 합이 안 맞았다
  const todaySourceMetrics = useMemo(
    () =>
      aggregateGroupedBookingSourceMetrics(activeReservations, (r) =>
        salesBasis === 'checkout' ? reservationExitOn(r, todayStr) : reservationDepartureOn(r, todayStr)
      ),
    [activeReservations, todayStr, salesBasis]
  );

  const monthSourceMetrics = useMemo(
    () =>
      aggregateGroupedBookingSourceMetrics(activeReservations, (r) =>
        salesBasis === 'checkout'
          ? reservationExitInMonthThrough(r, summaryMonthPrefix, salesMonthThrough)
          : reservationDepartureInMonthThrough(r, summaryMonthPrefix, salesMonthThrough)
      ),
    [activeReservations, summaryMonthPrefix, salesMonthThrough, salesBasis]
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

    // 내부 테스트 예약(내부 기기·데모 업체·내부 번호·이름에 테스트)은 현황·유입·정산에서 뺀다
    const internalTestRes = localMergedRes.filter(
      (r) => r.status !== 'cancelled' && internalTestReason(r, internalPhoneKeys) !== null
    );
    const internalTestIds = new Set(internalTestRes.map((r) => r.id));
    const masterActiveRes = localMergedRes.filter(
      (r) => r.status !== 'cancelled' && !internalTestIds.has(r.id)
    );

    const hqFrom = hqRange.from;
    const hqTo = hqRange.to;
    const hqInRange = (ymd: string) => !!ymd && ymd >= hqFrom && ymd <= hqTo;
    const hqIsSingleDay = hqFrom === hqTo;
    const hqDefaultDay = hqDayDefaultRef.current;

    // 기간에 오늘 이후가 있으면: 아직 안 들어온·안 나간 예정 대수
    const hqPlannedIn = masterActiveRes.filter((r) => {
      const d = normalizeDateString(r.departureDate);
      return hqInRange(d) && d >= todayStr && isNotYetAdmitted(r.status);
    }).length;
    const hqPlannedOut = masterActiveRes.filter((r) => {
      const d = normalizeDateString(r.arrivalDate);
      return hqInRange(d) && d >= todayStr && (isNotYetAdmitted(r.status) || isParked(r.status));
    }).length;

    /** 오늘(또는 새벽 영업일)이 들어간 기간일 때만 「주차중」 같은 지금 숫자를 보여준다 */
    const hqDayIsLive =
      (hqFrom <= todayStr && hqTo >= todayStr) ||
      (hqFrom <= hqDefaultDay && hqTo >= hqDefaultDay);
    const hqDayLabel = hqIsSingleDay
      ? hqFrom === todayStr
        ? '오늘'
        : hqFrom === shiftYmd(todayStr, -1)
          ? '어제'
          : rangeDayLabel(hqFrom)
      : '기간';

    const hqTodayCompanyRows = buildHqTodayCompanyRows(masterActiveRes, hqFrom, companies, hqTo);
    const hqRangeMix = computePerCompanyCustomerMix(
      masterActiveRes,
      masterActiveRes.filter((r) => hqInRange(normalizeDateString(r.departureDate)))
    );
    const HQ_FOCUS_MAX = 80;
    const hqTodayFocusAll =
      hqTodayFocusId == null
        ? []
        : masterActiveRes
            .filter((r) => {
              if (!reservationMatchesCompanyId(r, hqTodayFocusId)) return false;
              return (
                hqInRange(toKSTDateOnlyString(r.createdAt)) ||
                hqInRange(normalizeDateString(r.departureDate)) ||
                (hqInRange(exitDateYmd(r)) && r.status === 'completed_out') ||
                (hqDayIsLive && isParked(r.status))
              );
            })
            .sort((a, b) =>
              normalizeDateString(a.departureDate).localeCompare(normalizeDateString(b.departureDate))
            );
    const hqTodayFocusRows = hqTodayFocusAll.slice(0, HQ_FOCUS_MAX);

    // 위 카드 = 업체 행 합. 각 숫자 아래 에어픽 / 홈·현장 나눠 보기
    const hqSum = (pick: (r: (typeof hqTodayCompanyRows)[number]) => number) =>
      hqTodayCompanyRows.reduce((acc, r) => acc + pick(r), 0);
    const hqSummaryCards: { label: string; unit: string; total: number | null; airpick: number }[] = [
      {
        label: hqIsSingleDay ? '당일 예약' : '예약 (접수일)',
        unit: '건',
        total: hqSum((r) => r.received),
        airpick: hqSum((r) => r.airpick),
      },
      { label: '입차', unit: '대', total: hqSum((r) => r.admitted), airpick: hqSum((r) => r.admittedAirpick) },
      { label: '출차', unit: '대', total: hqSum((r) => r.exited), airpick: hqSum((r) => r.exitedAirpick) },
      {
        label: '주차중 (지금)',
        unit: '대',
        total: hqDayIsLive ? hqSum((r) => r.parked) : null,
        airpick: hqSum((r) => r.parkedAirpick),
      },
    ];
    const hqSalesTotal = hqSum((r) => r.sales);
    const hqSalesAirpick = hqSum((r) => r.salesAirpick);

    const hqMaxYmd = hqMonthEnd(todayStr);
    const hqMinYmd = shiftYmd(todayStr, -365);
    const hqPresets: HqRangePreset[] = [
      { id: 'today', label: '일별', from: hqDefaultDay, to: hqDefaultDay },
      { id: 'month', label: '이번 달', from: `${todayStr.slice(0, 7)}-01`, to: hqMaxYmd },
    ];
    /** 한 번에 최대 93일 — 길게 고르면 끝 날짜 기준으로 줄인다 */
    const setHqRangeClamped = (from: string, to: string) => {
      const clamp = (v: string) => (v < hqMinYmd ? hqMinYmd : v > hqMaxYmd ? hqMaxYmd : v);
      let a = clamp(from);
      const b = clamp(to);
      if (a > b) a = b;
      if (hqSpanDays(a, b) > 93) a = shiftYmd(b, -92);
      setHqRange({ from: a, to: b });
      setHqTodayFocusId(null);
    };

    const hqDayPicker = (
      <HqDateRangePicker
        fromYmd={hqFrom}
        toYmd={hqTo}
        minYmd={hqMinYmd}
        maxYmd={hqMaxYmd}
        todayYmd={todayStr}
        presets={hqPresets}
        onChange={setHqRangeClamped}
      />
    );

    const hqTabs = [
      { id: 'today' as const, label: '현황' },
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

        <div className="rounded-xl border border-neutral-800/50 bg-[#1C1C1E]/60 px-3 py-2 text-[13px]">
          <button
            type="button"
            onClick={() => setInternalPanelOpen((v) => !v)}
            className="w-full flex items-center justify-between gap-2 text-left"
          >
            <span className="text-zinc-400 font-semibold">
              테스트 예약 <span className="text-zinc-200 font-black">{internalTestRes.length}건</span> 빼고 셉니다
            </span>
            <span className="text-zinc-500 font-bold shrink-0">
              내부 번호 {internalPhones.length}개 {internalPanelOpen ? '닫기' : '관리'}
            </span>
          </button>
          {internalPanelOpen && (
            <div className="mt-2 space-y-2 border-t border-neutral-800/60 pt-2">
              <p className="text-zinc-500 leading-relaxed">
                빼는 기준: 내부 기기에서 넣은 예약(에어픽 사이트에 <span className="font-mono text-zinc-300">?internal=1</span>로 한 번 들어온 폰·PC) · 데모 업체 ·
                아래 내부 번호 · 고객명이나 차량번호에 「테스트」. 내부 기기는 방문 수에도 안 잡혀요.
              </p>
              {internalPhones.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {internalPhones.map((p) => (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1 rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 font-mono text-zinc-200"
                    >
                      {formatPhoneDisplay(p)}
                      <button
                        type="button"
                        disabled={internalSaving}
                        onClick={() => void updateInternalPhones(internalPhones.filter((x) => x !== p))}
                        className="text-zinc-500 hover:text-rose-400 font-black"
                        aria-label={`${formatPhoneDisplay(p)} 빼기`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <form
                className="flex gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  const d = normalizePhoneDigits(internalPhoneInput);
                  if (d.length < 10) {
                    setInternalError('휴대폰 번호를 확인해 주세요.');
                    return;
                  }
                  if (internalPhones.length >= INTERNAL_PHONES_MAX) {
                    setInternalError(`최대 ${INTERNAL_PHONES_MAX}개까지 넣을 수 있어요.`);
                    return;
                  }
                  setInternalPhoneInput('');
                  void updateInternalPhones([...internalPhones, d]);
                }}
              >
                <input
                  value={internalPhoneInput}
                  onChange={(e) => setInternalPhoneInput(e.target.value)}
                  inputMode="tel"
                  placeholder="내부 번호 추가 (대표·직원 폰)"
                  className="flex-1 min-w-0 rounded-lg border border-neutral-800 bg-neutral-900 px-2.5 py-1.5 text-white placeholder:text-zinc-600 outline-none focus:border-amber-500/60"
                />
                <button
                  type="submit"
                  disabled={internalSaving || !internalPhoneInput.trim()}
                  className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 font-black text-neutral-950 disabled:opacity-50"
                >
                  {internalSaving ? '저장…' : '추가'}
                </button>
              </form>
              {internalError && <p className="text-rose-400 font-bold">{internalError}</p>}
            </div>
          )}
        </div>

        {hqTab === 'today' && (
          <div className="space-y-3">
            {hqDayPicker}
            {(() => {
              // 알림톡 — 최근 7일 보낸 건수와 실패 목록 (본사만)
              const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
              const { sentCount, failures } = recentAlimtalkSummary(localMergedRes, since);
              return (
                <div
                  className={`rounded-2xl border px-4 py-3 ${
                    failures.length > 0
                      ? 'border-rose-500/40 bg-rose-500/5'
                      : 'border-neutral-800/80 bg-[#121214]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-black text-zinc-300">알림톡 · 최근 7일</span>
                    <span className="text-[13px] font-bold text-zinc-500">
                      보냄 {sentCount}건
                      {failures.length > 0 ? (
                        <span className="ml-1.5 text-rose-300">실패 {failures.length}건</span>
                      ) : (
                        ' · 실패 없음'
                      )}
                    </span>
                  </div>
                  {failures.length > 0 ? (
                    <ul className="mt-2 space-y-1">
                      {failures.slice(0, 8).map(({ reservation: r, entry }) => {
                        const company = companies.find((c) => c.id === r.companyId);
                        return (
                          <li key={`${r.id}-${entry.event}`}>
                            <button
                              type="button"
                              onClick={() => onEditReservation?.(r)}
                              className="w-full rounded-xl bg-neutral-900/70 px-3 py-2 text-left"
                            >
                              <span className="block text-[13px] font-black text-white">
                                {r.carNumber || '—'} · {entry.label}
                                <span className="ml-1.5 font-bold text-zinc-500">
                                  {company?.name || r.companyId} · {alimtalkTimeLabel(entry.at)}
                                </span>
                              </span>
                              <span className="block text-[12px] font-bold text-rose-300">{entry.error}</span>
                            </button>
                          </li>
                        );
                      })}
                      {failures.length > 8 ? (
                        <li className="text-[12px] font-bold text-zinc-500 px-1">외 {failures.length - 8}건</li>
                      ) : null}
                    </ul>
                  ) : null}
                </div>
              );
            })()}
            <div className="grid grid-cols-2 gap-2.5">
              {hqSummaryCards.map((card) => (
                <div
                  key={card.label}
                  className="bg-[#121214] border border-neutral-800/80 rounded-2xl px-4 py-3.5"
                >
                  <span className="text-[13px] text-zinc-500 font-bold block">{card.label}</span>
                  <span className="text-xl font-black text-amber-400 font-mono tracking-tight">
                    {card.total == null ? '—' : `${card.total.toLocaleString()}${card.unit}`}
                  </span>
                  {card.total != null ? (
                    <SourceSplit airpick={card.airpick} other={card.total - card.airpick} />
                  ) : null}
                </div>
              ))}
            </div>
            <div className="bg-[#121214] border border-neutral-800/80 rounded-2xl px-4 py-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] text-zinc-500 font-bold">{hqDayLabel} 매출 · 입고일 기준</span>
                <span className="text-lg font-black text-white font-mono">
                  {hqSalesTotal.toLocaleString()}원
                </span>
              </div>
              <SourceSplit airpick={hqSalesAirpick} other={hqSalesTotal - hqSalesAirpick} money />
              {hqPlannedIn > 0 || hqPlannedOut > 0 ? (
                <p className="text-[13px] font-bold text-amber-300/80">
                  앞으로 입차 예정 {hqPlannedIn}대 · 출차 예정 {hqPlannedOut}대
                </p>
              ) : null}
              <div className="flex items-center gap-3 border-t border-neutral-800 pt-2.5">
                <span className="text-[13px] text-zinc-500 font-bold">
                  예약=접수일 · 입차·매출=입고일 · 출차=출차일
                </span>
                <button
                  type="button"
                  onClick={() => setHqTab('acquisition')}
                  className="ml-auto shrink-0 text-[13px] font-black text-zinc-500 hover:text-white"
                >
                  유입 →
                </button>
              </div>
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
                    { label: hqIsSingleDay ? '당일 예약' : '예약', value: row.received, app: row.airpick },
                    { label: '입차', value: row.admitted, app: row.admittedAirpick },
                    { label: '출차', value: row.exited, app: row.exitedAirpick },
                    {
                      label: '주차중',
                      value: hqDayIsLive ? row.parked : null,
                      app: row.parkedAirpick,
                    },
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
                      {(() => {
                        const mix = hqRangeMix.get(row.id);
                        const newC = mix?.newCustomers ?? 0;
                        const retC = mix?.returningCustomers ?? 0;
                        const total = newC + retC;
                        if (total === 0) return null;
                        return (
                          <p className="text-[13px] font-bold text-zinc-400">
                            입고 손님 신규 <span className="text-sky-300 font-mono">{newC}</span>
                            {' · '}재방문 <span className="text-amber-300 font-mono">{retC}</span>
                            <span className="text-zinc-500 font-mono">
                              {' '}
                              ({Math.round((retC / total) * 100)}%)
                            </span>
                          </p>
                        );
                      })()}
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
                            {m.value != null ? (
                              <SourceSplit airpick={m.app} other={m.value - m.app} stacked />
                            ) : null}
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
                          {hqTodayFocusAll.length > hqTodayFocusRows.length ? (
                            <p className="text-[13px] text-zinc-500 font-bold py-1">
                              {hqTodayFocusAll.length}건 중 {hqTodayFocusRows.length}건만 보여요. 기간을 줄여 보세요.
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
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
          <div className="space-y-4">
            <HqAcquisitionView companies={companies} reservations={masterActiveRes} />
            {/* 예전 「주차 업체 → 명함 QR · B2C」 — 유입은 여기 한곳에서 */}
            <AcquisitionFunnelView companies={companies} currentCompanyId={AIRPICK_HQ_ID} isSuperAdmin />
          </div>
        )}
      </div>
    );
  }

  // --- Rendering Path B: B2B Partner Owner Dashboard (isSuperAdmin === false) ---
  // Real-time calculated statistics from active reservations
  // 매출 기준: 입고 = 맡기는 날, 출고 = 찾는 날(반납 처리했으면 그날)
  const salesOnDay = (r: Reservation, ymd: string) =>
    salesBasis === 'checkout' ? reservationExitOn(r, ymd) : reservationDepartureOn(r, ymd);
  const salesInMonthThrough = (r: Reservation) => {
    if (salesBasis !== 'checkout') {
      return reservationDepartureInMonthThrough(r, summaryMonthPrefix, salesMonthThrough);
    }
    return reservationExitInMonthThrough(r, summaryMonthPrefix, salesMonthThrough);
  };

  const todaySalesRows = activeReservations.filter((r) => salesOnDay(r, todayStr));
  const realTodaySales = todaySalesRows.reduce((sum, r) => sum + (r.totalPrice || 0), 0);

  // 오늘 매출 나눠 보기 — 받은 수단별 · 에어픽 결제 · 미납
  const todayBreakdown = (() => {
    const out = { card: 0, account: 0, cash: 0, online: 0, paidOther: 0, unpaid: 0, unpaidCount: 0 };
    for (const r of todaySalesRows) {
      const won = Math.max(0, r.totalPrice || 0);
      if (isOnlinePaid(r)) out.online += won;
      else if (isReservationUnpaid(r)) {
        out.unpaid += won;
        out.unpaidCount += 1;
      } else if (r.paymentMethod === 'card') out.card += won;
      else if (r.paymentMethod === 'account') out.account += won;
      else if (r.paymentMethod === 'cash') out.cash += won;
      else out.paidOther += won;
    }
    return out;
  })();

  const realMonthSales = activeReservations
    .filter(salesInMonthThrough)
    .reduce((sum, r) => sum + (r.totalPrice || 0), 0);

  const todaySales = realTodaySales;
  const pastCompanySnap =
    !salesMonthIsNow &&
    companyMonthSnap?.month === summaryMonthPrefix &&
    companyMonthSnap.companyId === companyMonthSnapshotId(currentCompanyId)
      ? companyMonthSnap
      : null;
  // 지난달 기록: 출고 기준이면 출고 매출 (12월 전 기록엔 없어서 입고 매출로 보여 줌)
  const pastSnapUsesCheckin =
    salesBasis === 'checkout' && pastCompanySnap?.status === 'ready' && pastCompanySnap.exitRevenue == null;
  const monthSales =
    pastCompanySnap?.status === 'ready'
      ? salesBasis === 'checkout' && pastCompanySnap.exitRevenue != null
        ? pastCompanySnap.exitRevenue
        : pastCompanySnap.revenue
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
            매출
            <span className="ml-1 inline-flex rounded-lg border border-neutral-800 bg-[#1C1C1E] p-0.5">
              {([
                ['checkin', '입고 기준'],
                ['checkout', '출고 기준'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => changeSalesBasis(id)}
                  className={`rounded-md px-2 py-0.5 text-[12px] font-black ${
                    salesBasis === id ? 'bg-amber-500 text-neutral-950' : 'text-zinc-500'
                  }`}
                  aria-pressed={salesBasis === id}
                >
                  {label}
                </button>
              ))}
            </span>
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
          {/* 매출 카드 — 기간마다 합계를 먼저 크게, 아래에 에어픽·홈·현장 한 줄 막대 (2026-12-03 정리) */}
          <div className={`grid gap-3 ${salesMonthIsNow ? 'sm:grid-cols-2' : ''}`}>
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
              const totalCount = GROUPED_SOURCE_ROWS.reduce((sum, row) => sum + metrics[row.key].count, 0);
              // 지난달 기록에 업체별 금액이 없으면 건수 비율로
              const shareBase = mixedSources
                ? totalCount
                : GROUPED_SOURCE_ROWS.reduce((sum, row) => sum + metrics[row.key].revenue, 0);
              const shareOf = (key: (typeof GROUPED_SOURCE_ROWS)[number]['key']) =>
                shareBase > 0
                  ? ((mixedSources ? metrics[key].count : metrics[key].revenue) / shareBase) * 100
                  : 0;
              const airpickPct = Math.round(shareOf('airpick-b2c'));
              const totalWon = period === 'today' ? todaySales : monthSales;
              const monthNum = parseInt(summaryMonthPrefix.split('-')[1], 10);
              const title = period === 'today'
                ? '오늘'
                : salesMonthIsNow
                  ? `${monthNum}월 · 오늘까지`
                  : `${monthNum}월 전체`;
              return (
                <div
                  key={period}
                  className="rounded-2xl border border-neutral-800/80 bg-neutral-900/40 p-4 flex flex-col gap-3"
                >
                  <div>
                    <span className="text-[13px] text-zinc-500 font-bold block">{title}</span>
                    <div
                      className={`mt-0.5 font-black tracking-tight font-mono text-2xl ${
                        period === 'today' || !salesMonthIsNow ? 'text-amber-400' : 'text-white'
                      }`}
                    >
                      {totalWon == null ? '…' : `${totalWon.toLocaleString()}원`}
                    </div>
                    <span className="text-[13px] text-zinc-500 font-bold">
                      {totalCount}건{shareBase > 0 ? ` · 에어픽 ${airpickPct}%` : ''}
                    </span>
                    {period === 'month' && pastSnapUsesCheckin ? (
                      <span className="block text-[12px] font-bold text-zinc-500">이 달은 입고 기준만 있어요</span>
                    ) : null}
                  </div>

                  {/* 한 줄 막대 — 보라 에어픽 / 파랑 홈·현장 */}
                  <div className="h-2 rounded-full bg-neutral-800 overflow-hidden flex">
                    {GROUPED_SOURCE_ROWS.map(({ key }) => (
                      <div
                        key={`${period}-bar-${key}`}
                        className={key === 'airpick-b2c' ? 'bg-fuchsia-500' : 'bg-sky-500'}
                        style={{ width: `${shareOf(key)}%` }}
                      />
                    ))}
                  </div>

                  <div className="space-y-1">
                    {GROUPED_SOURCE_ROWS.map(({ key, label }) => (
                      <div key={`${period}-${key}`} className="flex items-center gap-2 text-[13px]">
                        <span
                          className={`h-2 w-2 rounded-full shrink-0 ${
                            key === 'airpick-b2c' ? 'bg-fuchsia-500' : 'bg-sky-500'
                          }`}
                        />
                        <span className="text-zinc-400 font-bold flex-1">{label}</span>
                        <span className="text-zinc-500 font-mono w-12 text-right">{metrics[key].count}건</span>
                        <span className="text-zinc-200 font-bold font-mono w-24 text-right">
                          {mixedSources ? '' : metrics[key].revenue.toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>

                  {period === 'today' && todaySales > 0 ? (
                    <div className="mt-auto pt-3 border-t border-neutral-800/60 space-y-1 text-[13px] font-bold">
                      {todayBreakdown.unpaidCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setCrmUnpaidOnly(true);
                            setCrmSearch('');
                            setCrmDate(todayStr);
                            window.setTimeout(() => {
                              document.getElementById('stats-crm')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }, 0);
                          }}
                          className="w-full flex items-center justify-between text-rose-300 hover:text-rose-200"
                        >
                          <span>미납 {todayBreakdown.unpaidCount}건</span>
                          <span className="font-mono">
                            {todayBreakdown.unpaid.toLocaleString()} ›
                          </span>
                        </button>
                      ) : null}
                      {(
                        [
                          ['카드', todayBreakdown.card],
                          ['계좌', todayBreakdown.account],
                          ['현금', todayBreakdown.cash],
                          ['완납', todayBreakdown.paidOther],
                          ['에어픽 결제', todayBreakdown.online],
                        ] as const
                      )
                        .filter(([, won]) => won > 0)
                        .map(([label, won]) => (
                          <div key={label} className="flex items-center justify-between text-zinc-500">
                            <span>{label}</span>
                            <span className="font-mono">{won.toLocaleString()}</span>
                          </div>
                        ))}
                    </div>
                  ) : null}

                  {period === 'month' && partnerMix && partnerMix.newCustomers + partnerMix.returningCustomers > 0 ? (
                    <p className="mt-auto pt-3 border-t border-neutral-800/60 text-[13px] font-bold text-zinc-400">
                      신규 <span className="text-sky-300 font-mono">{partnerMix.newCustomers}</span>
                      {' · '}
                      재방문 <span className="text-amber-300 font-mono">{partnerMix.returningCustomers}</span>
                      <span className="text-zinc-500 font-mono">
                        {' '}(
                        {Math.round(
                          (partnerMix.returningCustomers /
                            (partnerMix.newCustomers + partnerMix.returningCustomers)) *
                            100
                        )}
                        %)
                      </span>
                    </p>
                  ) : null}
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
            return activeRes.filter((r) => reservationMatchesKeyword(r, q));
          }
          // 매출 카드 「미납」에서 들어옴 — 오늘 매출에 잡힌 예약 중 미납만
          if (crmUnpaidOnly && crmDate === todayStr) {
            return todaySalesRows.filter((r) => !isOnlinePaid(r) && isReservationUnpaid(r));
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
          <div id="stats-crm" className="space-y-3 pt-1 border-t border-neutral-800/60 scroll-mt-20">
            <h3 className="px-0.5 text-[13px] text-zinc-400 font-black tracking-wider flex items-center gap-1.5">
              <ClipboardList size={13} className="text-amber-500" />
              주차접수 현황
              {crmUnpaidOnly && crmDate === todayStr ? (
                <button
                  type="button"
                  onClick={() => setCrmUnpaidOnly(false)}
                  className="ml-auto rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[12px] text-rose-300"
                >
                  오늘 미납만 보는 중 · 해제
                </button>
              ) : null}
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
                placeholder="차량번호 · 고객명 · 전화 · 예약번호(AP-…) 검색"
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
                  onClick={() => { setCrmTab(key); setCrmSearch(''); setCrmUnpaidOnly(false); }}
                  className={`py-2 rounded-lg text-[13px] font-bold transition-all flex flex-col items-center gap-0.5 leading-tight ${
                    crmTab === key && !crmSearch && !(crmUnpaidOnly && crmDate === todayStr) ? color + ' shadow-sm' : 'text-zinc-400 hover:text-white hover:bg-neutral-800/40'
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
                {/* 목록 합계 — 보고 있는 탭(검색 중이면 검색 결과)의 건수·금액 */}
                {(() => {
                  const label = crmSearch.trim()
                    ? '검색 결과'
                    : crmUnpaidOnly && crmDate === todayStr
                      ? '오늘 미납'
                      : crmTab === 'today_reserve'
                      ? '당일 예약'
                      : crmTab === 'today_parked'
                        ? '주차 완료'
                        : '출차 완료';
                  const sum = crmFiltered.reduce((acc, r) => acc + Math.max(0, r.totalPrice || 0), 0);
                  return (
                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
                      <span className="text-[13px] font-black text-amber-200">
                        {label} 합계 · {crmFiltered.length}건
                      </span>
                      <span className="text-[15px] font-black text-amber-300 font-mono">
                        {sum.toLocaleString()}원
                      </span>
                    </div>
                  );
                })()}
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
