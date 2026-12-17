/**
 * 견적 주소(/quote) 응답 만들기 — 사람·AI가 같이 읽는 글자 페이지와 JSON.
 * 스크립트 없는 페이지다. 주소에서 받은 값은 검사를 통과한 날짜·터미널·업체 ID만 쓰고, 그대로 찍지 않는다.
 * 문구 규칙: 추천·최저가·보장 표현을 쓰지 않는다. 금액순으로만 보여 준다.
 */
import type { Handoff, Quote } from './quote';
import { bookingPath, type Lot, type QuoteQueryError, type QuoteRow, type QuoteSearch } from './quoteList';

const SITE = 'https://www.에어픽.kr';
/** 한글 주소를 못 여는 도구용 — 같은 사이트 */
const SITE_PUNYCODE = 'https://www.xn--oh5b1bw17d.kr';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

const NOTES = [
  '금액은 이 일정의 총액이에요. 야간·2터미널·맡기는 방식 추가요금이 들어 있어요.',
  '이 일정에 만차인 업체는 금액 없이 따로 적었어요. 남은 자리와 금액은 예약 화면에서 마지막으로 확인돼요.',
  '결제는 현장 결제예요. 온라인 결제는 준비 중이에요.',
  '출국과 귀국 터미널이 다르면 예약 화면에서 귀국 터미널을 따로 골라요. 한쪽이라도 2터미널이면 2터미널 추가요금이 한 번 붙는 업체가 있어요.',
  '에어픽과 입점 업체는 인천국제공항공사가 지정한 공식 주차대행 업체가 아니에요. 에어픽은 사설 주차대행을 비교·예약하는 중개 서비스예요.',
  '이름·연락처·차량번호는 주소에 넣지 않아요. 손님이 예약 화면에서 직접 입력해요.',
];

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 예약할 수 있는 줄인지 — 만차 표시가 없으면 가능으로 본다 */
function isOpenRow(row: QuoteRow): boolean {
  return row.available !== false;
}

export function won(n: number): string {
  return `${Math.round(n).toLocaleString('ko-KR')}원`;
}

function dateLabel(ymd: string, time: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const day = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}년 ${m}월 ${d}일(${day}) ${time}`;
}

export function terminalLabel(t: string): string {
  return t === 'T2' ? '2터미널' : '1터미널';
}

export function lotLabel(lot: Lot): string {
  return lot === 'indoor' ? '실내' : '야외';
}

export function handoffLabel(handoff: Handoff): string {
  return handoff === 'face' ? '출국장 앞에서 기사에게 맡기기' : '단기주차장에 직접 세우기';
}

/** 금액 내역 한 줄 — 0원인 항목은 적지 않는다 */
export function breakdownText(q: Quote): string {
  const parts = [`기본 ${q.baseDays}일 ${won(q.basePrice)}`];
  if (q.extraDays > 0 && q.extraAmount > 0) parts.push(`추가 ${q.extraDays}일 ${won(q.extraAmount)}`);
  if (q.nightSurcharge > 0) {
    const when = q.nightParts.map((p) => (p === 'in' ? '맡길 때' : '찾을 때')).join('·');
    parts.push(`야간 ${won(q.nightSurcharge)}${when ? `(${when})` : ''}`);
  }
  if (q.t2Surcharge > 0) parts.push(`2터미널 ${won(q.t2Surcharge)}`);
  if (q.peakSurcharge > 0) parts.push(`성수기 ${won(q.peakSurcharge)}`);
  if (q.valetFee > 0) parts.push(`출국장 인계 ${won(q.valetFee)}`);
  if (q.dropFee > 0) parts.push(`단기주차장 입고 ${won(q.dropFee)}`);
  return parts.join(' + ');
}

function checkedAtLabel(now: Date): string {
  const p = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string) => p.find((x) => x.type === type)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} (한국 시간)`;
}

