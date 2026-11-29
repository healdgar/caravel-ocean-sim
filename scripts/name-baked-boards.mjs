// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// Writes into every baked board (assets/boards/*.json) what its own frozen world says its buildings are called, who
// keeps them and what they are worked at (assets/board/runtime.js board(): `names`, `name`, `keeper`, `keeperId`,
// `trades`, `trade`), without founding anything again:
// the world beside each board is taken up as it was frozen, its record made again, and only those tables taken
// from it, once the buildings it records are found to stand exactly where the baked board has them. A board baked
// afresh (scripts/bake-board.mjs) carries them already.
//   node scripts/name-baked-boards.mjs [port:year ...]
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BAKED_BOARDS, BAKED_WORLDS } from '../js/board-model.js';
import { openBoard } from './board-host.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const asked = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const say = (text) => process.stderr.write(text + '\n');
const same = (a, b) => a?.length === b?.length && a.every((v, k) => v === b[k]);
let failed = 0;
for (const [key, boardPath] of Object.entries(BAKED_BOARDS)) {
  if (asked.length && !asked.includes(key)) continue;
  const worldPath = BAKED_WORLDS[key];
  if (!worldPath) { say(`${key}: no frozen world beside it; left as it is`); continue; }
  const baked = JSON.parse(readFileSync(resolve(root, boardPath), 'utf8')), world = readFileSync(resolve(root, worldPath));
  if (createHash('sha256').update(world).digest('hex') !== baked.world?.sha256) { say(`${key}: its world is not the one it was baked with; left as it is`); failed++; continue; }
  const open = await openBoard(baked.request, { world: new Uint8Array(world) });
  try {
    if (open.program !== baked.world.program) { say(`${key}: baked by another program (${baked.world.program.slice(0, 8)}, not ${open.program.slice(0, 8)}); left as it is`); failed++; continue; }
    const now = (await open.hook('board')).buildings, was = baked.board.buildings;
    if (now.count !== was.count || !same(now.stand, was.stand) || !same(now.kinds, was.kinds)) { say(`${key}: its world's buildings do not stand as the board has them; left as it is`); failed++; continue; }
    const { names, name, keeper, keeperId, trades, trade } = now;
    baked.board.buildings = { ...was, names, name, keeper, keeperId, trades, trade };
    writeFileSync(resolve(root, boardPath), JSON.stringify(baked) + '\n');
    say(`${key}: ${name.filter((k) => k >= 0).length} of ${now.count} buildings named, ${keeper.filter((k) => k >= 0).length} kept, ${trade.filter((k) => k >= 0).length} worked at a trade`);
  } finally { await open.close(); }
}
if (failed) process.exitCode = 1;
