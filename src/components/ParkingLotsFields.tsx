import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, Plus, Trash2, X } from 'lucide-react';
import ParkingPinMap from './ParkingPinMap';
import type { PartnerParkingLotForm } from '../utils/companyProfile';
import {
  createEmptyParkingLotForm,
  MAX_LOT_PHOTOS,
  nextParkingLotName,
  normalizeLotPhotos,
} from '../utils/companyProfile';
import { readImageFilesAsDataUrls } from '../utils/imageFile';
import type { AirportId } from '../utils/airport';

type Props = {
  airportId?: AirportId | string | null;
  lots: PartnerParkingLotForm[];
  showIndoor: boolean;
  showOutdoor: boolean;
  onChange: (lots: PartnerParkingLotForm[]) => void;
  variant?: 'light' | 'dark';
  /** 위 「주차장 사진」(업체 대표 사진들) — 파일 없이 주차장 사진으로 골라 넣을 수 있게 */
  galleryPhotos?: string[];
};

function LotCard({
  lot,
  index,
  variant,
  airportId,
  onPatch,
  onRemove,
  canRemove,
  galleryPhotos = [],
}: {
  lot: PartnerParkingLotForm;
  index: number;
  variant: 'light' | 'dark';
  airportId?: AirportId | string | null;
  onPatch: (patch: Partial<PartnerParkingLotForm>) => void;
  onRemove: () => void;
  canRemove: boolean;
  galleryPhotos?: string[];
}) {
  const panelCls =
    variant === 'dark'
      ? 'rounded-xl border border-neutral-850 bg-[#131315] p-3 space-y-3'
      : 'rounded-xl border border-slate-200 bg-white p-3 space-y-3';
  const inputCls =
    variant === 'dark'
      ? 'w-full px-3 py-2 bg-neutral-950 border border-neutral-800 rounded-xl text-[15px] text-zinc-100 outline-none focus:border-amber-500'
      : 'w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-[15px] text-slate-800 outline-none focus:border-indigo-400';
  const labelCls =
    variant === 'dark'
      ? 'text-[13px] text-zinc-400 font-bold block mb-1'
      : 'text-[13px] text-slate-500 font-bold block mb-1';
  const photoBoxCls =
    variant === 'dark'
      ? 'relative w-20 h-20 rounded-xl overflow-hidden border border-neutral-700 bg-neutral-900'
      : 'relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200 bg-slate-100';
  const addPhotoCls =
    variant === 'dark'
      ? 'w-20 h-20 rounded-xl border border-dashed border-neutral-600 bg-[#141416] text-zinc-500 hover:border-amber-500/50 hover:text-amber-400 flex flex-col items-center justify-center gap-1 disabled:opacity-60'
      : 'w-20 h-20 rounded-xl border border-dashed border-slate-300 bg-white text-slate-500 hover:border-indigo-400 hover:text-indigo-600 flex flex-col items-center justify-center gap-1 disabled:opacity-60';

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const lotLabel = lot.type === 'indoor' ? '실내' : '야외';
  const photos = normalizeLotPhotos(lot.photos);
  const canAddMore = photos.length < MAX_LOT_PHOTOS;
  const pickable = galleryPhotos.filter((u) => u && !photos.includes(u));

  const handlePickPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const remaining = MAX_LOT_PHOTOS - photos.length;
    if (remaining <= 0) {
      alert(`주차장 한 곳에 사진은 ${MAX_LOT_PHOTOS}장만 올릴 수 있어요. 바꾸려면 지금 사진을 지우고 다시 올려 주세요.`);
      return;
    }
    try {
      setReading(true);
      // 선택 직후는 미리보기만. Storage 업로드는 「저장」 때 (대표 사진과 같은 방식)
      const dataUrls = (await readImageFilesAsDataUrls(files)).slice(0, remaining);
      onPatch({ photos: [...photos, ...dataUrls] });
    } catch (err) {
      alert(err instanceof Error ? err.message : '사진 추가에 실패했습니다.');
    } finally {
      setReading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className={panelCls}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-black text-indigo-500">
          {lot.type === 'indoor' ? '실내' : '야외'} #{index + 1}
        </span>
        {canRemove && (
          <button
            type="button"
            onClick={onRemove}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[12px] font-bold text-rose-400 hover:bg-rose-500/10"
          >
            <Trash2 size={12} />
            삭제
          </button>
        )}
      </div>

      <div>
        <label className={labelCls}>주차장 이름 *</label>
        <input
          type="text"
          value={lot.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          className={inputCls}
          placeholder={lot.type === 'indoor' ? '예: 실내1' : '예: 실외1'}
        />
      </div>

      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <label className={labelCls + ' mb-0'}>지도 핀</label>
          <span className="text-[13px] text-slate-400">검색·지도 탭으로 위치 지정</span>
        </div>
        <ParkingPinMap
          airportId={airportId}
          lat={lot.lat}
          lng={lot.lng}
          onChange={(lat, lng, address) =>
            onPatch({
              lat,
              lng,
              ...(address != null ? { parkingAddress: address } : {}),
            })
          }
        />
      </div>

      <div>
        <label className={labelCls}>주소</label>
        <input
          type="text"
          value={lot.parkingAddress}
          onChange={(e) => onPatch({ parkingAddress: e.target.value })}
          className={inputCls}
          placeholder="검색·핀 선택 시 자동 입력 · 필요하면 수정"
        />
      </div>

      <div>
        <label className={labelCls}>이 주차장 사진</label>
        <p className="text-[13px] text-slate-400 mb-2">
          손님이 {lotLabel}로 검색할 때와 손님 마이페이지에 이 사진이 나와요. {MAX_LOT_PHOTOS}장만 올려요.
        </p>
        <div className="flex flex-wrap gap-2">
          {photos.map((url, i) => (
            <div key={`${url.slice(0, 48)}_${i}`} className={photoBoxCls}>
              <img src={url} alt={`${lot.name || lotLabel} 사진 ${i + 1}`} className="w-full h-full object-cover" />
              <button
                type="button"
                onClick={() => onPatch({ photos: photos.filter((_, j) => j !== i) })}
                className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80"
                aria-label={`${lot.name || lotLabel} 사진 ${i + 1} 삭제`}
              >
                <X size={12} />
              </button>
            </div>
          ))}
          {canAddMore && (
            <button
              type="button"
              disabled={reading}
              onClick={() => fileInputRef.current?.click()}
              className={addPhotoCls}
            >
              {reading ? <Loader2 size={18} className="animate-spin" /> : <ImagePlus size={18} />}
              <span className="text-[13px] font-bold">{reading ? '추가 중…' : '추가'}</span>
            </button>
          )}
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple={MAX_LOT_PHOTOS > 1}
          className="hidden"
          onChange={(e) => void handlePickPhotos(e.target.files)}
        />
        {canAddMore && pickable.length > 0 && (
          <div className="mt-2">
            <p className="text-[13px] text-slate-400 mb-1">위 주차장 사진에서 고르기 (누르면 이 주차장 사진이 돼요)</p>
            <div className="flex flex-wrap gap-1.5">
              {pickable.map((url, i) => (
                <button
                  key={`${url.slice(0, 48)}_pick_${i}`}
                  type="button"
                  onClick={() => onPatch({ photos: [...photos, url].slice(0, MAX_LOT_PHOTOS) })}
                  className="w-12 h-12 rounded-lg overflow-hidden border border-dashed border-slate-400 opacity-80 hover:opacity-100"
                  aria-label={`주차장 사진 ${i + 1}을 ${lot.name || lotLabel} 사진으로 넣기`}
                >
                  <img src={url} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 실내/야외 주차장을 여러 개 등록 (이름 + 핀 + 주소 + 사진).
 * 터미널 거리(km) 입력은 사용하지 않음.
 */
export default function ParkingLotsFields({
  airportId = 'ICN',
  lots,
  showIndoor,
  showOutdoor,
  onChange,
  variant = 'light',
  galleryPhotos = [],
}: Props) {
  const sectionCls =
    variant === 'dark'
      ? 'rounded-xl border border-neutral-850 bg-neutral-900/40 p-3 space-y-3'
      : 'rounded-xl border border-slate-100 bg-slate-50/80 p-3 space-y-3';
  const titleCls =
    variant === 'dark'
      ? 'text-[13px] text-zinc-200 block font-black'
      : 'text-[13px] text-slate-700 block font-black';
  const addBtnCls =
    variant === 'dark'
      ? 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[13px] font-black border border-neutral-700 text-zinc-200 hover:bg-neutral-800'
      : 'inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-[13px] font-black border border-slate-200 text-slate-700 hover:bg-white';

  const indoorLots = lots.filter((l) => l.type === 'indoor');
  const outdoorLots = lots.filter((l) => l.type === 'outdoor');

  const patchLot = (id: string, patch: Partial<PartnerParkingLotForm>) => {
    onChange(lots.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const removeLot = (id: string) => {
    onChange(lots.filter((l) => l.id !== id));
  };

  const addLot = (type: 'indoor' | 'outdoor') => {
    const name = nextParkingLotName(lots, type);
    onChange([...lots, createEmptyParkingLotForm(type, name)]);
  };

  return (
    <div className={sectionCls}>
      <div>
        <label className={titleCls}>주차장 목록</label>
        <p className="text-[13px] text-slate-400 mt-1">
          실내·야외 각각 여러 곳을 등록할 수 있습니다. 이름 예: 실내1, 실외2. (공항까지
          거리는 더 이상 입력하지 않습니다.)
        </p>
      </div>

      {showIndoor && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-black text-zinc-400">실내 주차장</span>
            <button type="button" className={addBtnCls} onClick={() => addLot('indoor')}>
              <Plus size={12} />
              실내 추가
            </button>
          </div>
          {indoorLots.length === 0 ? (
            <p className="text-[13px] text-zinc-500 font-semibold px-1">등록된 실내 주차장 없음</p>
          ) : (
            indoorLots.map((lot, i) => (
              <LotCard
                key={lot.id}
                lot={lot}
                index={i}
                variant={variant}
                airportId={airportId}
                onPatch={(p) => patchLot(lot.id, p)}
                onRemove={() => removeLot(lot.id)}
                canRemove
                galleryPhotos={galleryPhotos}
              />
            ))
          )}
        </div>
      )}

      {showOutdoor && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-black text-zinc-400">야외 주차장</span>
            <button type="button" className={addBtnCls} onClick={() => addLot('outdoor')}>
              <Plus size={12} />
              야외 추가
            </button>
          </div>
          {outdoorLots.length === 0 ? (
            <p className="text-[13px] text-zinc-500 font-semibold px-1">등록된 야외 주차장 없음</p>
          ) : (
            outdoorLots.map((lot, i) => (
              <LotCard
                key={lot.id}
                lot={lot}
                index={i}
                variant={variant}
                airportId={airportId}
                onPatch={(p) => patchLot(lot.id, p)}
                onRemove={() => removeLot(lot.id)}
                canRemove
                galleryPhotos={galleryPhotos}
              />
            ))
          )}
        </div>
      )}
    </div>
  );
}
