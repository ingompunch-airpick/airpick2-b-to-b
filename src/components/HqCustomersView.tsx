import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Search, UserRoundSearch } from 'lucide-react';
import type { Company, Reservation } from '../types';
import {
  lookupHqCustomer,
  type HqCustomerLookupResult,
} from '../lib/adminCustomerLookup';
import { isAirpickHeadquarters } from '../constants/platform';
import { statusToLabel } from '../utils/reservationStatus';
import { formatPhoneDisplay } from '../utils/phone';
import { displayBookingNo } from '../utils/bookingNo';
import { alimtalkEntries } from '../utils/alimtalkStatus';
import {
  fetchMemberCard,
  fetchPointEntries,
  fetchReviewsByReservationIds,
  type MemberCard,
  type PointEntryRow,
} from '../lib/membersAdmin';
import HqMembersView, { PointAdjustForm, POINT_TYPE_LABEL } from './HqMembersView';
function formatWhen(raw?: string): string {
  const t = String(raw || '').trim();
  if (!t) return '-';
  const d = new Date(t);
  if (Number.isNaN(d.getTime())) return t.slice(0, 16);
  return d.toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function money(n: number): string {
  return `${Math.max(0, Math.trunc(n || 0)).toLocaleString('ko-KR')}원`;
}

function companyVisitEntries(
  customer: { visits?: Record<string, number>; companyIds?: string[] } | null
): Array<[string, number]> {
  if (!customer?.visits) return [];
  return Object.entries(customer.visits)
    .filter(([, count]) => Number(count) > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'));
}

interface HqCustomersViewProps {
  companies: Company[];
  onOpenReservation?: (res: Reservation) => void;
  /** 「카카오 회원」 메뉴로 들어오면 회원 목록 탭부터 */
  initialTab?: 'lookup' | 'members';
  /** 바뀌면 마지막 검색을 조용히 다시 읽는다 (예약 상세에서 저장한 뒤 예전 값이 보이지 않게) */
  refreshKey?: number;
}

/** 조회한 손님의 카카오 회원 카드 — 회원 정보 · 포인트 잔액·기록 · 지급/회수 */
function MemberSection({ uid }: { uid: string }) {
  const [card, setCard] = useState<MemberCard | null>(null);
  const [entries, setEntries] = useState<PointEntryRow[] | null>(null);
  const [error, setError] = useState('');

  const load = () => {
    setError('');
    void Promise.all([fetchMemberCard(uid), fetchPointEntries(uid)])
      .then(([c, e]) => {
        setCard(c);
        setEntries(e);
      })
      .catch((err) => setError(err instanceof Error ? err.message : '회원 정보를 불러오지 못했어요.'));
  };
  useEffect(load, [uid]);

  if (error) return <p className="text-[13px] font-bold text-rose-300">{error}</p>;
  if (!card) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-zinc-500">
        <Loader2 size={14} className="animate-spin" /> 회원 정보 불러오는 중…
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3 py-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-[14px] font-black text-white">
            카카오 회원{card.name ? ` · ${card.name}` : ''}
            {card.deleted ? <span className="ml-1.5 text-[12px] text-rose-300">탈퇴</span> : null}
          </p>
          <p className="text-[12px] font-bold text-zinc-500">
            가입 {formatWhen(card.createdAt)}
            {card.marketingOptIn ? ' · 광고 수신 동의' : ''}
          </p>
        </div>
        <div className="text-right">
          <p className="text-[12px] font-bold text-zinc-500">포인트</p>
          <p className="text-[16px] font-black text-amber-300 font-mono">{card.pointBalance.toLocaleString()}P</p>
        </div>
      </div>
      {entries && entries.length > 0 ? (
        <ul className="space-y-0.5 text-[12px] text-zinc-400">
          {entries.slice(0, 8).map((e) => (
            <li key={e.id} className="flex justify-between gap-2">
              <span className="truncate">
                {(e.at || '').slice(5, 10).replace('-', '/')} · {POINT_TYPE_LABEL[e.type] || e.type}
                {e.reason ? ` · ${e.reason}` : ''}
              </span>
              <span className={`shrink-0 font-mono ${e.won >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                {e.won >= 0 ? '+' : ''}
                {e.won.toLocaleString()}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12px] font-bold text-zinc-600">포인트 기록 없음</p>
      )}
      {!card.deleted ? (
        <PointAdjustForm uid={uid} balance={card.pointBalance} onDone={() => load()} />
      ) : null}
    </div>
  );
}

export default function HqCustomersView({
  companies,
  onOpenReservation,
  initialTab = 'lookup',
  refreshKey = 0,
}: HqCustomersViewProps) {
  const [tab, setTab] = useState<'lookup' | 'members'>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<HqCustomerLookupResult | null>(null);
  const [searched, setSearched] = useState(false);

  const companyNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of companies) {
      if (!c.id || isAirpickHeadquarters(c.id)) continue;
      map.set(c.id, String(c.name || c.id));
    }
    return map;
  }, [companies]);

  const [reviewsByRes, setReviewsByRes] = useState<Record<string, { rating: number; status: string }>>({});
  const memberUids = useMemo(() => {
    const set = new Set<string>();
    for (const r of result?.reservations || []) {
      if (r.memberProvider === 'kakao' && r.userId && r.userId !== 'guest') set.add(r.userId);
    }
    return [...set];
  }, [result]);
  useEffect(() => {
    const ids = (result?.reservations || []).map((r) => r.id || '').filter(Boolean);
    if (!ids.length) {
      setReviewsByRes({});
      return;
    }
    let cancelled = false;
    fetchReviewsByReservationIds(ids)
      .then((map) => !cancelled && setReviewsByRes(map))
      .catch(() => !cancelled && setReviewsByRes({}));
    return () => {
      cancelled = true;
    };
  }, [result]);

  /** 마지막으로 결과가 나온 검색어 — 입력칸을 고쳐도 다시 읽기는 이 검색어로 */
  const lastQueryRef = useRef('');

  // 예약 상세 창이 닫히면 마지막 검색을 다시 읽는다. 실패하면 지금 화면을 그대로 둔다.
  useEffect(() => {
    if (!refreshKey || !lastQueryRef.current) return;
    let cancelled = false;
    lookupHqCustomer(lastQueryRef.current)
      .then((data) => {
        if (!cancelled) setResult(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  const runSearch = async () => {
    setLoading(true);
    setError('');
    setSearched(true);
    try {
      const data = await lookupHqCustomer(query);
      lastQueryRef.current = query;
      setResult(data);
    } catch (err) {
      lastQueryRef.current = '';
      setResult(null);
      setError(err instanceof Error ? err.message : '조회에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const tabs = (
    <div className="grid grid-cols-2 gap-1 p-1 bg-[#1C1C1E] rounded-xl border border-neutral-800/50">
      {(
        [
          ['lookup', '조회'],
          ['members', '카카오 회원'],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={() => setTab(id)}
          className={`py-2 rounded-lg text-[13px] font-black ${
            tab === id ? 'bg-amber-500 text-neutral-950' : 'text-zinc-500'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );

  if (tab === 'members') {
    return (
      <div className="min-h-screen bg-neutral-950 text-white p-4 pb-24 font-sans space-y-4 animate-fade-in">
        {tabs}
        <HqMembersView embedded />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-neutral-950 text-white p-4 pb-24 font-sans space-y-5 animate-fade-in">
      {tabs}
      <div className="flex flex-col gap-3 bg-neutral-900/40 p-5 rounded-[22px] border border-neutral-900/60 shadow-md">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-gradient-to-br from-emerald-500 to-emerald-600 rounded-[18px] text-zinc-950 shadow-lg shadow-emerald-500/10">
            <UserRoundSearch size={24} className="stroke-[2.5]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-[15px] font-black tracking-tight text-white">고객</h2>
              <span className="text-[12px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-2 py-0.5 rounded-lg font-black">
                본사
              </span>
            </div>
            <p className="text-[13px] text-zinc-500 mt-0.5">휴대폰 · 이름(+날짜 12/20) · 차량번호 끝 4자리 · 예약번호</p>
          </div>
        </div>

        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
        >
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="010-1234-5678 · 홍길동 12/20 · 3456 · AP-1201-K7PQ"
              autoCapitalize="characters"
              className="w-full rounded-2xl border border-neutral-800 bg-[#1C1C1E] pl-9 pr-3 py-2.5 text-[15px] text-white placeholder:text-zinc-600 outline-none focus:border-emerald-500/40"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="shrink-0 px-4 py-2.5 rounded-2xl bg-emerald-500 text-neutral-950 text-[13px] font-black disabled:opacity-50"
          >
            {loading ? '조회…' : '조회'}
          </button>
        </form>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-[13px] font-bold text-rose-300">
          {error}
        </div>
      )}

      {loading && (
        <div className="flex items-center justify-center gap-2 py-12 text-zinc-500 text-[15px] font-bold">
          <Loader2 size={16} className="animate-spin" />
          조회 중…
        </div>
      )}

      {!loading && searched && result && (
        <div className="space-y-4">
          <section className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-[15px] font-black text-white">
                  {result.customer?.nameLast ||
                    result.reservations.find((r) => String(r.userName || '').trim())?.userName ||
                    '이름 미확인'}
                </h3>
                <p className="text-[13px] text-zinc-500 font-mono mt-0.5">
                  {result.phoneDisplay}
                </p>
              </div>
              {result.customer ? (
                <span className="text-[12px] font-black px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 border border-emerald-500/25">
                  업체별 방문
                </span>
              ) : (
                <span className="text-[12px] font-black px-2 py-1 rounded-lg bg-zinc-500/15 text-zinc-400 border border-zinc-500/25">
                  고객 문서 없음
                </span>
              )}
            </div>

            {result.customer ? (
              <div className="grid grid-cols-2 gap-2 text-[13px]">
                <div className="rounded-xl border border-neutral-800/80 bg-neutral-950/40 px-2.5 py-2">
                  <p className="text-zinc-500 font-bold mb-0.5">첫 방문</p>
                  <p className="font-bold text-zinc-200">{formatWhen(result.customer.firstAt)}</p>
                </div>
                <div className="rounded-xl border border-neutral-800/80 bg-neutral-950/40 px-2.5 py-2">
                  <p className="text-zinc-500 font-bold mb-0.5">최근 방문</p>
                  <p className="font-bold text-zinc-200">{formatWhen(result.customer.lastAt)}</p>
                </div>
                <div className="col-span-2 rounded-xl border border-neutral-800/80 bg-neutral-950/40 px-2.5 py-2">
                  <p className="text-zinc-500 font-bold mb-1">업체별 방문</p>
                  <div className="flex flex-wrap gap-1.5">
                    {companyVisitEntries(result.customer).length === 0 ? (
                      <span className="text-zinc-500">기록 없음</span>
                    ) : (
                      companyVisitEntries(result.customer).map(([id, count]) => (
                        <span
                          key={id}
                          className="px-2 py-0.5 rounded-md bg-neutral-900 border border-neutral-700 text-zinc-300 font-bold"
                        >
                          {companyNameById.get(id) || id} {count}회
                        </span>
                      ))
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-zinc-500 font-bold">방문 기록 없음</p>
            )}
            {memberUids.map((uid) => (
              <MemberSection key={uid} uid={uid} />
            ))}
          </section>

          <section className="space-y-2">
            <h4 className="text-[13px] font-black text-zinc-400 px-1">
              예약 이력 ({result.reservations.length})
            </h4>
            {result.reservations.length === 0 ? (
              <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-8 text-center text-[15px] text-zinc-500 font-bold">
                예약이 없습니다.
              </div>
            ) : (
              result.reservations.map((res) => (
                <article
                  key={res.id}
                  className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] p-4 space-y-2"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[15px] font-black text-white truncate">
                        {res.companyName || companyNameById.get(res.companyId) || res.companyId}
                      </p>
                      <p className="text-[13px] text-zinc-500 mt-0.5">
                        {res.carNumber || '차량미상'}
                        {res.userName ? ` · ${res.userName}` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 text-[12px] font-black px-2 py-1 rounded-lg bg-neutral-900 border border-neutral-700 text-zinc-300">
                      {statusToLabel(res.status, 'admin')}
                    </span>
                  </div>
                  <p className="text-[13px] text-zinc-400 font-bold">
                    {(res.departureDate || '-').slice(5)} {res.departureTime || ''}
                    {' → '}
                    {(res.arrivalDate || '-').slice(5)} {res.arrivalTime || ''}
                    <span className="text-zinc-600"> · </span>
                    {money(res.totalPrice || 0)}
                  </p>
                  {(() => {
                    const review = res.id ? reviewsByRes[res.id] : undefined;
                    const talks = alimtalkEntries(res);
                    if (!review && talks.length === 0) return null;
                    return (
                      <div className="flex flex-wrap gap-1.5 text-[12px] font-black">
                        {review ? (
                          <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                            후기 ★{review.rating}
                            {review.status !== 'published' ? ' · 숨김' : ''}
                          </span>
                        ) : null}
                        {talks.map((t) => (
                          <span
                            key={t.event}
                            className={`rounded-md border px-1.5 py-0.5 ${
                              t.ok
                                ? 'border-emerald-500/25 text-emerald-300/90'
                                : 'border-rose-500/40 text-rose-300'
                            }`}
                          >
                            {t.label} {t.ok ? '✓' : '✗'}
                          </span>
                        ))}
                      </div>
                    );
                  })()}
                  <div className="flex items-center gap-2">
                    <p className="text-[13px] text-zinc-600 font-mono truncate mr-auto">
                      {displayBookingNo(res) ? (
                        <span className="text-zinc-300 font-bold">{displayBookingNo(res)}</span>
                      ) : (
                        res.id
                      )}
                    </p>
                    {onOpenReservation && (
                      <button
                        type="button"
                        onClick={() => onOpenReservation(res)}
                        className="text-[13px] font-black text-emerald-400 underline underline-offset-2"
                      >
                        상세
                      </button>
                    )}
                  </div>
                </article>
              ))
            )}
          </section>
        </div>
      )}

      {!loading && searched && !result && !error && (
        <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-8 text-center text-[15px] text-zinc-500 font-bold">
          결과가 없습니다.
        </div>
      )}

      {!loading && !searched && (
        <p className="text-center text-[13px] text-zinc-600 font-bold px-4">
          예: {formatPhoneDisplay('01012345678')}
        </p>
      )}
    </div>
  );
}
