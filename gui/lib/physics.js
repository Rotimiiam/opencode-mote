const { BLOB_QUOTES } = require("./constants.js");

const BLOB_FRACTIONS = [
  [0.78, 0.14],
  [0.9, 0.86],
  [0.1, 0.88],
  [0.2, 0.14],
  [0.74, 0.56],
  [0.32, 0.8],
  [0.6, 0.92],
];

function createPhysics(P) {
  const blobPhysics = P.blobPhysics;
  const buildBlobRoster = (...a) => P.buildBlobRoster(...a);
  const blobModeFromSnapshot = (...a) => P.blobModeFromSnapshot(...a);
  const pushBlobShape = (...a) => P.pushBlobShape(...a);
  const notifyPanelChanged = () => P.notifyPanelChanged();

  function blobHome(index) {
    const f = BLOB_FRACTIONS[index % BLOB_FRACTIONS.length];
    return [f[0] * P.globalW, f[1] * P.globalH];
  }

  function pickQuote(role) {
    const list = BLOB_QUOTES[String(role || "").toLowerCase()] || BLOB_QUOTES.worker;
    return list[Math.floor(Math.random() * list.length)] || "Hi!";
  }

  function triggerWake(index) {
    P.boostAnimation();
    const e = blobPhysics.entities[index];
    if (!e) return;
    const now = Date.now();
    const role = blobPhysics.roles[index] || "worker";
    e.vx += (e.x < P.globalW / 2 ? 1 : -1) * (80 + Math.random() * 50);
    e.vy -= 160 + Math.random() * 80;
    e.hopBoost = 1.85;
    e.elasticBounce = 1.0;
    e.elasticPhase = 0;
    e.depthState = "FRONT";
    e.stateStartTime = now;
    e.stateDuration = 3200 + Math.random() * 1400;
    e.awakeUntil = now + 2600;
    blobPhysics.bubble = { role, text: pickQuote(role), until: now + 2000, index };
  }

  function triggerAllBlobs() {
    P.boostAnimation(7000);
    const now = Date.now();
    blobPhysics.entities.forEach((e) => {
      e.vx += (Math.random() - 0.5) * 240;
      e.vy -= 150 + Math.random() * 90;
      e.hopBoost = 1.85;
      e.elasticBounce = 1.0;
      e.elasticPhase = 0;
      e.depthState = "FRONT";
      e.stateStartTime = now;
      e.stateDuration = 3600;
      e.awakeUntil = now + 3200;
    });
    blobPhysics.bubble = { role: "orchestrator", text: "Crew awake!", until: now + 2000 };
  }

  function updateReadingState(b, pointerActive) {
    b.reading = false;
    if (!pointerActive) return;
    const d = Math.hypot(b.x - blobPhysics.pointer.x, b.y - blobPhysics.pointer.y);
    if (d >= 90) return;
    b.reading = true;
    b.awake = true;
    b.vx *= 0.55;
    b.vy *= 0.55;
  }

  function buildGlobalOverlayShapes(now) {
    const snap = P.info && P.info.snapshot;
    const mode = blobModeFromSnapshot(snap, now);
    const roster = buildBlobRoster(snap, mode, now);
    syncAndStepBlobs(roster, now);
    const sidebarLeft = Math.max(0, P.globalW - P.panelW);
    const shapes = [];
    const animate = !P.reducedMotion && !P.paused;
    const sec = animate ? now / 1000 : 0;
    const pointerActive = blobPhysics.pointer.inside && blobPhysics.pointer.at > 0 && now - blobPhysics.pointer.at < 1600;
    const hitPoints = [];
    roster.forEach((b, idx) => {
      updateReadingState(b, pointerActive);
      // Sidebar-local copies are drawn by the Mote panel; global overlay draws the rest.
      if (b.x < sidebarLeft + 18) {
        pushBlobShape({ shapes, blob: b, idx, sec, animate, now });
        hitPoints.push({ x: b.x, y: b.y, idx });
      }
    });
    return { shapes: shapes, w: P.globalW, h: P.globalH, hitPoints };
  }

  function syncBlobEntities(roster, now) {
  const key = roster.map((b) => b.name + ":" + b.role).join("|");
  if (blobPhysics.key !== key) {
    blobPhysics.key = key;
    blobPhysics.last = now;
    blobPhysics.bubble = null;
    blobPhysics.roles = roster.map((b) => b.role);
    blobPhysics.entities = roster.map((b, i) => {
      const pos = blobHome(i);
      return {
        name: b.name,
        x: pos[0],
        y: pos[1],
        vx: 0,
        vy: 0,
        edge: i % 2 === 0 ? "left" : "right",
        slotIdx: i,
        phase: i * 1.37,
        wanderPhase: i * 1.6,
        depthState: "BEHIND",
        stateStartTime: now,
        stateDuration: 1400 + i * 420,
        squeeze: 0.25,
        depthScale: 0.9,
        hopBoost: 0,
        elasticBounce: 0,
        elasticPhase: 0,
        bounce: 0,
        awakeUntil: 0,
        isStuck: false,
      };
    });
  }
  blobPhysics.roles = roster.map((b) => b.role);
  if (blobPhysics.bubble && now > blobPhysics.bubble.until) blobPhysics.bubble = null;
  }

  function settleSleepingBlob(e, blob, animate) {
    if (blob) {
      e.vx = 0;
      e.vy = 0;
      e.squeeze = animate ? e.squeeze + (0.22 - e.squeeze) * 0.2 : 0.22;
      e.bounceOffset = 0;
      blob.x = e.x;
      blob.y = e.y;
      blob.squeeze = e.squeeze;
      blob.depthScale = e.depthScale;
      blob.hopBoost = 0;
      blob.elasticWave = 0;
      blob.bounceOffset = 0;
      blob.behind = e.depthState === "BEHIND" || e.depthState === "ENTERING";
      blob.awake = false;
      blob.depthState = e.depthState;
      return;
    }
  }

  function transitionDepthTo(e, state, now, duration) {
    e.depthState = state;
    e.stateStartTime = now;
    e.stateDuration = duration;
  }

  function depthBehind(o) {
    const { e, baseEdgeX, elapsed, now } = o;
    const targetX = baseEdgeX;
    if (realElapsed(elapsed) >= e.stateDuration) transitionDepthTo(e, "EMERGING", now, 650);
    return { targetX, targetSqueeze: 0.25, targetDepthScale: 0.9 };
  }

  function depthEmerging(o) {
    const { e, baseEdgeX, elapsed, now } = o;
    const p = Math.min(1, elapsed / e.stateDuration);
    let targetSqueeze;
    let targetDepthScale;
    if (p < 0.5) {
      targetSqueeze = 1.15;
      targetDepthScale = 0.94;
    } else {
      targetSqueeze = -0.35 * Math.sin(((p - 0.5) / 0.5) * Math.PI);
      targetDepthScale = 1.0;
      if (e.hopBoost < 0.3) e.hopBoost = 1.1;
    }
    if (p >= 1) transitionDepthTo(e, "FRONT", now, 2400 + Math.random() * 1800);
    return { targetX: baseEdgeX, targetSqueeze, targetDepthScale };
  }

  function depthFront(o) {
    const { e, baseEdgeX, elapsed, now } = o;
    if (elapsed >= e.stateDuration) transitionDepthTo(e, "ENTERING", now, 650);
    return { targetX: baseEdgeX, targetSqueeze: 0, targetDepthScale: 1.0 };
  }

  function depthEntering(o) {
    const { e, baseEdgeX, elapsed, now } = o;
    const p = Math.min(1, elapsed / e.stateDuration);
    let targetSqueeze;
    let targetDepthScale;
    if (p < 0.5) {
      targetSqueeze = 1.15;
      targetDepthScale = 0.95;
    } else {
      targetSqueeze = 0.55 - 0.2 * Math.sin(((p - 0.5) / 0.5) * Math.PI);
      targetDepthScale = 0.9;
    }
    if (p >= 1) transitionDepthTo(e, "BEHIND", now, 2200 + Math.random() * 1400);
    return { targetX: baseEdgeX, targetSqueeze, targetDepthScale };
  }

  function depthTargetFor(o) {
    if (o.e.depthState === "BEHIND") return depthBehind(o);
    if (o.e.depthState === "EMERGING") return depthEmerging(o);
    if (o.e.depthState === "FRONT") return depthFront(o);
    return depthEntering(o);
  }

  function applyPointerPush(e, c) {
    if (!c.pointerActive) return;
    const dx = e.x - blobPhysics.pointer.x;
    const dy = e.y - blobPhysics.pointer.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 1 && dist < 95) {
      const push = (95 - dist) / 95;
      e.vx += (dx / dist) * push * 700 * c.dt;
      e.vy += (dy / dist) * push * 700 * c.dt;
    }
  }

  function clampBlobToBounds(e, c) {
    if (e.x < c.minX) { e.x = c.minX; e.vx = Math.abs(e.vx) * 0.8; }
    if (e.x > c.maxX) { e.x = c.maxX; e.vx = -Math.abs(e.vx) * 0.8; }
    if (e.y < c.minY) { e.y = c.minY; e.vy = Math.abs(e.vy) * 0.8; }
    if (e.y > c.maxY) { e.y = c.maxY; e.vy = -Math.abs(e.vy) * 0.8; }
  }

  function decayBlob(e, target, c) {
    e.squeeze += (target.targetSqueeze - e.squeeze) * Math.min(1, c.dt * 10);
    e.depthScale += (target.targetDepthScale - e.depthScale) * Math.min(1, c.dt * 8);
    e.hopBoost *= Math.max(0, 1 - c.dt * 3.0);
    e.elasticBounce *= Math.max(0, 1 - c.dt * 2.5);
    e.elasticPhase += c.dt * 22;
    e.bounce *= Math.max(0, 1 - c.dt * 2.5);
  }

  function integrateBlob(e, target, c, isWorking) {
    if (c.dt > 0) {
      const stiffness = isWorking ? 7.5 : 5.5;
      e.vx += (target.targetX - e.x) * stiffness * c.dt;
      e.vy += (target.targetY - e.y) * stiffness * c.dt;
      applyPointerPush(e, c);
      const damp = 1 - Math.min(0.85, c.dt * 2.6);
      e.vx *= damp;
      e.vy *= damp;
      e.x += e.vx * c.dt;
      e.y += e.vy * c.dt;
      clampBlobToBounds(e, c);
      decayBlob(e, target, c);
    }
  }

  function computeBlobTarget(e, i, c, isWorking) {
    const resting = Math.sin(e.wanderPhase * 0.16 + i * 2.1) > 0.62;
    const chatRight = Math.max(180, P.globalW - P.panelW - 36);
    const roamX = P.globalW * (0.5 + Math.sin(e.wanderPhase * 0.22 + i * 1.3) * 0.43);
    const restX = chatRight * (0.45 + 0.18 * Math.sin(i * 1.9));
    const baseEdgeX = Math.max(c.minX + 16, Math.min(c.maxX - 16, resting ? restX : roamX));
    const baseY = resting
      ? Math.max(c.minY + 12, P.globalH - 150 - (i % 3) * 22)
      : P.globalH * (0.52 + Math.cos(e.wanderPhase * 0.19 + i * 1.7) * 0.31);
    const targetY = Math.max(c.minY + 12, Math.min(c.maxY - 12, baseY + Math.cos(e.wanderPhase * 0.7) * 35));
    const elapsed = c.now - e.stateStartTime;
    e.phase += c.dt * (isWorking ? 4.0 : 2.2);
    e.wanderPhase += c.dt * (isWorking ? 0.95 : 0.68);
    const target = depthTargetFor({ e, baseEdgeX, elapsed, now: c.now, isWorking });
    target.targetY = targetY;
    target.elapsed = elapsed;
    return target;
  }

  function isBlobBehind(e, elapsed) {
    if (e.depthState === "BEHIND") return true;
    if (e.depthState === "EMERGING") return Math.min(1, elapsed / e.stateDuration) < 0.5;
    if (e.depthState === "ENTERING") return Math.min(1, elapsed / e.stateDuration) >= 0.5;
    return false;
  }

  function writeBlobBack(e, blob, isWorking, now, elapsed) {
    if (!blob) return;
    const behind = isBlobBehind(e, elapsed);
    e.behind = behind;
    blob.x = e.x;
    blob.y = e.y;
    blob.squeeze = e.squeeze;
    blob.depthScale = e.depthScale;
    blob.hopBoost = e.hopBoost;
    blob.elasticWave = e.elasticBounce > 0.01 ? Math.sin(e.elasticPhase) * e.elasticBounce : 0;
    blob.bounceOffset = Math.abs(Math.sin(e.phase)) * (isWorking ? 6 : 2.2) + e.hopBoost * 28;
    blob.behind = behind;
    blob.awake = now < e.awakeUntil;
    blob.depthState = e.depthState;
  }

  function stepBlobEntity(e, i, c) {
    const blob = c.roster[i];
    const isWorking = blob && (blob.state === "working" || blob.state === "done");
    const sleepingBlob = !isWorking && c.now >= e.awakeUntil;
    if (sleepingBlob && blob) { settleSleepingBlob(e, blob, c.animate); return; }
    const target = computeBlobTarget(e, i, c, isWorking);
    integrateBlob(e, target, c, isWorking);
    writeBlobBack(e, blob, isWorking, c.now, target.elapsed);
  }

  function computeStepDt(animate, now) {
    if (blobPhysics.last === 0) blobPhysics.last = now;
    let dt = (now - blobPhysics.last) / 1000;
    blobPhysics.last = now;
    if (!animate) dt = 0;
    if (!isFinite(dt) || dt < 0) dt = 0;
    if (dt > 0.08) dt = 0.08;
    return dt;
  }

  function syncAndStepBlobs(roster, now) {
    syncBlobEntities(roster, now);
    const animate = !P.reducedMotion && !P.paused;
    const dt = computeStepDt(animate, now);
    const pointerActive = blobPhysics.pointer.inside && blobPhysics.pointer.at > 0 && now - blobPhysics.pointer.at < 1800;
    const minX = 24;
    const maxX = Math.max(minX + 40, P.globalW - 24);
    const minY = 58;
    const maxY = Math.max(minY + 40, P.globalH - 42);
    const c = { roster, now, dt, animate, pointerActive, minX, maxX, minY, maxY };
    blobPhysics.entities.forEach((e, i) => stepBlobEntity(e, i, c));
  }

  function realElapsed(v) {
    return Number.isFinite(v) ? v : 0;
  }

  function validPointerEvent(ev) {
    if (!ev) return false;
    return typeof ev.nx === "number" && typeof ev.ny === "number";
  }

  function handleBlobPointerMove(ev) {
    if (!validPointerEvent(ev)) return;
    blobPhysics.pointer.x = ev.nx * P.panelW;
    blobPhysics.pointer.y = ev.ny * P.panelH;
    blobPhysics.pointer.at = Date.now();
    blobPhysics.pointer.inside = ev.inside !== false;
  }

  function handleBlobPointerDown(ev) {
    if (!validPointerEvent(ev)) return;
    const px = ev.nx * P.panelW;
    const py = ev.ny * P.panelH;
    let best = -1;
    let bestDist = 62;
    blobPhysics.entities.forEach((e, i) => {
      const d = Math.hypot(e.x - px, e.y - py);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    if (best >= 0) {
      triggerWake(best);
      notifyPanelChanged();
    }
  }

  return { triggerWake, triggerAllBlobs, buildGlobalOverlayShapes, syncAndStepBlobs, handleBlobPointerMove, handleBlobPointerDown };
}

module.exports = { createPhysics };
