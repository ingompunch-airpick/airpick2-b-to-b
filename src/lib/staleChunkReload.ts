/**
 * 새 버전이 배포된 뒤, 옛 화면을 열어 둔 채 메뉴를 누르면 옛 파일(assets/*.js)을 못 찾아 화면이 멈춘다.
 * Vite가 그때 'vite:preloadError'를 알려 주니, 한 번만 새로고침해서 새 버전을 받게 한다.
 * 1분 안에 또 실패하면 새로고침을 반복하지 않고 원래 오류로 둔다.
 */
const KEY = 'airpick_stale_chunk_reload_at';
const WINDOW_MS = 60_000;

export function shouldReloadForStaleChunk(lastReloadAt: number, now: number): boolean {
  return !(lastReloadAt > 0 && now - lastReloadAt < WINDOW_MS);
}

export function installStaleChunkReload(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', (event) => {
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(KEY) || 0);
    } catch {
      // 저장소를 못 쓰면 새로고침하지 않는다 (반복 위험)
      return;
    }
    const now = Date.now();
    if (!shouldReloadForStaleChunk(last, now)) return;
    try {
      sessionStorage.setItem(KEY, String(now));
    } catch {
      return;
    }
    event.preventDefault();
    window.location.reload();
  });
}