function scopeLabel(search: QuoteSearch): string {
  const t = search.terminals.length === 1 ? terminalLabel(search.terminals[0]) : '1·2터미널';
  const l = search.lots.length === 1 ? lotLabel(search.lots[0]) : '실내·야외';
  return `${t} ${l}`;
}

function quoteQueryString(search: QuoteSearch): string {
  const parts: string[] = [];
  if (search.terminals.length === 1) parts.push(`terminal=${search.terminals[0]}`);
  if (search.lots.length === 1) parts.push(`parking=${search.lots[0]}`);
  parts.push(`in=${search.inDate}T${search.inTime}`, `out=${search.outDate}T${search.outTime}`);
  if (search.partnerId) parts.push(`partner=${encodeURIComponent(search.partnerId)}`);
  return parts.join('&');
}

/** 주소가 틀렸을 때 보여 줄 올바른 예시 — 오늘 2주 뒤, 3일 뒤 찾기 */
export function exampleQuoteUrl(todayYmd: string, base = SITE): string {
  const [y, m, d] = todayYmd.split('-').map(Number);
  const ymd = (offset: number) => new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
  return `${base}/quote?terminal=T1&parking=indoor&in=${ymd(14)}T10:00&out=${ymd(17)}T10:00`;
}

// ── JSON ────────────────────────────────────────────────────────────────

export function renderQuoteJson(search: QuoteSearch, rows: QuoteRow[], now: Date): Record<string, unknown> {
  return {
    service: '에어픽 — 인천공항 사설 주차대행 비교·예약',
    checkedAt: checkedAtLabel(now),
    currency: 'KRW',
    query: {
      terminals: search.terminals,
      parking: search.lots,
      in: `${search.inDate}T${search.inTime}`,
      out: `${search.outDate}T${search.outTime}`,
      days: rows[0]?.quote.days ?? null,
      timeAssumed: search.timeAssumed,
      partner: search.partnerId || null,
    },
    partners: rows.filter(isOpenRow).map((row) => ({
      available: true,
      id: row.companyId,
      name: row.name,
      terminal: row.terminal,
      parking: row.lot,
      total: row.quote.total,
      breakdown: {
        days: row.quote.days,
        baseDays: row.quote.baseDays,
        basePrice: row.quote.basePrice,
        extraDays: row.quote.extraDays,
        extraAmount: row.quote.extraAmount,
        nightSurcharge: row.quote.nightSurcharge,
        t2Surcharge: row.quote.t2Surcharge,
        peakSurcharge: row.quote.peakSurcharge,
        curbsideFee: row.quote.valetFee,
        dropOffFee: row.quote.dropFee,
        text: breakdownText(row.quote),
      },
      handoff: row.handoff === 'face' ? 'curbside' : 'drop-off',
      handoffText: handoffLabel(row.handoff),
      bookingUrl: `${SITE}${bookingPath(row, search)}`,
      partnerPage: `${SITE}/partners/${encodeURIComponent(row.companyId)}/`,
    })),
    soldOut: rows
      .filter((row) => !isOpenRow(row))
      .map((row) => ({
        available: false,
        id: row.companyId,
        name: row.name,
        terminal: row.terminal,
        parking: row.lot,
        status: '만차',
        partnerPage: `${SITE}/partners/${encodeURIComponent(row.companyId)}/`,
      })),
    sortedBy: 'total_asc',
    notes: NOTES,
    pageUrl: `${SITE}/quote?${quoteQueryString(search)}`,
    contact: { phone: '0507-1328-5746', hours: '09:00-18:00', kakao: 'https://pf.kakao.com/_lxhEnn' },
  };
}

export function renderQuoteErrorJson(error: QuoteQueryError, todayYmd: string): Record<string, unknown> {
  return {
    error: error.code,
    message: error.message,
    format: `${SITE}/api/quote?terminal={T1|T2}&parking={indoor|outdoor}&in={YYYY-MM-DDTHH:mm}&out={YYYY-MM-DDTHH:mm}`,
    example: exampleQuoteUrl(todayYmd).replace('/quote?', '/api/quote?'),
    notes: ['terminal·parking 은 빼면 양쪽을 다 보여 줘요.', '시각은 한국 시간이에요.', NOTES[5]],
  };
}

