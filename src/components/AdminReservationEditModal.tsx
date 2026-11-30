import React, { useState, useEffect, useMemo } from 'react';
import { displayBookingNo } from '../utils/bookingNo';
import { 
  Settings, 
  ShieldCheck, 
  AlertCircle, 
  CheckCircle2, 
  X 
} from 'lucide-react';
import { Reservation, Company } from '../types';
import { patchReservation } from '../lib/reservationFirestore';
import MetaField from './MetaField';
import {
  isMultiOperatorScope,
  resolveOperatorBrandLabel,
} from '../utils/operatorBrandLabel';
import { appAlert, appCancelReason, appConfirm } from './AppDialogHost';
import { cancelledByLabel } from '../utils/cancelledBy';
function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

interface AdminReservationEditModalProps {
  isOpen: boolean;
  onClose: () => void;
  reservationId: string | null;
  reservations: Reservation[];
  onUpdateReservations: React.Dispatch<React.SetStateAction<Reservation[]>>;
  isEmployee: boolean;
  employeeName: string;
  isSuperAdmin: boolean;
  currentCompanyId: string;
  companies?: Company[];
  handleUpdateValetStatus: (resId: string, nextStatus: any, additionalPayload?: any) => Promise<void>;
  getKSTDateTimeString: () => string;
}

