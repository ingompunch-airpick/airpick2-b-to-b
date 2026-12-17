import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { storage } from '../firebase';
import { ensureFirestoreAuth } from './firebaseAuth';
import { MAX_LOT_PHOTOS, type PartnerProfileInput } from '../utils/companyProfile';

const UPLOAD_TIMEOUT_MS = 90_000;
const MAX_PARKING_PHOTOS = 5;

export function isRemoteImageUrl(value: string): boolean {
  const v = value.trim();
  return (v.startsWith('http://') || v.startsWith('https://')) && !v.startsWith('data:');
}

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `${label} 시간 초과 (${UPLOAD_TIMEOUT_MS / 1000}초). Storage 규칙·네트워크를 확인하세요.`
          )
        ),
      UPLOAD_TIMEOUT_MS
    );
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function dataUrlToCompressedBlob(dataUrl: string, maxWidth = 1600): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('이미지 처리 실패'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('이미지 압축 실패'))),
          'image/jpeg',
          0.82
        );
      } catch (e) {
        reject(e instanceof Error ? e : new Error('이미지 처리 실패'));
      }
    };
    img.onerror = () =>
      reject(new Error('이미지를 읽을 수 없습니다. JPG/PNG 파일을 다시 선택해 주세요.'));
    img.src = dataUrl;
  });
}

function formatUploadError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  const message = err instanceof Error ? err.message : String(err);
  if (code === 'storage/unauthorized' || message.includes('permission')) {
    return 'Storage 권한 거부: 본사 계정으로 로그인했는지 확인하세요. (주차장 사진은 본사만 업로드 가능)';
  }
  if (code === 'storage/unknown' || message.includes('404') || message.includes('bucket')) {
    return 'Storage 버킷 오류: Console에서 Storage를 먼저 활성화하세요.';
  }
  if (code?.startsWith('auth/') || message.includes('본사 권한')) {
    return message.includes('본사')
      ? message
      : `로그인 오류(${code || 'auth'}): 본사 Firebase 이메일 로그인을 확인하세요.`;
  }
  return message || '알 수 없는 업로드 오류';
}

export function normalizeCompanyParkingPhotos(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const url = String(raw || '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
    if (out.length >= MAX_PARKING_PHOTOS) break;
  }
  return out;
}

/** 가맹점 주차장 사진 → companies/{companyId}/parking/… */
export async function uploadCompanyParkingImages(
  companyId: string,
  sources: string[],
  /** 파일 이름 구분용 (주차장별 사진). 비우면 업체 대표 사진 */
  nameTag = ''
): Promise<string[]> {
  if (!companyId || sources.length === 0) return [];

  await ensureFirestoreAuth();
  const safeCompany = companyId.replace(/[^\w-]/g, '_').toLowerCase();
  const urls: string[] = [];

  for (let i = 0; i < sources.length; i++) {
    const src = sources[i]?.trim();
    if (!src) continue;

    if (isRemoteImageUrl(src)) {
      urls.push(src);
      continue;
    }

    if (!src.startsWith('data:')) {
      console.warn('Skipped non-image entry at index', i);
      continue;
    }

    try {
      const blob = await dataUrlToCompressedBlob(src);
      const safeTag = nameTag.replace(/[^\w-]/g, '_').slice(0, 40);
      const path = `companies/${safeCompany}/parking/${Date.now()}_${safeTag ? `${safeTag}_` : ''}${i}.jpg`;
      const storageRef = ref(storage, path);
      await withTimeout(
        uploadBytes(storageRef, blob, { contentType: 'image/jpeg' }),
        `주차장 사진 ${i + 1} 업로드`
      );
      const downloadUrl = await withTimeout(getDownloadURL(storageRef), `주차장 사진 ${i + 1} URL`);
      urls.push(downloadUrl);
    } catch (err) {
      throw new Error(formatUploadError(err));
    }
  }

  if (urls.length === 0 && sources.some((s) => s?.trim().startsWith('data:'))) {
    throw new Error('주차장 사진을 Storage에 올리지 못했습니다. JPG/PNG를 다시 선택해 주세요.');
  }

  return normalizeCompanyParkingPhotos(urls);
}

