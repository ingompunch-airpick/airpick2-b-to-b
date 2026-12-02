import { useEffect, useMemo, useState } from 'react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import { Loader2, Star } from 'lucide-react';
import { db } from '../firebase';

type ReviewRow = {
  id: string;
  rating: number;
  body: string;
  authorMask: string;
  carMask: string;
  createdAt: string;
  photoUrls: string[];
};

function dotDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const k = new Date(t + 9 * 60 * 60 * 1000);
  return `${k.getUTCFullYear()}.${String(k.getUTCMonth() + 1).padStart(2, '0')}.${String(k.getUTCDate()).padStart(2, '0')}`;
}

function Stars({ value, size = 13 }: { value: number; size?: number }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={`별점 ${value}점`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          size={size}
          className={n <= value ? 'fill-amber-400 text-amber-400' : 'text-zinc-700'}
        />
      ))}
    </span>
  );
}

/** 업체 관리자 · 우리 업체 후기 (손님 앱에 게시된 것만, 읽기 전용) */
export default function PartnerReviewsView({ companyId }: { companyId: string }) {
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'all' | 'low'>('all');

  useEffect(() => {
    const id = companyId.trim();
    if (!id) return;
    let cancelled = false;
    setRows(null);
    setError('');
    getDocs(
      query(
        collection(db, 'reviews'),
        where('companyId', '==', id),
        where('status', '==', 'published'),
        limit(300)
      )
    )
      .then((snap) => {
        if (cancelled) return;
        const list = snap.docs.map((d) => {
          const data = d.data() as Record<string, unknown>;
          return {
            id: d.id,
            rating: Math.max(0, Math.min(5, Math.round(Number(data.rating) || 0))),
            body: typeof data.body === 'string' ? data.body : '',
            authorMask: typeof data.authorMask === 'string' ? data.authorMask : '',
            carMask: typeof data.carMask === 'string' ? data.carMask : '',
            createdAt: typeof data.createdAt === 'string' ? data.createdAt : '',
            photoUrls: Array.isArray(data.photoUrls)
              ? (data.photoUrls as unknown[]).filter((u): u is string => typeof u === 'string')
              : [],
          };
        });
        list.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
        setRows(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '후기를 불러오지 못했어요.');
      });
    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const summary = useMemo(() => {
    const list = rows || [];
    const count = list.length;
    const avg = count ? list.reduce((s, r) => s + r.rating, 0) / count : 0;
    const dist = [5, 4, 3, 2, 1].map((n) => ({ n, c: list.filter((r) => r.rating === n).length }));
    return { count, avg, dist };
  }, [rows]);

  const visible = (rows || []).filter((r) => (filter === 'low' ? r.rating <= 3 : true));

  return (
    <div className="space-y-3 pb-8">
      <h2 className="px-1 text-[15px] font-black text-white">후기</h2>

      {error ? (
        <p className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[13px] font-bold text-rose-300">
          {error}
        </p>
      ) : rows === null ? (
        <div className="flex justify-center py-12 text-zinc-500">
          <Loader2 className="animate-spin" size={20} />
        </div>
      ) : (
        <>
          <div className="rounded-[22px] border border-neutral-800 bg-[#1C1C1E] px-4 py-4">
            <div className="flex items-center gap-4">
              <div className="text-center">
                <p className="text-[32px] font-black leading-none text-amber-400 font-mono">
                  {summary.count ? summary.avg.toFixed(1) : '—'}
                </p>
                <p className="mt-1 text-[12px] font-bold text-zinc-500">{summary.count}건</p>
              </div>
              <ul className="flex-1 space-y-1">
                {summary.dist.map(({ n, c }) => (
                  <li key={n} className="flex items-center gap-2 text-[12px] font-bold text-zinc-400">
                    <span className="w-6 shrink-0">{n}점</span>
                    <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-neutral-800">
                      <span
                        className="block h-full rounded-full bg-amber-400"
                        style={{ width: summary.count ? `${(c / summary.count) * 100}%` : '0%' }}
                      />
                    </span>
                    <span className="w-6 shrink-0 text-right font-mono">{c}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex gap-1.5">
            {(
              [
                ['all', '전체'],
                ['low', '3점 이하'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`rounded-full border px-3 py-1.5 text-[13px] font-black ${
                  filter === id
                    ? 'border-amber-500 bg-amber-500/15 text-amber-300'
                    : 'border-neutral-800 text-zinc-500'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {visible.length === 0 ? (
            <p className="py-10 text-center text-[14px] font-bold text-zinc-500">후기가 없어요.</p>
          ) : (
            <ul className="space-y-2">
              {visible.map((r) => (
                <li key={r.id} className="rounded-2xl border border-neutral-800 bg-[#1C1C1E] px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <Stars value={r.rating} />
                    <span className="text-[12px] font-bold text-zinc-500">
                      {dotDate(r.createdAt)}
                      {r.authorMask ? ` · ${r.authorMask}` : ''}
                      {r.carMask ? ` · ${r.carMask}` : ''}
                    </span>
                  </div>
                  {r.body ? (
                    <p className="mt-2 whitespace-pre-line text-[14px] leading-relaxed text-zinc-200">{r.body}</p>
                  ) : null}
                  {r.photoUrls.length > 0 ? (
                    <div className="mt-2 flex gap-1.5">
                      {r.photoUrls.map((url) => (
                        <a key={url} href={url} target="_blank" rel="noreferrer">
                          <img
                            src={url}
                            alt="후기 사진"
                            className="h-16 w-16 rounded-lg border border-neutral-800 object-cover"
                            loading="lazy"
                          />
                        </a>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
