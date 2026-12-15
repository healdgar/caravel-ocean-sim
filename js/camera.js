// Copyright (c) 2026 Six Cailloux, LLC. MIT.

export const ORBIT_LIMIT = Math.PI * .5 - .02;
export function orbitElevation(value) { return Math.max(-ORBIT_LIMIT,Math.min(ORBIT_LIMIT,value)); }
export function orbitDistance(value) { return Math.max(1,Math.min(600,value)); }

// Pan the focus in the camera's screen plane. Distances are world metres;
// using CSS height keeps a touch gesture independent of the rendering scale.
export function panOrbit(orbit,dx,dy,radius,fovY,height) {
  const metres=2*radius*Math.tan(fovY*.5)/Math.max(1,height);
  const sy=Math.sin(orbit.yaw),cy=Math.cos(orbit.yaw);
  const se=Math.sin(orbit.elevation),ce=Math.cos(orbit.elevation);
  orbit.panX=(orbit.panX||0)+metres*(-dx*cy-dy*sy*se);
  orbit.panY=(orbit.panY||0)+metres*dy*ce;
  orbit.panZ=(orbit.panZ||0)+metres*(dx*sy-dy*cy*se);
}

export function placeOrbitCamera(camera,orbit,x,y,z,radius) {
  const horizontal=radius*Math.cos(orbit.elevation);
  const focusX=x+(orbit.panX||0),focusY=y+(orbit.panY||0),focusZ=z+(orbit.panZ||0);
  camera.x=focusX+Math.sin(orbit.yaw)*horizontal;
  camera.y=focusY+radius*Math.sin(orbit.elevation);
  camera.z=focusZ+Math.cos(orbit.yaw)*horizontal;
  camera.yaw=-orbit.yaw;
  camera.pitch=-orbit.elevation;
}

const CAM_TRUNK_CELL_M = 16;
const CAM_TRUNK_STRIDE_FOREST = 9;
const CAM_TRUNK_STRIDE_VINE = 11;
const CAM_CANOPY_MIN_HEIGHT_M = 2.2;
const CAM_CANOPY_CLEAR_PAD = 0.08;

function camTrunkCellHash(cx, cz, mask) {
  return (Math.imul(cx, 73856093) ^ Math.imul(cz, 19349663)) & mask;
}

