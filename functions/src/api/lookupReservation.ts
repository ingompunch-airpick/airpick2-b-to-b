import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

import {
  isAirpickSiteReservation,
  publicLookupReservation,
  reservationPasswordMatches,
} from '../reservations/publicReservation';
import { resolveReservationPassword } from '../reservations/reservationSecrets';
import {
  carNumberLookupNeedles,
  carNumberTail,
  isCarNumberSuffixQuery,
  normalizeCarNumber,
} from '../utils/carNumber';
import { normalizeKoreanPhone } from '../utils/phone';
import {
  assertPasswordAttemptAllowed,
  blockedReservationPins,
  MAX_PIN_CANDIDATES,
  RateLimitedError,
  releasePasswordAttempt,
  reservationPinBucket,
  reservePasswordAttempt,
  sendRateLimited,
} from './passwordAttemptLimit';

type LookupMode = 'carNumber' | 'phone' | 'bookingNo';

const BOOKING_NO_RE = /^AP-\d{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/;

function normalizeBookingNo(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '');
}

function phoneLookupNeedles(value: string): string[] {
  const trimmed = value.trim();
  const digits = trimmed.replace(/\D/g, '');
  const needles = [trimmed, digits];
  const intl = normalizeKoreanPhone(trimmed);
  if (intl) {
    needles.push(intl);
    if (intl.startsWith('82')) needles.push(`0${intl.slice(2)}`);
  }
  return [...new Set(needles.filter(Boolean))];
}

/**
 * 잠금 기준이 되는 조회 대상 — 같은 대상을 다르게 적어도(하이픈·+82·전체 번호) 한 버킷으로 모은다.
 * 차량번호는 끝 4자리 기준.
 */
export function lookupLockKey(mode: LookupMode, value: string): string {
  if (mode === 'bookingNo') return `bookingNo:${normalizeBookingNo(value)}`;
  if (mode === 'phone') {
    const intl = normalizeKoreanPhone(value);
    return `phone:${intl || value.replace(/\D/g, '') || value.trim()}`;
  }
  return `car:${carNumberTail(value) ?? normalizeCarNumber(value)}`;
}

/**
 * 예약 조회 — 서버에서 비밀번호를 검증하고 민감 필드를 제거·이름과 전화번호를 가린 뒤 반환.
 * 차량번호: 전체 일치 또는 끝 숫자 4자리(carNumberTail) 일치.
 * 비밀번호가 틀리면 존재 여부를 숨기기 위해 빈 배열(200)을 돌려준다.
 * 잠금은 IP가 아니라 조회 대상과 예약 건별로 건다 (5회 실패 시 30분, 취소와 같은 버킷).
 */
