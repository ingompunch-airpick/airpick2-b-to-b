import React, { useEffect, useMemo, useState } from 'react';
import { moveLegacySettlementMemosOnce, subscribeSettlementMemos } from '../lib/hqPrivateFirestore';
import { rereadBusinessRegistrations } from '../lib/documentImportApi';
import { useReservationRange, monthRange } from '../contexts/ReservationRangeContext';
import { createPortal } from 'react-dom';
import { 
  Edit, 
  Trash2, 
  PlusCircle, 
  X,
  Globe,
  ChevronUp,
  ChevronDown,
} from 'lucide-react';
import { auth } from '../firebase';
import { clearRegisterPrefill, peekRegisterPrefill } from '../lib/registerPrefill';
import { markOnboardingApplied } from '../lib/partnerOnboardingFirestore';
import { Company, Reservation, PartnerCompany } from '../types';
import PartnerOnboardingChecklist from './PartnerOnboardingChecklist';
import { partnerHomepageAdminUrl } from '../utils/partnerHomepageDefaults';
import {
  isPlatformAdminUser,
} from '../lib/firebaseAuth';
import { adminRenameCompany, adminUpsertCompany, adminSetCompanyStatus } from '../lib/adminCompanyApi';
import { getKSTDateOnlyString } from '../utils/kstDate';
import {
  appendPartnerToList,
  buildPartnerRecord,
  createPartnerCompanySkeleton,
  createSubOperatorSkeleton,
  deletePartnerFromFirestore,
  initPartnerLocalPartitions,
  mergeCompanyIntoList,
  removePartnerLocalPartitions,
  sanitizePartnerCompanyId,
  writeNewPartnerToFirestore,
  writeSubOperatorToFirestore,
} from '../utils/partnerRegistration';
import { resolveCompanyAirportId } from '../utils/airport';
import { writePartnersToStorage } from '../utils/partnerSync';
import {
  EMPTY_ALIMTALK_EDIT_FORM,
  buildAlimtalkSettingsPatch,
  readAlimtalkEditForm,
  type CompanyAlimtalkEditForm,
} from '../utils/companyAlimtalk';
import {
  getPrimaryOperatorCandidates,
  isSubOperatorCompany,
  isSubOperatorLoginBlocked,
  resolveOperatorCompanyIds,
} from '../utils/operatorHierarchy';
import { sortByCompanyHqListOrder } from '../utils/hqCompanyOrder';
import PartnerProfileFormFields from './PartnerProfileFormFields';
import {
  applyPartnerProfileToCompany,
  DEFAULT_PARTNER_PROFILE,
  profileExtrasForFirestore,
  readPartnerProfileFromCompany,
  validatePartnerParkingLots,
  insurancePeriodError,
  type PartnerProfileInput,
} from '../utils/companyProfile';
import { preparePartnerProfileUploads } from '../lib/companyPhotos';
import { reportError } from '../lib/errorReport';
import { companyCommissionRate, rateLabelPercent } from '../utils/b2cCommission';

const getKSTMonthOnlyString = () => {
  const kstDate = new Date(Date.now() + 9 * 60 * 60 * 1000);
  return kstDate.toISOString().substring(0, 7);
};

async function resolveProfileParkingPhotos(
  companyId: string,
  profile: PartnerProfileInput
): Promise<PartnerProfileInput> {
  return preparePartnerProfileUploads(companyId, profile);
}

// Safe LocalStorage wrapper for sandboxed environments
const safeStorage = (() => {
  const memStore: Record<string, string> = {};
  let isSupported = false;
  try {
    const testKey = '__sandbox_test__';
    window.localStorage.setItem(testKey, testKey);
    window.localStorage.removeItem(testKey);
    isSupported = true;
  } catch (e) {}

  return {
    getItem: (key: string): string | null => {
      try {
        if (isSupported) return window.localStorage.getItem(key);
      } catch (e) {}
      return memStore[key] !== undefined ? memStore[key] : null;
    },
    setItem: (key: string, value: string): void => {
      try {
        if (isSupported) {
          window.localStorage.setItem(key, value);
          return;
        }
      } catch (e) {}
      memStore[key] = String(value);
    }
  };
})();

const homepageAdminLinkCls =
  'px-2 py-1.5 bg-neutral-900 border border-neutral-700 text-zinc-300 hover:bg-sky-500/10 hover:text-sky-300 hover:border-sky-500/40 rounded-lg text-[12px] font-black tracking-tight inline-flex items-center gap-1 transition-all mr-1.5';

