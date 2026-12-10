import React, { useCallback, useState } from 'react';
import { Reservation, AppView, CompanyInfo, Company, PartnerCompany } from '../types';
import StatisticsView from './StatisticsView';
import PartnerReviewsView from './PartnerReviewsView';
import CancelledListView from './CancelledListView';
import MasterSettingsView from './MasterSettingsView';
import DispatchBoardView from './DispatchBoardView';
import ReservationLedgerView from './ReservationLedgerView';
import HqParkingPartnersView from './HqParkingPartnersView';
import HqReviewsView from './HqReviewsView';
import HqCustomersView from './HqCustomersView';
import AffiliateAdminView from './AffiliateAdminView';
import HqPartnerApplicationsView from './HqPartnerApplicationsView';
import OpsScoreView from './OpsScoreView';
import { isAirpickHeadquarters } from '../constants/platform';

interface AdminModeProps {
  currentView: AppView;
  setCurrentView: (view: AppView) => void;
  reservations: Reservation[];
  allReservations?: Reservation[];
  onUpdateValetStatus: (resId: string, nextStatus: any) => void;
  onEditReservation?: (res: Reservation) => void;
  /** 예약 상세 창이 닫힐 때마다 1씩 오름 — 고객 조회 화면이 예약을 다시 읽는 신호 */
  reservationEditClosedTick?: number;
  companyInfo: CompanyInfo;
  onUpdateCompany: (info: CompanyInfo) => void;
  companies: Company[];
  onUpdateCompanies: (updated: Company[]) => void;
  partners: PartnerCompany[];
  onUpdatePartners: (updated: PartnerCompany[]) => void;
  isSuperAdmin?: boolean;
  isEmployee?: boolean;
  employeeRole?: 'admin' | 'driver';
  currentCompanyId?: string;
  blockedDates?: string[];
  onSaveBlockedDates?: (dates: string[]) => void;
  onToggleCompanyOpen?: (companyId: string, isOpen: boolean) => Promise<void> | void;
  onSetListingApproved?: (companyId: string, approved: boolean) => Promise<void> | void;
  onRemoteOpenCompany?: (companyId: string) => void;
  onOpenPartnerEditor?: () => void;
  onSaveBookingSettings?: (settings: {
    blockedDates: string[];
    blockedDatesIndoor: string[];
    blockedDatesOutdoor: string[];
    cancelCutoffHours: number;
    sameDayBookingBlocked: boolean;
    bookingLeadHours: number;
    hourlyCapEnabled: boolean;
    maxCarsPerHour: number;
    parkingCapEnabled: boolean;
    maxParkedCars: number;
    maxParkedCarsIndoor: number;
    maxParkedCarsOutdoor: number;
    dailyIntakeCapEnabled: boolean;
    maxCarsPerDay: number;
    scheduleBlocks: import('../utils/scheduleBlock').ScheduleBlockRule[];
  }) => Promise<void>;
}

function resolveAdminView(view: AppView | string): AppView {
  if (view === 'parkingRegister') return 'statistics';
  // 예전 「업체 상태판」 → 「주차 업체」로 통합
  if (view === 'hq_partner_board') return 'master_settings';
  return view as AppView;
}

