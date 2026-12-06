import { useEffect, useState } from 'react';
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { ensureFirestoreAuth } from '../lib/firebaseAuth';
import { reportError } from '../lib/errorReport';
import {
  DEPOSIT_INFO_DOC_ID,
  depositInfoError,
  normalizeAccountNumber,
  type DepositInfo,
  type DepositMethod,
} from '../utils/depositInfo';

/**
 * 업체 입금 계좌 — 결제 오픈 전 에어픽 예약 완료 알림톡(reservation4) 「결제 방법」에 쓴다.
 * companies/{id}/paymentInfo/deposit (공개 업체 문서와 분리, 업체·본사만 읽음)
 * 업체가 저장하면 늘 「본사 확인 전」으로 돌아가고, 본사가 확인한 계좌만 손님에게 나간다.
 * 알림톡 발송 연결은 템플릿 승인 뒤.
 */
export default function PaymentAccountCard({
  companyId,
  isHq,
  isEmployee,
}: {
  companyId: string;
  isHq: boolean;
  isEmployee: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState<DepositInfo | null>(null);
  const [method, setMethod] = useState<DepositMethod>('account');
  const [bankName, setBankName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [accountHolder, setAccountHolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);

  const readOnly = isEmployee && !isHq;
  const path = `companies/${companyId}/paymentInfo/${DEPOSIT_INFO_DOC_ID}`;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setMessage(null);
    (async () => {
      try {
        await ensureFirestoreAuth();
        const snap = await getDoc(doc(db, path));
        if (cancelled) return;
        const data = snap.exists() ? (snap.data() as DepositInfo) : null;
        setSaved(data);
        setMethod(data?.method === 'onsite' ? 'onsite' : 'account');
        setBankName(data?.bankName || '');
        setAccountNumber(data?.accountNumber || '');
        setAccountHolder(data?.accountHolder || '');
      } catch (err) {
        if (!cancelled) setMessage({ tone: 'error', text: '입금 계좌를 불러오지 못했어요.' });
        reportError('error', err, `PaymentAccountCard.load ${companyId}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [companyId, path]);

  const write = async (verified: boolean) => {
    const next: Omit<DepositInfo, 'updatedAt'> = {
      method,
      bankName: method === 'account' ? bankName.trim() : '',
      accountNumber: method === 'account' ? normalizeAccountNumber(accountNumber) : '',
      accountHolder: method === 'account' ? accountHolder.trim() : '',
      verified,
      updatedBy: isHq ? 'hq' : 'partner',
    };
    const problem = depositInfoError(next);
    if (problem) {
      setMessage({ tone: 'error', text: problem });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await ensureFirestoreAuth();
      await setDoc(doc(db, path), { ...next, updatedAt: serverTimestamp() });
      setSaved({ ...next });
      setAccountNumber(next.accountNumber);
      setMessage({
        tone: 'ok',
        text: verified ? '저장했어요. 본사 확인 완료로 표시했어요.' : '저장했어요. 본사 확인 뒤 손님 안내에 쓰여요.',
      });
    } catch (err) {
      setMessage({ tone: 'error', text: '저장하지 못했어요. 다시 시도해 주세요.' });
      reportError('error', err, `PaymentAccountCard.save ${companyId}`);
    } finally {
      setBusy(false);
    }
  };

  const dirty =
    !saved ||
    saved.method !== method ||
    (method === 'account' &&
      ((saved.bankName || '') !== bankName.trim() ||
        (saved.accountNumber || '') !== normalizeAccountNumber(accountNumber) ||
        (saved.accountHolder || '') !== accountHolder.trim()));

  const status = !saved
    ? { label: '미입력', cls: 'bg-neutral-800 text-zinc-300' }
    : saved.verified
      ? { label: '본사 확인됨', cls: 'bg-emerald-500/15 text-emerald-300' }
      : { label: '본사 확인 전', cls: 'bg-amber-500/15 text-amber-300' };

  const inputCls =
    'w-full px-3 py-2.5 bg-[#131315] border border-neutral-850 rounded-xl text-[15px] text-white placeholder:text-white/30 disabled:opacity-60';

  return (
    <div className="bg-neutral-900/40 p-5 rounded-3xl border border-neutral-850 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-black text-amber-500 tracking-wider">입금 계좌 · 결제 안내</p>
        <span className={`text-[12px] font-black px-2.5 py-1 rounded-lg ${status.cls}`}>{status.label}</span>
      </div>
      <p className="text-[13px] text-white/60 font-semibold leading-relaxed">
        에어픽 예약 완료 알림톡에 손님이 바로 입금할 수 있게 안내돼요. 본사가 확인한 계좌만 나가고, 고치면 다시 본사
        확인 전으로 바뀌어요.
      </p>

      {loading ? (
        <p className="text-[13px] text-white/50 font-bold">불러오는 중…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-1 p-1 bg-neutral-950 rounded-xl border border-neutral-850">
            {(
              [
                { id: 'account', label: '계좌 입금' },
                { id: 'onsite', label: '현장 결제' },
              ] as { id: DepositMethod; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={readOnly || busy}
                onClick={() => setMethod(opt.id)}
                className={`py-2 rounded-lg text-[13px] font-black ${
                  method === opt.id ? 'bg-amber-500 text-neutral-950' : 'text-zinc-400'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {method === 'account' ? (
            <div className="space-y-2.5">
              <div>
                <label className="text-[13px] text-white/80 font-bold block mb-1">은행</label>
                <input
                  type="text"
                  value={bankName}
                  disabled={readOnly || busy}
                  onChange={(e) => setBankName(e.target.value)}
                  placeholder="예: 카카오뱅크"
                  maxLength={20}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="text-[13px] text-white/80 font-bold block mb-1">계좌번호</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={accountNumber}
                  disabled={readOnly || busy}
                  onChange={(e) => setAccountNumber(e.target.value)}
                  placeholder="예: 3333-01-2345678"
                  maxLength={30}
                  className={inputCls}
                />
              </div>
              <div>
                <label className="text-[13px] text-white/80 font-bold block mb-1">예금주</label>
                <input
                  type="text"
                  value={accountHolder}
                  disabled={readOnly || busy}
                  onChange={(e) => setAccountHolder(e.target.value)}
                  placeholder="통장에 적힌 이름 그대로"
                  maxLength={30}
                  className={inputCls}
                />
              </div>
            </div>
          ) : (
            <p className="text-[13px] text-white/60 font-semibold">
              손님에게 「차 맡길 때 현장에서 결제」로 안내돼요.
            </p>
          )}

          {readOnly ? (
            <p className="text-[13px] text-white/50 font-bold">입금 계좌는 대표 계정에서만 바꿀 수 있어요.</p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy || !dirty}
                onClick={() => void write(false)}
                className="flex-1 min-w-[8rem] py-2.5 rounded-xl bg-amber-500 text-neutral-950 text-[14px] font-black disabled:opacity-40"
              >
                {busy ? '저장 중…' : '계좌 저장'}
              </button>
              {isHq && saved ? (
                <button
                  type="button"
                  disabled={busy || dirty}
                  onClick={() => void write(!saved.verified)}
                  className={`flex-1 min-w-[8rem] py-2.5 rounded-xl text-[14px] font-black disabled:opacity-40 ${
                    saved.verified ? 'bg-neutral-800 text-zinc-200' : 'bg-emerald-500 text-neutral-950'
                  }`}
                >
                  {saved.verified ? '본사 확인 취소' : '본사 확인함'}
                </button>
              ) : null}
            </div>
          )}
          {isHq && dirty && saved ? (
            <p className="text-[12px] text-white/45 font-semibold">고친 내용을 먼저 저장한 뒤 확인을 눌러 주세요.</p>
          ) : null}
        </>
      )}

      {message ? (
        <p
          className={`text-[13px] font-bold ${message.tone === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}
          role={message.tone === 'error' ? 'alert' : undefined}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}
