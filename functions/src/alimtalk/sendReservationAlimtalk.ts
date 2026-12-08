import * as admin from 'firebase-admin';
import * as nodeCrypto from 'crypto';
import { type AlimtalkEventType } from './constants';
import {
  applyCompanyChannel,
  fetchCompanyAlimtalkSettings,
  type CompanyAlimtalkSettings,
} from './companyPolicy';
import { resolveAlimtalkHandoffLabels } from './handoffLabels';
import { fetchCompanyPlaceData, storageLabel } from '../reservations/companyPlaces';
import {
  buildAlimtalkConfigFromEnv,
  isNcpTemplateReady,
  resolveTemplateCode,
  sendAlimtalkMessage,
} from './provider';
import type { AlimtalkButton, AlimtalkConfig, RenderedAlimtalkContent } from './shared';
import { normalizeRecipientPhone } from './phone';
import {
  buildDirectionsUrl,
  buildMyReservationUrl,
  buildReceiptUrl,
  buildReviewUrl,
  resolveReceiptPathCode,
} from './receiptUrl';
import { isReservation4Code, isReservation5Code, renderTemplateBody } from './ncpTemplates';
import {
  buildCheckinParams,
  buildCheckoutParams,
  buildPartnerDetailParams,
  buildRemindParams,
  buildReserveParams,
  type AirpickDetailParamOptions,
  buildCancelParams,
  cancelNotice,
  type DepositInfoSnapshot,
} from './templateParams';
import type { AlimtalkTemplateParams, ReservationSnapshot } from './types';
import { resolveBookingSource, type BookingSource } from '../sheets/bookingSource';

const CLAIM_TTL_MS = 90_000;
/** 처음 보내기 + 다시 보내기 1번 */
const MAX_RESERVE_SEND_FAILS = 2;

function snapshotFromData(
  id: string,
  data: FirebaseFirestore.DocumentData | undefined
): ReservationSnapshot | null {
  if (!data) return null;
  return { id, ...data } as ReservationSnapshot;
}

async function resolveAirpickDetailOptions(
  reservation: ReservationSnapshot,
  companyPhone: string
): Promise<AirpickDetailParamOptions> {
  const handoff = await resolveAlimtalkHandoffLabels(
    reservation.companyId,
    reservation.departureTerminal,
    reservation.companyName,
    {
      handoffType: reservation.handoffType,
      faceToFace: reservation.faceToFace === true,
      valetFee: Number(reservation.valetFee) || 0,
      parkingProductId: String(reservation.parkingProductId || ''),
      dropFee: Number(reservation.dropFee) || 0,
    }
  );
  return {
    companyName: handoff.companyName,
    companyPhone,
    handoffMethod: handoff.handoffMethod,
    pickupGuide: handoff.pickupGuide,
  };
}

