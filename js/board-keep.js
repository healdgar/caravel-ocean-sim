// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A founded world as the traveller left it. The model lives on while a port is in sight and while the ship is away
// (js/board-life.js); what it builds, burns and rebuilds in that time is not altered before the traveller's eyes.
// Instead the world is kept here as it stands: the model's own save of everything, and its board as this game reads
// it. When the port's land is next laid (on return, or the next time the game is opened) it is laid from the board
// that was kept, with the new roads, houses, mills, ruins and works in hand the model has made since; and the model
// is taken up again from the world that was kept, not from its founding.
//
// A kept world belongs to a calendar: the career's, or, where no career is being played (a stage link, a new voyage
// beside a save), that visit's alone. The career's is never written by a visit, and a visit reads only what it kept
// itself. Neither is taken up on a date earlier than its own day: a world from after today is another voyage's.
import { BOARD_KEEP_DAYS, boardDayOf, boardEpochYear } from './board-life.js';
import { resolveBakedBoardYear } from './board-model.js';

export const BOARD_KEEP_DB = 'waterworld-boards', BOARD_KEEP_STORE = 'kept';
export const BOARD_KEEP_CAREER = 'career';
// Cap retained frozen world blobs in IndexedDB so multi-region warps never exhaust browser storage quota.
export const BOARD_KEEP_MAX_ENTRIES = 4;

export const boardKeepCareerKey = (port) => `${port}:career`;
export const boardKeepKey = (port, year, clock = BOARD_KEEP_CAREER) => {
  const keepYear = resolveBakedBoardYear(port, year) ?? year;
  return `${port}:${keepYear}:${clock === BOARD_KEEP_CAREER ? 'career' : 'visit'}`;
};
export function boardKeepDescriptor({ port, year, program, clock = BOARD_KEEP_CAREER }) {
  const epochYear = resolveBakedBoardYear(port, year);
  const keepYear = epochYear ?? year;
  return {
    db: BOARD_KEEP_DB,
    store: BOARD_KEEP_STORE,
    port,
    year: keepYear,
    program,
    clock,
    key: `${port}:${keepYear}:${clock === BOARD_KEEP_CAREER ? 'career' : 'visit'}`,
    careerKey: clock === BOARD_KEEP_CAREER && epochYear == null ? boardKeepCareerKey(port) : null,
  };
}
// What makes a kept board one this game can still lay: the parts of its record, by name.
export const boardShape = (board) => board ? `${board.version}:${Object.keys(board).sort().join(',')}:${Object.keys(board.buildings ?? {}).sort().join(',')}:${Object.keys(board.works ?? {}).sort().join(',')}` : '';

// The record a port's land is laid from on the game's date `dateMs`: its baked record as founded, or, where a world
// was kept that this program saved, whose board is of the shape the founding one has and whose day is not after that
// date (but for the days a keeping may run ahead of a save), the same with the kept board in place of the founded.
export function boardAsKept(baked, kept, dateMs = null) {
  if (!baked?.board || !kept?.board || !baked.world || !Number.isFinite(dateMs)) return baked ?? null;
  if (kept.port !== baked.port || kept.year !== baked.year || kept.program !== baked.world.program || kept.shape !== boardShape(baked.board)) return baked;
  if (kept.board.span !== baked.board.span || !(kept.day >= baked.world.day)) return baked;
  if (kept.day > boardDayOf(dateMs, boardEpochYear(baked.world)) + BOARD_KEEP_DAYS) return baked;
  return { ...baked, board: kept.board, lived: { day: kept.day, days: kept.day - baked.world.day, keptAt: kept.keptAt ?? null } };
}

function isBoardKeepQuotaError(fault) {
  if (!fault) return false;
  const name = String(fault.name || '');
  const msg = String(fault.message || fault || '');
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || /quota/i.test(msg);
}

