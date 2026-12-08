import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, ChevronLeft, ChevronRight, CalendarRange, Check, Power } from 'lucide-react';
import { normalizeMaxCarsPerHour } from '../utils/hourlyCapacity';
import { normalizeMaxParkedCars } from '../utils/parkingCapacity';
import { normalizeMaxCarsPerDay } from '../utils/dailyIntakeCapacity';
import {
  hoursCoveredByRule,
  normalizeScheduleBlocks,
  scheduleBlockMessage,
  scheduleBlocksFromHours,
  type ScheduleBlockRule,
} from '../utils/scheduleBlock';
import {
  normalizeBookingLeadHours,
  sameDaySettingDetail,
  sameDaySettingFromCompany,
  sameDaySettingLabel,
  type SameDaySetting,
} from '../utils/bookingLead';
import { getAirportTerminals, resolveCompanyAirportId, type AirportTerminalDef } from '../utils/airport';
import type { Company } from '../types';
import { companyParkingTypeAvailability } from '../utils/companyProfile';
import type { ParkingSide } from '../utils/parkingSide';

type Scene = 'usual' | 'date';
type CloseWhere = 'all' | 'airpick';
type BlockLeg = ScheduleBlockRule['leg'];

interface BlockoutCalendarModalProps {
  isOpen: boolean;
  onClose: () => void;
  blockedDates: string[];
  blockedDatesIndoor?: string[];
  blockedDatesOutdoor?: string[];
  cancelCutoffHours?: number;
  sameDayBookingBlocked?: boolean;
  bookingLeadHours?: number;
  hourlyCapEnabled?: boolean;
  maxCarsPerHour?: number;
  parkingCapEnabled?: boolean;
  maxParkedCars?: number;
  maxParkedCarsIndoor?: number;
  maxParkedCarsOutdoor?: number;
  dailyIntakeCapEnabled?: boolean;
  maxCarsPerDay?: number;
  scheduleBlocks?: ScheduleBlockRule[];
  company?: Company | null;
  onSave: (settings: {
    blockedDates: string[];
    blockedDatesIndoor: string[];
    blockedDatesOutdoor: string[];
    cancelCutoffHours: number;
    sameDayBookingBlocked: boolean;
    bookingLeadHours: number;
    hourlyCapEnabled: boolean;
    maxCarsPerHour: number;
    parkingCapEnabled: boolean;
    maxParkedCars: number;
    maxParkedCarsIndoor: number;
    maxParkedCarsOutdoor: number;
    dailyIntakeCapEnabled: boolean;
    maxCarsPerDay: number;
    scheduleBlocks: ScheduleBlockRule[];
    airpickClosed: boolean;
    airpickBlockedDatesIndoor: string[];
    airpickBlockedDatesOutdoor: string[];
    indoorFull: boolean;
    outdoorFull: boolean;
  }) => Promise<void>;
  companyIsOpen: boolean;
  onToggleCompanyOpen: (isOpen: boolean) => Promise<void>;
  companyName: string;
  /** 업체 설정 「운영」 탭 — 팝업 없이 바로 보여 준다 */
  embedded?: boolean;
}

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
const MONTHS = ['1월', '2월', '3월', '4월', '5월', '6월', '7월', '8월', '9월', '10월', '11월', '12월'];

function terminalChipLabel(terminal: AirportTerminalDef): string {
  if (terminal.code === 'T1') return '1터미널';
  if (terminal.code === 'T2') return '2터미널';
  return terminal.shortLabel;
}

function hoursForSelection(
  date: string,
  leg: BlockLeg,
  terminal: string,
  blocked: string[],
  rules: ScheduleBlockRule[]
): number[] {
  if (leg === 'intake' && terminal === 'all' && blocked.includes(date)) {
    return Array.from({ length: 24 }, (_, hour) => hour);
  }
  const hours = new Set<number>();
  for (const rule of rules) {
    if (rule.date !== date || rule.leg !== leg || rule.terminal !== terminal) continue;
    for (const hour of hoursCoveredByRule(rule)) hours.add(hour);
  }
  return [...hours].sort((a, b) => a - b);
}

function blockedDateLine(date: string, side: 'indoor' | 'outdoor' | 'both'): string {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  if (side === 'indoor') return `${month}월 ${day}일 실내 입고는 받지 않습니다.`;
  if (side === 'outdoor') return `${month}월 ${day}일 야외 입고는 받지 않습니다.`;
  return `${month}월 ${day}일 입고는 받지 않습니다.`;
}

function airpickDateLine(date: string, side: 'indoor' | 'outdoor' | 'both'): string {
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const where = side === 'indoor' ? '실내 ' : side === 'outdoor' ? '야외 ' : '';
  return `${month}월 ${day}일 ${where}입고는 에어픽 사이트 예약만 받지 않습니다.`;
}

