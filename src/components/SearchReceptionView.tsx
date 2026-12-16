import React, { useState, useEffect, useMemo } from 'react';
import { companyDefaultHandoff } from '../utils/handoffPlaces';
import { displayBookingNo } from '../utils/bookingNo';
import { useReservationRange, rangeAroundToday } from '../contexts/ReservationRangeContext';
import { 
  ArrowLeft,
  Search, 
  PlusCircle,
  CheckCircle2,
  RefreshCw,
  X,
  Settings
} from 'lucide-react';
import {
  createReservationId,
  persistReservation,
  patchReservation,
  phoneForSave,
  ReservationChangeDeclinedError,
} from '../lib/reservationFirestore';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import {
  BLOCK_TO_OVERRIDE,
  StaffWindowBlockedError,
  StaffWindowPriceChangedError,
  newStaffRequestId,
  submitStaffIntakeThroughWindow,
  type StaffIntakeResult,
} from '../lib/staffReservationWindow';
import { createReceiptToken } from '../utils/receiptToken';
import { assertHourlyCapacityAvailable } from '../lib/hourlyCapacityFirestore';
import { assertParkingCapacityAvailable } from '../lib/parkingCapacityFirestore';
import { companyParkingTypeAvailability } from '../utils/companyProfile';
import {
  isParkingSideClosed,
  parkingSideClosedLabel,
  reservationParkingSide,
} from '../utils/parkingSide';
import { BOOKING_CLOSED_MESSAGE } from '../utils/bookingClosedMessage';
import { assertDailyIntakeAvailable } from '../lib/dailyIntakeCapacityFirestore';
import { User } from 'firebase/auth';
import { Company, Reservation, AppView, CompanyInfo } from '../types';
import ReservationCard from './ReservationCard';
import CustomDatePickerModal from './CustomDatePickerModal';
import TimePickerModal from './TimePickerModal';
import { getCalculatePrice, checkIsNightSurcharge, mergePartnerPricing, getParkingDayCount, companyRouteNeedsTerminalSurcharge } from '../utils/pricing';
import {
  getAirport,
  getDefaultTerminal,
  normalizeTerminalCode,
  resolveCompanyAirportId,
  terminalLabel,
} from '../utils/airport';
import TerminalPicker from './TerminalPicker';
import { getKSTDateOnlyString, getKSTDateTimeLocalString } from '../utils/kstDate';
import { intakeLeadClosed, normalizeBookingLeadHours } from '../utils/bookingLead';
import { reservationMatchesKeyword } from '../utils/reservationSearch';
import { formatPartnerDisplayName, resolveRequiredCompanyId } from '../utils/companyDisplay';
import {
  canStaffOverrideScheduleBlock,
  findScheduleBlock,
  scheduleBlockMessage,
} from '../utils/scheduleBlock';
import { getOperatorIntakeCompanyOptions } from '../utils/operatorHierarchy';
function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

import AirlinePicker from './AirlinePicker';
import { formatPhoneInput, isValidMobilePhone } from '../utils/phone';

import {
  bookingSourceBadgeClass,
  bookingSourceLabel,
  resolveBookingSourceFromReservation,
  isExternalCustomerBooking,
} from '../utils/bookingSource';

interface SearchReceptionViewProps {
  currentView: AppView;
  onNavigate: (view: AppView) => void;
  reservations: Reservation[];
  companies: Company[];
  currentCompanyId: string;
  companyInfo: CompanyInfo;
  isEmployee: boolean;
  employeeName: string;
  employeeRole?: 'admin' | 'driver';
  isSuperAdmin: boolean;
  user: User | null;
  blockedDates?: string[];
  receptionSubMode: 'search' | 'new_contract';
  setReceptionSubMode: (mode: 'search' | 'new_contract') => void;
  onUpdateReservations: React.Dispatch<React.SetStateAction<Reservation[]>>;
  
  // Handlers required by ReservationCard
  isAdminModeActive: boolean;
  setAdminEditingReservationId: (id: string | null) => void;
  handleUpdateValetStatus: (id: string, status: any, extra?: any) => void;
  getKSTDateTimeString: () => string;
  setScratchModalTargetId: (id: string | null) => void;
  setSelectedParkingSpace: (space: string) => void;
  operatorCompanyIds?: string[];
  showCompanyLabel?: boolean;
  /** 차량 카드 탭 → App EditModal 작업대 (결제·취소·상태) */
  onOpenWorkbench?: (res: Reservation) => void;
}

