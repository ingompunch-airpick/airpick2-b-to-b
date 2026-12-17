import { useCallback, useEffect, useMemo, useState, type Dispatch, type FormEvent, type MutableRefObject, type SetStateAction } from 'react';
import { onAuthStateChanged, signInAnonymously, signOut, type User } from 'firebase/auth';
import {
  clearIndexedDbPersistence,
  doc,
  getDocFromServer,
  onSnapshot,
  terminate,
} from 'firebase/firestore';
import { auth, db, PERMISSION_DENIED_EVENT } from '../firebase';
import type { AppView, Company, CompanyInfo } from '../types';
import { airportRegionLabel } from '../utils/airport';
import { formatPartnerDisplayName } from '../utils/companyDisplay';
import { resolveOperatorCompanyIds } from '../utils/operatorHierarchy';
import { AIRPICK_HQ_ID, isAirpickHeadquarters, normalizePlatformCompanyId } from '../constants/platform';
import {
  formatPlatformAdminAuthError,
  hasPartnerCompanyClaim,
  isPlatformAdminEmail,
  isPlatformAdminUser,
  signInPlatformAdminWithPassword,
  waitForAuthReady,
} from '../lib/firebaseAuth';
import { verifyPartnerLogin } from '../lib/partnerLoginApi';
import { alertHqWebOnly, shouldBlockHqOnThisPlatform } from '../utils/hqWebOnly';

const EMPTY_COMPANY_INFO: CompanyInfo = {
  id: '',
  name: '',
  region: '',
  phone: '',
  logo: '',
};

function readLoggedInFlag(): boolean {
  return localStorage.getItem('is_logged_in') === 'true';
}

function readRoleFlag(key: string): boolean {
  return readLoggedInFlag() && localStorage.getItem(key) === 'true';
}

export interface GateLoginRoles {
  isSuperAdmin: boolean;
  isLocalAdmin: boolean;
  isMasterAdmin: boolean;
  isAdminModeActive: boolean;
  companyId: string;
  companyInfo: CompanyInfo;
  isEmployee?: boolean;
  employeeName?: string;
  employeeRole?: 'admin' | 'driver';
}

export interface UseSessionParams {
  /** useCompanies가 채우는 목록 — 로그인 시점에 최신값 읽기 */
  companiesRef: MutableRefObject<Company[]>;
  setCurrentView: Dispatch<SetStateAction<AppView>>;
}

/**
 * 로그인·역할·현재 업체 컨텍스트·Auth.
 * App은 화면 조립을 담당하고, 세션 허브는 이 훅으로 둔다.
 */