export default function AdminDashboard({ 
  onClose, 
  companies, 
  partners,
  onUpdatePartners,
  onUpdateCompanies,
  reservations = [],
}: { 
  onClose: () => void; 
  companies: Company[]; 
  partners: PartnerCompany[];
  onUpdatePartners: (updated: PartnerCompany[]) => void;
  onUpdateCompanies: (updated: Company[]) => void;
  /** Firestore 예약 — 업체별 통계용 (로컬 캐시 대체) */
  reservations?: Reservation[];
}) {
  {
    // 업체별 이번 달 완료·매출 통계용 — 이번 달 입고분 불러오기
    const [mf, mt] = monthRange(getKSTMonthOnlyString(), 0);
    useReservationRange(mf, mt);
  }
  /** 정산 메모는 본사 전용 문서에서 읽는다 (공개 업체 문서에 두지 않음) */
  const [hqMemos, setHqMemos] = useState<Record<string, string>>({});
  useEffect(() => {
    moveLegacySettlementMemosOnce();
    return subscribeSettlementMemos(setHqMemos);
  }, []);
  const memoOf = (p: PartnerCompany) => hqMemos[p.companyId] ?? p.settlementMemo ?? '';

  /** 「입점 신청 → 새 업체로 등록」에서 넘어온 값 (계약·기준표) */
  const [prefill, setPrefill] = useState(() => peekRegisterPrefill());
  const [activeTab, setActiveTab] = useState<'create' | 'partners'>(() =>
    peekRegisterPrefill() ? 'create' : 'partners'
  );
  const [registerKind, setRegisterKind] = useState<'primary' | 'sub'>('primary');

  // State for editing a sub-operator (companies only)
  const [editingSubCompany, setEditingSubCompany] = useState<Company | null>(null);
  const [editSubName, setEditSubName] = useState('');
  const [editSubRep, setEditSubRep] = useState('');
  const [editSubPhone, setEditSubPhone] = useState('');
  const [editSubProfile, setEditSubProfile] = useState<PartnerProfileInput>({ ...DEFAULT_PARTNER_PROFILE });
  
  // State for editing a partner company
  const [editingPartner, setEditingPartner] = useState<PartnerCompany | null>(null);
  const [editName, setEditName] = useState('');
  const [editId, setEditId] = useState('');
  const [editRep, setEditRep] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editPassword, setEditPassword] = useState('');
  const [editMemo, setEditMemo] = useState('');
  /** 통신판매 신원정보 — 예약 창 「업체 정보 보기」에 손님에게 보인다 (전자상거래법 제20조 제2항) */
  const [editBiz, setEditBiz] = useState({ number: '', address: '', email: '', mailOrderNumber: '' });
  const [bizReading, setBizReading] = useState(false);
  const [bizReadMsg, setBizReadMsg] = useState('');
  /** B2C 수수료율 % 표시용 (19.5 = 19.5%). 저장 시 0~1로 변환 */
  const [editCommissionPercent, setEditCommissionPercent] = useState('19.5');
  const [editAlimtalk, setEditAlimtalk] = useState<CompanyAlimtalkEditForm>(
    EMPTY_ALIMTALK_EDIT_FORM
  );
  const [editProfile, setEditProfile] = useState<PartnerProfileInput>({ ...DEFAULT_PARTNER_PROFILE });
  const [savingEdit, setSavingEdit] = useState(false);
  const [saveEditError, setSaveEditError] = useState('');
  const [flashMsg, setFlashMsg] = useState('');
  const savingEditRef = React.useRef(false);
  const flashTimerRef = React.useRef<number | null>(null);

  const showFlash = (msg: string) => {
    setFlashMsg(msg);
    if (flashTimerRef.current != null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlashMsg(''), 3500);
  };
  const [pendingDelete, setPendingDelete] = useState<{
    companyId: string;
    companyName: string;
    kind: 'partner' | 'sub';
  } | null>(null);
  const [deletingPartner, setDeletingPartner] = useState(false);
  const [reorderingId, setReorderingId] = useState<string | null>(null);

  const primaryPartners = useMemo(() => {
    const list = (partners || []).filter((p) => {
      if (!p?.companyId) return false;
      const company = companies.find((c) => c.id === p.companyId);
      // 서버에 없는 업체(이 기기에만 남은 옛 기록)는 목록에 안 보인다
      if (companies.length > 0 && !company) return false;
      return !isSubOperatorCompany(company);
    });
    return sortByCompanyHqListOrder(list, companies || [], (p) => p.companyId);
  }, [partners, companies]);
  const primaryCandidates = getPrimaryOperatorCandidates(companies || [], primaryPartners);
  const subCompanies = useMemo(
    () =>
      sortByCompanyHqListOrder(
        (companies || []).filter((c) => isSubOperatorCompany(c)),
        companies || [],
        (c) => c.id
      ),
    [companies]
  );
  const canRegisterSub = primaryCandidates.length > 0;

  const movePrimaryPartner = async (companyId: string, direction: -1 | 1) => {
    const index = primaryPartners.findIndex((p) => p.companyId === companyId);
    const nextIndex = index + direction;
    if (index < 0 || nextIndex < 0 || nextIndex >= primaryPartners.length) return;

    const reordered = [...primaryPartners];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(nextIndex, 0, moved);

    const orderById = new Map(reordered.map((p, i) => [p.companyId, (i + 1) * 10]));
    const prevCompanies = companies;
    onUpdateCompanies(
      companies.map((company) => {
        const order = orderById.get(company.id);
        return order == null ? company : { ...company, hqListOrder: order };
      })
    );

    setReorderingId(companyId);
    try {
      await Promise.all(
        reordered.map((p, i) =>
          adminUpsertCompany({
            companyId: p.companyId,
            patch: { hqListOrder: (i + 1) * 10 },
          })
        )
      );
    } catch (err) {
      console.warn('hqListOrder save failed:', err);
      onUpdateCompanies(prevCompanies);
      window.alert(err instanceof Error ? err.message : '업체 순서 저장에 실패했습니다.');
    } finally {
      setReorderingId(null);
    }
  };

  const handleStartEditSub = (c: Company) => {
    setEditingSubCompany(c);
    setEditSubName(c.name || '');
    setEditSubRep(c.representative || '');
    setEditSubPhone(c.phone || '');
    setEditSubProfile(readPartnerProfileFromCompany(c));
  };

  const handleSaveSubEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSubCompany) return;

    if (!editSubName.trim() || !editSubRep.trim() || !editSubPhone.trim()) {
      alert('상호명, 대표자, 연락처는 필수입니다.');
      return;
    }

    const parkingErr = validatePartnerParkingLots(editSubProfile) || insurancePeriodError(editSubProfile);
    if (parkingErr) {
      alert(parkingErr);
      return;
    }

    const targetId = editingSubCompany.id;
    let profileToSave = editSubProfile;
    try {
      profileToSave = await resolveProfileParkingPhotos(targetId, editSubProfile);
      setEditSubProfile(profileToSave);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '주차장 사진 업로드 실패';
      alert(msg);
      return;
    }

    const updatedCompanies = companies.map((c) => {
      if (c.id === targetId) {
        const withBasics = {
          ...c,
          name: editSubName.trim(),
          phone: editSubPhone.trim(),
          representative: editSubRep.trim(),
        };
        return applyPartnerProfileToCompany(withBasics, profileToSave);
      }
      return c;
    });
    onUpdateCompanies(updatedCompanies);
    safeStorage.setItem('companies', JSON.stringify(updatedCompanies));

    try {
      await adminUpsertCompany({
        companyId: targetId,
        patch: {
          name: editSubName.trim(),
          phone: editSubPhone.trim(),
          representative: editSubRep.trim(),
          ...profileExtrasForFirestore(profileToSave),
          parentCompanyId: editingSubCompany.parentCompanyId,
          isOperatorPrimary: false,
        },
      });
    } catch (err) {
      console.warn('adminUpsertCompany sub-operator update failed:', err);
      alert(
        `하위 업체 위치·프로필 저장에 실패했습니다.\n${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }

    showFlash(`[${editingSubCompany.name}] 하위 업체 저장되었습니다.`);
    setEditingSubCompany(null);
  };

  const requestDeleteSub = (companyId: string, companyName: string) => {
    setPendingDelete({ companyId, companyName, kind: 'sub' });
  };

  const executeDeleteSub = async (companyId: string, companyName: string) => {
    const nextCompanies = companies.filter((c) => c.id !== companyId);
    onUpdateCompanies(nextCompanies);
    safeStorage.setItem('companies', JSON.stringify(nextCompanies));

    try {
      await deletePartnerFromFirestore(companyId, { isSubOperator: true });
    } catch (err) {
      console.warn('adminDeleteCompany sub failed:', err);
      alert(
        `Firebase 하위 업체 삭제에 실패했습니다.\n${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }

    removePartnerLocalPartitions(companyId, safeStorage);
    showFlash(`[${companyName}] 하위 업체가 삭제되었습니다.`);
  };

  const BIZ_FIELD_LABEL: Record<string, string> = {
    name: '상호',
    number: '사업자등록번호',
    representative: '대표',
    address: '사업장 주소',
  };

  /** 올려 둔 사업자등록증을 다시 읽어 빈 칸만 채운다. targetId 없으면 서류가 있는 모든 업체 */
  const handleRereadBusiness = async (targetId?: string) => {
    if (bizReading) return;
    setBizReading(true);
    setBizReadMsg(targetId ? '사업자등록증 읽는 중…' : '모든 업체 사업자등록증 읽는 중… (1~2분)');
    try {
      const results = await rereadBusinessRegistrations(targetId ? [targetId] : undefined);
      const byId = new Map(results.filter((r) => r.ok && r.businessRegistration).map((r) => [r.companyId, r]));
      if (byId.size) {
        const nextCompanies = companies.map((c) => {
          const r = byId.get(c.id);
          return r ? { ...c, businessRegistration: { ...(c.businessRegistration || {}), ...r.businessRegistration } } : c;
        });
        onUpdateCompanies(nextCompanies);
        safeStorage.setItem('companies', JSON.stringify(nextCompanies));
      }
      const mine = editingPartner ? byId.get(editingPartner.companyId) : undefined;
      if (mine?.businessRegistration) {
        const br = mine.businessRegistration as Record<string, unknown>;
        setEditBiz((b) => ({
          ...b,
          number: b.number.trim() || String(br.number || ''),
          address: b.address.trim() || String(br.address || ''),
        }));
      }
      const lines = results.map((r) => {
        const name = companies.find((c) => c.id === r.companyId)?.name || r.companyId;
        if (!r.ok) return `${name}: ${r.error || '읽지 못했어요'}`;
        if (!r.filled.length) return `${name}: 채울 빈 칸 없음`;
        return `${name}: ${r.filled.map((k) => BIZ_FIELD_LABEL[k] || k).join('·')} 채움`;
      });
      setBizReadMsg(lines.length ? lines.join('\n') : '사업자등록증이 올라온 업체가 없어요.');
    } catch (err) {
      setBizReadMsg(`읽기 실패: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBizReading(false);
    }
  };

  const handleStartEdit = (p: PartnerCompany) => {
    savingEditRef.current = false;
    setSavingEdit(false);
    setSaveEditError('');
    setEditingPartner(p);
    setEditName(p.name);
    setEditId(p.companyId);
    setEditRep(p.representative);
    setEditPhone(p.phone);
    setEditPassword(p.password || '');
    setEditMemo(memoOf(p));
    const company = companies.find((c) => c.id === p.companyId);
    setEditBiz({
      number: company?.businessRegistration?.number || '',
      address: company?.businessRegistration?.address || '',
      email: company?.businessRegistration?.email || '',
      mailOrderNumber: company?.businessRegistration?.mailOrderNumber || '',
    });
    {
      // 저장값 없거나 예전 기본값 15%면 19.5 (2026-11-30 대표 결정, b2cCommission.companyCommissionRate 와 같게)
      const rate = companyCommissionRate(company);
      setEditCommissionPercent(rateLabelPercent(rate));
    }
    setEditProfile(readPartnerProfileFromCompany(company));
    setEditAlimtalk(readAlimtalkEditForm(company?.alimtalk));
  };

  const handleSaveEdit = async (e?: React.FormEvent | React.MouseEvent) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    setSaveEditError('');

    try {
      if (savingEditRef.current && !savingEdit) {
        savingEditRef.current = false;
      }

      if (!editingPartner) {
        setSaveEditError('수정 대상이 없습니다. 창을 닫고 다시 열어 주세요.');
        return;
      }
      if (savingEditRef.current) {
        setSaveEditError('이미 저장 중입니다. 잠시만 기다려 주세요.');
        return;
      }
      if (companies.length > 0 && !companies.some((c) => c.id === editingPartner.companyId)) {
        setSaveEditError(
          `서버에 없는 업체예요(이 기기에만 남은 옛 기록: ${editingPartner.companyId}). 창을 닫고 목록에서 다시 열어 주세요.`
        );
        return;
      }
      if (!editName.trim() || !editRep.trim() || !editPhone.trim()) {
        setSaveEditError('모든 필수 항목을 입력해주십시오.');
        return;
      }

      const parkingErr = validatePartnerParkingLots(editProfile) || insurancePeriodError(editProfile);
      if (parkingErr) {
        setSaveEditError(parkingErr);
        return;
      }

      if (!isPlatformAdminUser(auth.currentUser)) {
        setSaveEditError(
          '본사 Firebase 세션이 없습니다. 로그아웃 후 본사 관리자 이메일과 비밀번호로 다시 로그인해 주세요.'
        );
        return;
      }

      // 업체 아이디는 고정 — 화면 칸을 잠갔고, 저장도 항상 원래 아이디로 한다 (2026-12-08)
      const nextId = editingPartner.companyId;
      if (!nextId) {
        setSaveEditError('아이디는 영문 소문자, 숫자, 밑줄만 쓸 수 있습니다.');
        return;
      }
      if (nextId !== editingPartner.companyId && companies.some((c) => c.id === nextId)) {
        setSaveEditError('이미 사용 중인 아이디입니다.');
        return;
      }

      savingEditRef.current = true;
      setSavingEdit(true);
      let targetId = editingPartner.companyId;
      if (nextId !== targetId) {
        try {
          await adminRenameCompany({ fromId: targetId, toId: nextId });
          targetId = nextId;
        } catch (err) {
          const detail = err instanceof Error ? err.message : String(err);
          setSaveEditError(`아이디 변경 실패: ${detail}`);
          savingEditRef.current = false;
          setSavingEdit(false);
          return;
        }
      }

      let profileToSave = editProfile;
      try {
        profileToSave = await resolveProfileParkingPhotos(targetId, editProfile);
        setEditProfile(profileToSave);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '주차장 사진 업로드 실패';
        setSaveEditError(msg);
        savingEditRef.current = false;
        setSavingEdit(false);
        return;
      }

      const existingCompany = companies.find((c) => c.id === editingPartner.companyId);
      const alimtalkPatch = buildAlimtalkSettingsPatch(
        editAlimtalk,
        existingCompany?.alimtalk
      );
      if (editAlimtalk.enabled) {
        if (!alimtalkPatch.channel?.plusFriendId) {
          setSaveEditError('알림톡을 켜려면 채널 ID(@…)를 입력하세요.');
          savingEditRef.current = false;
          setSavingEdit(false);
          return;
        }
        if (!alimtalkPatch.templates?.reserve?.code) {
          setSaveEditError(
            '알림톡을 켜려면 예약완료 템플릿 코드(영문·숫자만)를 입력하세요.'
          );
          savingEditRef.current = false;
          setSavingEdit(false);
          return;
        }
      }

      const commissionPct = Number(String(editCommissionPercent).trim().replace(/%/g, ''));
      if (!Number.isFinite(commissionPct) || commissionPct < 0 || commissionPct > 100) {
        setSaveEditError('B2C 수수료율은 0~100 사이 숫자로 입력하세요.');
        savingEditRef.current = false;
        setSavingEdit(false);
        return;
      }
      const commissionRate = Math.round(commissionPct * 1000) / 100000; // 15 → 0.15

      const bizDigits = editBiz.number.replace(/\D/g, '');
      if (bizDigits && bizDigits.length !== 10) {
        setSaveEditError('사업자등록번호는 숫자 10자리예요. (예: 123-45-67890)');
        savingEditRef.current = false;
        setSavingEdit(false);
        return;
      }
      const prevBiz = companies.find((c) => c.id === editingPartner.companyId)?.businessRegistration || {};
      const bizPatch = {
        ...prevBiz,
        number: bizDigits ? `${bizDigits.slice(0, 3)}-${bizDigits.slice(3, 5)}-${bizDigits.slice(5)}` : '',
        address: editBiz.address.trim().slice(0, 160),
        email: editBiz.email.trim().slice(0, 120),
        mailOrderNumber: editBiz.mailOrderNumber.trim().slice(0, 60),
        updatedAt: new Date().toISOString(),
      };

      const previousId = editingPartner.companyId;
      const updatedPartners = partners.map((p) => {
        if (p.companyId === previousId) {
          return {
            ...p,
            companyId: targetId,
            name: editName.trim(),
            representative: editRep.trim(),
            phone: editPhone.trim(),
            password: editPassword,
            settlementMemo: editMemo.trim(),
          };
        }
        return p;
      });
      onUpdatePartners(updatedPartners);
      writePartnersToStorage(updatedPartners, (k, v) => safeStorage.setItem(k, v));

      const updatedCompanies = companies.map((c) => {
        if (c.id === previousId) {
          const withBasics = {
            ...c,
            id: targetId,
            name: editName.trim(),
            phone: editPhone.trim(),
            representative: editRep.trim(),
            commissionRate,
            commissionMode: 'invoice' as const,
            alimtalk: alimtalkPatch,
            businessRegistration: { ...(c.businessRegistration || {}), ...bizPatch },
          };
          return applyPartnerProfileToCompany(withBasics, profileToSave);
        }
        if (c.parentCompanyId === previousId) return { ...c, parentCompanyId: targetId };
        return c;
      });
      onUpdateCompanies(updatedCompanies);
      safeStorage.setItem('companies', JSON.stringify(updatedCompanies));

      try {
        await adminUpsertCompany({
          companyId: targetId,
          patch: {
            name: editName.trim(),
            phone: editPhone.trim(),
            representative: editRep.trim(),
            password: editPassword,
            settlementMemo: editMemo.trim(),
            commissionRate,
            commissionMode: 'invoice',
            status: editingPartner.status || 'active',
            isOperatorPrimary: true,
            alimtalk: alimtalkPatch,
            businessRegistration: bizPatch,
            ...profileExtrasForFirestore(profileToSave),
          },
        });
      } catch (err) {
        console.warn('adminUpsertCompany for partner edit failed:', err);
        const detail = err instanceof Error ? err.message : String(err);
        setSaveEditError(`저장 실패: ${detail}`);
        savingEditRef.current = false;
        setSavingEdit(false);
        return;
      }

      savingEditRef.current = false;
      setSavingEdit(false);
      setEditingPartner(null);
      showFlash(
        previousId === targetId
          ? `[${editName}] 저장되었습니다.`
          : `[${editName}] 아이디가 ${targetId} 로 바뀌었습니다. 다음 로그인부터 새 아이디를 씁니다.`
      );
    } catch (err) {
      console.error('handleSaveEdit unexpected error:', err);
      reportError('error', err, '본사 업체 정보 저장');
      const detail = err instanceof Error ? err.message : String(err);
      setSaveEditError(`저장 중 오류: ${detail}`);
      savingEditRef.current = false;
      setSavingEdit(false);
    }
  };

  // Stats calculation for each partner company (Firestore reservations)
  const computeStats = (compId: string) => {
    if (!compId) return { todayCompleted: 0, monthlyCompleted: 0, monthlyRevenue: 0 };
    const ids = resolveOperatorCompanyIds(compId, companies);
    const idSet = new Set(ids.map((id) => id.toLowerCase()));
    const list = reservations.filter((r) => {
      const cid = (r.companyId || '').trim().toLowerCase();
      return cid && idSet.has(cid);
    });
    
    const todayStr = getKSTDateOnlyString();
    const thisMonthStr = getKSTMonthOnlyString();

    const todayCompleted = list.filter(r => {
      if (!r) return false;
      const isCompleted = r.status === 'completed_out' || r.status === 'completed_in';
      const isToday = r.departureDate === todayStr || r.arrivalDate === todayStr || (r.createdAt && r.createdAt.includes(todayStr));
      return isCompleted && isToday;
    }).length;

    const monthlyCompletedList = list.filter(r => {
      if (!r) return false;
      const isCompleted = r.status === 'completed_out' || r.status === 'completed_in';
      const isThisMonth = (r.departureDate && r.departureDate.startsWith(thisMonthStr)) || 
                          (r.arrivalDate && r.arrivalDate.startsWith(thisMonthStr)) || 
                          (r.createdAt && r.createdAt.includes(thisMonthStr));
      return isCompleted && isThisMonth;
    });

    const monthlyCompleted = monthlyCompletedList.length;
    const monthlyRevenue = monthlyCompletedList.reduce((sum, r) => {
      if (!r) return sum;
      return sum + (r.totalPrice || 0);
    }, 0);

    return {
      todayCompleted,
      monthlyCompleted,
      monthlyRevenue
    };
  };

  // Toggle active/suspended partner status
  const handleToggleStatus = (id: string) => {
    let nextStatus: 'active' | 'suspended' = 'active';
    const updated = partners.map(p => {
      if (p.companyId === id) {
        nextStatus = p.status === 'active' ? 'suspended' : 'active';
        return { ...p, status: nextStatus };
      }
      return p;
    });
    onUpdatePartners(updated);
    writePartnersToStorage(updated, (k, v) => safeStorage.setItem(k, v));

    void adminSetCompanyStatus({ companyId: id, status: nextStatus }).catch((err) => {
      console.warn('adminSetCompanyStatus failed:', err);
      alert(
        `상태 변경 저장에 실패했습니다.\n${err instanceof Error ? err.message : String(err)}`
      );
    });
  };

  // Create Partner Form States
  const [newId, setNewId] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newName, setNewName] = useState(() => peekRegisterPrefill()?.name || '');
  const [newRep, setNewRep] = useState(() => peekRegisterPrefill()?.representative || '');
  const [newPhone, setNewPhone] = useState(() => peekRegisterPrefill()?.phone || '');
  const [newMemo, setNewMemo] = useState(() => peekRegisterPrefill()?.memo || '');
  const [newProfile, setNewProfile] = useState<PartnerProfileInput>(() => {
    const p = peekRegisterPrefill();
    return p ? { ...p.profile, parkingLots: p.profile.parkingLots.map((l) => ({ ...l })) } : { ...DEFAULT_PARTNER_PROFILE };
  });

  const dropPrefill = () => {
    clearRegisterPrefill();
    setPrefill(null);
  };
  const [newParentId, setNewParentId] = useState('');
  const [recentOnboarding, setRecentOnboarding] = useState<{
    companyId: string;
    companyName: string;
  } | null>(null);

  const handleCreatePartner = async (e: React.FormEvent) => {
    e.preventDefault();
    if (registerKind === 'sub') {
      await handleCreateSubOperator(e);
      return;
    }

    if (!newId || !newPassword || !newName || !newRep || !newPhone) {
      alert('모든 필수 입력 단락 항목을 작성해주십시오.');
      return;
    }

    const cleanId = sanitizePartnerCompanyId(newId);
    if (!cleanId) {
      alert('유효하지 않은 고유 ID 형식입니다. 영문 소문자와 숫자 및 언더바(_)만 허용됩니다.');
      return;
    }

    if (partners.some(p => p.companyId === cleanId)) {
      alert('이미 등록된 동일한 업체 고유 ID 코드가 존재합니다. 다른 아이디로 변경해주십시오.');
      return;
    }

    const parkingErr = validatePartnerParkingLots(newProfile) || insurancePeriodError(newProfile);
    if (parkingErr) {
      alert(parkingErr);
      return;
    }

    let profileToSave = newProfile;
    try {
      profileToSave = await resolveProfileParkingPhotos(cleanId, newProfile);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '주차장 사진 업로드 실패';
      alert(msg);
      return;
    }

    const skeleton = createPartnerCompanySkeleton({
      companyId: cleanId,
      name: newName,
      phone: newPhone,
      representative: newRep,
    });
    const newCompanyRaw = applyPartnerProfileToCompany(
      { ...skeleton, isOperatorPrimary: true },
      profileToSave
    );
    const newCompanyBase =
      profileToSave.imageUrls.length > 0 || profileToSave.imageUrl.trim()
        ? newCompanyRaw
        : { ...newCompanyRaw, image_url: skeleton.image_url };
    // 입점 계약에서 온 값 — 등록 화면에 칸이 없는 사업자 정보·만나는 장소·서비스 기준표
    const fromContract = prefill?.extras;
    const newCompany: Company = fromContract
      ? {
          ...newCompanyBase,
          ...(fromContract.businessRegistration
            ? { businessRegistration: { ...fromContract.businessRegistration, updatedAt: new Date().toISOString() } }
            : {}),
          ...(fromContract.pickupLocation ? { pickupLocation: fromContract.pickupLocation } : {}),
          ...(fromContract.serviceStandard.items.length ? { serviceStandard: fromContract.serviceStandard } : {}),
        }
      : newCompanyBase;

    const newPartner = buildPartnerRecord({
      companyId: cleanId,
      password: newPassword,
      name: newName,
      representative: newRep,
      phone: newPhone,
      settlementMemo: newMemo,
    });

    try {
      await writeNewPartnerToFirestore(newCompany, newPartner);
    } catch (err) {
      console.warn('adminCreateCompany for brand-new tenant failed:', err);
      alert(
        `Firebase 업체 등록에 실패했습니다.\n${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }

    const nextList = appendPartnerToList(partners, newPartner);
    onUpdatePartners(nextList);
    writePartnersToStorage(nextList, (k, v) => safeStorage.setItem(k, v));

    const nextCompanies = mergeCompanyIntoList(companies || [], newCompany);
    onUpdateCompanies(nextCompanies);
    safeStorage.setItem('companies', JSON.stringify(nextCompanies));

    initPartnerLocalPartitions(cleanId, safeStorage);

    setRecentOnboarding({ companyId: cleanId, companyName: newName.trim() });
    if (prefill) {
      try {
        await markOnboardingApplied(prefill.onboardingId, cleanId, 'create', auth.currentUser?.email || 'hq');
      } catch (err) {
        console.warn('markOnboardingApplied failed:', err);
      }
      dropPrefill();
    }
    showFlash(`[${newName}] 등록 완료 · 아이디 ${cleanId} · 손님 화면 노출은 「상태」에서 켜 주세요`);

    // Reset fields
    setNewId('');
    setNewPassword('');
    setNewName('');
    setNewRep('');
    setNewPhone('');
    setNewMemo('');
    setNewProfile({ ...DEFAULT_PARTNER_PROFILE });
    setActiveTab('partners');
  };

  const handleCreateSubOperator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newId || !newName || !newRep || !newPhone || !newParentId) {
      alert('하위 업체 등록에 필요한 모든 항목(대표 업체 포함)을 작성해주십시오.');
      return;
    }

    const cleanId = sanitizePartnerCompanyId(newId);
    if (!cleanId) {
      alert('유효하지 않은 고유 ID 형식입니다.');
      return;
    }

    if (companies.some((c) => c.id === cleanId) || partners.some((p) => p.companyId === cleanId)) {
      alert('이미 사용 중인 업체 ID입니다.');
      return;
    }

    const parkingErr = validatePartnerParkingLots(newProfile) || insurancePeriodError(newProfile);
    if (parkingErr) {
      alert(parkingErr);
      return;
    }

    let profileToSave = newProfile;
    try {
      profileToSave = await resolveProfileParkingPhotos(cleanId, newProfile);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '주차장 사진 업로드 실패';
      alert(msg);
      return;
    }

    const parentCompany = companies.find((c) => c.id === newParentId);
    const skeleton = createSubOperatorSkeleton({
      companyId: cleanId,
      name: newName,
      phone: newPhone,
      representative: newRep,
      parentCompanyId: newParentId,
      airport: resolveCompanyAirportId(parentCompany),
    });
    const newCompanyRaw = applyPartnerProfileToCompany(skeleton, profileToSave);
    const newCompany =
      profileToSave.imageUrls.length > 0 || profileToSave.imageUrl.trim()
        ? newCompanyRaw
        : { ...newCompanyRaw, image_url: skeleton.image_url };

    try {
      await writeSubOperatorToFirestore(newCompany);
    } catch (err) {
      console.warn('adminCreateCompany sub-operator failed:', err);
      const detail = err instanceof Error ? err.message : String(err);
      alert(`Firebase 하위 업체 등록에 실패했습니다.\n\n${detail}`);
      return;
    }

    const nextCompanies = mergeCompanyIntoList(companies || [], newCompany);
    onUpdateCompanies(nextCompanies);
    safeStorage.setItem('companies', JSON.stringify(nextCompanies));

    initPartnerLocalPartitions(cleanId, safeStorage);

    showFlash(
      `[${newName}] 하위 등록 완료 · B2C만 노출 · B2B는 대표 ${newParentId}로 관리`
    );

    setNewId('');
    setNewName('');
    setNewRep('');
    setNewPhone('');
    setNewProfile({ ...DEFAULT_PARTNER_PROFILE });
    setActiveTab('partners');
  };

  const requestDeletePartner = (companyId: string, companyName: string) => {
    setPendingDelete({ companyId, companyName, kind: 'partner' });
  };

  const executeDeletePartner = async (companyId: string, companyName: string) => {
    const nextPartners = partners.filter((p) => p.companyId !== companyId);
    onUpdatePartners(nextPartners);
    writePartnersToStorage(nextPartners, (k, v) => safeStorage.setItem(k, v));

    const nextCompanies = companies.filter((c) => c.id !== companyId);
    onUpdateCompanies(nextCompanies);
    safeStorage.setItem('companies', JSON.stringify(nextCompanies));

    try {
      await deletePartnerFromFirestore(companyId);
    } catch (err: unknown) {
      console.warn('adminDeleteCompany failed:', err);
      alert(
        `Firebase 업체 삭제에 실패했습니다.\n${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return;
    }

    removePartnerLocalPartitions(companyId, safeStorage);
    showFlash(`[${companyName}] 업체가 삭제되었습니다.`);
  };

  const confirmPendingDelete = async () => {
    if (!pendingDelete || deletingPartner) return;
    setDeletingPartner(true);
    try {
      if (pendingDelete.kind === 'sub') {
        await executeDeleteSub(pendingDelete.companyId, pendingDelete.companyName);
      } else {
        await executeDeletePartner(pendingDelete.companyId, pendingDelete.companyName);
      }
      setPendingDelete(null);
    } finally {
      setDeletingPartner(false);
    }
  };

  return (
    <div className="space-y-4 text-zinc-100">
      {flashMsg ? (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/15 px-3 py-2.5 text-[13px] font-bold text-emerald-200">
          {flashMsg}
        </div>
      ) : null}
      {/* Tab select buttons */}
      <div className="flex bg-neutral-900/80 p-1.5 rounded-2xl border border-neutral-800 gap-1 select-none">
        <button
          type="button"
          onClick={() => setActiveTab('create')}
          className={`flex-1 py-2.5 text-[13px] font-black rounded-xl transition-all ${
            activeTab === 'create' ? 'bg-[#1C1C1E] text-zinc-50 shadow-xs border border-neutral-700' : 'text-zinc-500 hover:text-zinc-200'
          }`}
        >
          주차 업체 등록
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('partners')}
          className={`flex-1 py-2.5 text-[13px] font-black rounded-xl transition-all ${
            activeTab === 'partners' ? 'bg-[#1C1C1E] text-zinc-50 shadow-xs border border-neutral-700' : 'text-zinc-500 hover:text-zinc-200'
          }`}
        >
          업체 수정/삭제
        </button>
      </div>

      {activeTab === 'partners' && (
        <div className="space-y-3">
          {recentOnboarding && (
            <PartnerOnboardingChecklist
              companyId={recentOnboarding.companyId}
              companyName={recentOnboarding.companyName}
              variant="dark"
              defaultExpanded
              highlight
            />
          )}
          <div className="bg-[#1C1C1E] p-3.5 rounded-2xl border border-neutral-800 flex items-center justify-between text-left">
            <div>
              <h4 className="text-[13px] font-black text-zinc-100">주차 대행 업체 수정·삭제</h4>
              <p className="text-[13px] text-zinc-500 mt-0.5">
                예약·입출고를 다루는 업체만 관리합니다. ↑↓로 순서를 바꾸면 위쪽 업체 선택에도 반영됩니다.
              </p>
            </div>
            <span className="text-[12px] bg-rose-500/15 text-rose-300 px-2.5 py-1 rounded-xl font-bold font-mono shrink-0 border border-rose-500/20">
              총 {primaryPartners.length} 대표 · {subCompanies.length} 하위
            </span>
          </div>

          <div className="border border-neutral-800 bg-[#1C1C1E] rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-neutral-900/80 border-b border-neutral-800 text-[13px] text-zinc-500 font-extrabold tracking-wider">
                    <th className="py-2.5 px-2 text-center w-12">순서</th>
                    <th className="py-2.5 px-3">가맹 대행사 정보</th>
                    <th className="py-2.5 px-2 text-center">상태</th>
                    <th className="py-2.5 px-2 text-center">통계</th>
                    <th className="py-2.5 px-3 text-right">업체 제어</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-800">
                  {primaryPartners.map((p, partnerIndex) => {
                    const stats = computeStats(p.companyId);
                    const isSuspended = p.status === 'suspended';
                    const company = companies.find((c) => c.id === p.companyId);
                    const isPrimary = company?.isOperatorPrimary || !company?.parentCompanyId;
                    const orderBusy = reorderingId === p.companyId;
                    return (
                      <tr key={p.companyId} className={`hover:bg-neutral-900/70 transition-all text-[13px] ${isSuspended ? 'bg-neutral-950/50 text-zinc-500' : 'text-zinc-300'}`}>
                        <td className="py-3 px-2 align-middle text-center">
                          <div className="inline-flex flex-col gap-0.5">
                            <button
                              type="button"
                              disabled={orderBusy || partnerIndex === 0 || Boolean(reorderingId)}
                              onClick={() => void movePrimaryPartner(p.companyId, -1)}
                              className="rounded-md border border-neutral-700 bg-neutral-900 p-1 text-zinc-300 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-30"
                              title="위로"
                            >
                              <ChevronUp size={12} />
                            </button>
                            <button
                              type="button"
                              disabled={
                                orderBusy ||
                                partnerIndex === primaryPartners.length - 1 ||
                                Boolean(reorderingId)
                              }
                              onClick={() => void movePrimaryPartner(p.companyId, 1)}
                              className="rounded-md border border-neutral-700 bg-neutral-900 p-1 text-zinc-300 hover:border-amber-500/40 hover:text-amber-300 disabled:opacity-30"
                              title="아래로"
                            >
                              <ChevronDown size={12} />
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-left">
                          <div className="font-bold text-zinc-100 flex items-center gap-1.5 flex-wrap">
                            <span>{p.name}</span>
                            <span className="text-[13px] font-mono text-amber-400 bg-amber-500/10 px-1 py-0.2 rounded font-black uppercase">
                              {p.companyId}
                            </span>
                            {isPrimary && (
                              <span className="text-[12px] bg-amber-500/20 text-amber-300 px-1.5 py-0.5 rounded font-black">
                                대표
                              </span>
                            )}
                            {(() => {
                              // 업체가 「에어픽 사이트 예약만 막기」를 켰거나 앞으로 막아 둔 날이 있으면 본사에 보이게
                              const co = companies.find((c) => c.id === p.companyId);
                              if (!co) return null;
                              const today = getKSTDateOnlyString();
                              const upcoming = [
                                ...(co.airpickBlockedDatesIndoor ?? []),
                                ...(co.airpickBlockedDatesOutdoor ?? []),
                              ].filter((d) => d >= today);
                              if (co.airpickClosed !== true && upcoming.length === 0) return null;
                              return (
                                <span className="text-[12px] bg-red-500/15 text-red-300 px-1.5 py-0.5 rounded font-black">
                                  {co.airpickClosed === true
                                    ? '에어픽 마감 중'
                                    : `에어픽만 막은 날 ${new Set(upcoming).size}일`}
                                </span>
                              );
                            })()}
                            {(() => {
                              // 접수 표 — 업체 홈·에어픽을 실내·야외 따로 막은 칸
                              const co = companies.find((c) => c.id === p.companyId);
                              if (!co) return null;
                              const cells = [
                                co.homepageClosedIndoor === true ? '홈 실내' : '',
                                co.homepageClosedOutdoor === true ? '홈 야외' : '',
                                co.airpickClosedIndoor === true ? '에어픽 실내' : '',
                                co.airpickClosedOutdoor === true ? '에어픽 야외' : '',
                              ].filter(Boolean);
                              if (cells.length === 0) return null;
                              return (
                                <span className="text-[12px] bg-red-500/15 text-red-300 px-1.5 py-0.5 rounded font-black">
                                  {cells.join('·')} 마감
                                </span>
                              );
                            })()}
                          </div>
                          <div className="text-[13px] text-zinc-500 font-medium mt-0.5">
                            대표: {p.representative} • {p.phone}
                          </div>
                          <div className="text-[13px] bg-neutral-900 border border-neutral-800 p-1 rounded-lg mt-1 text-zinc-500 font-mono inline-block">
                            정산: {memoOf(p)}
                          </div>
                        </td>
                        <td className="py-3 px-2 align-middle text-center">
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(p.companyId)}
                            className={`px-2.5 py-1.5 text-[12px] font-extrabold rounded-lg inline-flex items-center gap-1 border transition-all ${
                              isSuspended
                                ? 'bg-rose-500/15 border-rose-500/30 text-rose-300 hover:bg-rose-500/25'
                                : 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/25'
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${isSuspended ? 'bg-rose-500' : 'bg-emerald-500'}`} />
                            {isSuspended ? '정지' : '활성'}
                          </button>
                        </td>
                        <td className="py-3 px-2 align-middle text-center font-mono whitespace-nowrap">
                          <div className="text-[13px] text-zinc-200 font-black">금일 {stats.todayCompleted}건</div>
                          <div className="text-[13px] text-zinc-500 font-bold mt-0.5">월간 {stats.monthlyCompleted}건</div>
                        </td>
                        <td className="py-3 px-3 align-middle text-right whitespace-nowrap">
                          <a
                            href={partnerHomepageAdminUrl(p.companyId)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={homepageAdminLinkCls}
                            title="홈페이지 문구·영상 관리 (새 탭)"
                          >
                            <Globe size={11} />
                            홈 관리
                          </a>
                          <button
                            type="button"
                            onClick={() => handleStartEdit(p)}
                            className="px-2 py-1.5 bg-neutral-900 border border-neutral-700 text-zinc-300 hover:bg-amber-500/10 hover:text-amber-300 hover:border-amber-500/40 rounded-lg text-[12px] font-black tracking-tight inline-flex items-center gap-1 transition-all mr-1.5"
                          >
                            <Edit size={11} />
                            수정
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDeletePartner(p.companyId, p.name)}
                            className="px-2 py-1.5 bg-rose-500/10 border border-rose-500/30 text-rose-300 hover:bg-rose-500 hover:text-white rounded-lg text-[12px] font-black tracking-tight inline-flex items-center gap-1 transition-all"
                          >
                            <Trash2 size={11} />
                            삭제
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {subCompanies.map((c) => {
                    const stats = computeStats(c.id);
                    const parent = companies.find((x) => x.id === c.parentCompanyId);
                    return (
                      <tr key={`sub-${c.id}`} className="hover:bg-neutral-900/70 transition-all text-[13px] text-zinc-400 bg-neutral-950/40">
                        <td className="py-3 px-2 align-middle text-center text-[13px] text-zinc-600 font-bold">
                          —
                        </td>
                        <td className="py-3 px-3 text-left">
                          <div className="font-bold text-zinc-200 flex items-center gap-1.5 flex-wrap">
                            <span>{c.name}</span>
                            <span className="text-[13px] font-mono text-violet-300 bg-violet-500/15 px-1 py-0.2 rounded font-black uppercase">
                              {c.id}
                            </span>
                            <span className="text-[12px] bg-violet-500/20 text-violet-300 px-1.5 py-0.5 rounded font-black">
                              하위 → {parent?.name || c.parentCompanyId}
                            </span>
                          </div>
                          <div className="text-[13px] text-zinc-500 font-medium mt-0.5">
                            대표: {c.representative || '-'} • {c.phone || '-'}
                          </div>
                        </td>
                        <td className="py-3 px-2 align-middle text-center">
                          <div className="flex flex-col items-center gap-1">
                            <span className="text-[13px] text-zinc-500 font-bold">하위 브랜드</span>
                            {c.partnerHomepage?.config && (
                              <span
                                className={`rounded-full border px-1.5 py-0.5 text-[12px] font-black ${
                                  c.partnerHomepage.enabled
                                    ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                                    : 'border-zinc-700 bg-zinc-800 text-zinc-500'
                                }`}
                              >
                                홈 {c.partnerHomepage.enabled ? '공개' : '중지'}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-2 align-middle text-center font-mono whitespace-nowrap">
                          <div className="text-[13px] text-zinc-200 font-black">금일 {stats.todayCompleted}건</div>
                          <div className="text-[13px] text-zinc-500 font-bold mt-0.5">월간 {stats.monthlyCompleted}건</div>
                        </td>
                        <td className="py-3 px-3 align-middle text-right whitespace-nowrap">
                          <a
                            href={partnerHomepageAdminUrl(c.id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={homepageAdminLinkCls}
                            title="홈페이지 문구·영상 관리 (새 탭)"
                          >
                            <Globe size={11} />
                            홈 관리
                          </a>
                          <button
                            type="button"
                            onClick={() => handleStartEditSub(c)}
                            className="px-2 py-1.5 bg-neutral-900 border border-neutral-700 text-zinc-300 hover:bg-amber-500/10 hover:text-amber-300 hover:border-amber-500/40 rounded-lg text-[12px] font-black tracking-tight inline-flex items-center gap-1 transition-all mr-1.5"
                          >
                            <Edit size={11} />
                            수정
                          </button>
                          <button
                            type="button"
                            onClick={() => requestDeleteSub(c.id, c.name)}
                            className="px-2 py-1.5 bg-rose-500/10 border border-rose-500/30 text-rose-300 hover:bg-rose-500 hover:text-white rounded-lg text-[12px] font-black tracking-tight inline-flex items-center gap-1 transition-all"
                          >
                            <Trash2 size={11} />
                            삭제
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {pendingDelete &&
            createPortal(
              <div className="fixed inset-0 z-[99999]" role="dialog" aria-modal="true" aria-labelledby="partner-delete-title">
                <div
                  className="absolute inset-0 bg-slate-950/75 backdrop-blur-xs"
                  onClick={() => {
                    if (!deletingPartner) setPendingDelete(null);
                  }}
                />
                <div className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none">
                  <div className="pointer-events-auto w-full max-w-sm rounded-2xl border border-rose-500/30 bg-[#17171A] shadow-xl overflow-hidden">
                    <div className="px-5 pt-5 pb-3 border-b border-neutral-800 bg-[#1C1C1E]">
                      <h4 id="partner-delete-title" className="text-[15px] font-black text-rose-300">
                        정말 삭제할까요?
                      </h4>
                      <p className="text-[13px] text-zinc-400 mt-1.5 leading-relaxed font-semibold">
                        [{pendingDelete.companyName}]{' '}
                        <span className="font-mono text-amber-400/90">{pendingDelete.companyId}</span>
                        {pendingDelete.kind === 'sub'
                          ? ' 하위 업체를 삭제합니다. B2C 노출과 Firestore 문서가 제거됩니다.'
                          : ' 제휴업체를 완전히 삭제합니다. 계정·설정은 복구할 수 없습니다.'}
                      </p>
                    </div>
                    <div className="px-5 py-4 flex gap-2 justify-end">
                      <button
                        type="button"
                        disabled={deletingPartner}
                        onClick={() => setPendingDelete(null)}
                        className="px-3.5 py-2 rounded-xl border border-neutral-700 bg-neutral-900 text-zinc-200 text-[13px] font-black hover:bg-neutral-800 disabled:opacity-50"
                      >
                        취소
                      </button>
                      <button
                        type="button"
                        disabled={deletingPartner}
                        onClick={() => void confirmPendingDelete()}
                        className="px-3.5 py-2 rounded-xl border border-rose-500/40 bg-rose-500 text-white text-[13px] font-black hover:bg-rose-400 disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        <Trash2 size={12} />
                        {deletingPartner ? '삭제 중…' : '삭제 확인'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>,
              document.body
            )}

          {/* Edit Partner — body portal + 높은 z-index (네이버지도/부모 transform 클릭 가로채기 방지) */}
          {editingPartner &&
            createPortal(
              <div className="fixed inset-0 z-[99999]" role="dialog" aria-modal="true">
                <div
                  className="absolute inset-0 bg-slate-950/70 backdrop-blur-xs"
                  onClick={() => {
                    if (!savingEdit) setEditingPartner(null);
                  }}
                />
                <div className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none">
                  <div
                    className="pointer-events-auto bg-[#17171A] w-full max-w-lg rounded-2xl shadow-xl border border-neutral-800 flex flex-col text-[13px] text-left overflow-hidden"
                    style={{ height: 'min(90dvh, 900px)', maxHeight: '90vh' }}
                  >
                    <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-neutral-800 shrink-0 bg-[#1C1C1E]">
                      <div>
                        <h4 className="text-[15px] font-black text-zinc-100">제휴 가맹점 정보 수정</h4>
                        <p className="text-[13px] text-zinc-500 mt-0.5">
                          이름, 비밀번호 등을 바꿀 수 있습니다. (아이디는 고정)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditingPartner(null)}
                        className="p-1.5 text-zinc-500 hover:bg-neutral-800 hover:text-zinc-200 rounded-full"
                      >
                        <X size={16} />
                      </button>
                    </div>

                    <div className="px-5 py-3 space-y-3 overflow-y-auto flex-1 min-h-0 overscroll-contain">
                      <div>
                        <label className="text-[13px] text-zinc-400 block mb-1 font-bold">로그인 아이디</label>
                        <input
                          type="text"
                          value={editId}
                          readOnly
                          disabled
                          className="w-full px-3 py-2 border border-neutral-800 bg-neutral-950 text-zinc-400 rounded-xl font-mono font-semibold cursor-not-allowed"
                          autoCapitalize="none"
                          autoCorrect="off"
                          spellCheck={false}
                        />
                        <p className="mt-1 text-[13px] text-zinc-500 font-semibold">
                          업체 아이디는 바꿀 수 없어요. 도메인·시트·알림톡·예약 링크가 이 아이디에 묶여 있어요.
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">가맹사 법인명 (상호명) *</label>
                          <input
                            type="text"
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-bold"
                          />
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">대표자 성함 *</label>
                          <input
                            type="text"
                            value={editRep}
                            onChange={(e) => setEditRep(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-semibold"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">업체 대표 연락처 *</label>
                          <input
                            type="text"
                            value={editPhone}
                            onChange={(e) => setEditPhone(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono font-semibold"
                          />
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">로그인 비밀번호</label>
                          <input
                            type="text"
                            value={editPassword}
                            onChange={(e) => setEditPassword(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono font-semibold"
                            placeholder="새 비밀번호"
                          />
                          <p className="mt-1 text-[13px] text-zinc-500 font-semibold">비워 두면 지금 비밀번호를 유지합니다.</p>
                        </div>
                      </div>

                      <div className="rounded-xl border border-neutral-800 bg-neutral-900/40 p-3 space-y-2">
                        <p className="text-[13px] font-black text-zinc-300">사업자 정보 (예약 창에 손님에게 보임)</p>
                        <p className="text-[13px] text-zinc-500 font-semibold leading-relaxed">
                          중개자는 예약 전에 업체 신원정보를 보여 줘야 해요(전자상거래법 제20조). 비어 있으면 예약 창에 안 나와요.
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={bizReading}
                            onClick={() => editingPartner && void handleRereadBusiness(editingPartner.companyId)}
                            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[13px] font-bold text-amber-200 disabled:opacity-50"
                          >
                            사업자등록증에서 읽어 오기
                          </button>
                          <button
                            type="button"
                            disabled={bizReading}
                            onClick={() => void handleRereadBusiness()}
                            className="rounded-lg border border-neutral-700 px-3 py-1.5 text-[13px] font-bold text-zinc-300 disabled:opacity-50"
                          >
                            입점 업체 전체 읽기
                          </button>
                        </div>
                        {bizReadMsg ? (
                          <p className="whitespace-pre-line text-[13px] font-semibold text-zinc-400">{bizReadMsg}</p>
                        ) : null}
                        <p className="text-[12px] text-zinc-600 font-semibold">
                          빈 칸만 채워요. 상호·대표는 손님 예약 창에 그대로 쓰여요. 이메일·통신판매업 신고번호는 사업자등록증에 없어서 직접 넣어 주세요.
                        </p>
                        <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">사업자등록번호</label>
                          <input
                            type="text"
                            value={editBiz.number}
                            onChange={(e) => setEditBiz((b) => ({ ...b, number: e.target.value }))}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono font-semibold"
                            placeholder="123-45-67890"
                          />
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">통신판매업 신고번호</label>
                          <input
                            type="text"
                            value={editBiz.mailOrderNumber}
                            onChange={(e) => setEditBiz((b) => ({ ...b, mailOrderNumber: e.target.value }))}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-semibold"
                            placeholder="없으면 「해당 없음」"
                          />
                        </div>
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">사업장 주소</label>
                          <input
                            type="text"
                            value={editBiz.address}
                            onChange={(e) => setEditBiz((b) => ({ ...b, address: e.target.value }))}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-semibold"
                            placeholder="사업자등록증 소재지"
                          />
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">이메일</label>
                          <input
                            type="text"
                            value={editBiz.email}
                            onChange={(e) => setEditBiz((b) => ({ ...b, email: e.target.value }))}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-semibold"
                            placeholder="업체 이메일"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">
                            B2C 수수료율 (%) · 부가세 별도
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={editCommissionPercent}
                            onChange={(e) => setEditCommissionPercent(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono font-semibold"
                            placeholder="19.5"
                          />
                          <p className="mt-1 text-[13px] text-zinc-500 font-semibold leading-relaxed">
                            에어픽 앱 예약 중 온라인 결제 건에 적용 (부가세 포함, 입점 차수: 1차 19.5 · 2차 21 · 3차 23). 현장 결제는 건당 5,000원(부가세 별도). 홈·현장 예약은 0%.
                          </p>
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">
                            정산 방식 및 계약 조건 메모
                          </label>
                          <textarea
                            value={editMemo}
                            onChange={(e) => setEditMemo(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl h-20 focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-sans font-medium"
                          />
                        </div>
                      </div>

                      <div className="rounded-xl border border-neutral-800 bg-neutral-950/50 p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-[13px] font-black text-zinc-200">
                              업체 채널 알림톡 (홈·현장)
                            </p>
                            <p className="text-[13px] text-zinc-500 font-semibold mt-0.5 leading-relaxed">
                              에어픽 B2C는 업체와 무관하게 @airpickup으로 항상 발송됩니다. 여기는
                              홈페이지·현장용 업체 채널 연결입니다.
                            </p>
                          </div>
                          <label className="inline-flex items-center gap-1.5 text-[13px] font-black text-zinc-300 shrink-0">
                            <input
                              type="checkbox"
                              checked={editAlimtalk.enabled}
                              onChange={(e) =>
                                setEditAlimtalk((prev) => ({
                                  ...prev,
                                  enabled: e.target.checked,
                                }))
                              }
                              className="rounded border-neutral-600"
                            />
                            사용
                          </label>
                        </div>
                        <label className="block space-y-1">
                          <span className="text-[13px] font-black text-zinc-500 uppercase">
                            채널 ID
                          </span>
                          <input
                            type="text"
                            value={editAlimtalk.plusFriendId}
                            onChange={(e) =>
                              setEditAlimtalk((prev) => ({
                                ...prev,
                                plusFriendId: e.target.value,
                              }))
                            }
                            placeholder="예: @업체채널ID (업체마다 다름)"
                            disabled={!editAlimtalk.enabled}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl font-mono text-[13px] disabled:opacity-40"
                          />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="block space-y-1">
                            <span className="text-[13px] font-black text-zinc-500 uppercase">
                              예약완료 코드
                            </span>
                            <input
                              type="text"
                              value={editAlimtalk.reserveCode}
                              onChange={(e) =>
                                setEditAlimtalk((prev) => ({
                                  ...prev,
                                  reserveCode: e.target.value,
                                }))
                              }
                              placeholder="예: 업체 템플릿 코드"
                              disabled={!editAlimtalk.enabled}
                              className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl font-mono text-[13px] disabled:opacity-40"
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[13px] font-black text-zinc-500 uppercase">
                              버튼명
                            </span>
                            <input
                              type="text"
                              value={editAlimtalk.reserveButtonName}
                              onChange={(e) =>
                                setEditAlimtalk((prev) => ({
                                  ...prev,
                                  reserveButtonName: e.target.value,
                                }))
                              }
                              placeholder="접수증보기"
                              disabled={!editAlimtalk.enabled}
                              className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl text-[13px] font-semibold disabled:opacity-40"
                            />
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-3 text-[13px] font-bold text-zinc-400">
                          <label className="inline-flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={editAlimtalk.sourceHomepage}
                              onChange={(e) =>
                                setEditAlimtalk((prev) => ({
                                  ...prev,
                                  sourceHomepage: e.target.checked,
                                }))
                              }
                              disabled={!editAlimtalk.enabled}
                            />
                            홈페이지 예약
                          </label>
                          <label className="inline-flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              checked={editAlimtalk.sourceB2b}
                              onChange={(e) =>
                                setEditAlimtalk((prev) => ({
                                  ...prev,
                                  sourceB2b: e.target.checked,
                                }))
                              }
                              disabled={!editAlimtalk.enabled}
                            />
                            현장·B2B 접수
                          </label>
                        </div>
                      </div>

                      <PartnerProfileFormFields
                        profile={editProfile}
                        onChange={setEditProfile}
                        companyId={editingPartner.companyId}
                        variant="dark"
                      />
                      <p className="text-[12px] text-amber-300/90 font-bold bg-amber-500/10 border border-amber-500/20 rounded-lg px-2.5 py-1.5">
                        보험·주소·핀·T1/T2 거리·사진은 companies에 저장되며 B2C MY가 읽습니다. 가맹점은 확인만 가능합니다.
                      </p>
                    </div>

                    <div className="shrink-0 flex flex-col gap-2 px-5 py-3 border-t border-neutral-800 bg-[#1C1C1E]">
                      {saveEditError ? (
                        <p className="text-[13px] font-bold text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl px-3 py-2 whitespace-pre-wrap">
                          {saveEditError}
                        </p>
                      ) : null}
                      <button
                        type="button"
                        disabled={savingEdit}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleSaveEdit(e);
                        }}
                        className="w-full py-3.5 bg-amber-500 text-black rounded-xl font-black hover:bg-amber-400 transition-all disabled:opacity-50 text-[15px]"
                      >
                        {savingEdit ? '저장 중…' : '변경 내용 저장'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          savingEditRef.current = false;
                          setSavingEdit(false);
                          setEditingPartner(null);
                        }}
                        disabled={savingEdit}
                        className="w-full py-2.5 bg-neutral-800 hover:bg-neutral-700 text-zinc-300 font-black rounded-xl transition-all disabled:opacity-50"
                      >
                        취소
                      </button>
                    </div>
                  </div>
                </div>
              </div>,
              document.body
            )}

          {/* Sub-operator edit modal */}
          {editingSubCompany &&
            createPortal(
              <div className="fixed inset-0 z-[99999]" role="dialog" aria-modal="true">
                <div
                  className="absolute inset-0 bg-slate-950/70 backdrop-blur-xs"
                  onClick={() => setEditingSubCompany(null)}
                />
                <div className="absolute inset-0 flex items-center justify-center p-4 pointer-events-none">
                  <div
                    className="pointer-events-auto bg-[#17171A] w-full max-w-lg rounded-2xl shadow-xl border border-neutral-800 flex flex-col text-[13px] text-left overflow-hidden"
                    style={{ height: 'min(90dvh, 900px)', maxHeight: '90vh' }}
                  >
                    <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-neutral-800 shrink-0 bg-[#1C1C1E]">
                      <div>
                        <h4 className="text-[15px] font-black text-zinc-100">하위 업체 정보 수정</h4>
                        <p className="text-[13px] text-zinc-500 mt-0.5">
                          ID: <span className="font-mono font-bold text-violet-300">{editingSubCompany.id}</span>
                          {' · '}
                          대표: {editingSubCompany.parentCompanyId}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setEditingSubCompany(null)}
                        className="p-1.5 text-zinc-500 hover:bg-neutral-800 hover:text-zinc-200 rounded-full"
                      >
                        <X size={16} />
                      </button>
                    </div>
                    <div className="px-5 py-3 space-y-3 overflow-y-auto flex-1 min-h-0">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">가맹사 법인명 (상호명) *</label>
                          <input
                            type="text"
                            value={editSubName}
                            onChange={(e) => setEditSubName(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-violet-500/40 font-bold"
                          />
                        </div>
                        <div>
                          <label className="text-[13px] text-zinc-400 block mb-1 font-bold">대표자 성함 *</label>
                          <input
                            type="text"
                            value={editSubRep}
                            onChange={(e) => setEditSubRep(e.target.value)}
                            className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-violet-500/40 font-semibold"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-[13px] text-zinc-400 block mb-1 font-bold">업체 대표 연락처 *</label>
                        <input
                          type="text"
                          value={editSubPhone}
                          onChange={(e) => setEditSubPhone(e.target.value)}
                          className="w-full px-3 py-2 border border-neutral-700 bg-[#1C1C1E] text-zinc-100 rounded-xl focus:outline-none focus:ring-1 focus:ring-violet-500/40 font-mono font-semibold"
                          placeholder="예: 010-1234-5678"
                        />
                        <p className="text-[13px] text-zinc-500 mt-1">
                          B2C·홈페이지에 노출되는 예약 전화번호입니다.
                        </p>
                      </div>
                      <PartnerProfileFormFields
                        profile={editSubProfile}
                        onChange={setEditSubProfile}
                        companyId={editingSubCompany.id}
                        variant="dark"
                      />
                    </div>
                    <div className="shrink-0 flex gap-2 px-5 py-3 border-t border-neutral-800 bg-[#1C1C1E]">
                      <button
                        type="button"
                        onClick={() => setEditingSubCompany(null)}
                        className="flex-1 py-3 bg-neutral-800 hover:bg-neutral-700 text-zinc-300 font-black rounded-xl"
                      >
                        취소
                      </button>
                      <button
                        type="button"
                        onClick={(e) => void handleSaveSubEdit(e as unknown as React.FormEvent)}
                        className="flex-1 py-3 bg-violet-600 text-white rounded-xl font-black hover:bg-violet-700"
                      >
                        저장
                      </button>
                    </div>
                  </div>
                </div>
              </div>,
              document.body
            )}
        </div>
      )}

      {activeTab === 'create' && (
        <form onSubmit={handleCreatePartner} className="space-y-3 bg-[#1C1C1E] p-4 rounded-2xl border border-neutral-800 text-[13px] text-left">
          <div className="border-b border-neutral-800 pb-2 mb-2">
            <h4 className="text-[13px] font-black text-zinc-100">신규 제휴 가맹점 입점 승인</h4>
            <p className="text-[13px] text-zinc-500">대표 업체는 B2B 로그인·통합 관리, 하위 업체는 B2C 전용입니다.</p>
          </div>

          {prefill && registerKind === 'primary' ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 space-y-1">
              <p className="text-[13px] font-black text-amber-200">
                입점 계약 {prefill.onboardingId}에서 채웠어요
              </p>
              <p className="text-[13px] text-amber-100/80 leading-relaxed">
                업체 아이디·비밀번호를 정하고, 주차장 핀·사진·서류만 확인해 주세요. 사업자 정보·만나는 장소·서비스
                기준표도 같이 저장돼요. 손님 화면에는 「상태」에서 노출을 켜야 보여요.
              </p>
              <button
                type="button"
                onClick={() => {
                  dropPrefill();
                  setNewName('');
                  setNewRep('');
                  setNewPhone('');
                  setNewMemo('');
                  setNewProfile({ ...DEFAULT_PARTNER_PROFILE });
                }}
                className="text-[13px] font-bold text-amber-300/80 underline underline-offset-2"
              >
                채운 값 지우기
              </button>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-2 p-1 bg-neutral-900 rounded-xl border border-neutral-800">
            <button
              type="button"
              onClick={() => setRegisterKind('primary')}
              className={`py-2 rounded-lg text-[13px] font-black transition-all ${
                registerKind === 'primary' ? 'bg-[#141416] text-zinc-50 shadow-xs border border-neutral-700' : 'text-zinc-500'
              }`}
            >
              대표 업체 (B2B 로그인)
            </button>
            <button
              type="button"
              onClick={() => {
                if (!canRegisterSub) {
                  alert('하위 업체를 등록하려면 먼저 「대표 업체」를 등록해 주세요.');
                  return;
                }
                setRegisterKind('sub');
              }}
              disabled={!canRegisterSub}
              className={`py-2 rounded-lg text-[13px] font-black transition-all ${
                registerKind === 'sub'
                  ? 'bg-[#141416] text-violet-200 shadow-xs border border-violet-500/30'
                  : canRegisterSub
                    ? 'text-zinc-500'
                    : 'text-zinc-600 cursor-not-allowed'
              }`}
            >
              하위 업체 (B2C만)
            </button>
          </div>

          {registerKind === 'sub' && (
            <div>
              <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">소속 대표 업체 *</label>
              {!canRegisterSub ? (
                <p className="text-[13px] text-rose-400 font-bold py-2">
                  등록된 대표 업체가 없습니다. 먼저 「대표 업체 (B2B 로그인)」 탭에서 대표를 등록하세요.
                </p>
              ) : (
                <select
                  required
                  value={newParentId}
                  onChange={(e) => setNewParentId(e.target.value)}
                  className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl focus:outline-none focus:ring-1 focus:ring-violet-500/50 font-bold text-zinc-100"
                >
                  <option value="">대표 업체 선택</option>
                  {primaryCandidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.id})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">
                {registerKind === 'sub' ? 'B2C 노출용 ID (로그인 없음) *' : '가맹점 고유 식별 코드 (companyId) *'}
              </label>
              <input
                type="text"
                required
                value={newId}
                onChange={e => setNewId(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono font-bold text-zinc-100 placeholder:text-zinc-600"
                placeholder="예: flight24"
              />
            </div>
            {registerKind === 'primary' && (
            <div>
              <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">임시 로그인 비밀번호 *</label>
              <input
                type="password"
                required={registerKind === 'primary'}
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono text-zinc-100 placeholder:text-zinc-600"
                placeholder="비밀번호 설정"
              />
            </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">가맹사 법인명 (상호명) *</label>
              <input
                type="text"
                required
                value={newName}
                onChange={e => setNewName(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-bold text-zinc-100 placeholder:text-zinc-600"
                placeholder="예: 스타 발렛 파킹"
              />
            </div>
            <div>
              <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">대표자 성함 *</label>
              <input
                type="text"
                required
                value={newRep}
                onChange={e => setNewRep(e.target.value)}
                className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 text-zinc-100 placeholder:text-zinc-600"
                placeholder="예: 최규동 대표"
              />
            </div>
          </div>

          <div>
            <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">업체 대표 연락처 *</label>
            <input
              type="text"
              required
              value={newPhone}
              onChange={e => setNewPhone(e.target.value)}
              className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-mono text-zinc-100 placeholder:text-zinc-600"
              placeholder="예: 010-1234-5678"
            />
          </div>

          <div>
            <label className="text-[13px] text-zinc-300 block mb-1 font-extrabold">
              {registerKind === 'primary' ? '정산 방식 및 계약 조건 메모' : '메모 (선택)'}
            </label>
            <textarea
              value={newMemo}
              onChange={e => setNewMemo(e.target.value)}
              className="w-full px-3 py-2 border border-neutral-700 bg-[#141416] rounded-xl h-16 focus:outline-none focus:ring-1 focus:ring-amber-500/40 font-sans text-zinc-100 placeholder:text-zinc-600"
              placeholder={registerKind === 'primary' ? '예: 대행 수수료율 15%...' : '하위 업체 메모'}
            />
          </div>

          <PartnerProfileFormFields
            profile={newProfile}
            onChange={setNewProfile}
            companyId={newId}
            variant="dark"
          />

          <button
            type="submit"
            disabled={registerKind === 'sub' && !canRegisterSub}
            className={`w-full py-2.5 rounded-xl font-black text-[13px] transition-all flex items-center justify-center gap-1 shadow-xs disabled:opacity-40 disabled:cursor-not-allowed ${
              registerKind === 'sub'
                ? 'bg-violet-600 hover:bg-violet-500 text-white'
                : 'bg-amber-500 hover:bg-amber-400 text-black'
            }`}
          >
            <PlusCircle size={14} />
            {registerKind === 'sub' ? '하위 업체 등록' : '신규 대표 업체 입점 승인'}
          </button>

          {registerKind === 'primary' && (
            <PartnerOnboardingChecklist
              companyId={newId.trim().toLowerCase()}
              companyName={newName.trim() || undefined}
              variant="dark"
            />
          )}
          {registerKind === 'primary' && (
            <p className="text-[13px] text-zinc-500 text-center">
              온보딩 체크리스트는 등록 필수가 아닙니다. (운영 메모용)
            </p>
          )}
        </form>
      )}
    </div>
  );
}
