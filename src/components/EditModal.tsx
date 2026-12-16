import React, { useState, useEffect, useMemo } from 'react';
import { motion } from 'motion/react';
import { ArrowLeft, Phone, ChevronDown, MoreHorizontal } from 'lucide-react';
import { Reservation, Company, type HandoffType } from '../types';
import {
  isPending,
  isPendingIn,
  isCompletedOut,
  isCancelled,
  isAdmitted,
  statusToLabel,
} from '../utils/reservationStatus';
import {
  isOnlinePaid,
  reservationToPaymentPick,
  type PaymentPick,
} from '../utils/paymentStatus';
import {
  bookingSourceBadgeClass,
  bookingSourceLabel,
  resolveBookingSourceFromReservation,
  isExternalCustomerBooking,
} from '../utils/bookingSource';
import AirlinePicker from './AirlinePicker';
import TerminalPicker from './TerminalPicker';
import { normalizeAirportId, resolveCompanyAirportId } from '../utils/airport';
import {
  buildParkingAssignmentFields,
  buildParkingTypeChoices,
  defaultParkingLotId,
  isParkingTypeChoiceActive,
  resolveCompanyLotsForReservation,
} from '../utils/parkingLot';
import { buildReceiptUrl } from '../utils/receipt';
import { inferFacilityType } from '../utils/companyProfile';
import { getParkingDayCount, recalculateReservationPrice } from '../utils/pricing';
import { formatPhoneDisplay, formatPhoneInput, normalizePhoneDigits } from '../utils/phone';
import MetaField from './MetaField';
import { resolveReceiptHandoffType } from '../utils/handoffPlaces';
import PaymentPicker from './PaymentPicker';
import TimePickerModal from './TimePickerModal';
import { asianaRenamedHint } from '../utils/icnAirlineHints';
import { alimtalkEntries, alimtalkTimeLabel } from '../utils/alimtalkStatus';
import { resolveOperatorBrandLabel } from '../utils/operatorBrandLabel';
import { DatePickField } from './PickerFields';

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ');
}

/** 「3박 4일」 — 요금 일수(입·출고일 포함)와 같은 기준 */
function stayLengthLabel(depDate: string, arrDate: string): string {
  if (!depDate || !arrDate) return '';
  const days = getParkingDayCount(depDate, arrDate);
  const nights = days - 1;
  return nights > 0 ? `${nights}박 ${days}일` : '당일';
}

/** 「1835」 → 「18:35」 */
function hhmmLabel(raw?: string): string {
  const d = String(raw || '').replace(/\D/g, '');
  return d.length === 4 ? `${d.slice(0, 2)}:${d.slice(2)}` : '';
}

function kstHhmmFromIso(iso?: string): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const k = new Date(t + 9 * 60 * 60 * 1000);
  return `${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`;
}

/**
 * 입국편 실시간 정보 (서버가 인천공항 도착 정보로 채우는 flightTracking).
 * 화면의 입국 항공편과 추적 중인 편명이 다르면 보여 주지 않는다.
 */