export function useSession({ companiesRef, setCurrentView }: UseSessionParams) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(readLoggedInFlag);

  const [currentCompanyId, setCurrentCompanyId] = useState<string>(() => {
    return normalizePlatformCompanyId(localStorage.getItem('current_company_id')) || '';
  });

  const [companyInfo, setCompanyInfo] = useState<CompanyInfo>(() => {
    const saved = localStorage.getItem('master_company_info');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          const id = String(parsed.id || '').trim();
          return {
            ...parsed,
            id,
            name: parsed.name
              ? formatPartnerDisplayName(parsed.name, id)
              : formatPartnerDisplayName('', id) || '',
            region: parsed.region || '',
            phone: parsed.phone || '',
            logo: parsed.logo || '',
          };
        }
      } catch {
        /* ignore */
      }
    }
    return { ...EMPTY_COMPANY_INFO };
  });

  const [isAdminModeActive, setIsAdminModeActive] = useState<boolean>(() =>
    readRoleFlag('local_is_admin_mode_active')
  );
  const [isLocalAdmin, setIsLocalAdmin] = useState<boolean>(() => readRoleFlag('local_is_admin'));
  const [isMasterAdmin, setIsMasterAdmin] = useState<boolean>(() =>
    readRoleFlag('local_is_master_admin')
  );
  const [isSuperAdmin, setIsSuperAdmin] = useState<boolean>(() =>
    readRoleFlag('local_is_super_admin')
  );
  const [isEmployee, setIsEmployee] = useState<boolean>(() => readRoleFlag('local_is_employee'));
  const [employeeName, setEmployeeName] = useState<string>(() =>
    readLoggedInFlag() ? localStorage.getItem('local_employee_name') || '' : ''
  );
  const [employeeRole, setEmployeeRole] = useState<'admin' | 'driver'>(() =>
    readLoggedInFlag()
      ? (localStorage.getItem('local_employee_role') as 'admin' | 'driver') || 'driver'
      : 'driver'
  );

  const [showLoginModal, setShowLoginModal] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  const isAdmin = useMemo(
    () =>
      isLocalAdmin ||
      isSuperAdmin ||
      isMasterAdmin ||
      user?.email === 'drive5746@gmail.com' ||
      user?.email === 'ingompunch@gmail.com' ||
      (isEmployee && employeeRole === 'admin'),
    [isLocalAdmin, isSuperAdmin, isMasterAdmin, user?.email, isEmployee, employeeRole]
  );

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const checkAndAuth = async () => {
      // 복원 완료 전에 익명 로그인하면 본사 이메일 세션이 날아감
      const restored = await waitForAuthReady();
      if (restored) {
        // localStorage만 본사인데 Auth는 익명이면 저장/사진 업로드가 실패하므로 플래그 정리
        if (
          readLoggedInFlag() &&
          localStorage.getItem('local_is_super_admin') === 'true' &&
          !isPlatformAdminUser(restored)
        ) {
          setIsSuperAdmin(false);
          localStorage.setItem('local_is_super_admin', 'false');
          console.warn(
            '본사 UI 플래그와 Firebase Auth가 불일치합니다. 관리자 이메일로 다시 로그인해 주세요.'
          );
        }
        return;
      }

      // 본사로 표시된 세션은 익명으로 메우지 않음 — Gate 재로그인 유도
      if (localStorage.getItem('local_is_super_admin') === 'true') {
        setIsSuperAdmin(false);
        localStorage.setItem('local_is_super_admin', 'false');
        return;
      }

      // 파트너로 UI만 로그인된 채 Auth가 없으면 익명으로 메우지 않음 (claim 검사 effect가 Gate로 보냄)
      if (readLoggedInFlag()) {
        return;
      }

      try {
        await signInAnonymously(auth);
      } catch (e: unknown) {
        console.warn('Anonymous auth restricted or disabled (safe to ignore offline):', e);
      }
    };
    void checkAndAuth();
  }, []);

  useEffect(() => {
    if (!isAdmin) {
      setIsAdminModeActive(false);
    }
  }, [isAdmin]);

  const clearSessionLocalStorage = useCallback(() => {
    localStorage.removeItem('is_logged_in');
    localStorage.removeItem('local_is_super_admin');
    localStorage.removeItem('local_is_admin');
    localStorage.removeItem('local_is_master_admin');
    localStorage.removeItem('local_is_admin_mode_active');
    localStorage.removeItem('local_is_employee');
    localStorage.removeItem('local_employee_name');
    localStorage.removeItem('local_employee_role');
    localStorage.removeItem('current_company_id');
    localStorage.removeItem('master_company_info');
    localStorage.removeItem('firestore_reservations_cache');
    localStorage.removeItem('operator_company_ids');
  }, []);

  const resetSessionState = useCallback(() => {
    setIsLoggedIn(false);
    setIsSuperAdmin(false);
    setIsLocalAdmin(false);
    setIsMasterAdmin(false);
    setIsAdminModeActive(false);
    setIsEmployee(false);
    setEmployeeName('');
    setEmployeeRole('driver');
    setCurrentCompanyId('');
    setCompanyInfo({ ...EMPTY_COMPANY_INFO });
    setCurrentView('timeline');
  }, [setCurrentView]);

  /** 네이티브 앱에 남은 본사 세션 정리 — 웹에서만 HQ 허용 */
  useEffect(() => {
    if (!shouldBlockHqOnThisPlatform()) return;
    let cancelled = false;
    void (async () => {
      await waitForAuthReady();
      if (cancelled) return;
      const hqFlag = localStorage.getItem('local_is_super_admin') === 'true';
      const hqUser = isPlatformAdminUser(auth.currentUser);
      if (!hqFlag && !hqUser) return;

      alertHqWebOnly();
      resetSessionState();
      clearSessionLocalStorage();
      try {
        await signOut(auth);
      } catch {
        /* ignore */
      }
      try {
        await signInAnonymously(auth);
      } catch (anonErr) {
        console.warn('Anonymous auth after HQ native block:', anonErr);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clearSessionLocalStorage, resetSessionState]);

  /** 파트너 UI 세션인데 partnerCompanyId claim이 없으면 강제 Gate (빈 대시보드 방지) */
  useEffect(() => {
    let cancelled = false;
    const enforcePartnerClaim = async () => {
      await waitForAuthReady();
      if (cancelled || !readLoggedInFlag()) return;
      if (localStorage.getItem('local_is_super_admin') === 'true') return;

      const current = auth.currentUser;
      if (isPlatformAdminUser(current)) return;
      if (await hasPartnerCompanyClaim(current)) return;

      resetSessionState();
      clearSessionLocalStorage();
      try {
        await signOut(auth);
      } catch {
        /* ignore */
      }
      try {
        await signInAnonymously(auth);
      } catch (anonErr) {
        console.warn('Anonymous auth after claim reset:', anonErr);
      }
      if (!cancelled) {
        alert('업체 로그인 권한이 없습니다. 다시 로그인해 주세요.');
      }
    };
    void enforcePartnerClaim();
    return () => {
      cancelled = true;
    };
  }, [clearSessionLocalStorage, resetSessionState]);

  /** 서버가 로그인을 끊었을 때(직원 삭제·비밀번호 변경) 화면도 로그인 창으로 보낸다 */
  const forcePartnerLogout = useCallback(
    async (message: string) => {
      resetSessionState();
      clearSessionLocalStorage();
      try {
        await signOut(auth);
      } catch {
        /* ignore */
      }
      alert(message);
      // 기기에 남은 예약·고객 캐시(IndexedDB)까지 지우고 로그인 화면부터 다시 연다
      try {
        await terminate(db);
        await clearIndexedDbPersistence(db);
      } catch (cacheErr) {
        console.warn('Firestore cache clear after forced logout:', cacheErr);
      }
      window.location.reload();
    },
    [clearSessionLocalStorage, resetSessionState]
  );

  /** 업체·직원으로 일하던 중 로그인이 끊기면(토큰 갱신 거절) 로그인 창으로. 직접 로그아웃은 표시를 먼저 지워서 해당 없음 */
  useEffect(() => {
    let partnerUid: string | null = null;
    const unsub = onAuthStateChanged(auth, (u) => {
      const was = partnerUid;
      partnerUid = u && !u.isAnonymous && /^(partner_|emp_)/.test(u.uid) ? u.uid : null;
      if (!was || partnerUid) return;
      if (!readLoggedInFlag() || localStorage.getItem('local_is_super_admin') === 'true') return;
      void forcePartnerLogout('로그인이 끝났습니다. 다시 로그인해 주세요.');
    });
    return () => unsub();
  }, [forcePartnerLogout]);

  /**
   * 데이터 읽기가 권한 거부되면 로그인이 아직 유효한지 다시 확인한다.
   * 끊긴 로그인(토큰 갱신 거절)이거나 직원 목록에서 빠졌으면 로그아웃, 유효하면 그대로 둔다.
   */
  useEffect(() => {
    let checking = false;
    let done = false;
    const onDenied = () => {
      if (checking || done || !readLoggedInFlag()) return;
      if (localStorage.getItem('local_is_super_admin') === 'true') return;
      const current = auth.currentUser;
      if (!current || current.isAnonymous) return;
      checking = true;
      void (async () => {
        let ended = false;
        try {
          const token = await current.getIdTokenResult(true);
          const companyId = token.claims.partnerCompanyId;
          const myId = token.claims.employeeId;
          if (typeof companyId === 'string' && typeof myId === 'string' && myId) {
            const ids = (await getDocFromServer(doc(db, 'companies', companyId))).data()?.employeeIds;
            ended = Array.isArray(ids) && !ids.includes(myId);
          }
        } catch (err) {
          const code = (err as { code?: string })?.code || '';
          // 네트워크 문제는 넘어가고, 토큰이 거절된 경우만 끊긴 로그인으로 본다
          ended = code.startsWith('auth/') && code !== 'auth/network-request-failed';
        } finally {
          checking = false;
        }
        if (!ended || done) return;
        done = true;
        await forcePartnerLogout('로그인이 끝났습니다. 다시 로그인해 주세요.');
      })();
    };
    window.addEventListener(PERMISSION_DENIED_EVENT, onDenied);
    return () => {
      done = true;
      window.removeEventListener(PERMISSION_DENIED_EVENT, onDenied);
    };
  }, [forcePartnerLogout]);

  /** 직원: 업체 직원 목록(employeeIds)에서 빠지면 바로 로그아웃 */
  useEffect(() => {
    if (!isEmployee || !currentCompanyId) return;
    let done = false;
    const unsub = onSnapshot(
      doc(db, 'companies', currentCompanyId),
      (snap) => {
        const ids = snap.data()?.employeeIds;
        // employeeIds 가 없는 예전 문서는 다음 직원 저장 때부터 확인한다
        if (!Array.isArray(ids) || done) return;
        void (async () => {
          const token = await auth.currentUser?.getIdTokenResult().catch(() => null);
          const myId = token?.claims.employeeId;
          if (typeof myId !== 'string' || !myId || ids.includes(myId) || done) return;
          done = true;
          await forcePartnerLogout(
            '직원 목록에서 빠져 로그아웃되었습니다. 업체 관리자에게 문의해 주세요.'
          );
        })();
      },
      () => {
        /* 읽기 실패는 넘어간다 — 데이터 접근은 규칙이 막는다 */
      }
    );
    return () => {
      done = true;
      unsub();
    };
  }, [isEmployee, currentCompanyId, forcePartnerLogout]);
  const handleCredentialLogin = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setLoginError('');

      const inputEmailClean = loginEmail.trim().toLowerCase();

      if (isPlatformAdminEmail(inputEmailClean)) {
        if (shouldBlockHqOnThisPlatform()) {
          alertHqWebOnly();
          setLoginError('본사 화면은 웹에서만 이용할 수 있습니다.');
          return;
        }
        try {
          await signInPlatformAdminWithPassword(inputEmailClean, loginPassword);
          setIsSuperAdmin(true);
          setIsLocalAdmin(true);
          setIsMasterAdmin(false);
          setIsAdminModeActive(true);
          const hqInfo: CompanyInfo = {
            id: AIRPICK_HQ_ID,
            name: '에어픽',
            region: '플랫폼 본사',
            phone: '0507-1328-5746',
            logo: '',
          };
          setCurrentCompanyId(AIRPICK_HQ_ID);
          setCompanyInfo(hqInfo);
          localStorage.setItem('current_company_id', AIRPICK_HQ_ID);
          localStorage.setItem('master_company_info', JSON.stringify(hqInfo));
          localStorage.setItem('local_is_super_admin', 'true');
          localStorage.setItem('local_is_admin', 'true');
          localStorage.setItem('local_is_master_admin', 'false');
          localStorage.setItem('local_is_admin_mode_active', 'true');
          setCurrentView('statistics');
          setShowLoginModal(false);
        } catch (err) {
          setLoginError(formatPlatformAdminAuthError(err));
        }
        return;
      }

      if (loginEmail.trim().toLowerCase() === 'airpick') {
        setLoginError(
          '본사는 등록된 관리자 이메일로 로그인하세요. (업체 ID `airpick` 은 더 이상 사용하지 않습니다.)'
        );
        return;
      }

      try {
        const verified = await verifyPartnerLogin({
          loginId: inputEmailClean,
          password: loginPassword,
        });
        setIsSuperAdmin(false);
        setIsLocalAdmin(true);
        setIsMasterAdmin(true);
        setCurrentCompanyId(verified.companyId);

        const foundComp = companiesRef.current.find((c) => c.id === verified.companyId);
        const brandInfo: CompanyInfo = {
          id: verified.companyId,
          name: verified.name,
          region: airportRegionLabel(foundComp?.airport),
          phone: verified.phone,
          logo: '',
        };
        setCompanyInfo(brandInfo);
        setIsAdminModeActive(true);
        setCurrentView('statistics');
        localStorage.setItem('master_company_info', JSON.stringify(brandInfo));
        localStorage.setItem('current_company_id', verified.companyId);
        localStorage.setItem('local_is_super_admin', 'false');
        localStorage.setItem('local_is_admin', 'true');
        localStorage.setItem('local_is_master_admin', 'true');
        localStorage.setItem('local_is_admin_mode_active', 'true');
        localStorage.setItem(
          'operator_company_ids',
          JSON.stringify(resolveOperatorCompanyIds(verified.companyId, companiesRef.current))
        );
        setShowLoginModal(false);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLoginError(msg || '인증이 기각되었습니다. 아이디와 보안 비밀번호를 재확인 바랍니다.');
      }
    },
    [companiesRef, loginEmail, loginPassword, setCurrentView]
  );

  const handleGateLoginSuccess = useCallback(
    (roles: GateLoginRoles) => {
      if (roles.isSuperAdmin && shouldBlockHqOnThisPlatform()) {
        alertHqWebOnly();
        void signOut(auth).catch(() => undefined);
        return;
      }
      setIsLoggedIn(true);
      setIsSuperAdmin(roles.isSuperAdmin);
      setIsLocalAdmin(roles.isLocalAdmin);
      setIsMasterAdmin(roles.isMasterAdmin);
      setIsAdminModeActive(roles.isAdminModeActive);
      const companyId = normalizePlatformCompanyId(roles.companyId) || roles.companyId;
      const normalizedInfo = isAirpickHeadquarters(companyId)
        ? { ...roles.companyInfo, id: AIRPICK_HQ_ID, name: '에어픽', region: '플랫폼 본사' }
        : roles.companyInfo;
      setCurrentCompanyId(companyId);
      setCompanyInfo(normalizedInfo);
      setIsEmployee(roles.isEmployee || false);
      setEmployeeName(roles.employeeName || '');
      setEmployeeRole(roles.employeeRole || 'driver');

      localStorage.setItem('is_logged_in', 'true');
      localStorage.setItem('local_is_super_admin', roles.isSuperAdmin ? 'true' : 'false');
      localStorage.setItem('local_is_admin', roles.isLocalAdmin ? 'true' : 'false');
      localStorage.setItem('local_is_master_admin', roles.isMasterAdmin ? 'true' : 'false');
      localStorage.setItem('local_is_admin_mode_active', roles.isAdminModeActive ? 'true' : 'false');
      localStorage.setItem('current_company_id', companyId);
      localStorage.setItem('master_company_info', JSON.stringify(normalizedInfo));
      localStorage.setItem('local_is_employee', roles.isEmployee ? 'true' : 'false');
      localStorage.setItem('local_employee_name', roles.employeeName || '');
      localStorage.setItem('local_employee_role', roles.employeeRole || 'driver');

      const opIds = resolveOperatorCompanyIds(companyId, companiesRef.current);
      localStorage.setItem('operator_company_ids', JSON.stringify(opIds));

      const shouldStartInAdmin =
        roles.isAdminModeActive &&
        (roles.isSuperAdmin ||
          roles.isLocalAdmin ||
          roles.isMasterAdmin ||
          roles.employeeRole === 'admin');
      setCurrentView(shouldStartInAdmin ? 'statistics' : 'timeline');

      // 파트너는 verifyPartnerLogin에서 customToken 로그인 완료. 익명 폴백 금지.
    },
    [companiesRef, setCurrentView]
  );

  const handleOperatorLogout = useCallback(async () => {
    try {
      resetSessionState();
      clearSessionLocalStorage();
      await signOut(auth);
      try {
        await signInAnonymously(auth);
      } catch (anonErr) {
        console.warn('Silent ignore: signInAnonymously restricted during logout', anonErr);
      }
    } catch (err) {
      resetSessionState();
      clearSessionLocalStorage();
      console.error(err);
    }
  }, [clearSessionLocalStorage, resetSessionState]);

  return {
    user,
    isLoggedIn,
    currentCompanyId,
    setCurrentCompanyId,
    companyInfo,
    setCompanyInfo,
    isAdminModeActive,
    setIsAdminModeActive,
    isLocalAdmin,
    isMasterAdmin,
    isSuperAdmin,
    isEmployee,
    employeeName,
    employeeRole,
    isAdmin,
    showLoginModal,
    setShowLoginModal,
    loginEmail,
    setLoginEmail,
    loginPassword,
    setLoginPassword,
    loginError,
    setLoginError,
    handleCredentialLogin,
    handleGateLoginSuccess,
    handleOperatorLogout,
  };
}
