// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// The founded world, alive in play. A port's country is Castle and Commons' whole model: its households, markets,
// great houses, church, armies and annals. The game takes up the world frozen at its founding (the model's own
// save of everything, assets/boards/*.world) in a worker, and lets it live a day for each day of this game's own
// calendar, at whatever pace the game keeps: at anchor, under sail, or at warp. What happens there is told as it
// happens, and every view and every command the model has is open to the game through `request`.
import { bakedWorldAsset } from './board-model.js';
import { openBoardWorker } from './board-worker.js';

// The model's year: four seasons of ninety days, spring first.
export const BOARD_YEAR_DAYS = 360;
// The model's day for a date of this game's calendar. Its year begins with spring, on the first of March, and its
// 360 days are spread over that year's true length; `epochYear` is the year its day 0 began.
export function boardDayOf(dateMs, epochYear) {
  return Math.floor(boardDayAt(dateMs, epochYear));
}
// The same, with the day's fraction: how far into the model's day a date of this game's calendar falls.
export function boardDayAt(dateMs, epochYear) {
  const year = new Date(dateMs).getUTCFullYear(), march = Date.UTC(year, 2, 1), spring = dateMs >= march ? year : year - 1;
  const from = Date.UTC(spring, 2, 1), to = Date.UTC(spring + 1, 2, 1);
  return Math.max(0, (spring - epochYear + (dateMs - from) / (to - from)) * BOARD_YEAR_DAYS);
}
// The year a frozen world's day 0 began, from the day and year it was frozen at.
export function boardEpochYear(world) { return world.year - Math.floor(world.day / BOARD_YEAR_DAYS); }

const BOARD_NEWS_KEPT = 2000;
// A living world is kept again (js/board-keep.js) once it has lived this many more days.
export const BOARD_KEEP_DAYS = 10;

