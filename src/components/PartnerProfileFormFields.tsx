import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, X } from 'lucide-react';
import type { FacilityType } from '../types';
import type { PartnerProfileInput } from '../utils/companyProfile';
import ParkingLotsFields from './ParkingLotsFields';
import DocumentAutoImport from './DocumentAutoImport';
import {
  MAX_PARKING_PHOTOS,
  normalizeCompanyParkingPhotos,
} from '../lib/companyPhotos';
import { importCompanyDocuments, type ImportedDocType } from '../lib/documentImportApi';
import { useStaffDocumentUrl } from '../hooks/useStaffDocumentUrl';
import { readImageFilesAsDataUrls } from '../utils/imageFile';
import { getEnabledAirports, type AirportId } from '../utils/airport';
import { DatePickField } from './PickerFields';

type Props = {
  profile: PartnerProfileInput;
  onChange: (next: PartnerProfileInput) => void;
  /** Storage 업로드 경로용 — 없으면 로컬 미리보기만 유지 후 저장 시 업로드 */
  companyId?: string;
  variant?: 'light' | 'dark';
  /** true면 가입 스위치를 숨기고 보험 칸을 항상 연다 */
  insuranceRequired?: boolean;
};

const FACILITY_OPTIONS: { value: FacilityType; label: string; desc: string }[] = [
  { value: 'indoor', label: '실내', desc: '실내 주차장만 운영' },
  { value: 'outdoor', label: '실외', desc: '야외 주차장만 운영' },
  { value: 'mixed', label: '실내+실외', desc: '실내·야외 모두 운영' },
];

function photosFromProfile(profile: PartnerProfileInput): string[] {
  if (profile.imageUrls.length > 0) return normalizeCompanyParkingPhotos(profile.imageUrls);
  if (profile.imageUrl.trim()) return [profile.imageUrl.trim()];
  return [];
}

function withPhotos(profile: PartnerProfileInput, urls: string[]): PartnerProfileInput {
  const imageUrls = normalizeCompanyParkingPhotos(urls);
  return {
    ...profile,
    imageUrls,
    imageUrl: imageUrls[0] || '',
  };
}

function isPdfUrl(url: string): boolean {
  try {
    return /\.pdf(\?|$)/i.test(decodeURIComponent(url));
  } catch {
    return false;
  }
}

type VerificationDocKey =
  | 'businessRegistrationUrl'
  | 'insuranceCertificateUrl';

function VerificationDocumentSlot({
  label,
  url,
  disabled,
  disabledHint,
  variant,
  onPick,
  onClear,
}: {
  label: string;
  url: string;
  disabled?: boolean;
  disabledHint?: string;
  variant: 'light' | 'dark';
  onPick: () => void;
  onClear: () => void;
}) {
  const labelCls =
    variant === 'dark'
      ? 'text-[13px] text-zinc-300 block mb-1 font-bold'
      : 'text-[13px] text-slate-500 block mb-1 font-bold';
  const boxCls =
    variant === 'dark'
      ? 'rounded-xl border border-neutral-800 bg-[#141416] p-2 space-y-2'
      : 'rounded-xl border border-slate-200 bg-white p-2 space-y-2';
  const addBtnCls =
    variant === 'dark'
      ? 'w-full min-h-[5.5rem] rounded-lg border border-dashed border-neutral-600 bg-neutral-900/60 text-zinc-500 hover:border-amber-500/50 hover:text-amber-400 flex flex-col items-center justify-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed'
      : 'w-full min-h-[5.5rem] rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-500 hover:border-indigo-400 hover:text-indigo-600 flex flex-col items-center justify-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed';

  const viewUrl = useStaffDocumentUrl(url);

  return (
    <div className={boxCls}>
      <p className={labelCls}>{label}</p>
      {url ? (
        <div className="relative overflow-hidden rounded-lg ring-1 ring-slate-200 dark:ring-neutral-700">
          {isPdfUrl(url) ? (
            <a
              href={viewUrl}
              target="_blank"
              rel="noreferrer"
              className="flex min-h-[5.5rem] items-center justify-center text-[13px] font-bold underline underline-offset-2 text-sky-300"
            >
              PDF 열기
            </a>
          ) : (
            <img src={viewUrl} alt={label} className="max-h-28 w-full object-contain bg-slate-50 dark:bg-neutral-900" />
          )}
          <button
            type="button"
            onClick={onClear}
            className="absolute right-1.5 top-1.5 rounded-full bg-black/60 p-1 text-white"
            aria-label={`${label} 삭제`}
          >
            <X size={12} />
          </button>
        </div>
      ) : (
        <button type="button" onClick={onPick} disabled={disabled} className={addBtnCls}>
          <ImagePlus size={16} />
          <span className="text-[13px] font-bold">이미지 올리기</span>
        </button>
      )}
      {disabled && disabledHint ? (
        <p className="text-[13px] text-zinc-500 font-medium leading-snug">{disabledHint}</p>
      ) : url ? (
        <button
          type="button"
          onClick={onPick}
          className={`text-[13px] font-bold underline underline-offset-2 ${
            variant === 'dark' ? 'text-amber-400' : 'text-indigo-600'
          }`}
        >
          다시 선택
        </button>
      ) : null}
    </div>
  );
}

