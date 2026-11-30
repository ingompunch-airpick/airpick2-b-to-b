import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { shiftYmd } from '../utils/kstDate';

/**
 * 본사 화면 기간 고르기 — 빠른 버튼 + 날짜를 누르면 어두운 달력이 열린다.
 * 달력: 시작일 → 끝날 두 번 누르기 (같은 날 두 번 = 하루). 브라우저 기본 날짜 칸(키패드 입력) 대신.
 */

export type HqRangePreset = { id: string; label: string; from: string; to: string };

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

export function hqDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const w = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${m}/${d} (${w})`;
}

/** 두 날짜 사이 일수 (같은 날 = 1) */
export function hqSpanDays(fromYmd: string, toYmd: string): number {
  const a = Date.parse(`${fromYmd}T00:00:00Z`);
  const b = Date.parse(`${toYmd}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

export function hqMonthEnd(ymd: string): string {
  const [y, m] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function shiftMonth(prefix: string, delta: number): string {
  const [y, m] = prefix.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** 달력 한 달 칸 — 앞쪽 빈칸(null) + 1일~말일 */
function monthCells(prefix: string): (string | null)[] {
  const [y, m] = prefix.split('-').map(Number);
  const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const last = Number(hqMonthEnd(`${prefix}-01`).slice(8, 10));
  const cells: (string | null)[] = Array.from({ length: firstDow }, () => null);
  for (let d = 1; d <= last; d += 1) cells.push(`${prefix}-${String(d).padStart(2, '0')}`);
  return cells;
}

export default function HqDateRangePicker({
  fromYmd,
  toYmd,
  minYmd,
  maxYmd,
  todayYmd,
  presets,
  onChange,
}: {
  fromYmd: string;
  toYmd: string;
  minYmd: string;
  maxYmd: string;
  /** 달력에서 오늘 표시용 */
  todayYmd: string;
  presets: HqRangePreset[];
  onChange: (from: string, to: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => toYmd.slice(0, 7));
  const [pending, setPending] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const span = hqSpanDays(fromYmd, toYmd);
  const canPrev = shiftYmd(fromYmd, -span) >= minYmd;
  const canNext = shiftYmd(toYmd, span) <= maxYmd;
  const cells = useMemo(() => monthCells(view), [view]);

  const openCalendar = () => {
    setView(toYmd.slice(0, 7));
    setPending(null);
    setOpen((v) => !v);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
        setPending(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPending(null);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = (ymd: string) => {
    if (!pending) {
      setPending(ymd);
      return;
    }
    const a = pending <= ymd ? pending : ymd;
    const b = pending <= ymd ? ymd : pending;
    setPending(null);
    setOpen(false);
    onChange(a, b);
  };

  const shift = (dir: -1 | 1) => {
    const from = shiftYmd(fromYmd, dir * span);
    const to = shiftYmd(toYmd, dir * span);
    if (from < minYmd || to > maxYmd) return;
    onChange(from, to);
  };

  const label =
    fromYmd === toYmd
      ? `${hqDayLabel(fromYmd)} 하루`
      : `${hqDayLabel(fromYmd)} – ${hqDayLabel(toYmd)} · ${span}일`;

  const selFrom = pending ?? fromYmd;
  const selTo = pending ?? toYmd;

  return (
    <div className="space-y-2 select-none">
      <div className="flex flex-wrap gap-1.5">
        {presets.map((p) => {
          const active = p.from === fromYmd && p.to === toYmd;
          return (
            <button
              key={p.id}
              type="button"
              disabled={p.from < minYmd || p.to > maxYmd}
              onClick={() => {
                setOpen(false);
                setPending(null);
                onChange(p.from, p.to);
              }}
              className={`px-3 py-1.5 rounded-lg text-[13px] font-black border transition-all disabled:opacity-30 ${
                active
                  ? 'bg-amber-500 text-neutral-950 border-amber-500'
                  : 'bg-[#1C1C1E] text-zinc-400 border-neutral-800 hover:text-white'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      <div ref={boxRef} className="relative">
        <div className="flex items-center gap-1.5 bg-[#1C1C1E] border border-neutral-800/50 rounded-xl p-1">
          <button
            type="button"
            aria-label="이전 기간"
            disabled={!canPrev}
            onClick={() => shift(-1)}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            <ChevronLeft size={18} />
          </button>
          <button
            type="button"
            onClick={openCalendar}
            aria-expanded={open}
            aria-haspopup="dialog"
            className="flex-1 min-w-0 flex items-center justify-center gap-2 rounded-lg py-1.5 hover:bg-neutral-800/60 transition-colors"
          >
            <span className="truncate text-[15px] font-black text-amber-400 font-mono">{label}</span>
            <CalendarDays size={16} className="shrink-0 text-zinc-400" />
          </button>
          <button
            type="button"
            aria-label="다음 기간"
            disabled={!canNext}
            onClick={() => shift(1)}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 transition-colors disabled:opacity-30 disabled:pointer-events-none"
          >
            <ChevronRight size={18} />
          </button>
        </div>

        {open ? (
          <div
            role="dialog"
            aria-label="기간 고르기"
            className="absolute left-0 right-0 top-full z-40 mt-2 rounded-2xl border border-neutral-800 bg-[#1C1C1E] p-3 shadow-2xl sm:left-auto sm:w-[22rem]"
          >
            <div className="flex items-center justify-between px-1">
              <button
                type="button"
                aria-label="이전 달"
                disabled={shiftMonth(view, -1) < minYmd.slice(0, 7)}
                onClick={() => setView((v) => shiftMonth(v, -1))}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 disabled:opacity-30 disabled:pointer-events-none"
              >
                <ChevronLeft size={18} />
              </button>
              <span className="text-[15px] font-black text-white">
                {Number(view.slice(0, 4))}년 {Number(view.slice(5, 7))}월
              </span>
              <button
                type="button"
                aria-label="다음 달"
                disabled={shiftMonth(view, 1) > maxYmd.slice(0, 7)}
                onClick={() => setView((v) => shiftMonth(v, 1))}
                className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-neutral-800 disabled:opacity-30 disabled:pointer-events-none"
              >
                <ChevronRight size={18} />
              </button>
            </div>
            <p className="mt-1 px-1 text-[13px] font-bold text-zinc-500">
              {pending ? '끝 날짜를 누르세요 (같은 날이면 하루)' : '시작 날짜를 누르세요'}
            </p>
            <div className="mt-2 grid grid-cols-7 gap-y-1 text-center">
              {WEEKDAYS.map((w, i) => (
                <span
                  key={w}
                  className={`py-1 text-[12px] font-black ${
                    i === 0 ? 'text-rose-400/80' : i === 6 ? 'text-sky-400/80' : 'text-zinc-500'
                  }`}
                >
                  {w}
                </span>
              ))}
              {cells.map((ymd, idx) => {
                if (!ymd) return <span key={`blank-${idx}`} />;
                const disabled = ymd < minYmd || ymd > maxYmd;
                const isEdge = ymd === selFrom || ymd === selTo;
                const inside = ymd > selFrom && ymd < selTo;
                const isToday = ymd === todayYmd;
                return (
                  <button
                    key={ymd}
                    type="button"
                    disabled={disabled}
                    onClick={() => pick(ymd)}
                    className={`mx-auto flex h-10 w-10 items-center justify-center rounded-xl text-[14px] font-black font-mono transition-colors disabled:opacity-20 disabled:pointer-events-none ${
                      isEdge
                        ? 'bg-amber-500 text-neutral-950'
                        : inside
                          ? 'bg-amber-500/15 text-amber-200'
                          : 'text-zinc-200 hover:bg-neutral-800'
                    } ${isToday && !isEdge ? 'ring-1 ring-amber-500/60' : ''}`}
                  >
                    {Number(ymd.slice(8, 10))}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
