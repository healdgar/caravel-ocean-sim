// Copyright (c) 2026 Six Cailloux, LLC. MIT.

export const ORBIT_LIMIT = Math.PI * .5 - .02;
export function orbitElevation(value) { return Math.max(-ORBIT_LIMIT,Math.min(ORBIT_LIMIT,value)); }
export function orbitDistance(value) { return Math.max(1,Math.min(600,value)); }

export const ASHORE_CAMERA_ZOOM = Object.freeze({
  defaultDist: 3.65,
  minDist: 1.05,
  maxDist: 14.0,
  firstPersonEnterDist: 0.92,
  firstPersonExitDist: 1.30,
});

// Applies a wheel or pinch zoom step to the ashore walk camera, smoothly zooming between wide 3rd-person
// street view (maxDist), tight over-the-shoulder close-up (minDist), and seamless 1st-person eye view.
export function stepAshoreCameraZoom(state, { deltaY = 0, deltaMode = 0, scale = null } = {}) {
  const limits = ASHORE_CAMERA_ZOOM;
  let factor = scale;
  if (!(Number.isFinite(factor) && factor > 0)) {
    const px = deltaMode === 1 ? deltaY * 18 : deltaMode === 2 ? deltaY * 180 : deltaY;
    if (!Number.isFinite(px) || Math.abs(px) < 1e-4) {
      return {
        thirdPerson: Boolean(state?.thirdPerson ?? true),
        distance: Math.max(limits.minDist, Math.min(limits.maxDist, state?.distance ?? limits.defaultDist)),
        changedView: false,
      };
    }
    const ticks = Math.max(-1.8, Math.min(1.8, px / 110));
    factor = Math.pow(1.16, ticks);
  }
  const wasThird = Boolean(state?.thirdPerson ?? true);
  const curDist = Number.isFinite(state?.distance) ? state.distance : limits.defaultDist;
  if (!wasThird) {
    // In 1st-person: scrolling/pinching out pulls smoothly back into 3rd-person over the shoulder.
    if (factor > 1.001) {
      const nextDist = Math.max(limits.firstPersonExitDist, Math.min(limits.maxDist, limits.firstPersonExitDist * Math.max(1, factor * 0.92)));
      return { thirdPerson: true, distance: nextDist, changedView: true };
    }
    return { thirdPerson: false, distance: curDist, changedView: false };
  }
  const rawNext = curDist * factor;
  if (factor < 0.999 && rawNext < limits.firstPersonEnterDist) {
    return { thirdPerson: false, distance: limits.firstPersonExitDist, changedView: true };
  }
  return {
    thirdPerson: true,
    distance: Math.max(limits.firstPersonEnterDist, Math.min(limits.maxDist, rawNext)),
    changedView: false,
  };
}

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