export default function PartnerProfileFormFields({
  profile,
  onChange,
  companyId,
  variant = 'light',
  insuranceRequired = false,
}: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const businessDocInputRef = useRef<HTMLInputElement>(null);
  const insuranceDocInputRef = useRef<HTMLInputElement>(null);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const [uploading, setUploading] = useState(false);
  const [readingDoc, setReadingDoc] = useState<VerificationDocKey | null>(null);

  const set = <K extends keyof PartnerProfileInput>(key: K, value: PartnerProfileInput[K]) => {
    onChange({ ...profile, [key]: value });
  };

  const labelCls =
    variant === 'dark'
      ? 'text-[13px] text-zinc-300 block mb-1 font-bold'
      : 'text-[13px] text-slate-500 block mb-1 font-bold';
  const inputCls =
    variant === 'dark'
      ? 'w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/50'
      : 'w-full px-3 py-2 border border-slate-200 bg-white text-slate-900 rounded-xl focus:outline-none focus:ring-1 focus:ring-indigo-500';
  const sectionCls =
    variant === 'dark'
      ? 'rounded-xl border border-neutral-800 bg-[#1C1C1E]/60 p-3 space-y-3'
      : 'rounded-xl border border-slate-100 bg-slate-50/80 p-3 space-y-3';
  const hintCls = variant === 'dark' ? 'text-[13px] text-zinc-500 mb-2' : 'text-[13px] text-slate-400 mb-2';
  const facilityActiveCls =
    variant === 'dark'
      ? 'border-amber-500/60 bg-amber-500/10 text-amber-200 shadow-xs'
      : 'border-indigo-500 bg-indigo-50 text-indigo-800 shadow-xs';
  const facilityIdleCls =
    variant === 'dark'
      ? 'border-neutral-700 bg-[#141416] text-zinc-400 hover:border-neutral-600'
      : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300';
  const photoBoxCls =
    variant === 'dark'
      ? 'relative w-20 h-20 rounded-xl overflow-hidden border border-neutral-700 bg-neutral-900'
      : 'relative w-20 h-20 rounded-xl overflow-hidden border border-slate-200 bg-slate-100';
  const addPhotoCls =
    variant === 'dark'
      ? 'w-20 h-20 rounded-xl border border-dashed border-neutral-600 bg-[#141416] text-zinc-500 hover:border-amber-500/50 hover:text-amber-400 flex flex-col items-center justify-center gap-1 disabled:opacity-60'
      : 'w-20 h-20 rounded-xl border border-dashed border-slate-300 bg-white text-slate-500 hover:border-indigo-400 hover:text-indigo-600 flex flex-col items-center justify-center gap-1 disabled:opacity-60';

  const showIndoor = profile.facilityType === 'indoor' || profile.facilityType === 'mixed';
  const showOutdoor = profile.facilityType === 'outdoor' || profile.facilityType === 'mixed';
  const photos = photosFromProfile(profile);
  const canAddMore = photos.length < MAX_PARKING_PHOTOS;

  const handlePickPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const remaining = MAX_PARKING_PHOTOS - photos.length;
    if (remaining <= 0) {
      alert(`주차장 사진은 최대 ${MAX_PARKING_PHOTOS}장까지 등록할 수 있습니다.`);
      return;
    }

    try {
      setUploading(true);
      const dataUrls = (await readImageFilesAsDataUrls(files)).slice(0, remaining);
      // 선택 직후는 미리보기만 반영. Storage 업로드는 「저장」 시 처리
      // (즉시 업로드는 Auth/권한 실패 시 미리보기조차 안 남는 문제가 있음)
      onChange(withPhotos(profileRef.current, [...photos, ...dataUrls]));
    } catch (err) {
      const msg = err instanceof Error ? err.message : '사진 추가에 실패했습니다.';
      alert(msg);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const removePhotoAt = (index: number) => {
    const next = photos.filter((_, i) => i !== index);
    onChange(withPhotos(profile, next));
  };

  const pickVerificationDocument = (key: VerificationDocKey) => {
    if (key === 'businessRegistrationUrl') businessDocInputRef.current?.click();
    else insuranceDocInputRef.current?.click();
  };

  /**
   * 원본은 본사·업체만 보는 보관함에 올리고, 서버가 주민등록번호를 가린 사본의 공개 주소만 프로필에 넣는다.
   * (예전에는 원본을 공개 폴더에 올리고 그 주소를 그대로 저장했다)
   */
  const handleVerificationDocumentFile = async (file: File | undefined, key: VerificationDocKey) => {
    if (!file) return;
    const want: ImportedDocType =
      key === 'businessRegistrationUrl' ? 'business_registration' : 'insurance_certificate';
    const label = key === 'businessRegistrationUrl' ? '사업자등록증' : '보험증권';
    setReadingDoc(key);
    try {
      const [r] = await importCompanyDocuments(companyId || '', [file]);
      if (!r?.ok) {
        alert(r?.error || '서류를 읽지 못했어요. 다시 올려 주세요.');
      } else if (r.docType !== want || !r.publicUrl) {
        alert(`${label}으로 읽히지 않았어요. 위의 「서류 한 번에 올리기」로 올려서 확인해 주세요.`);
      } else if (!r.publishable) {
        alert(
          '가려지지 않은 주민등록번호가 남았을 수 있어요. 위의 「서류 한 번에 올리기」로 올려서 확인하거나, 번호를 가린 사본을 올려 주세요.'
        );
      } else {
        onChange({ ...profileRef.current, [key]: r.publicUrl });
      }
    } catch (err) {
      alert(err instanceof Error ? err.message : '서류를 올리지 못했어요.');
    } finally {
      setReadingDoc(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className={sectionCls}>
        <div>
          <label className={labelCls}>운영 공항 *</label>
          <p className={hintCls}>
            업체당 공항 1곳. 선택하면 터미널(T1·T2 / 국내선·국제선)이 자동으로 맞춰집니다.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {getEnabledAirports().map((a) => {
              const active = profile.airport === a.id;
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() =>
                    onChange({
                      ...profile,
                      airport: a.id as AirportId,
                    })
                  }
                  className={`px-2 py-2 rounded-xl text-left border transition-all ${
                    active ? facilityActiveCls : facilityIdleCls
                  }`}
                >
                  <span className="block text-[13px] font-black">{a.shortName}</span>
                  <span className="block text-[13px] font-medium mt-0.5 opacity-80">
                    {a.terminals.map((t) => t.shortLabel).join(' · ')}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className={sectionCls}>
        <div>
          <label className={labelCls}>주차 시설 유형 *</label>
          <div className="grid grid-cols-3 gap-2">
            {FACILITY_OPTIONS.map((opt) => {
              const active = profile.facilityType === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => set('facilityType', opt.value)}
                  className={`px-2 py-2 rounded-xl text-left border transition-all ${
                    active ? facilityActiveCls : facilityIdleCls
                  }`}
                >
                  <span className="block text-[13px] font-black">{opt.label}</span>
                  <span className="block text-[13px] font-medium mt-0.5 opacity-80">{opt.desc}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 도로명 주소는 아래 지도 핀에서 자동 채움 */}
      </div>

      <div className={sectionCls}>
        <div>
          <label className={labelCls}>주차장 사진</label>
          <p className={hintCls}>첫 장이 대표 사진이에요. 최대 {MAX_PARKING_PHOTOS}장.</p>
          {profile.facilityType === 'mixed' && (
            <p className={hintCls}>
              실내·야외를 둘 다 하면 아래 주차장 목록에서 주차장마다 사진을 올려 주세요. 손님이 야외로 찾으면
              야외 사진, 실내로 찾으면 실내 사진이 나와요.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {photos.map((url, index) => (
              <div
                key={`${url.slice(0, 48)}_${index}`}
                className={photoBoxCls}
              >
                <img src={url} alt={`주차장 사진 ${index + 1}`} className="w-full h-full object-cover" />
                {index === 0 && (
                  <span className="absolute left-1 top-1 rounded bg-amber-500 px-1 py-0.5 text-[12px] font-black text-black">
                    대표
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => removePhotoAt(index)}
                  className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white hover:bg-black/80"
                  aria-label={`사진 ${index + 1} 삭제`}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
            {canAddMore && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className={addPhotoCls}
              >
                {uploading ? <Loader2 size={18} className="animate-spin" /> : <ImagePlus size={18} />}
                <span className="text-[13px] font-bold">{uploading ? '추가 중…' : '추가'}</span>
              </button>
            )}
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => void handlePickPhotos(e.target.files)}
          />
        </div>
      </div>

      <ParkingLotsFields
        airportId={profile.airport}
        lots={profile.parkingLots}
        showIndoor={showIndoor}
        showOutdoor={showOutdoor}
        onChange={(parkingLots) =>
          onChange({
            ...profileRef.current,
            parkingLots,
          })
        }
        variant={variant}
        galleryPhotos={photos}
      />

      <DocumentAutoImport
        companyId={companyId}
        profile={profile}
        onChange={onChange}
        variant={variant}
      />

      <div className={sectionCls}>
        <div>
          <p className={labelCls}>증명서류</p>
          <p className={`${hintCls} mt-0`}>
            원본은 본사와 업체만 볼 수 있게 보관하고, 주민등록번호를 가린 사본이 손님 화면에 공개됩니다. JPG/PNG
            이미지를 올려 주세요.
          </p>
        </div>
        <input
          ref={businessDocInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            void handleVerificationDocumentFile(e.target.files?.[0], 'businessRegistrationUrl');
            e.target.value = '';
          }}
        />
        <input
          ref={insuranceDocInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            void handleVerificationDocumentFile(e.target.files?.[0], 'insuranceCertificateUrl');
            e.target.value = '';
          }}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <VerificationDocumentSlot
            label="사업자 등록증"
            url={profile.businessRegistrationUrl}
            variant={variant}
            disabled={readingDoc === 'businessRegistrationUrl'}
            disabledHint={readingDoc === 'businessRegistrationUrl' ? '서류를 읽는 중이에요…' : undefined}
            onPick={() => pickVerificationDocument('businessRegistrationUrl')}
            onClear={() => set('businessRegistrationUrl', '')}
          />
          <VerificationDocumentSlot
            label="보험"
            url={profile.insuranceCertificateUrl}
            variant={variant}
            disabled={
              readingDoc === 'insuranceCertificateUrl' ||
              (!insuranceRequired && !profile.insuranceEnrolled)
            }
            disabledHint={
              readingDoc === 'insuranceCertificateUrl'
                ? '서류를 읽는 중이에요…'
                : !insuranceRequired && !profile.insuranceEnrolled
                  ? '보험 가입을 켜면 업로드할 수 있습니다.'
                  : undefined
            }
            onPick={() => pickVerificationDocument('insuranceCertificateUrl')}
            onClear={() => set('insuranceCertificateUrl', '')}
          />
        </div>
      </div>

      <div className={sectionCls}>
        {!insuranceRequired ? (
          <div className="flex items-center justify-between gap-2">
            <label className={labelCls}>보험 가입 여부</label>
            <button
              type="button"
              onClick={() => set('insuranceEnrolled', !profile.insuranceEnrolled)}
              className={`px-3 py-1.5 rounded-lg text-[12px] font-black border transition-all ${
                profile.insuranceEnrolled
                  ? variant === 'dark'
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                  : variant === 'dark'
                    ? 'bg-neutral-900 border-neutral-700 text-zinc-500'
                    : 'bg-slate-100 border-slate-200 text-slate-500'
              }`}
            >
              {profile.insuranceEnrolled ? '가입' : '미가입'}
            </button>
          </div>
        ) : (
          <p className={labelCls}>보험</p>
        )}

        {(insuranceRequired || profile.insuranceEnrolled) && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>보험사</label>
                <input
                  type="text"
                  value={profile.insuranceProvider}
                  onChange={(e) => set('insuranceProvider', e.target.value)}
                  className={inputCls}
                  placeholder="예: DB손해보험"
                />
              </div>
              <div>
                <label className={labelCls}>보험 종류</label>
                <input
                  type="text"
                  value={profile.insuranceProductName}
                  onChange={(e) => set('insuranceProductName', e.target.value)}
                  className={inputCls}
                  placeholder="예: 배상책임보험"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="insurance-period-start" className={labelCls}>
                  보험 시작일
                </label>
                <DatePickField
                  id="insurance-period-start"
                  value={profile.insurancePeriodStart}
                  onChange={(v) => set('insurancePeriodStart', v)}
                  ariaLabel="보험 시작일"
                  className={`${inputCls} text-left`}
                />
              </div>
              <div>
                <label htmlFor="insurance-period-end" className={labelCls}>
                  보험 만기일
                </label>
                <DatePickField
                  id="insurance-period-end"
                  value={profile.insurancePeriodEnd}
                  minDate={profile.insurancePeriodStart || undefined}
                  onChange={(v) => set('insurancePeriodEnd', v)}
                  ariaLabel="보험 만기일"
                  className={`${inputCls} text-left`}
                />
              </div>
            </div>
            <p className={`-mt-1 text-[13px] font-medium ${hintCls}`}>
              증권에 적힌 보험기간을 그대로 적어 주세요. 만기가 지나면 손님 앱에 「보험 갱신 확인 중」으로
              바뀌어요.
            </p>
            <div>
              <label className={labelCls}>보상 한도 · 손님 앱 노출</label>
              <input
                type="text"
                value={profile.insuranceCoverageLimitText}
                onChange={(e) => set('insuranceCoverageLimitText', e.target.value)}
                className={inputCls}
                placeholder="예: 대인 1억 · 대물 1억 · 자차 5천만"
              />
              <p className={`mt-1 text-[13px] font-medium ${hintCls}`}>
                대인·대물·자차를 한 줄에 적습니다. 문구가 있으면 손님 앱 상세·예약·내 예약 보험 칸에
                노출됩니다(비교 카드 제외). 비우면 숨깁니다. 보험증권은 위 「증명서류」에 등록합니다.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
