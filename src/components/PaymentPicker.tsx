import type { Reservation } from '../types';
import { isOnlinePaid, PAYMENT_PICK_OPTIONS, type PaymentPick } from '../utils/paymentStatus';
import { appPaymentPick } from './AppDialogHost';

/** 완납일 때 받은 수단 — 카드 · 계좌 · 현금 */
const PAID_METHOD_OPTIONS = PAYMENT_PICK_OPTIONS.filter((o) => o.id !== 'unpaid');

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ');
}

/**
 * 수납 — 미납 / 완납 두 개 (대표 결정 2026-12-08).
 * 완납을 누르면 받은 수단(카드·계좌·현금)을 고르고, 완납일 때 아래 작은 칸에서 수단만 바꾼다.
 * 저장 값(paymentMethod: unpaid·card·account·cash)은 그대로라 시트·정산·예전 앱과 같다.
 * 에어픽에서 온라인으로 결제한 예약은 바꿀 수 없게 잠근다 (현장에서 또 받지 않도록).
 */
export default function PaymentPicker({
  reservation,
  value,
  onChange,
  size = 'md',
}: {
  reservation: Pick<Reservation, 'payment'>;
  value: PaymentPick;
  onChange: (next: PaymentPick) => void;
  size?: 'md' | 'lg';
}) {
  if (isOnlinePaid(reservation)) {
    const status = reservation.payment?.status;
    return (
      <div className="rounded-xl border border-sky-500/35 bg-sky-500/10 px-3 py-2.5 text-[13px] font-black text-sky-300">
        {status === 'refunded'
          ? '에어픽 결제 · 환불됨'
          : status === 'partial_refunded'
            ? '에어픽 결제 · 부분 환불'
            : '에어픽 결제 완료 · 현장에서 받지 마세요'}
      </div>
    );
  }

  const paid = value !== 'unpaid';

  const pickPaid = async () => {
    if (paid) return;
    const m = await appPaymentPick('어떻게 받으셨어요?');
    if (m) onChange(m);
  };

  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => onChange('unpaid')}
          className={cn(
            'rounded-xl text-[13px] font-black border transition-all cursor-pointer',
            size === 'lg' ? 'py-3' : 'py-2.5',
            !paid
              ? 'bg-rose-500/15 border-rose-500 text-rose-400'
              : 'bg-neutral-950 border-neutral-800 text-zinc-400 hover:border-neutral-700'
          )}
        >
          미납
        </button>
        <button
          type="button"
          onClick={() => void pickPaid()}
          className={cn(
            'rounded-xl text-[13px] font-black border transition-all cursor-pointer',
            size === 'lg' ? 'py-3' : 'py-2.5',
            paid
              ? 'bg-emerald-500/15 border-emerald-500 text-emerald-400'
              : 'bg-neutral-950 border-neutral-800 text-zinc-400 hover:border-neutral-700'
          )}
        >
          완납
        </button>
      </div>
      {paid ? (
        <div className="flex items-center gap-1.5">
          <span className="text-[12px] font-bold text-zinc-500 mr-0.5">받은 수단</span>
          {PAID_METHOD_OPTIONS.map((opt) => {
            const active = value === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChange(opt.id)}
                className={cn(
                  'px-3 py-1 rounded-lg text-[12px] font-black border transition-all cursor-pointer',
                  active
                    ? 'bg-emerald-500/15 border-emerald-500/70 text-emerald-300'
                    : 'bg-neutral-950 border-neutral-800 text-zinc-500 hover:border-neutral-700'
                )}
              >
                {opt.label}
              </button>
            );
          })}
          {value === 'paid' ? (
            <span className="text-[11px] font-bold text-zinc-600 ml-1">기록 없음</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