function boardKeepReq(req) {
  return new Promise((resolve, reject) => {
    if (!req || typeof req !== 'object') { resolve(null); return; }
    if ('onsuccess' in req || 'onerror' in req) {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      // Synchronous test mocks populate `result` immediately without firing callbacks.
      if (req.result !== undefined && req.readyState === undefined) resolve(req.result);
    } else {
      resolve(req.result ?? null);
    }
  });
}

function boardKeepOpen(idb) {
  return new Promise((resolve, reject) => {
    const asked = idb.open(BOARD_KEEP_DB, 1);
    asked.onupgradeneeded = () => { if (!asked.result.objectStoreNames.contains(BOARD_KEEP_STORE)) asked.result.createObjectStore(BOARD_KEEP_STORE); };
    asked.onsuccess = () => resolve(asked.result);
    asked.onerror = () => reject(asked.error);
    asked.onblocked = () => reject(new Error('The kept boards are held open elsewhere'));
  });
}
async function boardKeepDo(idb, mode, work) {
  const db = await boardKeepOpen(idb);
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(BOARD_KEEP_STORE, mode), asked = work(tx.objectStore(BOARD_KEEP_STORE));
      tx.oncomplete = () => resolve(asked?.result ?? null);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('The kept board could not be reached'));
    });
  } finally { db.close(); }
}
const boardKeepStore = (idb) => idb ?? (typeof indexedDB === 'undefined' ? null : indexedDB);

// Reads all keys & timestamps from the kept store (when supported by the IDB implementation) and deletes the oldest
// full world blobs + their career pointers so the store stays within `maxEntries`.
async function pruneKeptBoards(idb, { keepKeys = [], maxEntries = BOARD_KEEP_MAX_ENTRIES, dropAllOther = false } = {}) {
  const db = await boardKeepOpen(idb);
  try {
    const meta = await new Promise((resolve) => {
      const tx = db.transaction(BOARD_KEEP_STORE, 'readonly');
      const rows = tx.objectStore(BOARD_KEEP_STORE);
      if (typeof rows.openCursor !== 'function' && typeof rows.getAllKeys !== 'function') { resolve(null); return; }
      const entries = [];
      if (typeof rows.openCursor === 'function') {
        const curReq = rows.openCursor();
        curReq.onsuccess = () => {
          const cur = curReq.result;
          if (!cur) { resolve(entries); return; }
          const v = cur.value;
          entries.push({ key: cur.key, isRef: Boolean(v?.__ref), ref: v?.__ref ?? null, keptAt: Number(v?.keptAt) || 0 });
          cur.continue();
        };
        curReq.onerror = () => resolve(null);
      } else {
        boardKeepReq(rows.getAllKeys()).then((keys) => {
          if (!Array.isArray(keys)) { resolve(null); return; }
          const pending = keys.map((key) => boardKeepReq(rows.get(key)).then((v) => ({
            key, isRef: Boolean(v?.__ref), ref: v?.__ref ?? null, keptAt: Number(v?.keptAt) || 0,
          })).catch(() => null));
          Promise.all(pending).then((list) => resolve(list.filter(Boolean)));
        }).catch(() => resolve(null));
      }
    });
    if (!meta || !meta.length) return 0;
    const protect = new Set(keepKeys.filter(Boolean));
    const fullEntries = meta.filter((e) => !e.isRef && !protect.has(e.key)).sort((a, b) => a.keptAt - b.keptAt);
    const keepOtherBudget = dropAllOther ? 0 : Math.max(0, maxEntries - 1);
    const evictCount = Math.max(0, fullEntries.length - keepOtherBudget);
    const toDelete = new Set();
    for (let i = 0; i < evictCount; i++) toDelete.add(fullEntries[i].key);
    for (const e of meta) {
      if (e.isRef && !protect.has(e.key) && (dropAllOther || toDelete.has(e.ref))) toDelete.add(e.key);
    }
    if (!toDelete.size) return 0;
    await new Promise((resolve, reject) => {
      const tx = db.transaction(BOARD_KEEP_STORE, 'readwrite');
      const rows = tx.objectStore(BOARD_KEEP_STORE);
      if (typeof rows.delete === 'function') {
        for (const k of toDelete) rows.delete(k);
      } else if (dropAllOther && typeof rows.clear === 'function') {
        rows.clear();
      }
      tx.oncomplete = () => resolve(toDelete.size);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Could not prune kept boards'));
    });
    return toDelete.size;
  } catch {
    return 0;
  } finally {
    db.close();
  }
}

