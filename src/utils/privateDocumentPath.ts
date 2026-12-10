/**
 * 서류 주소가 본사·해당 업체만 볼 수 있는 원본 보관 경로를 가리키면 그 Storage 경로를 돌려준다.
 * (companies/{업체}/documents|insurance/… 예전 원본, companyDocuments/{업체}/… 새 원본)
 * 공개 사본이나 다른 주소면 null.
 */
export function privateDocumentPath(url: string | undefined): string | null {
  const m = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[^/]+\/o\/([^?#]+)/.exec(
    String(url || '').trim()
  );
  if (!m) return null;
  let path = '';
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  if (path.includes('..')) return null;
  return /^(companies\/[^/]+\/(documents|insurance)\/|companyDocuments\/)/.test(path) ? path : null;
}