export default function AdminReservationEditModal({
  isOpen,
  onClose,
  reservationId,
  reservations,
  onUpdateReservations,
  isEmployee,
  employeeName,
  isSuperAdmin,
  currentCompanyId,
  companies = [],
  handleUpdateValetStatus,
  getKSTDateTimeString
}: AdminReservationEditModalProps) {
  const targetReservationForEdit = useMemo(() => {
    return reservations.find(r => r.id === reservationId) || null;
  }, [reservations, reservationId]);

  const multiOperatorScope = isMultiOperatorScope(currentCompanyId, companies);
  const operatorBrandLabel = targetReservationForEdit
    ? resolveOperatorBrandLabel(targetReservationForEdit, companies, multiOperatorScope)
    : null;

  // Form Fields states holding current editing details
  const [editBasePrice, setEditBasePrice] = useState<number>(0);
  const [editValetPrice, setEditValetPrice] = useState<number>(0);
  const [editOvertimePrice, setEditOvertimePrice] = useState<number>(0);
  const [editDiscountPrice, setEditDiscountPrice] = useState<number>(0);
  const [editParkingSpace, setEditParkingSpace] = useState<string>('');
  const [editCarNumber, setEditCarNumber] = useState<string>('');
  const [editCarModel, setEditCarModel] = useState<string>('');
  const [editAdminMemo, setEditAdminMemo] = useState<string>('');

  useEffect(() => {
    if (isOpen && targetReservationForEdit) {
      setEditBasePrice(targetReservationForEdit.basePrice || 0);
      setEditValetPrice(targetReservationForEdit.valetPrice || 0);
      setEditOvertimePrice(targetReservationForEdit.overtimePrice || 0);
      setEditDiscountPrice(targetReservationForEdit.discountPrice || 0);
      setEditParkingSpace(targetReservationForEdit.parkingSpace || '');
      setEditCarNumber(targetReservationForEdit.carNumber || '');
      setEditCarModel(targetReservationForEdit.carModel || '');
      setEditAdminMemo(targetReservationForEdit.adminMemo || '');
    }
  }, [isOpen, targetReservationForEdit]);

  const calculatedNetTotal = useMemo(() => {
    if (!targetReservationForEdit) return 0;
    const bp = Number(editBasePrice) || 0;
    const vp = Number(editValetPrice) || 0;
    const op = Number(editOvertimePrice) || 0;
    const dp = Number(editDiscountPrice) || 0;
    return bp + vp + op - dp;
  }, [targetReservationForEdit, editBasePrice, editValetPrice, editOvertimePrice, editDiscountPrice]);

  /** 내역 칸을 하나도 안 채우면 기존 totalPrice 유지 (0원 덮어쓰기 방지) */
  const hasManualBreakdown =
    (Number(editBasePrice) || 0) > 0 ||
    (Number(editValetPrice) || 0) > 0 ||
    (Number(editOvertimePrice) || 0) > 0 ||
    (Number(editDiscountPrice) || 0) > 0;

  const calculatedVatIncludedTotal = useMemo(() => {
    return Math.round(Math.max(0, calculatedNetTotal) * 1.1);
  }, [calculatedNetTotal]);

  const saveTotalPrice = hasManualBreakdown
    ? calculatedVatIncludedTotal
    : Number(targetReservationForEdit?.totalPrice) || 0;

  if (!isOpen || !targetReservationForEdit) return null;

  const handleSaveAdminReservationEdit = async () => {
    if (hasManualBreakdown && saveTotalPrice <= 0) {
      if (!await appConfirm('최종 합계가 0원입니다. 그대로 저장할까요?')) return;
    }

    const updatePayload = {
      basePrice: Number(editBasePrice) || 0,
      valetPrice: Number(editValetPrice) || 0,
      overtimePrice: Number(editOvertimePrice) || 0,
      discountPrice: Number(editDiscountPrice) || 0,
      totalPrice: saveTotalPrice,
      parkingSpace: editParkingSpace.trim(),
      carNumber: editCarNumber.trim(),
      carModel: editCarModel.trim(),
      adminMemo: editAdminMemo.trim(),
      updatedAt: new Date().toISOString(),
      updatedBy: isEmployee ? employeeName : (isSuperAdmin ? '본사 마스터(최고관리자)' : '업체 마스터')
    };

    try {
      await patchReservation(targetReservationForEdit.id || '', updatePayload, {
        skipPriceEnrich: true,
      });
      onUpdateReservations((prev) =>
        prev.map((r) =>
          r.id === targetReservationForEdit.id ? { ...r, ...updatePayload } : r
        )
      );
      alert("예약 정보가 저장되었습니다.");
    } catch (_) {
      alert("저장에 실패했습니다. 인터넷 연결 후 다시 시도해 주세요.");
    } finally {
      onClose();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-neutral-950/80 backdrop-blur-xs z-[150]">
      <div 
        onClick={onClose}
        className="absolute inset-x-0 inset-y-0 cursor-pointer"
      />
      <div className="relative bg-neutral-900 border border-neutral-800 w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[95vh]">
        <div className="p-4 border-b border-neutral-850 flex items-center justify-between bg-[#1C1C1E]">
          <div className="flex items-center gap-2">
            <Settings className="text-amber-500 animate-spin" size={16} />
            <div>
              <span className="text-[13px] font-black text-white block">예약 정보 수동 수정</span>
              <span className="text-[13px] text-zinc-500 font-bold">관리자 전용 · 저장 시 즉시 반영됩니다</span>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-1.5 bg-neutral-950 hover:bg-neutral-850 text-zinc-400 rounded-xl text-[13px] font-black cursor-pointer border border-neutral-850"
          >
            <X size={12} />
          </button>
        </div>

        <div className="overflow-y-auto p-5 flex-1 space-y-4 max-h-[70vh]">
          {/* Reservation Header */}
          <div className="p-3.5 bg-neutral-950 border border-neutral-850 rounded-2xl flex items-center justify-between gap-3">
            <div className="space-y-0.5 min-w-0">
              <span className="text-[13px] text-zinc-500 font-semibold block">{displayBookingNo(targetReservationForEdit) ? '예약번호' : '접수 번호'}</span>
              <span className="text-[13px] font-black text-white font-mono">{displayBookingNo(targetReservationForEdit) || targetReservationForEdit.receiptCode || targetReservationForEdit.id}</span>
            </div>
            {operatorBrandLabel ? (
              <MetaField label="업체" value={operatorBrandLabel} className="shrink-0 text-right" />
            ) : (
              <span className="text-[13px] text-zinc-300 shrink-0">
                {targetReservationForEdit.companyName}
              </span>
            )}
          </div>

          {/* 1st Section: Vehicles/Model space */}
          <div className="grid grid-cols-3 gap-3 text-[13px] font-sans">
            <div>
              <label className="text-[13px] font-bold text-zinc-500 block mb-1">차량 모델</label>
              <input 
                type="text" 
                value={editCarModel}
                onChange={e => setEditCarModel(e.target.value)}
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-zinc-200 font-black focus:border-amber-500 outline-none"
              />
            </div>
            <div>
              <label className="text-[13px] font-bold text-zinc-500 block mb-1">차량 번호</label>
              <input 
                type="text" 
                value={editCarNumber}
                onChange={e => setEditCarNumber(e.target.value)}
                className="w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-zinc-200 font-black focus:border-amber-500 outline-none"
              />
            </div>
            <div>
              <label className="text-[13px] font-bold text-zinc-500 block mb-1">주차공간 배정구획</label>
              <input 
                type="text" 
                value={editParkingSpace}
                onChange={e => setEditParkingSpace(e.target.value.toUpperCase())}
                placeholder="예: B-02 / 옥외"
                className="w-full px-3 py-2 bg-neutral-950 border border-[#A855F7]/30 rounded-xl text-purple-400 font-black focus:border-amber-500 outline-none text-center font-mono placeholder-purple-900/30"
              />
            </div>
          </div>

          {/* 2nd Section: Pricing Details manually defined (with VAT) */}
          <div className="p-4 bg-neutral-955 border border-neutral-850 rounded-2xl space-y-3 font-sans text-[13px]">
            <span className="text-[13px] font-extrabold text-amber-500 tracking-wider block">결제 금액 수정</span>
            
            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className="text-[13px] font-bold text-zinc-500 block mb-1">기본보관료 (공급가액)</label>
                <input 
                  type="number" 
                  value={editBasePrice || ''}
                  onChange={e => setEditBasePrice(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-xl text-zinc-200 font-mono focus:border-amber-500 outline-none text-right font-black"
                />
              </div>
              <div>
                <label className="text-[13px] font-bold text-zinc-500 block mb-1">종합 발렛비 (대행 가산금)</label>
                <input 
                  type="number" 
                  value={editValetPrice || ''}
                  onChange={e => setEditValetPrice(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-xl text-zinc-200 font-mono focus:border-amber-500 outline-none text-right font-black"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5 pt-1">
              <div>
                <label className="text-[13px] font-bold text-zinc-500 block mb-1">초과요금 (연장일차 추가분)</label>
                <input 
                  type="number" 
                  value={editOvertimePrice || ''}
                  onChange={e => setEditOvertimePrice(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-xl text-zinc-200 font-mono focus:border-amber-500 outline-none text-right font-black"
                />
              </div>
              <div>
                <label className="text-[13px] font-bold text-zinc-500 block mb-1">할인요금 (차감액)</label>
                <input 
                  type="number" 
                  value={editDiscountPrice || ''}
                  onChange={e => setEditDiscountPrice(Math.max(0, Number(e.target.value)))}
                  className="w-full px-3 py-2 bg-neutral-900 border border-rose-900/30 rounded-xl text-rose-450 font-mono focus:border-amber-500 outline-none text-right font-black"
                />
              </div>
            </div>

            {/* Price summaries with VAT */}
            <div className="bg-[#1C1C1E] border border-neutral-800/40 p-3 rounded-xl space-y-1.5 mt-2.5">
              {hasManualBreakdown ? (
                <>
                  <div className="flex justify-between items-center text-[13px] text-zinc-400">
                    <span>공급합계 (순액)</span>
                    <span className="font-mono font-bold text-white">{calculatedNetTotal.toLocaleString()}원</span>
                  </div>
                  <div className="flex justify-between items-center text-[13px] text-zinc-400 border-b border-neutral-800 pb-1.5 mb-1">
                    <span>부가가치세 (10%)</span>
                    <span className="font-mono text-zinc-450">{Math.round(Math.max(0, calculatedNetTotal) * 0.1).toLocaleString()}원</span>
                  </div>
                </>
              ) : (
                <p className="text-[13px] text-zinc-500 leading-relaxed border-b border-neutral-800 pb-1.5 mb-1">
                  요금 내역을 입력하지 않으면 기존 금액({(targetReservationForEdit.totalPrice || 0).toLocaleString()}원)을 유지합니다.
                </p>
              )}
              <div className="flex justify-between items-center text-[13px] font-black">
                <span className="text-amber-500 flex items-center gap-1">
                  저장될 금액
                  {hasManualBreakdown ? (
                    <span className="text-[13px] text-zinc-500 font-normal">(VAT 포함)</span>
                  ) : null}
                </span>
                <span className="text-amber-400 font-mono text-[15px] tracking-tight text-right">
                  {saveTotalPrice.toLocaleString()}원
                </span>
              </div>
            </div>
          </div>

          {/* 3rd Section: Admin notes */}
          <div className="bg-neutral-950 border border-neutral-850 p-4 rounded-xl space-y-1.5 font-sans text-[13px]">
            <label className="text-[13px] font-bold text-zinc-500 block mb-1 tracking-wider">관리자 메모</label>
            <textarea 
              value={editAdminMemo}
              onChange={e => setEditAdminMemo(e.target.value)}
              placeholder="고객 요청사항이나 주차 위치를 적어 주세요."
              className="w-full h-16 px-3 py-2 bg-neutral-900 border border-neutral-800 rounded-xl text-zinc-300 font-semibold placeholder-zinc-750 outline-none focus:border-amber-500 text-[13px] leading-relaxed resize-none"
            />
          </div>

          {/* 4th Section: Master Override Status Buttons */}
          <div className="bg-neutral-955 border border-red-955/40 p-4 rounded-xl space-y-3 font-sans text-[13px]">
            <div className="flex items-center gap-1.5 text-zinc-400 font-bold uppercase tracking-wider text-[13px]">
              <ShieldCheck size={13} className="text-red-500 animate-pulse" />
              <span>차량 상태 강제 변경</span>
            </div>
            <p className="text-[13px] text-zinc-500 leading-normal">
              현장 상황에 맞춰 차량 상태를 직접 바꿀 수 있습니다. 변경하면 즉시 저장되며 손님 앱에도 바로 반영됩니다.
            </p>

            <div className="pt-1.5">
              {targetReservationForEdit.status !== 'request_out' && targetReservationForEdit.status !== 'completed_out' && targetReservationForEdit.status !== 'cancelled' ? (
                <button
                  type="button"
                  onClick={async () => {
                    if (await appConfirm("차량 상태를 출고요청으로 변경하시겠습니까? 즉시 반영됩니다.")) {
                      await handleUpdateValetStatus(targetReservationForEdit.id || '', 'request_out');
                    }
                  }}
                  className="w-full py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-[13px] font-black transition-colors flex items-center justify-center gap-2 shadow-md cursor-pointer"
                >
                  <AlertCircle size={13} />
                  강제 출고요청 전환
                </button>
              ) : targetReservationForEdit.status === 'request_out' ? (
                <button
                  type="button"
                  onClick={async () => {
                    if (await appConfirm("차량 상태를 출고완료로 변경하시겠습니까? 즉시 반영됩니다.")) {
                      await handleUpdateValetStatus(targetReservationForEdit.id || '', 'completed_out', {
                        actualExitTime: getKSTDateTimeString()
                      });
                    }
                  }}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[13px] font-black transition-colors flex items-center justify-center gap-2 shadow-md cursor-pointer"
                >
                  <CheckCircle2 size={13} />
                  강제 반납완료 처리
                </button>
              ) : (
                <div className="text-center py-2.5 bg-neutral-900 border border-neutral-850 rounded-lg text-zinc-500 text-[13px] font-bold">
                  이미 출고완료(반납 완료) 되었거나 취소된 예약입니다.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-neutral-850 flex gap-2 bg-neutral-900/60 shadow-lg">
          <button 
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 bg-[#1C1C1E] hover:bg-neutral-800 text-zinc-400 rounded-lg text-[13px] font-bold border border-neutral-850 transition-colors cursor-pointer"
          >
            닫기
          </button>
          <button 
            type="button"
            onClick={async () => {
              const picked = await appCancelReason('누가 취소했나요?');
              if (picked) {
                handleUpdateValetStatus(targetReservationForEdit.id || '', 'cancelled', {
                  cancelledBy: picked.by,
                  cancelReason: picked.reason || cancelledByLabel(picked.by) || '관리자 취소 처리',
                  cancelledAt: new Date(Date.now() + 9 * 60 * 60 * 1000)
                    .toISOString()
                    .replace('T', ' ')
                    .substring(0, 19),
                });
                onClose();
              }
            }}
            className="px-4 py-2.5 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-[13px] font-bold transition-colors whitespace-nowrap cursor-pointer hover:scale-[1.02]"
          >
            예약 취소
          </button>
          <button 
            type="button"
            onClick={handleSaveAdminReservationEdit}
            className="flex-1 py-2.5 bg-amber-500 hover:bg-amber-440 text-neutral-950 rounded-lg text-[13px] font-bold shadow-md shadow-amber-500/15 transition-all flex items-center justify-center gap-1.5 cursor-pointer hover:scale-[1.01]"
          >
            <CheckCircle2 size={13} />
            정보 변경 완료
          </button>
        </div>
      </div>
    </div>
  );
}