export default function SearchReceptionView({
  currentView,
  onNavigate,
  reservations,
  companies,
  currentCompanyId,
  companyInfo,
  isEmployee,
  employeeName,
  employeeRole = 'driver',
  isSuperAdmin,
  user,
  blockedDates = [],
  receptionSubMode,
  setReceptionSubMode,
  onUpdateReservations,
  isAdminModeActive,
  setAdminEditingReservationId,
  handleUpdateValetStatus,
  getKSTDateTimeString,
  setScratchModalTargetId,
  setSelectedParkingSpace,
  operatorCompanyIds = [],
  showCompanyLabel = false,
  onOpenWorkbench,
}: SearchReceptionViewProps) {
  // Search input state
  const [receptionSearchText, setReceptionSearchText] = useState('');
  {
    // 검색어가 있을 때만 지난 120일 ~ 앞으로 90일을 불러와 반납완료·취소 건까지 검색
    const [sf, st] = rangeAroundToday(getKSTDateOnlyString(), 120, 90);
    const searching = receptionSearchText.trim().length > 0;
    useReservationRange(searching ? sf : '', searching ? st : '');
  }

  // Editing state for searched reservation inside local modal
  const [editingSearchedRes, setEditingSearchedRes] = useState<Reservation | null>(null);
  const [editSearchedUserName, setEditSearchedUserName] = useState('');
  const [editSearchedPhone, setEditSearchedPhone] = useState('');
  const [editSearchedCarModel, setEditSearchedCarModel] = useState('');
  const [editSearchedCarNumber, setEditSearchedCarNumber] = useState('');
  const [editSearchedDepartureDate, setEditSearchedDepartureDate] = useState('');
  const [editSearchedDepartureTime, setEditSearchedDepartureTime] = useState('');
  const [editSearchedDepartureTerminal, setEditSearchedDepartureTerminal] = useState('');
  const [editSearchedArrivalDate, setEditSearchedArrivalDate] = useState('');
  const [editSearchedArrivalTime, setEditSearchedArrivalTime] = useState('');
  const [editSearchedArrivalTerminal, setEditSearchedArrivalTerminal] = useState('');
  const [editSearchedIsIndoor, setEditSearchedIsIndoor] = useState(true);
  const [editSearchedDepartureAirline, setEditSearchedDepartureAirline] = useState('');
  const [editSearchedDepartureFlight, setEditSearchedDepartureFlight] = useState('');
  const [editSearchedArrivalAirline, setEditSearchedArrivalAirline] = useState('');
  const [editSearchedArrivalFlight, setEditSearchedArrivalFlight] = useState('');
  const [editSearchedDestination, setEditSearchedDestination] = useState('');
  const [editSearchedCustomerNotes, setEditSearchedCustomerNotes] = useState('');
  const [editSearchedReservationPassword, setEditSearchedReservationPassword] = useState('');
  const [editSearchedTotalPrice, setEditSearchedTotalPrice] = useState(0);
  const [editSearchedPriceManual, setEditSearchedPriceManual] = useState(false);
  // New Contract Intake Form states
  const [selectedCompanyId, setSelectedCompanyId] = useState('');

  const intakeCompanyOptions = useMemo(
    () => getOperatorIntakeCompanyOptions(currentCompanyId, companies),
    [currentCompanyId, companies]
  );

  useEffect(() => {
    if (intakeCompanyOptions.length > 1) {
      setSelectedCompanyId((prev) =>
        prev && intakeCompanyOptions.some((o) => o.id === prev) ? prev : currentCompanyId
      );
    } else {
      setSelectedCompanyId('');
    }
  }, [intakeCompanyOptions, currentCompanyId, receptionSubMode]);

  const intakeCompany = useMemo(() => {
    const activeCompId = resolveRequiredCompanyId(selectedCompanyId, currentCompanyId);
    return companies.find((c) => c.id === activeCompId) || null;
  }, [selectedCompanyId, currentCompanyId, companies]);

  const intakeAirportId = useMemo(
    () => resolveCompanyAirportId(intakeCompany),
    [intakeCompany]
  );

  /** 업체가 안 받는 주차 유형은 선택 불가 — 요금 미설정 업체의 0원 접수 방지 */
  const intakeParkingTypes = useMemo(
    () => companyParkingTypeAvailability(intakeCompany),
    [intakeCompany]
  );

  const editParkingTypes = useMemo(
    () =>
      companyParkingTypeAvailability(
        companies.find((c) => c.id === editingSearchedRes?.companyId) || null
      ),
    [companies, editingSearchedRes]
  );

  useEffect(() => {
    const def = getDefaultTerminal(intakeAirportId);
    setDepartureTerminal(def);
    setArrivalTerminal(def);
  }, [intakeAirportId]);

  const [userName, setUserName] = useState('');
  const [carModel, setCarModel] = useState('');
  const [carNumber, setCarNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [isIndoor, setIsIndoor] = useState<boolean>(true);
  const [isSubmittingBooking, setIsSubmittingBooking] = useState(false);

  useEffect(() => {
    setIsIndoor((prev) => {
      if (prev && !intakeParkingTypes.indoor) return false;
      if (!prev && !intakeParkingTypes.outdoor) return true;
      return prev;
    });
  }, [intakeParkingTypes]);
  
  const [intakeStartDate, setIntakeStartDate] = useState<string>(() => getKSTDateTimeLocalString(0));
  const [intakeEndDate, setIntakeEndDate] = useState<string>(() => getKSTDateTimeLocalString(3 * 24 * 60 * 60 * 1000));
  
  // Terminals — 홈페이지와 동일하게 출국/입국 분리
  const [departureTerminal, setDepartureTerminal] = useState('');
  const [arrivalTerminal, setArrivalTerminal] = useState('');
  const [departureAirline, setDepartureAirline] = useState('');
  const [departureFlight, setDepartureFlight] = useState('');
  const [arrivalAirline, setArrivalAirline] = useState('');
  const [arrivalFlight, setArrivalFlight] = useState('');
  const [destination, setDestination] = useState('');
  const [customerNotes, setCustomerNotes] = useState('');
  const [reservationPassword, setReservationPassword] = useState('');
  const [intakePriceManual, setIntakePriceManual] = useState(false);
  const [intakeTotalPrice, setIntakeTotalPrice] = useState(0);
  // Date and Time picker control states
  const [datePickerTarget, setDatePickerTarget] = useState<'intakeStart' | 'intakeEnd' | 'editSearchedDeparture' | 'editSearchedArrival' | null>(null);
  const [timePickerTarget, setTimePickerTarget] = useState<'intakeStart' | 'intakeEnd' | 'editDeparture' | 'editArrival' | null>(null);

  // Date / Time picker selections
  const handleDatePickerSelect = (selectedDateStr: string) => {
    if (datePickerTarget === 'intakeStart') {
      const activeBlocked = getActiveBlockedDates();
      if (activeBlocked.includes(selectedDateStr)) {
        alert(`[알림] 선택하신 입고일(${selectedDateStr})은 예약 차단(마감)된 날짜입니다.`);
      }
      const timePart = intakeStartDate ? intakeStartDate.substring(11, 16) : '12:00';
      setIntakeStartDate(`${selectedDateStr}T${timePart}`);
    } else if (datePickerTarget === 'intakeEnd') {
      const timePart = intakeEndDate ? intakeEndDate.substring(11, 16) : '12:00';
      setIntakeEndDate(`${selectedDateStr}T${timePart}`);
    } else if (datePickerTarget === 'editSearchedDeparture') {
      setEditSearchedDepartureDate(selectedDateStr);
    } else if (datePickerTarget === 'editSearchedArrival') {
      setEditSearchedArrivalDate(selectedDateStr);
    }
    setDatePickerTarget(null);
  };

  const handleTimePickerSelect = (timeStr: string) => {
    if (timePickerTarget === 'intakeStart') {
      const datePart = intakeStartDate ? intakeStartDate.substring(0, 10) : new Date().toISOString().split('T')[0];
      setIntakeStartDate(`${datePart}T${timeStr}`);
    } else if (timePickerTarget === 'intakeEnd') {
      const datePart = intakeEndDate ? intakeEndDate.substring(0, 10) : new Date().toISOString().split('T')[0];
      setIntakeEndDate(`${datePart}T${timeStr}`);
    } else if (timePickerTarget === 'editDeparture') {
      setEditSearchedDepartureTime(timeStr);
    } else if (timePickerTarget === 'editArrival') {
      setEditSearchedArrivalTime(timeStr);
    }
    setTimePickerTarget(null);
  };

  const getDatePickerValue = () => {
    if (datePickerTarget === 'intakeStart') {
      return intakeStartDate ? intakeStartDate.substring(0, 10) : '';
    } else if (datePickerTarget === 'intakeEnd') {
      return intakeEndDate ? intakeEndDate.substring(0, 10) : '';
    } else if (datePickerTarget === 'editSearchedDeparture') {
      return editSearchedDepartureDate || '';
    } else if (datePickerTarget === 'editSearchedArrival') {
      return editSearchedArrivalDate || '';
    }
    return '';
  };

  const getTimePickerValue = () => {
    if (timePickerTarget === 'intakeStart') {
      return intakeStartDate ? intakeStartDate.substring(11, 16) : '';
    } else if (timePickerTarget === 'intakeEnd') {
      return intakeEndDate ? intakeEndDate.substring(11, 16) : '';
    } else if (timePickerTarget === 'editDeparture') {
      return editSearchedDepartureTime || '';
    } else if (timePickerTarget === 'editArrival') {
      return editSearchedArrivalTime || '';
    }
    return '';
  };

  // Extract active blocked dates for current company selection (companies/{id}.blockedDates)
  const getActiveBlockedDates = (): string[] => {
    const activeCompId = resolveRequiredCompanyId(selectedCompanyId, currentCompanyId);
    if (!activeCompId) return [];
    const fromCompany = companies.find((c) => c.id === activeCompId);
    if (fromCompany && Array.isArray(fromCompany.blockedDates)) {
      return fromCompany.blockedDates;
    }
    if (activeCompId === currentCompanyId) {
      return blockedDates;
    }
    return [];
  };

  // Submit Driver Intake Registration
  const handleCreateIntakeBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmittingBooking(true);

    const activeCompId = resolveRequiredCompanyId(selectedCompanyId, currentCompanyId);
    if (!activeCompId) {
      alert('업체가 선택되지 않았습니다. 다시 로그인한 뒤 접수해 주세요.');
      setIsSubmittingBooking(false);
      return;
    }

    if (!userName.trim() || !carNumber.trim() || !phone.trim()) {
      alert('고객 성함, 차량 번호, 연락처는 필수 입력입니다.');
      setIsSubmittingBooking(false);
      return;
    }
    if (!isValidMobilePhone(phone)) {
      alert('휴대폰 번호 11자리를 입력해 주세요. (예: 010-1234-5678)');
      setIsSubmittingBooking(false);
      return;
    }
    let partnerObj = companies.find(c => c.id === activeCompId);
    if (!partnerObj) {
      try {
        const savedString = window.localStorage.getItem('companies');
        if (savedString) {
          const parsed = JSON.parse(savedString);
          if (Array.isArray(parsed)) {
            partnerObj = parsed.find(c => c.id === activeCompId);
          }
        }
      } catch (_) {}
    }

    let partner: any = mergePartnerPricing({
      id: activeCompId,
      name: partnerObj?.name || formatPartnerDisplayName(companyInfo.name, activeCompId) || activeCompId,
      isOpen: true,
      outdoorExtraPrice: 5000,
      outdoorBasePrice: 10000,
      indoorExtraPrice: 10000,
      indoorBasePrice: 20000,
      base_price: 10000,
      extra_day_price: 5000,
      base_days: 1,
      outdoorBaseDays: 1,
      indoorBaseDays: 1,
      surchargeStartTime: '20:00',
      surchargeEndTime: '04:00',
      surchargePrice: 10000,
      t2Surcharge: 0,
      peakStartTime: '',
      peakEndTime: '',
      peakSurcharge: 0,
      ...(partnerObj || {})
    }, activeCompId);

    if (companyInfo && companyInfo.id === activeCompId) {
      const ci = companyInfo as any;
      if (ci.surchargePrice !== undefined) partner.surchargePrice = Number(ci.surchargePrice) ?? partner.surchargePrice;
      if (ci.surchargeStartTime) partner.surchargeStartTime = ci.surchargeStartTime;
      if (ci.surchargeEndTime) partner.surchargeEndTime = ci.surchargeEndTime;
      if (ci.indoorBasePrice !== undefined) partner.indoorBasePrice = Number(ci.indoorBasePrice) ?? partner.indoorBasePrice;
      if (ci.indoorBaseDays !== undefined) partner.indoorBaseDays = Number(ci.indoorBaseDays) ?? partner.indoorBaseDays;
      if (ci.indoorExtraPrice !== undefined) partner.indoorExtraPrice = Number(ci.indoorExtraPrice) ?? partner.indoorExtraPrice;
      if (ci.outdoorBasePrice !== undefined) partner.outdoorBasePrice = Number(ci.outdoorBasePrice) ?? partner.outdoorBasePrice;
      if (ci.outdoorBaseDays !== undefined) partner.outdoorBaseDays = Number(ci.outdoorBaseDays) ?? partner.outdoorBaseDays;
      if (ci.outdoorExtraPrice !== undefined) partner.outdoorExtraPrice = Number(ci.outdoorExtraPrice) ?? partner.outdoorExtraPrice;
      partner = mergePartnerPricing(partner, activeCompId);
    }

    const depDateStr = intakeStartDate.substring(0, 10);
    const depTimeStr = intakeStartDate.substring(11, 16);
    const arrDateStr = intakeEndDate.substring(0, 10);
    const arrTimeStr = intakeEndDate.substring(11, 16);

    // 현장 접수는 막지 않고 묻는다 (12/14 대표 결정: 누구나 확인 후 접수, 누가 받았는지 남김).
    // 마감·당일 막기·몇 시간 전·만차는 온라인 예약용 설정이라, 직원이 보고 판단한다.
    const overrideReasons: string[] = [];
    const askOverride = (reason: string, message: string): boolean => {
      const ok = window.confirm(`${message}\n\n그래도 현장 접수할까요? (누가 받았는지 기록이 남아요)`);
      if (ok) overrideReasons.push(reason);
      return ok;
    };

    if (partnerObj && isParkingSideClosed(partnerObj, reservationParkingSide(isIndoor), depDateStr)) {
      const side = reservationParkingSide(isIndoor);
      const other = side === 'indoor' ? 'outdoor' : 'indoor';
      const otherClosed = isParkingSideClosed(partnerObj, other, depDateStr);
      const availability = companyParkingTypeAvailability(partnerObj);
      const otherOffered = other === 'indoor' ? availability.indoor : availability.outdoor;
      if (!askOverride('side_closed', !otherOffered || otherClosed ? BOOKING_CLOSED_MESSAGE : parkingSideClosedLabel(side))) {
        setIsSubmittingBooking(false);
        return;
      }
    }

    if (partnerObj && partnerObj.isOpen === false) {
      if (!askOverride('company_closed', '전체 예약이 마감된 상태입니다.')) {
        setIsSubmittingBooking(false);
        return;
      }
    }

    const todayKst = getKSTDateOnlyString();
    if (partnerObj?.sameDayBookingBlocked === true && depDateStr === todayKst) {
      if (!askOverride('same_day_blocked', `당일 입고 예약이 마감되어 있습니다. (입고일 ${depDateStr})`)) {
        setIsSubmittingBooking(false);
        return;
      }
    }
    if (
      partnerObj?.sameDayBookingBlocked !== true &&
      intakeLeadClosed({
        leadHours: partnerObj?.bookingLeadHours ?? 0,
        departureDate: depDateStr,
        departureTime: depTimeStr,
      })
    ) {
      const lead = normalizeBookingLeadHours(partnerObj?.bookingLeadHours);
      if (!askOverride('lead_closed', `입고 ${lead}시간 전까지만 받도록 설정돼 있습니다.`)) {
        setIsSubmittingBooking(false);
        return;
      }
    }

    try {
      await assertParkingCapacityAvailable(
        partnerObj || partner,
        partner.id,
        depDateStr,
        arrDateStr,
        undefined,
        isIndoor
      );
      await assertHourlyCapacityAvailable(
        partnerObj || partner,
        partner.id,
        depDateStr,
        depTimeStr
      );
      await assertDailyIntakeAvailable(partnerObj || partner, partner.id, depDateStr);
    } catch (capErr) {
      const message = capErr instanceof Error ? capErr.message : '해당 일정 예약이 마감되었습니다.';
      if (!askOverride('capacity_full', `만차예요. ${message}`)) {
        setIsSubmittingBooking(false);
        return;
      }
    }

    const scheduleHit = findScheduleBlock({
      rules: partnerObj?.scheduleBlocks,
      airport: resolveCompanyAirportId(partnerObj),
      departureDate: depDateStr,
      departureTime: depTimeStr,
      departureTerminal,
      arrivalDate: arrDateStr,
      arrivalTime: arrTimeStr,
      arrivalTerminal,
    });
    let scheduleBlockOverride = false;
    if (scheduleHit) {
      const message = scheduleBlockMessage(scheduleHit);
      const canOverride = canStaffOverrideScheduleBlock({
        isSuperAdmin,
        isEmployee,
        employeeRole,
      });
      if (!canOverride) {
        alert(message);
        setIsSubmittingBooking(false);
        return;
      }
      const ok = window.confirm(`${message}\n\n관리자 확인 후 이 예약만 넣을까요?`);
      if (!ok) {
        setIsSubmittingBooking(false);
        return;
      }
      scheduleBlockOverride = true;
    }

    const isT2 = companyRouteNeedsTerminalSurcharge(partner, departureTerminal, arrivalTerminal);
    const autoPrice = getCalculatePrice(partner, intakeStartDate, intakeEndDate, isIndoor, isT2);
    const totalPrice =
      intakePriceManual && Number.isFinite(intakeTotalPrice)
        ? Math.max(0, Math.round(intakeTotalPrice))
        : autoPrice;
    const id = createReservationId();
    const targetUserId = user ? user.uid : 'anonymous_guest';
    const randReceipt = `177020${Math.floor(1000 + Math.random() * 9000)}_BEIAKF`;
    // 접수증 링크는 추측할 수 없는 토큰으로 연다 (receiptCode 는 화면 표시용 접수번호)
    const receiptToken = createReceiptToken();

    const bookingPayload: Reservation = {
      userId: targetUserId,
      companyId: partner.id,
      companyName: formatPartnerDisplayName(partner.name, partner.id) || partner.name,
      airport: resolveCompanyAirportId(partnerObj),
      userName: userName.trim(),
      carModel: carModel.trim(),
      carNumber: carNumber.trim(),
      phone: phone.trim(),
      departureDate: depDateStr,
      departureTime: depTimeStr,
      departureTerminal,
      arrivalDate: arrDateStr,
      arrivalTime: arrTimeStr,
      arrivalTerminal,
      totalPrice,
      priceManual: intakePriceManual && totalPrice !== autoPrice,
      status: 'pending' as const,
      createdAt: new Date().toISOString(),
      // 유입 채널은 고정값. 접수자 이름은 updatedBy/createdByOperator 로만.
      createdBy: 'b2b',
      createdByOperator: isEmployee
        ? employeeName
        : isSuperAdmin
          ? '본사 마스터(최고관리자)'
          : '업체 마스터',
      updatedBy: isEmployee
        ? employeeName
        : isSuperAdmin
          ? '본사 마스터(최고관리자)'
          : '업체 마스터',
      ...(scheduleBlockOverride ? { scheduleBlockOverride: true } : {}),
      ...(overrideReasons.length
        ? {
            intakeOverride: {
              reasons: overrideReasons,
              by: isEmployee ? employeeName : isSuperAdmin ? '본사 마스터(최고관리자)' : '업체 마스터',
              at: new Date().toISOString(),
            },
          }
        : {}),
      paymentMethod: 'unpaid',
      receiptCode: randReceipt,
      receiptToken,
      scratchPhotos: { synced: false },
      isIndoor,
      // 인계 방식 — 업체 상품대로 저장 (알림톡·가는 길·업체 앱이 같은 장소를 쓰게)
      ...(() => {
        const handoffType = companyDefaultHandoff(partnerObj, isIndoor, departureTerminal);
        return handoffType ? { handoffType } : {};
      })(),
      startDate: intakeStartDate.replace('T', ' '),
      endDate: intakeEndDate.replace('T', ' '),
      departureAirline: departureAirline.trim() || undefined,
      departureFlight: departureFlight.trim() || undefined,
      arrivalAirline: arrivalAirline.trim() || undefined,
      arrivalFlight: arrivalFlight.trim() || undefined,
      destination: destination.trim() || undefined,
      customerNotes: customerNotes.trim() || undefined,
      userRequest: customerNotes.trim() || undefined,
      reservationPassword: reservationPassword.trim() || undefined,
    };

    // 서버 창구로 먼저 보낸다 (12/16, ST- 예약번호). 서버가 마감·만차를 다시 보면 직원에게 묻고,
    // 창구가 꺼져 있거나 인터넷이 끊겼으면 예전처럼 직접 저장한다(같은 예약 ID).
    const operator = bookingPayload.createdByOperator || '업체 직원';
    const requestId = newStaffRequestId();
    const reasons = [...overrideReasons];
    let expectedTotal = autoPrice;
    let windowResult: StaffIntakeResult | null = null;
    try {
      for (let round = 0; round < 4; round++) {
        try {
          windowResult = await submitStaffIntakeThroughWindow(
            {
              companyId: partner.id,
              userName: bookingPayload.userName,
              phone: phoneForSave(bookingPayload.phone),
              carModel: bookingPayload.carModel || '',
              carNumber: bookingPayload.carNumber,
              departureDate: depDateStr,
              departureTime: depTimeStr,
              departureTerminal,
              arrivalDate: arrDateStr,
              arrivalTime: arrTimeStr,
              arrivalTerminal,
              isIndoor,
              departureAirline: departureAirline.trim(),
              departureFlight: departureFlight.trim(),
              arrivalAirline: arrivalAirline.trim(),
              arrivalFlight: arrivalFlight.trim(),
              destination: destination.trim(),
              customerNotes: customerNotes.trim(),
              reservationPassword: reservationPassword.trim(),
              handoffType: bookingPayload.handoffType || null,
            },
            {
              operator,
              manualPrice: bookingPayload.priceManual ? totalPrice : null,
              overrideReasons: reasons,
              scheduleBlockOverride,
              reservationId: id,
            },
            expectedTotal,
            requestId
          );
          break;
        } catch (windowErr) {
          if (windowErr instanceof StaffWindowBlockedError) {
            const reason = BLOCK_TO_OVERRIDE[windowErr.code] || 'capacity_full';
            if (reasons.includes(reason)) throw windowErr;
            if (!askOverride(reason, windowErr.message)) {
              setIsSubmittingBooking(false);
              return;
            }
            reasons.splice(0, reasons.length, ...overrideReasons);
            continue;
          }
          if (windowErr instanceof StaffWindowPriceChangedError) {
            const ok = window.confirm(
              `화면 계산 ${autoPrice.toLocaleString('ko-KR')}원과 서버 계산 ${windowErr.totalPrice.toLocaleString('ko-KR')}원이 달라요.\n\n서버 금액으로 접수할까요? (금액을 직접 정하려면 「취소」 후 금액 직접 입력)`
            );
            if (!ok) {
              setIsSubmittingBooking(false);
              return;
            }
            expectedTotal = windowErr.totalPrice;
            continue;
          }
          throw windowErr;
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      alert(`차량 번호 ${bookingPayload.carNumber} 접수가 저장되지 않았습니다.\n\n${msg}`);
      setIsSubmittingBooking(false);
      return;
    }

    try {
      let saved: Reservation = { id, ...bookingPayload };
      if (windowResult) {
        saved = {
          ...saved,
          id: windowResult.id,
          bookingNo: windowResult.bookingNo,
          totalPrice: windowResult.totalPrice,
          receiptToken: windowResult.receiptToken || bookingPayload.receiptToken,
        };
      } else {
        // 답만 못 받고 서버에 이미 저장됐으면 그대로 쓴다 (예약이 두 건 되지 않게)
        const existing = await getDoc(doc(db, 'reservations', id)).catch(() => null);
        if (existing?.exists()) {
          saved = { ...(existing.data() as Reservation), id };
        } else {
          await persistReservation(id, bookingPayload);
        }
      }
      onUpdateReservations((prev) => {
        return [saved, ...prev.filter((r) => r.id !== saved.id)];
      });
      alert(
        `차량 번호 ${bookingPayload.carNumber} 현장 접수가 완료됐습니다.` +
          (saved.bookingNo ? `\n예약번호 ${saved.bookingNo}` : '')
      );
      onNavigate('timeline');
      setUserName('');
      setCarModel('');
      setCarNumber('');
      setPhone('');
      setReceptionSearchText('');
      setIsIndoor(true);
      setIntakeStartDate(getKSTDateTimeLocalString(0));
      setIntakeEndDate(getKSTDateTimeLocalString(3 * 24 * 60 * 60 * 1000));
      setDepartureTerminal(getDefaultTerminal(intakeAirportId));
      setArrivalTerminal(getDefaultTerminal(intakeAirportId));
      setDepartureAirline('');
      setDepartureFlight('');
      setArrivalAirline('');
      setArrivalFlight('');
      setDestination('');
      setCustomerNotes('');
      setReservationPassword('');
      setIntakePriceManual(false);
      setIntakeTotalPrice(0);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      alert(
        `차량 번호 ${bookingPayload.carNumber} 접수가 저장되지 않았습니다.\n\n` +
          `인터넷·로그인 상태를 확인한 뒤 다시 접수해 주세요.\n\n` +
          `오류: ${msg}`
      );
    } finally {
      setIsSubmittingBooking(false);
    }
  };

  // Save edit changes for searched reservation from local modal
  const handleSaveSearchedResEdit = async () => {
    if (!editingSearchedRes) return;

    const activeCompId = resolveRequiredCompanyId(
      selectedCompanyId,
      currentCompanyId,
      editingSearchedRes.companyId
    );
    if (!activeCompId) {
      alert('업체 정보가 없어 저장할 수 없습니다. 다시 로그인해 주세요.');
      return;
    }
    let partnerObj = companies.find(c => c.id === activeCompId);
    const partner: any = {
      id: activeCompId,
      name: companyInfo.name,
      base_price: 15000,
      extra_day_price: 5000,
      ...(partnerObj || {})
    };

    const depFullStr = `${editSearchedDepartureDate}T${editSearchedDepartureTime}`;
    const arrFullStr = `${editSearchedArrivalDate}T${editSearchedArrivalTime}`;
    const isT2 = companyRouteNeedsTerminalSurcharge(
      partnerObj,
      editSearchedDepartureTerminal,
      editSearchedArrivalTerminal
    );
    const grossPrice = partnerObj
      ? getCalculatePrice(partner, depFullStr, arrFullStr, editSearchedIsIndoor, isT2)
      : 0;
    // 손님이 쓴 포인트·옛 가입 쿠폰은 다시 계산해도 빼 둔다 (예약 상세 수정과 같은 기준)
    const discountWon =
      Math.max(0, Math.floor(Number(editingSearchedRes.pointSpentWon) || 0)) +
      Math.max(0, Math.floor(Number(editingSearchedRes.signupCouponWon) || 0));
    // 업체 요금을 못 읽었으면(0) 받아 둔 금액을 덮지 않는다
    const computedPrice =
      grossPrice > 0
        ? Math.max(0, grossPrice - discountWon)
        : Number(editingSearchedRes.totalPrice) || 0;
    const totalPrice = editSearchedPriceManual
      ? Math.max(0, Math.round(Number(editSearchedTotalPrice) || 0))
      : computedPrice;

    if (!isValidMobilePhone(editSearchedPhone)) {
      alert('휴대폰 번호 11자리를 입력해 주세요. (예: 010-1234-5678)');
      return;
    }

    const updatePayload: Partial<Reservation> = {
      userName: editSearchedUserName.trim(),
      phone: editSearchedPhone.trim(),
      carModel: editSearchedCarModel.trim(),
      carNumber: editSearchedCarNumber.trim(),
      departureDate: editSearchedDepartureDate,
      departureTime: editSearchedDepartureTime,
      departureTerminal: editSearchedDepartureTerminal,
      arrivalDate: editSearchedArrivalDate,
      arrivalTime: editSearchedArrivalTime,
      arrivalTerminal: editSearchedArrivalTerminal,
      isIndoor: editSearchedIsIndoor,
      startDate: depFullStr.replace('T', ' '),
      endDate: arrFullStr.replace('T', ' '),
      totalPrice,
      priceManual: editSearchedPriceManual,
      departureAirline: editSearchedDepartureAirline.trim(),
      departureFlight: editSearchedDepartureFlight.trim(),
      arrivalAirline: editSearchedArrivalAirline.trim(),
      arrivalFlight: editSearchedArrivalFlight.trim(),
      inboundFlight: editSearchedArrivalFlight.trim(),
      destination: editSearchedDestination.trim(),
      customerNotes: editSearchedCustomerNotes.trim(),
      userRequest: editSearchedCustomerNotes.trim(),
      updatedAt: new Date().toISOString(),
      updatedBy: isEmployee ? employeeName : (isSuperAdmin ? '본사 마스터(최고관리자)' : '업체 마스터'),
    };
    if (!isExternalCustomerBooking(editingSearchedRes)) {
      // reservationPassword는 Firestore 보호 필드 — 클라이언트 수정 불가 (생성 시에만 저장)
    }

    try {
      await patchReservation(editingSearchedRes.id || '', updatePayload);
      onUpdateReservations((prev) =>
        prev.map((r) => (r.id === editingSearchedRes.id ? { ...r, ...updatePayload } : r))
      );
      alert('예약 정보가 수정됐습니다.');
      setEditingSearchedRes(null);
    } catch (err) {
      // 마감·만차 확인에서 「취소」 — 저장 안 함, 창은 열어 둔다
      if (err instanceof ReservationChangeDeclinedError) return;
      // 실패하면 고친 내용이 남아 있게 창을 닫지 않는다
      alert(
        `수정 저장에 실패했습니다.\n\n인터넷 연결 후 다시 저장해 주세요.\n(${err instanceof Error ? err.message : String(err)})`
      );
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3.5">
        <button 
          onClick={() => onNavigate('timeline')}
          className="p-2 bg-neutral-900 border border-neutral-800 rounded-2xl text-zinc-400 hover:text-white transition-all cursor-pointer"
        >
          <ArrowLeft size={16} />
        </button>
        <div>
          <h2 className="text-[15px] font-black tracking-tight text-white">
            {receptionSubMode === 'search' ? '차량 검색 및 정보 수정' : '신규 예약'}
          </h2>
          <p className="text-[13px] text-zinc-500 font-bold">
            {receptionSubMode === 'search' ? '차량 검색 · 정보 수정' : '현장 접수'}
          </p>
        </div>
      </div>

      {/* Sub-mode Tab selectors */}
      <div className="grid grid-cols-2 gap-2 p-1 bg-neutral-900 border border-neutral-850 rounded-2xl">
        <button
          type="button"
          onClick={() => {
            setReceptionSubMode('search');
            setReceptionSearchText('');
          }}
          className={cn(
            "py-2 text-[14px] font-black rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer",
            receptionSubMode === 'search' ? "bg-amber-500 text-neutral-950 font-black shadow-sm" : "text-zinc-400 hover:text-white"
          )}
        >
          <Search size={12} />
          <span>차량 검색 및 예외 처리</span>
        </button>
        <button
          type="button"
          onClick={() => setReceptionSubMode('new_contract')}
          className={cn(
            "py-2 text-[14px] font-black rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer",
            receptionSubMode === 'new_contract' ? "bg-amber-500 text-neutral-950 font-black shadow-sm" : "text-zinc-400 hover:text-white"
          )}
        >
          <PlusCircle size={12} />
          <span>신규 예약</span>
        </button>
      </div>

      {/* 1. 차량 검색 모듈 */}
      {receptionSubMode === 'search' && (
        <div className="space-y-4">
          <div className="space-y-3">
            <div className="relative">
              <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input 
                type="text"
                placeholder="고객명, 차량 뒷자리, 연락처, 예약번호(AP-…)"
                value={receptionSearchText}
                onChange={e => setReceptionSearchText(e.target.value)}
                className="w-full pl-10 pr-4 py-3 bg-neutral-900 border border-neutral-850 rounded-2xl text-[13px] sm:text-[13px] font-bold text-white focus:outline-none focus:border-amber-500 placeholder-zinc-650"
                id="reception-search-input"
              />
            </div>

            <div className="flex flex-wrap gap-1.5 p-1 bg-neutral-900/40 rounded-xl">
              {['321무', '45오', '8126', '그랜저', 'GV80'].map((chip) => (
                <button
                  key={chip}
                  onClick={() => setReceptionSearchText(chip)}
                  className="text-[12px] font-bold text-zinc-400 hover:text-white bg-neutral-900 border border-neutral-850 px-2 py-1 rounded-lg cursor-pointer"
                >
                  +{chip}
                </button>
              ))}
            </div>
          </div>

          {/* Search Results */}
          <div className="space-y-4 pt-1">
            {(() => {
              const normStr = receptionSearchText.trim().toLowerCase();
              if (!normStr) {
                return (
                  <div className="bg-neutral-900/30 p-10 rounded-3xl border border-neutral-850/50 text-center space-y-2">
                    <Search size={22} className="mx-auto text-zinc-600 mb-1" />
                    <p className="text-[13px] text-zinc-400 font-bold">검색어를 입력해 주세요.</p>
                    <p className="text-[13px] text-zinc-650">반납완료·취소 건도 검색됩니다. 열어서 결제·취소·되돌리기 하세요.</p>
                  </div>
                );
              }

              const matchedList = reservations.filter((res) =>
                reservationMatchesKeyword(res, normStr)
              );

              if (matchedList.length === 0) {
                return (
                  <div className="bg-neutral-900/50 p-10 rounded-3xl border border-neutral-850 text-center space-y-2">
                    <Search size={22} className="mx-auto text-zinc-500 mb-1" />
                    <p className="text-[13px] text-white font-black">찾는 차가 없어요.</p>
                  </div>
                );
              }

              return (
                <div className="space-y-3.5">
                  <div className="text-[13px] font-black text-amber-500 px-1 uppercase tracking-wider">
                    일치 차량 ({matchedList.length}건)
                  </div>
                  {matchedList.map((res, idx) => (
                    <ReservationCard 
                      key={`${res.id || ''}-${idx}`}
                      res={res}
                      idx={idx}
                      isAdminModeActive={isAdminModeActive}
                      setAdminEditingReservationId={setAdminEditingReservationId}
                      setDriverDetailRes={(target) => {
                        if (onOpenWorkbench) {
                          onOpenWorkbench(target);
                          return;
                        }
                        // Intercept to display driver-driven edit details modal inside search subview
                        setEditingSearchedRes(target);
                        setEditSearchedUserName(target.userName || '');
                        setEditSearchedPhone(target.phone || '');
                        setEditSearchedCarModel(target.carModel || '');
                        setEditSearchedCarNumber(target.carNumber || '');
                        setEditSearchedDepartureDate(target.departureDate || '');
                        setEditSearchedDepartureTime(target.departureTime || '');
                        const editAirport = resolveCompanyAirportId(
                          companies.find((c) => c.id === target.companyId) || { airport: target.airport }
                        );
                        setEditSearchedDepartureTerminal(
                          normalizeTerminalCode(editAirport, target.departureTerminal)
                        );
                        setEditSearchedArrivalDate(target.arrivalDate || '');
                        setEditSearchedArrivalTime(target.arrivalTime || '');
                        setEditSearchedArrivalTerminal(
                          normalizeTerminalCode(editAirport, target.arrivalTerminal)
                        );
                        const editTypes = companyParkingTypeAvailability(
                          companies.find((c) => c.id === target.companyId) || null
                        );
                        setEditSearchedIsIndoor(
                          editTypes.indoor ? target.isIndoor !== false : false
                        );
                        setEditSearchedDepartureAirline(target.departureAirline || '');
                        setEditSearchedDepartureFlight(target.departureFlight || '');
                        setEditSearchedArrivalAirline(target.arrivalAirline || '');
                        setEditSearchedArrivalFlight(
                          target.arrivalFlight || (target as { inboundFlight?: string }).inboundFlight || ''
                        );
                        setEditSearchedDestination(target.destination || '');
                        setEditSearchedCustomerNotes(target.customerNotes || target.userRequest || '');
                        setEditSearchedReservationPassword(target.reservationPassword || '');
                        setEditSearchedTotalPrice(Number(target.totalPrice) || 0);
                        setEditSearchedPriceManual(!!target.priceManual);
                      }}
                      handleUpdateValetStatus={handleUpdateValetStatus}
                      getKSTDateTimeString={getKSTDateTimeString}
                      setScratchModalTargetId={setScratchModalTargetId}
                      setSelectedParkingSpace={setSelectedParkingSpace}
                      showCompanyLabel={showCompanyLabel}
                      companies={companies}
                      visitPool={reservations}
                    />
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* 2. 신규 예약 (현장 접수) */}
      {receptionSubMode === 'new_contract' && (
        <form onSubmit={handleCreateIntakeBooking} className="bg-neutral-900 border border-neutral-850 rounded-3xl p-5 space-y-4 shadow-xl">
          <div className="flex items-center gap-2 border-b border-neutral-850 pb-2.5">
            <PlusCircle size={14} className="text-amber-500" />
            <span className="text-[14px] font-black text-white tracking-tight">신규 예약</span>
          </div>

          {intakeCompanyOptions.length > 1 && (
            <div>
              <label className="text-[13px] block mb-1 font-black text-zinc-500">접수 업체 *</label>
              <select
                required
                value={selectedCompanyId || currentCompanyId}
                onChange={(e) => setSelectedCompanyId(e.target.value)}
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 outline-none focus:border-amber-500 text-[13px] font-bold"
              >
                {intakeCompanyOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 text-[13px]">
            <div>
              <label className="text-[13px] block mb-1 font-bold text-zinc-500">차량번호 *</label>
              <input
                required
                type="text"
                value={carNumber}
                onChange={(e) => setCarNumber(e.target.value)}
                placeholder="321무 2177"
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-amber-500/90 font-medium outline-none focus:border-amber-500 placeholder-amber-550/30"
              />
            </div>

            <div>
              <label className="text-[13px] block mb-1 font-black text-zinc-500">차종 *</label>
              <input
                required
                type="text"
                value={carModel}
                onChange={(e) => setCarModel(e.target.value)}
                placeholder="예: 그랜저 IG"
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="text-[13px] block mb-1 font-black text-zinc-500">고객명 *</label>
              <input
                required
                type="text"
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
                placeholder="홍길동"
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 outline-none focus:border-amber-500"
              />
            </div>

            <div>
              <label className="text-[13px] block mb-1 font-black text-zinc-500">연락처 *</label>
              <input
                required
                type="text"
                value={phone}
                onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
                placeholder="010-1234-5678"
                inputMode="tel"
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 outline-none focus:border-amber-500 font-mono"
              />
            </div>

            <div className="col-span-2 pt-2 border-t border-neutral-850 mt-1 space-y-3">
              <label className="text-[13px] block font-bold text-zinc-500">입고 *</label>
              <div className="grid grid-cols-2 gap-2">
                <div
                  onClick={() => setDatePickerTarget('intakeStart')}
                  className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-neutral-700 hover:bg-neutral-900 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                >
                  <div className="flex items-center w-full justify-center pointer-events-none z-10 text-zinc-100">
                    <span className="text-[14px] font-bold">
                      {intakeStartDate ? intakeStartDate.substring(0, 10) : '날짜'}
                    </span>
                  </div>
                </div>
                <div
                  onClick={() => setTimePickerTarget('intakeStart')}
                  className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-[#FF9F0A] hover:bg-[#2C2C2E]/50 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                >
                  <div className="flex items-center w-full justify-center z-10 text-zinc-100">
                    <span className="text-[14px] font-bold text-[#FF9F0A]">
                      {intakeStartDate ? intakeStartDate.substring(11, 16) : '시간'}
                    </span>
                  </div>
                </div>
              </div>
              <div>
                <span className="text-[13px] text-zinc-500 font-bold block mb-1">출국 터미널</span>
                <TerminalPicker
                  airportId={intakeAirportId}
                  value={departureTerminal}
                  onChange={setDepartureTerminal}
                  className="p-1 bg-neutral-950 rounded-xl border border-neutral-850"
                />
              </div>
            </div>

            <div className="col-span-2 pt-2 border-t border-neutral-850 space-y-3">
              <label className="text-[13px] block font-bold text-zinc-500">출고 *</label>
              <div className="grid grid-cols-2 gap-2">
                <div
                  onClick={() => setDatePickerTarget('intakeEnd')}
                  className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-neutral-700 hover:bg-neutral-900 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                >
                  <div className="flex items-center w-full justify-center pointer-events-none z-10 text-zinc-100">
                    <span className="text-[14px] font-bold">
                      {intakeEndDate ? intakeEndDate.substring(0, 10) : '날짜'}
                    </span>
                  </div>
                </div>
                <div
                  onClick={() => setTimePickerTarget('intakeEnd')}
                  className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-[#FF9F0A] hover:bg-[#2C2C2E]/50 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                >
                  <div className="flex items-center w-full justify-center z-10 text-zinc-100">
                    <span className="text-[14px] font-bold text-[#FF9F0A]">
                      {intakeEndDate ? intakeEndDate.substring(11, 16) : '시간'}
                    </span>
                  </div>
                </div>
              </div>
              <div>
                <span className="text-[13px] text-zinc-500 font-bold block mb-1">입국 터미널</span>
                <TerminalPicker
                  airportId={intakeAirportId}
                  value={arrivalTerminal}
                  onChange={setArrivalTerminal}
                  className="p-1 bg-neutral-950 rounded-xl border border-neutral-850"
                />
              </div>
            </div>

            <div className="col-span-2 pt-2 border-t border-neutral-850 mt-1">
              <label className="text-[13px] block mb-1 font-bold text-zinc-500">주차 유형 *</label>
              <div className="grid grid-cols-2 gap-2 p-1 bg-neutral-955 rounded-xl border border-neutral-850">
                <button
                  type="button"
                  onClick={() => setIsIndoor(true)}
                  disabled={!intakeParkingTypes.indoor}
                  className={cn(
                    'py-1.5 text-[12px] font-bold rounded-lg transition-all',
                    !intakeParkingTypes.indoor
                      ? 'text-zinc-700 cursor-not-allowed'
                      : isIndoor
                        ? 'bg-amber-500/95 text-neutral-950 shadow-sm cursor-pointer'
                        : 'text-zinc-500 hover:text-zinc-350 cursor-pointer'
                  )}
                  id="btn-parking-indoor"
                >
                  실내
                </button>
                <button
                  type="button"
                  onClick={() => setIsIndoor(false)}
                  disabled={!intakeParkingTypes.outdoor}
                  className={cn(
                    'py-1.5 text-[12px] font-bold rounded-lg transition-all',
                    !intakeParkingTypes.outdoor
                      ? 'text-zinc-700 cursor-not-allowed'
                      : !isIndoor
                        ? 'bg-amber-500/95 text-neutral-950 shadow-sm cursor-pointer'
                        : 'text-zinc-500 hover:text-zinc-350 cursor-pointer'
                  )}
                  id="btn-parking-outdoor"
                >
                  야외
                </button>
              </div>
              {(!intakeParkingTypes.indoor || !intakeParkingTypes.outdoor) && (
                <p className="mt-1 text-[13px] font-bold text-zinc-600">
                  이 업체는 {intakeParkingTypes.indoor ? '실내' : '야외'} 주차만 받습니다.
                </p>
              )}
            </div>

            <div className="col-span-2 pt-2 border-t border-neutral-850 space-y-3">
              <label className="text-[13px] block font-bold text-zinc-500">항공 · 여행</label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">출국 항공사</label>
                  <AirlinePicker
                    value={departureAirline}
                    onChange={setDepartureAirline}
                    tone="dark"
                  />
                </div>
                <div>
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">출국 편명</label>
                  <input
                    type="text"
                    value={departureFlight}
                    onChange={(e) => setDepartureFlight(e.target.value)}
                    placeholder="KE101"
                    className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 text-[13px] font-bold outline-none focus:border-amber-500 font-mono"
                  />
                </div>
                <div>
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">입국 항공사</label>
                  <AirlinePicker
                    value={arrivalAirline}
                    onChange={setArrivalAirline}
                    tone="dark"
                  />
                </div>
                <div>
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">입국 편명</label>
                  <input
                    type="text"
                    value={arrivalFlight}
                    onChange={(e) => setArrivalFlight(e.target.value)}
                    placeholder="KE102"
                    className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 text-[13px] font-bold outline-none focus:border-amber-500 font-mono"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">여행지</label>
                  <input
                    type="text"
                    value={destination}
                    onChange={(e) => setDestination(e.target.value)}
                    placeholder="오사카, 싱가포르"
                    className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 text-[13px] font-bold outline-none focus:border-amber-500"
                  />
                </div>
                <div className="col-span-2">
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">요청사항</label>
                  <input
                    type="text"
                    value={customerNotes}
                    onChange={(e) => setCustomerNotes(e.target.value)}
                    placeholder="고객 요청 메모"
                    className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 text-[13px] font-bold outline-none focus:border-amber-500"
                  />
                </div>
                <div>
                  <label className="text-[13px] text-zinc-500 font-bold block mb-1">예약 비밀번호</label>
                  <input
                    type="text"
                    value={reservationPassword}
                    onChange={(e) => setReservationPassword(e.target.value)}
                    placeholder="4자리 숫자"
                    maxLength={8}
                    className="w-full px-3 py-2 bg-neutral-950 border border-neutral-850 rounded-xl text-zinc-100 text-[13px] font-bold outline-none focus:border-amber-500 font-mono"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Real-time fare display statement */}
          {(selectedCompanyId || currentCompanyId) && (() => {
            const activeCompId = resolveRequiredCompanyId(selectedCompanyId, currentCompanyId);
            if (!activeCompId) return null;
            let partnerObj = companies.find(c => c.id === activeCompId);
            if (!partnerObj) {
              try {
                const savedString = window.localStorage.getItem('companies');
                if (savedString) {
                  const parsed = JSON.parse(savedString);
                  if (Array.isArray(parsed)) {
                    partnerObj = parsed.find(c => c.id === activeCompId);
                  }
                }
              } catch (_) {}
            }

            let partner: any = mergePartnerPricing({
              id: activeCompId,
              name: formatPartnerDisplayName(companyInfo.name, activeCompId) || activeCompId,
              isOpen: true,
              outdoorExtraPrice: 5000,
              outdoorBasePrice: 10000,
              indoorExtraPrice: 10000,
              indoorBasePrice: 20000,
              base_price: 10000,
              extra_day_price: 5000,
              base_days: 1,
              outdoorBaseDays: 1,
              indoorBaseDays: 1,
              surchargeStartTime: '20:00',
              surchargeEndTime: '04:00',
              surchargePrice: 10000,
              t2Surcharge: 0,
              peakStartTime: '',
              peakEndTime: '',
              peakSurcharge: 0,
              ...(partnerObj || {})
            }, activeCompId);

            if (companyInfo && companyInfo.id === activeCompId) {
              const ci = companyInfo as any;
              if (ci.surchargePrice !== undefined) partner.surchargePrice = Number(ci.surchargePrice) ?? partner.surchargePrice;
              if (ci.surchargeStartTime) partner.surchargeStartTime = ci.surchargeStartTime;
              if (ci.surchargeEndTime) partner.surchargeEndTime = ci.surchargeEndTime;
              if (ci.indoorBasePrice !== undefined) partner.indoorBasePrice = Number(ci.indoorBasePrice) ?? partner.indoorBasePrice;
              if (ci.indoorBaseDays !== undefined) partner.indoorBaseDays = Number(ci.indoorBaseDays) ?? partner.indoorBaseDays;
              if (ci.indoorExtraPrice !== undefined) partner.indoorExtraPrice = Number(ci.indoorExtraPrice) ?? partner.indoorExtraPrice;
              if (ci.outdoorBasePrice !== undefined) partner.outdoorBasePrice = Number(ci.outdoorBasePrice) ?? partner.outdoorBasePrice;
              if (ci.outdoorBaseDays !== undefined) partner.outdoorBaseDays = Number(ci.outdoorBaseDays) ?? partner.outdoorBaseDays;
              if (ci.outdoorExtraPrice !== undefined) partner.outdoorExtraPrice = Number(ci.outdoorExtraPrice) ?? partner.outdoorExtraPrice;
              partner = mergePartnerPricing(partner, activeCompId);
            }
            
            const diffDays = getParkingDayCount(intakeStartDate, intakeEndDate);

            const isT2 = companyRouteNeedsTerminalSurcharge(partner, departureTerminal, arrivalTerminal);
            const baseDays = isIndoor ? (Number(partner.indoorBaseDays) || 1) : (Number(partner.outdoorBaseDays) || 1);
            const basePrice = isIndoor ? (Number(partner.indoorBasePrice) ?? 20000) : (Number(partner.outdoorBasePrice) ?? 10000);
            const extraPrice = isIndoor ? (Number(partner.indoorExtraPrice) ?? 10000) : (Number(partner.outdoorExtraPrice) ?? 5000);

            const t2Charge = isT2 ? (Number(partner.t2Surcharge) || 0) : 0;
            const finalTotalPrice = getCalculatePrice(partner, intakeStartDate, intakeEndDate, isIndoor, isT2);

            return (
              <div className="col-span-2 p-4 bg-[#141416] border border-neutral-850 rounded-2xl space-y-2 text-[13px] text-zinc-350 font-sans">
                <div className="flex items-center justify-between border-b border-neutral-850 pb-2">
                  <span className="font-black text-amber-500 text-[13px] tracking-tight">요금</span>
                  <span className="text-[13px] text-zinc-500 font-mono">{diffDays}일</span>
                </div>
                <div className="space-y-1 text-[13px]">
                  <div className="flex justify-between font-bold">
                    <span>선택 공간 ({isIndoor ? '실내' : '야외'} 주차)</span>
                    <span className="text-zinc-200 font-mono">{basePrice.toLocaleString()}원 (기본 {baseDays}일)</span>
                  </div>
                  {diffDays > baseDays && (
                    <div className="flex justify-between font-bold">
                      <span>초과일수 추가금 (+{diffDays - baseDays}일)</span>
                      <span className="text-zinc-200 font-mono">{((diffDays - baseDays) * extraPrice).toLocaleString()}원</span>
                    </div>
                  )}
                  {(() => {
                    const surPrice = Number(partner.surchargePrice) || 0;
                    const surStart = partner.surchargeStartTime || '19:00';
                    const surEnd = partner.surchargeEndTime || '05:00';
                    
                    const isStartNight = checkIsNightSurcharge(intakeStartDate, surStart, surEnd);
                    const isEndNight = checkIsNightSurcharge(intakeEndDate, surStart, surEnd);
                    
                    let totalSurcharge = 0;
                    const details: string[] = [];
                    if (isStartNight) {
                      totalSurcharge += surPrice;
                      details.push(`입차 할증 +${surPrice.toLocaleString()}원`);
                    }
                    if (isEndNight) {
                      totalSurcharge += surPrice;
                      details.push(`출차 할증 +${surPrice.toLocaleString()}원`);
                    }
                    
                    return (
                      <div className="flex justify-between items-center text-[13px] font-bold">
                        <div className="flex flex-col">
                          <span>야간/새벽 할증 추가금 {details.length > 0 && <span className="text-[13px] text-zinc-500 font-normal">({details.join(', ')})</span>}</span>
                        </div>
                        <span className={cn("font-mono", totalSurcharge > 0 ? "text-amber-500 font-black" : "text-zinc-500")}>
                          {totalSurcharge > 0 ? `+${totalSurcharge.toLocaleString()}원` : '0원'}
                        </span>
                      </div>
                    );
                  })()}
                  <div className="flex justify-between font-semibold">
                    <span>
                      {(() => {
                        const aid = resolveCompanyAirportId(partner);
                        const code = getAirport(aid).surchargeTerminalCodes[0];
                        return code
                          ? `${terminalLabel(aid, code)} 이동 추가요금`
                          : '터미널 이동 추가요금';
                      })()}
                    </span>
                    <span className={cn("font-mono", isT2 ? "text-amber-400" : "text-zinc-500")}>
                      {isT2 ? `+${t2Charge.toLocaleString()}원` : '0원'}
                    </span>
                  </div>
                </div>
                <div className="flex justify-between items-center pt-2 border-t border-dashed border-neutral-800 text-[15px] mt-1 gap-2">
                  <span className="font-extrabold text-white">합계</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={1000}
                      value={intakePriceManual ? intakeTotalPrice : finalTotalPrice}
                      onChange={(e) => {
                        setIntakePriceManual(true);
                        setIntakeTotalPrice(Number(e.target.value) || 0);
                      }}
                      className="w-[7.5rem] bg-[#1C1C1E] border border-neutral-700 rounded-lg px-2 py-1 text-right text-[15px] font-black font-mono text-amber-500 focus:outline-none focus:border-amber-500/50"
                      aria-label="합계 요금"
                    />
                    <span className="font-black text-amber-500 text-[14px]">원</span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Submit Action */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={isSubmittingBooking}
              className="w-full py-3.5 bg-amber-500 text-neutral-950 hover:bg-amber-400 rounded-2xl text-[13px] font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isSubmittingBooking ? <RefreshCw className="animate-spin" size={14} /> : <CheckCircle2 size={14} />}
              <span>예약 접수</span>
            </button>
          </div>
        </form>
      )}

      {/* Date and Time Picker Modals inside local state */}
      {datePickerTarget && (
        <CustomDatePickerModal
          isOpen={!!datePickerTarget}
          onClose={() => setDatePickerTarget(null)}
          initialValue={getDatePickerValue()}
          onSelect={handleDatePickerSelect}
          title={
            datePickerTarget === 'intakeStart'
              ? '입고 날짜 선택'
              : datePickerTarget === 'intakeEnd'
              ? '반납 날짜 선택'
              : datePickerTarget === 'editSearchedDeparture'
              ? '입고(출발) 날짜 수정'
              : datePickerTarget === 'editSearchedArrival'
              ? '반납(도착) 날짜 수정'
              : '날짜 선택'
          }
          blockedDates={
            datePickerTarget === 'intakeStart' || datePickerTarget === 'editSearchedDeparture'
              ? getActiveBlockedDates()
              : []
          }
        />
      )}

      {timePickerTarget && (
        <TimePickerModal
          isOpen={!!timePickerTarget}
          onClose={() => setTimePickerTarget(null)}
          initialValue={getTimePickerValue()}
          onSelect={handleTimePickerSelect}
          title={
            timePickerTarget === 'intakeStart'
              ? '입고 시각 설정'
              : timePickerTarget === 'intakeEnd'
              ? '출고 시각 설정'
              : timePickerTarget === 'editDeparture'
              ? '입고 시간 수정'
              : timePickerTarget === 'editArrival'
              ? '출고 시간 수정'
              : '시간 정밀 세팅'
          }
        />
      )}

      {/* SEARCHED RESERVATION EDIT MODAL (DRIVER DRIVEN) */}
      {editingSearchedRes && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 z-[150]">
          <div 
            onClick={() => setEditingSearchedRes(null)}
            className="absolute inset-x-0 inset-y-0 bg-neutral-950/80 backdrop-blur-xs cursor-pointer"
          />
          <div className="relative bg-neutral-900 border border-neutral-800 w-full max-w-md rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="p-4 border-b border-neutral-800 flex items-center justify-between bg-neutral-900/50">
              <div className="flex items-center gap-2">
                <Settings className="text-amber-500" size={16} />
                <span className="text-[13px] font-black text-white">현장/전화 수납 정보 수정</span>
              </div>
              <button 
                onClick={() => setEditingSearchedRes(null)}
                className="p-1 px-2.5 bg-neutral-950 hover:bg-zinc-800 text-zinc-500 rounded-lg text-[13px] font-black cursor-pointer"
              >
                닫기
              </button>
            </div>

            <div className="overflow-y-auto p-5 flex-1 space-y-4 text-[13px] font-sans">
              <div className="p-3 bg-neutral-950 border border-neutral-850/60 rounded-2xl flex items-center justify-between font-sans">
                <div>
                  <span className="text-[13px] text-zinc-500 block">{displayBookingNo(editingSearchedRes) ? '예약번호' : '고객 고유 예약 코드'}</span>
                  <span className="text-[13px] font-black text-white font-mono">{displayBookingNo(editingSearchedRes) || editingSearchedRes.receiptCode || editingSearchedRes.id}</span>
                  {(() => {
                    const source = resolveBookingSourceFromReservation(editingSearchedRes);
                    if (source !== 'airpick-b2c') return null;
                    return (
                      <span
                        className={cn(
                          'mt-1 inline-block text-[12px] font-black border px-2 py-0.5 rounded-md',
                          bookingSourceBadgeClass(source)
                        )}
                      >
                        {bookingSourceLabel(source)} 예약
                      </span>
                    );
                  })()}
                </div>
                <span className="text-[12px] text-zinc-400 bg-neutral-900 px-2.5 py-1 rounded-lg border border-neutral-800 font-bold">
                  {editingSearchedRes.companyName}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 font-sans">
                <div>
                  <label className="text-[13px] font-bold text-zinc-500 block mb-1">인계 고객명</label>
                  <input 
                    type="text" 
                    value={editSearchedUserName}
                    onChange={e => setEditSearchedUserName(e.target.value)}
                    className="w-full px-3 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 font-bold focus:border-amber-500 outline-none"
                  />
                </div>
                <div>
                  <label className="text-[13px] font-bold text-zinc-500 block mb-1">고객 연락처</label>
                  <input 
                    type="text" 
                    value={editSearchedPhone}
                    onChange={(e) => setEditSearchedPhone(formatPhoneInput(e.target.value))}
                    inputMode="tel"
                    className="w-full px-3 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 font-bold focus:border-amber-500 outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 font-sans">
                <div>
                  <label className="text-[13px] font-bold text-zinc-500 block mb-1">차량 번호</label>
                  <input 
                    type="text" 
                    value={editSearchedCarNumber}
                    onChange={e => setEditSearchedCarNumber(e.target.value)}
                    className="w-full px-3 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 font-bold focus:border-amber-500 outline-none"
                  />
                </div>
                <div>
                  <label className="text-[13px] font-bold text-zinc-500 block mb-1">차량 모델</label>
                  <input 
                    type="text" 
                    value={editSearchedCarModel}
                    onChange={e => setEditSearchedCarModel(e.target.value)}
                    className="w-full px-3 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 font-bold focus:border-amber-500 outline-none"
                  />
                </div>
              </div>

              <div className="space-y-1.5 p-3.5 bg-[#141416] border border-neutral-850 rounded-2xl font-sans">
                <span className="text-[13px] font-black text-amber-500 block">입/출항 여정 동선 지정</span>
                <div className="grid grid-cols-2 gap-2 text-[13px] pt-1">
                  <div>
                    <span className="text-[13px] text-zinc-500 block mb-1 font-bold">입고일 (출발일)</span>
                    <div 
                      onClick={() => setDatePickerTarget('editSearchedDeparture')}
                      className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-neutral-700 hover:bg-neutral-900 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                    >
                      <div className="flex items-center w-full justify-center pointer-events-none z-10 text-zinc-100">
                        <span className="text-[14px] font-bold">
                          {editSearchedDepartureDate || '날짜 선택'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <span className="text-[13px] text-zinc-500 block mb-1 font-bold">입고 시각</span>
                    <div 
                      onClick={() => setTimePickerTarget('editDeparture')}
                      className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-[#FF9F0A] hover:bg-[#2C2C2E]/50 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                    >
                      <div className="flex items-center w-full justify-center z-10 text-zinc-100">
                        <span className="text-[14px] font-bold text-[#FF9F0A]">
                          {editSearchedDepartureTime || '시간 선택'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex gap-2.5 pt-1 text-[13px]">
                  <span className="text-zinc-500 font-bold my-auto">입고 터미널:</span>
                  <TerminalPicker
                    airportId={resolveCompanyAirportId(
                      companies.find((c) => c.id === editingSearchedRes.companyId) || {
                        airport: editingSearchedRes.airport,
                      }
                    )}
                    value={editSearchedDepartureTerminal}
                    onChange={setEditSearchedDepartureTerminal}
                    variant="zinc"
                    size="sm"
                  />
                </div>
              </div>

              <div className="space-y-1.5 p-3.5 bg-[#141416] border border-neutral-850 rounded-2xl font-sans">
                <span className="text-[13px] font-black text-emerald-500 block">고객 반납일</span>
                <div className="grid grid-cols-2 gap-2 text-[13px] pt-1">
                  <div>
                    <span className="text-[13px] text-zinc-500 block mb-1 font-bold">출고일 (반납일)</span>
                    <div 
                      onClick={() => setDatePickerTarget('editSearchedArrival')}
                      className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-neutral-700 hover:bg-neutral-900 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                    >
                      <div className="flex items-center w-full justify-center pointer-events-none z-10 text-zinc-100">
                        <span className="text-[14px] font-bold">
                          {editSearchedArrivalDate || '날짜 선택'}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div>
                    <span className="text-[13px] text-zinc-500 block mb-1 font-bold">출고 시각</span>
                    <div 
                      onClick={() => setTimePickerTarget('editArrival')}
                      className="relative flex items-center bg-[#1C1C1E] border border-neutral-850 hover:border-[#FF9F0A] hover:bg-[#2C2C2E]/50 active:scale-[0.98] rounded-xl px-2.5 h-[42px] transition-all duration-100 cursor-pointer select-none overflow-hidden"
                    >
                      <div className="flex items-center w-full justify-center z-10 text-zinc-100">
                        <span className="text-[14px] font-bold text-[#FF9F0A]">
                          {editSearchedArrivalTime || '시간 선택'}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex gap-2.5 pt-1 text-[13px]">
                  <span className="text-zinc-500 font-bold my-auto">반납 터미널:</span>
                  <TerminalPicker
                    airportId={resolveCompanyAirportId(
                      companies.find((c) => c.id === editingSearchedRes.companyId) || {
                        airport: editingSearchedRes.airport,
                      }
                    )}
                    value={editSearchedArrivalTerminal}
                    onChange={setEditSearchedArrivalTerminal}
                    variant="zinc"
                    size="sm"
                  />
                </div>
              </div>

              <div className="space-y-3 p-3.5 bg-[#141416] border border-neutral-850 rounded-2xl font-sans">
                <span className="text-[13px] font-black text-amber-500 block">항공편 · 여행 정보</span>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">출국 항공사</label>
                    <AirlinePicker
                      value={editSearchedDepartureAirline}
                      onChange={setEditSearchedDepartureAirline}
                      tone="dark"
                    />
                  </div>
                  <div>
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">출국 편명</label>
                    <input type="text" value={editSearchedDepartureFlight} onChange={(e) => setEditSearchedDepartureFlight(e.target.value)} className="w-full px-2 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 text-[13px] font-bold outline-none focus:border-amber-500 font-mono" />
                  </div>
                  <div>
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">입국 항공사</label>
                    <AirlinePicker
                      value={editSearchedArrivalAirline}
                      onChange={setEditSearchedArrivalAirline}
                      tone="dark"
                    />
                  </div>
                  <div>
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">입국 편명</label>
                    <input type="text" value={editSearchedArrivalFlight} onChange={(e) => setEditSearchedArrivalFlight(e.target.value)} className="w-full px-2 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 text-[13px] font-bold outline-none focus:border-amber-500 font-mono" />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">여행지</label>
                    <input type="text" value={editSearchedDestination} onChange={(e) => setEditSearchedDestination(e.target.value)} className="w-full px-2 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 text-[13px] font-bold outline-none focus:border-amber-500" />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">고객 요청사항</label>
                    <input type="text" value={editSearchedCustomerNotes} onChange={(e) => setEditSearchedCustomerNotes(e.target.value)} className="w-full px-2 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 text-[13px] font-bold outline-none focus:border-amber-500" />
                  </div>
                  {!isExternalCustomerBooking(editingSearchedRes) && (
                  <div>
                    <label className="text-[13px] text-zinc-500 font-bold block mb-1">예약 비밀번호</label>
                    <input type="text" value={editSearchedReservationPassword} onChange={(e) => setEditSearchedReservationPassword(e.target.value)} className="w-full px-2 py-2 bg-neutral-955 border border-neutral-800 rounded-xl text-zinc-200 text-[13px] font-bold outline-none focus:border-amber-500 font-mono" />
                  </div>
                  )}
                </div>
              </div>

              <div className="col-span-2 font-sans">
                <label className="text-[13px] font-bold text-zinc-500 block mb-1">주차 보관 구역</label>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setEditSearchedIsIndoor(true)}
                    disabled={!editParkingTypes.indoor}
                    className={cn(
                      "py-2.5 rounded-xl border font-black flex items-center justify-center gap-1.5 transition-all text-[13px]",
                      !editParkingTypes.indoor
                        ? "bg-neutral-955 border-neutral-850 text-zinc-700 cursor-not-allowed"
                        : editSearchedIsIndoor
                          ? "bg-purple-650/15 border-[#A855F7] text-purple-400 font-extrabold cursor-pointer"
                          : "bg-neutral-955 border-neutral-850 hover:border-neutral-800 text-zinc-400 cursor-pointer"
                    )}
                  >
                    <span>실내 주차 보관 권장</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditSearchedIsIndoor(false)}
                    disabled={!editParkingTypes.outdoor}
                    className={cn(
                      "py-2.5 rounded-xl border font-black flex items-center justify-center gap-1.5 transition-all text-[13px]",
                      !editParkingTypes.outdoor
                        ? "bg-neutral-955 border-neutral-850 text-zinc-700 cursor-not-allowed"
                        : !editSearchedIsIndoor
                          ? "bg-[#22C55E]/10 border-[#22C55E] text-[#22C55E] font-extrabold cursor-pointer"
                          : "bg-neutral-955 border-neutral-850 hover:border-neutral-800 text-zinc-400 cursor-pointer"
                    )}
                  >
                    <span>야외 안전 주차 권장</span>
                  </button>
                </div>
              </div>

              {(() => {
                const editComp =
                  companies.find((c) => c.id === editingSearchedRes.companyId) || null;
                const autoEditPrice = getCalculatePrice(
                  mergePartnerPricing(
                    {
                      id: editingSearchedRes.companyId,
                      name: editingSearchedRes.companyName || '',
                      ...(editComp || {}),
                    } as Company,
                    editingSearchedRes.companyId
                  ),
                  `${editSearchedDepartureDate}T${editSearchedDepartureTime}`,
                  `${editSearchedArrivalDate}T${editSearchedArrivalTime}`,
                  editSearchedIsIndoor,
                  companyRouteNeedsTerminalSurcharge(
                    editComp,
                    editSearchedDepartureTerminal,
                    editSearchedArrivalTerminal
                  )
                );
                const shown = editSearchedPriceManual ? editSearchedTotalPrice : autoEditPrice;
                return (
                  <div className="col-span-2 flex items-center justify-between gap-2 p-3 rounded-xl border border-neutral-800 bg-[#141416]">
                    <span className="text-[13px] font-black text-amber-500">주차 요금</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        step={1000}
                        value={shown}
                        onChange={(e) => {
                          setEditSearchedPriceManual(true);
                          setEditSearchedTotalPrice(Number(e.target.value) || 0);
                        }}
                        className="w-[7.5rem] bg-[#1C1C1E] border border-neutral-700 rounded-lg px-2 py-1.5 text-right text-sm font-black font-mono text-amber-400 focus:outline-none focus:border-amber-500/50"
                      />
                      <span className="text-[13px] font-bold text-zinc-500">원</span>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Action operations */}
            <div className="p-4 border-t border-neutral-800 flex gap-2 bg-neutral-900/60 shadow-lg">
              <button 
                type="button"
                onClick={() => setEditingSearchedRes(null)}
                className="px-4 py-3 bg-[#1C1C1E] border border-neutral-800 hover:bg-neutral-800 text-zinc-400 rounded-xl text-[13px] font-bold transition-all cursor-pointer"
              >
                변경 취소
              </button>
              <button 
                type="button"
                onClick={handleSaveSearchedResEdit}
                className="flex-1 py-3 bg-amber-500 hover:bg-amber-450 text-neutral-950 rounded-xl text-[13px] font-black shadow-lg shadow-amber-500/10 transition-all flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 size={13} />
                정보 수정 완료 및 갱신
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
