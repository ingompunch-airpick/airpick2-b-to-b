import { collection, documentId, getDocs, query, where } from 'firebase/firestore';
import { db } from '../firebase';
import { ensurePlatformAdminAuth } from './firebaseAuth';
import {
  countFromUnknown,
  homepageVisitFetchWindow,
  HOMEPAGE_STATS_FALLBACK_IDS,
  sourcesFromUnknown,
  type HomepageDayStat,
  type HomepageLandingDay,
} from '../utils/partnerHomepageStats';

export async function fetchPartnerHomepageDays(
  today: string,
  companyIds?: string[]
): Promise<HomepageDayStat[]> {
  await ensurePlatformAdminAuth();
  const { start, end } = homepageVisitFetchWindow(today);
  const ids =
    companyIds && companyIds.length > 0
      ? companyIds.map((id) => id.trim().toLowerCase()).filter(Boolean)
      : [...HOMEPAGE_STATS_FALLBACK_IDS];

  const groups = await Promise.all(
    ids.map(async (companyId) => {
      const snap = await getDocs(
        query(
          collection(db, 'partnerHomepageStats', companyId, 'days'),
          where(documentId(), '>=', start),
          where(documentId(), '<=', end)
        )
      );
      return snap.docs.map((item) => {
        const data = item.data() as { pageViews?: unknown; sources?: unknown };
        return {
          companyId,
          date: item.id,
          pageViews: countFromUnknown(data.pageViews),
          sources: sourcesFromUnknown(data.sources),
        };
      });
    })
  );
  return groups.flat();
}

/** 업체 홈 처음 들어온 페이지 (recordPartnerVisit 가 씀). 아직 없으면 빈 배열. */
export async function fetchPartnerHomepageLandings(
  today: string,
  companyIds: string[]
): Promise<HomepageLandingDay[]> {
  await ensurePlatformAdminAuth();
  const { start, end } = homepageVisitFetchWindow(today);
  const ids = companyIds.map((id) => id.trim().toLowerCase()).filter(Boolean);
  const groups = await Promise.all(
    ids.map(async (companyId) => {
      try {
        const snap = await getDocs(
          query(
            collection(db, 'partnerHomepageStats', companyId, 'landings'),
            where(documentId(), '>=', start),
            where(documentId(), '<=', end)
          )
        );
        return snap.docs.map((item) => {
          const raw = (item.data() as { bySource?: unknown }).bySource;
          const bySource: Record<string, Record<string, number>> = {};
          if (raw && typeof raw === 'object') {
            for (const [source, pages] of Object.entries(raw as Record<string, unknown>)) {
              const counts = sourcesFromUnknown(pages);
              if (Object.keys(counts).length) bySource[source] = counts;
            }
          }
          return { companyId, date: item.id, bySource };
        });
      } catch {
        // rules 배포 전에는 읽기가 막힌다 — 방문 표는 그대로 보여 준다
        return [];
      }
    })
  );
  return groups.flat();
}