/** 업체 입금 안내 (본사 확인 표시 포함). 못 읽으면 null → 「업체가 예약 확인 후 입금 방법 안내」 */
async function fetchCompanyDepositInfo(companyId?: string): Promise<DepositInfoSnapshot | null> {
  const id = String(companyId || '').trim();
  if (!id) return null;
  try {
    const snap = await admin.firestore().doc(`companies/${id}/paymentInfo/deposit`).get();
    return snap.exists ? (snap.data() as DepositInfoSnapshot) : null;
  } catch (err) {
    console.warn('[alimtalk] deposit info read failed', {
      companyId: id,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** 결제가 끝난 에어픽 예약 → 결제 후 예약 완료 템플릿 (.env NCP_ALIMTALK_TEMPLATE_RESERVE_PAID). 아니면 '' */
export function paidReserveTemplateCode(
  eventType: AlimtalkEventType,
  source: BookingSource,
  reservation: ReservationSnapshot,
  provider: string
): string {
  if (eventType !== 'reserve' || source !== 'airpick-b2c' || provider !== 'ncp') return '';
  const code = (process.env.NCP_ALIMTALK_TEMPLATE_RESERVE_PAID || '').trim();
  if (!code) return '';
  const paid = reservation.payment?.status === 'paid' && Number(reservation.payment?.amount) > 0;
  return paid ? code : '';
}

async function resolveTemplateParams(
  eventType: AlimtalkEventType,
  reservation: ReservationSnapshot,
  companyPhone: string,
  templateCode: string
): Promise<AlimtalkTemplateParams> {
  const receiptUrl = buildReceiptUrl(reservation);
  switch (eventType) {
    case 'reserve':
    case 'remind': {
      const options = await resolveAirpickDetailOptions(reservation, companyPhone);
      if (eventType === 'remind') return buildRemindParams(reservation, options);
      // reservation4(결제 전): 요금 + 업체 결제 방법(본사 확인 계좌 / 현장 결제)
      const deposit = isReservation4Code(templateCode)
        ? { info: await fetchCompanyDepositInfo(reservation.companyId) }
        : undefined;
      return buildReserveParams(reservation, options, receiptUrl, deposit, isReservation5Code(templateCode));
    }
    case 'checkin': {
      // #{보관방식} — 입고 때 고른 주차장 이름 (문구 틀은 그대로, 값만)
      const company = await fetchCompanyPlaceData(reservation.companyId);
      const storage = storageLabel(reservation as unknown as Record<string, unknown>, company.lots);
      return buildCheckinParams(reservation, companyPhone, receiptUrl, new Date(), storage);
    }
    case 'checkout':
      return buildCheckoutParams(reservation, companyPhone, receiptUrl);
    case 'cancel': {
      const options = await resolveAirpickDetailOptions(reservation, companyPhone);
      return buildCancelParams(reservation, options.companyName);
    }
  }
}

/** 버튼 이름·주소는 콘솔 등록값과 같아야 한다 (다르면 카카오 3027 등으로 실패) */
export function resolveAlimtalkButtons(
  eventType: AlimtalkEventType,
  reservation: ReservationSnapshot,
  templateCode: string = ''
): AlimtalkButton[] | null {
  if (eventType === 'cancel') {
    // 버튼 없음 — 「다른 업체 보기」는 광고성이라 카카오 검수 반려(2026-11-30). 다시 예약 안내는 브랜드메시지로.
    return null;
  }

  if (eventType === 'checkout') {
    const reviewUrl = buildReviewUrl(reservation);
    if (!reviewUrl) return null;
    return [
      {
        ordering: 1,
        type: 'WL',
        name: '후기 남기기',
        linkMo: reviewUrl,
        linkPc: reviewUrl,
      },
    ];
  }

  if (eventType === 'checkin') {
    // 주차 완료 → 손님 사이트 내 예약 (`/my?r=#{토큰}`) — 토큰 없으면 3027 이라 보내지 않는다
    const myUrl = buildMyReservationUrl(reservation);
    if (!myUrl) return null;
    return [
      {
        ordering: 1,
        type: 'WL',
        // checkin1 등록 이름 「입고 사진 보기」
        name: templateCode.trim() === 'checkin1' ? '입고 사진 보기' : '입고 사진·위치 보기',
        linkMo: myUrl,
        linkPc: myUrl,
      },
    ];
  }

  if (eventType === 'reserve' && (isReservation4Code(templateCode) || isReservation5Code(templateCode))) {
    // reservation4: 내 예약 보기(/my?r=#{토큰}) · 가는 길(/directions/#{토큰}) — 접수증 버튼 없음
    const myUrl = buildMyReservationUrl(reservation);
    if (!myUrl) return null;
    const directionsUrl = buildDirectionsUrl(reservation, { withToken: true });
    return [
      { ordering: 1, type: 'WL', name: '내 예약 보기', linkMo: myUrl, linkPc: myUrl },
      { ordering: 2, type: 'WL', name: '가는 길', linkMo: directionsUrl, linkPc: directionsUrl },
    ];
  }

  const receiptUrl = buildReceiptUrl(reservation);
  if (!receiptUrl) return null;

  // reservation3·remind 콘솔 버튼 모두 …/directions/#{토큰} — 토큰 없으면 3027
  const directionsUrl = buildDirectionsUrl(reservation, { withToken: true });

  return [
    {
      ordering: 1,
      type: 'WL',
      name: '접수증 보기',
      linkMo: receiptUrl,
      linkPc: receiptUrl,
    },
    {
      ordering: 2,
      type: 'WL',
      name: '가는 길 보기',
      linkMo: directionsUrl,
      linkPc: directionsUrl,
    },
  ];
}

export function resolveAlimtalkEvents(
  before: ReservationSnapshot | null,
  after: ReservationSnapshot | null
): AlimtalkEventType[] {
  if (!after) return [];
  if (after.status === 'cancelled') {
    // 방금 취소된 에어픽 예약만 — 업체 사정·결항·환불 있는 손님 취소 (cancelNotice 가 고른다)
    const justCancelled = Boolean(before) && before!.status !== 'cancelled';
    const sent = after.alimtalkSent?.cancel as { requestId?: string } | undefined;
    if (justCancelled && !sent?.requestId && cancelNotice(after)) return ['cancel'];
    return [];
  }

  const events: AlimtalkEventType[] = [];

  const needsSend = (key: AlimtalkEventType) => {
    const record = after.alimtalkSent?.[key] as
      | { requestId?: string; error?: string; claimAt?: string }
      | undefined;
    if (!record) return true;
    if (record.error) return true;
    if (record.requestId) return false;
    return true;
  };

  if (!before) {
    if (needsSend('reserve')) events.push('reserve');
    return events;
  }

  // 예약 알림 실패는 한 번만 다시 보낸다. 실패 기록 자체가 이 트리거를 다시 부르므로
  // 횟수 제한이 없으면 고칠 수 없는 오류(채널 설정 등)에서 끝없이 재시도하고,
  // 실제로는 나갔는데 오류로 기록된 경우 손님이 같은 카톡을 여러 번 받는다.
  const reserveFails = Number(after.alimtalkFailCount?.reserve) || 0;
  if (after.alimtalkSent?.reserve?.error && needsSend('reserve') && reserveFails < MAX_RESERVE_SEND_FAILS) {
    events.push('reserve');
  }

  if (before.status === after.status) return events;

  if (after.status === 'completed_in' && needsSend('checkin')) {
    events.push('checkin');
  }
  if (after.status === 'completed_out' && needsSend('checkout')) {
    events.push('checkout');
  }

  return events;
}

type SentRecordPayload = {
  templateCode: string;
  recipientNo: string;
  requestId?: string;
  error?: string;
  buttonUrl?: string;
};

async function tryClaimAlimtalkSend(
  reservationId: string,
  eventType: AlimtalkEventType
): Promise<boolean> {
  const ref = admin.firestore().doc(`reservations/${reservationId}`);
  try {
    return await admin.firestore().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const record = (snap.data()?.alimtalkSent || {})[eventType] as
        | {
            requestId?: string;
            error?: string;
            claimAt?: string;
          }
        | undefined;

      if (record?.requestId && !record.error) return false;

      const claimMs = Date.parse(String(record?.claimAt || ''));
      if (
        Number.isFinite(claimMs) &&
        Date.now() - claimMs < CLAIM_TTL_MS &&
        !record?.requestId
      ) {
        return false;
      }

      tx.update(ref, {
        [`alimtalkSent.${eventType}.claimAt`]: new Date().toISOString(),
      });
      return true;
    });
  } catch (error) {
    console.warn('[alimtalk] claim failed', { reservationId, eventType, error });
    return false;
  }
}

async function markAlimtalkSent(
  reservationId: string,
  eventType: AlimtalkEventType,
  record: SentRecordPayload
): Promise<void> {
  await admin.firestore().doc(`reservations/${reservationId}`).update({
    [`alimtalkSent.${eventType}`]: {
      sentAt: new Date().toISOString(),
      templateCode: record.templateCode,
      recipientNo: record.recipientNo,
      ...(record.requestId ? { requestId: record.requestId } : {}),
      ...(record.error ? { error: record.error } : {}),
      ...(record.buttonUrl ? { buttonUrl: record.buttonUrl } : {}),
    },
    ...(record.error ? { [`alimtalkFailCount.${eventType}`]: admin.firestore.FieldValue.increment(1) } : {}),
  });
}

function createShortReceiptLinkCode(): string {
  return nodeCrypto.randomBytes(6).toString('hex');
}

async function ensureReceiptPathCode(
  reservationId: string,
  reservation: ReservationSnapshot
): Promise<ReservationSnapshot> {
  if (resolveReceiptPathCode(reservation)) return reservation;

  const code = createShortReceiptLinkCode();
  await admin.firestore().doc(`reservations/${reservationId}`).set(
    { receiptLinkCode: code, updatedAt: new Date().toISOString() },
    { merge: true }
  );
  return { ...reservation, receiptLinkCode: code };
}

async function sendEventsForReservation(args: {
  reservationId: string;
  reservation: ReservationSnapshot;
  source: BookingSource;
  companySettings: CompanyAlimtalkSettings;
  events: AlimtalkEventType[];
  config: AlimtalkConfig;
  recipientNo: string;
}): Promise<void> {
  const {
    reservationId,
    source,
    companySettings,
    events,
    config,
    recipientNo,
  } = args;

  let reservationForSend = args.reservation;
  try {
    reservationForSend = await ensureReceiptPathCode(reservationId, args.reservation);
  } catch (err) {
    console.error('[alimtalk] ensureReceiptPathCode failed', {
      reservationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  const companyPhone = companySettings.phone;

  for (const eventType of events) {
    const partnerTemplate =
      source !== 'airpick-b2c' ? companySettings.templates?.[eventType] : undefined;

    if (source !== 'airpick-b2c' && !partnerTemplate) {
      console.log('[alimtalk] skipped — no partner template for event', {
        reservationId,
        companyId: args.reservation.companyId,
        source,
        eventType,
      });
      continue;
    }

    if (
      !partnerTemplate &&
      config.provider === 'ncp' &&
      !isNcpTemplateReady(eventType, {
        provider: config.provider,
        templateCodes: config.templateCodes,
      })
    ) {
      console.log('[alimtalk] skipped — NCP template not configured yet', {
        reservationId,
        eventType,
      });
      continue;
    }

    const claimed = await tryClaimAlimtalkSend(reservationId, eventType);
    if (!claimed) {
      console.log('[alimtalk] skipped — already claimed or sent', { reservationId, eventType });
      continue;
    }

    const templateCode =
      partnerTemplate?.code ||
      paidReserveTemplateCode(eventType, source, reservationForSend, config.provider) ||
      resolveTemplateCode(eventType, config.provider);
    if (!templateCode) {
      console.log('[alimtalk] skipped — empty template code', { reservationId, eventType });
      continue;
    }

    const templateParameter = partnerTemplate
      ? buildPartnerDetailParams(reservationForSend)
      : await resolveTemplateParams(eventType, reservationForSend, companyPhone, templateCode);
    const rendered: RenderedAlimtalkContent | undefined = partnerTemplate
      ? {
          ...(partnerTemplate.title ? { title: partnerTemplate.title } : {}),
          content: renderTemplateBody(partnerTemplate.body, templateParameter),
        }
      : undefined;

    const receiptUrl = buildReceiptUrl(reservationForSend);
    const buttons: AlimtalkButton[] | undefined = partnerTemplate
      ? partnerTemplate.buttonName && receiptUrl
        ? [
            {
              ordering: 1,
              type: 'WL',
              name: partnerTemplate.buttonName,
              linkMo: receiptUrl,
              linkPc: receiptUrl,
            },
          ]
        : undefined
      : resolveAlimtalkButtons(eventType, reservationForSend, templateCode) || undefined;

    // 취소 알림톡은 버튼 없는 템플릿 — 버튼이 없어도 보낸다
    if (!partnerTemplate && eventType !== 'cancel' && (!buttons || buttons.length === 0)) {
      console.warn('[alimtalk] skipped — button link empty', { reservationId, eventType });
      await markAlimtalkSent(reservationId, eventType, {
        templateCode,
        recipientNo,
        error: 'button link empty',
      });
      continue;
    }
    const buttonUrl = buttons?.map((b) => b.linkMo).filter(Boolean).join(' | ') || '';

    if (
      partnerTemplate &&
      !companySettings.channel?.plusFriendId &&
      !companySettings.channel?.senderKey
    ) {
      console.warn('[alimtalk] skipped — partner template without company channel', {
        reservationId,
        companyId: args.reservation.companyId,
        source,
        eventType,
        templateCode,
      });
      await markAlimtalkSent(reservationId, eventType, {
        templateCode,
        recipientNo,
        error: 'partner template requires company channel',
      });
      continue;
    }

    const sendConfig = partnerTemplate
      ? applyCompanyChannel(config, companySettings.channel)
      : config;

    try {
      const result = await sendAlimtalkMessage(
        sendConfig,
        templateCode,
        recipientNo,
        templateParameter,
        buttons,
        rendered
      );

      if (result.ok) {
        await markAlimtalkSent(reservationId, eventType, {
          templateCode,
          recipientNo,
          requestId: result.requestId,
          buttonUrl,
        });
        console.log('[alimtalk] sent', {
          reservationId,
          eventType,
          templateCode,
          requestId: result.requestId,
          buttonUrl,
        });
        continue;
      }

      const allowButtonless =
        eventType === 'checkout' &&
        (result.resultCode === -3000 ||
          result.resultCode === -3019 ||
          (result.resultMessage || '').toLowerCase().includes('button'));

      if (allowButtonless) {
        const finalResult = await sendAlimtalkMessage(
          sendConfig,
          templateCode,
          recipientNo,
          templateParameter,
          undefined,
          rendered
        );
        if (finalResult.ok) {
          await markAlimtalkSent(reservationId, eventType, {
            templateCode,
            recipientNo,
            requestId: finalResult.requestId,
          });
          console.log('[alimtalk] sent (no button)', {
            reservationId,
            eventType,
            templateCode,
            requestId: finalResult.requestId,
          });
          continue;
        }
        await markAlimtalkSent(reservationId, eventType, {
          templateCode,
          recipientNo,
          buttonUrl,
          error: finalResult.resultMessage ?? 'send failed',
        });
        console.error('[alimtalk] send failed', {
          reservationId,
          eventType,
          templateCode,
          resultCode: finalResult.resultCode,
          resultMessage: finalResult.resultMessage,
          buttonUrl,
        });
        continue;
      }

      await markAlimtalkSent(reservationId, eventType, {
        templateCode,
        recipientNo,
        buttonUrl,
        error: result.resultMessage ?? 'send failed',
      });
      console.error('[alimtalk] send failed', {
        reservationId,
        eventType,
        templateCode,
        resultCode: result.resultCode,
        resultMessage: result.resultMessage,
        buttonUrl,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await markAlimtalkSent(reservationId, eventType, {
        templateCode,
        recipientNo,
        buttonUrl,
        error: message,
      });
      console.error('[alimtalk] exception', { reservationId, eventType, message, buttonUrl });
    }
  }
}

export async function processReservationAlimtalk(
  reservationId: string,
  beforeData: FirebaseFirestore.DocumentData | undefined,
  afterData: FirebaseFirestore.DocumentData | undefined,
  config: ReturnType<typeof buildAlimtalkConfigFromEnv>
): Promise<void> {
  const before = snapshotFromData(reservationId, beforeData);
  const after = snapshotFromData(reservationId, afterData);

  const candidateEvents = resolveAlimtalkEvents(before, after);
  if (candidateEvents.length === 0) return;

  const source = resolveBookingSource(
    after?.createdBy,
    afterData as Record<string, unknown> | undefined
  );
  const companySettings = await fetchCompanyAlimtalkSettings(after?.companyId);
  if (companySettings.unavailable) {
    // 업체를 못 찾으면 기본값으로 보내지 않는다. 실패로 남겨서 본사 화면에 보이고, 예약 알림은 다음 저장 때 한 번 다시 시도
    const recipientNo = normalizeRecipientPhone(after?.phone) || '';
    for (const eventType of candidateEvents) {
      await markAlimtalkSent(reservationId, eventType, {
        templateCode: '',
        recipientNo,
        error: 'company settings unavailable',
      }).catch((err) => console.warn('[alimtalk] mark unavailable failed', { reservationId, err }));
    }
    return;
  }

  // 에어픽 B2C = 플랫폼 공용(@airpickup). 업체 enabled/sources/events 와 무관, 전 업체 무조건 발송.
  // 홈·현장 = 업체 채널. 연결(enabled + channel + template)된 업체만.
  if (source !== 'airpick-b2c') {
    if (source === 'unknown') {
      console.log('[alimtalk] skipped — unknown booking source', {
        reservationId,
        companyId: after?.companyId,
        createdBy: after?.createdBy,
      });
      return;
    }
    if (!companySettings.enabled || !companySettings.sources.includes(source)) {
      console.log('[alimtalk] skipped — partner channel policy', {
        reservationId,
        companyId: after?.companyId,
        createdBy: after?.createdBy,
        source,
        enabled: companySettings.enabled,
        sources: companySettings.sources,
      });
      return;
    }
  }

  const events =
    source === 'airpick-b2c'
      ? candidateEvents
      : candidateEvents.filter((e) => companySettings.events.includes(e));
  if (events.length === 0) {
    console.log('[alimtalk] skipped — event disabled for company', {
      reservationId,
      companyId: after?.companyId,
      candidateEvents,
      enabledEvents: companySettings.events,
    });
    return;
  }

  if (!config) {
    console.log('[alimtalk] skipped — credentials or ALIMTALK_ENABLED not configured', {
      reservationId,
      events,
      provider: process.env.ALIMTALK_PROVIDER || 'nhn',
    });
    return;
  }

  const recipientNo = normalizeRecipientPhone(after?.phone);
  if (!recipientNo) {
    console.warn('[alimtalk] skipped — invalid phone', { reservationId, phone: after?.phone });
    return;
  }

  await sendEventsForReservation({
    reservationId,
    reservation: after!,
    source,
    companySettings,
    events,
    config,
    recipientNo,
  });
}

/**
 * 입고 전날 19:00 리마인드 — 스케줄러에서 호출.
 * airpick-b2c 만, 예약 시 입고까지 24h 미만이면 생략.
 */
export async function processRemindAlimtalkForReservation(
  reservationId: string,
  data: FirebaseFirestore.DocumentData,
  config: NonNullable<ReturnType<typeof buildAlimtalkConfigFromEnv>>
): Promise<'sent' | 'skipped' | 'failed'> {
  const reservation = snapshotFromData(reservationId, data);
  if (!reservation) return 'skipped';
  if (reservation.status === 'cancelled') return 'skipped';
  if (
    reservation.status === 'completed_in' ||
    reservation.status === 'completed_out' ||
    reservation.status === 'request_out'
  ) {
    return 'skipped';
  }

  const sent = reservation.alimtalkSent?.remind as
    | { requestId?: string; error?: string }
    | undefined;
  if (sent?.requestId && !sent.error) return 'skipped';

  const source = resolveBookingSource(
    reservation.createdBy,
    data as Record<string, unknown>
  );
  if (source !== 'airpick-b2c') return 'skipped';

  // remind 도 B2C 공용 — 업체 설정 게이트 없음
  const companySettings = await fetchCompanyAlimtalkSettings(reservation.companyId);
  if (companySettings.unavailable) return 'failed';

  if (!shouldSendRemind(reservation)) return 'skipped';

  const recipientNo = normalizeRecipientPhone(reservation.phone);
  if (!recipientNo) return 'skipped';

  await sendEventsForReservation({
    reservationId,
    reservation,
    source,
    companySettings,
    events: ['remind'],
    config,
    recipientNo,
  });

  const after = await admin.firestore().doc(`reservations/${reservationId}`).get();
  const record = after.data()?.alimtalkSent?.remind as
    | { requestId?: string; error?: string }
    | undefined;
  if (record?.requestId && !record.error) return 'sent';
  if (record?.error) return 'failed';
  return 'skipped';
}

/** 예약 생성 시점에 입고까지 24시간 미만이면 리마인드 생략 */
export function shouldSendRemind(reservation: ReservationSnapshot): boolean {
  const departureMs = kstDateTimeMs(reservation.departureDate, reservation.departureTime);
  if (!Number.isFinite(departureMs)) return false;

  const createdMs = Date.parse(String(reservation.createdAt || ''));
  if (Number.isFinite(createdMs) && departureMs - createdMs < 24 * 60 * 60 * 1000) {
    return false;
  }
  return true;
}

function kstDateTimeMs(date?: string, time?: string): number {
  const d = String(date || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return NaN;
  const tRaw = String(time || '00:00').trim();
  const tm = /^(\d{1,2}):(\d{2})/.exec(tRaw);
  const hh = tm ? Number(tm[1]) : 0;
  const mm = tm ? Number(tm[2]) : 0;
  // Asia/Seoul = UTC+9
  return Date.parse(`${d}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+09:00`);
}

export { buildAlimtalkConfigFromEnv as buildNhnConfigFromEnv };