// `baked` is a port's baked record (its board, the request that founded it, and what its frozen world is).
// `start()` takes the world up; `tick(dateMs)` is called as the game's date moves and lives the days it is behind,
// `stride` at a time, so a command or a question is never kept waiting long; `onNews(lines)` hears the annals as
// they are written ({day, date, cat, text}); `onState(state)` each change of state. Asleep until started, waking
// while the program and world are fetched and taken up, then alive; failed (with `error`) if they cannot be, in
// which case the board stands as it was founded and nothing else is lost. `kept()` answers the world as it was last
// kept for this port (js/board-keep.js), which is then taken up in place of the founding one; `keep(record)` keeps
// it, and is given the world as it stands every BOARD_KEEP_DAYS days it lives and whenever `life.keep()` is asked.
export function createBoardLife({ baked, fetchImpl = fetch, open = openBoardWorker, gpu = true, onNews = null, onNewsAll = null, onState = null, onFounded = null, stride = null, kept = null, keep = null, keepDirect = null, keepEvery = BOARD_KEEP_DAYS, climate = null, openingWeather = null }) {
  let world = baked?.world ?? null;
  const asset = world ? bakedWorldAsset(baked.port, baked.year) : null;
  const runtime = Boolean(baked?.runtime && baked?.request);
  let model = null, busy = false, told = world?.day ?? 0, keeping = null;
  let pendingMaritime = null, openingWeatherSettled = false;
  const life = {
    state: 'asleep', error: null, port: baked?.port ?? null, year: baked?.year ?? null,
    // The model's day now, the day the game's calendar asks for, and how many days it has lived here.
    day: world?.day ?? 0, wanted: world?.day ?? 0, lived: 0,
    get busy() { return busy; },
    // The day of the kept world it was taken up from (null if from its founding), and the day it was last kept at.
    resumed: null, keptDay: world?.day ?? 0,
    // The model's own word on the realm: date, monarch, treasury, people, war, feuds, plague, weather.
    status: null, news: [],
    start, tick, close, keep: keepNow,
    // Anything the model's keeper answers: 'view' {kind: bootstrap | landscape | summary | inspect | ui | overlay |
    // actors | household | plan-quote | storage-preview}, 'command', 'watch', 'advance', 'speed', 'pause', 'save'.
    request: (type, payload) => need().then(() => model.request(type, payload)),
    view: (kind, payload = {}) => life.request('view', { kind, ...payload }),
    command: (command) => life.request('command', command),
    // The model's panels: 'advisor-state', 'advisor-annals', 'advisor-find', 'advisor-inspect', 'advisor-panel',
    // 'advisor-persona', 'annals', 'crown', 'petitions', 'house-panel', 'reference', 'info'.
    panel: (panel, payload = {}) => life.view('ui', { panel, ...payload }),
    find: (name, n = 60) => life.panel('advisor-find', { name, n }),
    inspect: (code, full = false) => life.panel('advisor-inspect', { code, full }),
    annals: (payload = {}) => life.panel('advisor-annals', payload),
    // The whole display record of the world as it stands: every place, building, field, road, army, ship, caravan,
    // envoy, abbey and project the model would draw.
    record: () => life.view('bootstrap'),
    // The people of a place as they walk it now.
    people: (place, payload = {}) => life.view('actors', { si: place, ...payload }),
    // Who is about in a place (or `'all'` settlements on the board) today and the way each takes, by the model's own
    // plan of its townsfolk: the `most` who live nearest `focus` (metres on the board), and `others` more of its grown people by name.
    folk: (place = 'all', options = {}) => need().then(() => model.hook('folk', place, options)),
    // The soldiers of a place by the model's own rolls: whoever holds it, the hosts sheltering in it and the first
    // `most` of its watch, by name.
    watch: (place, options = {}) => need().then(() => model.hook('watch', place, options)),
    // Someone of a place goes to sea in the traveller's ship (the first mate), and is put ashore at home again. These
    // two are acts, not views: the model's world goes another way from the day of them.
    embark: (id) => need().then(() => model.hook('embark', id)),
    disembark: (id) => need().then(() => model.hook('disembark', id)),
    // The model's caravans on the road: each load's route (board metres), the days it left and is due, its mode, good
    // and wagons. Where one stands is that share of its route by the day (js/caravans.js works it out on the GPU).
    caravans: () => need().then(() => model.hook('caravans')),
    // Persistent manned river barges & boatman pilots from the canonical simulation (`W.riverBoats`).
    riverBoats: () => need().then(() => model.hook('riverBoats')),
    // Foreign merchant ships calling at the board's harbours (`W.ships`).
    ships: () => need().then(() => model.hook('ships')),
    // Live per-settlement livestock counts directly from Castle & Commons (`s.stores` / `s._owners`).
    herds: () => need().then(() => model.hook('herds')),
    // Live standing & field armies, commanders, named soldiers, noble houses, and active wars/feuds (`W.armies`).
    armies: () => need().then(() => model.hook('armies')),
    // Live commodity prices, available stock, and monthly demand at any settlement on the board.
    market: (place = 0) => need().then(() => model.hook('market', place)),
    // Unpadded read-only economic, demographic, traffic, and urban-fabric diagnostics from W.
    diagnostics: (place = 0) => need().then(() => model.hook('diagnostics', place)),
    // Execute a trade against the settlement's live market ledger and return the updated market snapshot.
    trade: (order) => need().then(() => model.hook('trade', order)),
    // Autonomous vessel telemetry: actual wind/weather progress, waits, arrivals, departures, and sinkings fed back into simTick.
    setMaritimeReport: (report) => { pendingMaritime = report; },
    pilotMaritime: (report) => need().then(() => model.hook('pilotMaritime', report)),
    // The model's day for a date of the game's calendar, with its fraction (null with no frozen world to count from).
    dayAt: (dateMs) => world && Number.isFinite(dateMs) ? boardDayAt(dateMs, boardEpochYear(world)) : null,
    // Anyone, by their number: the model's whole card of them, and what it links to.
    person: (id, full = true) => life.inspect('p' + id, full),
    // A building of the board by its place, kind (`arch`) and site (board metres, as the record gives them): the
    // model's whole card of it as it stands now, and what it links to; null if nothing of that kind stands there now.
    building: (place, x, z, arch, full = true) => need().then(() => model.hook('building', place, x, z, arch))
      .then((found) => found ? life.inspect(found.code, full).then((answer) => ({ ...answer, name: found.name })) : null),
    // This game's own report of the board (js/old-world-board.js stands it), and the whole world frozen as it is now.
    board: () => need().then(() => model.hook('board')),
    freeze: () => need().then(() => model.hook('freeze')),
  };
  // The port's climate (js/coastal-world.js, or a function answering it when the world wakes): the realm's wet days
  // rain or snow by its months' air, and its snow lies and melts by it (the model's setClimate).
  const giveClimate = async () => {
    const months = (typeof climate === 'function' ? climate() : climate)?.monthlyTempC;
    if (Array.isArray(months) && months.length === 12) await model.hook('setClimate', [...months]).catch(() => null);
  };
  const state = (next, error = null) => { life.state = next; life.error = error; try { onState?.(next, error); } catch (fault) { console.error(fault); } };
  const need = () => life.state === 'alive' ? Promise.resolve() : Promise.reject(new Error(`The board is ${life.state}`));

  async function start() {
    if (life.state !== 'asleep') return life;
    if (!runtime && (!world || !asset)) { state('failed', 'This port has no frozen world'); return life; }
    state('waking');
    try {
      // The world as the traveller left it, if this program kept one; else the world as it was founded (ahead of time or here).
      const left = kept ? await Promise.resolve().then(kept).catch(() => null) : null;
      if (runtime) {
        const keptBytes = left?.world && left.port === baked.port && (left.year === baked.year || ((left.clock ?? 'career') === 'career' && left.year <= baked.year)) ? new Uint8Array(left.world) : null;
        model = await open(baked.request, { world: keptBytes, fetchImpl, gpu });
        if (keptBytes && left.program && model.program !== left.program) {
          model.close();
          model = await open(baked.request, { world: null, fetchImpl, gpu });
        } else if (keptBytes) {
          life.resumed = left.day;
        }
        model.on.fault = (fault) => state('failed', String(fault?.error || fault));
        const summary = await model.ready;
        await giveClimate();
        const settledDay = Number.isFinite(summary?.day) ? summary.day : (left?.day ?? 0);
        world = { program: model.program, day: settledDay, year: summary?.year ?? (life.resumed != null ? left.year : baked.year) };
        const foundedBoard = (life.resumed != null && left?.board) ? left.board : await model.hook('board');
        if (foundedBoard) await onFounded?.(foundedBoard);
        life.day = settledDay; told = settledDay; life.keptDay = settledDay; life.wanted = Math.max(life.wanted, settledDay);
        if (life.resumed == null && openingWeather) await model.hook('setWeather', openingWeather, 2).catch(() => {});
        life.status = await model.request('view', { kind: 'ui', panel: 'advisor-state' });
        state('alive');
        if (life.resumed == null && (keep || keepDirect)) keepNow();
      } else {
        let bytes = left?.world && left.program === world.program && left.port === baked.port && left.year === baked.year ? new Uint8Array(left.world) : null;
        if (bytes) life.resumed = left.day;
        else {
          const response = await fetchImpl(asset);
          if (!response.ok) throw new Error(`The frozen world could not be fetched: ${response.status}`);
          bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== world.bytes) throw new Error(`The frozen world is ${bytes.length} bytes, not the ${world.bytes} its board was founded with`);
        }
        model = await open(baked.request, { world: bytes, fetchImpl, gpu });
        if (model.program !== world.program) throw new Error('The frozen world was saved by another program than the one here');
        model.on.fault = (fault) => state('failed', String(fault?.error || fault));
        const summary = await model.ready;
        await giveClimate();
        const settledDay = Number.isFinite(summary?.day) ? summary.day : (world.day ?? 0);
        world = { ...world, day: settledDay, year: summary?.year ?? world.year };
        life.day = settledDay; told = settledDay; life.keptDay = settledDay; life.wanted = Math.max(life.wanted, settledDay);
        if (life.resumed == null && openingWeather) await model.hook('setWeather', openingWeather, 2).catch(() => {});
        life.status = await model.request('view', { kind: 'ui', panel: 'advisor-state' });
        state('alive');
      }
    } catch (error) { model?.close(); model = null; state('failed', String(error?.message || error)); }
    return life;
  }

  // Live the days the game's calendar is ahead by, a stride at a time. Returns at once; the days pass in the worker.
  function tick(dateMs) {
    if (life.state !== 'alive') return;
    life.wanted = Math.max(life.wanted, boardDayOf(dateMs, boardEpochYear(world)));
    if (busy || life.wanted <= life.day) return;
    busy = true;
    if (pendingMaritime && model) {
      const report = pendingMaritime;
      pendingMaritime = null;
      model.hook('pilotMaritime', report).catch(() => {});
    }
    const batchStride = Number.isFinite(stride) && stride > 0 ? stride : (life.lived === 0 ? 1 : (life.wanted - life.day > 6 ? 4 : 2));
    model.request('advance', { days: Math.min(batchStride, life.wanted - life.day) }).then(async (reply) => {
      life.lived += reply.day - life.day; life.day = reply.day;
      // On a fresh (non-resumed) opening world, once initial catch-up reaches the opening calendar day, begin that
      // opening day on the requested clear spell so frozen founding storms don't carry onto Day 1; subsequent days roll normally.
      if (life.resumed == null && openingWeather && !openingWeatherSettled && life.day >= life.wanted) {
        openingWeatherSettled = true;
        await model.hook('setWeather', openingWeather, 2).catch(() => {});
      }
      const lines = await model.request('view', { kind: 'ui', panel: 'advisor-annals', from: told + 1, n: 400 });
      told = life.day;
      life.status = await model.request('view', { kind: 'ui', panel: 'advisor-state' });
      if (lines.length) {
        life.news.push(...lines);
        if (life.news.length > BOARD_NEWS_KEPT) life.news.splice(0, life.news.length - BOARD_NEWS_KEPT);
        try { onNews?.(lines); onNewsAll?.(lines); } catch (fault) { console.error(fault); }
      }
      if ((keep || keepDirect) && life.day - life.keptDay >= keepEvery) keepNow();
    }).catch((error) => { if (life.state === 'alive') state('failed', String(error?.message || error)); }).finally(() => { busy = false; });
  }

  // Keep the world as it stands: its board as this game lays it, and the model's own save of everything, both of
  // the one day (asked for together, so that no day is lived between them). When `keepDirect` is provided and the
  // worker supports `keepInWorker`, IndexedDB persistence happens directly inside the board worker so the ~15 MB
  // frozen blob never crosses `postMessage` or blocks the main thread; falls back cleanly to `keep(...)` if needed.
  function keepNow() {
    if (keeping) return keeping;
    if (life.state !== 'alive' || !model || (!keep && !keepDirect)) return Promise.resolve(false);
    keeping = (async () => {
      const activeModel = model;
      if (keepDirect && typeof activeModel?.keepInWorker === 'function') {
        const spec = await keepDirect({ port: baked.port, year: baked.year, program: world.program });
        if (!spec || life.state !== 'alive' || model !== activeModel) return false;
        const direct = await activeModel.keepInWorker(spec).catch(() => ({ ok: false, fallback: true }));
        if (direct?.ok) {
          if (Number.isFinite(direct.day)) life.keptDay = direct.day;
          return true;
        }
        if (!direct?.fallback || !keep || life.state !== 'alive' || model !== activeModel) return false;
      }
      if (!keep || life.state !== 'alive' || model !== activeModel) return false;
      const [board, frozen] = await Promise.all([activeModel.hook('board'), activeModel.hook('freeze')]);
      if (life.state !== 'alive' || model !== activeModel || !board || !frozen) return false;
      const done = await keep({ port: baked.port, year: baked.year, program: world.program, day: board.day, board, world: frozen });
      if (done) life.keptDay = board.day;
      return Boolean(done);
    })().catch((fault) => {
      const msg = String(fault?.message || fault || '');
      const benign = life.state !== 'alive' || fault?.name === 'QuotaExceededError' || /quota|closed/i.test(msg);
      if (!benign) console.warn('The board was not kept:', fault);
      return false;
    }).finally(() => { keeping = null; });
    return keeping;
  }

  function close() { model?.close(); model = null; if (life.state !== 'failed') state('asleep'); }
  return life;
}
