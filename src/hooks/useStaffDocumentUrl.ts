import { useEffect, useState } from 'react';
import { getDownloadURL, ref } from 'firebase/storage';
import { storage } from '../firebase';
import { ensureFirestoreAuth } from '../lib/firebaseAuth';
import { privateDocumentPath } from '../utils/privateDocumentPath';

/**
 * 업체 앱·본사 화면에서 서류를 열 주소.
 * 원본 보관 경로의 서류는 저장된 링크 대신 로그인 권한(storage.rules)으로 다시 받아,
 * 예전 링크의 토큰을 폐기한 뒤에도 본사·해당 업체는 계속 열 수 있다.
 */
export function useStaffDocumentUrl(url: string | undefined): string {
  const stored = String(url || '').trim();
  const [resolved, setResolved] = useState<{ from: string; to: string } | null>(null);

  useEffect(() => {
    const path = privateDocumentPath(stored);
    if (!path) return;
    let alive = true;
    void (async () => {
      try {
        await ensureFirestoreAuth();
        const to = await getDownloadURL(ref(storage, path));
        if (alive) setResolved({ from: stored, to });
      } catch {
        /* 권한이 없거나 파일이 없으면 저장된 주소를 그대로 쓴다 */
      }
    })();
    return () => {
      alive = false;
    };
  }, [stored]);

  return resolved?.from === stored ? resolved.to : stored;
}