export default function AdminMode({
  currentView,
  setCurrentView,
  reservations,
  allReservations = [],
  onUpdateValetStatus,
  onEditReservation,
  reservationEditClosedTick = 0,
  companyInfo,
  onUpdateCompany,
  companies,
  onUpdateCompanies,
  partners,
  onUpdatePartners,
  isSuperAdmin = false,
  isEmployee = false,
  employeeRole = 'driver',
  currentCompanyId = 'airpick',
  blockedDates = [],
  onSaveBlockedDates,
  onToggleCompanyOpen,
  onSetListingApproved,
  onRemoteOpenCompany,
  onOpenPartnerEditor,
  onSaveBookingSettings,
}: AdminModeProps) {
  // 운영 점수는 본사만 — 업체가 예전에 열어 둔 화면으로 들어오면 대시보드로
  const resolvedView = resolveAdminView(currentView);
  const adminView =
    resolvedView === 'ops_score' && !(isSuperAdmin && isAirpickHeadquarters(currentCompanyId))
      ? 'statistics'
      : resolvedView;
  const [reviewFocusCompanyId, setReviewFocusCompanyId] = useState<string | null>(null);
  const clearReviewFocus = useCallback(() => setReviewFocusCompanyId(null), []);

  const openCompanyReviews = useCallback(
    (companyId: string) => {
      const id = String(companyId || '').trim();
      if (!id) return;
      setReviewFocusCompanyId(id);
      setCurrentView('hq_reviews');
    },
    [setCurrentView]
  );

  const statisticsPanel = (
    <StatisticsView
      reservations={reservations}
      allReservations={allReservations}
      companies={companies}
      companyName={companyInfo.name}
      isSuperAdmin={isSuperAdmin}
      currentCompanyId={currentCompanyId}
      blockedDates={blockedDates}
      onSaveBlockedDates={onSaveBlockedDates}
      onEditReservation={onEditReservation}
    />
  );

  switch (adminView) {
    case 'statistics':
      return statisticsPanel;

    case 'cancelled_list':
      return (
        <CancelledListView
          reservations={reservations}
          onUpdateStatus={onUpdateValetStatus}
          onBack={() => setCurrentView('statistics')}
        />
      );

    case 'master_settings':
      // 본사 홈: 주차 업체 관리. 원격으로 업체에 들어간 뒤에는 업체와 동일(요금·직원) 화면.
      if (isSuperAdmin && isAirpickHeadquarters(currentCompanyId)) {
        return (
          <HqParkingPartnersView
            reservations={reservations}
            companies={companies}
            partners={partners}
            onUpdateCompanies={onUpdateCompanies}
            onUpdatePartners={onUpdatePartners}
            onToggleCompanyOpen={onToggleCompanyOpen}
            onSetListingApproved={onSetListingApproved}
            onRemoteOpenCompany={onRemoteOpenCompany}
            onOpenPartnerEditor={onOpenPartnerEditor}
            onOpenReviews={openCompanyReviews}
            onBack={() => setCurrentView('statistics')}
            onNavigate={setCurrentView}
            initialTab="board"
          />
        );
      }
      return (
        <MasterSettingsView
          companyInfo={companyInfo}
          onUpdateCompany={onUpdateCompany}
          reservations={reservations}
          companies={companies}
          onUpdateCompanies={onUpdateCompanies}
          partners={partners}
          onUpdatePartners={onUpdatePartners}
          isSuperAdmin={isSuperAdmin}
          onBack={() => setCurrentView('statistics')}
          isEmployee={isEmployee}
          employeeRole={employeeRole}
          onSaveBookingSettings={onSaveBookingSettings}
          onToggleCompanyOpen={
            onToggleCompanyOpen
              ? (isOpen) => Promise.resolve(onToggleCompanyOpen(currentCompanyId, isOpen))
              : undefined
          }
        />
      );

    case 'dispatch_board':
      return (
        <DispatchBoardView
          reservations={reservations}
          companyName={companyInfo.name}
          companies={companies}
        />
      );

    case 'reservation_ledger':
      return (
        <ReservationLedgerView
          reservations={reservations}
          companies={companies}
          currentCompanyId={currentCompanyId}
          onEditReservation={onEditReservation}
        />
      );

    case 'ops_score':
      return (
        <OpsScoreView
          companies={companies}
          currentCompanyId={currentCompanyId}
          isHq={isSuperAdmin && isAirpickHeadquarters(currentCompanyId)}
          reservations={allReservations.length > 0 ? allReservations : reservations}
          onOpenReservation={onEditReservation}
        />
      );

    case 'hq_reviews':
      return (
        <HqReviewsView
          companies={companies}
          initialCompanyId={reviewFocusCompanyId}
          onInitialCompanyConsumed={clearReviewFocus}
        />
      );

    case 'hq_members':
      // 「고객」 메뉴로 합침 — 예전 링크는 회원 탭으로
      return (
        <HqCustomersView
          companies={companies}
          onOpenReservation={onEditReservation}
          refreshKey={reservationEditClosedTick}
          initialTab="members"
        />
      );

    case 'hq_customers':
      return (
        <HqCustomersView
          companies={companies}
          onOpenReservation={onEditReservation}
          refreshKey={reservationEditClosedTick}
        />
      );

    case 'acquisition_funnel':
      // 예전 명함 QR 화면 → 대시보드 「유입」 탭으로 합침
      return statisticsPanel;

    case 'affiliate_admin':
      if (!isSuperAdmin) return statisticsPanel;
      return (
        <AffiliateAdminView
          reservations={allReservations.length > 0 ? allReservations : reservations}
        />
      );

    case 'hq_partner_applications':
      if (!isSuperAdmin) return statisticsPanel;
      return <HqPartnerApplicationsView companies={companies} onNavigate={setCurrentView} />;

    case 'partner_reviews':
      if (isAirpickHeadquarters(currentCompanyId)) return statisticsPanel;
      return <PartnerReviewsView companyId={currentCompanyId} />;

    default:
      return statisticsPanel;
  }
}
