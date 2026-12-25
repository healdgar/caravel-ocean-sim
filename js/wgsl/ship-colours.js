// Copyright (c) 2026 Six Cailloux, LLC. MIT License; see LICENSE.
// A ship's colours as a material of her hull shader (js/wgsl/caravel.js): the bunting of her ensign and her masthead
// pennant (js/vessel-detail.js puts the cloth in her assembly and flies it in her pose pass), woven with the pattern of
// the colours she wears (js/ship-colors.js SHIP_COLORS, by code; 8 is the white flag she strikes to). A trade vessel's
// shader (js/trade-vessels.js) weaves the same bunting by the code her home port's crown gives her.

// The hull program reads a flag's corner as its own material: the cloth's bunting (VESSEL_ENSIGN_MATERIAL 29,
// VESSEL_PENNANT_MATERIAL 30) is told apart from every other material by VESSEL_COLOURS_MATERIAL plus the colours'
// code, plus VESSEL_COLOURS_PENNANT on the pennant.
export const VESSEL_ENSIGN_MATERIAL = 29;
export const VESSEL_PENNANT_MATERIAL = 30;
export const VESSEL_COLOURS_MATERIAL = 64;
export const VESSEL_COLOURS_PENNANT = 64;
// Dedicated semantic flag codes (6-bit code 0..63, packed in trade vessel identity bits 10..15):
// 11 = Maritime Quarantine Jack (yellow & black quarters), 12 = War Expedition Armada Banner (crimson & gold cross).
export const VESSEL_COLOURS_QUARANTINE = 11;
export const VESSEL_COLOURS_EXPEDITION = 12;

