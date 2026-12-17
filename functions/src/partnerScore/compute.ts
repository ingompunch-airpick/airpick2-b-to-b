/**
 * 에어픽 운영 점수 — 계산만 한다 (Firestore 없음).
 * 기준: 「에어픽 입점 업체 수수료·등급 정책 (안)」 2026-11-28
 *
 * ① 최소 기준 — 하나라도 못 넘으면 기준 미달(추천순 아래쪽)
 *    입고 사진·주차 위치 80%(판정월 2027-03부터 90%) · 출고 미처리 0건 · 업체 사정 취소 월 1건 이하(→ 0건)
 * ② 점수 100점 + 앱 거래액 가산 (2026-12 개정)
 *    에어픽 재방문 30 · 후기 20 · 사진 15 · 주차 위치 10 · 입고 처리 속도 10 · 출고 처리 10 · 취소 5
 *    (취소 5점은 업체가 앱에서 누른 취소 전부 — 업체 사정·손님 요청·테스트. 2026-12-17)
 *    + 본사 점수 조정(partnerScoreAdjustments) — 본사가 업체별로 더하거나 뺀다 (2026-12-17)
 *    + 그달 앱에 등록돼 입고까지 간 모든 예약(에어픽·자체) 금액 순위: 1위 5 · 2위 4 · 3위 3 · 그 밖 2
 *    재방문: 그달 에어픽 입고 중, 전에 같은 업체를 에어픽으로 쓴 손님의 비율. 20%면 만점. 감점은 없다.
 *            에어픽 → 에어픽만 센다. 자체 예약으로 왔던 손님·자체 예약으로 다시 온 손님은 재방문이 아니다.
 *    자체 예약(에어픽 밖)은 앱 거래액 가산에만 들어간다. 다른 항목·최소 기준에는 넣지 않는다.
 *            2027-03 판정월부터 반영 — 그전에는 모두 만점(측정만 한다).
 *    신규 업체: 에어픽 첫 입고 달과 그다음 달(2개월)은 100점으로 본다. 출고 미처리·업체 취소 최소 기준은 그대로.
 * ③ 순위 — 에어픽 입고 5건 이상만. 1등 5 · 2등 3 · 3등 2 (80점 이상일 때만) · 그 밖 1 · 미달 0
 */

export const SCORE_POLICY = {
  /** 입고 사진 — 이 장수 이상이면 통과 (2026-12-12 4장 → 2장) */
  photoMin: 2,
  speedHours: 3,
  minIntakesForRank: 5,
  topWeightMinScore: 80,
  /** 손님 추천순 가중치 — 1등·2등·3등. 그 밖 1 · 기준 미달 0 */
  rankWeights: [5, 3, 2],
  /** 이 판정월부터 90% · 업체 사정 취소 0건 (4월 적용분) */
  strictFromMonth: '2027-03',
  /** 첫 달(업체가 기준을 모르던 달)은 미달 없이 점수 순서만 쓴다 */
  noMinimumMonths: ['2026-11'] as readonly string[],
  /** 이 달은 앱 거래액 순서로만 순위를 매긴다(첫 달). 1위 5 · 2위 3 · 3위 2 · 그 밖 1, 배지 없음 */
  volumeOnlyMonths: ['2026-11'] as readonly string[],
  lenient: { ratio: 0.8, partnerCancels: 1 },
  strict: { ratio: 0.9, partnerCancels: 0 },
  points: { revisit: 30, review: 20, photo: 15, parking: 10, speed: 10, checkout: 10, cancel: 5 },
  /** 에어픽 재방문 — 이 판정월부터 점수에 반영. 이 비율이면 만점. 에어픽 입고가 이보다 적으면 만점 */
  revisit: { fromMonth: '2027-03', fullRatio: 0.2, minIntakes: 5 },
  /** 신규 업체 — 에어픽 첫 입고 달부터 이 개월 수만큼 100점 */
  newPartnerMonths: 2,
  newPartnerScore: 100,
  reviewPenalty: 5,
  /**
   * 업체 사정이 아닌 취소(손님 요청·테스트·예전 결항)를 점수에 세기 시작하는 날 (한국 날짜, 이날 0시부터).
   * 규칙을 바꾼 12/17 다음 날부터 — 그 전 취소는 그때 규칙대로 업체 사정만 센다.
   */
  allStaffCancelsFromYmd: '2026-12-18',
  /** 맡기는 시각 이 시간 안에 업체가 취소하면 「임박 취소」 — 2건으로 센다 */
  lateCancelHours: 24,
  /** 이 시간 안(또는 그 뒤)이면 「현장 취소」 — 손님이 오는 중·도착 후. 그달 바로 기준 미달 */
  onsiteCancelHours: 3,
  lowReviewMax: 3,
  /** 앱 거래액 순위별 가산 — 1위·2위·3위, 그 밖(거래 있음) */
  volumeBonus: [5, 4, 3],
  volumeBonusRest: 2,
  missLimit: 80,
} as const;

