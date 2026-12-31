const ui = require("@opencode/ui");
const { AMO, BLOB_STYLE } = require("./constants.js");
const { blobAlpha } = require("./util.js");

function createPanels(state) {
  function miniStatIcon(key, iconName, color) {
    if (iconName === "flag") {
      return ui.canvas({
        key: key + "-icon",
        w: 11,
        h: 11,
        viewBox: [12, 12],
        role: "presentation",
        shapes: [
          { kind: "line", from: [2.5, 1.5], to: [2.5, 10.5], color: color, width: 1.2, cap: "round" },
          { kind: "path", d: "M 2.5 2 L 9.5 2 L 7.8 4.5 L 9.5 7 L 2.5 7 Z", stroke: color, strokeWidth: 1.1, fill: blobAlpha(color, 0.14), join: "round" },
        ],
      });
    }
    if (typeof ui.icon === "function") {
      return ui.icon(iconName, { key: key + "-icon", size: 11, color: color });
    }
    return null;
  }

  function tileBorder(highlight, fallback) {
    return highlight ? blobAlpha(highlight, 0.55) : fallback;
  }

  function statValueSize(text) {
    const len = String(text || "").length;
    if (len >= 7) return 13;
    if (len >= 5) return 15;
    return 18;
  }

  function bendContentTransform(bends, w, h) {
    if (!bends) return { offset: undefined, scale: 1, rotate: 0 };
    const top = bends.top || 0;
    const right = bends.right || 0;
    const bottom = bends.bottom || 0;
    const left = bends.left || 0;
    const ox = Number(((left - right) * 0.28).toFixed(2));
    const oy = Number(((top - bottom) * 0.28).toFixed(2));
    const maxInward = Math.max(0, top, -bottom, left, -right);
    const base = Math.max(28, Math.min(w || 100, h || 100));
    const scale = maxInward > 0.2 ? Number(Math.max(0.93, 1 - (maxInward / base) * 0.34).toFixed(3)) : 1;
    const rotate = Number((((left + right) * 0.03) - ((top + bottom) * 0.02)).toFixed(2));
    return {
      offset: Math.abs(ox) > 0.08 || Math.abs(oy) > 0.08 ? { x: ox, y: oy } : undefined,
      scale,
      rotate,
    };
  }

  function amoStatTile(o) {
    const { key, label, value, accent, highlight, glow, iconName } = o;
    const iconColor = highlight || AMO.muted;
    const valueText = String(value);
    const rows = [
      ui.row({ key: key + "-top", w: "full", gap: 4, align: "center" }, [
        ui.text(String(label).toUpperCase(), { key: key + "-label", size: 9, weight: 600, color: highlight || AMO.dim, grow: 1 }),
        iconName ? miniStatIcon(key, iconName, iconColor) : null,
      ]),
      ui.text(valueText, { key: key + "-value", size: statValueSize(valueText), weight: 750, color: accent || "#FFFFFF", tabular: true }),
    ];
    if (glow && glow.bends) {
      const w = glow.w || 88;
      const h = glow.h || 52;
      const border = tileBorder(highlight, glow.border || AMO.line);
      const tf = bendContentTransform(glow.bends, w, h);
      const bg = ui.canvas({
        key: key + "-bent-bg",
        w: "full",
        h: "full",
        pin: { left: 0, top: 0, right: 0, bottom: 0 },
        viewBox: [w, h],
        shapes: bentPanelShapes({ bends: glow.bends, w, h, stroke: border, glowInfo: glow }),
        role: "presentation",
      });
      const inner = ui.col({
        key: key + "-inner",
        w: "full",
        gap: 2,
        pad: 6,
        px: 8,
        grow: 1,
        minW: 0,
        offset: tf.offset,
        scale: tf.scale,
        rotate: tf.rotate,
      }, rows);
      return ui.box(
        { key, grow: 1, minW: 0, minH: h, offset: glow.offset, scale: glow.scale, rotate: glow.rotate },
        [bg, inner],
      );
    }
    return ui.col(
      {
        key, gap: 2, pad: 6, px: 8,
        fill: AMO.card,
        border: tileBorder(highlight, AMO.line),
        radius: 5, grow: 1, minW: 0,
      },
      rows,
    );
  }

  function loserHorizontalEdge(o) {
    const { xStart, xEnd, y, contactX, bend, radius } = o;
    if (Math.abs(bend) < 0.15) return "L " + xEnd.toFixed(2) + " " + y.toFixed(2);
    const minX = Math.min(xStart, xEnd);
    const maxX = Math.max(xStart, xEnd);
    const span = maxX - minX;
    if (span <= 4) return "L " + xEnd.toFixed(2) + " " + y.toFixed(2);
    const inset = Math.min(18, span * 0.18);
    const cx = Math.max(minX + inset, Math.min(maxX - inset, contactX));
    const peakY = y + bend;
    const dir = xEnd >= xStart ? 1 : -1;
    const aSpan = Math.abs(cx - xStart);
    const bSpan = Math.abs(xEnd - cx);
    // Curve the ENTIRE edge (no straight L segments left underneath): two
    // cubics from the start corner, up to the contact peak, and back to the
    // end corner. Tangent stays horizontal at both corners and at the peak.
    return "C " + (xStart + dir * aSpan * 0.3).toFixed(2) + " " + y.toFixed(2) +
      ", " + (cx - dir * aSpan * 0.22).toFixed(2) + " " + peakY.toFixed(2) +
      ", " + cx.toFixed(2) + " " + peakY.toFixed(2) +
      " C " + (cx + dir * bSpan * 0.22).toFixed(2) + " " + peakY.toFixed(2) +
      ", " + (xEnd - dir * bSpan * 0.3).toFixed(2) + " " + y.toFixed(2) +
      ", " + xEnd.toFixed(2) + " " + y.toFixed(2);
  }

  function loserVerticalEdge(o) {
    const { yStart, yEnd, x, contactY, bend, radius } = o;
    if (Math.abs(bend) < 0.15) return "L " + x.toFixed(2) + " " + yEnd.toFixed(2);
    const minY = Math.min(yStart, yEnd);
    const maxY = Math.max(yStart, yEnd);
    const span = maxY - minY;
    if (span <= 4) return "L " + x.toFixed(2) + " " + yEnd.toFixed(2);
    const inset = Math.min(14, span * 0.18);
    const cy = Math.max(minY + inset, Math.min(maxY - inset, contactY));
    const peakX = x + bend;
    const dir = yEnd >= yStart ? 1 : -1;
    const aSpan = Math.abs(cy - yStart);
    const bSpan = Math.abs(yEnd - cy);
    return "C " + x.toFixed(2) + " " + (yStart + dir * aSpan * 0.3).toFixed(2) +
      ", " + peakX.toFixed(2) + " " + (cy - dir * aSpan * 0.22).toFixed(2) +
      ", " + peakX.toFixed(2) + " " + cy.toFixed(2) +
      " C " + peakX.toFixed(2) + " " + (cy + dir * bSpan * 0.22).toFixed(2) +
      ", " + x.toFixed(2) + " " + (yEnd - dir * bSpan * 0.3).toFixed(2) +
      ", " + x.toFixed(2) + " " + yEnd.toFixed(2);
  }

  function bendValue(b, keyName) {
    return b ? b[keyName] : 0;
  }

  function bendPosValue(b, keyName) {
    return b ? b[keyName] : 0.5;
  }

  function bentPanelPath(b, w, h) {
    const pw = Math.max(20, w || 100);
    const ph = Math.max(20, h || 100);
    const r = Math.min(7, Math.max(3, Math.min(pw, ph) * 0.1));
    const hRad = Math.min(52, Math.max(16, pw * 0.34));
    const vRad = Math.min(48, Math.max(14, ph * 0.44));
    const topEdge = loserHorizontalEdge({ xStart: r, xEnd: pw - r, y: 0, contactX: pw * bendPosValue(b, "topPos"), bend: bendValue(b, "top"), radius: hRad });
    const rightEdge = loserVerticalEdge({ yStart: r, yEnd: ph - r, x: pw, contactY: ph * bendPosValue(b, "rightPos"), bend: bendValue(b, "right"), radius: vRad });
    const bottomEdge = loserHorizontalEdge({ xStart: pw - r, xEnd: r, y: ph, contactX: pw * bendPosValue(b, "bottomPos"), bend: bendValue(b, "bottom"), radius: hRad });
    const leftEdge = loserVerticalEdge({ yStart: ph - r, yEnd: r, x: 0, contactY: ph * bendPosValue(b, "leftPos"), bend: bendValue(b, "left"), radius: vRad });
    return "M " + r.toFixed(2) + " 0 " + topEdge +
      " Q " + pw.toFixed(2) + " 0, " + pw.toFixed(2) + " " + r.toFixed(2) + " " + rightEdge +
      " Q " + pw.toFixed(2) + " " + ph.toFixed(2) + ", " + (pw - r).toFixed(2) + " " + ph.toFixed(2) + " " + bottomEdge +
      " Q 0 " + ph.toFixed(2) + ", 0 " + (ph - r).toFixed(2) + " " + leftEdge +
      " Q 0 0, " + r.toFixed(2) + " 0 Z";
  }

  function pushGlowBloom(shapes, ctx) {
    shapes.push({
      kind: "path",
      d: ctx.path,
      gradient: {
        kind: "radial",
        center: [ctx.gx, ctx.gy],
        radius: ctx.glowR,
        stops: [
          { offset: 0, color: blobAlpha(ctx.glowInfo.color, Math.min(0.32, 0.24 * ctx.prox)) },
          { offset: 0.45, color: blobAlpha(ctx.glowInfo.color, Math.min(0.11, 0.08 * ctx.prox)) },
          { offset: 1, color: blobAlpha(ctx.glowInfo.color, 0) },
        ],
      },
    });
  }

  function collectDotTiers(ctx) {
    const step = 16;
    const dotMaxR = Math.min(ctx.glowR * 0.8, 96);
    const xStart = Math.max(6, Math.floor((ctx.gx - dotMaxR) / step) * step + 5);
    const xEnd = Math.min(ctx.pw - 6, ctx.gx + dotMaxR);
    const yStart = Math.max(6, Math.floor((ctx.gy - dotMaxR) / step) * step + 5);
    const yEnd = Math.min(ctx.ph - 6, ctx.gy + dotMaxR);
    const dotTiers = ["", "", "", ""];
    const dotR = 1.1;
    for (let dy = yStart; dy <= yEnd; dy += step) {
      for (let dx = xStart; dx <= xEnd; dx += step) {
        const dist = Math.hypot(dx - ctx.gx, dy - ctx.gy);
        if (dist >= dotMaxR) continue;
        const fade = 1 - dist / dotMaxR;
        const alpha = fade * fade * Math.min(0.62, 0.48 * ctx.prox);
        if (alpha <= 0.035) continue;
        const ti = Math.min(3, Math.floor(fade * 4));
        dotTiers[ti] += "M" + dx.toFixed(1) + " " + (dy - dotR).toFixed(1) + "a" + dotR + " " + dotR + " 0 1 0 0 " + 2 * dotR + "a" + dotR + " " + dotR + " 0 1 0 0 " + -2 * dotR;
      }
    }
    return dotTiers;
  }

  function pushDotCluster(shapes, ctx) {
    const dotTiers = collectDotTiers(ctx);
    const baseDotAlpha = Math.min(0.62, 0.48 * ctx.prox);
    dotTiers.forEach((d, ti) => {
      if (!d) return;
      const fadeMid = (ti + 0.5) / 4;
      shapes.push({ kind: "path", d, fill: blobAlpha(ctx.glowInfo.color, fadeMid * fadeMid * baseDotAlpha) });
    });
  }

  function bentPanelShapes(o) {
    const { bends: b, w, h, stroke, glowInfo } = o;
    const pw = Math.max(20, w || 100);
    const ph = Math.max(20, h || 100);
    const path = bentPanelPath(b, pw, ph);
    const shapes = [{ kind: "path", d: path, fill: AMO.card }];
    const hasGlow = glowInfo && glowInfo.prox > 0.03 && glowInfo.color;
    if (hasGlow) {
      const prox = Math.min(1.25, glowInfo.prox);
      const gx = Number(((glowInfo.glowX != null ? glowInfo.glowX : 0.5) * pw).toFixed(1));
      const gy = Number(((glowInfo.glowY != null ? glowInfo.glowY : 0.5) * ph).toFixed(1));
      const glowR = Math.min(145, Math.max(68, Math.max(pw, ph) * 0.48));
      const ctx = { path, glowInfo, prox, gx, gy, glowR, pw, ph };
      pushGlowBloom(shapes, ctx);
      pushDotCluster(shapes, ctx);
    }
    shapes.push({
      kind: "path",
      d: path,
      stroke: stroke || AMO.line,
      strokeWidth: hasGlow ? 1.15 : 1.0,
      join: "round",
    });
    return shapes;
  }

  function pickNum(v, fallback) {
    return v != null ? v : fallback;
  }

  function resolveCardBends(e) {
    if (e.bends) return e.bends;
    return e.glow && e.glow.bends ? e.glow.bends : null;
  }

  function bentAmoCard(key, children, e, bends) {
    const glow = e.glow;
    const w = (glow && glow.w) || Math.max(80, state.panelW - 20);
    const h = (glow && glow.h) || 80;
    const tf = bendContentTransform(bends, w, h);
    const bg = ui.canvas({
      key: key + "-bent-bg",
      w: "full",
      h: "full",
      pin: { left: 0, top: 0, right: 0, bottom: 0 },
      viewBox: [w, h],
      shapes: bentPanelShapes({ bends, w, h, stroke: e.border || AMO.line, glowInfo: glow }),
      role: "presentation",
    });
    return ui.box(
      {
        key,
        w: "full",
        minH: h,
        pad: pickNum(e.pad, 8),
        gap: pickNum(e.gap, 6),
        offset: e.offset,
        scale: e.scale,
        rotate: e.rotate,
      },
      [
        bg,
        ui.col({
          key: key + "-inner",
          w: "full",
          minW: 0,
          gap: pickNum(e.gap, 6),
          offset: tf.offset,
          scale: tf.scale,
          rotate: tf.rotate,
        }, children),
      ],
    );
  }

  function amoCard(key, children, extra) {
    const e = extra || {};
    const bends = resolveCardBends(e);
    if (bends) return bentAmoCard(key, children, e, bends);
    const props = {
      key,
      gap: 6,
      pad: 8,
      fill: AMO.card,
      border: AMO.line,
      radius: pickNum(e.radius, 8),
      ...e,
    };
    return ui.col(props, children);
  }

  function smallDarkBtn(key, label, onPress, extra) {
    return ui.row(
      {
        key,
        gap: 4,
        align: "center",
        justify: "center",
        pad: 2,
        px: 6,
        py: 2,
        gradient: [AMO.steelA, AMO.steelB],
        angle: 180,
        border: AMO.line2,
        radius: 4,
        onPress,
        ...(extra || {}),
      },
      [typeof label === "string" ? ui.text(label, { key: key + "-text", size: 10, weight: 650, color: AMO.dim }) : label],
    );
  }

  function glowBounds(o) {
    const xL = o.xL != null ? o.xL : 10;
    const xR = o.xR != null ? o.xR : Math.max(xL + 20, state.panelW - 10);
    const w = Math.max(40, Math.round(xR - xL));
    const h = Math.max(36, Math.round(o.y1 - o.y0));
    return { xL, xR, yT: o.y0, yB: o.y1, w, h, amp: Math.min(12, Math.max(5, Math.min(w, h) * 0.14)) };
  }

  function blobEdgeDistances(b, bd) {
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return null;
    const xOut = b.x < bd.xL ? bd.xL - b.x : b.x > bd.xR ? b.x - bd.xR : 0;
    const yOut = b.y < bd.yT ? bd.yT - b.y : b.y > bd.yB ? b.y - bd.yB : 0;
    return {
      xOut,
      yOut,
      dTop: Math.abs(b.y - bd.yT) + xOut * 0.45,
      dBottom: Math.abs(b.y - bd.yB) + xOut * 0.45,
      dLeft: Math.abs(b.x - bd.xL) + yOut * 0.45,
      dRight: Math.abs(b.x - bd.xR) + yOut * 0.45,
      dRect: Math.hypot(xOut, yOut),
    };
  }

  function edgeBendFor(target, b, bd, dists, relX, relY, prox) {
    if (dists.minD === dists.dTop) {
      target.tTop = (b.y < bd.yT ? 1 : -0.55) * bd.amp * prox;
      target.tTopPos = relX;
    } else if (dists.minD === dists.dBottom) {
      target.tBottom = (b.y > bd.yB ? -1 : 0.55) * bd.amp * prox;
      target.tBottomPos = relX;
    } else if (dists.minD === dists.dLeft) {
      target.tLeft = (b.x < bd.xL ? 1 : -0.55) * bd.amp * prox;
      target.tLeftPos = relY;
    } else if (dists.minD === dists.dRight) {
      target.tRight = (b.x > bd.xR ? -1 : 0.55) * bd.amp * prox;
      target.tRightPos = relY;
    }
  }

  function glowTargetFor(b, bd, dists, prox) {
    const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
    const cyMid = (bd.yT + bd.yB) / 2;
    const ny = Math.max(-1, Math.min(1, (b.y - cyMid) / Math.max(1, (bd.yB - bd.yT) / 2)));
    const nx = b.x < (bd.xL + bd.xR) / 2 ? -1 : 1;
    const relX = Math.max(0.08, Math.min(0.92, (b.x - bd.xL) / Math.max(1, bd.xR - bd.xL)));
    const relY = Math.max(0.08, Math.min(0.92, (b.y - bd.yT) / Math.max(1, bd.yB - bd.yT)));
    const target = {
      best: prox,
      color: st.base,
      ox: -nx * 3.5 * prox,
      oy: -ny * 2.5 * prox,
      rot: nx * 0.65 * prox,
      tTop: 0, tRight: 0, tBottom: 0, tLeft: 0,
      tTopPos: 0.5, tRightPos: 0.5, tBottomPos: 0.5, tLeftPos: 0.5,
      tGlowX: relX,
      tGlowY: relY,
    };
    edgeBendFor(target, b, bd, dists, relX, relY, prox);
    return target;
  }

  function computeGlowTargets(roster, bd) {
    let best = { best: 0, color: null, ox: 0, oy: 0, rot: 0, tTop: 0, tRight: 0, tBottom: 0, tLeft: 0, tTopPos: 0.5, tRightPos: 0.5, tBottomPos: 0.5, tLeftPos: 0.5, tGlowX: 0.5, tGlowY: 0.5 };
    for (const b of roster) {
      const dists = blobEdgeDistances(b, bd);
      if (!dists) continue;
      const minD = Math.min(dists.dRect, dists.dTop, dists.dBottom, dists.dLeft, dists.dRight);
      if (minD >= 68) continue;
      const stuckBoost = String(b.state) === "error" ? 1.25 : 1.0;
      const prox = Math.max(0, 1 - minD / 68) * stuckBoost;
      if (prox > best.best) best = glowTargetFor(b, bd, { ...dists, minD }, prox);
    }
    return best;
  }

  function stepBendSprings(ps, target, now) {
    if (state.reducedMotion || state.paused) return;
    const dt = Math.max(0.2, Math.min(3, (now - ps.last) / 16.7 || 1));
    ps.last = now;
    const stiff = Math.min(0.5, 0.22 * dt);
    const damp = Math.pow(0.72, dt);
    ps.topVel = (ps.topVel + (target.tTop - ps.top) * stiff) * damp;
    ps.top += ps.topVel;
    ps.rightVel = (ps.rightVel + (target.tRight - ps.right) * stiff) * damp;
    ps.right += ps.rightVel;
    ps.bottomVel = (ps.bottomVel + (target.tBottom - ps.bottom) * stiff) * damp;
    ps.bottom += ps.bottomVel;
    ps.leftVel = (ps.leftVel + (target.tLeft - ps.left) * stiff) * damp;
    ps.left += ps.leftVel;
    const lerpP = Math.min(0.6, 0.24 * dt);
    ps.topPos += (target.tTopPos - ps.topPos) * lerpP;
    ps.rightPos += (target.tRightPos - ps.rightPos) * lerpP;
    ps.bottomPos += (target.tBottomPos - ps.bottomPos) * lerpP;
    ps.leftPos += (target.tLeftPos - ps.leftPos) * lerpP;
    ps.glowX += (target.tGlowX - ps.glowX) * lerpP;
    ps.glowY += (target.tGlowY - ps.glowY) * lerpP;
  }

  function bendStateFor(key, now) {
    let ps = state.bend[key];
    if (!ps) {
      ps = {
        top: 0, topVel: 0, topPos: 0.5,
        right: 0, rightVel: 0, rightPos: 0.5,
        bottom: 0, bottomVel: 0, bottomPos: 0.5,
        left: 0, leftVel: 0, leftPos: 0.5,
        glowX: 0.5, glowY: 0.5,
        last: now,
      };
      state.bend[key] = ps;
    }
    return ps;
  }

  function panelGlow(o) {
    const { key, roster } = o;
    const bd = glowBounds(o);
    const target = computeGlowTargets(roster, bd);
    const now = Date.now();
    const ps = bendStateFor(key, now);
    stepBendSprings(ps, target, now);
    const active = target.best > 0.03;
    return {
      w: bd.w,
      h: bd.h,
      color: target.color || AMO.line,
      glowX: Number(ps.glowX.toFixed(3)),
      glowY: Number(ps.glowY.toFixed(3)),
      border: active && target.color ? blobAlpha(target.color, 0.30 + Math.min(0.6, target.best * 0.58)) : undefined,
      fill: AMO.card,
      offset: active ? { x: Number(target.ox.toFixed(2)), y: Number(target.oy.toFixed(2)) } : undefined,
      scale: active ? 1 + 0.015 * target.best : 1,
      rotate: active ? Number(target.rot.toFixed(2)) : 0,
      bends: {
        top: Number(ps.top.toFixed(2)),
        right: Number(ps.right.toFixed(2)),
        bottom: Number(ps.bottom.toFixed(2)),
        left: Number(ps.left.toFixed(2)),
        topPos: Number(ps.topPos.toFixed(3)),
        rightPos: Number(ps.rightPos.toFixed(3)),
        bottomPos: Number(ps.bottomPos.toFixed(3)),
        leftPos: Number(ps.leftPos.toFixed(3)),
      },
      prox: target.best,
    };
  }

  return { miniStatIcon, amoStatTile, bentPanelPath, bentPanelShapes, amoCard, smallDarkBtn, panelGlow };
}

module.exports = { createPanels };