export const lookupReservation = onRequest(
  { region: 'asia-northeast3', cors: true },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST') {
      res.status(405).json({ error: 'method_not_allowed' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const mode = String(body.mode ?? '') as LookupMode;
    const value = String(body.value ?? '').trim();
    const password = String(body.password ?? '').trim();

    if (mode !== 'carNumber' && mode !== 'phone' && mode !== 'bookingNo') {
      res.status(400).json({ error: 'invalid_mode' });
      return;
    }
    if (!value || !/^\d{4}$/.test(password)) {
      res.status(400).json({ error: 'missing_params' });
      return;
    }

    const valueKey = lookupLockKey(mode, value);

    try {
      await assertPasswordAttemptAllowed({ action: 'lookup', valueKey });
    } catch (err) {
      if (err instanceof RateLimitedError) {
        sendRateLimited(res, err);
        return;
      }
      throw err;
    }

    try {
      const db = admin.firestore();
      const seen = new Map<string, Record<string, unknown>>();

      const addSnap = async (field: string, needle: string) => {
        const snap = await db.collection('reservations').where(field, '==', needle).get();
        for (const doc of snap.docs) {
          // 업체 홈페이지·직원 접수 예약은 에어픽 사이트 조회에 넣지 않는다 (비밀번호 대조도 하지 않음)
          if (!isAirpickSiteReservation(doc.data() as Record<string, unknown>)) continue;
          if (!seen.has(doc.id)) {
            seen.set(doc.id, doc.data() as Record<string, unknown>);
          }
        }
      };

      if (mode === 'bookingNo') {
        const bookingNo = normalizeBookingNo(value);
        if (!BOOKING_NO_RE.test(bookingNo)) {
          res.status(400).json({ error: 'invalid_booking_no' });
          return;
        }
        await addSnap('bookingNo', bookingNo);
      } else if (mode === 'phone') {
        for (const needle of phoneLookupNeedles(value)) {
          await addSnap('phone', needle);
        }
      } else if (isCarNumberSuffixQuery(value)) {
        const tail = carNumberTail(value)!;
        await addSnap('carNumberTail', tail);
        // 예전 문서에 tail 없을 수 있음 — 전체 번호로 우연히 4자리만 저장된 경우도 커버
        await addSnap('carNumber', normalizeCarNumber(value));
      } else {
        for (const needle of carNumberLookupNeedles(value)) {
          await addSnap('carNumber', needle);
        }
        const tail = carNumberTail(value);
        if (tail) await addSnap('carNumberTail', tail);
      }

      // 잠긴 예약은 비밀번호를 대조하지 않는다 (다른 조회값으로 돌려 맞히기 방지)
      const candidates = [...seen.keys()].slice(0, MAX_PIN_CANDIDATES);
      if (seen.size > candidates.length) {
        logger.warn('lookupReservation_candidates_capped', { total: seen.size });
      }
      const lockedPins = await blockedReservationPins(candidates);
      const open = candidates.filter((id) => !lockedPins.has(id));
      if (candidates.length > 0 && open.length === 0) {
        sendRateLimited(res, new RateLimitedError(Math.max(...lockedPins.values())));
        return;
      }

      // 대조하기 전에 시도 1회를 먼저 센다 — 동시에 여러 번 보내도 5회를 넘겨 대조하지 못한다
      const attempt = {
        action: 'lookup' as const,
        valueKey,
        extra: open.map(reservationPinBucket),
      };
      if (open.length > 0) {
        try {
          await reservePasswordAttempt(attempt);
        } catch (limitErr) {
          if (limitErr instanceof RateLimitedError) {
            sendRateLimited(res, limitErr);
            return;
          }
          throw limitErr;
        }
      }

      const matched: [string, Record<string, unknown>][] = [];
      for (const id of open) {
        const data = seen.get(id)!;
        const stored = await resolveReservationPassword(id, data);
        if (reservationPasswordMatches(stored, password)) matched.push([id, data]);
      }

      // 하나라도 맞으면 먼저 센 1회를 되돌린다. 하나도 안 맞으면 실패로 남는다 (존재 여부는 빈 배열로 유지)
      if (matched.length > 0) {
        await releasePasswordAttempt(attempt).catch((err) =>
          logger.warn('lookupReservation_rate_release_failed', { err })
        );
      }

      const reservations = await Promise.all(
        matched.map(async ([id, data]) => {
          const reviewSnap = await db.doc(`reviews/${id}`).get();
          // 조회 성공 시 예전 예약에 carNumberTail 보강 (다음 끝4자리 조회용)
          const stored = String(data.carNumber ?? '');
          const nextTail = carNumberTail(stored);
          if (nextTail && data.carNumberTail !== nextTail) {
            void db.doc(`reservations/${id}`).update({ carNumberTail: nextTail }).catch(() => {
              /* ignore */
            });
          }
          return {
            id,
            data: {
              ...publicLookupReservation(data),
              hasReview: reviewSnap.exists,
            },
          };
        })
      );

      res.set('Cache-Control', 'private, no-store');
      res.json({ reservations });
    } catch (err) {
      logger.error('lookupReservation_failed', { mode, err });
      res.status(500).json({ error: 'internal' });
    }
  }
);
