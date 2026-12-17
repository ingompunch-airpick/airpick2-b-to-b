import React, { useEffect, useMemo, useState } from 'react';
import { companyDefaultHandoff } from '../utils/handoffPlaces';
import { auth } from '../firebase';
import type { Company, Reservation } from '../types';
import { fetchCompanyById } from '../lib/receiptFirestore';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { createReservationId, persistReservation, phoneForSave } from '../lib/reservationFirestore';
import {
  HomepagePriceChangedError,
  HomepageSoldOutError,
  submitHomepageThroughWindow,
  type HomepageWindowResult,
} from '../lib/homepageReservationWindow';
import { ensureFirestoreAuth } from '../lib/firebaseAuth';
import { RESERVATION_CREATED_BY } from '../utils/bookingSource';
import { formatPartnerDisplayName } from '../utils/companyDisplay';
import { companyParkingTypeAvailability } from '../utils/companyProfile';
import { isParkingSideClosed, parkingSideClosedLabel } from '../utils/parkingSide';
import AirlinePicker from '../components/AirlinePicker';
import { matchAirlineName } from '../utils/flightFields';
import HomepageDateTimeField from '../components/HomepageDateTimeField';
import { BOOKING_CLOSED_MESSAGE } from '../utils/bookingClosedMessage';
import { checkHomepageBookingPolicy } from '../utils/homepageBookingPolicy';
import {
  loadCompanyGtm,
  pushHomepageReservationComplete,
} from '../utils/homepageGtm';
import { ensureAirpickGa4, trackPurchaseOnce } from '../utils/ga4Purchase';
import {
  isHourlyCapActive,
} from '../utils/hourlyCapacity';
import { assertHourlyCapacityAvailable, checkHourlyCapacityForBooking } from '../lib/hourlyCapacityFirestore';
import type { HourlyCapacityResult } from '../utils/hourlyCapacity';
import { isParkingCapActive } from '../utils/parkingCapacity';
import {
  assertParkingCapacityAvailable,
  checkParkingCapacityForBooking,
} from '../lib/parkingCapacityFirestore';
import type { ParkingCapacityResult } from '../utils/parkingCapacity';
import { isDailyIntakeCapActive } from '../utils/dailyIntakeCapacity';
import {
  assertDailyIntakeAvailable,
  checkDailyIntakeForBooking,
} from '../lib/dailyIntakeCapacityFirestore';
import type { DailyIntakeResult } from '../utils/dailyIntakeCapacity';
import { findScheduleBlock } from '../utils/scheduleBlock';
import { getKSTDateOnlyString, getKSTDateTimeLocalString } from '../utils/kstDate';
import { getCalculatePrice, mergePartnerPricing, companyRouteNeedsTerminalSurcharge } from '../utils/pricing';
import {
  getDefaultTerminal,
  resolveCompanyAirportId,
} from '../utils/airport';
import TerminalPicker from '../components/TerminalPicker';
import { flightNumberHint, icnTerminalHintForAirline, suggestedIcnTerminalForAirline } from '../utils/icnAirlineHints';
import { buildReceiptUrl } from '../utils/receipt';
import { createReceiptToken } from '../utils/receiptToken';
import {
  applyTimeToDateTimeLocal,
  fetchIcnArrival,
  normalizeArrivalFlightId,
  toFlightDateYmd,
} from '../lib/icnArrival';
import { parseAidFromSearch, parseAcquisitionIntentFromSearch } from '../utils/acquisition';
import {
  createAcquisitionClickClient,
  markAcquisitionConverted,
  markAcquisitionLanded,
  validateAcquisitionForBooking,
} from '../lib/acquisitionFirestore';
import {
  captureHomepageFirstTouch,
  homepageFirstTouchFields,
} from '../utils/homepageFirstTouch';
import { recordHomepageBookingPageView } from '../lib/partnerHomepageVisit';
import { cameFromHomepage, companyHomepageUrl } from '../utils/companyHomepageUrl';
import { isLikelyCarNumber } from '../utils/carNumberFormat';
import { formatPhoneInput, isValidMobilePhone } from '../utils/phone';

type Terminal = string;

/** 남은 자리가 3대 이하면 그 숫자만. 더 남으면 적지 않는다. */
function scarceRemainingLabel(remaining: number): string | null {
  if (!Number.isFinite(remaining) || remaining > 3) return null;
  return `남은 ${Math.max(0, Math.floor(remaining))}대`;
}

function capacityNote(
  hints: Array<{ ok?: boolean; remaining?: number; message?: string } | null | undefined>
): { text: string; error: boolean } | null {
  const present = hints.filter((hint): hint is NonNullable<typeof hint> => Boolean(hint));
  if (!present.length) return null;
  const failed = present.find((hint) => hint.ok === false);
  if (failed) {
    const text = (failed.message || '').trim();
    return text ? { text, error: true } : null;
  }
  const remainings = present
    .filter((hint) => hint.ok === true && typeof hint.remaining === 'number')
    .map((hint) => hint.remaining as number);
  if (!remainings.length) return null;
  const text = scarceRemainingLabel(Math.min(...remainings));
  return text ? { text, error: false } : null;
}


function splitLocal(value: string): { date: string; time: string } {
  const [date = '', time = ''] = value.split('T');
  return { date, time: time.slice(0, 5) };
}

