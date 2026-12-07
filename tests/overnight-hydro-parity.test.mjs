// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {boatHydrodynamics} from '../js/boat.js';

// Captured by the sole test owner from a clean archive of the pre-integration
// source and its own dependencies. No copied hydro implementation. The same keys must come back, integers and
// non-numbers exactly; a non-integer may differ only in its last bits (relative 1e-12): Math.pow and ** round
// differently in the last place on different JS engines and platforms (seen 2-6e-16 on the Nina's rows), and any
// real change to the hydrostatics moves these numbers by many orders of magnitude more.
const sameScalar=(a,b)=>a===b||(typeof a==='number'&&typeof b==='number'&&!Number.isInteger(b)&&Math.abs(a-b)<=1e-12*Math.max(Math.abs(a),Math.abs(b)));
const hydroParity=JSON.parse(readFileSync(new URL('./data/original-four-hydro.json',import.meta.url),'utf8'));
test('the original four retain every hydro scalar and return key exactly',()=>{
  assert.match(hydroParity.baseline,/^a0cb3fe[0-9a-f]*$/);
  assert.equal(hydroParity.rows.length,12);
  const byModel=new Map();
  for(const {modelId,length,beam,provisionDays,cargoTonnes,expected} of hydroParity.rows){
    assert.ok(['nina','victory','pinta','santa-maria'].includes(modelId));
    byModel.set(modelId,(byModel.get(modelId)??0)+1);
    assert.ok(Object.values(expected).every(Number.isFinite),'baseline must preserve its numeric-only scalar contract');
    const actual=boatHydrodynamics(length,beam,provisionDays,cargoTonnes,modelId);
    const label=`${modelId}: ${length}m × ${beam}m, ${provisionDays} days, ${cargoTonnes}t cargo`;
    assert.deepEqual(Object.keys(actual).sort(),Object.keys(expected).sort(),label);
    for(const key of Object.keys(expected))assert.ok(sameScalar(actual[key],expected[key]),`${label}: ${key} ${actual[key]} != ${expected[key]}`);
  }
  assert.deepEqual([...byModel].sort(),[['nina',3],['pinta',3],['santa-maria',3],['victory',3]]);
});
