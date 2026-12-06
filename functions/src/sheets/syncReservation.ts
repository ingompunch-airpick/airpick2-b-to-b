import * as admin from 'firebase-admin';
import { google, sheets_v4 } from 'googleapis';
import { normalizePhoneDigits } from '../customerVisit';
import {
  DEFAULT_SPREADSHEET_ID,
  SHEET_HEADERS,
  SHEET_LAST_COLUMN,
  WAWA_SPREADSHEET_ID,
} from './constants';
import { resolveBookingSource } from './bookingSource';
import { ledgerTargetForReservation } from './companyLedger';
import { sheetPlaceExtras } from '../reservations/companyPlaces';
import { bookingNoOwner, buildReservationSheetRow, validBookingNo } from './reservationRow';
import { isWawaSheetCompany, resolveSheetTabName } from './tabName';

export interface SheetsArchiveConfig {
  spreadsheetId: string;
  /** 없으면 Cloud Functions 기본 서비스 계정(ADC) 사용 */
  serviceAccountJson?: string;
}

export interface SheetsArchiveMeta {
  spreadsheetId: string;
  tab: string;
  row: number;
  syncedAt: string;
}

const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];

function parseServiceAccount(json: string): Record<string, unknown> {
  const trimmed = json.trim();
  if (!trimmed) throw new Error('empty service account json');
  return JSON.parse(trimmed) as Record<string, unknown>;
}

export function createSheetsClient(serviceAccountJson?: string): sheets_v4.Sheets {
  const auth = serviceAccountJson
    ? new google.auth.GoogleAuth({
        credentials: parseServiceAccount(serviceAccountJson),
        scopes: SCOPES,
      })
    : new google.auth.GoogleAuth({ scopes: SCOPES });
  return google.sheets({ version: 'v4', auth });
}

function parseRowFromUpdatedRange(updatedRange?: string | null): number | null {
  if (!updatedRange) return null;
  const match = updatedRange.match(/![A-Z]+(\d+)(?::|$)/i);
  if (!match?.[1]) return null;
  const row = Number(match[1]);
  return Number.isFinite(row) && row > 0 ? row : null;
}

async function listTabTitles(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string
): Promise<Map<string, number>> {
  const res = await sheets.spreadsheets.get({
    spreadsheetId,
    fields: 'sheets.properties(sheetId,title)',
  });
  const map = new Map<string, number>();
  for (const sheet of res.data.sheets || []) {
    const title = sheet.properties?.title;
    const sheetId = sheet.properties?.sheetId;
    if (title != null && sheetId != null) map.set(title, sheetId);
  }
  return map;
}

async function ensureTabWithHeaders(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string
): Promise<number> {
  let tabs = await listTabTitles(sheets, spreadsheetId);
  if (!tabs.has(tabName)) {
    await sheets.spreadsheets.batchUpdate({
      spreadsheetId,
      requestBody: {
        requests: [
          {
            addSheet: {
              properties: { title: tabName },
            },
          },
        ],
      },
    });
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `'${tabName.replace(/'/g, "''")}'!A1`,
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [Array.from(SHEET_HEADERS)],
      },
    });
    tabs = await listTabTitles(sheets, spreadsheetId);
  }

  const headerRowRes = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${quoteTab(tabName)}!1:1`,
  });
  const existingHeaders = headerRowRes.data.values?.[0] || [];
  const expected = Array.from(SHEET_HEADERS);
  const needsHeaderUpdate =
    existingHeaders.length !== expected.length ||
    expected.some((header, index) => String(existingHeaders[index] || '').trim() !== header);

  if (needsHeaderUpdate) {
    await sheets.spreadsheets.values.update({
      spreadsheetId,
      range: `${quoteTab(tabName)}!A1:${SHEET_LAST_COLUMN}1`,
      valueInputOption: 'USER_ENTERED',
      requestBody: {
        values: [expected],
      },
    });
  }

  const sheetId = tabs.get(tabName);
  if (sheetId == null) throw new Error(`sheet tab not found: ${tabName}`);
  return sheetId;
}

export async function ensureLedgerTab(
  spreadsheetId: string,
  tabName: string,
  serviceAccountJson?: string
): Promise<void> {
  if (!spreadsheetId || !tabName) return;
  const sheets = createSheetsClient(serviceAccountJson);
  await ensureTabWithHeaders(sheets, spreadsheetId, tabName);
}

export async function renameLedgerTab(
  spreadsheetId: string,
  fromTab: string,
  toTab: string,
  serviceAccountJson?: string
): Promise<void> {
  if (!spreadsheetId || !fromTab || !toTab || fromTab === toTab) return;
  const sheets = createSheetsClient(serviceAccountJson);
  const tabs = await listTabTitles(sheets, spreadsheetId);
  const fromId = tabs.get(fromTab);
  if (fromId == null || tabs.has(toTab)) {
    await ensureTabWithHeaders(sheets, spreadsheetId, toTab);
    return;
  }
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: [
        {
          updateSheetProperties: {
            properties: { sheetId: fromId, title: toTab },
            fields: 'title',
          },
        },
      ],
    },
  });
}

function quoteTab(tabName: string): string {
  return `'${tabName.replace(/'/g, "''")}'`;
}