// ── HTML ────────────────────────────────────────────────────────────────

function pageShell(title: string, body: string): string {
  return `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="theme-color" content="#0f1a2e" />
    <meta name="robots" content="noindex, follow" />
    <title>${esc(title)}</title>
    <link rel="canonical" href="${SITE}/pricing/" />
    <link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png?v=8" />
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css" />
    <link rel="stylesheet" href="/seo.css?v=20261129c" />
    <style>
      .quote-total { font-size: 1.35rem; font-weight: 800; color: var(--ink); }
      .quote-row p { overflow-wrap: anywhere; }
    </style>
  </head>
  <body>
    <div class="wrap">
      <header class="page-bar">
        <a class="page-bar-back" href="/" aria-label="에어픽 홈">
          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
        </a>
        <p class="page-bar-title">일정별 요금</p>
      </header>
      <nav class="topnav" aria-label="사이트 메뉴">
        <a class="brand" href="/">에어픽</a>
        <a href="/">주차대행 비교</a>
        <a href="/pricing/">요금 안내</a>
        <a href="/partners/">입점 업체</a>
      </nav>
${body}
      <p class="footer-note">
        에어픽 · 사업자등록번호 776-32-01655 · 통신판매업 신고번호 2026-인천영종-0355 · 고객센터 0507-1328-5746 (09:00~18:00) ·
        <a href="/about/">소개·사업자 정보</a> · <a href="/terms/">이용약관</a> · <a href="/privacy/">개인정보처리방침</a> · <a href="/refund/">취소·환불 정책</a>
      </p>
    </div>
  </body>
</html>
`;
}

function rowHtml(row: QuoteRow, search: QuoteSearch): string {
  const book = bookingPath(row, search);
  return `        <div class="card quote-row">
          <h3><a href="/partners/${esc(encodeURIComponent(row.companyId))}/">${esc(row.name)}</a></h3>
          <p><span class="quote-total">${won(row.quote.total)}</span> · ${terminalLabel(row.terminal)} · ${lotLabel(row.lot)} · ${row.quote.days}일</p>
          <p>내역: ${esc(breakdownText(row.quote))}</p>
          <p>맡기는 곳: ${handoffLabel(row.handoff)}</p>
          <p><a class="cta" href="${esc(book)}">${esc(row.name)} 예약 화면 열기</a></p>
          <p class="muted">예약 주소: ${esc(`${SITE}${book}`)}</p>
        </div>`;
}

