// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TIDE_CONSTITUENTS,
  tideAstronomicalArguments,
  tidalConstituentsAt,
  evaluateTideFromProfile,
  evaluateTide,
  parseTideOverride,
  computeTideTable,
  regionalTideEnvelope,
} from '../js/tides.js';
import { withCelestialFrame, CELESTIAL_FRAME_BYTES, FRAME_TIDE, TIDE_STATE_STUB } from '../js/wgsl/celestial.js';
import { FRAME_WGSL } from '../js/wgsl/common.js';

test('global harmonic tidal regimes reflect real world geography from microtidal Saba to macrotidal Bay of Fundy', () => {
  const fundy = regionalTideEnvelope(45.36, -63.81);   // Burntcoat Head, Bay of Fundy
  const saintJohn = regionalTideEnvelope(45.26, -66.06);
  const dover = regionalTideEnvelope(51.12, 1.32);     // Dover Strait
  const pemaquid = regionalTideEnvelope(43.84, -69.51);// Pemaquid Point, Maine
  const lisbon = regionalTideEnvelope(38.71, -9.14);   // Lisbon Tagus
  const saba = regionalTideEnvelope(17.63, -63.24);    // Saba, Caribbean
  const veracruz = tidalConstituentsAt(19.20, -96.13); // Gulf of Mexico diurnal

  assert.ok(fundy.springRangeM > 11.5, `Bay of Fundy spring range should exceed 11.5 m (got ${fundy.springRangeM})`);
  assert.ok(saintJohn.springRangeM > 7.0, `Saint John spring range should exceed 7 m (got ${saintJohn.springRangeM})`);
  assert.ok(dover.springRangeM > 5.0 && dover.springRangeM < 8.5, `Dover spring range should be ~6 m (got ${dover.springRangeM})`);
  assert.ok(pemaquid.springRangeM > 2.8 && pemaquid.springRangeM < 4.5, `Pemaquid Maine spring range should be ~3.3 m (got ${pemaquid.springRangeM})`);
  assert.ok(lisbon.springRangeM > 2.4 && lisbon.springRangeM < 4.2, `Lisbon spring range should be ~3.0 m (got ${lisbon.springRangeM})`);
  assert.ok(saba.springRangeM < 0.7, `Saba Caribbean should be microtidal < 0.7 m (got ${saba.springRangeM})`);
  assert.ok(fundy.springRangeM > dover.springRangeM && dover.springRangeM > pemaquid.springRangeM && pemaquid.springRangeM > saba.springRangeM);
  assert.ok(veracruz.regime === 'diurnal' || veracruz.regime === 'mixed-diurnal', `Veracruz should be diurnal/mixed-diurnal (F=${veracruz.formFactor.toFixed(2)}, regime=${veracruz.regime})`);
  assert.equal(pemaquid.regime, 'semidiurnal');
});

test('astronomical spring-neap modulation amplifies full/new moon range over quarter moon', () => {
  // Full moon: 2024-01-25 17:54 UTC; Last quarter: 2024-02-02 23:18 UTC
  const springStart = Date.parse('2024-01-25T12:00:00Z');
  const neapStart = Date.parse('2024-02-02T12:00:00Z');
  const springTbl = computeTideTable(43.84, -69.51, springStart, { hours: 25, stepMinutes: 15 });
  const neapTbl = computeTideTable(43.84, -69.51, neapStart, { hours: 25, stepMinutes: 15 });
  const rangeOf = (tbl) => {
    let lo = Infinity, hi = -Infinity;
    for (const p of tbl.curve) { lo = Math.min(lo, p.heightM); hi = Math.max(hi, p.heightM); }
    return hi - lo;
  };
  const springRange = rangeOf(springTbl);
  const neapRange = rangeOf(neapTbl);
  assert.ok(springRange > neapRange * 1.15, `Spring tide (${springRange.toFixed(2)} m) should noticeably exceed neap (${neapRange.toFixed(2)} m)`);
});

test('computeTideTable finds alternating semidiurnal HW/LW extrema at exact zero-rate crossings ~6.2 h apart', () => {
  const start = Date.parse('2026-06-15T00:00:00Z');
  const tbl = computeTideTable(51.12, 1.32, start, 24);
  assert.ok(tbl.events.length >= 4 && tbl.events.length <= 7, `Expected 4-7 semidiurnal tides over 30h window (got ${tbl.events.length})`);
  for (let i = 0; i < tbl.events.length; i++) {
    const ev = tbl.events[i];
    const check = evaluateTide(51.12, 1.32, ev.timeMs);
    assert.ok(Math.abs(check.rateMph) < 0.03, `Extremum rate should be ~0 m/h (got ${check.rateMph})`);
    if (i > 0) {
      assert.notEqual(ev.type, tbl.events[i - 1].type, 'High and low waters must alternate');
      const dtHours = (ev.timeMs - tbl.events[i - 1].timeMs) / 3600000;
      assert.ok(dtHours > 5.0 && dtHours < 7.5, `Semidiurnal half-cycle should be ~6.2 h (got ${dtHours.toFixed(2)} h)`);
    }
  }
});

test('overrides and astronomical arguments behave deterministically and match GPU Frame tide contract', () => {
  assert.equal(TIDE_CONSTITUENTS.length, 6);
  const args = tideAstronomicalArguments(Date.parse('2000-01-01T12:00:00Z'));
  assert.equal(args.length, 6);
  assert.ok(Number.isFinite(args[0].f) && args[0].f > 0.9 && args[0].f < 1.1);
  assert.equal(parseTideOverride(null), null);
  assert.deepEqual(parseTideOverride('LOW'), { mode: 'low' });
  assert.deepEqual(parseTideOverride('high'), { mode: 'high' });
  assert.deepEqual(parseTideOverride('mid'), { mode: 'mid' });
  assert.deepEqual(parseTideOverride('2.5'), { mode: 'fixed', heightM: 2.5 });

  const lo = evaluateTide(45.36, -63.81, Date.parse('2026-06-15T12:00:00Z'), 'low');
  const hi = evaluateTide(45.36, -63.81, Date.parse('2026-06-15T12:00:00Z'), 'high');
  const mid = evaluateTide(45.36, -63.81, Date.parse('2026-06-15T12:00:00Z'), 'mid');
  assert.ok(lo.heightM < -5.0 && hi.heightM > 5.0 && Math.abs(mid.heightM) < 1e-6);
  assert.equal(FRAME_TIDE, 144);
  assert.equal(CELESTIAL_FRAME_BYTES, 592);
  const specialized = withCelestialFrame(FRAME_WGSL + '\n' + TIDE_STATE_STUB);
  assert.match(specialized, /fn seaLevel\(\)->f32\{return F\.tide\.x;\}/);
  assert.match(specialized, /fn tideState\(\)->vec4f\{return F\.tide;\}/);
});
