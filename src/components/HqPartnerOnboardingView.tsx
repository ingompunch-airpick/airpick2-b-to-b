import { useEffect, useMemo, useState } from 'react';
import { auth } from '../firebase';
import type { AppView, Company } from '../types';
import { adminUpsertCompany } from '../lib/adminCompanyApi';
import { geocodeQuery, loadNaverMaps } from '../lib/naverMaps';
import { setRegisterPrefill } from '../lib/registerPrefill';
import {
  markOnboardingApplied,
  setOnboardingStatus,
  subscribePartnerOnboarding,
} from '../lib/partnerOnboardingFirestore';
import { withoutUndefined } from '../utils/companyProfile';
import {
  ONBOARDING_PRIVATE_SECTION,
  buildRegisterPrefill,
  onboardingHosting,
  planOnboardingFill,
  suggestOnboardingCompany,
  type OnboardingLot,
  type PartnerOnboarding,
} from '../utils/partnerOnboarding';

function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

function formatWhen(ms: number): string {
  if (!ms) return '—';
  const k = new Date(ms + 9 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${k.getUTCMonth() + 1}.${p(k.getUTCDate())} ${p(k.getUTCHours())}:${p(k.getUTCMinutes())}`;
}

type Filter = 'todo' | 'applied' | 'hold' | 'all';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'todo', label: '처리할 것' },
  { id: 'applied', label: '반영됨' },
  { id: 'hold', label: '보류' },
  { id: 'all', label: '전체' },
];

const isTodo = (r: PartnerOnboarding) =>
  r.status === 'new' || (r.status === 'applied' && r.changedAfterApply);

/** 주소 → 지도 핀 (네이버 지도). 실패한 곳은 등록 화면에서 직접 찍는다 */
async function geocodeLots(lots: OnboardingLot[]): Promise<Record<number, { lat: number; lng: number }>> {
  const out: Record<number, { lat: number; lng: number }> = {};
  if (!lots.some((l) => l.address.trim())) return out;
  try {
    await loadNaverMaps();
  } catch {
    return out;
  }
  for (let i = 0; i < lots.length; i += 1) {
    const addr = lots[i].address.trim();
    if (!addr) continue;
    const hit = await geocodeQuery(addr);
    if (hit) out[i] = { lat: hit.lat, lng: hit.lng };
  }
  return out;
}

const CONTRACT_ROWS: Array<{ label: string; get: (r: PartnerOnboarding) => string }> = [
  { label: '수수료', get: (r) => r.contract.fee || '' },
  { label: '입점 차수', get: (r) => r.contract.tier || '' },
  {
    label: '입점비',
    get: (r) => [r.contract.joinFee, r.contract.joinFeeNote].filter(Boolean).join(' · '),
  },
  {
    label: '보증금',
    get: (r) => [r.contract.deposit, r.contract.depositNote].filter(Boolean).join(' · '),
  },
  { label: '앱 사용료', get: (r) => [r.contract.appFee, r.contract.appFeeNote].filter(Boolean).join(' · ') },
  {
    label: '홈페이지',
    get: (r) => [onboardingHosting(r.contract), r.contract.hostingNote].filter(Boolean).join(' · '),
  },
  { label: '계약 기간', get: (r) => r.contract.period || '' },
  { label: '운영 방식', get: (r) => r.contract.cManage || '' },
  { label: 'AI 예약 연결', get: (r) => r.contract.cAi || '' },
  { label: '사업자번호', get: (r) => r.contract.cBizNo || '' },
  { label: '통신판매업', get: (r) => r.contract.cMailNo || '' },
  { label: '이메일', get: (r) => r.contract.cEmail || '' },
  { label: '사업장 주소', get: (r) => r.contract.cAddr || '' },
];

/**
 * 본사 · 입점 신청 → 계약·기준표.
 * 계약 링크에서 동의한 뒤 낸 기준표로 ① 새 업체 등록 화면을 채우거나 ② 기존 업체의 빈 칸만 채운다.
 * 손님 화면 노출은 「주차 업체 → 상태」에서 본사가 확인 후 켠다.
 */
export default function HqPartnerOnboardingView({
  companies,
  onNavigate,
}: {
  companies: Company[];
  onNavigate?: (view: AppView) => void;
}) {
  const [rows, setRows] = useState<PartnerOnboarding[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<Filter>('todo');
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [target, setTarget] = useState<Record<string, string>>({});
  const [done, setDone] = useState('');

  useEffect(
    () =>
      subscribePartnerOnboarding(
        (next) => {
          setRows(next);
          setError('');
        },
        (err) => setError(err.message || '불러오지 못했어요')
      ),
    []
  );

  const primaries = useMemo(
    () =>
      companies
        .filter((c) => c.id !== 'airpick' && !c.parentCompanyId)
        .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    [companies]
  );
  const companyName = (id: string) => companies.find((c) => c.id === id)?.name || id;

  const counts = useMemo(() => {
    const list = rows || [];
    return {
      todo: list.filter(isTodo).length,
      applied: list.filter((r) => r.status === 'applied').length,
      hold: list.filter((r) => r.status === 'hold').length,
      all: list.length,
    } as Record<Filter, number>;
  }, [rows]);

  const visible = useMemo(
    () =>
      (rows || []).filter((r) =>
        filter === 'all' ? true : filter === 'todo' ? isTodo(r) : r.status === filter
      ),
    [rows, filter]
  );

  const who = () => auth.currentUser?.email || 'hq';

  const targetFor = (r: PartnerOnboarding) =>
    target[r.id] ?? (r.appliedCompanyId || suggestOnboardingCompany(primaries, r));

  const startCreate = async (r: PartnerOnboarding) => {
    setBusy(r.id);
    setError('');
    try {
      const coords = await geocodeLots(r.lots);
      setRegisterPrefill(buildRegisterPrefill(r, coords));
      onNavigate?.('master_settings');
    } finally {
      setBusy('');
    }
  };

  const applyFill = async (r: PartnerOnboarding, companyId: string) => {
    const company = companies.find((c) => c.id === companyId);
    if (!company) return;
    setBusy(r.id);
    setError('');
    setDone('');
    try {
      let plan = planOnboardingFill(company, r);
      if ('parkingLots' in plan.patch) {
        plan = planOnboardingFill(company, r, await geocodeLots(r.lots));
      }
      if (Object.keys(plan.patch).length > 0) {
        await adminUpsertCompany({ companyId, patch: withoutUndefined(plan.patch) });
      }
      await markOnboardingApplied(r.id, companyId, 'fill', who());
      setDone(`${company.name}에 ${plan.items.length}개 칸을 채웠어요.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '반영하지 못했어요');
    } finally {
      setBusy('');
    }
  };

  const setStatus = async (r: PartnerOnboarding, status: 'new' | 'hold') => {
    setBusy(r.id);
    try {
      await setOnboardingStatus(r.id, status, who());
    } catch (err) {
      setError(err instanceof Error ? err.message : '저장하지 못했어요');
    } finally {
      setBusy('');
    }
  };

  return (
    <div>
      <p className="text-[13px] text-zinc-500 font-semibold">
        입점 계약 링크에서 동의하고 서비스 기준표를 낸 업체예요. 새 업체는 등록 화면을 채워 주고, 이미 입점한
        업체는 비어 있는 칸만 채워요.
      </p>

      <div className="flex flex-wrap gap-2 mt-4 mb-3">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setFilter(f.id)}
            className={cn(
              'px-3 py-1.5 rounded-full text-[12px] font-bold border',
              filter === f.id
                ? 'bg-zinc-100 text-neutral-950 border-zinc-100'
                : 'bg-neutral-900 text-zinc-400 border-neutral-800'
            )}
          >
            {f.label} {counts[f.id]}
          </button>
        ))}
      </div>

      {error ? <p className="text-[13px] text-red-400 font-semibold mb-3">{error}</p> : null}
      {done ? <p className="text-[13px] text-emerald-300 font-semibold mb-3">{done}</p> : null}

      {rows === null ? (
        <p className="py-12 text-center text-[15px] text-zinc-500">불러오는 중…</p>
      ) : visible.length === 0 ? (
        <p className="py-12 text-center text-[15px] text-zinc-500 font-semibold">
          {filter === 'todo' ? '처리할 계약이 없어요.' : '해당하는 계약이 없어요.'}
        </p>
      ) : (
        <ul className="divide-y divide-neutral-800/80 border-y border-neutral-800/80">
          {visible.map((r) => {
            const open = openId === r.id;
            const working = busy === r.id;
            const tgt = targetFor(r);
            const tgtCompany = companies.find((c) => c.id === tgt);
            const plan = open && tgtCompany ? planOnboardingFill(tgtCompany, r) : null;
            const sections: Array<{ sec: string; items: PartnerOnboarding['items'] }> = [];
            for (const it of r.items) {
              const last = sections[sections.length - 1];
              if (last && last.sec === it.sec) last.items.push(it);
              else sections.push({ sec: it.sec, items: [it] });
            }
            return (
              <li key={r.id} className="py-4">
                <button
                  type="button"
                  onClick={() => setOpenId(open ? null : r.id)}
                  className="w-full text-left"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[15px] font-black text-white">{r.contract.cName || '(업체명 없음)'}</span>
                    {r.status === 'new' ? (
                      <span className="px-2 py-0.5 rounded-full text-[12px] font-black bg-red-500/15 text-red-300">
                        새로 냄
                      </span>
                    ) : r.status === 'hold' ? (
                      <span className="px-2 py-0.5 rounded-full text-[12px] font-black bg-neutral-800 text-zinc-400">
                        보류
                      </span>
                    ) : r.changedAfterApply ? (
                      <span className="px-2 py-0.5 rounded-full text-[12px] font-black bg-amber-500/15 text-amber-300">
                        반영 뒤 수정함
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full text-[12px] font-black bg-emerald-500/15 text-emerald-300">
                        반영됨 · {companyName(r.appliedCompanyId)}
                      </span>
                    )}
                  </div>
                  <p className="text-[13px] text-zinc-400 mt-1">
                    {[r.contract.cCeo, r.contract.cTel].filter(Boolean).join(' · ')} · 계약 {r.id} · 기준표{' '}
                    {formatWhen(r.updatedAtMs)}
                  </p>
                </button>

                {open ? (
                  <div className="mt-4 space-y-4">
                    <div className="rounded-xl border border-neutral-800 bg-neutral-950 p-3">
                      <p className="text-[12px] font-black text-zinc-400 mb-2">계약 내용</p>
                      <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-1 text-[13px]">
                        {CONTRACT_ROWS.map((row) => {
                          const v = row.get(r);
                          return v ? (
                            <div key={row.label} className="contents">
                              <dt className="text-zinc-500">{row.label}</dt>
                              <dd className="text-zinc-200 break-keep">{v}</dd>
                            </div>
                          ) : null;
                        })}
                      </dl>
                    </div>

                    <div className="rounded-xl border border-neutral-800 bg-neutral-950 p-3 space-y-3">
                      <p className="text-[12px] font-black text-zinc-400">서비스 기준표</p>
                      {r.lots.length ? (
                        <div>
                          <p className="text-[12px] font-black text-amber-300/90 mb-1">주차장</p>
                          <ul className="text-[13px] text-zinc-200 space-y-0.5">
                            {r.lots.map((l, i) => (
                              <li key={i}>
                                {l.type === 'indoor' ? '실내' : '야외'} {l.name ? `· ${l.name}` : ''} · {l.address}
                                {l.minutes ? ` · 공항까지 약 ${l.minutes}분` : ''}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {sections.map((s) => (
                        <div key={s.sec}>
                          <p className="text-[12px] font-black text-amber-300/90 mb-1">
                            {s.sec}
                            {s.sec === ONBOARDING_PRIVATE_SECTION ? ' (본사만 봄)' : ''}
                          </p>
                          <dl className="grid grid-cols-[132px_1fr] gap-x-3 gap-y-1 text-[13px]">
                            {s.items.map((it) => (
                              <div key={it.k} className="contents">
                                <dt className="text-zinc-500 break-keep">{it.l}</dt>
                                <dd className={cn('break-keep whitespace-pre-wrap', it.v ? 'text-zinc-200' : 'text-zinc-600')}>
                                  {it.v || '—'}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        </div>
                      ))}
                    </div>

                    <div className="rounded-xl border border-neutral-800 p-3 space-y-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={working}
                          onClick={() => void startCreate(r)}
                          className="px-3 py-2 rounded-xl bg-amber-500 text-neutral-950 text-[13px] font-black disabled:opacity-50"
                        >
                          {working ? '주차장 위치 찾는 중…' : '새 업체로 등록'}
                        </button>
                        <span className="text-[12px] text-zinc-500">
                          등록 화면이 채워진 채로 열려요. 아이디·비밀번호만 정하면 돼요.
                        </span>
                      </div>

                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={tgt}
                            onChange={(e) => setTarget((m) => ({ ...m, [r.id]: e.target.value }))}
                            className="px-3 py-2 rounded-xl bg-neutral-900 border border-neutral-700 text-[13px] text-zinc-100"
                          >
                            <option value="">기존 업체 고르기</option>
                            {primaries.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} ({c.id})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={working || !tgtCompany}
                            onClick={() => tgtCompany && void applyFill(r, tgtCompany.id)}
                            className="px-3 py-2 rounded-xl border border-amber-500/60 text-amber-300 text-[13px] font-black disabled:opacity-40"
                          >
                            {working ? '반영 중…' : `빈 칸 ${plan ? plan.items.length : 0}개 채우기`}
                          </button>
                        </div>
                        {plan ? (
                          plan.items.length ? (
                            <ul className="text-[12px] text-zinc-400 space-y-0.5">
                              {plan.items.map((it) => (
                                <li key={it.label}>
                                  <span className="text-zinc-500">{it.label}</span> · {it.value}
                                </li>
                              ))}
                              <li className="text-zinc-600">이미 적힌 값은 그대로 둬요.</li>
                            </ul>
                          ) : (
                            <p className="text-[12px] text-zinc-500">채울 빈 칸이 없어요.</p>
                          )
                        ) : (
                          <p className="text-[12px] text-zinc-500">
                            이미 입점한 업체라면 고른 뒤 비어 있는 칸만 채워요.
                          </p>
                        )}
                      </div>

                      <div className="pt-1">
                        {r.status === 'hold' ? (
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => void setStatus(r, 'new')}
                            className="text-[13px] font-bold text-zinc-400 hover:text-zinc-200"
                          >
                            처리할 것으로 되돌리기
                          </button>
                        ) : r.status === 'new' ? (
                          <button
                            type="button"
                            disabled={working}
                            onClick={() => void setStatus(r, 'hold')}
                            className="text-[13px] font-bold text-zinc-500 hover:text-zinc-300"
                          >
                            보류
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
