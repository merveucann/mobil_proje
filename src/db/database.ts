import * as SQLite from 'expo-sqlite';

import type {
  ReportResponse,
  SavedSimulation,
  SavedSimulationStatus,
  SimulationState,
} from '@/types/simulation';

interface SimulationRow {
  id: number;
  title: string;
  category: string;
  note: string;
  status: string;
  current_day: number;
  max_steps: number;
  starting_budget: number;
  current_cash: number;
  net_profit: number;
  final_score: number | null;
  grade: string | null;
  state_json: string;
  report_json: string | null;
  created_at: string;
  updated_at: string;
}

interface SettingRow {
  value: string;
}

let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function getDb(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await SQLite.openDatabaseAsync('stresscore.db');
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS simulations (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT NOT NULL,
          category TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'DEVAM',
          current_day INTEGER NOT NULL DEFAULT 0,
          max_steps INTEGER NOT NULL DEFAULT 15,
          starting_budget REAL NOT NULL,
          current_cash REAL NOT NULL,
          net_profit REAL NOT NULL DEFAULT 0,
          final_score REAL,
          grade TEXT,
          state_json TEXT NOT NULL,
          report_json TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL
        );
      `);
      return db;
    })();
  }
  return dbPromise;
}

function resolveStatus(state: SimulationState): SavedSimulationStatus {
  if (state.bankruptcy) return 'IFLAS';
  if (state.win) return 'KAZANDI';
  if (state.is_game_over) return 'BITTI';
  return 'DEVAM';
}

function parseStateJson(raw: string, id: number): SimulationState {
  try {
    return JSON.parse(raw) as SimulationState;
  } catch {
    throw new Error(`Bozuk state_json (id=${id})`);
  }
}

function parseReportJson(raw: string | null): ReportResponse | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as ReportResponse;
  } catch {
    return null;
  }
}

function mapRow(row: SimulationRow): SavedSimulation {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    note: row.note,
    status: row.status as SavedSimulationStatus,
    current_day: row.current_day,
    max_steps: row.max_steps,
    starting_budget: row.starting_budget,
    current_cash: row.current_cash,
    net_profit: row.net_profit,
    final_score: row.final_score,
    grade: row.grade,
    state: parseStateJson(row.state_json, row.id),
    report: parseReportJson(row.report_json),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// CREATE — Yeni simülasyon kaydı oluşturur
export async function createSimulation(params: {
  title: string;
  category: string;
  note?: string;
  state: SimulationState;
}): Promise<number> {
  const db = await getDb();
  const now = new Date().toISOString();
  const status = resolveStatus(params.state);

  const result = await db.runAsync(
    `INSERT INTO simulations (
      title, category, note, status, current_day, max_steps,
      starting_budget, current_cash, net_profit, state_json,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.title.trim() || `${params.category} Simülasyonu`,
      params.category,
      (params.note ?? '').trim(),
      status,
      params.state.step,
      params.state.max_steps,
      params.state.total_budget,
      params.state.current_cash,
      params.state.net_profit,
      JSON.stringify(params.state),
      now,
      now,
    ],
  );

  return result.lastInsertRowId;
}

// READ (List) — Tüm kayıtları en son güncellenene göre listeler; bozuk tekil kayıt listeyi düşürmez
export async function listSimulations(): Promise<SavedSimulation[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<SimulationRow>(
    'SELECT * FROM simulations ORDER BY updated_at DESC',
  );
  const items: SavedSimulation[] = [];
  for (const row of rows) {
    try {
      items.push(mapRow(row));
    } catch {
      // Bozuk tekil satırı atla
    }
  }
  return items;
}

// READ (Single) — Tekil simülasyon kaydını getirir
export async function getSimulationById(id: number): Promise<SavedSimulation | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<SimulationRow>(
    'SELECT * FROM simulations WHERE id = ?',
    [id],
  );
  if (!row) return null;
  try {
    return mapRow(row);
  } catch {
    return null;
  }
}

// UPDATE (Meta) — Başlık ve kullanıcı notunu günceller
export async function updateSimulationMeta(
  id: number,
  updates: { title: string; note: string },
): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  await db.runAsync(
    'UPDATE simulations SET title = ?, note = ?, updated_at = ? WHERE id = ?',
    [updates.title.trim(), updates.note.trim(), now, id],
  );
}

// UPDATE (Progress) — Gün sonu durumunu ve isteğe bağlı karne sonucunu günceller
export async function updateSimulationProgress(
  id: number,
  state: SimulationState,
  reportData?: ReportResponse | null,
): Promise<void> {
  const db = await getDb();
  const now = new Date().toISOString();
  const status = resolveStatus(state);

  const finalScore =
    typeof reportData?.report?.final_score === 'number'
      ? reportData.report.final_score
      : null;
  const grade =
    typeof reportData?.report?.grade === 'string' ? reportData.report.grade : null;

  if (reportData) {
    await db.runAsync(
      `UPDATE simulations
       SET status = ?, current_day = ?, current_cash = ?, net_profit = ?,
           final_score = ?, grade = ?, state_json = ?, report_json = ?, updated_at = ?
       WHERE id = ?`,
      [
        status,
        state.step,
        state.current_cash,
        state.net_profit,
        finalScore,
        grade,
        JSON.stringify(state),
        JSON.stringify(reportData),
        now,
        id,
      ],
    );
    return;
  }

  await db.runAsync(
    `UPDATE simulations
     SET status = ?, current_day = ?, current_cash = ?, net_profit = ?,
         state_json = ?, updated_at = ?
     WHERE id = ?`,
    [
      status,
      state.step,
      state.current_cash,
      state.net_profit,
      JSON.stringify(state),
      now,
      id,
    ],
  );
}

// DELETE — Simülasyon kaydını siler
export async function deleteSimulation(id: number): Promise<void> {
  const db = await getDb();
  await db.runAsync('DELETE FROM simulations WHERE id = ?', [id]);
}

// Ayar okuma / yazma (API adresi, aktif simülasyon id, bildirim tercihi vb.)
export async function getSetting(key: string): Promise<string | null> {
  const db = await getDb();
  const row = await db.getFirstAsync<SettingRow>(
    'SELECT value FROM app_settings WHERE key = ?',
    [key],
  );
  return row ? row.value : null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = await getDb();
  await db.runAsync(
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [key, value],
  );
}