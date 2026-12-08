import type { Reservation } from '../types';
import { isOnlinePaid, PAYMENT_PICK_OPTIONS, type PaymentPick } from '../utils/paymentStatus';

function cn(...classes: (string | boolean | undefined | null)[]) {
  return classes.filter(Boolean).join(' ');
}

/**
 * 수납 — 미납 · 카드 · 계좌 · 현금 한 번에.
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

  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-4 gap-1.5">
        {PAYMENT_PICK_OPTIONS.map((opt) => {
          const active = value === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChange(opt.id)}
              className={cn(
                'rounded-xl text-[13px] font-black border transition-all cursor-pointer',
                size === 'lg' ? 'py-3' : 'py-2.5',
                active
                  ? opt.id === 'unpaid'
                    ? 'bg-rose-500/15 border-rose-500 text-rose-400'
                    : 'bg-emerald-500/15 border-emerald-500 text-emerald-400'
                  : 'bg-neutral-950 border-neutral-800 text-zinc-400 hover:border-neutral-700'
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      {value === 'paid' ? (
        <p className="text-[12px] font-bold text-emerald-400/80">완납 · 수단 기록 없음</p>
      ) : null}
    </div>
  );
}