function formatLocalDisplay(value: string): string {
  const { date, time } = splitLocal(value);
  if (!date) return '-';
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
  const datePart = m
    ? `${m[1]}. ${Number(m[2])}. ${Number(m[3])}.`
    : date;
  if (!time) return datePart;
  const [hhRaw, mm = '00'] = time.split(':');
  const hh = Number(hhRaw);
  if (!Number.isFinite(hh)) return `${datePart} ${time}`;
  if (hh < 6) return `${datePart} ${String(hh).padStart(2, '0')}:${mm}`;
  const period = hh < 12 ? '오전' : '오후';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${datePart} ${period} ${h12}:${mm}`;
}

function terminalDisplay(raw: string): string {
  const t = raw.trim().toUpperCase();
  if (t === 'T1') return 'T1 (제1여객터미널)';
  if (t === 'T2') return 'T2 (제2여객터미널)';
  return raw.trim() || '-';
}

/**
 * 예약 완료 화면을 잠깐 기억해 둔다 — 접수증을 보고 뒤로 오거나 새로고침해도
 * 빈 예약 폼이 다시 나와 「접수가 안 됐나?」 하고 또 예약하는 일을 막는다.
 */
const DONE_TTL_MS = 6 * 60 * 60 * 1000;

type DoneSnapshot = {
  id: string;
  /** 창구로 받은 예약번호(HP-월일-4자리). 예전 길로 저장되면 없다 */
  bookingNo?: string;
  receiptUrl: string;
  value: number;
  depLocal: string;
  arrLocal: string;
  departureTerminal: string;
  arrivalTerminal: string;
  carNumber: string;
  isIndoor: boolean;
  phone: string;
  savedAt: number;
};

function doneKey(companyId: string): string {
  return `airpick.h.done.${companyId}`;
}

function readDoneSnapshot(companyId: string): DoneSnapshot | null {
  try {
    const raw = sessionStorage.getItem(doneKey(companyId));
    if (!raw) return null;
    const snap = JSON.parse(raw) as DoneSnapshot;
    if (!snap?.id || Date.now() - Number(snap.savedAt || 0) > DONE_TTL_MS) {
      sessionStorage.removeItem(doneKey(companyId));
      return null;
    }
    return snap;
  } catch {
    return null;
  }
}

function saveDoneSnapshot(companyId: string, snap: DoneSnapshot): void {
  try {
    sessionStorage.setItem(doneKey(companyId), JSON.stringify(snap));
  } catch {
    /* 저장 못 해도 완료 화면은 보인다 */
  }
}

function clearDoneSnapshot(companyId: string): void {
  try {
    sessionStorage.removeItem(doneKey(companyId));
  } catch {
    /* 무시 */
  }
}

/** 업체 홈 등 다른 페이지에서 들어왔으면 그 주소 (돌아가기 버튼용). 첫 진입 때 한 번 기억 */
function readEntryReferrer(companyId: string): string | null {
  const key = `airpick.h.ref.${companyId}`;
  try {
    const ref = document.referrer;
    if (ref) {
      const u = new URL(ref);
      const sameBookingPage = u.origin === window.location.origin && u.pathname === window.location.pathname;
      if (!sameBookingPage) {
        sessionStorage.setItem(key, ref);
        return ref;
      }
    }
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * 업체 홈 요금 계산기에서 넘긴 일정 (?dep=YYYY-MM-DDTHH:mm&arr=…&t=T1|T2&lot=indoor|outdoor, 점검 홈-14).
 * 이미 지난 시각이거나 순서가 맞지 않으면 쓰지 않는다 — 예약 화면 기본값으로 연다.
 */
export function readTripFromSearch(
  search: string,
  nowLocal: string
): { depLocal: string; arrLocal: string; terminal: Terminal; isIndoor: boolean | null } | null {
  try {
    const params = new URLSearchParams(search);
    const dep = params.get('dep') || '';
    const arr = params.get('arr') || '';
    const re = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
    if (!re.test(dep) || !re.test(arr) || dep < nowLocal || arr <= dep) return null;
    const t = params.get('t');
    const lot = params.get('lot');
    return {
      depLocal: dep,
      arrLocal: arr,
      terminal: t === 'T1' || t === 'T2' ? t : '',
      isIndoor: lot === 'indoor' ? true : lot === 'outdoor' ? false : null,
    };
  } catch {
    return null;
  }
}

interface HomepageBookingPageProps {
  companyId: string;
}

export default function HomepageBookingPage({ companyId }: HomepageBookingPageProps) {
  const [restored] = useState(() => readDoneSnapshot(companyId));
  const [entryReferrer] = useState(() => readEntryReferrer(companyId));
  const [company, setCompany] = useState<Company | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** 「업체 홈으로」 — 직전 페이지가 아니라 업체 홈페이지 주소 (점검 홈-9). 모르면 버튼을 숨긴다 */
  const homepageUrl = companyHomepageUrl(company);

  // 업체 홈 계산기에서 넘긴 일정 — 완료 화면을 되살리는 경우가 아니면 이것으로 시작한다 (점검 홈-14)
  const [trip] = useState(() =>
    restored ? null : readTripFromSearch(window.location.search, getKSTDateTimeLocalString(0))
  );
  const [depLocal, setDepLocal] = useState(() => restored?.depLocal || trip?.depLocal || getKSTDateTimeLocalString(0));
  const [arrLocal, setArrLocal] = useState(() =>
    restored?.arrLocal || trip?.arrLocal || getKSTDateTimeLocalString(3 * 24 * 60 * 60 * 1000)
  );
  const [departureTerminal, setDepartureTerminal] = useState<Terminal>(
    () => restored?.departureTerminal || trip?.terminal || ''
  );
  const [arrivalTerminal, setArrivalTerminal] = useState<Terminal>(
    () => restored?.arrivalTerminal || trip?.terminal || ''
  );
  const [isIndoor, setIsIndoor] = useState(() => restored?.isIndoor ?? trip?.isIndoor ?? true);

  const [userName, setUserName] = useState('');
  const [phone, setPhone] = useState(() => restored?.phone || '');
  const [carModel, setCarModel] = useState('');
  const [carNumber, setCarNumber] = useState(() => restored?.carNumber || '');
  const [departureAirline, setDepartureAirline] = useState('');
  const [departureFlight, setDepartureFlight] = useState('');
  const [arrivalAirline, setArrivalAirline] = useState('');
  const [arrivalFlight, setArrivalFlight] = useState('');
  const [destination, setDestination] = useState('');
  const [customerNotes, setCustomerNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    id: string;
    bookingNo?: string;
    receiptUrl: string;
    value: number;
  } | null>(() =>
    restored
      ? { id: restored.id, bookingNo: restored.bookingNo, receiptUrl: restored.receiptUrl, value: restored.value }
      : null
  );
  /** 서버가 알려 준 금액 — 화면 계산과 다르면 이 금액을 보여 주고, 손님이 한 번 더 누르면 이 금액으로 접수 */
  const [confirmedPrice, setConfirmedPrice] = useState<number | null>(null);
  const [hourlyHint, setHourlyHint] = useState<HourlyCapacityResult | null>(null);
  const [dailyHint, setDailyHint] = useState<DailyIntakeResult | null>(null);
  const [parkingHint, setParkingHint] = useState<ParkingCapacityResult | null>(null);
  const [arrivalFlightHint, setArrivalFlightHint] = useState<string | null>(null);
  const [arrivalFlightLooking, setArrivalFlightLooking] = useState(false);
  const [acquisitionAid, setAcquisitionAid] = useState<string | null>(() =>
    parseAidFromSearch(typeof window !== 'undefined' ? window.location.search : '')
  );

  useEffect(() => {
    if (!companyId) return;
    // 최초 유입 30일 저장 + 방문 집계(via=ph 는 업체 홈에서 이미 셈)
    captureHomepageFirstTouch(companyId, window.location.pathname, window.location.search);
    void recordHomepageBookingPageView(
      companyId,
      window.location.pathname,
      window.location.search
    );

    let cancelled = false;
    (async () => {
      try {
        await ensureFirestoreAuth();
        let aid = acquisitionAid;

        if (!aid) {
          const intent = parseAcquisitionIntentFromSearch(window.location.search);
          if (!intent) return;
          // 파트너 홈 전달(via=ph)은 aid 없이 firstTouch 만으로 예약에 붙인다
          const params = new URLSearchParams(window.location.search);
          if (params.get('via') === 'ph') return;
          const created = await createAcquisitionClickClient({
            companyId,
            source: intent.source,
            medium: intent.medium,
            campaign: intent.campaignRaw || undefined,
          });
          if (cancelled || !created) return;
          aid = created.clickId;
          setAcquisitionAid(aid);
          const next = `/h/${encodeURIComponent(companyId)}?aid=${encodeURIComponent(aid)}`;
          window.history.replaceState({}, '', next);
        }

        const validated = await validateAcquisitionForBooking(aid, companyId);
        if (cancelled || !validated) return;
        await markAcquisitionLanded(aid);
      } catch {
        // 유입 표시 실패해도 예약은 가능
      }
    })();
    return () => {
      cancelled = true;
    };
    // 최초 진입·companyId 만 — aid state 갱신으로 재실행하지 않음
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        await ensureFirestoreAuth();
        const data = await fetchCompanyById(companyId);
        if (cancelled) return;
        if (!data) {
          setLoadError('업체를 찾을 수 없습니다. 예약 링크를 다시 확인해 주세요.');
          setCompany(null);
          return;
        }
        setCompany(data);
        if (!restored) {
          const airportId = resolveCompanyAirportId(data);
          const def = getDefaultTerminal(airportId);
          setDepartureTerminal(def);
          setArrivalTerminal(def);
          setIsIndoor(companyParkingTypeAvailability(data).indoor);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : '업체 정보를 불러오지 못했습니다.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  // 에어픽 공통 GA4 (G-258) — /h/ 전 페이지. 이미 있으면 중복 로드 안 함
  useEffect(() => {
    ensureAirpickGa4();
  }, []);

  // 업체별 GTM — gtmId 있을 때만 head에 로드
  useEffect(() => {
    if (!company?.gtmId) return;
    loadCompanyGtm(company.gtmId);
  }, [company?.gtmId]);

  // 예약 성공·완료 화면 표시 시 전환 이벤트 1회
  useEffect(() => {
    if (!done || !company) return;
    pushHomepageReservationComplete({
      vendor: company.id,
      value: done.value,
      transactionId: done.id,
    });
  }, [done, company]);

  const arrivalDateKey = arrLocal.slice(0, 10);

  // 입국 편명 → 공항 예정 도착 시각으로 출고일시·터미널 자동 채움 (오늘~+6일)
  useEffect(() => {
    const flightId = normalizeArrivalFlightId(arrivalFlight);
    const dateYmd = toFlightDateYmd(arrivalDateKey);
    if (flightId.length < 3 || dateYmd.length !== 8) {
      setArrivalFlightHint(null);
      setArrivalFlightLooking(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setArrivalFlightLooking(true);
      void fetchIcnArrival(flightId, dateYmd).then((res) => {
        if (cancelled) return;
        setArrivalFlightLooking(false);
        if (!res.ok || !res.data?.scheduleTime) {
          const msg =
            res.data?.message ||
            (res.status === 422
              ? '출고일 6일 이내만 공항 시각 자동 조회가 됩니다.'
              : null);
          setArrivalFlightHint(msg);
          return;
        }

        const time = res.data.estimatedTime || res.data.scheduleTime;
        if (!time) {
          setArrivalFlightHint(null);
          return;
        }

        setArrLocal((prev) => applyTimeToDateTimeLocal(prev, time));
        if (res.data.terminal) setArrivalTerminal(res.data.terminal);
        if (res.data.airline) {
          const airline = matchAirlineName(res.data.airline);
          if (airline) setArrivalAirline(airline);
        }
        const origin = res.data.origin ? ` · ${res.data.origin}` : '';
        setArrivalFlightHint(
          `공항 예정 도착 ${time}${origin} 반영 · 필요하면 직접 수정하세요`
        );
      });
    }, 450);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [arrivalFlight, arrivalDateKey]);

  const displayName = formatPartnerDisplayName(company?.name, companyId) || companyId;
  const pricedCompany = useMemo(() => {
    if (!company) return null;
    return mergePartnerPricing({ ...company }, company.id) as Company;
  }, [company]);

  const dep = splitLocal(depLocal);
  const arr = splitLocal(arrLocal);
  const isT2 = companyRouteNeedsTerminalSurcharge(company, departureTerminal, arrivalTerminal);

  const totalPrice = useMemo(() => {
    if (!pricedCompany || !dep.date || !arr.date) return 0;
    return getCalculatePrice(
      pricedCompany,
      `${dep.date}T${dep.time || '00:00'}`,
      `${arr.date}T${arr.time || '00:00'}`,
      isIndoor,
      isT2
    );
  }, [pricedCompany, dep.date, dep.time, arr.date, arr.time, isIndoor, isT2]);

  useEffect(() => {
    setConfirmedPrice(null);
  }, [depLocal, arrLocal, isIndoor, departureTerminal, arrivalTerminal]);

  const policyError = useMemo(() => {
    if (!company) return null;
    return checkHomepageBookingPolicy(company, dep.date, arr.date, dep.time, isIndoor);
  }, [company, dep.date, dep.time, arr.date, isIndoor]);

  const scheduleBlock = useMemo(() => {
    if (!company) return null;
    return findScheduleBlock({
      rules: company.scheduleBlocks,
      airport: company.airport,
      departureDate: dep.date,
      departureTime: dep.time,
      departureTerminal,
      arrivalDate: arr.date,
      arrivalTime: arr.time,
      arrivalTerminal,
    });
  }, [
    company,
    dep.date,
    dep.time,
    departureTerminal,
    arr.date,
    arr.time,
    arrivalTerminal,
  ]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!company || !isHourlyCapActive(company) || !dep.date || !dep.time) {
        setHourlyHint(null);
        return;
      }
      try {
        const result = await checkHourlyCapacityForBooking(
          company,
          company.id,
          dep.date,
          dep.time
        );
        if (!cancelled) setHourlyHint(result);
      } catch {
        if (!cancelled) setHourlyHint(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company, dep.date, dep.time]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!company || !isDailyIntakeCapActive(company) || !dep.date) {
        setDailyHint(null);
        return;
      }
      try {
        const result = await checkDailyIntakeForBooking(company, company.id, dep.date);
        if (!cancelled) setDailyHint(result);
      } catch {
        if (!cancelled) setDailyHint(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company, dep.date]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!company || !isParkingCapActive(company) || !dep.date || !arr.date) {
        setParkingHint(null);
        return;
      }
      try {
        const result = await checkParkingCapacityForBooking(
          company,
          company.id,
          dep.date,
          arr.date,
          undefined,
          isIndoor
        );
        if (!cancelled) setParkingHint(result);
      } catch {
        if (!cancelled) setParkingHint(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company, dep.date, arr.date, isIndoor]);

  const parkingTypes = companyParkingTypeAvailability(company);
  const showIndoor = parkingTypes.indoor;
  const showOutdoor = parkingTypes.outdoor;
  const indoorClosed = Boolean(company && dep.date && isParkingSideClosed(company, 'indoor', dep.date));
  const outdoorClosed = Boolean(company && dep.date && isParkingSideClosed(company, 'outdoor', dep.date));

  useEffect(() => {
    if (isIndoor && indoorClosed && showOutdoor && !outdoorClosed) setIsIndoor(false);
    if (!isIndoor && outdoorClosed && showIndoor && !indoorClosed) setIsIndoor(true);
  }, [isIndoor, indoorClosed, outdoorClosed, showIndoor, showOutdoor]);
  const departureCapacity = capacityNote([
    company && isHourlyCapActive(company) ? hourlyHint : null,
    company && isDailyIntakeCapActive(company) ? dailyHint : null,
  ]);
  const parkingCapacity = capacityNote([
    company && isParkingCapActive(company) ? parkingHint : null,
  ]);

  const validate = (): string | null => {
    if (!userName.trim()) return '예약자 이름을 입력해 주세요.';
    if (!isValidMobilePhone(phone)) {
      return '휴대폰 번호 11자리를 입력해 주세요. (예: 010-1234-5678)';
    }
    if (!carModel.trim()) return '차량 모델을 입력해 주세요.';
    if (!carNumber.trim()) return '차량번호를 입력해 주세요.';
    // 오타가 섞이면 업체가 현장에서 차를 찾기 어렵다 (점검 홈-19)
    if (!isLikelyCarNumber(carNumber)) return '차량번호를 확인해 주세요. (예: 12가3456)';
    if (!dep.date || !arr.date || !dep.time || !arr.time) {
      return '입고·출고 일정을 선택해 주세요.';
    }
    // 기본값이 「지금」이라 입력하는 몇 분 사이에 지나는 건 봐준다 (10분)
    if (depLocal < getKSTDateTimeLocalString(-10 * 60 * 1000)) {
      return '입고 시간이 이미 지났어요. 시간을 다시 골라 주세요.';
    }
    if (arrLocal <= depLocal) return '출고 일시는 입고 일시 이후여야 합니다.';
    if (!departureAirline.trim()) return '출국 항공사를 선택해 주세요.';
    if (!departureFlight.trim()) return '출국 편명을 입력해 주세요.';
    if (!arrivalAirline.trim()) return '귀국 항공사를 선택해 주세요.';
    if (!arrivalFlight.trim()) return '귀국 편명을 입력해 주세요.';
    if (policyError && policyError !== 'blocked') return BOOKING_CLOSED_MESSAGE;
    if (policyError === 'blocked') {
      const otherOpen = isIndoor ? showOutdoor && !outdoorClosed : showIndoor && !indoorClosed;
      if (!otherOpen) return BOOKING_CLOSED_MESSAGE;
    }
    if (scheduleBlock) return BOOKING_CLOSED_MESSAGE;
    if (parkingHint?.ok === false) return BOOKING_CLOSED_MESSAGE;
    if (hourlyHint?.ok === false) return BOOKING_CLOSED_MESSAGE;
    if (dailyHint?.ok === false) return BOOKING_CLOSED_MESSAGE;
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!company || !pricedCompany) return;

    const err = validate();
    if (err) {
      setFormError(err);
      return;
    }

    setSubmitting(true);
    try {
      await ensureFirestoreAuth();
      const recheck = checkHomepageBookingPolicy(company, dep.date, arr.date, dep.time, isIndoor);
      if (recheck) {
        const otherOpen =
          recheck === 'blocked' &&
          (isIndoor ? showOutdoor && !outdoorClosed : showIndoor && !indoorClosed);
        setFormError(otherOpen ? parkingSideClosedLabel(isIndoor ? 'indoor' : 'outdoor') : BOOKING_CLOSED_MESSAGE);
        return;
      }
      const block = findScheduleBlock({
        rules: company.scheduleBlocks,
        airport: company.airport,
        departureDate: dep.date,
        departureTime: dep.time,
        departureTerminal,
        arrivalDate: arr.date,
        arrivalTime: arr.time,
        arrivalTerminal,
      });
      if (block) {
        setFormError(BOOKING_CLOSED_MESSAGE);
        return;
      }

      await assertParkingCapacityAvailable(company, company.id, dep.date, arr.date, undefined, isIndoor);
      await assertHourlyCapacityAvailable(company, company.id, dep.date, dep.time);
      await assertDailyIntakeAvailable(company, company.id, dep.date);

      const id = createReservationId();
      const receiptToken = createReceiptToken();
      const price = getCalculatePrice(
        pricedCompany,
        `${dep.date}T${dep.time}`,
        `${arr.date}T${arr.time}`,
        isIndoor,
        isT2
      );

      // createdBy 는 채널(homepage) 유지. 명함 QR·src 최초유입은 acquisition* 만 추가.
      let acquisitionFields: Partial<Reservation> = {};
      if (acquisitionAid) {
        const validated = await validateAcquisitionForBooking(acquisitionAid, company.id);
        if (validated) {
          acquisitionFields = {
            acquisitionSource: validated.acquisitionSource,
            acquisitionMedium: validated.acquisitionMedium,
            acquisitionCampaign: validated.acquisitionCampaign,
            acquisitionClickId: validated.acquisitionClickId,
          };
        }
      }
      if (!acquisitionFields.acquisitionSource) {
        acquisitionFields = {
          ...acquisitionFields,
          ...homepageFirstTouchFields(company.id),
        };
      }

      const payload: Omit<Reservation, 'id'> = {
        userId: auth.currentUser?.uid || 'guest',
        companyId: company.id,
        companyName: displayName,
        airport: resolveCompanyAirportId(company),
        userName: userName.trim(),
        phone: phone.trim(),
        carModel: carModel.trim(),
        carNumber: carNumber.trim().replace(/\s+/g, ''),
        departureDate: dep.date,
        departureTime: dep.time,
        departureTerminal,
        arrivalDate: arr.date,
        arrivalTime: arr.time,
        arrivalTerminal,
        totalPrice: price,
        status: 'pending',
        createdAt: new Date().toISOString(),
        createdBy: RESERVATION_CREATED_BY.HOMEPAGE,
        receiptToken,
        paymentMethod: 'unpaid',
        isIndoor,
        // 인계 방식 — 업체 상품대로 저장 (알림톡·가는 길·업체 앱이 같은 장소를 쓰게)
        ...(() => {
          const handoffType = companyDefaultHandoff(company, isIndoor, departureTerminal);
          return handoffType ? { handoffType } : {};
        })(),
        startDate: `${dep.date} ${dep.time}`,
        endDate: `${arr.date} ${arr.time}`,
        scratchPhotos: { synced: false },
        departureAirline: departureAirline.trim(),
        departureFlight: departureFlight.trim().toUpperCase(),
        arrivalAirline: arrivalAirline.trim(),
        arrivalFlight: arrivalFlight.trim().toUpperCase(),
        ...(destination.trim() ? { destination: destination.trim() } : {}),
        ...(customerNotes.trim()
          ? { customerNotes: customerNotes.trim(), userRequest: customerNotes.trim() }
          : {}),
        ...acquisitionFields,
      };

      // 서버 창구로 먼저 보낸다 (12/16). 창구가 꺼져 있거나 배포 전이면 예전처럼 직접 저장한다.
      const expectedTotal = confirmedPrice ?? price;
      const acquisitionOnly: Record<string, string> = {};
      for (const [key, value] of Object.entries(acquisitionFields)) {
        if (key.startsWith('acquisition') && typeof value === 'string' && value.trim()) {
          acquisitionOnly[key] = value;
        }
      }
      let windowResult: HomepageWindowResult | null = null;
      try {
        windowResult = await submitHomepageThroughWindow(
          {
            companyId: company.id,
            userName: payload.userName,
            phone: phoneForSave(payload.phone),
            carModel: payload.carModel || '',
            carNumber: payload.carNumber,
            departureDate: dep.date,
            departureTime: dep.time,
            departureTerminal,
            arrivalDate: arr.date,
            arrivalTime: arr.time,
            arrivalTerminal,
            isIndoor,
            departureAirline: payload.departureAirline || '',
            departureFlight: payload.departureFlight || '',
            arrivalAirline: payload.arrivalAirline || '',
            arrivalFlight: payload.arrivalFlight || '',
            destination: destination.trim(),
            customerNotes: customerNotes.trim(),
            handoffType: (payload as { handoffType?: string }).handoffType || null,
          },
          acquisitionOnly,
          expectedTotal
        );
      } catch (windowErr) {
        if (windowErr instanceof HomepagePriceChangedError) {
          setConfirmedPrice(windowErr.totalPrice);
          setFormError(windowErr.message);
          return;
        }
        if (windowErr instanceof HomepageSoldOutError) {
          setFormError(windowErr.message);
          return;
        }
        throw windowErr;
      }

      let savedId = id;
      let savedReceiptToken = receiptToken;
      let savedPrice = price;
      let bookingNo = '';
      if (windowResult) {
        savedId = windowResult.id;
        savedReceiptToken = windowResult.receiptToken || receiptToken;
        savedPrice = windowResult.totalPrice;
        bookingNo = windowResult.bookingNo;
      } else {
        await persistReservation(id, payload);

        // 서버가 마감·한도로 거절하면 문서를 지운다. 통과하면 acceptedAt 을 붙인다.
        // 예전엔 1.4초만 보고 완료를 띄워, 서버가 늦게 지우면 손님은 예약된 줄 알았다 (손님 사이트와 같게 최대 15초).
        let rejected = false;
        const started = Date.now();
        let wait = 700;
        while (Date.now() - started < 15000) {
          await new Promise((resolve) => window.setTimeout(resolve, wait));
          wait = Math.min(1500, wait + 200);
          let snap;
          try {
            snap = await getDoc(doc(db, 'reservations', id));
          } catch {
            break; // 읽기 실패는 판단하지 않는다 (서버가 마지막에 다시 본다)
          }
          if (!snap.exists()) {
            rejected = true;
            break;
          }
          const status = String(snap.data()?.status || '');
          if (status === 'cancelled' || status === '취소') {
            rejected = true;
            break;
          }
          if (typeof snap.data()?.acceptedAt === 'string') break;
        }
        if (rejected) {
          setFormError(BOOKING_CLOSED_MESSAGE);
          return;
        }
      }

      if (acquisitionFields.acquisitionClickId) {
        try {
          await markAcquisitionConverted(acquisitionFields.acquisitionClickId, savedId);
        } catch {
          // 전환 마킹 실패해도 예약은 이미 저장됨
        }
      }
      trackPurchaseOnce({
        transactionId: savedId,
        value: savedPrice,
        vendor: company.id,
        vendorName: displayName,
        bookingPath: 'vendor_page',
        bookingMethod: 'vendor_form',
      });
      const receiptUrl = buildReceiptUrl({ id: savedId, receiptToken: savedReceiptToken, receiptCode: undefined });
      saveDoneSnapshot(company.id, {
        id: savedId,
        ...(bookingNo ? { bookingNo } : {}),
        receiptUrl,
        value: savedPrice,
        depLocal,
        arrLocal,
        departureTerminal,
        arrivalTerminal,
        carNumber: carNumber.trim(),
        isIndoor,
        phone: phone.trim(),
        savedAt: Date.now(),
      });
      setDone({ id: savedId, ...(bookingNo ? { bookingNo } : {}), receiptUrl, value: savedPrice });
    } catch (submitErr) {
      setFormError(
        submitErr instanceof Error ? submitErr.message : '예약 저장에 실패했습니다. 다시 시도해 주세요.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-dvh bg-[#f4f0ea] flex items-center justify-center text-[15px] text-stone-500">
        예약 페이지 불러오는 중…
      </div>
    );
  }

  if (loadError || !company) {
    return (
      <div className="min-h-dvh bg-[#f4f0ea] flex flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-bold text-stone-900">예약을 열 수 없습니다</p>
        <p className="text-[15px] text-stone-500">{loadError || '업체 정보가 없습니다.'}</p>
        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="min-h-11 rounded-xl bg-stone-900 px-5 text-[15px] font-bold text-white"
          >
            다시 불러오기
          </button>
          {entryReferrer ? (
            <a
              href={entryReferrer}
              className="flex min-h-11 items-center rounded-xl bg-white px-5 text-[15px] font-bold text-stone-800 ring-1 ring-stone-200"
            >
              이전 페이지로
            </a>
          ) : null}
        </div>
      </div>
    );
  }

  // 본사가 정지한 업체 — 예약 화면을 열지 않는다. 서버도 같은 예약을 받지 않는다 (점검 서-12)
  if (company.status === 'suspended') {
    const savedPhone = [company.phone, (company as Company & { customerCenter?: string }).customerCenter].find(
      (p) => typeof p === 'string' && p.trim() && p.replace(/\D/g, '') !== '15455746'
    );
    const contactPhone = savedPhone || '0507-1328-5746';
    return (
      <div className="min-h-dvh bg-[#f4f0ea] flex flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-bold text-stone-900">지금은 예약을 받지 않아요</p>
        <p className="text-[15px] text-stone-500">
          {displayName}은(는) 지금 온라인 예약을 받지 않습니다.
          <br />
          이미 예약하셨다면 아래 번호로 연락해 주세요.
        </p>
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <a
            href={`tel:${contactPhone.replace(/[^\d+]/g, '')}`}
            className="flex min-h-11 items-center rounded-xl bg-stone-900 px-5 text-[15px] font-bold text-white"
          >
            {contactPhone} 전화하기
          </a>
          {homepageUrl ? (
            <a
              href={homepageUrl}
              className="flex min-h-11 items-center rounded-xl bg-white px-5 text-[15px] font-bold text-stone-800 ring-1 ring-stone-200"
            >
              업체 홈으로
            </a>
          ) : null}
        </div>
      </div>
    );
  }

  if (done) {
    const parkingLabel = isIndoor ? '실내' : '야외';
    const carLine = [carNumber.trim(), parkingLabel].filter(Boolean).join(' · ');
    return (
      <div className="min-h-dvh bg-[#f4f0ea] text-stone-900">
        <div className="mx-auto max-w-lg px-4 pb-16 pt-10 sm:px-5">
          <div className="overflow-hidden rounded-[1.75rem] bg-white shadow-[0_20px_50px_-28px_rgba(28,25,23,0.35)]">
            <div className="bg-gradient-to-br from-stone-900 via-stone-800 to-stone-700 px-6 pb-8 pt-8 text-white">
              <p className="text-[13px] font-semibold tracking-[0.2em] text-stone-300">
                예약 완료
              </p>
              <h1 className="mt-2 text-3xl font-bold tracking-tight">{displayName}</h1>
              <p className="mt-2 text-[15px] leading-relaxed text-stone-300">
                예약이 접수되었습니다.
              </p>
            </div>
            <div className="space-y-5 px-6 py-6">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <p className="text-[13px] font-medium text-stone-400">예약번호</p>
                  <p className="mt-1 font-mono text-[15px] font-semibold text-stone-800">{done.bookingNo || done.id}</p>
                </div>
                <div className="text-right">
                  <p className="text-[13px] font-medium text-stone-400">예상 요금</p>
                  <p className="mt-1 text-2xl font-bold tabular-nums tracking-tight">
                    {done.value.toLocaleString('ko-KR')}
                    <span className="ml-0.5 text-base font-semibold">원</span>
                  </p>
                </div>
              </div>

              <dl className="space-y-3 border-t border-stone-100 pt-5 text-[15px]">
                <div className="flex justify-between gap-4">
                  <dt className="shrink-0 text-stone-400">출국</dt>
                  <dd className="text-right font-medium text-stone-800">
                    {formatLocalDisplay(depLocal)}
                    <span className="mt-0.5 block text-[13px] font-normal text-stone-500">
                      {terminalDisplay(departureTerminal)}
                    </span>
                  </dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt className="shrink-0 text-stone-400">입국</dt>
                  <dd className="text-right font-medium text-stone-800">
                    {formatLocalDisplay(arrLocal)}
                    <span className="mt-0.5 block text-[13px] font-normal text-stone-500">
                      {terminalDisplay(arrivalTerminal)}
                    </span>
                  </dd>
                </div>
                {carLine ? (
                  <div className="flex justify-between gap-4">
                    <dt className="shrink-0 text-stone-400">차량</dt>
                    <dd className="text-right font-medium text-stone-800">{carLine}</dd>
                  </div>
                ) : null}
                {phone.trim() ? (
                  <div className="flex justify-between gap-4">
                    <dt className="shrink-0 text-stone-400">연락처</dt>
                    <dd className="text-right font-medium text-stone-800">{phone.trim()}</dd>
                  </div>
                ) : null}
              </dl>

              {done.receiptUrl ? (
                <a
                  href={done.receiptUrl}
                  className="flex min-h-12 items-center justify-center rounded-2xl bg-stone-900 text-[15px] font-bold text-white transition hover:bg-stone-800"
                >
                  접수증 보기
                </a>
              ) : null}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    // 같은 화면에서 한 건 더 예약 — 완료 기록만 지우고 새 폼
                    clearDoneSnapshot(company.id);
                    window.location.reload();
                  }}
                  className="min-h-11 rounded-2xl bg-stone-100 text-[15px] font-bold text-stone-800"
                >
                  새 예약하기
                </button>
                {homepageUrl ? (
                  <a
                    href={homepageUrl}
                    className="flex min-h-11 items-center justify-center rounded-2xl bg-stone-100 text-[15px] font-bold text-stone-800"
                  >
                    업체 홈으로
                  </a>
                ) : (
                  <span />
                )}
              </div>
              <p className="text-center text-[13px] text-stone-400">
                자세한 내용은 접수증에서 확인할 수 있습니다.
                <br />
                문의{' '}
                {company.phone ? (
                  <a href={`tel:${company.phone.replace(/[^\d+]/g, '')}`} className="font-semibold text-stone-600 underline">
                    {company.phone}
                  </a>
                ) : (
                  '업체 고객센터'
                )}
              </p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const minDep = `${getKSTDateOnlyString()}T00:00`;
  const isIcn = company ? resolveCompanyAirportId(company) === 'ICN' : false;
  /** 고른 터미널이 항공사 터미널과 다를 때만 안내 (인천공항만) */
  const terminalHint = (airline: string, terminal: string, dateYmd: string): string | null => {
    if (!isIcn || !airline.trim()) return null;
    const suggested = suggestedIcnTerminalForAirline(airline, dateYmd);
    if (!suggested || suggested === String(terminal || '').trim().toUpperCase()) return null;
    return icnTerminalHintForAirline(airline, dateYmd);
  };
  const departureTerminalHint = terminalHint(departureAirline, departureTerminal, depLocal.slice(0, 10));
  const arrivalTerminalHint = terminalHint(arrivalAirline, arrivalTerminal, arrLocal.slice(0, 10));
  const departureFlightHint = flightNumberHint(departureAirline, departureFlight, depLocal.slice(0, 10));
  const arrivalFlightNumberHint = flightNumberHint(arrivalAirline, arrivalFlight, arrLocal.slice(0, 10));
  const inputClass =
    'w-full min-h-12 rounded-lg border border-stone-200 bg-white px-3.5 py-3 text-base text-stone-900 outline-none transition placeholder:text-stone-400 focus:border-stone-400';

  return (
    <div className="min-h-dvh bg-[#f4f0ea] text-stone-900">
      <div className="mx-auto max-w-lg px-4 pb-8 pt-8 sm:px-5 sm:pt-10">
        <form
          onSubmit={handleSubmit}
          className="rounded-[1.75rem] bg-white shadow-[0_20px_50px_-28px_rgba(28,25,23,0.35)]"
        >
          <header className="rounded-t-[1.75rem] bg-gradient-to-br from-stone-900 via-stone-800 to-stone-700 px-6 pb-7 pt-8 text-white">
            {homepageUrl ? (
              <a
                href={homepageUrl}
                onClick={(e) => {
                  // 그 업체 홈에서 바로 왔으면 뒤로가기(스크롤 위치 유지), 아니면 업체 홈 주소로 이동 (점검 홈-9)
                  if (cameFromHomepage(entryReferrer, homepageUrl) && window.history.length > 1) {
                    e.preventDefault();
                    window.history.back();
                  }
                }}
                className="mb-3 inline-flex items-center gap-1 text-[13px] font-semibold text-stone-300 hover:text-white"
              >
                ‹ 업체 홈으로
              </a>
            ) : null}
            <p className="text-[13px] font-semibold tracking-[0.18em] text-stone-300">
              주차 예약
            </p>
            <h1 className="mt-2 text-[2rem] font-bold leading-tight tracking-tight sm:text-[2.15rem]">
              {displayName}
            </h1>
            <p className="mt-2 text-base leading-relaxed text-stone-300">
              아래 순서대로 입력해 주세요.
            </p>
          </header>

          <div className="divide-y divide-stone-200 border-t border-stone-200">
            {/* 1. 예약자 · 차량 · 연락처 */}
            <FormRow label="예약자" required>
              <input
                value={userName}
                onChange={(e) => setUserName(e.target.value)}
                placeholder="예약자 이름을 입력하세요."
                className={inputClass}
                required
              />
            </FormRow>
            <FormRow label="차량기종" required>
              <input
                value={carModel}
                onChange={(e) => setCarModel(e.target.value)}
                placeholder="차량 기종을 입력하세요."
                className={inputClass}
                required
              />
            </FormRow>
            <FormRow label="차량번호" required>
              <input
                value={carNumber}
                onChange={(e) => setCarNumber(e.target.value)}
                placeholder="예) 05루 1234"
                className={inputClass}
                required
              />
            </FormRow>
            <FormRow label="휴대폰" required>
              <div className="space-y-1.5">
                <input
                  value={phone}
                  onChange={(e) => setPhone(formatPhoneInput(e.target.value))}
                  placeholder="전화번호를 입력하세요."
                  inputMode="tel"
                  className={inputClass}
                  required
                />
                <p className="text-[14px] leading-relaxed text-stone-400">
                  ※ 숫자만 입력해 주세요. · 통화 가능한 번호를 입력해 주세요.
                </p>
              </div>
            </FormRow>

            {(showIndoor || showOutdoor) && (
              <FormRow label="주차유형" required>
                <div className="flex rounded-lg bg-stone-100 p-1">
                  {showIndoor && (
                    <button
                      type="button"
                      disabled={indoorClosed}
                      onClick={() => setIsIndoor(true)}
                      className={`flex-1 rounded-md py-3 text-base font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        isIndoor ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500'
                      }`}
                    >
                      실내{indoorClosed ? ' 마감' : ''}
                    </button>
                  )}
                  {showOutdoor && (
                    <button
                      type="button"
                      disabled={outdoorClosed}
                      onClick={() => setIsIndoor(false)}
                      className={`flex-1 rounded-md py-3 text-base font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${
                        !isIndoor ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500'
                      }`}
                    >
                      야외{outdoorClosed ? ' 마감' : ''}
                    </button>
                  )}
                </div>
                {showIndoor && showOutdoor && indoorClosed !== outdoorClosed ? (
                  <p className="mt-2 text-[14px] font-medium text-stone-500">
                    {parkingSideClosedLabel(indoorClosed ? 'indoor' : 'outdoor')}
                  </p>
                ) : null}
              </FormRow>
            )}

            {/* 2. 출국 묶음 — 편명 먼저, 연동되는 시간은 맨 아래 */}
            <SectionMark>출국</SectionMark>
            <FormRow label="출국 터미널" required>
              <TerminalPicker
                airportId={resolveCompanyAirportId(company)}
                value={departureTerminal}
                onChange={setDepartureTerminal}
                variant="homepage"
              />
            </FormRow>
            <FormRow label="출국 항공사" required>
              <AirlinePicker
                value={departureAirline}
                onChange={setDepartureAirline}
                tone="light"
                required
                emptyLabel="::: 항공사 선택 :::"
              />
              {departureTerminalHint ? (
                <p className="mt-1.5 text-[13px] font-semibold leading-snug text-amber-700">{departureTerminalHint}</p>
              ) : null}
            </FormRow>
            <FormRow label="출국 항공편" required>
              <input
                value={departureFlight}
                onChange={(e) => setDepartureFlight(e.target.value.toUpperCase().replace(/\s+/g, ''))}
                placeholder="예) A123"
                className={inputClass}
                required
              />
              {departureFlightHint ? (
                <p className="mt-1.5 text-[13px] font-semibold leading-snug text-amber-700">{departureFlightHint}</p>
              ) : null}
            </FormRow>
            <FormRow
              label={
                <>
                  출국
                  <span className="mt-0.5 block text-[13px] font-medium text-stone-400">
                    공항도착예정
                  </span>
                </>
              }
              required
            >
              <HomepageDateTimeField value={depLocal} min={minDep} onChange={setDepLocal} />
              {departureCapacity ? (
                <p
                  className={`mt-1.5 text-[13px] font-semibold ${
                    departureCapacity.error ? 'text-red-600' : 'text-stone-500'
                  }`}
                >
                  {departureCapacity.text}
                </p>
              ) : null}
            </FormRow>

            {/* 3. 입국 묶음 */}
            <SectionMark>입국</SectionMark>
            <FormRow label="입국 터미널" required>
              <TerminalPicker
                airportId={resolveCompanyAirportId(company)}
                value={arrivalTerminal}
                onChange={setArrivalTerminal}
                variant="homepage"
              />
            </FormRow>
            <FormRow label="입국 항공사" required>
              <AirlinePicker
                value={arrivalAirline}
                onChange={setArrivalAirline}
                tone="light"
                required
                emptyLabel="::: 항공사 선택 :::"
              />
              {arrivalTerminalHint ? (
                <p className="mt-1.5 text-[13px] font-semibold leading-snug text-amber-700">{arrivalTerminalHint}</p>
              ) : null}
            </FormRow>
            <FormRow label="입국 항공편" required>
              <input
                value={arrivalFlight}
                onChange={(e) => setArrivalFlight(e.target.value.toUpperCase().replace(/\s+/g, ''))}
                placeholder="예) 7C1704"
                className={inputClass}
                required
              />
              {arrivalFlightNumberHint ? (
                <p className="mt-1.5 text-[13px] font-semibold leading-snug text-amber-700">{arrivalFlightNumberHint}</p>
              ) : null}
              {arrivalFlightLooking ? (
                <p className="mt-1.5 text-[13px] font-semibold text-stone-500">
                  공항 도착 시각 조회 중…
                </p>
              ) : arrivalFlightHint ? (
                <p className="mt-1.5 text-[13px] font-semibold text-stone-500">
                  {arrivalFlightHint}
                </p>
              ) : null}
            </FormRow>
            <FormRow
              label={
                <>
                  입국
                  <span className="mt-0.5 block text-[13px] font-medium text-stone-400">
                    비행기도착
                  </span>
                </>
              }
              required
            >
              <HomepageDateTimeField
                value={arrLocal}
                min={depLocal || minDep}
                onChange={setArrLocal}
              />
              {/T0[0-5]:/.test(arrLocal) ? (
                <p className="mt-1.5 text-[13px] font-semibold text-amber-700">
                  새벽 도착이면 날짜가 인천에 도착하는 날인지 확인해 주세요.
                </p>
              ) : null}
              {parkingCapacity ? (
                <p
                  className={`mt-1.5 text-[13px] font-semibold ${
                    parkingCapacity.error ? 'text-red-600' : 'text-stone-500'
                  }`}
                >
                  {parkingCapacity.text}
                </p>
              ) : null}
            </FormRow>

            <FormRow label="여행지">
              <input
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="예: 오사카"
                className={inputClass}
              />
            </FormRow>
            <FormRow label="요청사항">
              <input
                value={customerNotes}
                onChange={(e) => setCustomerNotes(e.target.value)}
                placeholder="특이사항 (선택)"
                className={inputClass}
              />
            </FormRow>
          </div>

          {policyError &&
          !(
            policyError === 'blocked' &&
            (isIndoor ? showOutdoor && !outdoorClosed : showIndoor && !indoorClosed)
          ) ? (
            <p className="mx-5 mb-2 rounded-xl bg-red-50 px-3 py-2.5 text-[13px] font-semibold text-red-700 sm:mx-6">
              {BOOKING_CLOSED_MESSAGE}
            </p>
          ) : null}

          <div className="sticky bottom-0 rounded-b-[1.75rem] border-t border-stone-200 bg-white/95 px-5 py-4 backdrop-blur sm:px-6">
            {formError ? (
              <p className="mb-3 rounded-xl bg-red-50 px-3 py-2.5 text-base font-semibold text-red-700">
                {formError}
              </p>
            ) : null}
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-stone-400">결제 예정</p>
                <p className="truncate text-xl font-bold tabular-nums tracking-tight">
                  {(confirmedPrice ?? totalPrice).toLocaleString('ko-KR')}원
                </p>
              </div>
              <button
                type="submit"
                disabled={
                  submitting ||
                  Boolean(
                    policyError &&
                      !(
                        policyError === 'blocked' &&
                        (isIndoor ? showOutdoor && !outdoorClosed : showIndoor && !indoorClosed)
                      )
                  )
                }
                className="min-h-13 shrink-0 rounded-2xl bg-stone-900 px-6 py-3.5 text-base font-bold text-white transition hover:bg-stone-800 disabled:opacity-45"
              >
                {submitting ? '예약 중…' : '예약하기'}
              </button>
            </div>
            {/* 개인정보 안내 (점검 홈-2, 12/17) */}
            <p className="mt-2.5 text-[12px] font-medium leading-relaxed text-stone-500">
              예약하기를 누르면 입력한 이름·연락처·차량번호·일정이 {displayName}에 전달되어 예약 접수와 안내(알림톡)에
              쓰입니다. 예약 시스템은 에어픽이 운영합니다.
              {companyId === 'wawa' || companyId === 'bucks'
                ? ' 광고 효과 측정을 위해 연락처를 암호화해 Google에 보낼 수 있습니다.'
                : ''}{' '}
              <a
                href="https://www.xn--oh5b1bw17d.kr/privacy/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold underline underline-offset-2"
              >
                개인정보처리방침
              </a>
            </p>
          </div>
        </form>
      </div>
    </div>
  );
}

function SectionMark({ children }: { children: string }) {
  return (
    <div className="flex items-center gap-3 border-y border-stone-300 bg-stone-100 px-4 py-2.5">
      <span className="text-[13px] font-black tracking-[0.14em] text-stone-600">{children}</span>
      <span className="h-px flex-1 bg-stone-300" />
    </div>
  );
}

function FormRow({
  label,
  required,
  children,
}: {
  label: React.ReactNode;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-[7rem_1fr] sm:grid-cols-[8rem_1fr]">
      <div className="flex items-center bg-stone-50 px-3 py-4 sm:px-4">
        <span className="text-[15px] font-semibold leading-snug text-stone-700">
          {label}
          {required ? <span className="ml-0.5 text-red-500">*</span> : null}
        </span>
      </div>
      <div className="px-3 py-3.5 sm:px-4">{children}</div>
    </div>
  );
}