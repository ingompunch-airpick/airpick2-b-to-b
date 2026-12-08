import React, { useState } from 'react';
import { Reservation, ReservationStatus, PaymentMethod, type Company } from '../types';
import { isOnlinePaid, isReservationUnpaid, paidChipLabel } from '../utils/paymentStatus';
import { isNotYetAdmitted, isPending, statusBadgeColorClass, statusToLabel } from '../utils/reservationStatus';
import { handoffBadgeText } from '../utils/handoffPlaces';
import {
  bookingSourceBadgeClass,
  bookingSourceCardClass,
  bookingSourceLabel,
  isAirpickB2CBooking,
  resolveBookingSourceFromReservation,
} from '../utils/bookingSource';
import { getFlightDelayBadge } from '../utils/flightDelayBadge';
import {
  getAirport,
  getDefaultTerminal,
  normalizeAirportId,
  terminalShortLabel,
} from '../utils/airport';
import {
  isGenericParkingSpaceLabel,
  parkingFacilityBadgeLabel,
  resolveCompanyLotsForReservation,
} from '../utils/parkingLot';
import CustomerVisitBadge from './CustomerVisitBadge';
import MetaField from './MetaField';
import {
  resolveOperatorBrandLabel,
} from '../utils/operatorBrandLabel';
import { appAlert, appConfirm, appPaymentPick, appPrompt } from './AppDialogHost';

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ');
}

/** 카드 뱃지 공통 틀. 색만 달라지고 크기·모서리는 같다. */
const CARD_CHIP =
  'text-[12px] px-1.5 py-0.5 rounded-md font-semibold border shrink-0';
/**
 * 칩은 옅은 바탕 + 색 글자(입고 버튼보다 튀지 않게).
 * T1 하늘 · T2 노랑 · 실내 연청록 · 야외 연초록 · 완납/에어픽 결제 연파랑 · 미납 빨강
 */
const CHIP_NEUTRAL = 'bg-white/[0.06] text-zinc-300 border-white/10';
const CHIP_INDOOR = 'bg-teal-400/10 text-teal-300 border-teal-400/25';
const CHIP_OUTDOOR = 'bg-emerald-400/10 text-emerald-300 border-emerald-400/25';
const CHIP_PAID = 'bg-blue-400/10 text-blue-300 border-blue-400/25';

/** 타임라인 상태 버튼. 탭 글자만 다르고 모양·색은 같다. */
const CARD_ACTION =
  'px-3.5 py-1.5 bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-neutral-950 rounded-xl text-[13px] font-semibold whitespace-nowrap cursor-pointer';

interface ReservationCardProps {
  res: Reservation;
  idx: number;
  isAdminModeActive: boolean;
  /** 타임라인 탭과 동일한 상태면 뱃지 생략 (기사 모드) */
  activeCounterTab?: ReservationStatus;
  /**
   * 대표+하위 통합 그룹일 때 true — 모든 예약에 업체 메타 표시.
   */
  showCompanyLabel?: boolean;
  setAdminEditingReservationId: (id: string) => void;
  setDriverDetailRes: (res: Reservation) => void;
  handleUpdateValetStatus: (id: string, status: ReservationStatus, extra?: any) => void;
  getKSTDateTimeString: () => string;
  setScratchModalTargetId: (id: string) => void;
  setSelectedParkingSpace: (space: string) => void;
  /** 업체 parkingLots — 입고 후 lot 뱃지용 */
  companies?: Company[];
  /** 미납↔완납 토글 (타임라인에서 바로 수정) */
  onUpdatePayment?: (id: string, method: PaymentMethod) => void | Promise<void>;
  /** 같은 번호의 남은 예약. 지워진 방문은 출고 기록으로 센다. */
  visitPool?: Reservation[];
}

