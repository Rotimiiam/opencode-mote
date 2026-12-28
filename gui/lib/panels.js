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

  function amoStatTile(o) {
    const { key, label, value, accent, highlight, glow, iconName } = o;
    const iconColor = highlight || AMO.muted;
    const inner = ui.col(
      { key: key + "-inner", gap: 2, pad: 6, px: 8, grow: 1, minW: 0 },
      [
        ui.row({ key: key + "-top", w: "full", gap: 4, align: "center" }, [
          ui.text(String(label).toUpperCase(), { key: key + "-label", size: 9, weight: 600, color: highlight || AMO.dim, grow: 1 }),
          iconName ? miniStatIcon(key, iconName, iconColor) : null,
        ]),
        ui.text(String(value), { key: key + "-value", size: 20, weight: 750, color: accent || "#FFFFFF", tabular: true }),
      ],
    );
    if (glow && glow.bends) {
      const w = glow.w || 88;
      const h = glow.h || 52;
      const border = highlight ? blobAlpha(highlight, 0.55) : glow.border || AMO.line;
      const bg = ui.canvas({
        key: key + "-bent-bg",
        w: "full",
        h: "full",
        pin: { left: 0, top: 0, right: 0, bottom: 0 },
        viewBox: [w, h],
        shapes: bentPanelShapes({ bends: glow.bends, w, h, stroke: border, glowInfo: glow }),
        role: "presentation",
      });
      return ui.box(
        {
          key,
          grow: 1,
          minW: 0,
          h: h,
          offset: glow.offset,
          scale: glow.scale,
          rotate: glow.rotate,
        },
        [bg, inner],
      );
    }
    return ui.col(
      {
        key,
        gap: 2,
        pad: 6,
        px: 8,
        fill: AMO.card,
        border: highlight ? blobAlpha(highlight, 0.55) : AMO.line,
        radius: 5,
        grow: 1,
        minW: 0,
      },
      [
        ui.row({ key: key + "-top", w: "full", gap: 4, align: "center" }, [
          ui.text(String(label).toUpperCase(), { key: key + "-label", size: 9, weight: 600, color: highlight || AMO.dim, grow: 1 }),
          iconName ? miniStatIcon(key, iconName, iconColor) : null,
        ]),
        ui.text(String(value), { key: key + "-value", size: 20, weight: 750, color: accent || "#FFFFFF", tabular: true }),
      ],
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

  function bentPanelPath(b, w, h) {
    const pw = Math.max(20, w || 100);
    const ph = Math.max(20, h || 100);
    const r = Math.min(7, Math.max(3, Math.min(pw, ph) * 0.1));
    const hRad = Math.min(52, Math.max(16, pw * 0.34));
    const vRad = Math.min(48, Math.max(14, ph * 0.44));
    const top = b ? b.top : 0;
    const right = b ? b.right : 0;
    const bottom = b ? b.bottom : 0;
    const left = b ? b.left : 0;
    const topEdge = loserHorizontalEdge({ xStart: r, xEnd: pw - r, y: 0, contactX: pw * (b ? b.topPos : 0.5), bend: top, radius: hRad });
    const rightEdge = loserVerticalEdge({ yStart: r, yEnd: ph - r, x: pw, contactY: ph * (b ? b.rightPos : 0.5), bend: right, radius: vRad });
    const bottomEdge = loserHorizontalEdge({ xStart: pw - r, xEnd: r, y: ph, contactX: pw * (b ? b.bottomPos : 0.5), bend: bottom, radius: hRad });
    const leftEdge = loserVerticalEdge({ yStart: ph - r, yEnd: r, x: 0, contactY: ph * (b ? b.leftPos : 0.5), bend: left, radius: vRad });
    return "M " + r.toFixed(2) + " 0 " + topEdge +
      " Q " + pw.toFixed(2) + " 0, " + pw.toFixed(2) + " " + r.toFixed(2) + " " + rightEdge +
      " Q " + pw.toFixed(2) + " " + ph.toFixed(2) + ", " + (pw - r).toFixed(2) + " " + ph.toFixed(2) + " " + bottomEdge +
      " Q 0 " + ph.toFixed(2) + ", 0 " + (ph - r).toFixed(2) + " " + leftEdge +
      " Q 0 0, " + r.toFixed(2) + " 0 Z";
  }

  function bentPanelShapes(o) {
    const { bends: b, w, h, stroke, glowInfo } = o;
    const pw = Math.max(20, w || 100);
    const ph = Math.max(20, h || 100);
    const path = bentPanelPath(b, pw, ph);
    const shapes = [
      // Clean matte AMOLED card surface matching Stitch (#0A0A0A resting).
      {
        kind: "path",
        d: path,
        fill: AMO.card,
      },
    ];
    const hasGlow = glowInfo && glowInfo.prox > 0.03 && glowInfo.color;
    if (hasGlow) {
      const prox = Math.min(1.25, glowInfo.prox);
      const gx = Number(((glowInfo.glowX != null ? glowInfo.glowX : 0.5) * pw).toFixed(1));
      const gy = Number(((glowInfo.glowY != null ? glowInfo.glowY : 0.5) * ph).toFixed(1));
      const glowR = Math.min(145, Math.max(68, Math.max(pw, ph) * 0.48));
      // Clipped radial bloom inside the bent card silhouette (zero bleed outside).
      shapes.push({
        kind: "path",
        d: path,
        gradient: {
          kind: "radial",
          center: [gx, gy],
          radius: glowR,
          stops: [
            { offset: 0, color: blobAlpha(glowInfo.color, Math.min(0.32, 0.24 * prox)) },
            { offset: 0.45, color: blobAlpha(glowInfo.color, Math.min(0.11, 0.08 * prox)) },
            { offset: 1, color: blobAlpha(glowInfo.color, 0) },
          ],
        },
      });
      // Localized halftone dot cluster ONLY inside active card near contact point.
      // Dots are merged into 4 alpha-tier SVG paths (instead of one shape per dot) to keep
      // per-frame canvas op counts low on busy boards.
      const step = 16;
      const dotMaxR = Math.min(glowR * 0.8, 96);
      const minX = 6;
      const maxX = pw - 6;
      const minY = 6;
      const maxY = ph - 6;
      const xStart = Math.max(minX, Math.floor((gx - dotMaxR) / step) * step + 5);
      const xEnd = Math.min(maxX, gx + dotMaxR);
      const yStart = Math.max(minY, Math.floor((gy - dotMaxR) / step) * step + 5);
      const yEnd = Math.min(maxY, gy + dotMaxR);
      const dotTiers = ["", "", "", ""];
      const dotR = 1.1;
      for (let dy = yStart; dy <= yEnd; dy += step) {
        for (let dx = xStart; dx <= xEnd; dx += step) {
          const dist = Math.hypot(dx - gx, dy - gy);
          if (dist < dotMaxR) {
            const fade = 1 - dist / dotMaxR;
            const alpha = fade * fade * Math.min(0.62, 0.48 * prox);
            if (alpha > 0.035) {
              const ti = Math.min(3, Math.floor(fade * 4));
              const px1 = dx.toFixed(1);
              const py1 = dy.toFixed(1);
              dotTiers[ti] += "M" + px1 + " " + (Number(py1) - dotR).toFixed(1) + "a" + dotR + " " + dotR + " 0 1 0 0 " + 2 * dotR + "a" + dotR + " " + dotR + " 0 1 0 0 " + -2 * dotR;
            }
          }
        }
      }
      const baseDotAlpha = Math.min(0.62, 0.48 * prox);
      dotTiers.forEach((d, ti) => {
        if (!d) return;
        const fadeMid = (ti + 0.5) / 4;
        shapes.push({ kind: "path", d, fill: blobAlpha(glowInfo.color, fadeMid * fadeMid * baseDotAlpha) });
      });
    }
    // Crisp 1px bent outline (aspect-accurate in pixel viewBox).
    shapes.push({
      kind: "path",
      d: path,
      stroke: stroke || AMO.line,
      strokeWidth: hasGlow ? 1.15 : 1.0,
      join: "round",
    });
    return shapes;
  }

  function amoCard(key, children, extra) {
    const e = extra || {};
    const glow = e.glow;
    if (e.bends || (glow && glow.bends)) {
      const bends = e.bends || glow.bends;
      const w = (glow && glow.w) || Math.max(80, state.panelW - 20);
      const h = (glow && glow.h) || 80;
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
          h: h,
          pad: e.pad != null ? e.pad : 8,
          gap: e.gap != null ? e.gap : 6,
          offset: e.offset,
          scale: e.scale,
          rotate: e.rotate,
        },
        [bg, ui.col({ key: key + "-inner", w: "full", gap: e.gap != null ? e.gap : 6 }, children)],
      );
    }
    const props = {
      key,
      gap: 6,
      pad: 8,
      fill: AMO.card,
      border: AMO.line,
      radius: e.radius != null ? e.radius : 8,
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

  function panelGlow(o) {
    const { key, y0, y1, roster, mode } = o;
    const xLArg = o.xL;
    const xRArg = o.xR;
    const xL = xLArg != null ? xLArg : 10;
    const xR = xRArg != null ? xRArg : Math.max(xL + 20, state.panelW - 10);
    const yT = y0;
    const yB = y1;
    const w = Math.max(40, Math.round(xR - xL));
    const h = Math.max(36, Math.round(yB - yT));
    const amp = Math.min(16, Math.max(7, Math.min(w, h) * 0.19));
    let best = 0;
    let color = null;
    let ox = 0;
    let oy = 0;
    let rot = 0;
    let tTop = 0, tRight = 0, tBottom = 0, tLeft = 0;
    let tTopPos = 0.5, tRightPos = 0.5, tBottomPos = 0.5, tLeftPos = 0.5;
    let tGlowX = 0.5, tGlowY = 0.5;

    roster.forEach((b) => {
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const xOut = b.x < xL ? xL - b.x : b.x > xR ? b.x - xR : 0;
      const yOut = b.y < yT ? yT - b.y : b.y > yB ? b.y - yB : 0;
      const dRect = Math.hypot(xOut, yOut);
      const dTop = Math.abs(b.y - yT) + xOut * 0.45;
      const dBottom = Math.abs(b.y - yB) + xOut * 0.45;
      const dLeft = Math.abs(b.x - xL) + yOut * 0.45;
      const dRight = Math.abs(b.x - xR) + yOut * 0.45;
      const minD = Math.min(dRect, dTop, dBottom, dLeft, dRight);
      if (minD < 68) {
        const stuckBoost = String(b.state) === "error" ? 1.25 : 1.0;
        const prox = Math.max(0, 1 - minD / 68) * stuckBoost;
        if (prox > best) {
          best = prox;
          const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
          color = st.base;
          const cyMid = (yT + yB) / 2;
          const ny = Math.max(-1, Math.min(1, (b.y - cyMid) / Math.max(1, (yB - yT) / 2)));
          const nx = b.x < (xL + xR) / 2 ? -1 : 1;
          ox = -nx * 3.5 * prox;
          oy = -ny * 2.5 * prox;
          rot = nx * 0.65 * prox;
          const relX = Math.max(0.08, Math.min(0.92, (b.x - xL) / Math.max(1, xR - xL)));
          const relY = Math.max(0.08, Math.min(0.92, (b.y - yT) / Math.max(1, yB - yT)));
          tGlowX = relX;
          tGlowY = relY;
          tTop = 0; tRight = 0; tBottom = 0; tLeft = 0;
          if (minD === dTop) {
            tTop = (b.y < yT ? 1 : -0.8) * amp * prox;
            tTopPos = relX;
          } else if (minD === dBottom) {
            tBottom = (b.y > yB ? -1 : 0.8) * amp * prox;
            tBottomPos = relX;
          } else if (minD === dLeft) {
            tLeft = (b.x < xL ? 1 : -0.8) * amp * prox;
            tLeftPos = relY;
          } else if (minD === dRight) {
            tRight = (b.x > xR ? -1 : 0.8) * amp * prox;
            tRightPos = relY;
          }
        }
      }
    });

    let ps = state.bend[key];
    const now = Date.now();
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
    if (!state.reducedMotion && !state.paused) {
      const dt = Math.max(0.2, Math.min(3, (now - ps.last) / 16.7 || 1));
      ps.last = now;
      const stiff = Math.min(0.5, 0.22 * dt);
      const damp = Math.pow(0.72, dt);
      ps.topVel = (ps.topVel + (tTop - ps.top) * stiff) * damp;
      ps.top += ps.topVel;
      ps.rightVel = (ps.rightVel + (tRight - ps.right) * stiff) * damp;
      ps.right += ps.rightVel;
      ps.bottomVel = (ps.bottomVel + (tBottom - ps.bottom) * stiff) * damp;
      ps.bottom += ps.bottomVel;
      ps.leftVel = (ps.leftVel + (tLeft - ps.left) * stiff) * damp;
      ps.left += ps.leftVel;
      const lerpP = Math.min(0.6, 0.24 * dt);
      ps.topPos += (tTopPos - ps.topPos) * lerpP;
      ps.rightPos += (tRightPos - ps.rightPos) * lerpP;
      ps.bottomPos += (tBottomPos - ps.bottomPos) * lerpP;
      ps.leftPos += (tLeftPos - ps.leftPos) * lerpP;
      ps.glowX += (tGlowX - ps.glowX) * lerpP;
      ps.glowY += (tGlowY - ps.glowY) * lerpP;
    }

    const active = best > 0.03;
    return {
      w,
      h,
      color: color || AMO.line,
      glowX: Number(ps.glowX.toFixed(3)),
      glowY: Number(ps.glowY.toFixed(3)),
      border: active && color ? blobAlpha(color, 0.30 + Math.min(0.6, best * 0.58)) : undefined,
      fill: AMO.card,
      offset: active ? { x: Number(ox.toFixed(2)), y: Number(oy.toFixed(2)) } : undefined,
      scale: active ? 1 + 0.015 * best : 1,
      rotate: active ? Number(rot.toFixed(2)) : 0,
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
      prox: best,
    };
  }

  return { miniStatIcon, amoStatTile, bentPanelPath, bentPanelShapes, amoCard, smallDarkBtn, panelGlow };
}

module.exports = { createPanels };
