import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { collection, doc, getDoc, onSnapshot, query, setDoc, where } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AppView, Company, CompanyInfo, PartnerCompany } from '../types';
import { formatPartnerDisplayName } from '../utils/companyDisplay';
import {
  mergePartnersWithOptions,
  readPartnersFromStorage,
  resolveBlockedDatesForCompany,
  sanitizePartnersForStorage,
  writePartnersToStorage,
} from '../utils/partnerSync';
import { airportRegionLabel } from '../utils/airport';
import { AIRPICK_HQ_ID, isAirpickHeadquarters } from '../constants/platform';
import { ensureFirestoreAuth, ensurePlatformAdminAuth } from '../lib/firebaseAuth';
import { normalizeScheduleBlocks, type ScheduleBlockRule } from '../utils/scheduleBlock';
import { normalizeBookingLeadHours } from '../utils/bookingLead';
import { sortCompaniesByHqListOrder } from '../utils/hqCompanyOrder';

const DEFAULT_PARTNERS: PartnerCompany[] = [];

export interface BookingSettingsInput {
  blockedDates: string[];
  /** 에어픽 사이트 예약만 막기 (없으면 그대로 둠) */
  airpickClosed?: boolean;
  airpickBlockedDatesIndoor?: string[];
  airpickBlockedDatesOutdoor?: string[];
  /** 접수 표 — 에어픽·업체 홈페이지 예약을 실내·야외 따로 마감 (없으면 그대로 둠) */
  airpickClosedIndoor?: boolean;
  airpickClosedOutdoor?: boolean;
  homepageClosedIndoor?: boolean;
  homepageClosedOutdoor?: boolean;
  blockedDatesIndoor?: string[];
  blockedDatesOutdoor?: string[];
  cancelCutoffHours: number;
  sameDayBookingBlocked: boolean;
  bookingLeadHours: number;
  hourlyCapEnabled: boolean;
  maxCarsPerHour: number;
  parkingCapEnabled: boolean;
  maxParkedCars: number;
  maxParkedCarsIndoor?: number;
  maxParkedCarsOutdoor?: number;
  dailyIntakeCapEnabled: boolean;
  maxCarsPerDay: number;
  scheduleBlocks: ScheduleBlockRule[];
}

export interface UseCompaniesParams {
  isLoggedIn: boolean;
  currentCompanyId: string;
  companyInfo: CompanyInfo;
  isSuperAdmin: boolean;
  isAdminModeActive: boolean;
  setCurrentCompanyId: Dispatch<SetStateAction<string>>;
  setCompanyInfo: Dispatch<SetStateAction<CompanyInfo>>;
  setIsAdminModeActive: Dispatch<SetStateAction<boolean>>;
  setCurrentView: Dispatch<SetStateAction<AppView>>;
}

/**
 * companies/partners 구독·블로아웃·예약설정·업체 전환.
 * 세션(currentCompanyId 등)은 useSession, 목록 허브는 이 훅.
 */
