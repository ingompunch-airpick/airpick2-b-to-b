import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { staffCancelRefundMessage, staffCancelRefundRatio } from '../utils/staffCancelRefund';
import { arrayUnion, doc, getDoc, updateDoc } from 'firebase/firestore';
import { deleteObject, ref as storageRef } from 'firebase/storage';
import { db, handleFirestoreError, OperationType, auth, storage } from '../firebase';
import type { Company, CompanyInfo, PaymentMethod, Reservation, ReservationStatus } from '../types';
import {
  filterReservationsForOperatorGroup,
  formatOperatorGroupLabel,
  resolveOperatorCompanyIds,
} from '../utils/operatorHierarchy';
import { formatPartnerDisplayName } from '../utils/companyDisplay';
import { clearLegacyReservationLocalCaches } from '../utils/reservationScope';
import { normalizeDateString, normalizeDocsArray } from '../utils/reservationNormalize';
import {
  getReservationSyncDateRange,
  subscribeReservationRange,
  subscribeScopedReservations,
} from '../utils/reservationQuery';
import { buildCheckoutRetentionFields } from '../lib/reservationRetention';
import { mergeReservationImageUrls } from '../lib/reservationPhotos';
import { buildScratchPhotoSet } from '../lib/scratchPhotos';
import { getReservationPhotoUrls } from '../utils/reservationPhotoDisplay';
import { isAirpickHeadquarters } from '../constants/platform';
import {
  ensureFirestoreAuth,
  hasPartnerCompanyClaim,
  isPlatformAdminUser,
} from '../lib/firebaseAuth';
import { patchReservation, ReservationChangeDeclinedError } from '../lib/reservationFirestore';
import { isPending } from '../utils/reservationStatus';
import {
  enrichReservationWritePatch,
  statusRevertCleanupPatch,
} from '../utils/reservationPatchGuard';
import {
  areReservationAlertsEnabled,
  findNewIncomingReservations,
  findRequestOutReservations,
  markNotificationPermissionAsked,
  notifyNewReservation,
  claimReservationAlert,
  notifyCustomerCancel,
  findCustomerCancelledReservations,
  CUSTOMER_CANCEL_ALERT_TITLE,
  notifyRequestOut,
  checkoutAlertTitle,
  requestReservationNotificationPermission,
  setReservationAlertsEnabled,
  setRuntimeReservationAlertCopy,
  wasNotificationPermissionAsked,
} from '../utils/reservationNotifications';
import { registerPartnerPushDevice, type PartnerAlertType } from '../lib/partnerPush';
import { fetchReservationAlertCopy } from '../lib/reservationAlertCopyFirestore';
import { appAlert, appConfirm, appPrompt, appReturnPaymentCheck } from '../components/AppDialogHost';
import { resolveBookingSourceFromReservation } from '../utils/bookingSource';
import { isReservationUnpaid } from '../utils/paymentStatus';
export interface UseReservationsParams {
  isLoggedIn: boolean;
  currentCompanyId: string;
  companies: Company[];
  companyInfo: CompanyInfo;
  selectedDate: string;
  isEmployee: boolean;
  employeeName: string;
  /** 기사(driver)는 새 예약 소리·푸시를 받지 않는다 (출고요청만) */
  employeeRole?: 'admin' | 'driver';
  isSuperAdmin: boolean;
}

function resolveOperatorLabel(params: {
  isEmployee: boolean;
  employeeName: string;
  isSuperAdmin: boolean;
}): string {
  if (params.isEmployee) return params.employeeName;
  if (params.isSuperAdmin) return '본사 마스터(최고관리자)';
  return '업체 마스터';
}

/** 손님 「내 예약」용 — 직원 이름, 마스터·본사는 「업체 담당」 */
function resolveCustomerFacingStaffLabel(params: {
  isEmployee: boolean;
  employeeName: string;
}): string {
  const name = params.employeeName.trim();
  if (params.isEmployee && name) return name;
  return '업체 담당';
}

/**
 * 예약 Firestore 구독·카운터·상태/결제/사진 변경.
 * App은 세션·화면 조립만 담당하고 예약 데이터 허브는 이 훅으로 둔다.
 */
