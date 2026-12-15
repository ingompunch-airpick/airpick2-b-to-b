import { normalizeFlightId } from './flightId';

export type IncheonArrival = {
  flightId: string;
  normalizedFlightId: string;
  masterFlightId: string;
  scheduleHhmm: string;
  estimatedHhmm: string;
  remark: string;
  airline: string;
  terminalId: string;
  /** 예정 날짜 YYYY-MM-DD — 공항 자료에 날짜가 붙어 올 때만. 없으면 '' (오늘로 본다) */
  scheduleYmd: string;
  /** 출발 공항 이름(예: 오사카/간사이) */
  originAirport: string;
};

type ApiItem = Record<string, unknown>;

function asString(v: unknown): string {
  if (v == null) return '';
  return String(v).trim();
}

function unwrapItems(payload: unknown): ApiItem[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;
  const response = (root.response as Record<string, unknown> | undefined) || root;
  const body = (response.body as Record<string, unknown> | undefined) || response;
  const items = body.items as Record<string, unknown> | ApiItem[] | undefined;

  if (Array.isArray(items)) return items.filter(Boolean) as ApiItem[];
  if (items && typeof items === 'object') {
    const item = (items as Record<string, unknown>).item;
    if (Array.isArray(item)) return item.filter(Boolean) as ApiItem[];
    if (item && typeof item === 'object') return [item as ApiItem];
  }
  return [];
}

function parseArrival(raw: ApiItem): IncheonArrival | null {
  const flightId = asString(raw.flightId || raw.flight_id);
  if (!flightId) return null;
  const scheduleDigits = asString(raw.scheduleDateTime).replace(/\D/g, '');
  const scheduleHhmm = scheduleDigits.slice(-4);
  const scheduleYmd =
    scheduleDigits.length === 12
      ? `${scheduleDigits.slice(0, 4)}-${scheduleDigits.slice(4, 6)}-${scheduleDigits.slice(6, 8)}`
      : '';
  const estimatedRaw = asString(raw.estimatedDateTime).replace(/\D/g, '');
  const estimatedHhmm = estimatedRaw.slice(-4) || scheduleHhmm;
  const masterFlightId = asString(raw.masterflightid || raw.masterFlightId);

  return {
    flightId,
    normalizedFlightId: normalizeFlightId(flightId),
    masterFlightId,
    scheduleHhmm,
    estimatedHhmm,
    remark: asString(raw.remark),
    airline: asString(raw.airline),
    terminalId: asString(raw.terminalId || raw.terminalid),
    scheduleYmd,
    originAirport: asString(raw.airport || raw.airportCode),
  };
}

function buildServiceUrl(serviceKey: string, params: Record<string, string>): string {
  const base =
    'https://apis.data.go.kr/B551177/StatusOfPassengerFlightsOdp/getPassengerArrivalsOdp';
  const qs = new URLSearchParams({ type: 'json', lang: 'K', ...params });
  // 공공데이터 키는 이미 URL-인코딩된 경우가 많음 → 이중 인코딩 방지
  if (/%[0-9A-Fa-f]{2}/.test(serviceKey)) {
    return `${base}?serviceKey=${serviceKey}&${qs.toString()}`;
  }
  qs.set('serviceKey', serviceKey);
  return `${base}?${qs.toString()}`;
}

/**
 * 인천공항 당일 도착편 현황 (다국어 API).
 * from/to 미지정 시 0000–2400 전체.
 */