// O(1) spatial-hash canopy ray pullback for one trunk grid (forest or vineyard/orchard).
// Zero heap allocations per frame: inspects only the 1..4 16m cells overlapping the short camera ray.
function camGridCanopyPullback(grid, isVineyard, lx0, y0, lz0, dx, dy, dz, safeFrac, minFrac) {
  if (!grid) return safeFrac;
  if (grid.grids) {
    let frac = safeFrac;
    for (let g = 0; g < grid.grids.length; g++) {
      frac = camGridCanopyPullback(grid.grids[g], isVineyard, lx0, y0, lz0, dx, dy, dz, frac, minFrac);
      if (frac <= minFrac) return minFrac;
    }
    return frac;
  }
  if (!grid.trees || !grid.tree || !grid.filled) return safeFrac;
  const lx1 = lx0 + dx * safeFrac, lz1 = lz0 + dz * safeFrac;
  const lowY = (y0 < y0 + dy * safeFrac ? y0 : y0 + dy * safeFrac) - 0.35;
  const highY = (y0 > y0 + dy * safeFrac ? y0 : y0 + dy * safeFrac) + 0.35;
  if (highY < grid.minY || lowY > grid.maxY) return safeFrac;
  const lowX = lx0 < lx1 ? lx0 : lx1, highX = lx0 > lx1 ? lx0 : lx1;
  const lowZ = lz0 < lz1 ? lz0 : lz1, highZ = lz0 > lz1 ? lz0 : lz1;
  const pad = Math.min(9.5, (grid.widest || 3.5) * 1.25 + 0.6);
  if (highX + pad < grid.minX || lowX - pad > grid.maxX || highZ + pad < grid.minZ || lowZ - pad > grid.maxZ) return safeFrac;

  const { tree, mask, keyX, keyZ, filled, counts, starts, roots, rootOf, damageData, instOf } = grid;
  const cx0 = Math.floor((lowX - pad) / CAM_TRUNK_CELL_M);
  const cx1 = Math.floor((highX + pad) / CAM_TRUNK_CELL_M);
  const cz0 = Math.floor((lowZ - pad) / CAM_TRUNK_CELL_M);
  const cz1 = Math.floor((highZ + pad) / CAM_TRUNK_CELL_M);
  const stride = isVineyard ? CAM_TRUNK_STRIDE_VINE : CAM_TRUNK_STRIDE_FOREST;
  const reachOff = isVineyard ? 8 : 6;
  const topOff = isVineyard ? 10 : 8;
  const dd = dx * dx + dz * dz;
  if (dd <= 1e-8) return safeFrac;

  let bestFrac = safeFrac;
  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      let h = camTrunkCellHash(cx, cz, mask);
      while (filled[h] && (keyX[h] !== cx || keyZ[h] !== cz)) h = (h + 1) & mask;
      if (!filled[h]) continue;
      const start = starts[h], end = start + counts[h];
      for (let i = start; i < end; i++) {
        const t = i * stride;
        const baseY = tree[t + 1];
        const topY = tree[t + topOff];
        if (topY - baseY < CAM_CANOPY_MIN_HEIGHT_M) continue;
        // Leafy canopy sits above bare lower trunk (~0.85m) up to crown apex (+0.45m).
        if (highY < baseY + 0.85 || lowY > topY + 0.45) continue;
        // Skip felled trees/orchards whose crowns are down on the ground.
        if (isVineyard) {
          if (damageData && instOf && damageData[instOf[i] * 4] < 0) continue;
        } else if (roots && rootOf && roots[rootOf[i] * 12 + 11] < 0) {
          continue;
        }
        const tx = tree[t], tz = tree[t + 2];
        const canopyR = Math.max(1.45, Math.min(8.5, tree[t + reachOff] * 1.18 + 0.45));
        if (tx + canopyR < lowX || tx - canopyR > highX || tz + canopyR < lowZ || tz - canopyR > highZ) continue;

        const ox = lx0 - tx, oz = lz0 - tz;
        const rr = canopyR * canopyR;
        const c = ox * ox + oz * oz - rr;
        if (c <= 0) {
          // Captain is already standing underneath this tree's low crown: tuck camera tightly behind
          // the shoulder so the lens stays beneath/clear of dense outer leaf cards.
          const exitB = ox * dx + oz * dz;
          if (exitB >= 0) {
            // Ray moves outward from trunk; keep short clearance if goal still lies inside canopy.
            const gx = lx0 + dx * bestFrac - tx, gz = lz0 + dz * bestFrac - tz;
            if (gx * gx + gz * gz < rr) bestFrac = Math.min(bestFrac, Math.max(minFrac, 0.28));
          } else {
            bestFrac = Math.min(bestFrac, Math.max(minFrac, 0.26));
          }
          continue;
        }
        const b = ox * dx + oz * dz;
        const disc = b * b - dd * c;
        if (disc < 0) continue;
        const fEnter = (-b - Math.sqrt(disc)) / dd;
        if (fEnter > 0 && fEnter < bestFrac) {
          const hitY = y0 + dy * fEnter;
          if (hitY >= baseY + 0.75 && hitY <= topY + 0.5) {
            bestFrac = Math.max(minFrac, Math.min(bestFrac, fEnter - CAM_CANOPY_CLEAR_PAD));
          }
        }
      }
    }
  }
  return bestFrac;
}

/**
 * Resolves a safe 3rd-person ashore camera pullback fraction in [minFrac, 1] along the ray from the
 * captain's shoulder pivot (x, y, z) to (goalX, goalY, goalZ), pulling cleanly clear of both solid
 * buildings/walls (`open(tx, tz)`) and leafy forest/orchard tree canopies in O(1) with zero allocations.
 */
export function resolveAshoreCameraPullback(
  x, y, z, goalX, goalY, goalZ, open,
  forestTrunks = null, vineyardTrunks = null, worldOffset = null, minFrac = 0.22,
) {
  let safeFrac = 1;
  const dx = goalX - x, dy = goalY - y, dz = goalZ - z;
  if (typeof open === 'function') {
    for (let step = 1; step <= 8; step++) {
      const f = step / 8;
      if (!open(x + dx * f, z + dz * f)) {
        safeFrac = Math.max(minFrac, (step - 1) / 8);
        break;
      }
    }
  }
  if (safeFrac <= minFrac || (!forestTrunks && !vineyardTrunks)) return safeFrac;
  const ox = worldOffset?.x || 0;
  const oz = worldOffset?.z || 0;
  const lx0 = x - ox, lz0 = z - oz;
  if (forestTrunks) {
    safeFrac = camGridCanopyPullback(forestTrunks, false, lx0, y, lz0, dx, dy, dz, safeFrac, minFrac);
  }
  if (vineyardTrunks && safeFrac > minFrac) {
    safeFrac = camGridCanopyPullback(vineyardTrunks, true, lx0, y, lz0, dx, dy, dz, safeFrac, minFrac);
  }
  return Math.max(minFrac, Math.min(1, safeFrac));
}