export function renderQuoteHtml(search: QuoteSearch, rows: QuoteRow[], now: Date): string {
  const days = rows[0]?.quote.days;
  const open = rows.filter(isOpenRow);
  const soldOut = rows.filter((row) => !isOpenRow(row));
  const period = `${dateLabel(search.inDate, search.inTime)} 맡김 ~ ${dateLabel(search.outDate, search.outTime)} 찾음`;
  const title = `인천공항 ${scopeLabel(search)} 주차대행 요금 — ${search.inDate} ~ ${search.outDate} | 에어픽`;
  const assumed = search.timeAssumed
    ? `\n        <p class="note">주소에 시각이 없어 ${search.inTime} 맡김·${search.outTime} 찾음으로 계산했어요. 밤이나 새벽이면 야간 요금이 붙을 수 있으니 시각을 넣어 다시 확인해 주세요.</p>`
    : '';
  const list = open.length
    ? open.map((row) => rowHtml(row, search)).join('\n')
    : `        <div class="card">
          <p>이 조건으로 예약할 수 있는 업체가 지금은 없어요.${soldOut.length ? ' 아래 업체는 이 일정에 만차예요.' : ''}</p>
          <p><a href="/pricing/">요금 안내</a> · <a href="/">일정 넣고 업체 보기</a></p>
        </div>`;
  const soldOutHtml = soldOut.length
    ? `
      <section class="section" id="sold-out">
        <h2>이 일정에 만차인 곳</h2>
        <ul>
${soldOut
  .map(
    (row) =>
      `          <li><a href="/partners/${esc(encodeURIComponent(row.companyId))}/">${esc(row.name)}</a> · ${terminalLabel(row.terminal)} · ${lotLabel(row.lot)} · 만차</li>`
  )
  .join('\n')}
        </ul>
        <p class="muted">날짜나 시각을 바꾸면 자리가 있을 수 있어요.</p>
      </section>
`
    : '';
  const body = `
      <header class="hero">
        <p class="eyebrow">인천공항 주차대행 · 일정별 요금</p>
        <h1>인천공항 ${esc(scopeLabel(search))} 주차대행 요금</h1>
        <p class="answer">${esc(period)}${days ? ` (${days}일)` : ''}</p>
        <p>${
          open.length
            ? `이 일정에 예약할 수 있는 에어픽 입점 사설 주차대행 업체 ${new Set(open.map((r) => r.companyId)).size}곳의 총액이에요. 금액이 낮은 순서로 적었어요.`
            : '에어픽에 입점한 사설 주차대행 업체의 일정별 총액을 보여 주는 페이지예요.'
        }</p>
        <p class="muted">확인 시각: ${esc(checkedAtLabel(now))}</p>${assumed}
      </header>

      <section class="section" id="quotes">
        <h2>업체별 총액</h2>
${list}
      </section>
${soldOutHtml}
      <section class="section" id="notes">
        <h2>알아 둘 것</h2>
        <ul>
${NOTES.map((n) => `          <li>${esc(n)}</li>`).join('\n')}
        </ul>
      </section>

      <section class="section" id="how">
        <h2>다른 일정으로 보기</h2>
        <p>주소의 날짜와 시각을 바꾸면 그 일정의 요금이 나와요. terminal(T1·T2)과 parking(indoor·outdoor)을 빼면 양쪽을 다 보여 줘요.</p>
        <p style="overflow-wrap:anywhere"><code>${esc(`${SITE}/quote?${quoteQueryString(search)}`)}</code></p>
        <p class="muted">한글 주소를 열지 못하는 도구는 ${esc(SITE_PUNYCODE)}/quote 로 같은 칸을 쓰면 돼요. 기계가 읽는 자료(JSON)는 /api/quote 예요. <a href="/ai-booking/">AI 예약 안내</a></p>
      </section>
`;
  return pageShell(title, body);
}

export function renderQuoteErrorHtml(error: QuoteQueryError, todayYmd: string): string {
  const example = exampleQuoteUrl(todayYmd);
  const body = `
      <header class="hero">
        <p class="eyebrow">인천공항 주차대행 · 일정별 요금</p>
        <h1>일정을 넣으면 업체별 요금이 나와요</h1>
        <p class="answer">${esc(error.message)}</p>
      </header>

      <section class="section" id="how">
        <h2>주소 쓰는 법</h2>
        <p style="overflow-wrap:anywhere"><code>${esc(example)}</code></p>
        <ul>
          <li>in: 차를 맡기는 시각, out: 차를 찾는 시각 (한국 시간, 2027-01-15T10:00 형식)</li>
          <li>terminal: T1 또는 T2, parking: indoor(실내) 또는 outdoor(야외). 빼면 양쪽을 다 보여 줘요.</li>
          <li>맡기는 날은 오늘부터 6개월 안, 한 번에 최대 90일이에요.</li>
          <li>${esc(NOTES[5])}</li>
        </ul>
        <p><a class="cta" href="/pricing/">요금 안내 보기</a> <a class="cta secondary" href="/">일정 넣고 업체 보기</a></p>
      </section>
`;
  return pageShell('인천공항 주차대행 일정별 요금 | 에어픽', body);
}