export async function fetchIncheonArrivals(params: {
  serviceKey: string;
  fromTime?: string;
  toTime?: string;
  flightId?: string;
}): Promise<IncheonArrival[]> {
  const { serviceKey, fromTime = '0000', toTime = '2400', flightId } = params;
  if (!serviceKey.trim()) throw new Error('DATA_GO_KR_SERVICE_KEY missing');

  const query: Record<string, string> = {
    from_time: fromTime,
    to_time: toTime,
  };
  if (flightId) query.flight_id = flightId;

  const url = buildServiceUrl(serviceKey.trim(), query);
  const res = await fetch(url, {
    method: 'GET',
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(`Incheon arrivals HTTP ${res.status}`);
  }

  const json = (await res.json()) as Record<string, unknown>;
  const header =
    ((json.response as Record<string, unknown> | undefined)?.header as
      | Record<string, unknown>
      | undefined) || (json.header as Record<string, unknown> | undefined);
  const resultCode = asString(header?.resultCode);
  if (resultCode && resultCode !== '00') {
    throw new Error(
      `Incheon arrivals API ${resultCode}: ${asString(header?.resultMsg) || 'unknown'}`
    );
  }

  return unwrapItems(json)
    .map(parseArrival)
    .filter((x): x is IncheonArrival => Boolean(x));
}

/** 인천 API remark — 도착(게이트 도착) 시 true. 착륙만은 제외(승객 하기 전). */
export function isFlightArrived(remark: string): boolean {
  const r = String(remark || '').trim();
  if (!r) return false;
  if (r.includes('결항') || r.includes('회항')) return false;
  return r.includes('도착');
}

/** 편명(및 마스터 편명)으로 매칭 */
export function findArrivalForFlight(
  arrivals: IncheonArrival[],
  rawFlightId: string
): IncheonArrival | null {
  const key = normalizeFlightId(rawFlightId);
  if (!key) return null;
  const exact =
    arrivals.find((a) => a.normalizedFlightId === key) ||
    arrivals.find((a) => normalizeFlightId(a.masterFlightId) === key);
  return exact || null;
}

/**
 * 예약 한 건에 맞는 도착편 찾기.
 * - 같은 편명은 매일 있으므로, 공항 자료에 날짜가 있으면 예약의 찾는 날짜와 같은 날 편만 본다.
 *   날짜가 없는 자료는 오늘 편으로 본다 → 어제·내일 예약은 날짜가 붙은 자료에서만 맞춰진다.
 * - 아시아나(OZ) 편명이 대한항공(KE)으로 바뀐 뒤(12/17~): OZ 로 못 찾으면, 같은 날 KE 편 중
 *   예정 도착 시각이 예약의 찾는 시각과 똑같은 편이 딱 하나일 때만 그 편으로 본다.
 *   여럿이면 여행지(destination)가 출발 공항 이름에 들어 있는 편으로 좁히고, 그래도 하나가 아니면 맞추지 않는다.
 * - 한 번 맞춘 편명(trackedFlight)은 다음부터 그대로 쓴다 (찾는 시각이 예상 시각으로 바뀌어도 놓치지 않게).
 */
export function matchArrivalForReservation(
  arrivals: IncheonArrival[],
  r: {
    flightRaw: string;
    arrivalDate: string;
    arrivalTime: string;
    today: string;
    trackedFlight?: string;
    destination?: string;
  }
): IncheonArrival | null {
  const pool = arrivals.filter((a) => (a.scheduleYmd || r.today) === r.arrivalDate);
  const direct = findArrivalForFlight(pool, r.flightRaw);
  if (direct) return direct;

  const isOz = normalizeFlightId(r.flightRaw).startsWith('OZ');
  if (!isOz) return null;
  if (r.trackedFlight) {
    const tracked = findArrivalForFlight(pool, r.trackedFlight);
    if (tracked) return tracked;
  }
  const hhmm = String(r.arrivalTime || '').replace(/\D/g, '').slice(0, 4);
  if (hhmm.length !== 4) return null;
  const keSameTime = pool.filter(
    (a) => a.normalizedFlightId.startsWith('KE') && a.scheduleHhmm === hhmm
  );
  if (keSameTime.length === 1) return keSameTime[0];
  const place = String(r.destination || '').trim();
  if (keSameTime.length > 1 && place.length >= 2) {
    const byPlace = keSameTime.filter((a) => a.originAirport.includes(place));
    if (byPlace.length === 1) return byPlace[0];
  }
  return null;
}
