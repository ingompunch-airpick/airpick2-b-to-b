import { timingSafeEqual } from 'crypto';
import * as admin from 'firebase-admin';
import { onRequest } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions';

import { toReceiptPublic } from '../reservations/receiptPublic';
import { maskCarNumber } from '../utils/carNumber';

function maskName(raw: unknown): string {
  const name = String(raw ?? '').trim();
  if (!name) return '';
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(1, name.length - 1))}`;
}

/**
 * 주차 완료 알림톡 버튼(`/my?r={코드}`) — 로그인·비밀번호 없이 그 예약 카드만 띄운다.
 * 코드는 알림톡을 받은 손님만 아는 무작위 값. 전화번호는 주지 않고 이름·차량번호는 가린다.
 * 입고 사진·주차 위치는 손님이 확인하라고 보내는 정보라 그대로 준다.
 */
function toTripView(data: Record<string, unknown>): Record<string, unknown> {
  const pick = (k: string) => (typeof data[k] === 'string' ? (data[k] as string) : '');
  const list = (k: string) => (Array.isArray(data[k]) ? (data[k] as unknown[]) : undefined);
  return {
    companyId: pick('companyId'),
    companyName: pick('companyName'),
    status: pick('status'),
    userName: maskName(data.userName),
    carNumber: maskCarNumber(pick('carNumber')),
    carModel: pick('carModel'),
    departureDate: pick('departureDate'),
    departureTime: pick('departureTime'),
    arrivalDate: pick('arrivalDate'),
    arrivalTime: pick('arrivalTime'),
    departureTerminal: pick('departureTerminal'),
    arrivalTerminal: pick('arrivalTerminal'),
    arrivalFlight: pick('arrivalFlight'),
    arrivalAirline: pick('arrivalAirline'),
    isIndoor: data.isIndoor !== false,
    faceToFace: data.faceToFace === true,
    handoffType: pick('handoffType'),
    valetFee: Number(data.valetFee) || 0,
    parkingProductId: pick('parkingProductId'),
    dropFee: Number(data.dropFee) || 0,
    parkingLotId: pick('parkingLotId'),
    totalPrice: Number(data.totalPrice) || 0,
    paymentMethod: pick('paymentMethod'),
    createdBy: pick('createdBy'),
    receiptCode: pick('receiptCode'),
    bookingNo: pick('bookingNo'),
    checkedInAt: pick('checkedInAt'),
    checkedInBy: pick('checkedInBy'),
    parkingSpace: pick('parkingSpace'),
    parkingLocation: pick('parkingLocation'),
    parkingLocationUrl: pick('parkingLocationUrl'),
    checkInPhotos: list('checkInPhotos'),
    images: list('images'),
    scratchPhotos: list('scratchPhotos'),
    hasReview: data.hasReview === true,
  };
}

function tokenMatches(stored: string, provided: string): boolean {
  const a = Buffer.from(stored);
  const b = Buffer.from(provided);
  if (a.length !== b.length || a.length === 0) return false;
  return timingSafeEqual(a, b);
}

export const getReceipt = onRequest(
  { region: 'asia-northeast3', cors: true },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'GET') {
      res.status(405).json({ error: 'method_not_allowed' });
      return;
    }

    const id = String(req.query.id ?? '').trim();
    const token = String(req.query.t ?? '').trim();
    const tripView = String(req.query.view ?? '') === 'trip';
    if (!token) {
      res.status(400).json({ error: 'missing_params' });
      return;
    }

    try {
      let snap: FirebaseFirestore.DocumentSnapshot | null = null;

      if (id) {
        const byId = await admin.firestore().doc(`reservations/${id}`).get();
        if (!byId.exists) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        const data = byId.data() as Record<string, unknown>;
        const storedToken = String(data.receiptToken ?? '');
        if (!tokenMatches(storedToken, token)) {
          res.status(403).json({ error: 'invalid_token' });
          return;
        }
        snap = byId;
      } else {
        // `/r/{code}` — receiptToken 또는 receiptLinkCode(알림톡 단축)
        let q = await admin
          .firestore()
          .collection('reservations')
          .where('receiptToken', '==', token)
          .limit(1)
          .get();
        if (q.empty) {
          q = await admin
            .firestore()
            .collection('reservations')
            .where('receiptLinkCode', '==', token)
            .limit(1)
            .get();
        }
        // receiptCode(화면 접수번호)는 9천 가지뿐이라 대입하면 손님 정보가 열린다 — 링크 키로 쓰지 않는다
        if (q.empty) {
          res.status(404).json({ error: 'not_found' });
          return;
        }
        snap = q.docs[0];
      }

      const data = snap.data() as Record<string, unknown>;
      res.set('Cache-Control', 'private, no-store');
      if (tripView && !id) {
        res.json({ id: snap.id, reservation: toTripView(data) });
        return;
      }
      res.json(toReceiptPublic(snap.id, data));
    } catch (err) {
      logger.error('getReceipt_failed', { id, err });
      res.status(500).json({ error: 'internal' });
    }
  }
);