/** 순위(0부터) → 추천순 가중치 */
export function rankWeight(index: number): number {
  return SCORE_POLICY.rankWeights[index] ?? 1;
}

const HOUR = 60 * 60 * 1000;
const KST = 9 * HOUR;

/** 업체·본사가 앱에서 고르는 취소 사유 — 손님 셀프 취소(customer)·결제 시간 초과(payment_*)는 빠진다 */
const STAFF_CANCEL_BY = new Set(['partner', 'customer_request', 'void', 'flight_cancelled']);
const STAFF_CANCEL_LABEL: Record<string, string> = {
  customer_request: '손님 요청 취소',
  void: '테스트·잘못 등록 취소',
  flight_cancelled: '결항 취소',
};

export type ScoreReservation = {
  id: string;
  /** 대표 업체 id (와와 별칭 합침) */
  companyId: string;
  /** 에어픽(B2C) 예약 */
  airpick: boolean;
  status: string;
  departureYmd: string;
  departureHm: string;
  arrivalYmd: string;
  /** 입고완료 누른 시각 (ms). 모르면 null */
  checkInMs: number | null;
  /** 출고완료 누른 시각 (ms). 모르면 null */
  checkOutMs: number | null;
  /** 사진 장수. 출차 10일 뒤 지워졌는데 장수 기록이 없으면 null(모름 → 사진 비율에서 뺌) */
  photoCount: number | null;
  hasParkingLot: boolean;
  cancelledBy: string;
  cancelledMs: number | null;
  /** 차량번호 끝 4자리 (업체가 예약을 찾게) */
  carTail: string;
  /** 거래액 (에어픽은 정가, 자체 예약은 받을 금액) */
  price: number;
  /** 같은 손님인지 보는 값 (휴대전화 숫자). 모르면 '' — 화면·저장에는 쓰지 않는다 */
  customerKey?: string;
};

export type ScoreReview = {
  id: string;
  companyId: string;
  rating: number;
  createdMs: number;
};

export type ScoreCompany = { id: string; name: string };

export type MissKind = 'photo' | 'parking' | 'speed' | 'checkout' | 'cancel' | 'review';

export type ScoreMiss = {
  kind: MissKind;
  reservationId: string;
  /** 관련 날짜 (맡기는 날·찾는 날·취소일·후기일) */
  ymd: string;
  carTail?: string;
  note: string;
  /** 최소 기준(출고 미처리)에 걸린 건 */
  blocking?: boolean;
};

export type RatioItem = { ok: number; total: number; points: number; max: number };

