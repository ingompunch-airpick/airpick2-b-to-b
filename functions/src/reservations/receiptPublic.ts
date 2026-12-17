import type { ReservationRecord } from './types';

export interface ReceiptPublicDto {
  id: string;
  /** 예약번호(AP-·HP-·ST-) — 접수증 「No.」에 쓴다 (점검 손-26·홈-10). 예전 예약에는 없다 */
  bookingNo?: string;
  companyId?: string;
  companyName: string;
  userName: string;
  carModel: string;
  carNumber: string;
  phone: string;
  departureDate: string;
  departureTime: string;
  arrivalDate: string;
  arrivalTime: string;
  departureTerminal: string;
  arrivalTerminal?: string;
  destination?: string;
  departureAirline?: string;
  departureFlight?: string;
  arrivalAirline?: string;
  arrivalFlight?: string;
  totalPrice: number;
  pointSpentWon?: number;
  isIndoor: boolean;
  createdAt: string;
  status: string;
  createdBy?: string;
  receiptCode?: string;
  paymentMethod?: string;
  airport?: string;
  /** 인계 방식 확정값 — 있으면 가장 먼저 */
  handoffType?: string;
  /** 손님이 고른 입고 방식 — 접수증 「만나는 곳」을 알림톡과 같게 */
  faceToFace?: boolean;
  valetFee?: number;
  parkingProductId?: string;
  dropFee?: number;
}

function str(data: Record<string, unknown>, key: string, fallback = ''): string {
  const v = data[key];
  return v != null && String(v).trim() ? String(v).trim() : fallback;
}

export function toReceiptPublic(
  id: string,
  raw: Record<string, unknown>
): ReceiptPublicDto {
  const record = raw as ReservationRecord;
  const arrivalTerminal = record.arrivalTerminal?.trim() || record.departureTerminal?.trim();

  return {
    id,
    bookingNo: str(raw, 'bookingNo') || undefined,
    companyId: str(raw, 'companyId') || undefined,
    companyName: str(raw, 'companyName', '주차대행'),
    userName: str(raw, 'userName', '고객'),
    carModel: str(raw, 'carModel', '-'),
    carNumber: str(raw, 'carNumber', '-'),
    phone: str(raw, 'phone'),
    departureDate: str(raw, 'departureDate'),
    departureTime: str(raw, 'departureTime'),
    arrivalDate: str(raw, 'arrivalDate'),
    arrivalTime: str(raw, 'arrivalTime'),
    departureTerminal: str(raw, 'departureTerminal', 'T1'),
    arrivalTerminal: arrivalTerminal || undefined,
    destination: record.destination?.trim() || undefined,
    departureAirline: record.departureAirline?.trim() || undefined,
    departureFlight: record.departureFlight?.trim() || undefined,
    arrivalAirline: record.arrivalAirline?.trim() || undefined,
    arrivalFlight: record.arrivalFlight?.trim() || undefined,
    totalPrice: Number(record.totalPrice) || 0,
    pointSpentWon: Math.max(0, Math.floor(Number(raw.pointSpentWon) || 0)) || undefined,
    isIndoor: record.isIndoor !== false,
    createdAt: str(raw, 'createdAt'),
    status: str(raw, 'status', 'pending'),
    createdBy: record.createdBy?.trim() || undefined,
    receiptCode: str(raw, 'receiptCode') || undefined,
    paymentMethod: str(raw, 'paymentMethod') || undefined,
    airport: str(raw, 'airport') || undefined,
    handoffType: str(raw, 'handoffType') || undefined,
    faceToFace: raw.faceToFace === true || undefined,
    valetFee: Number(raw.valetFee) > 0 ? Number(raw.valetFee) : undefined,
    parkingProductId: str(raw, 'parkingProductId') || undefined,
    dropFee: Number(raw.dropFee) > 0 ? Number(raw.dropFee) : undefined,
  };
}