// O(1) spatial-hash pedestrian/rider containment against standing forest trunks, orchard tree trunks, and vineyard trellis rows.
// Zero allocations per query; skips felled trees and allows vaulting over low vineyard trellises when jumping.
function camGridTrunkInside(grid, isVineyard, lx, lz, margin, footY) {
  if (!grid) return false;
  if (grid.grids) {
    for (let g = 0; g < grid.grids.length; g++) {
      if (camGridTrunkInside(grid.grids[g], isVineyard, lx, lz, margin, footY)) return true;
    }
    return false;
  }
  if (!grid.trees || !grid.tree || !grid.filled) return false;
  const pad = isVineyard ? 2.4 + margin : 1.8 + margin;
  if (lx + pad < grid.minX || lx - pad > grid.maxX || lz + pad < grid.minZ || lz - pad > grid.maxZ) return false;
  const { tree, mask, keyX, keyZ, filled, counts, starts, shapes, shapeOf, roots, rootOf, damageData, instOf } = grid;
  const cx0 = Math.floor((lx - pad) / CAM_TRUNK_CELL_M);
  const cx1 = Math.floor((lx + pad) / CAM_TRUNK_CELL_M);
  const cz0 = Math.floor((lz - pad) / CAM_TRUNK_CELL_M);
  const cz1 = Math.floor((lz + pad) / CAM_TRUNK_CELL_M);
  const stride = isVineyard ? CAM_TRUNK_STRIDE_VINE : CAM_TRUNK_STRIDE_FOREST;
  const checkHeight = Number.isFinite(footY);
  for (let cz = cz0; cz <= cz1; cz++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      let h = camTrunkCellHash(cx, cz, mask);
      while (filled[h] && (keyX[h] !== cx || keyZ[h] !== cz)) h = (h + 1) & mask;
      if (!filled[h]) continue;
      const start = starts[h], end = start + counts[h];
      for (let i = start; i < end; i++) {
        if (isVineyard) {
          if (damageData && instOf && damageData[instOf[i] * 4] < 0) continue;
        } else if (roots && rootOf && roots[rootOf[i] * 12 + 11] < 0) {
          continue;
        }
        const t = i * stride;
        const tx = tree[t], baseY = tree[t + 1], tz = tree[t + 2], scale = tree[t + 3];
        if (!(scale > 0)) continue;
        const shape = shapes && shapeOf ? shapes[shapeOf[i]] : null;
        if (isVineyard && shape?.species === 'grapevine') {
          const dx = lx - tx, dz = lz - tz;
          const maxR = 1.9 * scale + margin;
          if (dx * dx + dz * dz > maxR * maxR) continue;
          if (checkHeight && footY >= baseY + 1.15 * scale) continue;
          // Exact inverse unit quaternion rotation of (dx, 0, dz) into local trellis frame (runs along local X in [-1.76..1.78]).
          const qx = -tree[t + 4], qy = -tree[t + 5], qz = -tree[t + 6], qw = tree[t + 7];
          const ux = 2 * (qy * dz);
          const uy = 2 * (qz * dx - qx * dz);
          const uz = 2 * (-qy * dx);
          const rx = dx + qw * ux + (qy * uz - qz * uy);
          const rz = dz + qw * uz + (qx * uy - qy * ux);
          const halfX = 1.78 * scale + margin;
          const halfZ = 0.16 * scale + margin;
          if (Math.abs(rx) <= halfX && Math.abs(rz) <= halfZ) return true;
        } else {
          const baseR = shape ? Math.max(shape.collarRadius || 0, shape.trunkRadius || 0.22) : 0.22;
          const r = Math.max(0.14, Math.min(1.45, baseR * scale)) + margin;
          const dx = lx - tx, dz = lz - tz;
          if (dx * dx + dz * dz > r * r) continue;
          const topY = shape ? baseY + Math.max(1.8, (shape.trunkTop || shape.top || 3.0) * scale) : baseY + 3.0;
          if (checkHeight && (footY >= topY || footY + 1.6 < baseY - 0.5)) continue;
          return true;
        }
      }
    }
  }
  return false;
}

export function trunkInside(forestTrunks, vineyardTrunks, lx, lz, margin = 0.35, footY = NaN) {
  if (forestTrunks && camGridTrunkInside(forestTrunks, false, lx, lz, margin, footY)) return true;
  if (vineyardTrunks && camGridTrunkInside(vineyardTrunks, true, lx, lz, margin, footY)) return true;
  return false;
}

/**
 * Resolves a safe 3rd-person ashore camera pullback fraction in [minFrac, 1] along the ray from the
 * captain's shoulder pivot (x, y, z) to (goalX, goalY, goalZ), pulling cleanly clear of both solid
 * buildings/walls (`open(tx, tz, ty)`) and leafy forest/orchard tree canopies in O(1) with zero allocations.
 */
export function resolveAshoreCameraPullback(
  x, y, z, goalX, goalY, goalZ, open,
  forestTrunks = null, vineyardTrunks = null, worldOffset = null, minFrac = 0.22,
) {
  let safeFrac = 1;
  const dx = goalX - x, dy = goalY - y, dz = goalZ - z;
  if (typeof open === 'function') {
    const steps = Math.max(8, Math.min(32, Math.ceil(Math.hypot(dx, dz) / 0.45)));
    for (let step = 1; step <= steps; step++) {
      const f = step / steps;
      if (!open(x + dx * f, z + dz * f, y + dy * f)) {
        safeFrac = Math.max(minFrac, (step - 1) / steps);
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