export type CompanyScore = {
  companyId: string;
  companyName: string;
  month: string;
  strict: boolean;
  /** 에어픽 첫 입고 2개월 안 — 점수를 100점으로 본다 */
  newPartner: boolean;
  /** 이달 에어픽 맡기는 예약 (취소 제외) */
  airpickIntakes: number;
  /** 그중 입고완료 */
  checkedIn: number;
  items: {
    /** returning: 전에 이 업체를 에어픽으로 쓴 손님 · total: 그달 에어픽 입고 · applied: 점수 반영 달인지 */
    revisit: { returning: number; total: number; points: number; max: number; applied: boolean };
    photo: RatioItem;
    parking: RatioItem;
    speed: RatioItem;
    checkout: RatioItem;
    review: { low: number; points: number; max: number };
    /**
     * 업체가 앱에서 누른 취소 전부(업체 사정·손님 요청·테스트, 예전 결항) — 5점 항목 (2026-12-17 대표 결정).
     * count: 건수 · weighted: 임박 2건으로 센 값 · late: 24시간 안
     * partnerCount·partnerWeighted·onsite: 「업체 사정」만 — 기준 미달(추천순 제외)은 이것만 본다
     */
    cancel: {
      count: number;
      weighted: number;
      late: number;
      onsite: number;
      partnerCount: number;
      partnerWeighted: number;
      points: number;
      max: number;
    };
    /** 앱 거래액 — 금액은 본사·그 업체만 본다. 다른 업체는 순위만 */
    volume: { amount: number; count: number; ownCount: number; rank: number | null; points: number };
  };
  score: number;
  /** 본사가 직접 더하거나 뺀 점수 (partnerScoreAdjustments). 없으면 0 */
  adjustment: number;
  /** false면 그달은 최소 기준을 보지 않았다(첫 달) */
  minimumApplied: boolean;
  minimum: {
    ratio: number;
    photo: boolean;
    parking: boolean;
    checkoutOpen: number;
    checkout: boolean;
    cancelMax: number;
    cancel: boolean;
  };
  /** score: 점수 순 · volume: 앱 거래액 순(첫 달) */
  rankBy: 'score' | 'volume';
  /** ranked: 순위 · few: 입고 5건 미만(순위 없음) · below: 기준 미달 */
  status: 'ranked' | 'few' | 'below';
  rank: number | null;
  rankedCount: number;
  weight: number;
  badge: boolean;
  misses: ScoreMiss[];
  missTotal: number;
};

export type MonthScoreResult = {
  month: string;
  strict: boolean;
  /** score: 점수 순 · volume: 앱 거래액 순 */
  rankBy: 'score' | 'volume';
  companies: CompanyScore[];
};

export function kstMs(ymd: string, hm = '00:00'): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const time = /^\d{1,2}:\d{2}/.test(hm) ? hm.slice(0, 5).padStart(5, '0') : '00:00';
  const ms = Date.parse(`${ymd}T${time}:00+09:00`);
  return Number.isNaN(ms) ? null : ms;
}

export function kstYmd(ms: number): string {
  return new Date(ms + KST).toISOString().slice(0, 10);
}