export default function ReservationCard({
  res,
  idx,
  isAdminModeActive,
  activeCounterTab,
  showCompanyLabel = false,
  setAdminEditingReservationId,
  setDriverDetailRes,
  handleUpdateValetStatus,
  getKSTDateTimeString,
  setScratchModalTargetId,
  setSelectedParkingSpace,
  companies = [],
  onUpdatePayment,
  visitPool = [],
}: ReservationCardProps) {
  const [actionBusy, setActionBusy] = useState(false);

  const runStatus = async (fn: () => void | Promise<void>) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await fn();
    } finally {
      setActionBusy(false);
    }
  };

  // 기사 화면 금액: 업체 설정(하위 업체는 대표 업체 설정). 관리자 화면은 항상 보임
  const priceVisibility = (() => {
    const id = String(res.companyId || '').trim().toLowerCase();
    const own = companies.find((c) => c.id.trim().toLowerCase() === id);
    const parentId = String(own?.parentCompanyId || '').trim().toLowerCase();
    const parent = parentId ? companies.find((c) => c.id.trim().toLowerCase() === parentId) : undefined;
    return own?.driverPriceVisibility || parent?.driverPriceVisibility || 'unpaid';
  })();

  // 실제 배정된 자리만 표시(없으면 생략). 실내/야외·lot 이름은 뱃지로
  const spaceRaw = (res.parkingSpace || '').trim();
  const isGenericSpaceLabel = isGenericParkingSpaceLabel(spaceRaw) || spaceRaw === '미지정';
  const computedSpace = spaceRaw && !isGenericSpaceLabel ? spaceRaw : '';
  const companyLots = resolveCompanyLotsForReservation(companies, res.companyId);
  const facilityBadge = parkingFacilityBadgeLabel(res, companyLots);
  // 입고 전에만 — 기사가 출국장/단기주차장 어디로 갈지
  const handoffBadge = isNotYetAdmitted(res.status)
    ? handoffBadgeText(
        res,
        companies.find(
          (c) => c.id.trim().toLowerCase() === String(res.companyId || '').trim().toLowerCase()
        )
      )
    : null;
  const isOutOrCompletedIn = (res.status || '').includes('out') || res.status === 'completed_in';
  /** 출고예정 탭에서 아직 미입고인 차 — 정보 유지 + 흐림 + 큰 「미입고」 */
  const isExitScheduleNotAdmitted =
    !isAdminModeActive &&
    activeCounterTab === 'completed_in' &&
    isNotYetAdmitted(res.status);
  const showAsExitSchedule = isOutOrCompletedIn || isExitScheduleNotAdmitted;
  const airportId = normalizeAirportId(res.airport);
  const activeTerminalCode =
    (!res.status.includes('out') && res.status !== 'completed_in' && !isExitScheduleNotAdmitted)
      ? res.departureTerminal
      : res.arrivalTerminal;
  const terminalCode = activeTerminalCode || getDefaultTerminal(airportId);
  const isSurchargeTerminal = getAirport(airportId).surchargeTerminalCodes.some(
    (c) => c.toUpperCase() === String(terminalCode).trim().toUpperCase()
  );
  const terminalBadgeText = terminalShortLabel(airportId, terminalCode);
  const showUnpaidBadge = isReservationUnpaid(res);
  const bookingSource = resolveBookingSourceFromReservation(res);
  const flightDelayBadge = getFlightDelayBadge(res);
  // 기사 타임라인: 상단 탭이 이미 상태를 나타내므로 입고예정·입고요청 등 상태 뱃지 숨김
  const showStatusBadge = isAdminModeActive || activeCounterTab === undefined;

  const badgeColorClass = statusBadgeColorClass(res.status);

  const operatorBrandLabel = resolveOperatorBrandLabel(res, companies, showCompanyLabel);

  return (
    <div 
      onClick={(e) => {
        // Only trigger action if the user did not click on a status button
        if ((e.target as HTMLElement).closest('button')) return;
        if (isAdminModeActive) {
          setAdminEditingReservationId(res.id!);
        } else {
          setDriverDetailRes(res);
        }
      }}
      className={cn(
        'transition-all px-3.5 py-3 sm:p-4.5 rounded-[20px] flex flex-row items-center justify-between gap-2.5 sm:gap-3.5 border shadow-sm cursor-pointer select-none active:scale-[0.99]',
        bookingSourceCardClass(bookingSource)
      )}
      id={`card-${res.id}`}
    >
      {/* Left Details Panel */}
      <div className={cn('space-y-1.5 sm:space-y-2 min-w-0 flex-1', isExitScheduleNotAdmitted && 'opacity-40')}>
        {/* 1st Row: Dynamic Soft Pills/Badges (Toss Aesthetic) */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* 에어픽(B2C) 유입만 표시 — 홈페이지·현장은 뱃지 없음 */}
          {isAirpickB2CBooking(res.createdBy) && (
            <span
              className={cn(CARD_CHIP, bookingSourceBadgeClass('airpick-b2c'))}
            >
              {bookingSourceLabel('airpick-b2c')}
            </span>
          )}

          {showStatusBadge && (
            <span className={cn(CARD_CHIP, 'text-center', badgeColorClass)}>
              {statusToLabel(res.status, 'driver')}
            </span>
          )}

          {isSurchargeTerminal ? (
            <span className={cn(CARD_CHIP, 'bg-[#FFB800]/14 text-[#FFB800] border-[#FFB800]/30')}>
              {terminalBadgeText}
            </span>
          ) : (
            <span className={cn(CARD_CHIP, 'bg-[#00D2FF]/12 text-[#00D2FF] border-[#00D2FF]/28')}>
              {terminalBadgeText}
            </span>
          )}

          <span className={cn(CARD_CHIP, facilityBadge.isIndoor ? CHIP_INDOOR : CHIP_OUTDOOR)}>{facilityBadge.text}</span>

          {handoffBadge ? (
            <span className={cn(CARD_CHIP, 'bg-white/8 text-zinc-100 border-white/20')}>{handoffBadge}</span>
          ) : null}

          {/* 결제 칸 하나만: 에어픽 온라인 결제면 「에어픽 결제」(바꿀 수 없음), 아니면 미납·완납 */}
          {isOnlinePaid(res) ? (
            <span className={cn(CARD_CHIP, CHIP_PAID)}>
              {res.payment?.status === 'refunded'
                ? '환불됨'
                : res.payment?.status === 'partial_refunded'
                  ? '부분 환불'
                  : '에어픽 결제'}
            </span>
          ) : onUpdatePayment && res.id ? (
            <button
              type="button"
              onClick={async (e) => {
                e.stopPropagation();
                if (showUnpaidBadge) {
                  // 보관 중에 받은 경우 등 — 받은 수단을 바로 고른다
                  const amount = Math.max(0, Math.floor(Number(res.totalPrice) || 0));
                  const pick = await appPaymentPick(
                    `${res.carNumber ? `${res.carNumber} ` : ''}${amount > 0 ? `${amount.toLocaleString()}원 ` : ''}어떻게 받으셨어요?`
                  );
                  if (pick) void onUpdatePayment(res.id!, pick);
                  return;
                }
                if (!await appConfirm('미납으로 되돌릴까요?')) return;
                void onUpdatePayment(res.id!, 'unpaid');
              }}
              className={cn(
                CARD_CHIP,
                'cursor-pointer active:scale-95 transition-transform',
                showUnpaidBadge ? 'bg-rose-500/14 text-rose-400 border-rose-500/30' : CHIP_PAID
              )}
              title={showUnpaidBadge ? '받은 수단 고르기' : '미납으로 되돌리기'}
            >
              {showUnpaidBadge ? '미납' : paidChipLabel(res.paymentMethod)}
            </button>
          ) : (
            showUnpaidBadge && (
              <span className={cn(CARD_CHIP, 'bg-rose-500/14 text-rose-400 border-rose-500/30')}>
                미납
              </span>
            )
          )}
          {/* 방문 횟수는 관리자 화면에서만 (기사 화면은 칸 줄이기) */}
          {isAdminModeActive ? (
            <CustomerVisitBadge
              reservation={res}
              pool={visitPool}
              className={cn(CARD_CHIP, CHIP_NEUTRAL)}
            />
          ) : null}
        </div>

        {/* 2nd Row: Plate + model (always together). Time on its own line to avoid wrap on narrow phones. */}
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
            <span className="text-toss-display tabular-nums leading-none shrink-0">
              {res.carNumber || '미등록차량'}
            </span>
            {(res.carModel || computedSpace) && (
              <span className="text-toss-caption leading-none min-w-0 truncate">
                {[res.carModel, computedSpace].filter(Boolean).join(' · ')}
              </span>
            )}
          </div>
          <div className="flex items-baseline gap-2 min-w-0">
            <span className="text-toss-body leading-none tabular-nums text-[var(--color-toss-fg-muted)]">
              {showAsExitSchedule ? res.arrivalTime : res.departureTime}
            </span>
            {flightDelayBadge && (
              <span className="text-[14px] font-semibold leading-none text-orange-400 tabular-nums">
                {flightDelayBadge.label === '결항'
                  ? '결항'
                  : flightDelayBadge.delayMinutes > 0
                    ? `${flightDelayBadge.delayMinutes}분 연착`
                    : '연착'}
              </span>
            )}
          </div>
          {operatorBrandLabel ? (
            <MetaField label="업체" value={operatorBrandLabel} className="text-[13px]" />
          ) : null}
        </div>
      </div>

      {/* Right: action + price — always beside details so the list stays shorter */}
      <div className="flex flex-col justify-center items-end gap-1.5 shrink-0 self-stretch">
        {!isAdminModeActive && (
          isExitScheduleNotAdmitted ? (
            <span className="text-[15px] font-semibold text-zinc-400 tracking-tight leading-none select-none px-1">
              미입고
            </span>
          ) : (
          <div className="flex items-center shrink-0">
            {isPending(res.status) && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  void runStatus(() => handleUpdateValetStatus(res.id!, 'pending_in'))
                }
                className={CARD_ACTION}
                id={`action-in-${res.id}`}
              >
                입고 시작
              </button>
            )}

            {res.status === 'pending_in' && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() => {
                  setScratchModalTargetId(res.id!);
                  setSelectedParkingSpace(res.parkingSpace || '');
                }}
                className={CARD_ACTION}
                id={`action-confirm-${res.id}`}
              >
                사진 등록
              </button>
            )}

            {res.status === 'completed_in' && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={() =>
                  void runStatus(() => handleUpdateValetStatus(res.id!, 'request_out'))
                }
                className={CARD_ACTION}
                id={`action-request-${res.id}`}
              >
                출고요청
              </button>
            )}

            {res.status === 'request_out' && (
              <button
                type="button"
                disabled={actionBusy}
                onClick={async () => {
                  // 미납이면 반납 때 받은 수단을 묻는 창이 확인을 대신한다 (창 두 번 안 띄움)
                  if (
                    !showUnpaidBadge &&
                    !await appConfirm('반납완료 처리할까요?')
                  ) {
                    return;
                  }
                  void runStatus(() =>
                    handleUpdateValetStatus(res.id!, 'completed_out', {
                      actualExitTime: getKSTDateTimeString(),
                    })
                  );
                }}
                className={CARD_ACTION}
                id={`action-complete-${res.id}`}
              >
                반납완료
              </button>
            )}
          </div>
          )
        )}

        {/* Quiet price — 하위 업체명은 뱃지 대신 가격 왼쪽 텍스트 */}
        {(isAdminModeActive ||
          priceVisibility === 'always' ||
          (priceVisibility === 'unpaid' && showUnpaidBadge)) && (
        <div className={cn(
          'flex items-baseline justify-end gap-1.5 min-w-0',
          isExitScheduleNotAdmitted && 'opacity-40'
        )}>
          <span className="text-[13px] sm:text-toss-label tabular-nums text-[var(--color-toss-fg-muted)] shrink-0 text-right">
            {res.totalPrice?.toLocaleString()}원
            {(res.pointSpentWon ?? 0) > 0 ? (
              <span className="mt-0.5 block text-[13px] font-bold text-amber-700">
                포인트 {res.pointSpentWon?.toLocaleString()}원 차감
              </span>
            ) : null}
            {res.priceCheck?.ok === false ? (
              <span
                className="mt-0.5 block text-[13px] font-bold text-[var(--color-toss-fg-muted)]"
                title={(res.priceCheck.issues || []).join('\n')}
              >
                {res.priceCheck.expectedCoreWon
                  ? `정산 기준 ${res.priceCheck.expectedCoreWon.toLocaleString()}원`
                  : '정산 기준 확인'}
              </span>
            ) : null}
          </span>
        </div>
        )}
      </div>
    </div>
  );
}