export function useReservations({
  isLoggedIn,
  currentCompanyId,
  companies,
  companyInfo,
  selectedDate,
  isEmployee,
  employeeName,
  employeeRole,
  isSuperAdmin,
}: UseReservationsParams) {
  const isDriverDevice = isEmployee && employeeRole !== 'admin';
  const isDriverDeviceRef = useRef(isDriverDevice);
  isDriverDeviceRef.current = isDriverDevice;
  /** 본사 계정 — 업체 화면을 열어 봐도 본사 기준으로만 울린다 */
  const isHqAlertRef = useRef(isSuperAdmin);
  isHqAlertRef.current = isSuperAdmin;
  const pushAlertTypes = useMemo<PartnerAlertType[]>(
    () => (isDriverDevice ? ['request_out'] : ['new_reservation', 'request_out']),
    [isDriverDevice]
  );
  /** 현장 실시간 창(입고·출고 -3~+14일 + 미처리) */
  const [reservations, setReservations] = useState<Reservation[]>([]);
  /** 화면이 요청한 기간 구독 결과 (통계·장부 등, 화면을 닫으면 해제) */
  const [rangeRowsByKey, setRangeRowsByKey] = useState<Record<string, Reservation[]>>({});
  const rangeSubsRef = useRef(new Map<string, { count: number; unsub: () => void }>());
  const [loadingReservations, setLoadingReservations] = useState(false);
  const [reservationSyncError, setReservationSyncError] = useState<string | null>(null);
  const [reservationSyncRetryKey, setReservationSyncRetryKey] = useState(0);
  const [incomingReservationToast, setIncomingReservationToast] = useState<{
    id: string;
    carNumber: string;
    userName: string;
    title?: string;
  } | null>(null);
  const [showAlertPermissionBanner, setShowAlertPermissionBanner] = useState(false);

  const reservationsBootstrappedRef = useRef(false);
  const reservationsPrevRef = useRef<Reservation[]>([]);
  const currentCompanyIdRef = useRef(currentCompanyId);
  const operatorCompanyIdsRef = useRef<string[]>([]);
  const companyAlertLabelRef = useRef(
    formatPartnerDisplayName(companyInfo.name, companyInfo.id) || currentCompanyId
  );

  useEffect(() => {
    clearLegacyReservationLocalCaches();
  }, []);

  const operatorCompanyIds = useMemo(() => {
    if (isAirpickHeadquarters(currentCompanyId)) return [];
    return resolveOperatorCompanyIds(currentCompanyId, companies);
  }, [currentCompanyId, companies]);

  const operatorGroupLabel = useMemo(
    () => formatOperatorGroupLabel(currentCompanyId, companies),
    [currentCompanyId, companies]
  );

  const showCompanyNameOnCards = operatorCompanyIds.length > 1;

  /** 실시간 창 + 화면 요청 기간 합치기 (같은 id 는 실시간 쪽 우선) */
  const allReservations = useMemo(() => {
    const extra = Object.values(rangeRowsByKey);
    if (!extra.length) return reservations;
    const byId = new Map<string, Reservation>();
    for (const list of extra) for (const r of list) if (r?.id) byId.set(r.id, r);
    for (const r of reservations) if (r?.id) byId.set(r.id, r);
    return Array.from(byId.values()).sort((a, b) =>
      String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
    );
  }, [reservations, rangeRowsByKey]);

  const visibleReservations = useMemo(() => {
    const normalized = normalizeDocsArray(allReservations);
    if (isAirpickHeadquarters(currentCompanyId)) return normalized;
    return filterReservationsForOperatorGroup(normalized, operatorCompanyIds);
  }, [allReservations, currentCompanyId, operatorCompanyIds]);

  useEffect(() => {
    currentCompanyIdRef.current = currentCompanyId;
    operatorCompanyIdsRef.current = operatorCompanyIds;
    companyAlertLabelRef.current =
      operatorGroupLabel ||
      formatPartnerDisplayName(companyInfo.name, companyInfo.id) ||
      currentCompanyId;
  }, [currentCompanyId, operatorCompanyIds, operatorGroupLabel, companyInfo.name, companyInfo.id]);

  useEffect(() => {
    if (!incomingReservationToast) return;
    const timer = window.setTimeout(() => setIncomingReservationToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [incomingReservationToast]);

  useEffect(() => {
    if (!isLoggedIn) {
      reservationsBootstrappedRef.current = false;
      reservationsPrevRef.current = [];
      setReservations([]);
      setReservationSyncError(null);
      setShowAlertPermissionBanner(false);
      setLoadingReservations(false);
      return;
    }
    if (typeof Notification === 'undefined') return;
    if (Notification.permission !== 'default') return;
    if (wasNotificationPermissionAsked()) return;
    setShowAlertPermissionBanner(true);
  }, [isLoggedIn]);

  const reservationSyncScopeKey = useMemo(() => {
    if (isAirpickHeadquarters(currentCompanyId)) return 'hq';
    return operatorCompanyIds.slice().sort().join('|') || currentCompanyId;
  }, [currentCompanyId, operatorCompanyIds]);

  useEffect(() => {
    if (!isLoggedIn) return;

    let cancelled = false;
    reservationsBootstrappedRef.current = false;
    reservationsPrevRef.current = [];

    // 범위는 reservationSyncScopeKey 로만 재구독. companies 문서 갱신으로 배열 참조가
    // 바뀌어도 키가 같으면 연결을 유지한다 (설정 저장 시 타임라인·알림 끊김 방지).
    const scopeIds =
      operatorCompanyIdsRef.current.length > 0
        ? operatorCompanyIdsRef.current
        : [currentCompanyIdRef.current].filter(Boolean);
    const syncScope = {
      isHqScope: reservationSyncScopeKey === 'hq',
      operatorCompanyIds: scopeIds.length ? scopeIds : [currentCompanyIdRef.current || ''],
    };

    const failSync = (
      message: string,
      err?: unknown,
      opts?: { clearList?: boolean }
    ) => {
      if (cancelled) return;
      if (err) {
        console.warn('reservations sync failed:', err);
        handleFirestoreError(err, OperationType.LIST, 'reservations');
      }
      // 권한 문제는 목록을 비우고, 네트워크/일시 오류는 직전 스냅샷을 유지
      const denied = (err as { code?: string } | undefined)?.code === 'permission-denied';
      if (opts?.clearList || denied) {
        setReservations([]);
        reservationsPrevRef.current = [];
      }
      setReservationSyncError(message);
      setLoadingReservations(false);
    };

    const applySnapshot = (rawData: unknown[]) => {
      if (cancelled) return;
      const data = normalizeDocsArray(rawData).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );

      if (reservationsBootstrappedRef.current && areReservationAlertsEnabled()) {
        const incoming = findNewIncomingReservations(
          reservationsPrevRef.current,
          data,
          currentCompanyIdRef.current,
          operatorCompanyIdsRef.current
        );
        for (const res of incoming) {
          if (!res.id) continue;
          // 본사는 에어픽(손님 사이트)으로 들어온 예약만 — 업체 홈·현장 접수는 업체 몫
          if (
            isHqAlertRef.current &&
            resolveBookingSourceFromReservation(res) !== 'airpick-b2c'
          ) {
            continue;
          }
          // 같은 예약은 이 기기에서 한 번만 (탭 여러 개·업체 전환·새로고침)
          if (!claimReservationAlert('new', res.id)) continue;
          // 기사 폰은 새 예약 소리·알림창 없이 화면 안내만
          if (!isDriverDeviceRef.current) notifyNewReservation(res, companyAlertLabelRef.current);
          setIncomingReservationToast({
            id: res.id,
            carNumber: res.carNumber || '차량미상',
            userName: res.userName || '',
          });
        }
        const customerCancelled = findCustomerCancelledReservations(
          reservationsPrevRef.current,
          data,
          currentCompanyIdRef.current,
          operatorCompanyIdsRef.current
        );
        for (const res of customerCancelled) {
          if (!res.id) continue;
          if (!claimReservationAlert('cancel', res.id)) continue;
          // 기사 폰은 소리 없이 화면 안내만 (새 예약과 같게)
          if (!isDriverDeviceRef.current) notifyCustomerCancel(res);
          setIncomingReservationToast({
            id: res.id,
            carNumber: res.carNumber || '차량미상',
            userName: res.userName || '',
            title: CUSTOMER_CANCEL_ALERT_TITLE,
          });
        }
        const movedOut = findRequestOutReservations(
          reservationsPrevRef.current,
          data,
          currentCompanyIdRef.current,
          operatorCompanyIdsRef.current
        );
        for (const res of movedOut) {
          if (!res.id) continue;
          // 출고요청(착륙)은 업체·기사가 움직일 일 — 본사는 울리지 않는다
          if (isHqAlertRef.current) continue;
          if (!claimReservationAlert('out', res.id)) continue;
          notifyRequestOut(res);
          setIncomingReservationToast({
            id: res.id,
            carNumber: res.carNumber || '차량미상',
            userName: res.userName || '',
            title: checkoutAlertTitle(),
          });
        }
      } else {
        reservationsBootstrappedRef.current = true;
      }
      reservationsPrevRef.current = data;

      setReservations(data);
      setReservationSyncError(null);
      setLoadingReservations(false);
    };

    const bootstrapAuthAndListen = async () => {
      setLoadingReservations(true);
      setReservationSyncError(null);

      try {
        await auth.authStateReady();
        const user = auth.currentUser;
        // 파트너 대시보드: 익명 폴백 금지 — claim 없으면 list가 비어 “당일 0건”처럼 보임
        if (!isPlatformAdminUser(user) && !(await hasPartnerCompanyClaim(user))) {
          failSync('업체 로그인 권한이 없습니다. 다시 로그인해 주세요.', undefined, {
            clearList: true,
          });
          return;
        }
      } catch (e: unknown) {
        failSync('로그인 권한을 확인하지 못했습니다. 다시 로그인해 주세요.', e, {
          clearList: true,
        });
        return;
      }

      if (cancelled) return;

      return subscribeScopedReservations(
        db,
        syncScope,
        (rows) => applySnapshot(rows),
        (err) => {
          failSync('예약 실시간 동기화에 실패했습니다. 다시 시도해 주세요.', err);
        }
      );
    };

    let unsub: (() => void) | undefined;
    bootstrapAuthAndListen().then((u) => {
      unsub = u;
    });

    return () => {
      cancelled = true;
      unsub?.();
    };
  }, [isLoggedIn, reservationSyncScopeKey, reservationSyncRetryKey]);

  /** 범위 구독 정리 — 로그인·업체 범위가 바뀌면 모두 해제 */
  useEffect(() => {
    const subs = rangeSubsRef.current;
    return () => {
      subs.forEach((s) => s.unsub());
      subs.clear();
      setRangeRowsByKey({});
    };
  }, [isLoggedIn, reservationSyncScopeKey]);

  /**
   * 화면이 실시간 창 밖 기간(입고일 기준)을 필요로 할 때 호출. 반환 함수로 해제.
   * 같은 기간을 여러 화면이 요청하면 구독 1개를 같이 쓴다.
   */
  const requestReservationRange = useCallback(
    (from: string, to: string): (() => void) => {
      if (!isLoggedIn || !from || !to || from > to) return () => {};
      const live = getReservationSyncDateRange();
      if (from >= live.startDate && to <= live.endDate) return () => {};
      const key = `${reservationSyncScopeKey}|${from}|${to}`;
      const subs = rangeSubsRef.current;
      const existing = subs.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        const scope = {
          isHqScope: isAirpickHeadquarters(currentCompanyId),
          operatorCompanyIds: operatorCompanyIds.length > 0 ? operatorCompanyIds : [currentCompanyId],
        };
        const unsub = subscribeReservationRange(
          db,
          scope,
          from,
          to,
          (rows) =>
            setRangeRowsByKey((prev) => ({
              ...prev,
              [key]: normalizeDocsArray(rows),
            })),
          (err) => console.warn('[reservations] range sync failed', { from, to, err })
        );
        subs.set(key, { count: 1, unsub });
      }
      return () => {
        const cur = subs.get(key);
        if (!cur) return;
        cur.count -= 1;
        if (cur.count > 0) return;
        cur.unsub();
        subs.delete(key);
        setRangeRowsByKey((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      };
    },
    [isLoggedIn, reservationSyncScopeKey, currentCompanyId, operatorCompanyIds]
  );

  const statusUpdateInFlightRef = useRef<Set<string>>(new Set());

  const handleUpdateValetStatus = useCallback(
    async (
      resId: string,
      nextStatus: ReservationStatus,
      extraFields?: Partial<Reservation>
    ) => {
      if (!resId) return;
      if (statusUpdateInFlightRef.current.has(resId)) return;

      // 에어픽에서 결제한 예약을 취소하면 서버가 손님에게 전액 환불한다 — 한 번 더 확인
      const paidTarget = allReservations.find((r) => r.id === resId);
      if (nextStatus === 'cancelled' && paidTarget?.payment?.status === 'paid') {
        const amount = Number(paidTarget.payment.amount) || 0;
        // 손님 요청 취소는 서버가 환불 규정대로 일부만 돌려준다 — 「전액」이라고 잘못 안내하지 않게
        const ratio = staffCancelRefundRatio(
          extraFields?.cancelledBy,
          paidTarget.departureDate,
          paidTarget.departureTime
        );
        const ok = await appConfirm(staffCancelRefundMessage(amount, ratio), {
          okLabel: ratio > 0 ? '취소하고 환불' : '취소',
          danger: true,
        });
        if (!ok) return;
      }
      // 미납인 차를 반납하면 — 받은 수단을 한 번 묻는다 (못 받고 차를 내주는 일 막기)
      if (
        nextStatus === 'completed_out' &&
        paidTarget &&
        paidTarget.status !== 'completed_out' &&
        isReservationUnpaid(paidTarget) &&
        (extraFields?.paymentMethod === undefined || extraFields.paymentMethod === 'unpaid')
      ) {
        const amount = Math.max(0, Math.floor(Number(paidTarget.totalPrice) || 0));
        const car = paidTarget.carNumber ? `${paidTarget.carNumber} ` : '';
        const pick = await appReturnPaymentCheck(
          `${car}아직 미납이에요.\n${amount > 0 ? `${amount.toLocaleString()}원 ` : ''}어떻게 받으셨어요?`
        );
        if (!pick) return;
        if (pick !== 'later') extraFields = { ...(extraFields || {}), paymentMethod: pick };
      }
      // 환불까지 끝난 취소 예약은 되살릴 수 없다 (서버 규칙도 막음)
      if (
        paidTarget?.status === 'cancelled' &&
        nextStatus !== 'cancelled' &&
        paidTarget.paymentRefund
      ) {
        await appAlert('결제가 환불된 예약이라 되살릴 수 없습니다. 손님이 새로 예약해야 합니다.');
        return;
      }
      // 결제 대기 시간이 지나 자동 취소된 에어픽 예약 — 돈을 안 낸 예약이라 되살리면 미결제 예약이 된다
      if (
        paidTarget?.status === 'cancelled' &&
        nextStatus !== 'cancelled' &&
        paidTarget.cancelledBy === 'payment_timeout'
      ) {
        await appAlert('결제 시간이 지나 자동 취소된 예약이라 되살릴 수 없습니다. 손님이 새로 예약해야 합니다.');
        return;
      }
      statusUpdateInFlightRef.current.add(resId);

      const operatorName = resolveOperatorLabel({ isEmployee, employeeName, isSuperAdmin });
      const staffLabel = resolveCustomerFacingStaffLabel({ isEmployee, employeeName });
      const nowIso = new Date().toISOString();
      const retentionPatch =
        nextStatus === 'completed_out'
          ? buildCheckoutRetentionFields(extraFields?.actualExitTime)
          : {};

      const current = allReservations.find((r) => r.id === resId);
      const company = companies.find((c) => c.id === (current?.companyId || currentCompanyId));
      const revertCleanup = current
        ? statusRevertCleanupPatch(current.status, nextStatus)
        : {};

      let mergedExtra = { ...(extraFields || {}) } as Partial<Reservation>;
      if (current) {
        mergedExtra = enrichReservationWritePatch(
          current,
          { ...mergedExtra, status: nextStatus },
          company
        ) as Partial<Reservation>;
        // status는 아래에서 한 번만 넣음
        delete (mergedExtra as { status?: ReservationStatus }).status;
      }

      const staffStamp: Record<string, string> = {};
      if (nextStatus === 'completed_in') {
        staffStamp.checkedInBy = staffLabel;
        staffStamp.checkedInAt = nowIso;
      } else if (nextStatus === 'completed_out') {
        staffStamp.checkedOutBy = staffLabel;
        staffStamp.checkedOutAt = nowIso;
      }

      let patch: Record<string, unknown> = {
        status: nextStatus,
        ...mergedExtra,
        ...retentionPatch,
        ...revertCleanup,
        ...staffStamp,
        updatedBy: operatorName,
        updatedAt: nowIso,
      };

      if (extraFields?.images && current) {
        const merged = mergeReservationImageUrls(current.images, extraFields.images);
        patch = {
          ...patch,
          images: merged,
          scratchPhotos: buildScratchPhotoSet(merged, true),
        };
      }

      const applyLocal = (row: Reservation): Reservation => {
        const next = { ...row } as Reservation & Record<string, unknown>;
        for (const k of Object.keys(revertCleanup)) {
          delete next[k];
        }
        for (const [k, v] of Object.entries(patch)) {
          if (k in revertCleanup) continue;
          if (v && typeof v === 'object' && '_methodName' in (v as object)) continue;
          next[k] = v;
        }
        return next as Reservation;
      };

      try {
        await updateDoc(doc(db, 'reservations', resId), patch);
        setReservations((prev) =>
          prev.map((r) => (r.id === resId ? applyLocal(r) : r))
        );
      } catch (err: unknown) {
        console.warn('Firestore status update failed:', err);
        const msg = err instanceof Error ? err.message : String(err);
        await appAlert(
          `상태 저장에 실패했습니다. 화면은 바꾸지 않았습니다.\n인터넷 연결 후 다시 시도해 주세요.\n\n${msg}`
        );
      } finally {
        statusUpdateInFlightRef.current.delete(resId);
      }
    },
    [isEmployee, employeeName, isSuperAdmin, allReservations, companies, currentCompanyId]
  );

  const handleUpdatePaymentMethod = useCallback(
    async (resId: string, method: PaymentMethod) => {
      const operatorName = resolveOperatorLabel({ isEmployee, employeeName, isSuperAdmin });
      const current = allReservations.find((r) => r.id === resId);
      const nowIso = new Date().toISOString();
      // 받은 시각 (일 마감 기준) — 미납→받음이면 지금, 미납으로 되돌리면 비움
      const paidAtPatch: { paidAt?: string } =
        isReservationUnpaid({ paymentMethod: method })
          ? current?.paidAt
            ? { paidAt: '' }
            : {}
          : current && isReservationUnpaid(current)
            ? { paidAt: nowIso }
            : {};
      const stamp = {
        paymentMethod: method,
        ...paidAtPatch,
        updatedBy: operatorName,
        updatedAt: nowIso,
      };
      try {
        await updateDoc(doc(db, 'reservations', resId), stamp);
        setReservations((prev) =>
          prev.map((r) => (r.id === resId ? { ...r, ...stamp } : r))
        );
      } catch (err: unknown) {
        console.warn('Payment method update failed:', err);
        await appAlert('결제 상태 저장에 실패했습니다. 다시 시도해 주세요.');
      }
    },
    [isEmployee, employeeName, isSuperAdmin, allReservations]
  );

  const handleUpdateReservationImages = useCallback(
    /**
     * 차량 사진 저장.
     * - 기본(추가): 서버에 지금 있는 사진 + 보낸 사진 (다른 폰에서 방금 올린 사진을 지우지 않게)
     * - replace: 보낸 목록 그대로 (사진 빼기)
     * 예전에는 setState 안에서 현재 사진을 읽어, 빼기가 저장되지 않거나(빠진 사진이 다시 합쳐짐)
     * 반대로 추가 때 다른 사진이 빠지는 일이 생길 수 있었다.
     */
    async (resId: string, imageUrls: string[], opts?: { replace?: boolean }) => {
      const operatorName = resolveOperatorLabel({ isEmployee, employeeName, isSuperAdmin });
      await ensureFirestoreAuth();

      let merged = mergeReservationImageUrls([], imageUrls);
      if (!opts?.replace) {
        const snap = await getDoc(doc(db, 'reservations', resId)).catch(() => null);
        const serverImages = snap?.exists()
          ? getReservationPhotoUrls({ ...(snap.data() as Reservation), id: resId })
          : allReservations.find((r) => r.id === resId)?.images;
        merged = mergeReservationImageUrls(serverImages, imageUrls);
      }

      const stamp = {
        images: merged,
        scratchPhotos: buildScratchPhotoSet(merged, true),
        updatedBy: operatorName,
        updatedAt: new Date().toISOString(),
      };

      try {
        await updateDoc(doc(db, 'reservations', resId), stamp);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === 'not-found') {
          throw new Error(
            'Firestore에 이 예약 문서가 없습니다. 타임라인에서 입고 처리 후 다시 시도해 주세요.'
          );
        }
        throw err;
      }
      setReservations((prev) =>
        prev.map((r) => (r.id === resId ? { ...r, ...stamp } : r))
      );
    },
    [isEmployee, employeeName, isSuperAdmin, allReservations]
  );

  /**
   * 잘못 넣은 차량 사진 1장 빼기 (관리자만 — 화면에서 막음).
   * 예약의 사진 목록에서 빼고, 저장소 파일도 지우고, 누가 언제 뺐는지 photoDeletions 에 남긴다.
   */
  const handleRemoveReservationPhoto = useCallback(
    async (resId: string, url: string) => {
      const operatorName = resolveOperatorLabel({ isEmployee, employeeName, isSuperAdmin });
      await ensureFirestoreAuth();
      const resRef = doc(db, 'reservations', resId);
      const snap = await getDoc(resRef);
      if (!snap.exists()) throw new Error('예약을 찾지 못했습니다.');
      const current = { ...(snap.data() as Reservation), id: resId };
      const remaining = getReservationPhotoUrls(current).filter((u) => u !== url);
      const now = new Date().toISOString();
      const stamp = {
        images: remaining,
        scratchPhotos: buildScratchPhotoSet(remaining, true),
        updatedBy: operatorName,
        updatedAt: now,
      };
      await updateDoc(resRef, {
        ...stamp,
        // 주소의 열쇠(token)는 남기지 않는다
        photoDeletions: arrayUnion({ path: url.split('?')[0], by: operatorName, at: now }),
      });
      try {
        await deleteObject(storageRef(storage, url));
      } catch (err) {
        console.warn('[photo] storage delete failed', err);
      }
      setReservations((prev) => prev.map((r) => (r.id === resId ? { ...r, ...stamp } : r)));
      return remaining;
    },
    [isEmployee, employeeName, isSuperAdmin]
  );

  const handlePatchReservationFields = useCallback(
    async (resId: string, updateData: Partial<Reservation>) => {
      const current = allReservations.find((r) => r.id === resId);
      const company = companies.find((c) => c.id === (current?.companyId || currentCompanyId));
      const enriched = current
        ? (enrichReservationWritePatch(current, updateData, company) as Partial<Reservation>)
        : updateData;

      try {
        await patchReservation(resId, updateData, { company });
        setReservations((prev) =>
          prev.map((r) => (r.id === resId ? { ...r, ...enriched } : r))
        );
      } catch (err) {
        // 마감·만차 확인에서 직원이 「취소」 — 저장 안 함, 창은 열어 둔다
        if (err instanceof ReservationChangeDeclinedError) throw err;
        console.warn('Reservation patch failed/offline:', err);
        const msg = err instanceof Error ? err.message : String(err);
        await appAlert(
          `예약 정보 저장에 실패했습니다. 화면은 바꾸지 않았습니다.\n\n${msg}`
        );
        throw err;
      }
    },
    [allReservations, companies, currentCompanyId]
  );

  const enableReservationAlerts = useCallback(async () => {
    await requestReservationNotificationPermission();
    setReservationAlertsEnabled(true);
    setShowAlertPermissionBanner(false);
    const scopes =
      operatorCompanyIds.length > 0 ? operatorCompanyIds : [currentCompanyId];
    void registerPartnerPushDevice({
      companyId: currentCompanyId,
      scopeCompanyIds: scopes,
      alertTypes: pushAlertTypes,
    });
  }, [currentCompanyId, operatorCompanyIds, pushAlertTypes]);

  /** 배너만 닫음 — 알림 ON/OFF 설정은 바꾸지 않음 */
  const dismissReservationAlertsBanner = useCallback(() => {
    markNotificationPermissionAsked();
    setShowAlertPermissionBanner(false);
  }, []);

  const retryReservationSync = useCallback(() => {
    setReservationSyncError(null);
    setReservationSyncRetryKey((n) => n + 1);
  }, []);

  // 로그인·알림 ON이면 안드로이드 FCM 토큰 등록 (백그라운드 푸시)
  useEffect(() => {
    if (!isLoggedIn || !currentCompanyId) return;
    if (!areReservationAlertsEnabled()) return;
    if (isAirpickHeadquarters(currentCompanyId)) return;
    const scopes =
      operatorCompanyIds.length > 0 ? operatorCompanyIds : [currentCompanyId];
    void registerPartnerPushDevice({
      companyId: currentCompanyId,
      scopeCompanyIds: scopes,
      alertTypes: pushAlertTypes,
    });
  }, [isLoggedIn, currentCompanyId, operatorCompanyIds, pushAlertTypes]);

  // 알림 문구(에어픽/홈·현장) 로드
  useEffect(() => {
    if (!isLoggedIn) return;
    void fetchReservationAlertCopy()
      .then((copy) => setRuntimeReservationAlertCopy(copy))
      .catch(() => undefined);
  }, [isLoggedIn]);

  const countPending = useMemo(() => {
    return visibleReservations.filter((r) => {
      const rDep = normalizeDateString(r.departureDate);
      const selDate = normalizeDateString(selectedDate);
      if (!isPending(r.status)) return false;
      if (selDate && rDep !== selDate) return false;
      return true;
    }).length;
  }, [visibleReservations, selectedDate]);

  const countPendingIn = useMemo(() => {
    return visibleReservations.filter((r) => {
      const rDep = normalizeDateString(r.departureDate);
      const selDate = normalizeDateString(selectedDate);
      if (r.status !== 'pending_in') return false;
      if (selDate && rDep !== selDate) return false;
      return true;
    }).length;
  }, [visibleReservations, selectedDate]);

  const countRequestOut = useMemo(() => {
    return visibleReservations.filter((r) => {
      const rArr = normalizeDateString(r.arrivalDate);
      const selDate = normalizeDateString(selectedDate);
      if (r.status !== 'request_out') return false;
      if (selDate && rArr !== selDate) return false;
      return true;
    }).length;
  }, [visibleReservations, selectedDate]);

  const countConfirmed = useMemo(() => {
    return visibleReservations.filter((r) => {
      const rArr = normalizeDateString(r.arrivalDate);
      const selDate = normalizeDateString(selectedDate);
      if (
        r.status !== 'completed_in' &&
        r.status !== 'pending' &&
        r.status !== 'pending_in'
      ) {
        return false;
      }
      if (selDate && rArr !== selDate) return false;
      return true;
    }).length;
  }, [visibleReservations, selectedDate]);

  return {
    reservations: allReservations,
    setReservations,
    requestReservationRange,
    loadingReservations,
    reservationSyncError,
    retryReservationSync,
    visibleReservations,
    operatorCompanyIds,
    operatorGroupLabel,
    showCompanyNameOnCards,
    incomingReservationToast,
    showAlertPermissionBanner,
    setShowAlertPermissionBanner,
    enableReservationAlerts,
    dismissReservationAlertsBanner,
    handleUpdateValetStatus,
    handleUpdatePaymentMethod,
    handleUpdateReservationImages,
    handleRemoveReservationPhoto,
    handlePatchReservationFields,
    countPending,
    countPendingIn,
    countRequestOut,
    countConfirmed,
  };
}