function kstHm(ms: number): string {
  return new Date(ms + KST).toISOString().slice(11, 16);
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

export function isStrictMonth(month: string): boolean {
  return month >= SCORE_POLICY.strictFromMonth;
}

const CHECKED_IN = new Set(['completed_in', 'request_out', 'completed_out']);

function isCheckedIn(r: ScoreReservation): boolean {
  return CHECKED_IN.has(r.status) || r.checkInMs != null;
}

function ratioItem(ok: number, total: number, max: number): RatioItem {
  const points = total > 0 ? (ok / total) * max : max;
  return { ok, total, points: round1(points), max };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function durationLabel(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h && m) return `${h}시간 ${m}분`;
  if (h) return `${h}시간`;
  return `${m}분`;
}

function shortDate(ymd: string): string {
  return ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : '';
}


function scoreCompany(
  company: ScoreCompany,
  month: string,
  nowMs: number,
  rows: ScoreReservation[],
  reviews: ScoreReview[],
  /** 이 업체의 그달 전 에어픽 예약 (재방문·신규 판단용) */
  history: ScoreReservation[] = []
): CompanyScore {
  const P = SCORE_POLICY;
  const strict = isStrictMonth(month);
  const rule = strict ? P.strict : P.lenient;
  const monthStart = kstMs(`${month}-01`)!;
  const nextStart = kstMs(`${shiftMonth(month, 1)}-01`)!;
  const misses: ScoreMiss[] = [];

  const intakes = rows.filter(
    (r) => r.airpick && r.status !== 'cancelled' && r.departureYmd.startsWith(month)
  );
  const checkedIn = intakes.filter(isCheckedIn);

  // 입고 사진 · 주차 위치
  let photoOk = 0;
  let photoTotal = 0;
  let parkingOk = 0;
  for (const r of checkedIn) {
    if (r.photoCount == null) {
      // 사진이 이미 지워져 장수를 모름 — 재지 않는다
    } else if (r.photoCount >= P.photoMin) {
      photoTotal += 1;
      photoOk += 1;
    } else {
      photoTotal += 1;
      misses.push({
        kind: 'photo',
        reservationId: r.id,
        ymd: r.departureYmd,
        carTail: r.carTail,
        note: r.photoCount > 0 ? `사진 ${r.photoCount}장` : '사진 없음',
      });
    }
    if (r.hasParkingLot) parkingOk += 1;
    else {
      misses.push({
        kind: 'parking',
        reservationId: r.id,
        ymd: r.departureYmd,
        carTail: r.carTail,
        note: '보관 주차장 선택 안 함',
      });
    }
  }

  // 입고 처리 속도 — 맡기는 시각 + 3시간 안에 입고완료
  let speedOk = 0;
  let speedTotal = 0;
  for (const r of intakes) {
    const start = kstMs(r.departureYmd, r.departureHm);
    if (start == null) continue;
    const deadline = start + P.speedHours * HOUR;
    if (r.checkInMs != null) {
      speedTotal += 1;
      if (r.checkInMs <= deadline) speedOk += 1;
      else {
        misses.push({
          kind: 'speed',
          reservationId: r.id,
          ymd: r.departureYmd,
          carTail: r.carTail,
          note: `맡기는 시각 ${durationLabel(r.checkInMs - start)} 뒤 입고완료`,
        });
      }
      continue;
    }
    // 입고완료인데 누른 시각이 없으면(예전 기록) 재지 않는다
    if (isCheckedIn(r)) continue;
    if (deadline > nowMs) continue;
    speedTotal += 1;
    misses.push({
      kind: 'speed',
      reservationId: r.id,
      ymd: r.departureYmd,
      carTail: r.carTail,
      note: '입고완료 안 누름',
    });
  }

  // 출고 처리 — 찾는 날 안에 출고완료 / 다음 날 정오 넘기면 미처리(최소 기준)
  let checkoutOk = 0;
  let checkoutTotal = 0;
  let checkoutOpen = 0;
  const outs = rows.filter(
    (r) => r.airpick && r.status !== 'cancelled' && r.arrivalYmd.startsWith(month)
  );
  for (const r of outs) {
    const dayEnd = kstMs(addDaysYmd(r.arrivalYmd, 1));
    const grace = kstMs(addDaysYmd(r.arrivalYmd, 1), '12:00');
    if (dayEnd == null || grace == null) continue;
    const done = r.status === 'completed_out';
    if (done) {
      if (r.checkOutMs == null) continue;
      checkoutTotal += 1;
      if (r.checkOutMs < dayEnd) {
        checkoutOk += 1;
        continue;
      }
      const blocking = r.checkOutMs > grace;
      if (blocking) checkoutOpen += 1;
      misses.push({
        kind: 'checkout',
        reservationId: r.id,
        ymd: r.arrivalYmd,
        carTail: r.carTail,
        note: `${shortDate(kstYmd(r.checkOutMs))} ${kstHm(r.checkOutMs)} 출고완료`,
        ...(blocking ? { blocking: true } : {}),
      });
      continue;
    }
    if (dayEnd > nowMs) continue;
    checkoutTotal += 1;
    const blocking = nowMs >= grace;
    if (blocking) checkoutOpen += 1;
    misses.push({
      kind: 'checkout',
      reservationId: r.id,
      ymd: r.arrivalYmd,
      carTail: r.carTail,
      note: '출고완료 안 누름',
      ...(blocking ? { blocking: true } : {}),
    });
  }

  // 업체가 앱에서 누른 취소 — 사유와 상관없이 점수에 센다 (2026-12-17 대표 결정).
  // 기준 미달은 예전처럼 「업체 사정」만 본다 (손님이 전화로 취소한 것만으로 추천순에서 빠지지 않게)
  const staffCancels = rows.filter(
    (r) =>
      r.airpick &&
      r.status === 'cancelled' &&
      STAFF_CANCEL_BY.has(r.cancelledBy) &&
      r.cancelledMs != null &&
      (r.cancelledBy === 'partner' || r.cancelledMs >= (kstMs(P.allStaffCancelsFromYmd, '00:00') ?? 0)) &&
      r.cancelledMs >= monthStart &&
      r.cancelledMs < nextStart
  );
  let cancelWeighted = 0;
  let cancelLate = 0;
  let partnerCount = 0;
  let partnerWeighted = 0;
  let cancelOnsite = 0;
  for (const r of staffCancels) {
    const partner = r.cancelledBy === 'partner';
    const start = kstMs(r.departureYmd, r.departureHm);
    const hoursBefore = start == null ? null : (start - r.cancelledMs!) / HOUR;
    const onsite = hoursBefore != null && hoursBefore < P.onsiteCancelHours;
    const late = hoursBefore != null && hoursBefore < P.lateCancelHours;
    cancelWeighted += late ? 2 : 1;
    if (late) cancelLate += 1;
    if (partner) {
      partnerCount += 1;
      partnerWeighted += late ? 2 : 1;
      if (onsite) cancelOnsite += 1;
    }
    const when =
      hoursBefore == null
        ? ''
        : hoursBefore >= 0
          ? ` · 맡기는 시각 ${durationLabel(hoursBefore * HOUR)} 전`
          : ` · 맡기는 시각 ${durationLabel(-hoursBefore * HOUR)} 뒤`;
    const reason = partner
      ? onsite
        ? '현장 취소'
        : late
          ? '임박 취소'
          : '업체 사정 취소'
      : `${STAFF_CANCEL_LABEL[r.cancelledBy] ?? '취소'}${late ? ' (임박)' : ''}`;
    misses.push({
      kind: 'cancel',
      reservationId: r.id,
      ymd: kstYmd(r.cancelledMs!),
      carTail: r.carTail,
      note: `${reason}${when}`,
      ...(partner && late ? { blocking: true } : {}),
    });
  }

  // 후기 1~3점
  const lowReviews = reviews.filter(
    (v) =>
      v.rating >= 1 &&
      v.rating <= P.lowReviewMax &&
      v.createdMs >= monthStart &&
      v.createdMs < nextStart
  );
  for (const v of lowReviews) {
    misses.push({
      kind: 'review',
      reservationId: v.id,
      ymd: kstYmd(v.createdMs),
      note: `후기 ${v.rating}점`,
    });
  }

  // 앱 거래액 — 에어픽·자체 예약 모두, 그달 맡기고 입고까지 간 것
  const done = rows.filter(
    (r) => r.status !== 'cancelled' && r.departureYmd.startsWith(month) && isCheckedIn(r)
  );
  const amount = done.reduce((sum, r) => sum + (Number.isFinite(r.price) && r.price > 0 ? r.price : 0), 0);
  const ownCount = done.filter((r) => !r.airpick).length;

  const items: CompanyScore['items'] = {
    revisit: { returning: 0, total: 0, points: 0, max: P.points.revisit, applied: false },
    photo: ratioItem(photoOk, photoTotal, P.points.photo),
    parking: ratioItem(parkingOk, checkedIn.length, P.points.parking),
    speed: ratioItem(speedOk, speedTotal, P.points.speed),
    checkout: ratioItem(checkoutOk, checkoutTotal, P.points.checkout),
    review: {
      low: lowReviews.length,
      points: Math.max(0, P.points.review - P.reviewPenalty * lowReviews.length),
      max: P.points.review,
    },
    cancel: {
      count: staffCancels.length,
      weighted: cancelWeighted,
      late: cancelLate,
      onsite: cancelOnsite,
      partnerCount,
      partnerWeighted,
      points: cancelWeighted === 0 ? P.points.cancel : cancelWeighted === 1 ? P.points.cancel / 2 : 0,
      max: P.points.cancel,
    },
    volume: { amount, count: done.length, ownCount, rank: null, points: 0 },
  };

  // 에어픽 재방문 — 전에 이 업체를 에어픽으로 쓴(입고까지 간) 손님이 다시 에어픽으로 온 비율
  const airpickRows = [...history, ...rows].filter(
    (r) => r.airpick && r.status !== 'cancelled' && r.departureYmd
  );
  const visits = airpickRows.filter((r) => r.customerKey);
  const keyed = intakes.filter((r) => r.customerKey);
  let returning = 0;
  for (const r of keyed) {
    const before = visits.some(
      (v) =>
        v.id !== r.id &&
        v.customerKey === r.customerKey &&
        isCheckedIn(v) &&
        `${v.departureYmd} ${v.departureHm}` < `${r.departureYmd} ${r.departureHm}`
    );
    if (before) returning += 1;
  }
  const revisitApplied = month >= P.revisit.fromMonth;
  const revisitPoints =
    !revisitApplied || keyed.length < P.revisit.minIntakes
      ? P.points.revisit
      : Math.min(1, returning / keyed.length / P.revisit.fullRatio) * P.points.revisit;
  items.revisit = {
    returning,
    total: keyed.length,
    points: round1(revisitPoints),
    max: P.points.revisit,
    applied: revisitApplied,
  };

  // 신규 업체 — 에어픽 첫 입고 달부터 2개월
  const firstMonth = airpickRows
    .filter((r) => isCheckedIn(r) || r.departureYmd.startsWith(month))
    .map((r) => r.departureYmd.slice(0, 7))
    .sort()[0];
  const newPartner =
    firstMonth != null && firstMonth >= shiftMonth(month, -(P.newPartnerMonths - 1));

  const computed = round1(
    items.revisit.points +
      items.photo.points +
      items.parking.points +
      items.speed.points +
      items.checkout.points +
      items.review.points +
      items.cancel.points
  );
  const score = newPartner ? P.newPartnerScore : computed;

  const enough = checkedIn.length >= P.minIntakesForRank;
  const ratioPass = (item: RatioItem) => item.total === 0 || item.ok / item.total >= rule.ratio;
  const minimum: CompanyScore['minimum'] = {
    ratio: rule.ratio,
    photo: ratioPass(items.photo),
    parking: ratioPass(items.parking),
    checkoutOpen,
    checkout: checkoutOpen === 0,
    cancelMax: rule.partnerCancels,
    // 임박 취소는 2건으로 세고, 현장 취소는 한 건이라도 미달
    cancel: partnerWeighted <= rule.partnerCancels && cancelOnsite === 0,
  };

  // 건수 기준(출고 미처리·업체 취소)은 표본이 적어도 본다. 비율 기준은 입고 5건부터.
  const minimumApplied = !P.noMinimumMonths.includes(month);
  let status: CompanyScore['status'];
  if (!minimumApplied) status = enough ? 'ranked' : 'few';
  else if (!minimum.checkout || !minimum.cancel) status = 'below';
  // 신규 업체는 입고가 적어도 순위에 넣어 노출받게 한다 (사진·주차 위치 비율 기준은 보지 않음)
  else if (newPartner) status = 'ranked';
  else if (!enough) status = 'few';
  else if (!minimum.photo || !minimum.parking) status = 'below';
  else status = 'ranked';

  misses.sort((a, b) => b.ymd.localeCompare(a.ymd) || a.kind.localeCompare(b.kind));

  return {
    companyId: company.id,
    companyName: company.name,
    month,
    strict,
    newPartner,
    airpickIntakes: intakes.length,
    checkedIn: checkedIn.length,
    items,
    score,
    adjustment: 0,
    minimumApplied,
    minimum,
    rankBy: 'score',
    status,
    rank: null,
    rankedCount: 0,
    weight: status === 'below' ? 0 : 1,
    badge: false,
    misses: misses.slice(0, P.missLimit),
    missTotal: misses.length,
  };
}

/** 정렬: 점수 → 입고 처리 속도 → 후기 → id */
function compareRanked(a: CompanyScore, b: CompanyScore): number {
  return (
    b.score - a.score ||
    b.items.speed.points - a.items.speed.points ||
    b.items.review.points - a.items.review.points ||
    a.companyId.localeCompare(b.companyId)
  );
}

export function computeMonthScores(input: {
  month: string;
  nowMs: number;
  companies: ScoreCompany[];
  reservations: ScoreReservation[];
  reviews: ScoreReview[];
  /** 그달 전 에어픽 예약 (재방문·신규 판단용). 없으면 그달 예약만 본다 */
  history?: ScoreReservation[];
  /** 본사가 업체별로 더하거나 뺀 점수 */
  adjustments?: Record<string, number>;
}): MonthScoreResult {
  const { month, nowMs } = input;
  const byCompany = new Map<string, ScoreReservation[]>();
  for (const r of input.reservations) {
    const list = byCompany.get(r.companyId);
    if (list) list.push(r);
    else byCompany.set(r.companyId, [r]);
  }
  const reviewsByCompany = new Map<string, ScoreReview[]>();
  for (const v of input.reviews) {
    const list = reviewsByCompany.get(v.companyId);
    if (list) list.push(v);
    else reviewsByCompany.set(v.companyId, [v]);
  }

  const historyByCompany = new Map<string, ScoreReservation[]>();
  const seen = new Set(input.reservations.map((r) => r.id));
  for (const r of input.history || []) {
    if (seen.has(r.id)) continue;
    const list = historyByCompany.get(r.companyId);
    if (list) list.push(r);
    else historyByCompany.set(r.companyId, [r]);
  }

  const scores = input.companies.map((c) =>
    scoreCompany(
      c,
      month,
      nowMs,
      byCompany.get(c.id) || [],
      reviewsByCompany.get(c.id) || [],
      historyByCompany.get(c.id) || []
    )
  );

  // 앱 거래액 순위 가산 (같은 금액은 같은 순위)
  const byAmount = scores.filter((s) => s.items.volume.amount > 0).sort(
    (a, b) => b.items.volume.amount - a.items.volume.amount
  );
  byAmount.forEach((s, index) => {
    const prev = byAmount[index - 1];
    const rank =
      prev && prev.items.volume.amount === s.items.volume.amount ? prev.items.volume.rank! : index + 1;
    const points = SCORE_POLICY.volumeBonus[rank - 1] ?? SCORE_POLICY.volumeBonusRest;
    s.items.volume.rank = rank;
    s.items.volume.points = points;
    s.score = round1(s.score + points);
  });

  // 본사 점수 조정 — 순위를 매기기 전에 더한다. 0점 아래·120점 위로는 가지 않는다
  for (const s of scores) {
    const adj = Number(input.adjustments?.[s.companyId]) || 0;
    if (!adj) continue;
    s.adjustment = adj;
    s.score = round1(Math.min(120, Math.max(0, s.score + adj)));
  }

  const volumeOnly = SCORE_POLICY.volumeOnlyMonths.includes(month);
  let ranked: CompanyScore[];
  if (volumeOnly) {
    // 첫 달: 앱 거래액 순서만. 처리 기록 점수는 참고로만 남긴다.
    ranked = [...byAmount];
    for (const s of scores) {
      s.rankBy = 'volume';
      s.status = s.items.volume.amount > 0 ? 'ranked' : 'few';
    }
    ranked.forEach((s, index) => {
      s.rank = index + 1;
      s.weight = rankWeight(index);
      s.badge = false;
    });
  } else {
    ranked = scores.filter((s) => s.status === 'ranked').sort(compareRanked);
    ranked.forEach((s, index) => {
      s.rank = index + 1;
      const top = s.score >= SCORE_POLICY.topWeightMinScore;
      s.weight = top ? rankWeight(index) : 1;
      s.badge = index === 0 && top;
    });
  }
  for (const s of scores) s.rankedCount = ranked.length;

  const order = { ranked: 0, few: 1, below: 2 } as const;
  scores.sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      (a.rank ?? 99) - (b.rank ?? 99) ||
      b.score - a.score ||
      a.companyName.localeCompare(b.companyName, 'ko')
  );

  return { month, strict: isStrictMonth(month), rankBy: volumeOnly ? 'volume' : 'score', companies: scores };
}