// u along the fly from the hoist, v down the hoist; `weaveFade` fades the weave out where a pixel spans its threads;
// `uvFw` is abs(dpdx(uv)) + abs(dpdy(uv)) evaluated in uniform control flow for crisp analytical anti-aliasing.
export const VESSEL_COLOURS_WGSL = /* wgsl */ `
fn vcBand(d: f32, halfW: f32, fw: f32) -> f32 {
  let aa = max(fw * 1.15, 0.0018);
  return 1.0 - smoothstep(halfW - aa, halfW + aa, d);
}
fn vcBox(dx: f32, dy: f32, hx: f32, hy: f32, fwX: f32, fwY: f32) -> f32 {
  return vcBand(abs(dx), hx, fwX) * vcBand(abs(dy), hy, fwY);
}
fn vcStep(edge: f32, x: f32, fw: f32) -> f32 {
  let aa = max(fw * 1.15, 0.0018);
  return smoothstep(edge - aa, edge + aa, x);
}
fn vesselColoursPattern(u: f32, v: f32, code: i32, pennant: bool, weaveFade: f32, uvFw: vec2f) -> vec3f {
  let cx = u - 0.46;
  let cy = v - 0.50;
  let fwX = max(uvFw.x, 0.0005);
  let fwY = max(uvFw.y, 0.0005);
  let fwD = max(length(uvFw), 0.0005);
  let weave = 1.0 + 0.04 * weaveFade * sin(u * 140.0) * sin(v * 95.0);
  // The hem's doubled cloth.
  let border = min(min(u, 1.0 - u), min(v, 1.0 - v));
  let hem = smoothstep(0.0, 0.025, border);
  let hemShade = 0.90 + 0.10 * hem;
  if (code == 8) {
    // The white flag of surrender.
    let truceSeam = 0.94 + 0.04 * smoothstep(0.01, 0.03, abs(v - 0.5));
    return vec3f(0.92, 0.91, 0.87) * weave * truceSeam * (0.92 + 0.08 * hem);
  }
  if (code == 9) {
    // The Indigenous Confederacy: wampum indigo, a terracotta border, a white shell belt and a golden sun disc.
    var col = vec3f(0.11, 0.19, 0.36);
    let borderMask = max(1.0 - vcStep(0.20, v, fwY), vcStep(0.80, v, fwY));
    col = mix(col, vec3f(0.62, 0.16, 0.08), borderMask);
    let beltY = abs(v - 0.50);
    let diamond = abs(fract(u * 7.0) - 0.5) * 0.12 + beltY;
    let beltMask = max(vcBand(beltY, 0.045, fwY), vcBand(diamond, 0.095, fwY + fwX * 0.84) * vcBand(beltY, 0.11, fwY));
    col = mix(col, vec3f(0.88, 0.85, 0.77), beltMask);
    let sx = (u - 0.44) * 1.38;
    let sy = v - 0.50;
    let r = length(vec2f(sx, sy));
    let ray = 0.035 * max(0.0, cos(atan2(sy, sx) * 8.0));
    let sunMask = vcBand(r, 0.145 + ray, fwD * 1.45);
    col = mix(col, vec3f(0.86, 0.64, 0.16), sunMask);
    return col * weave * hemShade;
  }
  if (code == 7) {
    // Sans quartier: solid crimson.
    return vec3f(0.56, 0.045, 0.045) * weave * (0.88 + 0.12 * hem);
  }
  if (code == 6) {
    // The Jolly Roger: a black field, a white skull and crossed bones; the pennant is striped.
    var col = vec3f(0.045, 0.045, 0.052);
    if (pennant) {
      col = mix(col, vec3f(0.84, 0.82, 0.76), vcStep(0.38, abs(v - 0.5), fwY) * 0.7);
      return col * weave * hemShade;
    }
    let sx = (u - 0.46) * 1.45;
    let sy = v - 0.42;
    let fwSX = fwX * 1.45;
    let fwSR = max(length(vec2f(fwSX, fwY * 1.15)), 0.0005);
    let cranium = vcBand(length(vec2f(sx, sy * 1.15)), 0.19, fwSR);
    let jaw = vcBand(abs(sx), 0.095, fwSX) * vcStep(0.08, sy, fwY) * (1.0 - vcStep(0.23, sy, fwY));
    let leftEye = vcBand(length(vec2f(sx + 0.068, sy + 0.015)), 0.044, max(length(vec2f(fwSX, fwY)), 0.0005));
    let rightEye = vcBand(length(vec2f(sx - 0.068, sy + 0.015)), 0.044, max(length(vec2f(fwSX, fwY)), 0.0005));
    let nose = vcBand(abs(sx), 0.024, fwSX) * vcStep(0.02, sy, fwY) * (1.0 - vcStep(0.075, sy, fwY));
    let toothPhase = abs(fract(sx * 28.0) - 0.175);
    let teeth = vcStep(0.145, sy, fwY) * (1.0 - vcStep(0.175, sy, fwY)) * vcBand(abs(sx), 0.08, fwSX) * vcBand(toothPhase, 0.175, fwSX * 28.0);
    let skull = clamp(max(cranium, jaw) * (1.0 - max(max(leftEye, rightEye), max(nose, teeth))), 0.0, 1.0);
    let bx = (u - 0.46) * 1.25;
    let by = v - 0.52;
    let fwBX = fwX * 1.25;
    let reach = length(vec2f(bx, by));
    let fwBR = max(length(vec2f(fwBX, fwY)), 0.0005);
    let boneDiagFw = 0.52 * fwBX + 0.85 * fwY;
    let boneBars = max(vcBand(abs(bx * 0.52 - by * 0.85), 0.028, boneDiagFw), vcBand(abs(bx * 0.52 + by * 0.85), 0.028, boneDiagFw));
    let bones = vcBand(reach, 0.34, fwBR) * vcStep(0.15, reach, fwBR) * boneBars;
    col = mix(col, vec3f(0.88, 0.86, 0.80), max(skull, bones));
    return col * weave * hemShade;
  }
  if (code == 2) {
    // Castile: a white field and the crimson ragged Cross of Burgundy.
    var col = vec3f(0.88, 0.85, 0.78);
    let sx = u - 0.48;
    let sy = v - 0.50;
    let fwNotch = (fwX + fwY) * 9.5;
    let notch1 = 0.022 * vcStep(0.45, fract((sx + sy) * 9.5), fwNotch);
    let notch2 = 0.022 * vcStep(0.45, fract((sx - sy) * 9.5), fwNotch);
    let fwDiag = 0.62 * fwX + 0.78 * fwY;
    let crossMask = max(vcBand(abs(sx * 0.62 - sy * 0.78), 0.055 + notch1, fwDiag), vcBand(abs(sx * 0.62 + sy * 0.78), 0.055 + notch2, fwDiag));
    col = mix(col, vec3f(0.60, 0.05, 0.055), crossMask);
    return col * weave * hemShade;
  }
  if (code == 3) {
    // France: a royal blue field, a white cross and golden fleurs-de-lis.
    var col = vec3f(0.07, 0.15, 0.45);
    let fleur = vcBand(length(vec2f((abs(u - 0.44) - 0.22) * 1.3, abs(v - 0.50) - 0.24)), 0.065, max(length(vec2f(fwX * 1.3, fwY)), 0.0005));
    col = mix(col, vec3f(0.82, 0.65, 0.14), fleur);
    let whiteCross = max(vcBand(abs(u - 0.44), 0.065, fwX), vcBand(abs(v - 0.50), 0.095, fwY));
    col = mix(col, vec3f(0.89, 0.88, 0.84), whiteCross);
    return col * weave * hemShade;
  }
  if (code == 4) {
    // Vizcaya: a crimson field, a green saltire and a white cross.
    var col = vec3f(0.58, 0.06, 0.07);
    let sx = u - 0.48;
    let sy = v - 0.50;
    let fwDiag = 0.62 * fwX + 0.78 * fwY;
    let saltire = max(vcBand(abs(sx * 0.62 - sy * 0.78), 0.05, fwDiag), vcBand(abs(sx * 0.62 + sy * 0.78), 0.05, fwDiag));
    col = mix(col, vec3f(0.11, 0.36, 0.16), saltire);
    let whiteCross = max(vcBand(abs(u - 0.48), 0.055, fwX), vcBand(abs(v - 0.50), 0.085, fwY));
    col = mix(col, vec3f(0.89, 0.87, 0.82), whiteCross);
    return col * weave * hemShade;
  }
  if (code == 11) {
    // Historic Maritime Quarantine Jack ("Yellow Jack"): bold saffron-yellow & tar-black quarters (striped pennant).
    let yellow = vec3f(0.88, 0.72, 0.08);
    let black = vec3f(0.045, 0.045, 0.052);
    if (pennant) {
      let stripe = vcStep(0.5, fract(u * 5.0), fwX * 5.0);
      return mix(yellow, black, stripe) * weave * hemShade;
    }
    let qx = vcStep(0.50, u, fwX);
    let qy = vcStep(0.50, v, fwY);
    let checker = abs(qx - qy);
    return mix(yellow, black, checker) * weave * hemShade;
  }
  if (code == 12) {
    // War Expedition Armada Banner: deep crimson field with bold golden cross (swallowtail war pennant stripes).
    var col = vec3f(0.58, 0.048, 0.048);
    let gold = vec3f(0.88, 0.68, 0.12);
    if (pennant) {
      let band = vcBand(abs(v - 0.50), 0.16, fwY);
      return mix(col, gold, band) * weave * hemShade;
    }
    let cross = max(vcBand(abs(u - 0.42), 0.075, fwX), vcBand(abs(v - 0.50), 0.105, fwY));
    col = mix(col, gold, cross);
    return col * weave * hemShade;
  }
  if (code == 13) {
    // Republic of Venice: Banner of St. Mark — deep Venetian crimson, gilded border, and golden Lion of St. Mark emblem.
    var col = vec3f(0.56, 0.055, 0.065);
    let gold = vec3f(0.88, 0.68, 0.14);
    let frame = max(vcBand(min(u, 1.0 - u), 0.06, fwX), vcBand(min(v, 1.0 - v), 0.09, fwY));
    col = mix(col, gold, frame * 0.92);
    if (pennant) {
      let stripe = vcBand(abs(v - 0.50), 0.12, fwY);
      return mix(col, gold, stripe) * weave * hemShade;
    }
    let lx = (u - 0.44) * 1.45;
    let ly = v - 0.50;
    let fwL = max(length(vec2f(fwX * 1.45, fwY)), 0.0005);
    let halo = vcBand(abs(length(vec2f(lx + 0.14, ly + 0.06)) - 0.11), 0.022, fwL);
    let body = vcBox(lx - 0.02, ly - 0.02, 0.18, 0.09, fwX * 1.45, fwY);
    let wing = vcBand(abs((lx - 0.04) * 0.55 + (ly + 0.12) * 0.85), 0.045, fwL) * vcBox(lx - 0.05, ly + 0.10, 0.19, 0.12, fwX * 1.45, fwY);
    let book = vcBox(lx + 0.19, ly - 0.03, 0.065, 0.085, fwX * 1.45, fwY);
    col = mix(col, gold, clamp(max(max(halo, body), max(wing, book)), 0.0, 1.0));
    col = mix(col, vec3f(0.92, 0.89, 0.80), vcBox(lx + 0.19, ly - 0.03, 0.042, 0.060, fwX * 1.45, fwY));
    return col * weave * hemShade;
  }
  if (code == 14) {
    // Sublime Ottoman Porte: imperial crimson field with gleaming golden-white hilal crescent and five-pointed star.
    var col = vec3f(0.58, 0.045, 0.050);
    let goldWhite = vec3f(0.93, 0.84, 0.52);
    if (pennant) {
      let trim = vcBand(min(v, 1.0 - v), 0.12, fwY);
      return mix(col, goldWhite, trim) * weave * hemShade;
    }
    let hx = (u - 0.40) * 1.42;
    let hy = v - 0.50;
    let fwH = max(length(vec2f(fwX * 1.42, fwY)), 0.0005);
    let outerC = vcBand(length(vec2f(hx, hy)), 0.22, fwH);
    let innerC = vcBand(length(vec2f(hx - 0.068, hy)), 0.175, fwH);
    let crescent = clamp(outerC * (1.0 - innerC), 0.0, 1.0);
    let sx = (u - 0.58) * 1.42;
    let sy = v - 0.50;
    let sr = length(vec2f(sx, sy));
    let starArm = 0.042 + 0.048 * max(0.0, cos(atan2(sy, sx) * 5.0));
    let star = vcBand(sr, starArm, fwH);
    col = mix(col, goldWhite, max(crescent, star));
    return col * weave * hemShade;
  }
  if (code == 15) {
    // Barbary Regencies (Algiers · Tunis · Salé): emerald-green & crimson divided banner with white crescent & Zulfiqar double blade.
    let green = vec3f(0.065, 0.34, 0.14);
    let crimson = vec3f(0.58, 0.048, 0.052);
    let white = vec3f(0.92, 0.90, 0.84);
    let gold = vec3f(0.88, 0.70, 0.18);
    let stripeBand = vcStep(0.32, v, fwY) * (1.0 - vcStep(0.68, v, fwY));
    var col = mix(crimson, green, stripeBand);
    if (pennant) {
      return mix(green, crimson, vcStep(0.50, v, fwY)) * weave * hemShade;
    }
    let hx = (u - 0.34) * 1.42;
    let hy = v - 0.50;
    let fwH = max(length(vec2f(fwX * 1.42, fwY)), 0.0005);
    let outerC = vcBand(length(vec2f(hx, hy)), 0.17, fwH);
    let innerC = vcBand(length(vec2f(hx - 0.055, hy)), 0.135, fwH);
    let crescent = clamp(outerC * (1.0 - innerC), 0.0, 1.0);
    // Stylized white Zulfiqar twin-tipped scimitar across the center green field
    let bladeX = u - 0.58;
    let bladeY = v - 0.50;
    let hilt = vcBox(bladeX + 0.16, bladeY, 0.022, 0.095, fwX, fwY);
    let shaft = vcBox(bladeX + 0.04, bladeY, 0.13, 0.024, fwX, fwY);
    let forkU = vcBand(abs((bladeX - 0.11) * 0.45 - (bladeY + 0.045)), 0.018, fwX * 0.45 + fwY) * vcStep(0.08, bladeX, fwX) * (1.0 - vcStep(0.24, bladeX, fwX));
    let forkL = vcBand(abs((bladeX - 0.11) * 0.45 + (bladeY - 0.045)), 0.018, fwX * 0.45 + fwY) * vcStep(0.08, bladeX, fwX) * (1.0 - vcStep(0.24, bladeX, fwX));
    col = mix(col, white, clamp(max(crescent, max(max(hilt, shaft), max(forkU, forkL))), 0.0, 1.0));
    let trim = max(vcBand(abs(v - 0.32), 0.016, fwY), vcBand(abs(v - 0.68), 0.016, fwY));
    col = mix(col, gold, trim);
    return col * weave * hemShade;
  }
  if (code == 16) {
    // Arabian Sea & Swahili Monsoon Traders (Oman · Hormuz · Kilwa · Mombasa): deep carmine-crimson with serrated white hoist & gold crescent medallion.
    var col = vec3f(0.56, 0.050, 0.062);
    let white = vec3f(0.92, 0.90, 0.84);
    let gold = vec3f(0.90, 0.72, 0.20);
    let teeth = 0.22 + 0.065 * abs(fract(v * 5.0) * 2.0 - 1.0);
    let hoistMask = 1.0 - vcStep(teeth, u, fwX + fwY * 0.65);
    col = mix(col, white, hoistMask);
    if (pennant) {
      let stripe = vcBand(abs(v - 0.50), 0.11, fwY) * vcStep(0.22, u, fwX);
      return mix(col, white, stripe) * weave * hemShade;
    }
    let mx = (u - 0.58) * 1.38;
    let my = v - 0.50;
    let fwM = max(length(vec2f(fwX * 1.38, fwY)), 0.0005);
    let ring = vcBand(abs(length(vec2f(mx, my)) - 0.19), 0.022, fwM);
    let outerC = vcBand(length(vec2f(mx + 0.02, my)), 0.125, fwM);
    let innerC = vcBand(length(vec2f(mx - 0.028, my)), 0.098, fwM);
    let cres = clamp(outerC * (1.0 - innerC), 0.0, 1.0);
    let star = vcBand(length(vec2f(mx - 0.075, my)), 0.036, fwM);
    col = mix(col, gold, clamp(max(ring, max(cres, star)), 0.0, 1.0));
    return col * weave * hemShade;
  }
  if (code == 17) {
    // Sultanate of Gujarat & Malabar Maritime League (Calicut · Diu): saffron-vermilion field with radiant 8-ray golden sun disc & crimson border.
    var col = vec3f(0.76, 0.28, 0.055);
    let crimson = vec3f(0.54, 0.055, 0.050);
    let gold = vec3f(0.94, 0.78, 0.16);
    let borderM = max(vcBand(min(v, 1.0 - v), 0.10, fwY), vcBand(min(u, 1.0 - u), 0.065, fwX));
    col = mix(col, crimson, borderM);
    if (pennant) {
      let mid = vcBand(abs(v - 0.50), 0.13, fwY);
      return mix(col, gold, mid) * weave * hemShade;
    }
    let dx = (u - 0.48) * 1.38;
    let dy = v - 0.50;
    let fwR = max(length(vec2f(fwX * 1.38, fwY)), 0.0005);
    let r = length(vec2f(dx, dy));
    let rays = 0.048 * max(0.0, cos(atan2(dy, dx) * 8.0));
    let sun = vcBand(r, 0.165 + rays, fwR);
    let innerRing = vcBand(abs(r - 0.095), 0.018, fwR);
    col = mix(col, gold, sun);
    col = mix(col, crimson, innerRing);
    return col * weave * hemShade;
  }
  if (code == 18) {
    // Ming China Maritime Banner: imperial gold-yellow silk with vermilion frame & crimson imperial dragon-seal medallion.
    var col = vec3f(0.88, 0.67, 0.12);
    let vermilion = vec3f(0.64, 0.075, 0.055);
    let ink = vec3f(0.11, 0.065, 0.050);
    let frame = max(vcBand(min(u, 1.0 - u), 0.075, fwX), vcBand(min(v, 1.0 - v), 0.11, fwY));
    col = mix(col, vermilion, frame);
    if (pennant) {
      let mid = vcBand(abs(v - 0.50), 0.15, fwY);
      return mix(col, vermilion, mid) * weave * hemShade;
    }
    let mx = (u - 0.48) * 1.40;
    let my = v - 0.50;
    let fwM = max(length(vec2f(fwX * 1.40, fwY)), 0.0005);
    let r = length(vec2f(mx, my));
    let disc = vcBand(r, 0.21, fwM);
    let sealBox = vcBox(mx, my, 0.115, 0.115, fwX * 1.40, fwY);
    let sealBar = max(vcBox(mx, my, 0.022, 0.088, fwX * 1.40, fwY), max(vcBox(mx, my - 0.055, 0.085, 0.018, fwX * 1.40, fwY), vcBox(mx, my + 0.055, 0.085, 0.018, fwX * 1.40, fwY)));
    let sealMid = vcBox(mx, my, 0.075, 0.018, fwX * 1.40, fwY);
    col = mix(col, vermilion, disc);
    col = mix(col, vec3f(0.92, 0.74, 0.18), sealBox * 0.90);
    col = mix(col, ink, max(sealBar, sealMid));
    return col * weave * hemShade;
  }
  if (code == 20) {
    // Old Kingdom Egypt (2550 BCE): bleached Nile linen with lapis-lazuli & gold trim and the Solar Disc of Ra.
    var col = vec3f(0.91, 0.87, 0.76);
    let lapis = vec3f(0.08, 0.24, 0.48);
    let gold = vec3f(0.86, 0.66, 0.16);
    let ochre = vec3f(0.68, 0.24, 0.08);
    let outerBorder = vcBand(min(v, 1.0 - v), 0.11, fwY);
    let innerGold = vcBand(abs(min(v, 1.0 - v) - 0.135), 0.024, fwY);
    col = mix(col, lapis, outerBorder);
    col = mix(col, gold, innerGold);
    if (pennant) {
      let bar = vcBand(abs(v - 0.50), 0.12, fwY);
      return mix(col, gold, bar) * weave * hemShade;
    }
    let sx = (u - 0.48) * 1.42;
    let sy = v - 0.50;
    let fwS = max(length(vec2f(fwX * 1.42, fwY)), 0.0005);
    let wing = vcBox(sx, sy, 0.46, 0.055 * (1.0 - 0.45 * abs(sx)), fwX * 1.42, fwY);
    let wingStripe = vcBox(sx, sy + 0.025, 0.42, 0.022, fwX * 1.42, fwY);
    let sunOuter = vcBand(length(vec2f(sx, sy)), 0.165, fwS);
    let sunInner = vcBand(length(vec2f(sx, sy)), 0.115, fwS);
    col = mix(col, lapis, wing);
    col = mix(col, gold, wingStripe);
    col = mix(col, gold, sunOuter);
    col = mix(col, ochre, sunInner);
    return col * weave * hemShade;
  }
  if (code == 21) {
    // Viking Age Norse Sea-King Banner: oxblood madder wool, iron-grey & gold border, stylized raven-wing chevron.
    var col = vec3f(0.46, 0.08, 0.07);
    let iron = vec3f(0.16, 0.17, 0.19);
    let gold = vec3f(0.82, 0.64, 0.18);
    let bone = vec3f(0.86, 0.82, 0.72);
    let trim = max(vcBand(min(v, 1.0 - v), 0.09, fwY), vcBand(u, 0.06, fwX));
    col = mix(col, iron, trim);
    let lineG = vcBand(abs(min(v, 1.0 - v) - 0.11), 0.018, fwY);
    col = mix(col, gold, lineG);
    if (pennant) {
      return mix(col, bone, vcBand(abs(v - 0.50), 0.10, fwY)) * weave * hemShade;
    }
    let rx = (u - 0.46) * 1.40;
    let ry = v - 0.50;
    let fwR = max(length(vec2f(fwX * 1.40, fwY)), 0.0005);
    let shieldRing = vcBand(abs(length(vec2f(rx, ry)) - 0.24), 0.025, fwR);
    let ravenBody = vcBand(length(vec2f(rx * 1.15, ry * 0.85)), 0.11, fwR);
    let wingDiag = vcBand(abs(abs(rx) * 0.72 - (ry + 0.05) * 0.95), 0.048, fwR) * vcBand(length(vec2f(rx, ry)), 0.23, fwR);
    col = mix(col, gold, shieldRing);
    col = mix(col, iron * 0.45, max(ravenBody, wingDiag));
    return col * weave * hemShade;
  }
  if (code == 22) {
    // 1851 United States Merchant Ensign (Flying Cloud): 13 crimson/white stripes & navy star canton.
    let stripeIdx = floor(v * 13.0);
    let isRed = fract(stripeIdx * 0.5) < 0.25;
    var col = select(vec3f(0.90, 0.88, 0.83), vec3f(0.62, 0.07, 0.08), isRed);
    if (pennant) {
      let cantonP = 1.0 - vcStep(0.32, u, fwX);
      col = mix(col, vec3f(0.08, 0.15, 0.38), cantonP);
      return col * weave * hemShade;
    }
    let inCanton = (1.0 - vcStep(0.40, u, fwX)) * (1.0 - vcStep(0.538, v, fwY));
    var canton = vec3f(0.08, 0.15, 0.38);
    let gx = fract(u * 15.0) - 0.5;
    let gy = fract(v * 9.3) - 0.5;
    let star = vcBand(length(vec2f(gx, gy)), 0.20, max(length(vec2f(fwX * 15.0, fwY * 9.3)), 0.005));
    canton = mix(canton, vec3f(0.93, 0.91, 0.84), star);
    col = mix(col, canton, inCanton);
    return col * weave * hemShade;
  }
  if (code == 19) {
    // Sengoku / Nanban Japan Maritime Banner (Shuinsen): crisp white silk Hinomaru crimson sun disc with deep indigo border bands.
    var col = vec3f(0.92, 0.91, 0.86);
    let indigo = vec3f(0.08, 0.13, 0.30);
    let crimson = vec3f(0.66, 0.055, 0.068);
    let trim = vcBand(min(v, 1.0 - v), 0.11, fwY);
    col = mix(col, indigo, trim);
    if (pennant) {
      let dotP = vcBand(length(vec2f((u - 0.28) * 1.45, v - 0.50)), 0.14, max(length(vec2f(fwX * 1.45, fwY)), 0.0005));
      return mix(col, crimson, dotP) * weave * hemShade;
    }
    let sx = (u - 0.48) * 1.42;
    let sy = v - 0.50;
    let fwS = max(length(vec2f(fwX * 1.42, fwY)), 0.0005);
    let sunDisc = vcBand(length(vec2f(sx, sy)), 0.215, fwS);
    col = mix(col, crimson, sunDisc);
    return col * weave * hemShade;
  }
  if (code == 10) {
    // The Netherlands: the Prince's Flag, orange over white over blue.
    var band = vec3f(0.86, 0.38, 0.06);
    band = mix(band, vec3f(0.89, 0.87, 0.82), vcStep(0.333, v, fwY));
    band = mix(band, vec3f(0.10, 0.20, 0.48), vcStep(0.667, v, fwY));
    return band * weave * hemShade;
  }
  if (code == 5) {
    // England: a white field and the red cross of Saint George.
    var col = vec3f(0.89, 0.87, 0.82);
    let stGeorge = max(vcBand(abs(u - 0.46), 0.065, fwX), vcBand(abs(v - 0.50), 0.10, fwY));
    col = mix(col, vec3f(0.62, 0.055, 0.06), stGeorge);
    return col * weave * hemShade;
  }
  // Portugal (1): a white field, the crimson Cross of the Order of Christ and the blue quinas on their shield.
  var col = vec3f(0.89, 0.86, 0.79);
  let dx = abs(cx);
  let dy = abs(cy);
  let wV = 0.052 + 0.085 * smoothstep(0.18, 0.34, dy);
  let wH = 0.068 + 0.095 * smoothstep(0.15, 0.28, dx);
  let patteeV = vcBand(dx, wV, fwX + 0.80 * fwY) * vcBand(dy, 0.36, fwY);
  let patteeH = vcBand(dy, wH, fwY + 1.10 * fwX) * vcBand(dx, 0.30, fwX);
  let redCross = max(patteeV, patteeH);
  col = mix(col, vec3f(0.58, 0.045, 0.045), redCross);
  let innerWhite = max(vcBox(dx, dy, 0.022, 0.30, fwX, fwY), vcBox(dx, dy, 0.25, 0.028, fwX, fwY));
  col = mix(col, vec3f(0.91, 0.89, 0.84), innerWhite * redCross);
  let shieldRed = vcBox(dx, dy, 0.095, 0.125, fwX, fwY);
  col = mix(col, vec3f(0.60, 0.050, 0.050), shieldRed);
  let shieldWhite = vcBox(dx, dy, 0.068, 0.092, fwX, fwY);
  col = mix(col, vec3f(0.90, 0.88, 0.83), shieldWhite);
  let qCenter = vcBox(dx, dy, 0.018, 0.024, fwX, fwY);
  let qVert = vcBox(dx, abs(dy - 0.052), 0.018, 0.020, fwX, fwY);
  let qHoriz = vcBox(abs(dx - 0.038), dy, 0.016, 0.024, fwX, fwY);
  let quina = max(qCenter, max(qVert, qHoriz)) * shieldWhite;
  col = mix(col, vec3f(0.065, 0.16, 0.48), quina);
  return col * weave * hemShade;
}
`;