function arrivalFlightStatus(
  tracking: Reservation['flightTracking'],
  flightInput: string
): { text: string; tone: 'ok' | 'warn' | 'bad' | 'done' } | null {
  if (!tracking) return null;
  const norm = (v?: string) => String(v || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  const tracked = norm(tracking.arrivalFlight);
  const typed = norm(flightInput);
  if (!tracked || !typed || tracked.replace(/^([A-Z]+)0+/, '$1') !== typed.replace(/^([A-Z]+)0+/, '$1')) {
    return null;
  }
  const remark = String(tracking.remark || '');
  const checked = kstHhmmFromIso(tracking.lastCheckedAt);
  const checkedNote = checked ? ` · ${checked} 확인` : '';
  if (remark.includes('결항')) return { text: `결항${checkedNote}`, tone: 'bad' };
  const landed = kstHhmmFromIso(tracking.landedAt);
  if (landed || remark.includes('도착')) {
    const at = landed || hhmmLabel(tracking.estimatedHhmm);
    return { text: `착륙${at ? ` ${at}` : ''}${checkedNote}`, tone: 'done' };
  }
  const eta = hhmmLabel(tracking.estimatedHhmm) || hhmmLabel(tracking.scheduleHhmm);
  if (!eta) return null;
  const delay = Math.max(0, Number(tracking.delayMinutes) || 0);
  if (delay >= 15 || remark.includes('지연')) {
    return { text: `${eta} 도착 예정 · ${delay > 0 ? `${delay}분 ` : ''}지연${checkedNote}`, tone: 'warn' };
  }
  return { text: `${eta} 도착 예정 · 정시${checkedNote}`, tone: 'ok' };
}

interface EditModalProps {
  driverDetailRes: Reservation | null;
  onClose: () => void;
  isEmployee: boolean;
  employeeName: string;
  isSuperAdmin: boolean;
  /** 업체 마스터·부관리자 — 입고완료/출고완료 되돌리기 */
  canManageDeepRevert?: boolean;
  onSave: (updateData: any) => Promise<void>;
  onStatusAction: () => Promise<void>;
  /** 상태를 한 칸 전으로 되돌리기 */
  onRevertStatus?: () => Promise<void>;
  onCancelReservation?: () => Promise<void>;
  companies?: Company[];
  /** 대표+하위 통합 관리 — 업체 메타 표시 */
  showCompanyLabel?: boolean;
}

export default function EditModal({
  driverDetailRes,
  onClose,
  isEmployee,
  employeeName,
  isSuperAdmin,
  canManageDeepRevert = false,
  onSave,
  onStatusAction,
  onRevertStatus,
  onCancelReservation,
  companies = [],
  showCompanyLabel = false,
}: EditModalProps) {
  const [driverEditPhone, setDriverEditPhone] = useState('');
  const [driverEditUserName, setDriverEditUserName] = useState('');
  const [driverEditUserRequest, setDriverEditUserRequest] = useState('');
  const [driverEditAdminMemo, setDriverEditAdminMemo] = useState('');
  const [driverEditLotId, setDriverEditLotId] = useState('');
  const [driverEditDestination, setDriverEditDestination] = useState('');
  const [driverEditDeptAirline, setDriverEditDeptAirline] = useState('');
  const [driverEditDeptFlight, setDriverEditDeptFlight] = useState('');
  const [driverEditArrAirline, setDriverEditArrAirline] = useState('');
  const [driverEditArrFlight, setDriverEditArrFlight] = useState('');
  const [driverEditReservationPassword, setDriverEditReservationPassword] = useState('');
  const [driverEditCarNumber, setDriverEditCarNumber] = useState('');
  const [driverEditCarModel, setDriverEditCarModel] = useState('');
  const [driverEditDepartureDate, setDriverEditDepartureDate] = useState('');
  const [driverEditDepartureTime, setDriverEditDepartureTime] = useState('');
  const [driverEditArrivalDate, setDriverEditArrivalDate] = useState('');
  const [driverEditArrivalTime, setDriverEditArrivalTime] = useState('');
  const [driverEditIsIndoor, setDriverEditIsIndoor] = useState(true);
  /** 인계 방식 — null이면 건드리지 않음(저장 안 함) */
  const [driverEditHandoff, setDriverEditHandoff] = useState<HandoffType | null>(null);
  const [driverEditDepartureTerminal, setDriverEditDepartureTerminal] = useState('');
  const [driverEditArrivalTerminal, setDriverEditArrivalTerminal] = useState('');
  const [paymentChoice, setPaymentChoice] = useState<PaymentPick>('unpaid');
  /** 요청·특이사항: 저장된 내용 있을 때만 펼침 */
  const [notesOpen, setNotesOpen] = useState(false);
  /** 헤더 ⋯ — 되돌리기·취소 */
  const [moreOpen, setMoreOpen] = useState(false);
  const [editTotalPrice, setEditTotalPrice] = useState(0);
  const [priceManual, setPriceManual] = useState(false);

  useEffect(() => {
    if (driverDetailRes) {
      setDriverEditPhone(
        normalizePhoneDigits(driverDetailRes.phone).length >= 10
          ? formatPhoneDisplay(driverDetailRes.phone)
          : driverDetailRes.phone || ''
      );
      setDriverEditUserName(driverDetailRes.userName || '');
      const requestText =
        (driverDetailRes as any).userRequest ||
        (driverDetailRes as any).customerNotes ||
        driverDetailRes.paymentNotes ||
        '';
      const memoText = driverDetailRes.adminMemo || '';
      setDriverEditUserRequest(requestText);
      setDriverEditAdminMemo(memoText);
      setNotesOpen(!!(String(requestText).trim() || String(memoText).trim()));
      setMoreOpen(false);
      const lots = resolveCompanyLotsForReservation(companies, driverDetailRes.companyId);
      setDriverEditLotId(
        defaultParkingLotId(lots, driverDetailRes.isIndoor !== false, driverDetailRes.parkingLotId)
      );
      setDriverEditDestination(driverDetailRes.destination || '');
      setDriverEditDeptAirline(driverDetailRes.departureAirline || '');
      setDriverEditDeptFlight(driverDetailRes.departureFlight || '');
      setDriverEditArrAirline(driverDetailRes.arrivalAirline || '');
      setDriverEditArrFlight(
        driverDetailRes.arrivalFlight || (driverDetailRes as { inboundFlight?: string }).inboundFlight || ''
      );
      setDriverEditReservationPassword(driverDetailRes.reservationPassword || '');
      setDriverEditCarNumber(driverDetailRes.carNumber || '');
      setDriverEditCarModel(driverDetailRes.carModel || '');
      
      setDriverEditDepartureDate(driverDetailRes.departureDate || '');
      setDriverEditDepartureTime(driverDetailRes.departureTime || '');
      setDriverEditArrivalDate(driverDetailRes.arrivalDate || '');
      setDriverEditArrivalTime(driverDetailRes.arrivalTime || '');
      setDriverEditIsIndoor(driverDetailRes.isIndoor !== false);
      setDriverEditHandoff(null);
      setDriverEditDepartureTerminal(driverDetailRes.departureTerminal || '');
      setDriverEditArrivalTerminal(driverDetailRes.arrivalTerminal || '');
      setPaymentChoice(reservationToPaymentPick(driverDetailRes));
      setEditTotalPrice(Number(driverDetailRes.totalPrice) || 0);
      setPriceManual(!!driverDetailRes.priceManual);
    }
  }, [driverDetailRes, companies]);

  const matchedCompany = companies.find((c) => c.id === driverDetailRes?.companyId);
  /** 지금 손님에게 안내되는 인계 방식 (알림톡·가는 길과 같은 규칙) */
  const currentHandoff = driverDetailRes
    ? resolveReceiptHandoffType(driverDetailRes, matchedCompany)
    : null;
  const facilityType = inferFacilityType(matchedCompany);
  const showIndoorOption = facilityType === 'indoor' || facilityType === 'mixed';
  const showOutdoorOption = facilityType === 'outdoor' || facilityType === 'mixed';
  const editAirportId = normalizeAirportId(
    driverDetailRes?.airport || resolveCompanyAirportId(matchedCompany)
  );

  const pointSpentWon = Math.max(0, Math.floor(Number(driverDetailRes?.pointSpentWon) || 0));
  const priceDiscountWon =
    pointSpentWon + Math.max(0, Math.floor(Number(driverDetailRes?.signupCouponWon) || 0));

  const recalculatedPrice = useMemo(() => {
    if (!driverDetailRes || !driverEditDepartureDate || !driverEditArrivalDate) {
      return driverDetailRes?.totalPrice ?? 0;
    }
    const gross = recalculateReservationPrice(driverDetailRes, matchedCompany, {
      departureDate: driverEditDepartureDate,
      departureTime: driverEditDepartureTime,
      arrivalDate: driverEditArrivalDate,
      arrivalTime: driverEditArrivalTime,
      isIndoor: driverEditIsIndoor,
      departureTerminal: driverEditDepartureTerminal,
      arrivalTerminal: driverEditArrivalTerminal,
    });
    // 업체 요금이 비어 있으면 0이 나온다 — 받아 둔 금액을 0으로 덮지 않는다
    if (gross <= 0) return Number(driverDetailRes.totalPrice) || 0;
    // 손님이 쓴 포인트·옛 가입 쿠폰은 다시 계산해도 빼 둔다 (저장 때 할인이 사라지지 않게)
    return Math.max(0, gross - priceDiscountWon);
  }, [
    priceDiscountWon,
    driverDetailRes,
    matchedCompany,
    driverEditDepartureDate,
    driverEditDepartureTime,
    driverEditArrivalDate,
    driverEditArrivalTime,
    driverEditIsIndoor,
    driverEditDepartureTerminal,
    driverEditArrivalTerminal,
  ]);

  useEffect(() => {
    if (!priceManual) {
      setEditTotalPrice(recalculatedPrice);
    }
  }, [recalculatedPrice, priceManual]);

  if (!driverDetailRes) return null;

  const isPendingBeforeIntake = isPending(driverDetailRes.status);
  const doneOut = isCompletedOut(driverDetailRes.status);
  const cancelled = isCancelled(driverDetailRes.status);
  /** 취소·무효: 이미 취소된 건 제외, 입고 후·반납완료 포함 */
  const canCancel = !cancelled && !!onCancelReservation;
  const canAdvanceStatus =
    !cancelled &&
    !doneOut &&
    (isPendingBeforeIntake ||
      driverDetailRes.status === 'pending_in' ||
      driverDetailRes.status === 'completed_in' ||
      driverDetailRes.status === 'request_out');
  /** 기사: 입고→입고예정, 출고→출고예정 / 담당자: 입고완료·출고완료 되돌리기 */
  const revertLabel = (() => {
    if (!onRevertStatus) return null;
    if (cancelled) return '접수 복구';
    const st = driverDetailRes.status;
    if (st === 'pending_in') return '예약완료로 되돌리기';
    if (st === 'request_out') return '출고예정으로 되돌리기';
    if (st === 'completed_in' && canManageDeepRevert) return '입고로 되돌리기';
    if (st === 'completed_out' && canManageDeepRevert) return '출고로 되돌리기';
    return null;
  })();
  const canRevertStatus = !!revertLabel;
  const advanceStatusLabel = isPendingBeforeIntake
    ? '입고 시작'
    : driverDetailRes.status === 'pending_in'
      ? '주차 완료'
      : driverDetailRes.status === 'completed_in'
        ? '출고요청'
        : driverDetailRes.status === 'request_out'
          ? '반납완료'
          : '상태 전환';
  const hasNotesContent = !!(driverEditUserRequest.trim() || driverEditAdminMemo.trim());
  const stayLength = stayLengthLabel(driverEditDepartureDate, driverEditArrivalDate);
  const arrivalStatus = arrivalFlightStatus(driverDetailRes.flightTracking, driverEditArrFlight);
  const receiptUrl = buildReceiptUrl(driverDetailRes, window.location.origin);
  /** 같은 /r 페이지 — 상태에 따라 접수증·입고증·출차확인증 제목 */
  const receiptViewLabel = cancelled
    ? '접수증 보기'
    : doneOut
      ? '출차확인증 보기'
      : isAdmitted(driverDetailRes.status)
        ? '입고증 보기'
        : '접수증 보기';
  const showMoreMenu = canCancel || canRevertStatus || !!receiptUrl;
  const hideReservationPassword = isExternalCustomerBooking(driverDetailRes);
  const companyLots = resolveCompanyLotsForReservation(companies, driverDetailRes.companyId);
  const operatorBrandLabel = resolveOperatorBrandLabel(
    driverDetailRes,
    companies,
    showCompanyLabel
  );
  // 실내A·실내B 같은 자리는 입고할 때 정한다 — 입고 전 수정은 실내/야외만
  const lotChosenAtIntake = isPending(driverDetailRes.status) || isPendingIn(driverDetailRes.status);
  const parkingTypeChoices = buildParkingTypeChoices({
    lots: lotChosenAtIntake ? [] : companyLots,
    showIndoor: showIndoorOption,
    showOutdoor: showOutdoorOption,
  });

  const handleSave = () => {
    const operatorName = isEmployee ? employeeName : (isSuperAdmin ? '본사 마스터(최고관리자)' : '업체 마스터');
    const updateData: Record<string, unknown> = {
      // 하이픈만 붙여 보여 준 경우 원래 값 그대로 (번호가 바뀐 경우에만 새 값)
      phone:
        normalizePhoneDigits(driverEditPhone) === normalizePhoneDigits(driverDetailRes.phone)
          ? driverDetailRes.phone || ''
          : driverEditPhone,
      userName: driverEditUserName.trim(),
      userRequest: driverEditUserRequest,
      customerNotes: driverEditUserRequest,
      adminMemo: driverEditAdminMemo,
      // 빈 문자열로 저장해 필드 비우기 가능 (undefined는 Firestore 거부·strip 시 무시됨)
      destination: driverEditDestination.trim(),
      departureAirline: driverEditDeptAirline.trim(),
      departureFlight: driverEditDeptFlight.trim(),
      arrivalAirline: driverEditArrAirline.trim(),
      arrivalFlight: driverEditArrFlight.trim(),
      inboundFlight: driverEditArrFlight.trim(),
      carNumber: driverEditCarNumber,
      carModel: driverEditCarModel,
      departureDate: driverEditDepartureDate,
      departureTime: driverEditDepartureTime,
      arrivalDate: driverEditArrivalDate,
      arrivalTime: driverEditArrivalTime,
      startDate: `${driverEditDepartureDate}T${driverEditDepartureTime || '00:00'}`,
      endDate: `${driverEditArrivalDate}T${driverEditArrivalTime || '00:00'}`,
      isIndoor: driverEditIsIndoor,
      departureTerminal: driverEditDepartureTerminal,
      arrivalTerminal: driverEditArrivalTerminal,
      // 에어픽 온라인 결제 예약은 수납 값을 건드리지 않는다
      ...(isOnlinePaid(driverDetailRes) ? {} : { paymentMethod: paymentChoice }),
      totalPrice: Math.max(0, Math.round(Number(editTotalPrice) || 0)),
      priceManual,
      updatedBy: operatorName,
      updatedAt: new Date().toISOString(),
    };
    if (lotChosenAtIntake) {
      // 입고 전: 자리는 비워 두고, 실내/야외가 바뀌었으면 예전에 잡힌 자리도 지운다
      const keptLot = companyLots.find((l) => l.id === driverDetailRes.parkingLotId);
      if (keptLot && (keptLot.type !== 'outdoor') !== driverEditIsIndoor) {
        updateData.parkingLotId = '';
        updateData.parkingSpace = '';
      }
    } else if (driverEditLotId) {
      Object.assign(
        updateData,
        buildParkingAssignmentFields({
          parkingLotId: driverEditLotId,
          parkingSpace: '',
          lots: companyLots,
          fallbackIsIndoor: driverEditIsIndoor,
        })
      );
    }
    // 인계 방식을 바꿨을 때만 확정값으로 저장 → 알림톡 리마인드·가는 길·접수증이 따라간다
    if (driverEditHandoff && driverEditHandoff !== currentHandoff) {
      updateData.handoffType = driverEditHandoff;
    }
    // reservationPassword는 보호 필드 — 클라이언트에서 수정하지 않음
    onSave(updateData);
  };

  // 시간은 현장 접수와 같은 선택 창으로 고른다 (숫자 직접 입력 대신, 12/14)
  const [timePickerFor, setTimePickerFor] = useState<'departure' | 'arrival' | null>(null);

  return (
    <div className="fixed inset-0 z-[145] flex items-center justify-center p-0 sm:p-4">
      <motion.div 
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-neutral-950/80 backdrop-blur-xs"
      />
      
      <motion.div 
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 25, stiffness: 220 }}
        className="relative bg-[#1C1C1E] text-white w-full sm:max-w-lg h-full sm:h-auto sm:max-h-[92vh] sm:rounded-[30px] flex flex-col overflow-hidden shadow-2xl font-sans z-10"
      >
        {/* Header: Back · Status · ⋯ */}
        <div className="px-5 py-4 border-b border-neutral-800 flex items-center bg-[#1C1C1E] justify-between gap-2 relative z-20">
          <button 
            type="button"
            onClick={onClose}
            className="flex items-center gap-2 text-zinc-350 hover:text-white transition-colors py-1 cursor-pointer min-w-0"
          >
            <ArrowLeft size={18} className="shrink-0" />
            <span className="text-[15px] font-bold text-white truncate">
              {driverDetailRes.userName || '고객'} · 상세
            </span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className={cn(
              "text-[12px] px-2.5 py-1 rounded-full font-black tracking-wide uppercase",
              cancelled
                ? "bg-zinc-700/40 text-zinc-400"
                : doneOut
                  ? "bg-zinc-700/40 text-zinc-300"
                  : isPending(driverDetailRes.status)
                    ? "bg-amber-500/10 text-amber-500"
                    : "bg-rose-500/10 text-[#FF453A]"
            )}>
              {cancelled
                ? '취소됨'
                : doneOut
                  ? '반납완료'
                  : isPending(driverDetailRes.status)
                    ? '인계 전'
                    : statusToLabel(driverDetailRes.status, 'driver')}
            </span>
            {showMoreMenu && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMoreOpen((o) => !o)}
                  aria-label="더보기"
                  className={cn(
                    'p-1.5 rounded-lg transition-colors cursor-pointer',
                    moreOpen ? 'bg-neutral-800 text-white' : 'text-zinc-400 hover:text-white hover:bg-neutral-800/80'
                  )}
                >
                  <MoreHorizontal size={20} />
                </button>
                {moreOpen && (
                  <>
                    <button
                      type="button"
                      aria-label="메뉴 닫기"
                      className="fixed inset-0 z-30 cursor-default"
                      onClick={() => setMoreOpen(false)}
                    />
                    <div className="absolute right-0 top-full mt-1.5 z-40 min-w-[200px] rounded-xl border border-neutral-700 bg-[#2C2C2E] shadow-xl overflow-hidden py-1">
                      {!!receiptUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreOpen(false);
                            window.open(receiptUrl, '_blank', 'noopener,noreferrer');
                          }}
                          className="w-full text-left px-4 py-3 text-[14px] font-bold text-sky-400 hover:bg-neutral-700/60 cursor-pointer"
                        >
                          {receiptViewLabel}
                        </button>
                      )}
                      {canRevertStatus && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreOpen(false);
                            onRevertStatus?.();
                          }}
                          className="w-full text-left px-4 py-3 text-[14px] font-bold text-amber-400 hover:bg-neutral-700/60 cursor-pointer"
                        >
                          {revertLabel}
                        </button>
                      )}
                      {canCancel && (
                        <button
                          type="button"
                          onClick={() => {
                            setMoreOpen(false);
                            onCancelReservation?.();
                          }}
                          className="w-full text-left px-4 py-3 text-[14px] font-bold text-rose-400 hover:bg-neutral-700/60 cursor-pointer"
                        >
                          {isPendingBeforeIntake ? '예약 취소' : '취소·무효'}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Scrollable Form Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 space-y-5">
          {operatorBrandLabel ? (
            <MetaField label="업체" value={operatorBrandLabel} />
          ) : null}

          <div className="grid grid-cols-2 gap-4">
            <div className="relative group">
              <label className="text-[13px] font-black text-zinc-500 block mb-1">차량 번호</label>
              <input
                type="text"
                value={driverEditCarNumber}
                onChange={(e) => setDriverEditCarNumber(e.target.value)}
                className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[14px] text-white font-extrabold outline-none focus:border-[#FF9F0A] transition-colors"
                placeholder="차량번호"
              />
            </div>
            <div className="relative group">
              <label className="text-[13px] font-black text-zinc-500 block mb-1">차종</label>
              <input
                type="text"
                value={driverEditCarModel}
                onChange={(e) => setDriverEditCarModel(e.target.value)}
                className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[14px] text-white font-bold outline-none focus:border-[#FF9F0A] transition-colors"
                placeholder="그랜저 등"
              />
            </div>
          </div>

          <div className="relative group">
            <label className="text-[13px] font-black text-zinc-500 block mb-1">고객명</label>
            <input
              type="text"
              value={driverEditUserName}
              onChange={(e) => setDriverEditUserName(e.target.value)}
              className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[15px] text-white font-bold outline-none focus:border-amber-500 transition-colors"
              placeholder="고객 이름"
            />
          </div>

          <div className="relative group">
            <label className="text-[13px] font-black text-zinc-500 block mb-1">전화번호</label>
            <div className="flex items-center gap-2">
              <input
                type="tel"
                inputMode="tel"
                value={driverEditPhone}
                onChange={(e) => setDriverEditPhone(formatPhoneInput(e.target.value))}
                className="min-w-0 flex-1 bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[14px] text-white font-bold outline-none focus:border-amber-500 transition-colors font-mono"
                placeholder="전화번호를 입력해주세요"
              />
              {normalizePhoneDigits(driverEditPhone).length >= 9 ? (
                <a
                  href={`tel:${normalizePhoneDigits(driverEditPhone)}`}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/40 px-3.5 py-2 text-[13px] font-black text-emerald-400 active:bg-emerald-500/25"
                  aria-label="고객에게 전화"
                >
                  <Phone size={14} />
                  전화
                </a>
              ) : null}
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <span className="w-10 shrink-0 text-[13px] font-black text-zinc-400">입고</span>
              <div className="flex-1 grid grid-cols-2 gap-2">
                <DatePickField
                  value={driverEditDepartureDate}
                  onChange={setDriverEditDepartureDate}
                  ariaLabel="입고일"
                  className="w-full bg-[#2C2C2E] border border-neutral-700/80 rounded-xl px-2.5 h-[42px] text-[13px] text-white font-bold outline-none focus:border-amber-500 text-center"
                />
                <button
                  type="button"
                  onClick={() => setTimePickerFor('departure')}
                  className="w-full bg-[#2C2C2E] border border-neutral-700/80 rounded-xl px-2.5 h-[42px] text-[13px] text-white font-bold outline-none focus:border-amber-500 text-center font-mono"
                >
                  {driverEditDepartureTime || '시간 선택'}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-10 shrink-0 text-[13px] font-black text-zinc-400">출고</span>
              <div className="flex-1 grid grid-cols-2 gap-2">
                <DatePickField
                  value={driverEditArrivalDate}
                  onChange={setDriverEditArrivalDate}
                  ariaLabel="출고일"
                  minDate={driverEditDepartureDate || undefined}
                  className="w-full bg-[#2C2C2E] border border-neutral-700/80 rounded-xl px-2.5 h-[42px] text-[13px] text-white font-bold outline-none focus:border-amber-500 text-center"
                />
                <button
                  type="button"
                  onClick={() => setTimePickerFor('arrival')}
                  className="w-full bg-[#2C2C2E] border border-neutral-700/80 rounded-xl px-2.5 h-[42px] text-[13px] text-white font-bold outline-none focus:border-amber-500 text-center font-mono"
                >
                  {driverEditArrivalTime || '시간 선택'}
                </button>
              </div>
            </div>
            {stayLength ? (
              <p className="pl-12 text-[13px] font-black text-amber-400">
                {stayLength}
              </p>
            ) : null}
          </div>

          {parkingTypeChoices.length > 0 && (
            <div className="space-y-2">
              <label className="text-[13px] font-black text-zinc-500 block">주차 유형</label>
              {(parkingTypeChoices.length <= 2
                ? [{ key: 'all', title: '', items: parkingTypeChoices }]
                : [
                    { key: 'indoor', title: '실내', items: parkingTypeChoices.filter((c) => c.isIndoor) },
                    { key: 'outdoor', title: '야외', items: parkingTypeChoices.filter((c) => !c.isIndoor) },
                  ].filter((g) => g.items.length > 0)
              ).map((group) => (
                <div key={group.key} className="flex items-center gap-2">
                  {group.title ? (
                    <span className="w-10 shrink-0 text-[12px] font-black text-zinc-500">{group.title}</span>
                  ) : null}
                  <div
                    className={cn(
                      'flex-1 grid gap-2 p-1 bg-neutral-950 rounded-xl border border-neutral-800',
                      group.items.length === 1
                        ? 'grid-cols-1'
                        : group.items.length === 2
                          ? 'grid-cols-2'
                          : 'grid-cols-3'
                    )}
                  >
                    {group.items.map((choice) => {
                      const active = isParkingTypeChoiceActive(
                        choice,
                        lotChosenAtIntake ? '' : driverEditLotId,
                        driverEditIsIndoor
                      );
                      return (
                        <button
                          key={`${choice.kind}-${choice.id}`}
                          type="button"
                          onClick={() => {
                            setDriverEditIsIndoor(choice.isIndoor);
                            if (choice.kind === 'lot') {
                              setDriverEditLotId(choice.id);
                            } else {
                              setDriverEditLotId(
                                defaultParkingLotId(companyLots, choice.isIndoor, '')
                              );
                            }
                          }}
                          className={cn(
                            'py-2.5 rounded-lg text-[13px] font-black transition-all cursor-pointer truncate px-1',
                            active
                              ? choice.isIndoor
                                ? 'bg-[#A855F7] text-white shadow-sm'
                                : 'bg-[#22C55E] text-white shadow-sm'
                              : 'text-zinc-500 hover:text-zinc-300'
                          )}
                        >
                          {choice.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-3">
            {(() => {
              const source = resolveBookingSourceFromReservation(driverDetailRes);
              if (source !== 'airpick-b2c') return null;
              return (
                <span
                  className={cn(
                    'inline-flex text-[12px] font-black border px-2 py-0.5 rounded-md',
                    bookingSourceBadgeClass(source)
                  )}
                >
                  {bookingSourceLabel(source)} 예약
                </span>
              );
            })()}
            <div>
              <label className="text-[13px] font-black text-zinc-500 block mb-1">출국 터미널</label>
              <TerminalPicker
                airportId={editAirportId}
                value={driverEditDepartureTerminal}
                onChange={setDriverEditDepartureTerminal}
                variant="zinc"
                className="p-1 bg-neutral-950 rounded-xl border border-neutral-800"
              />
            </div>
            {lotChosenAtIntake ? (
              <div>
                <label className="text-[13px] font-black text-zinc-500 block mb-1">인계 장소</label>
                <div className="grid grid-cols-2 gap-2 p-1 bg-neutral-950 rounded-xl border border-neutral-800">
                  {(['curb', 'drop'] as const).map((type) => {
                    const active = (driverEditHandoff ?? currentHandoff) === type;
                    return (
                      <button
                        key={type}
                        type="button"
                        onClick={() => setDriverEditHandoff(type)}
                        className={cn(
                          'py-2.5 rounded-lg text-[13px] font-black transition-all cursor-pointer',
                          active ? 'bg-white text-black shadow-sm' : 'text-zinc-500 hover:text-zinc-300'
                        )}
                      >
                        {type === 'curb' ? '출국장 3층' : '단기주차장'}
                      </button>
                    );
                  })}
                </div>
                {!currentHandoff && !driverEditHandoff ? (
                  <p className="mt-1 text-[12px] font-bold text-zinc-500">기록이 없어요. 고르면 손님 안내에 반영돼요.</p>
                ) : null}
              </div>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <div className="relative group">
                <label className="text-[13px] font-black text-zinc-500 block mb-1">출국 항공사</label>
                <AirlinePicker
                  value={driverEditDeptAirline}
                  onChange={setDriverEditDeptAirline}
                  tone="dark"
                />
              </div>
              <div className="relative group">
                <label className="text-[13px] font-black text-zinc-500 block mb-1">출국 항공편</label>
                <input
                  type="text"
                  value={driverEditDeptFlight}
                  onChange={(e) => setDriverEditDeptFlight(e.target.value)}
                  className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[15px] text-white font-bold outline-none focus:border-[#FF9F0A] transition-colors font-mono"
                  placeholder="예: KE101"
                />
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="text-[13px] font-black text-zinc-500 block mb-1">입국 터미널</label>
              <TerminalPicker
                airportId={editAirportId}
                value={driverEditArrivalTerminal}
                onChange={setDriverEditArrivalTerminal}
                variant="zinc"
                className="p-1 bg-neutral-950 rounded-xl border border-neutral-800"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="relative group">
                <label className="text-[13px] font-black text-zinc-500 block mb-1">입국 항공사</label>
                <AirlinePicker
                  value={driverEditArrAirline}
                  onChange={setDriverEditArrAirline}
                  tone="dark"
                />
              </div>
              <div className="relative group">
                <label className="text-[13px] font-black text-zinc-500 block mb-1">입국 항공편</label>
                <input
                  type="text"
                  value={driverEditArrFlight}
                  onChange={(e) => setDriverEditArrFlight(e.target.value)}
                  className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[15px] text-white font-bold outline-none focus:border-[#FF9F0A] transition-colors font-mono"
                  placeholder="예: KE102"
                />
                {asianaRenamedHint(driverEditArrFlight, driverEditArrivalDate) ? (
                  <p className="mt-1 text-[12px] font-bold leading-snug text-amber-300">
                    {asianaRenamedHint(driverEditArrFlight, driverEditArrivalDate)}
                  </p>
                ) : null}
              </div>
            </div>
            {arrivalStatus ? (
              <div
                className={cn(
                  'rounded-xl border px-3 py-2.5 text-[13px] font-black',
                  arrivalStatus.tone === 'ok' && 'border-sky-500/30 bg-sky-500/10 text-sky-300',
                  arrivalStatus.tone === 'warn' && 'border-amber-500/40 bg-amber-500/10 text-amber-300',
                  arrivalStatus.tone === 'bad' && 'border-rose-500/40 bg-rose-500/10 text-rose-300',
                  arrivalStatus.tone === 'done' && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                )}
              >
                {arrivalStatus.text}
              </div>
            ) : null}
          </div>

          <div className="relative group">
            <label className="text-[13px] font-black text-zinc-500 block mb-1">여행지</label>
            <input
              type="text"
              value={driverEditDestination}
              onChange={(e) => setDriverEditDestination(e.target.value)}
              className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[15px] text-white font-bold outline-none focus:border-[#FF9F0A] transition-colors"
              placeholder="예: 오사카, 싱가포르"
            />
          </div>

          {!hideReservationPassword && driverEditReservationPassword.trim() ? (
            <MetaField label="예약 비밀번호" value={driverEditReservationPassword} />
          ) : null}

          <div className="space-y-2">
            <label className="text-[13px] font-black text-zinc-500 block">수납</label>
            <PaymentPicker
              reservation={driverDetailRes}
              value={paymentChoice}
              onChange={setPaymentChoice}
            />
          </div>

          {isSuperAdmin ? (
            <div className="space-y-1.5">
              <label className="text-[13px] font-black text-zinc-500 block">알림톡 · 본사만</label>
              {(() => {
                const rows = alimtalkEntries(driverDetailRes);
                if (rows.length === 0) {
                  return <p className="text-[13px] font-bold text-zinc-600">보낸 기록 없음</p>;
                }
                return (
                  <div className="flex flex-wrap gap-1.5">
                    {rows.map((e) => (
                      <span
                        key={e.event}
                        className={cn(
                          'rounded-lg border px-2 py-1 text-[12px] font-black',
                          e.ok
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                        )}
                      >
                        {e.label} {e.ok ? '✓' : '✗'}
                        {e.at ? ` ${alimtalkTimeLabel(e.at)}` : ''}
                        {e.error ? ` · ${e.error}` : ''}
                      </span>
                    ))}
                  </div>
                );
              })()}
            </div>
          ) : null}

          {/* 요청·특이사항: 저장된 내용 있으면 펼침, 없으면 접힘 */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setNotesOpen((o) => !o)}
              className="w-full flex items-center justify-between gap-2 py-2.5 border-b border-neutral-800/80 cursor-pointer"
            >
              <span className="text-[13px] font-black text-zinc-400 tracking-wider flex items-center gap-1.5">
                요청 · 특이사항
                {hasNotesContent && (
                  <span className="tracking-normal text-[12px] font-black px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400 border border-amber-500/25">
                    있음
                  </span>
                )}
              </span>
              <ChevronDown
                size={16}
                className={cn('text-zinc-500 transition-transform', notesOpen && 'rotate-180')}
              />
            </button>
            {notesOpen && (
              <div className="space-y-4 pt-3">
                <div className="relative group">
                  <label className="text-[13px] font-black text-zinc-500 block mb-1">고객요청사항</label>
                  <input
                    type="text"
                    value={driverEditUserRequest}
                    onChange={(e) => setDriverEditUserRequest(e.target.value)}
                    className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[15px] text-zinc-300 font-medium outline-none focus:border-amber-500 transition-colors"
                    placeholder="요청사항을 기재하세요"
                  />
                </div>
                <div className="relative group">
                  <label className="text-[13px] font-black text-zinc-500 block mb-1">관리자메모 (특이사항)</label>
                  <input
                    type="text"
                    value={driverEditAdminMemo}
                    onChange={(e) => setDriverEditAdminMemo(e.target.value)}
                    className="w-full bg-[#1C1C1E] border-b border-[#2C2C2E] py-1.5 text-[15px] text-zinc-300 font-medium outline-none focus:border-amber-500 transition-colors"
                    placeholder="특이사항을 입력해주세요"
                  />
                </div>
              </div>
            )}
          </div>

        </div>

        {/* Bottom: 요금 미리보기 · 저장 · 다음 상태 */}
        <div className="border-t border-neutral-800 shrink-0 bg-[#1C1C1E]">
          <div className="px-5 py-2.5 flex items-center justify-between gap-3 border-b border-neutral-800/80">
            <span className="text-[13px] font-bold text-zinc-500">
              <span className="flex items-center gap-1.5">
                주차 요금
                {priceManual ? (
                  <>
                    <span className="text-[11px] font-black px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                      직접 수정
                    </span>
                    <button
                      type="button"
                      onClick={() => setPriceManual(false)}
                      className="text-[12px] font-black text-sky-400 underline-offset-2 hover:underline cursor-pointer"
                    >
                      자동 계산으로
                    </button>
                  </>
                ) : (
                  <span className="text-[11px] font-black px-1.5 py-0.5 rounded bg-neutral-800 text-zinc-400 border border-neutral-700">
                    자동 계산
                  </span>
                )}
              </span>
              {pointSpentWon > 0 ? (
                <span className="block text-[12px] font-bold text-amber-400/90">
                  {priceManual
                    ? `포인트 ${pointSpentWon.toLocaleString()}원 사용한 예약`
                    : `포인트 ${pointSpentWon.toLocaleString()}원 뺀 금액`}
                </span>
              ) : null}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <input
                type="text"
                inputMode="numeric"
                value={editTotalPrice > 0 ? editTotalPrice.toLocaleString('ko-KR') : '0'}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '').slice(0, 9);
                  setPriceManual(true);
                  setEditTotalPrice(Number(digits) || 0);
                }}
                onFocus={(e) => e.currentTarget.select()}
                className="w-[7.5rem] bg-[#131315] border border-neutral-700 rounded-lg px-2 py-1.5 text-right text-[15px] font-black tabular-nums text-amber-400 focus:outline-none focus:border-amber-500/50"
                aria-label="주차 요금"
              />
              <span className="text-[14px] font-bold text-zinc-500">원</span>
            </div>
          </div>
          <div className="flex items-stretch">
            <button
              type="button"
              onClick={handleSave}
              className="flex-1 py-5 bg-[#E5E5EA] hover:bg-zinc-200 text-[#1C1C1E] font-black text-[16px] transition-colors text-center cursor-pointer"
            >
              저장
            </button>
            {canAdvanceStatus && (
              <button
                type="button"
                onClick={onStatusAction}
                className="flex-1 py-5 bg-[#007AFF] hover:bg-[#0051FF] text-white font-black text-[16px] transition-colors text-center cursor-pointer"
              >
                {advanceStatusLabel}
              </button>
            )}
          </div>
        </div>

      <TimePickerModal
        isOpen={timePickerFor !== null}
        onClose={() => setTimePickerFor(null)}
        initialValue={
          (timePickerFor === 'arrival' ? driverEditArrivalTime : driverEditDepartureTime) || '12:00'
        }
        onSelect={(t) => {
          if (timePickerFor === 'arrival') setDriverEditArrivalTime(t);
          else setDriverEditDepartureTime(t);
          setTimePickerFor(null);
        }}
        title={timePickerFor === 'arrival' ? '출고 시각' : '입고 시각'}
      />
      </motion.div>
    </div>
  );
}
