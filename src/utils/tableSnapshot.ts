import * as XLSX from 'xlsx';

export interface TableSnapshotSheet {
  name: string;
  gid?: string;
  columns: string[];
  rows: string[][];
  total_rows: number;
  total_cols: number;
}

export interface TableSnapshot {
  source: 'google_sheets' | 'file';
  title: string;
  sheets: TableSnapshotSheet[];
  fetched_at: string;
}

/**
 * Parses raw CSV content into a structured TableSnapshot.
 * Limits: up to 200 rows and 30 columns per sheet, cell values truncated to 200 chars.
 */
export function parseCsvToTableSnapshot(
  csvContent: string,
  title: string,
  gid?: string,
  source: 'google_sheets' | 'file' = 'google_sheets'
): TableSnapshot {
  const workbook = XLSX.read(csvContent, { type: 'string' });
  const sheetNames = workbook.SheetNames || ['Sheet1'];
  const sheets: TableSnapshotSheet[] = [];

  for (const sheetName of sheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;

    const rawMatrix: unknown[][] = XLSX.utils.sheet_to_json(worksheet, {
      header: 1,
      defval: '',
      blankrows: false,
    }) as unknown[][];

    if (!rawMatrix || rawMatrix.length === 0) {
      sheets.push({
        name: sheetName,
        gid,
        columns: [],
        rows: [],
        total_rows: 0,
        total_cols: 0,
      });
      continue;
    }

    const formattedMatrix = rawMatrix.map((row) =>
      (Array.isArray(row) ? row : []).map((cell) => {
        const str = cell === null || cell === undefined ? '' : String(cell);
        return str.length > 200 ? str.slice(0, 200) : str;
      })
    );

    const firstRow = formattedMatrix[0] || [];
    const rawColumns = firstRow.map((c, i) => (c.trim() ? c.trim() : `Column ${i + 1}`));
    const rawDataRows = formattedMatrix.slice(1);

    const total_rows = rawDataRows.length;
    const maxRowCols = rawDataRows.reduce((max, r) => Math.max(max, r.length), 0);
    const total_cols = Math.max(rawColumns.length, maxRowCols);

    const columns = rawColumns.slice(0, 30);
    const rows = rawDataRows.slice(0, 200).map((row) => {
      const sliced = row.slice(0, 30);
      while (sliced.length < columns.length) {
        sliced.push('');
      }
      return sliced;
    });

    sheets.push({
      name: sheetName,
      gid,
      columns,
      rows,
      total_rows,
      total_cols,
    });
  }

  return {
    source,
    title,
    sheets,
    fetched_at: new Date().toISOString(),
  };
}

/**
 * Parses binary buffer of xlsx/xls/csv into a TableSnapshot.
 * Limits: up to 5 sheets, up to 200 rows and 30 columns per sheet, cell values truncated to 200 chars.
 */
export function parseBufferToTableSnapshot(
  buffer: Buffer | Uint8Array,
  title: string,
  source: 'google_sheets' | 'file' = 'file'
): TableSnapshot {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetNames = workbook.SheetNames || ['Sheet1'];
  const sheets: TableSnapshotSheet[] = [];

  // Limit to up to 5 sheets
  const sheetsToProcess = sheetNames.slice(0, 5);

  for (const sheetName of sheetsToProcess) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;

    const rawMatrix: unknown[][] = XLSX.utils.sheet_to_json(worksheet, {
      header: 1,
      defval: '',
      blankrows: false,
    }) as unknown[][];

    if (!rawMatrix || rawMatrix.length === 0) {
      sheets.push({
        name: sheetName,
        columns: [],
        rows: [],
        total_rows: 0,
        total_cols: 0,
      });
      continue;
    }

    const formattedMatrix = rawMatrix.map((row) =>
      (Array.isArray(row) ? row : []).map((cell) => {
        const str = cell === null || cell === undefined ? '' : String(cell);
        return str.length > 200 ? str.slice(0, 200) : str;
      })
    );

    const firstRow = formattedMatrix[0] || [];
    const rawColumns = firstRow.map((c, i) => (c.trim() ? c.trim() : `Column ${i + 1}`));
    const rawDataRows = formattedMatrix.slice(1);

    const total_rows = rawDataRows.length;
    const maxRowCols = rawDataRows.reduce((max, r) => Math.max(max, r.length), 0);
    const total_cols = Math.max(rawColumns.length, maxRowCols);

    const columns = rawColumns.slice(0, 30);
    const rows = rawDataRows.slice(0, 200).map((row) => {
      const sliced = row.slice(0, 30);
      while (sliced.length < columns.length) {
        sliced.push('');
      }
      return sliced;
    });

    sheets.push({
      name: sheetName,
      columns,
      rows,
      total_rows,
      total_cols,
    });
  }

  return {
    source,
    title,
    sheets,
    fetched_at: new Date().toISOString(),
  };
}