export function useCompanies({
  isLoggedIn,
  currentCompanyId,
  companyInfo,
  isSuperAdmin,
  isAdminModeActive,
  setCurrentCompanyId,
  setCompanyInfo,
  setIsAdminModeActive,
  setCurrentView,
}: UseCompaniesParams) {
  const [companies, setCompanies] = useState<Company[]>(() => {
    const saved = localStorage.getItem('companies');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed)) return parsed;
      } catch {
        /* ignore */
      }
    }
    return [];
  });

  const [partners, setPartners] = useState<PartnerCompany[]>(() => {
    try {
      sessionStorage.removeItem('b2b_partner_gate_session');
    } catch {
      /* ignore */
    }
    const saved = localStorage.getItem('super_partners_list');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed) && parsed.length > 0) {
          const cleaned = sanitizePartnersForStorage(parsed);
          writePartnersToStorage(cleaned);
          return cleaned;
        }
      } catch {
        /* ignore */
      }
    }
    writePartnersToStorage(DEFAULT_PARTNERS);
    return DEFAULT_PARTNERS;
  });

  const activeBlockedDates = useMemo(
    () =>
      resolveBlockedDatesForCompany(currentCompanyId, companies, (key) =>
        localStorage.getItem(key)
      ),
    [currentCompanyId, companies]
  );

  const getDropdownOptions = useCallback(() => {
    const options = [{ id: AIRPICK_HQ_ID, name: '에어픽' }];
    sortCompaniesByHqListOrder(companies || []).forEach((c) => {
      if (c.id && !isAirpickHeadquarters(c.id)) {
        options.push({
          id: c.id,
          name: formatPartnerDisplayName(c.name, c.id),
        });
      }
    });
    return options;
  }, [companies]);

  const handleCompanySwitch = useCallback(
    (selectedId: string) => {
      let targetCompanyInfo: CompanyInfo = {
        id: selectedId,
        name: '',
        region: airportRegionLabel(),
        phone: '1545-5746',
        logo: '',
        isIndoor: true,
        facilityType: 'mixed',
        ratePolicy: '',
      };

      if (isAirpickHeadquarters(selectedId)) {
        targetCompanyInfo.name = '에어픽';
        setIsAdminModeActive(true);
        localStorage.setItem('local_is_admin_mode_active', 'true');
        // 에어픽(본사)으로 전환하면 ① 대시보드
        setCurrentView('statistics');
      } else {
        const foundComp = (companies || []).find((c) => c.id === selectedId);
        if (foundComp) {
          targetCompanyInfo.name = formatPartnerDisplayName(foundComp.name, foundComp.id);
          targetCompanyInfo.phone = foundComp.phone || '1545-5746';
          targetCompanyInfo.logo = foundComp.image_url || '';
          targetCompanyInfo.region = airportRegionLabel(foundComp.airport);
        } else {
          targetCompanyInfo.name = selectedId;
        }
        // 본사 원격 지원: 업체 전환 시 업체 관리자와 동일한 관리자 화면·예약 관리 노출
        if (isSuperAdmin) {
          setIsAdminModeActive(true);
          localStorage.setItem('local_is_admin_mode_active', 'true');
          setCurrentView('statistics');
        }
      }

      setCurrentCompanyId(selectedId);
      setCompanyInfo(targetCompanyInfo);
      localStorage.setItem('current_company_id', selectedId);
      localStorage.setItem('master_company_info', JSON.stringify(targetCompanyInfo));
    },
    [
      companies,
      isSuperAdmin,
      isAdminModeActive,
      setCurrentCompanyId,
      setCompanyInfo,
      setIsAdminModeActive,
      setCurrentView,
    ]
  );

  // 레거시 system_settings/config.blockedDates → companies/airpick 1회 이전
  useEffect(() => {
    if (!isLoggedIn) return;

    let cancelled = false;
    (async () => {
      try {
        await ensureFirestoreAuth();
        const legacySnap = await getDoc(doc(db, 'system_settings', 'config'));
        const legacyDates = legacySnap.data()?.blockedDates;
        if (!Array.isArray(legacyDates) || legacyDates.length === 0) return;

        const airpickSnap = await getDoc(doc(db, 'companies', AIRPICK_HQ_ID));
        const current = airpickSnap.data()?.blockedDates;
        if (Array.isArray(current) && current.length > 0) return;

        await setDoc(
          doc(db, 'companies', AIRPICK_HQ_ID),
          {
            id: AIRPICK_HQ_ID,
            name: '에어픽',
            blockedDates: legacyDates,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );

        if (cancelled) return;
        localStorage.setItem(`${AIRPICK_HQ_ID}_blockedDates`, JSON.stringify(legacyDates));
        setCompanies((prev) => {
          const idx = prev.findIndex((c) => c.id === AIRPICK_HQ_ID);
          if (idx >= 0) {
            return prev.map((c) =>
              c.id === AIRPICK_HQ_ID ? { ...c, blockedDates: legacyDates } : c
            );
          }
          return [
            ...prev,
            { id: AIRPICK_HQ_ID, name: '에어픽', blockedDates: legacyDates } as Company,
          ];
        });
      } catch (err) {
        console.warn('blockedDates legacy migration skipped:', err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [isLoggedIn]);

  const handleSaveBookingSettings = useCallback(
    async (settings: BookingSettingsInput) => {
      const targetId = isAirpickHeadquarters(currentCompanyId)
        ? AIRPICK_HQ_ID
        : (currentCompanyId || '').trim();
      if (!targetId) return;

      const {
        blockedDates: newBlockedDates,
        blockedDatesIndoor,
        blockedDatesOutdoor,
        cancelCutoffHours,
        sameDayBookingBlocked,
        bookingLeadHours,
        hourlyCapEnabled,
        maxCarsPerHour,
        parkingCapEnabled,
        maxParkedCars,
        maxParkedCarsIndoor,
        maxParkedCarsOutdoor,
        dailyIntakeCapEnabled,
        maxCarsPerDay,
        scheduleBlocks,
        airpickClosed,
        airpickBlockedDatesIndoor,
        airpickBlockedDatesOutdoor,
        airpickClosedIndoor,
        airpickClosedOutdoor,
        homepageClosedIndoor,
        homepageClosedOutdoor,
      } = settings;
      const airpickPatch = {
        ...(typeof airpickClosed === 'boolean' ? { airpickClosed } : {}),
        ...(Array.isArray(airpickBlockedDatesIndoor) ? { airpickBlockedDatesIndoor } : {}),
        ...(Array.isArray(airpickBlockedDatesOutdoor) ? { airpickBlockedDatesOutdoor } : {}),
        ...(typeof airpickClosedIndoor === 'boolean' ? { airpickClosedIndoor } : {}),
        ...(typeof airpickClosedOutdoor === 'boolean' ? { airpickClosedOutdoor } : {}),
        ...(typeof homepageClosedIndoor === 'boolean' ? { homepageClosedIndoor } : {}),
        ...(typeof homepageClosedOutdoor === 'boolean' ? { homepageClosedOutdoor } : {}),
      };

      const indoorDates = blockedDatesIndoor ?? newBlockedDates;
      const outdoorDates = blockedDatesOutdoor ?? newBlockedDates;
      const bothDates = indoorDates.filter((day) => outdoorDates.includes(day));
      const cleanBlocks = normalizeScheduleBlocks(scheduleBlocks);

      localStorage.setItem(`${targetId}_blockedDates`, JSON.stringify(bothDates));
      setCompanies((prev) => {
        const idx = prev.findIndex((c) => c.id === targetId);
        const patch = {
          blockedDates: bothDates,
          blockedDatesIndoor: indoorDates,
          blockedDatesOutdoor: outdoorDates,
          cancelCutoffHours,
          sameDayBookingBlocked,
          bookingLeadHours: normalizeBookingLeadHours(bookingLeadHours),
          hourlyCapEnabled,
          maxCarsPerHour,
          parkingCapEnabled,
          maxParkedCars,
          ...(maxParkedCarsIndoor != null ? { maxParkedCarsIndoor } : {}),
          ...(maxParkedCarsOutdoor != null ? { maxParkedCarsOutdoor } : {}),
          dailyIntakeCapEnabled,
          maxCarsPerDay,
          scheduleBlocks: cleanBlocks,
          ...airpickPatch,
        };
        if (idx >= 0) {
          return prev.map((c) => (c.id === targetId ? { ...c, ...patch } : c));
        }
        const fallbackName = isAirpickHeadquarters(targetId)
          ? '에어픽'
          : formatPartnerDisplayName(companyInfo?.name, targetId) || targetId;
        return [...prev, { id: targetId, name: fallbackName, ...patch } as Company];
      });

      try {
        if (isAirpickHeadquarters(targetId)) {
          await ensurePlatformAdminAuth();
        } else {
          await ensureFirestoreAuth();
        }
        await setDoc(
          doc(db, 'companies', targetId),
          {
            id: targetId,
            blockedDates: bothDates,
            blockedDatesIndoor: indoorDates,
            blockedDatesOutdoor: outdoorDates,
            cancelCutoffHours,
            sameDayBookingBlocked,
            bookingLeadHours: normalizeBookingLeadHours(bookingLeadHours),
            hourlyCapEnabled,
            maxCarsPerHour,
            parkingCapEnabled,
            maxParkedCars,
            ...(maxParkedCarsIndoor != null ? { maxParkedCarsIndoor } : {}),
            ...(maxParkedCarsOutdoor != null ? { maxParkedCarsOutdoor } : {}),
            dailyIntakeCapEnabled,
            maxCarsPerDay,
            scheduleBlocks: cleanBlocks,
            ...airpickPatch,
            updatedAt: new Date().toISOString(),
          },
          { merge: true }
        );
      } catch (err: unknown) {
        console.warn(`Firestore booking settings save failed for companies/${targetId}:`, err);
        throw err;
      }
    },
    [currentCompanyId, companyInfo?.name]
  );

  const handleToggleCompanyOpen = useCallback(
    async (companyId: string, isOpen: boolean) => {
      setCompanies((prev) => {
        const idx = prev.findIndex((c) => c.id === companyId);
        if (idx > -1) {
          return prev.map((c) => (c.id === companyId ? { ...c, isOpen } : c));
        }
        const fallBackName =
          companyInfo && companyInfo.id === companyId
            ? companyInfo.name
            : formatPartnerDisplayName(companyInfo?.name, companyId) || companyId;
        return [...prev, { id: companyId, name: fallBackName, isOpen } as Company];
      });

      try {
        await ensureFirestoreAuth();
        await setDoc(doc(db, 'companies', companyId), { isOpen }, { merge: true });
      } catch (err: unknown) {
        // 예전엔 실패해도 화면만 바뀌어 「마감했는데 예약이 계속 들어오는」 일이 생길 수 있었다
        console.warn(`Firestore setDoc for companies/${companyId} failed:`, err);
        setCompanies((prev) =>
          prev.map((c) => (c.id === companyId ? { ...c, isOpen: !isOpen } : c))
        );
        window.alert(
          `예약 받기 설정을 저장하지 못했어요. 인터넷 연결을 확인하고 다시 눌러 주세요.\n(${
            err instanceof Error ? err.message : String(err)
          })`
        );
      }
    },
    [companyInfo]
  );

  const handleSetListingApproved = useCallback(
    async (companyId: string, listingApproved: boolean) => {
      setCompanies((prev) =>
        prev.map((c) => (c.id === companyId ? { ...c, listingApproved } : c))
      );
      try {
        await ensureFirestoreAuth();
        await setDoc(doc(db, 'companies', companyId), { listingApproved }, { merge: true });
      } catch (err: unknown) {
        console.warn(`Firestore listingApproved for companies/${companyId} failed:`, err);
        throw err;
      }
    },
    []
  );

  const scopedRootId = useMemo(() => {
    const current = (currentCompanyId || '').trim();
    if (!isLoggedIn || isSuperAdmin || !current || isAirpickHeadquarters(current)) return '';
    const row = companies.find((c) => c.id === current);
    const parent = String(row?.parentCompanyId || '').trim();
    return parent || current;
  }, [isLoggedIn, isSuperAdmin, currentCompanyId, companies]);

  useEffect(() => {
    const applyCompanies = (data: Company[]) => {
        if (data.length > 0) {
          setCompanies(data);
          localStorage.setItem('companies', JSON.stringify(data));
        } else {
          const saved = localStorage.getItem('companies');
          if (saved) {
            try {
              const parsed = JSON.parse(saved);
              if (parsed && Array.isArray(parsed)) {
                setCompanies(parsed);
                return;
              }
            } catch {
              /* ignore */
            }
          }
          setCompanies([]);
        }

        setPartners((prev) => {
          const storedPartners = readPartnersFromStorage((key) => localStorage.getItem(key));
          // 본사(전체 목록)일 때만 서버에 없는 옛 기록을 지운다. 파트너는 자기 업체만 받으므로 건드리지 않음
          const mergedList = mergePartnersWithOptions(data, [prev, storedPartners], {
            pruneMissing: !scopedRootId,
          });
          writePartnersToStorage(mergedList);
          return sanitizePartnersForStorage(mergedList);
        });
    };

    const onError = (error: unknown) => {
      handleFirestoreError(error, OperationType.LIST, 'companies');
      const saved = localStorage.getItem('companies');
      if (saved) {
        try {
          const parsed = JSON.parse(saved);
          if (parsed && Array.isArray(parsed)) {
            setCompanies(parsed);
            return;
          }
        } catch {
          /* ignore */
        }
      }
      setCompanies([]);
    };

    if (!scopedRootId) {
      const unsub = onSnapshot(
        collection(db, 'companies'),
        (snap) => applyCompanies(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Company))),
        onError
      );
      return () => unsub();
    }

    // 파트너는 자기 업체와 하위 브랜드만 듣는다. 업체가 늘어도 처음 읽는 양이 같다.
    let root: Company | null = null;
    let children: Company[] = [];
    const emit = () => applyCompanies(root ? [root, ...children] : children);
    const unsubRoot = onSnapshot(
      doc(db, 'companies', scopedRootId),
      (snap) => {
        root = snap.exists() ? ({ id: snap.id, ...snap.data() } as Company) : null;
        emit();
      },
      onError
    );
    const unsubChildren = onSnapshot(
      query(collection(db, 'companies'), where('parentCompanyId', '==', scopedRootId)),
      (snap) => {
        children = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Company));
        emit();
      },
      onError
    );
    return () => {
      unsubRoot();
      unsubChildren();
    };
  }, [scopedRootId]);

  return {
    companies,
    setCompanies,
    partners,
    setPartners,
    activeBlockedDates,
    getDropdownOptions,
    handleCompanySwitch,
    handleSaveBookingSettings,
    handleToggleCompanyOpen,
    handleSetListingApproved,
  };
}