/** 보험증권 1장 → companies/{companyId}/insurance/… */
export async function uploadCompanyInsuranceCertificate(
  companyId: string,
  source: string
): Promise<string | undefined> {
  return uploadCompanyDocumentImage(companyId, source, 'insurance/certificate', '보험증권');
}

export type CompanyVerificationDocumentKind = 'business-registration' | 'parking-contract';

const VERIFICATION_DOC_PATH: Record<CompanyVerificationDocumentKind, string> = {
  'business-registration': 'documents/business_registration',
  'parking-contract': 'documents/parking_contract',
};

const VERIFICATION_DOC_LABEL: Record<CompanyVerificationDocumentKind, string> = {
  'business-registration': '사업자등록증',
  'parking-contract': '주차장 계약서',
};

/** 사업자등록증·주차장 계약서 → companies/{companyId}/documents/… */
export async function uploadCompanyVerificationDocument(
  companyId: string,
  source: string,
  kind: CompanyVerificationDocumentKind
): Promise<string | undefined> {
  return uploadCompanyDocumentImage(
    companyId,
    source,
    VERIFICATION_DOC_PATH[kind],
    VERIFICATION_DOC_LABEL[kind]
  );
}

async function uploadCompanyDocumentImage(
  companyId: string,
  source: string,
  storagePathStem: string,
  label: string
): Promise<string | undefined> {
  const src = source.trim();
  if (!companyId || !src) return undefined;

  if (isRemoteImageUrl(src)) return src;

  // 원본을 공개 폴더에 올리지 않는다 — 서류는 「서류 한 번에 올리기」(원본 비공개 보관 + 가린 사본 공개)로만 받는다
  throw new Error(`${label}은 「서류 한 번에 올리기」로 올려 주세요.`);
}

/** data URL 사진을 Storage에 올리고, 이미 http 주소면 그대로 둔다 */
export async function preparePartnerProfileUploads(
  companyId: string,
  profile: PartnerProfileInput
): Promise<PartnerProfileInput> {
  const sources =
    profile.imageUrls.length > 0
      ? profile.imageUrls
      : profile.imageUrl.trim()
        ? [profile.imageUrl.trim()]
        : [];

  let next: PartnerProfileInput = profile;
  if (sources.length) {
    const urls = await uploadCompanyParkingImages(companyId, sources);
    next = { ...next, imageUrls: urls, imageUrl: urls[0] || '' };
  } else {
    next = { ...next, imageUrl: '', imageUrls: [] };
  }

  // 주차장별 사진 (실내·야외 검색 때 손님 앱이 먼저 보여 주는 사진)
  if (next.parkingLots.some((lot) => (lot.photos ?? []).some((u) => u.trim().startsWith('data:')))) {
    const lots = [];
    for (const lot of next.parkingLots) {
      const lotSources = (lot.photos ?? []).map((u) => u.trim()).filter(Boolean).slice(0, MAX_LOT_PHOTOS);
      if (!lotSources.some((u) => u.startsWith('data:'))) {
        lots.push(lot);
        continue;
      }
      const urls = await uploadCompanyParkingImages(companyId, lotSources, `lot_${lot.id}`);
      lots.push({ ...lot, photos: urls.slice(0, MAX_LOT_PHOTOS) });
    }
    next = { ...next, parkingLots: lots };
  }

  if (next.insuranceCertificateUrl.trim()) {
    const certificateUrl = await uploadCompanyInsuranceCertificate(
      companyId,
      next.insuranceCertificateUrl
    );
    next = { ...next, insuranceCertificateUrl: certificateUrl || '' };
  } else {
    next = { ...next, insuranceCertificateUrl: '' };
  }

  if (next.businessRegistrationUrl.trim()) {
    const businessRegistrationUrl = await uploadCompanyVerificationDocument(
      companyId,
      next.businessRegistrationUrl,
      'business-registration'
    );
    next = { ...next, businessRegistrationUrl: businessRegistrationUrl || '' };
  } else {
    next = { ...next, businessRegistrationUrl: '' };
  }

  if (next.parkingContractUrl.trim()) {
    const parkingContractUrl = await uploadCompanyVerificationDocument(
      companyId,
      next.parkingContractUrl,
      'parking-contract'
    );
    next = { ...next, parkingContractUrl: parkingContractUrl || '' };
  } else {
    next = { ...next, parkingContractUrl: '' };
  }

  return next;
}

export { MAX_PARKING_PHOTOS };
