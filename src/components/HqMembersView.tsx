import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Search, UsersRound } from 'lucide-react';
import {
  adjustMemberPoints,
  fetchKakaoMembers,
  fetchPointEntries,
  type KakaoMemberRow,
  type PointEntryRow,
} from '../lib/membersAdmin';
import { formatPhoneDisplay } from '../utils/phone';

function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

type Filter = 'all' | 'booked' | 'none' | 'marketing' | 'points';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: '전체' },
  { id: 'booked', label: '예약 있음' },
  { id: 'none', label: '예약 없음' },
  { id: 'marketing', label: '마케팅 동의' },
  { id: 'points', label: '포인트 있음' },
];

export const POINT_TYPE_LABEL: Record<string, string> = {
  earn: '출고 완료 적립',
  review: '후기 적립',
  spend: '예약에 사용',
  refund: '취소로 돌려받음',
  reverse: '출고 되돌림으로 회수',
  grant: '본사 지급',
  revoke: '본사 회수',
};

/** 본사 포인트 지급·회수 — 사유 필수, 회수는 잔액까지 (서버가 다시 확인) */
export function PointAdjustForm({
  uid,
  balance,
  onDone,
}: {
  uid: string;
  balance: number;
  onDone: (balance: number) => void;
}) {
  const [kind, setKind] = useState<'grant' | 'revoke'>('grant');
  const [won, setWon] = useState(1000);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const tooMuch = kind === 'revoke' && won > balance;
  const canSubmit = !busy && won > 0 && reason.trim().length >= 2 && !tooMuch;

  const submit = async () => {
    if (!canSubmit) return;
    const label = kind === 'grant' ? '지급' : '회수';
    if (!window.confirm(`${won.toLocaleString()}P ${label}할까요?\n사유: ${reason.trim()}`)) return;
    setBusy(true);
    setMessage('');
    try {
      const next = await adjustMemberPoints({ uid, kind, won, reason: reason.trim() });
      setReason('');
      setMessage(`${label}했어요. 남은 포인트 ${next.toLocaleString()}P`);
      onDone(next);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : `${label}하지 못했어요.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 rounded-xl border border-neutral-800 bg-neutral-950/60 p-2.5 space-y-2">
      <p className="text-[12px] font-black text-zinc-300">포인트 지급·회수</p>
      <div className="grid grid-cols-2 gap-1.5">
        {(['grant', 'revoke'] as const).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => setKind(k)}
            className={cn(
              'rounded-lg py-1.5 text-[12px] font-black border',
              kind === k
                ? k === 'grant'
                  ? 'bg-amber-500/15 border-amber-500/50 text-amber-300'
                  : 'bg-rose-500/15 border-rose-500/50 text-rose-300'
                : 'border-neutral-800 text-zinc-500'
            )}
          >
            {k === 'grant' ? '지급' : '회수'}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          inputMode="numeric"
          value={won > 0 ? won.toLocaleString() : ''}
          onChange={(e) => setWon(Number(e.target.value.replace(/\D/g, '').slice(0, 6)) || 0)}
          className="w-24 rounded-lg border border-neutral-700 bg-[#131315] px-2 py-1.5 text-right text-[13px] font-black text-white tabular-nums outline-none focus:border-amber-500/50"
          aria-label="포인트"
        />
        <span className="text-[12px] font-bold text-zinc-500">P</span>
        <input
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value.slice(0, 100))}
          placeholder="사유 (예: 허위 후기 삭제)"
          className="min-w-0 flex-1 rounded-lg border border-neutral-700 bg-[#131315] px-2 py-1.5 text-[12px] font-bold text-white placeholder:text-zinc-600 outline-none focus:border-amber-500/50"
          aria-label="사유"
        />
      </div>
      {tooMuch ? (
        <p className="text-[12px] font-bold text-rose-300">남은 포인트({balance.toLocaleString()}P)보다 많이 회수할 수 없어요.</p>
      ) : null}
      <button
        type="button"
        disabled={!canSubmit}
        onClick={() => void submit()}
        className="w-full rounded-lg bg-white py-2 text-[13px] font-black text-neutral-900 disabled:opacity-40"
      >
        {busy ? '처리 중…' : kind === 'grant' ? '지급하기' : '회수하기'}
      </button>
      {message ? <p className="text-[12px] font-bold text-zinc-300">{message}</p> : null}
      <p className="text-[11px] text-zinc-600">사유가 포인트 기록에 남아요.</p>
    </div>
  );
}

type EntriesState = { loading: boolean; rows: PointEntryRow[]; error: string };

const PAGE = 100;

function kstYmd(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function dotDate(iso: string): string {
  const ymd = kstYmd(iso);
  return ymd ? ymd.replace(/-/g, '.') : '—';
}

/** 목록에서는 가운데 번호를 가린다. 줄을 누르면 전체 번호 */
function maskedPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 10) return phone ? '번호 확인 필요' : '번호 없음';
  return `${digits.slice(0, 3)}-****-${digits.slice(-4)}`;
}

function thisMonthKst(): string {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 7);
}

export default function HqMembersView({ embedded = false }: { embedded?: boolean } = {}) {
  const [rows, setRows] = useState<KakaoMemberRow[]>([]);
  const [capped, setCapped] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [queryText, setQueryText] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [openUid, setOpenUid] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [entriesByUid, setEntriesByUid] = useState<Record<string, EntriesState>>({});

  const loadEntries = useCallback(async (uid: string) => {
    setEntriesByUid((prev) => ({ ...prev, [uid]: { loading: true, rows: prev[uid]?.rows ?? [], error: '' } }));
    try {
      const rows = await fetchPointEntries(uid);
      setEntriesByUid((prev) => ({ ...prev, [uid]: { loading: false, rows, error: '' } }));
    } catch (err) {
      setEntriesByUid((prev) => ({
        ...prev,
        [uid]: {
          loading: false,
          rows: [],
          error: err instanceof Error ? err.message : '포인트 기록을 불러오지 못했습니다.',
        },
      }));
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await fetchKakaoMembers();
      setRows(result.rows);
      setCapped(result.capped);
    } catch (err) {
      setError(err instanceof Error ? err.message : '회원 목록을 불러오지 못했습니다.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const month = thisMonthKst();
    return {
      total: rows.length,
      thisMonth: rows.filter((r) => kstYmd(r.createdAt).startsWith(month)).length,
      booked: rows.filter((r) => r.reservationCount > 0).length,
      marketing: rows.filter((r) => r.marketingOptIn).length,
      pointTotal: rows.reduce((sum, r) => sum + Math.max(0, r.pointBalance), 0),
    };
  }, [rows]);

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return rows.filter((r) => {
      if (filter === 'booked' && r.reservationCount === 0) return false;
      if (filter === 'none' && r.reservationCount > 0) return false;
      if (filter === 'marketing' && !r.marketingOptIn) return false;
      if (filter === 'points' && r.pointBalance <= 0) return false;
      if (!q) return true;
      if (r.name.toLowerCase().includes(q)) return true;
      if (r.carNumber.replace(/\s/g, '').toLowerCase().includes(q.replace(/\s/g, ''))) return true;
      return qDigits.length >= 3 && r.phone.replace(/\D/g, '').includes(qDigits);
    });
  }, [rows, filter, queryText]);

  useEffect(() => {
    setShown(PAGE);
  }, [filter, queryText]);

  return (
    <div
      className={
        embedded
          ? 'text-white space-y-5'
          : 'min-h-screen bg-neutral-950 text-white p-4 pb-24 font-sans space-y-5 animate-fade-in'
      }
    >
      <div className="flex flex-col gap-3 bg-neutral-900/40 p-5 rounded-[22px] border border-neutral-900/60 shadow-md">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-gradient-to-br from-amber-400 to-amber-500 rounded-[18px] text-zinc-950 shadow-lg shadow-amber-500/10">
              <UsersRound size={24} className="stroke-[2.5]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[15px] font-black tracking-tight text-white">카카오 회원</h2>
                <span className="text-[12px] bg-amber-500/10 text-amber-500 border border-amber-500/20 px-2 py-0.5 rounded-lg font-black">
                  본사 · 웹 전용
                </span>
              </div>
              <p className="text-[13px] text-zinc-500 mt-0.5">손님 사이트에서 카카오로 로그인한 회원이에요.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-neutral-700 bg-neutral-900 text-[12px] font-black text-zinc-200 disabled:opacity-50"
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
            새로고침
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {[
            { label: '전체 회원', value: stats.total },
            { label: '이번 달 가입', value: stats.thisMonth },
            { label: '예약한 회원', value: stats.booked },
            { label: '마케팅 동의', value: stats.marketing },
          ].map((s) => (
            <div key={s.label} className="rounded-2xl border border-neutral-800 bg-[#1C1C1E] px-3 py-2.5">
              <p className="text-[12px] font-bold text-zinc-500">{s.label}</p>
              <p className="text-[20px] font-black text-white">
                {loading ? '—' : s.value.toLocaleString()}
                <span className="ml-0.5 text-[12px] font-bold text-zinc-500">명</span>
              </p>
            </div>
          ))}
        </div>
        <div className="rounded-2xl border border-amber-500/20 bg-amber-500/[0.06] px-3 py-2.5 flex items-center justify-between">
          <p className="text-[12px] font-bold text-amber-500/80">회원에게 쌓여 있는 포인트 합계</p>
          <p className="text-[18px] font-black text-amber-400">
            {loading ? '—' : stats.pointTotal.toLocaleString()}
            <span className="ml-0.5 text-[12px] font-bold text-amber-500/70">P</span>
          </p>
        </div>
      </div>

      <div className="space-y-2">
        <label className="flex items-center gap-2 rounded-2xl border border-neutral-800 bg-[#1C1C1E] px-3 py-2.5">
          <Search size={15} className="text-zinc-500 shrink-0" />
          <input
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="이름 · 전화번호 · 차량번호"
            className="w-full bg-transparent text-[14px] text-white placeholder:text-zinc-600 outline-none"
          />
        </label>
        <div className="flex gap-1.5 flex-wrap">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className={cn(
                'px-3 py-1.5 rounded-full text-[12px] font-black border',
                filter === f.id ? 'bg-amber-500 text-neutral-950 border-amber-400' : 'bg-neutral-900 text-zinc-400 border-neutral-800'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-[13px] font-bold text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center gap-2 py-16 text-zinc-500 text-[15px] font-bold">
          <Loader2 size={16} className="animate-spin" />
          불러오는 중…
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-10 text-center text-[14px] text-zinc-500 font-bold">
          {rows.length === 0 ? '아직 카카오 회원이 없어요.' : '조건에 맞는 회원이 없어요.'}
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-[12px] text-zinc-500 px-1">
            {filtered.length.toLocaleString()}명 · 가입 최신순 · 줄을 누르면 전체 번호가 보여요
            {capped ? ' · 최근 5,000명까지만 불러왔어요' : ''}
          </p>
          <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] divide-y divide-neutral-800 overflow-hidden">
            {filtered.slice(0, shown).map((m) => {
              const open = openUid === m.uid;
              return (
                <div key={m.uid}>
                <button
                  type="button"
                  onClick={() => {
                    const next = open ? null : m.uid;
                    setOpenUid(next);
                    if (next && !entriesByUid[next]) void loadEntries(next);
                  }}
                  className="w-full px-4 py-3 text-left active:bg-neutral-800"
                >
                  <div className="flex items-center gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 text-[14px] font-black text-white">
                        <span className="truncate">{m.name || '이름 없음'}</span>
                        {m.marketingOptIn && (
                          <span className="shrink-0 rounded-md bg-emerald-500/10 border border-emerald-500/20 px-1.5 py-0.5 text-[11px] font-black text-emerald-400">
                            마케팅 동의
                          </span>
                        )}
                      </p>
                      <p className="text-[12px] text-zinc-500">
                        {open ? formatPhoneDisplay(m.phone) || '번호 없음' : maskedPhone(m.phone)}
                        {m.phoneFromReservation ? ' (예약서 번호)' : ''}
                        {m.carNumber ? ` · ${m.carNumber}` : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className={cn('text-[13px] font-black', m.reservationCount > 0 ? 'text-amber-400' : 'text-zinc-600')}>
                        예약 {m.reservationCount}건
                      </p>
                      <p className={cn('text-[12px] font-bold', m.pointBalance > 0 ? 'text-amber-300' : 'text-zinc-600')}>
                        {m.pointBalance.toLocaleString()}P
                      </p>
                      <p className="text-[12px] text-zinc-500">{dotDate(m.createdAt)} 가입</p>
                    </div>
                  </div>
                </button>
                  {open && (
                    <div className="mx-4 mb-3 rounded-xl bg-neutral-900/70 px-3 py-2 text-[12px] text-zinc-400 space-y-0.5">
                      <p>차종: {m.carModel || '—'}</p>
                      <p>최근 정보 수정: {dotDate(m.updatedAt)}</p>
                      <p className="text-zinc-600 break-all">회원 id: {m.uid}</p>
                      <div className="pt-2 mt-1 border-t border-neutral-800">
                        <p className="text-[12px] font-black text-zinc-300">
                          포인트 {m.pointBalance.toLocaleString()}P · 기록
                        </p>
                        {entriesByUid[m.uid]?.loading ? (
                          <p className="mt-1 text-zinc-500">불러오는 중…</p>
                        ) : entriesByUid[m.uid]?.error ? (
                          <p className="mt-1 text-rose-300">{entriesByUid[m.uid]?.error}</p>
                        ) : (entriesByUid[m.uid]?.rows.length ?? 0) === 0 ? (
                          <p className="mt-1 text-zinc-500">적립·사용 기록이 없어요.</p>
                        ) : (
                          <ul className="mt-1 space-y-0.5">
                            {entriesByUid[m.uid]?.rows.map((e) => (
                              <li key={e.id} className="flex items-center justify-between gap-2">
                                <span className="truncate">
                                  {dotDate(e.at)} · {POINT_TYPE_LABEL[e.type] || e.type}
                                  {e.reservationId ? ` · ${e.reservationId.slice(-6)}` : ''}
                                  {e.reason ? ` · ${e.reason}` : ''}
                                </span>
                                <span className={cn('shrink-0 font-black', e.won >= 0 ? 'text-amber-300' : 'text-zinc-300')}>
                                  {e.won >= 0 ? '+' : ''}
                                  {e.won.toLocaleString()}P
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <PointAdjustForm
                          uid={m.uid}
                          balance={m.pointBalance}
                          onDone={(balance) => {
                            setRows((prev) =>
                              prev.map((r) => (r.uid === m.uid ? { ...r, pointBalance: balance } : r))
                            );
                            void loadEntries(m.uid);
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {filtered.length > shown && (
            <button
              type="button"
              onClick={() => setShown((n) => n + PAGE)}
              className="w-full rounded-2xl border border-neutral-800 bg-neutral-900 py-2.5 text-[13px] font-black text-zinc-300"
            >
              더 보기 ({(filtered.length - shown).toLocaleString()}명 남음)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