/** 이 예약의 줄을 찾을 A열 값들 — 문서 id + 이번에 쓸 A열 값(예약번호 주인이면 AP-…) */
export function rowKeysOf(reservationId: string, rowValues: string[]): string[] {
  const key = String(rowValues[0] || '').trim();
  return key && key !== reservationId ? [reservationId, key] : [reservationId];
}

/**
 * A열에 예약번호(AP-…)를 써도 되는지 — 같은 번호를 가진 예약 중 가장 먼저 만든 예약일 때만.
 * 예약번호는 손님 쪽에서 만들어 겹칠 수 있으므로(연도 없음·중복 확인 못 할 때도 있음) 남의 줄을 덮지 않게 한다.
 * 조회 실패는 그대로 던진다(다음 차례에 다시) — 문서 id로 바꿔 쓰면 같은 예약 줄이 두 개 생길 수 있어서.
 */
export async function bookingNoKeyFor(
  reservationId: string,
  data: Record<string, unknown>
): Promise<boolean> {
  const no = validBookingNo(data);
  if (!no) return false;
  const snap = await admin
    .firestore()
    .collection('reservations')
    .where('bookingNo', '==', no)
    .limit(20)
    .get();
  const docs = snap.docs.map((d) => {
    const created = d.createTime?.toMillis?.();
    const fallback = Date.parse(String(d.get('createdAt') || ''));
    return {
      id: d.id,
      createdMs: Number.isFinite(created) ? Number(created) : Number.isFinite(fallback) ? fallback : Number.MAX_SAFE_INTEGER,
    };
  });
  if (!docs.some((d) => d.id === reservationId)) return false;
  return bookingNoOwner(docs) === reservationId;
}