// Keep a world: `{port, year, program, day, board, world, clock}` with `world` the bytes the model froze and `clock`
// the calendar it belongs to (the career's if none is named). Resolves true when kept, false where nothing can be
// kept (no store, or it refused). Automatically prunes oldest worlds (LRU) and retries cleanly on QuotaExceededError.
export async function keepBoard(record, idb = null, { maxEntries = BOARD_KEEP_MAX_ENTRIES } = {}) {
  const store = boardKeepStore(idb);
  if (!store || !record?.board || !record.world) return false;
  const spec = boardKeepDescriptor({ port: record.port, year: record.year, program: record.program, clock: record.clock ?? BOARD_KEEP_CAREER });
  const now = Date.now();
  const entry = { ...record, year: spec.year, clock: spec.clock, shape: boardShape(record.board), keptAt: now };
  // Store a tiny reference pointer under `careerKey` instead of duplicating the multi-megabyte frozen world blob.
  const careerRef = spec.careerKey
    ? { __ref: spec.key, port: record.port, year: spec.year, clock: spec.clock, keptAt: now }
    : null;
  const writeOnce = () => boardKeepDo(store, 'readwrite', (kept) => {
    const req = kept.put(entry, spec.key);
    if (spec.careerKey && careerRef) kept.put(careerRef, spec.careerKey);
    return req;
  });

  await pruneKeptBoards(store, { keepKeys: [spec.key, spec.careerKey], maxEntries });
  try {
    await writeOnce();
    return true;
  } catch (fault) {
    if (isBoardKeepQuotaError(fault)) {
      const evicted = await pruneKeptBoards(store, { keepKeys: [spec.key, spec.careerKey], maxEntries: 1, dropAllOther: true });
      if (evicted === 0) {
        try { await boardKeepDo(store, 'readwrite', (kept) => kept.clear?.()); } catch {}
      }
      try {
        await writeOnce();
        return true;
      } catch (retryFault) {
        if (!isBoardKeepQuotaError(retryFault)) console.warn('The board was not kept:', retryFault);
        return false;
      }
    }
    console.warn('The board was not kept:', fault);
    return false;
  }
}
// The world kept for a port and year by the calendar `clock` (the career's if none is named), or null.
export async function keptBoard(port, year, { clock = BOARD_KEEP_CAREER, idb = null } = {}) {
  const store = boardKeepStore(idb);
  if (!store) return null;
  try {
    const kept = await boardKeepDo(store, 'readonly', (rows) => rows.get(boardKeepKey(port, year, clock)));
    if (kept && !kept.__ref && (kept.clock ?? BOARD_KEEP_CAREER) === clock) return kept;
    if (clock === BOARD_KEEP_CAREER && resolveBakedBoardYear(port, year) == null) {
      let career = await boardKeepDo(store, 'readonly', (rows) => rows.get(boardKeepCareerKey(port)));
      if (career?.__ref) {
        career = await boardKeepDo(store, 'readonly', (rows) => rows.get(career.__ref));
      }
      const targetYear = year == null || year === '' ? NaN : Number(year);
      if (career && career.port === port && (career.clock ?? BOARD_KEEP_CAREER) === clock && (!Number.isFinite(targetYear) || !(career.year > targetYear))) {
        return career;
      }
    }
    return null;
  } catch { return null; }
}
// Forget every kept world: a new career begins from each port's founding.
export async function forgetKeptBoards(idb = null) {
  const store = boardKeepStore(idb);
  if (!store) return false;
  try { await boardKeepDo(store, 'readwrite', (kept) => kept.clear()); return true; } catch { return false; }
}