function kstTodayYmd(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function withDate(dates: string[], date: string, on: boolean): string[] {
  const without = dates.filter((item) => item !== date);
  return on ? [...without, date] : without;
}

export default function BlockoutCalendarModal({
  isOpen,
  onClose,
  blockedDates,
  blockedDatesIndoor,
  blockedDatesOutdoor,
  cancelCutoffHours = 3,
  sameDayBookingBlocked = false,
  bookingLeadHours = 0,
  hourlyCapEnabled = false,
  maxCarsPerHour = 5,
  parkingCapEnabled = false,
  maxParkedCars = 50,
  maxParkedCarsIndoor = 0,
  maxParkedCarsOutdoor = 0,
  dailyIntakeCapEnabled = false,
  maxCarsPerDay = 20,
  scheduleBlocks = [],
  company = null,
  onSave,
  companyIsOpen,
  onToggleCompanyOpen,
  companyName,
  embedded = false,
}: BlockoutCalendarModalProps) {
  const terminals = getAirportTerminals(resolveCompanyAirportId(company));
  const parkingSides = companyParkingTypeAvailability(company);
  const offersBoth = parkingSides.indoor && parkingSides.outdoor;
  const [scene, setScene] = useState<Scene>('usual');
  const [picked, setPicked] = useState<string | null>(null);
  const [leg, setLeg] = useState<BlockLeg>('exit');
  const [terminal, setTerminal] = useState('all');
  const [parkSide, setParkSide] = useState<ParkingSide | 'both'>('both');

  const [currentYear, setCurrentYear] = useState(() => {
    const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return kstDate.getUTCFullYear();
  });
  const [currentMonth, setCurrentMonth] = useState(() => {
    const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return kstDate.getUTCMonth();
  });

  const [localBlocked, setLocalBlocked] = useState<string[]>(() => [...blockedDates]);
  const [localIndoor, setLocalIndoor] = useState<string[]>(() => [...blockedDates]);
  const [localOutdoor, setLocalOutdoor] = useState<string[]>(() => [...blockedDates]);
  const [localSameDay, setLocalSameDay] = useState<SameDaySetting>(() =>
    sameDaySettingFromCompany({ sameDayBookingBlocked, bookingLeadHours })
  );
  const [localHourlyCapEnabled, setLocalHourlyCapEnabled] = useState(hourlyCapEnabled);
  const [localMaxCarsPerHour, setLocalMaxCarsPerHour] = useState(
    normalizeMaxCarsPerHour(maxCarsPerHour) || 5
  );
  const [localParkingCapEnabled, setLocalParkingCapEnabled] = useState(parkingCapEnabled);
  const [localMaxParkedCars, setLocalMaxParkedCars] = useState(
    normalizeMaxParkedCars(maxParkedCars) || 50
  );
  const [localMaxIndoor, setLocalMaxIndoor] = useState(
    normalizeMaxParkedCars(maxParkedCarsIndoor) || normalizeMaxParkedCars(maxParkedCars) || 50
  );
  const [localMaxOutdoor, setLocalMaxOutdoor] = useState(
    normalizeMaxParkedCars(maxParkedCarsOutdoor) || normalizeMaxParkedCars(maxParkedCars) || 50
  );
  const [localDailyEnabled, setLocalDailyEnabled] = useState(dailyIntakeCapEnabled);
  const [localMaxCarsPerDay, setLocalMaxCarsPerDay] = useState(
    normalizeMaxCarsPerDay(maxCarsPerDay) || 20
  );
  const [localBlocks, setLocalBlocks] = useState<ScheduleBlockRule[]>(() =>
    normalizeScheduleBlocks(scheduleBlocks)
  );
  /** 에어픽 사이트 예약만 막기 — 업체 홈페이지·전화 접수는 그대로 */
  const [localAirpickClosed, setLocalAirpickClosed] = useState(company?.airpickClosed === true);
  const [localApIndoor, setLocalApIndoor] = useState<string[]>(() => [...(company?.airpickBlockedDatesIndoor ?? [])]);
  const [localApOutdoor, setLocalApOutdoor] = useState<string[]>(() => [...(company?.airpickBlockedDatesOutdoor ?? [])]);
  const [apDate, setApDate] = useState(() => kstTodayYmd());
  const [apSide, setApSide] = useState<ParkingSide | 'both'>('both');
  const [apWhere, setApWhere] = useState<CloseWhere>('all');
  /** 만차 스위치 — 기간 없이 그 종류를 막음 (모든 접수, 새 예약만) */
  const [localIndoorFull, setLocalIndoorFull] = useState(company?.indoorFull === true);
  const [localOutdoorFull, setLocalOutdoorFull] = useState(company?.outdoorFull === true);
  const [showDetail, setShowDetail] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const syncedOpen = useRef(false);

  useEffect(() => {
    if (!isOpen) {
      syncedOpen.current = false;
      return;
    }
    if (syncedOpen.current) return;
    syncedOpen.current = true;
    setScene('usual');
    setPicked(null);
    setLeg('exit');
    setTerminal('all');
    const split = Array.isArray(blockedDatesIndoor) || Array.isArray(blockedDatesOutdoor);
    const indoor = split ? [...(blockedDatesIndoor ?? [])] : [...blockedDates];
    const outdoor = split ? [...(blockedDatesOutdoor ?? [])] : [...blockedDates];
    setLocalIndoor(indoor);
    setLocalOutdoor(outdoor);
    setLocalBlocked(indoor.filter((day) => outdoor.includes(day)));
    setParkSide('both');
    setLocalSameDay(sameDaySettingFromCompany({ sameDayBookingBlocked, bookingLeadHours }));
    setLocalHourlyCapEnabled(hourlyCapEnabled === true);
    setLocalMaxCarsPerHour(normalizeMaxCarsPerHour(maxCarsPerHour) || 5);
    setLocalParkingCapEnabled(parkingCapEnabled === true);
    setLocalMaxParkedCars(normalizeMaxParkedCars(maxParkedCars) || 50);
    const splitCap =
      normalizeMaxParkedCars(maxParkedCarsIndoor) > 0 || normalizeMaxParkedCars(maxParkedCarsOutdoor) > 0;
    const combined = normalizeMaxParkedCars(maxParkedCars) || 50;
    setLocalMaxIndoor(splitCap ? normalizeMaxParkedCars(maxParkedCarsIndoor) : combined);
    setLocalMaxOutdoor(splitCap ? normalizeMaxParkedCars(maxParkedCarsOutdoor) : combined);
    setLocalDailyEnabled(dailyIntakeCapEnabled === true);
    setLocalMaxCarsPerDay(normalizeMaxCarsPerDay(maxCarsPerDay) || 20);
    setLocalBlocks(normalizeScheduleBlocks(scheduleBlocks));
    setLocalAirpickClosed(company?.airpickClosed === true);
    setLocalApIndoor([...(company?.airpickBlockedDatesIndoor ?? [])]);
    setLocalApOutdoor([...(company?.airpickBlockedDatesOutdoor ?? [])]);
    setApDate(kstTodayYmd());
    setApSide('both');
    setApWhere('all');
    setLocalIndoorFull(company?.indoorFull === true);
    setLocalOutdoorFull(company?.outdoorFull === true);
    setShowDetail(false);
  }, [
    isOpen,
    blockedDates,
    blockedDatesIndoor,
    blockedDatesOutdoor,
    sameDayBookingBlocked,
    bookingLeadHours,
    hourlyCapEnabled,
    maxCarsPerHour,
    parkingCapEnabled,
    maxParkedCars,
    maxParkedCarsIndoor,
    maxParkedCarsOutdoor,
    dailyIntakeCapEnabled,
    maxCarsPerDay,
    scheduleBlocks,
  ]);

  const closeLines = useMemo(() => {
    const indoor = new Set(localIndoor);
    const outdoor = new Set(localOutdoor);
    const days = new Set([...indoor, ...outdoor]);
    const lines: Array<{ date: string; text: string; kind: 'all' | 'airpick' | 'rule'; ruleId: string }> = [
      ...days,
    ].map((date) => {
      const both = indoor.has(date) && outdoor.has(date);
      const side = both ? 'both' : indoor.has(date) ? 'indoor' : 'outdoor';
      return { date, text: blockedDateLine(date, side), kind: 'all' as const, ruleId: '' };
    });
    const apIndoor = new Set(localApIndoor);
    const apOutdoor = new Set(localApOutdoor);
    for (const date of new Set([...apIndoor, ...apOutdoor])) {
      const side = apIndoor.has(date) && apOutdoor.has(date) ? 'both' : apIndoor.has(date) ? 'indoor' : 'outdoor';
      lines.push({ date, text: airpickDateLine(date, side), kind: 'airpick' as const, ruleId: '' });
    }
    for (const rule of localBlocks) {
      if (rule.leg === 'intake' && rule.terminal === 'all' && indoor.has(rule.date) && outdoor.has(rule.date)) {
        continue;
      }
      lines.push({ date: rule.date, text: scheduleBlockMessage(rule), kind: 'rule' as const, ruleId: rule.id });
    }
    return lines.sort((a, b) => a.date.localeCompare(b.date) || a.text.localeCompare(b.text));
  }, [localIndoor, localOutdoor, localBlocks, localApIndoor, localApOutdoor]);

  if (!isOpen && !embedded) return null;

  const handleSaveClick = async () => {
    setIsSaving(true);
    try {
      const closed = localSameDay === 'closed';
      const indoorCap = normalizeMaxParkedCars(localMaxIndoor);
      const outdoorCap = normalizeMaxParkedCars(localMaxOutdoor);
      const singleCap = Math.max(1, normalizeMaxParkedCars(localMaxParkedCars) || 1);
      await onSave({
        blockedDates: localIndoor.filter((day) => localOutdoor.includes(day)),
        blockedDatesIndoor: localIndoor,
        blockedDatesOutdoor: localOutdoor,
        cancelCutoffHours: Math.max(0, Math.min(72, cancelCutoffHours || 0)),
        sameDayBookingBlocked: closed,
        bookingLeadHours: closed ? 0 : normalizeBookingLeadHours(localSameDay),
        hourlyCapEnabled: localHourlyCapEnabled,
        maxCarsPerHour: Math.max(1, normalizeMaxCarsPerHour(localMaxCarsPerHour) || 1),
        parkingCapEnabled: localParkingCapEnabled,
        maxParkedCars: offersBoth ? Math.max(indoorCap, outdoorCap) : singleCap,
        maxParkedCarsIndoor: offersBoth ? indoorCap : parkingSides.indoor ? singleCap : 0,
        maxParkedCarsOutdoor: offersBoth ? outdoorCap : parkingSides.outdoor ? singleCap : 0,
        dailyIntakeCapEnabled: localDailyEnabled,
        maxCarsPerDay: Math.max(1, normalizeMaxCarsPerDay(localMaxCarsPerDay) || 1),
        scheduleBlocks: localBlocks,
        airpickClosed: localAirpickClosed,
        airpickBlockedDatesIndoor: [...new Set(localApIndoor)].sort(),
        airpickBlockedDatesOutdoor: [...new Set(localApOutdoor)].sort(),
        indoorFull: localIndoorFull,
        outdoorFull: localOutdoorFull,
      });
      alert('저장했어요. 손님 화면에 바로 반영돼요.');
      onClose();
    } catch (err) {
      console.error(err);
      alert('저장하지 못했어요. 인터넷 연결을 확인한 뒤 다시 눌러 주세요.');
    } finally {
      setIsSaving(false);
    }
  };

  const shiftSameDay = (dir: -1 | 1) => {
    setLocalSameDay((current) => {
      if (dir < 0) {
        if (current === 'closed') return 24;
        return Math.max(0, current - 1);
      }
      if (current === 'closed') return 'closed';
      return current >= 24 ? 'closed' : current + 1;
    });
  };

  const commitDay = (date: string, nextLeg: BlockLeg, nextTerminal: string, hours: number[]) => {
    const wholeIntake = nextLeg === 'intake' && nextTerminal === 'all' && hours.length === 24;
    setLocalBlocks((prev) => {
      let rest = prev.filter(
        (rule) => !(rule.date === date && rule.leg === nextLeg && rule.terminal === nextTerminal)
      );
      if (wholeIntake) rest = rest.filter((rule) => !(rule.date === date && rule.leg === 'intake'));
      if (hours.length === 0 || wholeIntake) return rest;
      return normalizeScheduleBlocks([
        ...rest,
        ...scheduleBlocksFromHours({
          date,
          leg: nextLeg,
          terminal: nextTerminal,
          hours,
        }),
      ]);
    });
    if (nextLeg === 'intake' && nextTerminal === 'all') {
      const sides: Array<ParkingSide | 'both'> = offersBoth ? [parkSide] : ['both'];
      const touchIndoor = sides.includes('both') || sides.includes('indoor');
      const touchOutdoor = sides.includes('both') || sides.includes('outdoor');
      const nextIndoor = touchIndoor ? withDate(localIndoor, date, wholeIntake) : localIndoor;
      const nextOutdoor = touchOutdoor ? withDate(localOutdoor, date, wholeIntake) : localOutdoor;
      setLocalIndoor(nextIndoor);
      setLocalOutdoor(nextOutdoor);
      setLocalBlocked(nextIndoor.filter((day) => nextOutdoor.includes(day)));
    }
    setPicked(null);
  };

  const shiftMonth = (dir: -1 | 1) => {
    if (dir < 0) {
      if (currentMonth === 0) {
        setCurrentMonth(11);
        setCurrentYear((year) => year - 1);
      } else {
        setCurrentMonth((month) => month - 1);
      }
      return;
    }
    if (currentMonth === 11) {
      setCurrentMonth(0);
      setCurrentYear((year) => year + 1);
    } else {
      setCurrentMonth((month) => month + 1);
    }
  };

  const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
  const totalDays = new Date(currentYear, currentMonth + 1, 0).getDate();

  const stepBtn =
    'px-3 py-1.5 rounded-xl text-[13px] font-black border border-neutral-700 bg-neutral-900 text-zinc-200 disabled:opacity-40';

  if (!isOpen && !embedded) return null;

  return (
    <div
      className={
        embedded
          ? 'w-full'
          : 'fixed inset-0 z-[120] flex items-center justify-center p-4 bg-neutral-950/80 backdrop-blur-sm animate-fade-in'
      }
    >
      <div
        className={
          embedded
            ? 'w-full bg-[#121212] rounded-2xl border border-neutral-800/80 overflow-hidden flex flex-col relative'
            : 'w-full max-w-lg bg-[#121212] rounded-2xl border border-neutral-800/80 overflow-hidden shadow-2xl flex flex-col relative max-h-[90vh]'
        }
      >
        <div className="p-4.5 border-b border-neutral-800/50 flex items-center justify-between bg-[#121212]">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarRange size={16} className="text-amber-500 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-[15px] font-black text-white truncate">{embedded ? '운영' : '예약 관리'}</h3>
              <p className="text-[13px] text-zinc-400 font-bold tracking-tight truncate">{companyName}</p>
            </div>
          </div>
          {embedded ? null : (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 hover:bg-neutral-800 rounded-xl text-zinc-300 hover:text-white transition-all border border-neutral-800/40 shrink-0"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="px-4.5 pt-3">
          <div className="grid grid-cols-2 gap-1 p-1 bg-neutral-900/80 rounded-xl border border-neutral-800/60">
            {(
              [
                ['usual', '접수'],
                ['date', '날짜 마감'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setScene(id);
                  setPicked(null);
                }}
                className={`py-2 rounded-lg text-[13px] font-black transition-all ${
                  scene === id ? 'bg-amber-500 text-neutral-950' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-y-auto p-4.5 space-y-3">
          {scene === 'usual' ? (
            <>
              <SettingRow
                label="신규 예약"
                detail={companyIsOpen ? '받는 중' : '받지 않음'}
                aside="즉시 적용"
              >
                <button
                  type="button"
                  onClick={() => void onToggleCompanyOpen(!companyIsOpen)}
                  className={`px-3 py-1.5 rounded-xl text-[12px] font-black border shrink-0 ${
                    companyIsOpen
                      ? 'bg-emerald-500 text-neutral-950 border-emerald-600/20'
                      : 'bg-red-600 text-white border-red-500/25'
                  }`}
                >
                  <span className="inline-flex items-center gap-1">
                    <Power size={12} />
                    {companyIsOpen ? '받는 중' : '받지 않음'}
                  </span>
                </button>
              </SettingRow>

              <div className="p-3.5 bg-[#141416]/90 border border-neutral-800/85 rounded-2xl space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[13px] font-black text-zinc-200">에어픽 사이트 예약</p>
                    <p className="text-[13px] text-zinc-500 mt-0.5">
                      막아도 업체 홈페이지·전화 접수는 그대로 받아요. 저장하면 적용돼요.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLocalAirpickClosed((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl text-[12px] font-black border shrink-0 ${
                      localAirpickClosed
                        ? 'bg-red-600 text-white border-red-500/25'
                        : 'bg-emerald-500 text-neutral-950 border-emerald-600/20'
                    }`}
                  >
                    {localAirpickClosed ? '받지 않음' : '받는 중'}
                  </button>
                </div>

                <p className="text-[13px] text-zinc-500">에어픽만 막는 날은 「날짜 마감」 탭에서 추가해요.</p>
              </div>

              <div className="p-3.5 bg-[#141416]/90 border border-neutral-800/85 rounded-2xl space-y-2.5">
                <div>
                  <p className="text-[13px] font-black text-zinc-200">당일 예약</p>
                  <p className="text-[13px] text-zinc-500 mt-0.5">{sameDaySettingDetail(localSameDay)}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    className={stepBtn}
                    disabled={localSameDay === 0}
                    onClick={() => shiftSameDay(-1)}
                  >
                    −
                  </button>
                  <p className="flex-1 text-center text-[14px] font-black text-white">
                    {sameDaySettingLabel(localSameDay)}
                  </p>
                  <button
                    type="button"
                    className={stepBtn}
                    disabled={localSameDay === 'closed'}
                    onClick={() => shiftSameDay(1)}
                  >
                    +
                  </button>
                </div>
              </div>

              <CountRow
                label="하루 대수"
                on={localDailyEnabled}
                onToggle={() => setLocalDailyEnabled((v) => !v)}
                value={localMaxCarsPerDay}
                onValue={(n) => setLocalMaxCarsPerDay(normalizeMaxCarsPerDay(n) || 1)}
                onText={localDailyEnabled ? `날짜마다 ${localMaxCarsPerDay}대까지` : '대수 제한 없음'}
                unit="대 / 하루"
              />
              <CountRow
                label="시간당 대수"
                on={localHourlyCapEnabled}
                onToggle={() => setLocalHourlyCapEnabled((v) => !v)}
                value={localMaxCarsPerHour}
                onValue={(n) => setLocalMaxCarsPerHour(normalizeMaxCarsPerHour(n) || 1)}
                onText={localHourlyCapEnabled ? `한 시간 ${localMaxCarsPerHour}대까지` : '대수 제한 없음'}
                unit="대 / 시간"
              />
              {offersBoth ? (
                <div className="rounded-xl border border-neutral-800 bg-neutral-900/40 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[13px] font-black text-white">주차 대수</p>
                    <button
                      type="button"
                      onClick={() => setLocalParkingCapEnabled((v) => !v)}
                      className={`text-[12px] font-black px-2 py-1 rounded-lg ${
                        localParkingCapEnabled ? 'bg-amber-500 text-neutral-950' : 'bg-neutral-800 text-zinc-400'
                      }`}
                    >
                      {localParkingCapEnabled ? '켜짐' : '꺼짐'}
                    </button>
                  </div>
                  {localParkingCapEnabled ? (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[13px] font-bold text-zinc-400">
                        실내
                        <input
                          type="number"
                          min={1}
                          value={localMaxIndoor}
                          onChange={(e) => setLocalMaxIndoor(normalizeMaxParkedCars(Number(e.target.value)) || 1)}
                          className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-1.5 text-white font-black"
                        />
                      </label>
                      <label className="text-[13px] font-bold text-zinc-400">
                        야외
                        <input
                          type="number"
                          min={1}
                          value={localMaxOutdoor}
                          onChange={(e) => setLocalMaxOutdoor(normalizeMaxParkedCars(Number(e.target.value)) || 1)}
                          className="mt-1 w-full bg-neutral-950 border border-neutral-800 rounded-lg px-2 py-1.5 text-white font-black"
                        />
                      </label>
                    </div>
                  ) : (
                    <p className="text-[13px] text-zinc-500">대수 제한 없음</p>
                  )}
                  <p className="text-[13px] text-zinc-500">실내·야외를 따로 셉니다. 0이면 제한 없음.</p>
                </div>
              ) : (
                <CountRow
                  label="주차 대수"
                  on={localParkingCapEnabled}
                  onToggle={() => setLocalParkingCapEnabled((v) => !v)}
                  value={localMaxParkedCars}
                  onValue={(n) => setLocalMaxParkedCars(normalizeMaxParkedCars(n) || 1)}
                  onText={
                    localParkingCapEnabled
                      ? `겹치는 날 ${localMaxParkedCars}대까지`
                      : '대수 제한 없음'
                  }
                  unit="대"
                />
              )}
            </>
          ) : picked ? (
            <DayEditor
              key={`${picked}-${leg}-${terminal}-${parkSide}`}
              date={picked}
              leg={leg}
              terminal={terminal}
              terminals={terminals}
              showSides={offersBoth && leg === 'intake'}
              parkSide={parkSide}
              onParkSide={setParkSide}
              initialHours={hoursForSelection(
                picked,
                leg,
                terminal,
                parkSide === 'indoor' ? localIndoor : parkSide === 'outdoor' ? localOutdoor : localBlocked,
                localBlocks
              )}
              saved={
                (leg === 'intake' &&
                  terminal === 'all' &&
                  (parkSide === 'indoor'
                    ? localIndoor.includes(picked)
                    : parkSide === 'outdoor'
                      ? localOutdoor.includes(picked)
                      : localIndoor.includes(picked) && localOutdoor.includes(picked))) ||
                localBlocks.some(
                  (rule) => rule.date === picked && rule.leg === leg && rule.terminal === terminal
                )
              }
              onLeg={setLeg}
              onTerminal={setTerminal}
              onBack={() => setPicked(null)}
              onCommit={(hours) => commitDay(picked, leg, terminal, hours)}
              onRemove={() => commitDay(picked, leg, terminal, [])}
            />
          ) : (
            <>
              <DateCloseSimple
                sides={parkingSides}
                indoorFull={localIndoorFull}
                outdoorFull={localOutdoorFull}
                onIndoorFull={setLocalIndoorFull}
                onOutdoorFull={setLocalOutdoorFull}
              />

              <div className="p-3.5 bg-[#141416]/90 border border-neutral-800/85 rounded-2xl space-y-2.5">
                <div>
                  <p className="text-[13px] font-black text-zinc-200">막는 날 추가 (입고일)</p>
                  <p className="text-[13px] text-zinc-500 mt-0.5">그날 맡기는 새 예약만 막아요. 저장하면 적용돼요.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={apDate}
                    min={kstTodayYmd()}
                    onChange={(e) => setApDate(e.target.value)}
                    className="bg-neutral-900 border border-neutral-800 rounded-xl px-2.5 py-1.5 text-[13px] text-white"
                  />
                  {offersBoth ? (
                    <select
                      value={apSide}
                      onChange={(e) => setApSide(e.target.value as ParkingSide | 'both')}
                      className="bg-neutral-900 border border-neutral-800 rounded-xl px-2.5 py-1.5 text-[13px] text-white"
                    >
                      <option value="both">실내·야외</option>
                      <option value="indoor">실내만</option>
                      <option value="outdoor">야외만</option>
                    </select>
                  ) : null}
                  <select
                    value={apWhere}
                    onChange={(e) => setApWhere(e.target.value as CloseWhere)}
                    className="bg-neutral-900 border border-neutral-800 rounded-xl px-2.5 py-1.5 text-[13px] text-white"
                  >
                    <option value="all">모든 접수</option>
                    <option value="airpick">에어픽만</option>
                  </select>
                  <button
                    type="button"
                    disabled={!/^\d{4}-\d{2}-\d{2}$/.test(apDate)}
                    onClick={() => {
                      const side = offersBoth ? apSide : parkingSides.indoor ? 'indoor' : 'outdoor';
                      const inn = side !== 'outdoor';
                      const out = side !== 'indoor';
                      if (apWhere === 'airpick') {
                        if (inn) setLocalApIndoor((prev) => withDate(prev, apDate, true));
                        if (out) setLocalApOutdoor((prev) => withDate(prev, apDate, true));
                        return;
                      }
                      const nextIndoor = inn ? withDate(localIndoor, apDate, true) : localIndoor;
                      const nextOutdoor = out ? withDate(localOutdoor, apDate, true) : localOutdoor;
                      setLocalIndoor(nextIndoor);
                      setLocalOutdoor(nextOutdoor);
                      setLocalBlocked(nextIndoor.filter((day) => nextOutdoor.includes(day)));
                    }}
                    className="px-3 py-1.5 rounded-xl text-[12px] font-black bg-amber-500 text-neutral-950 disabled:opacity-40"
                  >
                    추가
                  </button>
                </div>
                {closeLines.filter((line) => line.date >= kstTodayYmd()).length > 0 ? (
                  <div className="space-y-1.5">
                    {closeLines
                      .filter((line) => line.date >= kstTodayYmd())
                      .map((line) => (
                        <div
                          key={`${line.date}-${line.text}`}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-neutral-900 border border-neutral-800"
                        >
                          <p className="text-[13px] text-zinc-300 leading-snug">{line.text}</p>
                          <button
                            type="button"
                            onClick={() => {
                              if (line.kind === 'all') {
                                const nextIndoor = withDate(localIndoor, line.date, false);
                                const nextOutdoor = withDate(localOutdoor, line.date, false);
                                setLocalIndoor(nextIndoor);
                                setLocalOutdoor(nextOutdoor);
                                setLocalBlocked(nextIndoor.filter((day) => nextOutdoor.includes(day)));
                              } else if (line.kind === 'airpick') {
                                setLocalApIndoor((prev) => withDate(prev, line.date, false));
                                setLocalApOutdoor((prev) => withDate(prev, line.date, false));
                              } else {
                                setLocalBlocks((prev) => prev.filter((rule) => rule.id !== line.ruleId));
                              }
                            }}
                            className="text-[12px] font-black text-zinc-400 hover:text-white shrink-0"
                          >
                            풀기
                          </button>
                        </div>
                      ))}
                  </div>
                ) : (
                  <p className="text-[13px] text-zinc-500">막아 둔 날이 없어요.</p>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowDetail((v) => !v)}
                className="w-full text-left px-3.5 py-2.5 rounded-2xl border border-neutral-800 bg-neutral-900/60 text-[13px] font-black text-zinc-300"
              >
                {showDetail ? '▾' : '▸'} 자세히: 시간·터미널·출고 막기
              </button>
              {showDetail ? (
            <>
              <div className="flex items-center justify-between">
                <button type="button" onClick={() => shiftMonth(-1)} className="p-1.5 text-zinc-400 hover:text-white">
                  <ChevronLeft size={18} />
                </button>
                <p className="text-[14px] font-black text-white">
                  {currentYear}년 {MONTHS[currentMonth]}
                </p>
                <button type="button" onClick={() => shiftMonth(1)} className="p-1.5 text-zinc-400 hover:text-white">
                  <ChevronRight size={18} />
                </button>
              </div>
              <p className="text-[13px] text-zinc-500">
                이미 받은 예약은 그대로 두고, 지금 이후 접수만 닫습니다.
              </p>
              <div className="grid grid-cols-7 gap-1">
                {WEEKDAYS.map((name) => (
                  <div key={name} className="text-center text-[13px] font-bold text-zinc-500 py-1">
                    {name}
                  </div>
                ))}
                {Array.from({ length: firstDayIndex }, (_, i) => (
                  <div key={`pad-${i}`} />
                ))}
                {Array.from({ length: totalDays }, (_, i) => {
                  const day = i + 1;
                  const date = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
                  const indoorOn = localIndoor.includes(date);
                  const outdoorOn = localOutdoor.includes(date);
                  const marked = indoorOn || outdoorOn || localBlocks.some((rule) => rule.date === date);
                  const sideMark = indoorOn && outdoorOn ? '' : indoorOn ? '실' : outdoorOn ? '야' : '';
                  return (
                    <button
                      key={date}
                      type="button"
                      onClick={() => {
                        if (indoorOn || outdoorOn) {
                          setLeg('intake');
                          setTerminal('all');
                          setParkSide(indoorOn && outdoorOn ? 'both' : indoorOn ? 'indoor' : 'outdoor');
                        } else {
                          const rule = localBlocks.find((item) => item.date === date);
                          if (rule) {
                            setLeg(rule.leg);
                            setTerminal(rule.terminal || 'all');
                          }
                          setParkSide('both');
                        }
                        setPicked(date);
                      }}
                      className={`h-9 rounded-lg text-[13px] font-black border ${
                        marked
                          ? 'border-amber-500/70 bg-amber-500/15 text-amber-200'
                          : 'border-neutral-800 text-zinc-200 hover:border-neutral-600'
                      }`}
                    >
                      {day}
                      {sideMark ? <span className="ml-0.5 text-[13px]">{sideMark}</span> : null}
                    </button>
                  );
                })}
              </div>
            </>
              ) : null}
            </>
          )}
        </div>

        <div className="p-4 bg-[#141416]/50 border-t border-neutral-800/60 flex gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-3 text-[13px] bg-neutral-900 hover:bg-neutral-850 text-zinc-400 hover:text-white rounded-xl font-bold transition-all border border-neutral-800/50"
          >
            닫기
          </button>
          <button
            type="button"
            onClick={handleSaveClick}
            disabled={isSaving}
            className="flex-1 py-3 text-[13px] bg-[#F12B2B] hover:bg-[#D11F1F] text-white rounded-xl font-black transition-all flex items-center justify-center gap-1.5 shadow-lg shadow-red-600/10 disabled:opacity-70"
          >
            <Check size={13} className="stroke-[3]" />
            {isSaving ? '저장 중…' : '저장하기'}
          </button>
        </div>
      </div>
    </div>
  );
}

function DateCloseSimple({
  sides,
  indoorFull,
  outdoorFull,
  onIndoorFull,
  onOutdoorFull,
}: {
  sides: { indoor: boolean; outdoor: boolean };
  indoorFull: boolean;
  outdoorFull: boolean;
  onIndoorFull: (v: boolean) => void;
  onOutdoorFull: (v: boolean) => void;
}) {
  const row = (label: string, full: boolean, onChange: (v: boolean) => void) => (
    <div className="flex items-center justify-between gap-3">
      <p className="text-[14px] font-black text-white">{label}</p>
      <button
        type="button"
        onClick={() => onChange(!full)}
        className={`px-3 py-1.5 rounded-xl text-[12px] font-black border shrink-0 ${
          full ? 'bg-red-600 text-white border-red-500/25' : 'bg-emerald-500 text-neutral-950 border-emerald-600/20'
        }`}
      >
        {full ? '만차' : '받는 중'}
      </button>
    </div>
  );
  return (
    <div className="p-3.5 bg-[#141416]/90 border border-neutral-800/85 rounded-2xl space-y-2.5">
      <div>
        <p className="text-[13px] font-black text-zinc-200">지금 상태</p>
        <p className="text-[13px] text-zinc-500 mt-0.5">
          만차로 두면 풀 때까지 에어픽·업체 홈페이지·전화 접수 모두 새 예약을 막아요. 이미 받은 예약은 그대로예요. 저장하면 적용돼요.
        </p>
      </div>
      {sides.indoor ? row('실내', indoorFull, onIndoorFull) : null}
      {sides.outdoor ? row('야외', outdoorFull, onOutdoorFull) : null}
    </div>
  );
}

function SettingRow({
  label,
  detail,
  aside,
  children,
}: {
  label: string;
  detail: string;
  aside?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="p-3.5 bg-[#141416]/90 border border-neutral-800/85 rounded-2xl flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <p className="text-[13px] font-black text-zinc-200">{label}</p>
          {aside ? (
            <span className="text-[12px] font-black px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
              {aside}
            </span>
          ) : null}
        </div>
        <p className="text-[13px] text-zinc-500 mt-0.5">{detail}</p>
      </div>
      {children}
    </div>
  );
}

function CountRow({
  label,
  on,
  onToggle,
  value,
  onValue,
  onText,
  unit,
  max = 999,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
  value: number;
  onValue: (n: number) => void;
  onText: string;
  unit: string;
  max?: number;
}) {
  return (
    <div className="p-3.5 bg-[#141416]/90 border border-neutral-800/85 rounded-2xl space-y-2.5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-[13px] font-black text-zinc-200">{label}</p>
          <p className="text-[13px] text-zinc-500 mt-0.5">{onText}</p>
        </div>
        <button
          type="button"
          onClick={onToggle}
          className={`px-3 py-1.5 rounded-xl text-[12px] font-black border shrink-0 ${
            on
              ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
              : 'bg-neutral-900 text-zinc-400 border-neutral-800'
          }`}
        >
          {on ? '켜짐' : '꺼짐'}
        </button>
      </div>
      {on ? (
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={max}
            value={value}
            onChange={(e) => onValue(Number(e.target.value))}
            className="w-24 px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-white text-[15px] font-bold text-center"
          />
          <span className="text-[13px] text-zinc-400 font-bold">{unit}</span>
        </div>
      ) : null}
    </div>
  );
}

function DayEditor({
  date,
  leg,
  terminal,
  terminals,
  showSides,
  parkSide,
  onParkSide,
  initialHours,
  saved,
  onLeg,
  onTerminal,
  onBack,
  onCommit,
  onRemove,
}: {
  date: string;
  leg: BlockLeg;
  terminal: string;
  terminals: AirportTerminalDef[];
  showSides: boolean;
  parkSide: ParkingSide | 'both';
  onParkSide: (side: ParkingSide | 'both') => void;
  initialHours: number[];
  saved: boolean;
  onLeg: (leg: BlockLeg) => void;
  onTerminal: (terminal: string) => void;
  onBack: () => void;
  onCommit: (hours: number[]) => void;
  onRemove: () => void;
}) {
  const [hours, setHours] = useState<number[]>(initialHours);
  const drafts = scheduleBlocksFromHours({ date, leg, terminal, hours });
  const chip = (on: boolean) =>
    `px-2.5 py-1.5 rounded-lg text-[12px] font-black border ${
      on ? 'bg-amber-500 text-neutral-950 border-amber-500' : 'bg-neutral-900 text-zinc-300 border-neutral-800'
    }`;
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onBack} className={`${chip(false)} shrink-0`}>
          달력
        </button>
        <p className="text-[14px] font-black text-white">
          {month}월 {day}일
        </p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={chip(leg === 'intake')} onClick={() => onLeg('intake')}>
          입고
        </button>
        <button type="button" className={chip(leg === 'exit')} onClick={() => onLeg('exit')}>
          출고
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={chip(terminal === 'all')} onClick={() => onTerminal('all')}>
          전체
        </button>
        {terminals.map((item) => (
          <button
            key={item.code}
            type="button"
            className={chip(terminal === item.code)}
            onClick={() => onTerminal(item.code)}
          >
            {terminalChipLabel(item)}
          </button>
        ))}
      </div>
      {showSides ? (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={chip(parkSide === 'indoor')} onClick={() => onParkSide('indoor')}>
            실내
          </button>
          <button type="button" className={chip(parkSide === 'outdoor')} onClick={() => onParkSide('outdoor')}>
            야외
          </button>
          <button type="button" className={chip(parkSide === 'both')} onClick={() => onParkSide('both')}>
            둘 다
          </button>
        </div>
      ) : null}
      <p className="text-[13px] text-zinc-500">닫을 시간을 누릅니다. 이어진 시간은 한 구간이 됩니다.</p>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          className={`${chip(hours.length === 24)} col-span-2`}
          onClick={() =>
            setHours(hours.length === 24 ? [] : Array.from({ length: 24 }, (_, hour) => hour))
          }
        >
          하루 종일
        </button>
        {Array.from({ length: 24 }, (_, hour) => {
          const hh = String(hour).padStart(2, '0');
          const on = hours.includes(hour);
          return (
            <button
              key={hour}
              type="button"
              className={chip(on)}
              onClick={() =>
                setHours((prev) =>
                  prev.includes(hour) ? prev.filter((item) => item !== hour) : [...prev, hour]
                )
              }
            >
              {hh}:00 ~ {hh}:50
            </button>
          );
        })}
      </div>
      {drafts.length > 0 ? (
        <div className="space-y-1">
          {drafts.map((rule) => (
            <p key={rule.id} className="text-[13px] font-semibold text-zinc-100">
              {scheduleBlockMessage(rule)}
            </p>
          ))}
        </div>
      ) : (
        <p className="text-[13px] text-zinc-500">이 터미널은 이날 그대로 받습니다.</p>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={hours.length === 0}
          onClick={() => onCommit(hours)}
          className="px-4 py-2 rounded-xl bg-amber-500 text-neutral-950 text-[13px] font-black disabled:opacity-40"
        >
          마감
        </button>
        {saved ? (
          <button
            type="button"
            onClick={onRemove}
            className="px-4 py-2 rounded-xl text-[13px] font-black text-zinc-300 border border-neutral-700"
          >
            해제
          </button>
        ) : null}
      </div>
    </div>
  );
}