/** A열(예약ID)에서 해당 예약 행 번호들 (1-based, 헤더 제외). 문서 id·예약번호 어느 쪽으로 적혀 있어도 찾는다 */
async function findRowsByReservationId(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
  keys: string[]
): Promise<number[]> {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${quoteTab(tabName)}!A:A`,
  });
  const values = res.data.values || [];
  const rows: number[] = [];
  values.forEach((row, idx) => {
    if (idx === 0) return; // header
    if (keys.includes(String(row[0] || '').trim())) {
      rows.push(idx + 1);
    }
  });
  return rows;
}

async function deleteSheetRows(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  sheetId: number,
  rowNumbers: number[]
): Promise<void> {
  if (rowNumbers.length === 0) return;
  // 아래에서부터 삭제해야 인덱스가 안 밀림
  const sorted = [...rowNumbers].sort((a, b) => b - a);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: sorted.map((rowNumber) => ({
        deleteDimension: {
          range: {
            sheetId,
            dimension: 'ROWS',
            startIndex: rowNumber - 1,
            endIndex: rowNumber,
          },
        },
      })),
    },
  });
}

export async function fetchCustomerVisitCount(
  phone: unknown,
  companyId: unknown
): Promise<number | null> {
  const phoneKey = normalizePhoneDigits(phone);
  const company = String(companyId || '').trim().toLowerCase();
  if (!phoneKey || phoneKey.length < 10 || !company) return null;
  try {
    const snap = await admin.firestore().doc(`customers/${phoneKey}`).get();
    const visits = snap.data()?.visits;
    if (!visits || typeof visits !== 'object') return null;
    const n = (visits as Record<string, unknown>)[company];
    return typeof n === 'number' && Number.isFinite(n) ? n : 0;
  } catch {
    return null;
  }
}

async function appendReservationRow(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
  rowValues: string[]
): Promise<number> {
  const res = await sheets.spreadsheets.values.append({
    spreadsheetId,
    range: `${quoteTab(tabName)}!A:${SHEET_LAST_COLUMN}`,
    valueInputOption: 'USER_ENTERED',
    insertDataOption: 'INSERT_ROWS',
    requestBody: {
      values: [rowValues],
    },
  });

  const row = parseRowFromUpdatedRange(res.data.updates?.updatedRange);
  if (!row) {
    throw new Error(`could not parse appended row from ${res.data.updates?.updatedRange}`);
  }
  return row;
}

/** 예약ID가 있으면 그 줄을 고치고, 없으면 한 줄 추가한다. */
async function upsertReservationRow(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
  reservationId: string,
  rowValues: string[]
): Promise<void> {
  const sheetId = await ensureTabWithHeaders(sheets, spreadsheetId, tabName);
  const keys = rowKeysOf(reservationId, rowValues);
  let matchedRows = await findRowsByReservationId(sheets, spreadsheetId, tabName, keys);
  if (matchedRows.length === 0) {
    await appendReservationRow(sheets, spreadsheetId, tabName, rowValues);
    matchedRows = await findRowsByReservationId(sheets, spreadsheetId, tabName, keys);
  } else {
    await updateReservationRow(sheets, spreadsheetId, tabName, matchedRows[0], rowValues);
  }
  if (matchedRows.length > 1) {
    await deleteSheetRows(sheets, spreadsheetId, sheetId, matchedRows.slice(1));
  }
}

async function updateReservationRow(
  sheets: sheets_v4.Sheets,
  spreadsheetId: string,
  tabName: string,
  rowNumber: number,
  rowValues: string[]
): Promise<void> {
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range: `${quoteTab(tabName)}!A${rowNumber}:${SHEET_LAST_COLUMN}${rowNumber}`,
    valueInputOption: 'USER_ENTERED',
    requestBody: {
      values: [rowValues],
    },
  });
}

const SYNC_SKIP_FIELDS = new Set([
  'sheetsArchive',
  'sheetsSyncInProgress',
  'sheetsSyncPending',
  'sheetsSyncPendingAt',
  'alimtalkSent',
  'updatedAt',
  'updatedBy',
  'flightTracking',
  'dataPurgeAt',
  'storagePurgeAt',
  'completedOutAt',
]);

export function shouldSyncReservationToSheets(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined
): boolean {
  if (!after) return false;
  if (!before) return true;

  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const key of keys) {
    if (SYNC_SKIP_FIELDS.has(key)) continue;
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) return true;
  }
  return false;
}

export function resolveArchiveSpreadsheetId(data: Record<string, unknown>): string {
  const shared =
    process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || DEFAULT_SPREADSHEET_ID;
  if (!isWawaSheetCompany(data)) return shared;
  return process.env.GOOGLE_SHEETS_SPREADSHEET_ID_WAWA?.trim() || WAWA_SPREADSHEET_ID;
}

export function buildSheetsConfigFromEnv(): SheetsArchiveConfig | null {
  if (process.env.SHEETS_ARCHIVE_ENABLED !== 'true') return null;

  const serviceAccountJson = process.env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON?.trim();

  return {
    spreadsheetId: process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || DEFAULT_SPREADSHEET_ID,
    ...(serviceAccountJson ? { serviceAccountJson } : {}),
  };
}

export interface SheetTarget {
  spreadsheetId: string;
  tab: string;
}

/**
 * 예약이 들어갈 시트 위치.
 * - primary: 대표 위치(업체 파일, 에어픽 손님 예약은 에어픽 공용 장부의 업체 탭)
 * - owned: 업체 장부. primary와 다르면 한 줄 더 복사한다
 */
export async function resolveReservationSheetTargets(
  data: Record<string, unknown>
): Promise<{ primary: SheetTarget; owned: SheetTarget | null }> {
  const sharedId =
    process.env.GOOGLE_SHEETS_SPREADSHEET_ID?.trim() || DEFAULT_SPREADSHEET_ID;
  const owned = await ledgerTargetForReservation(data);
  const source = resolveBookingSource(
    typeof data.createdBy === 'string' ? data.createdBy : null,
    data
  );
  const primary =
    owned && source !== 'airpick-b2c'
      ? { spreadsheetId: owned.spreadsheetId, tab: owned.tab }
      : { spreadsheetId: sharedId, tab: resolveSheetTabName(data) };
  return { primary, owned };
}

/**
 * 예약 1건 = 시트 1행.
 * - 예약ID로 기존 행 검색 후 있으면 업데이트
 * - 중복 행이 있으면 첫 행만 남기고 삭제
 * - 없으면 append
 */
export async function syncReservationToSheets(
  reservationId: string,
  data: Record<string, unknown>,
  config: SheetsArchiveConfig
): Promise<SheetsArchiveMeta | null> {
  const sheets = createSheetsClient(config.serviceAccountJson || undefined);
  const { primary, owned } = await resolveReservationSheetTargets(data);
  const { spreadsheetId, tab: tabName } = primary;
  const visitCount = await fetchCustomerVisitCount(data.phone, data.companyId);
  const bookingNoKey = await bookingNoKeyFor(reservationId, data);
  const placeExtras = await sheetPlaceExtras(data);
  const rowValues = buildReservationSheetRow(reservationId, data, { visitCount, bookingNoKey, ...placeExtras });
  const rowKeys = rowKeysOf(reservationId, rowValues);
  const sheetId = await ensureTabWithHeaders(sheets, spreadsheetId, tabName);

  const existing = data.sheetsArchive as SheetsArchiveMeta | undefined;

  // 1) 시트에서 예약ID로 실제 행 찾기 (레이스로 중복 append된 경우 대비)
  let matchedRows = await findRowsByReservationId(
    sheets,
    spreadsheetId,
    tabName,
    rowKeys
  );

  let rowNumber: number;

  if (matchedRows.length > 0) {
    rowNumber = matchedRows[0];
    await updateReservationRow(sheets, spreadsheetId, tabName, rowNumber, rowValues);

    // 중복 행 제거 (2번째 이후)
    if (matchedRows.length > 1) {
      await deleteSheetRows(sheets, spreadsheetId, sheetId, matchedRows.slice(1));
      // 삭제 후 행 번호가 바뀔 수 있어 다시 조회
      matchedRows = await findRowsByReservationId(
        sheets,
        spreadsheetId,
        tabName,
        rowKeys
      );
      rowNumber = matchedRows[0] || rowNumber;
      await updateReservationRow(sheets, spreadsheetId, tabName, rowNumber, rowValues);
    }
  } else {
    // 예약ID가 시트에 없으면 새 줄로 추가한다. 예전에 저장한 행 번호는 줄이 지워지거나
    // 밀리면 다른 예약 줄을 덮어쓸 수 있어 쓰지 않는다.
    rowNumber = await appendReservationRow(sheets, spreadsheetId, tabName, rowValues);

    // append 직후 레이스로 또 들어갔는지 한 번 더 정리
    matchedRows = await findRowsByReservationId(
      sheets,
      spreadsheetId,
      tabName,
      rowKeys
    );
    if (matchedRows.length > 1) {
      rowNumber = matchedRows[0];
      await updateReservationRow(sheets, spreadsheetId, tabName, rowNumber, rowValues);
      await deleteSheetRows(sheets, spreadsheetId, sheetId, matchedRows.slice(1));
      matchedRows = await findRowsByReservationId(
        sheets,
        spreadsheetId,
        tabName,
        rowKeys
      );
      rowNumber = matchedRows[0] || rowNumber;
    }
  }

  // 탭이 바뀐 경우(예: 예전 와와홈 → 와와) 이전 탭에 남은 동일 예약ID 행 제거
  const previousTab =
    existing?.spreadsheetId === spreadsheetId &&
    typeof existing?.tab === 'string' &&
    existing.tab.trim() &&
    existing.tab !== tabName
      ? existing.tab.trim()
      : null;
  if (previousTab) {
    try {
      const oldTabs = await listTabTitles(sheets, spreadsheetId);
      const oldSheetId = oldTabs.get(previousTab);
      if (oldSheetId != null) {
        const oldRows = await findRowsByReservationId(
          sheets,
          spreadsheetId,
          previousTab,
          rowKeys
        );
        if (oldRows.length > 0) {
          await deleteSheetRows(sheets, spreadsheetId, oldSheetId, oldRows);
        }
      }
    } catch (err) {
      console.warn('[sheets] previous tab cleanup failed', {
        reservationId,
        previousTab,
        tabName,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 업체 파일을 나눈 뒤, 예전 장부에 남은 같은 예약 행은 지운다.
  const previousFileId =
    existing?.spreadsheetId && existing.spreadsheetId !== spreadsheetId
      ? existing.spreadsheetId
      : null;
  const previousFileTab =
    previousFileId && typeof existing?.tab === 'string' ? existing.tab.trim() : '';
  if (previousFileId && previousFileTab) {
    try {
      const oldTabs = await listTabTitles(sheets, previousFileId);
      const oldSheetId = oldTabs.get(previousFileTab);
      if (oldSheetId != null) {
        const oldRows = await findRowsByReservationId(
          sheets,
          previousFileId,
          previousFileTab,
          rowKeys
        );
        if (oldRows.length > 0) {
          await deleteSheetRows(sheets, previousFileId, oldSheetId, oldRows);
        }
      }
    } catch (err) {
      console.warn('[sheets] previous spreadsheet cleanup failed', {
        reservationId,
        previousFileId,
        previousFileTab,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (owned && (spreadsheetId !== owned.spreadsheetId || tabName !== owned.tab)) {
    await upsertReservationRow(sheets, owned.spreadsheetId, owned.tab, reservationId, rowValues);
  }

  return {
    spreadsheetId: spreadsheetId,
    tab: tabName,
    row: rowNumber,
    syncedAt: new Date().toISOString(),
  };
}
