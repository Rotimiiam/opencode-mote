const ui = require("@opencode/ui");
const { AMO, BLOB_STYLE } = require("./constants.js");
const { blobAlpha, roleTitle, roleInitials, toneFor, fmtTime } = require("./util.js");
const { logoAnim, titleBarBgShapes, statusPingShapes } = require("./titlebar.js");

function createRenderSections(deps) {
  const { panelGlow, amoCard, amoStatTile, smallDarkBtn, blobCounts, buildBlobLayers, notifyPanelChanged, triggerWake, Images, ensureLogoImage, ensureWordmarkImage } = deps;

  function buildHubHeader(R) {
    const hubSub =
      R.mode === "completed"
        ? "mission complete // " + R.doneTasks + "/" + R.tasks.length
        : R.mode === "error"
          ? R.failedTask || (R.board && String(R.board.status || "").toLowerCase() === "error")
            ? "halted // task failed"
            : R.blockedTask
              ? "paused // task blocked"
              : "stopped // workers exited"
          : R.mode === "idle"
            ? (!R.hasBoard && R.lastRpcDiag ? "idle · " + R.lastRpcDiag : "standby // idle")
            : "active // " + R.workingCount + " working";

    const rawBubble = R.blobPhysics.bubble && R.now < R.blobPhysics.bubble.until ? R.blobPhysics.bubble : null;
    const bubbleBlob = rawBubble
      ? R.panelRoster.find((b) => rawBubble.index == null || b._idx === rawBubble.index) || null
      : null;
    const bubble = rawBubble && (rawBubble.index == null || !!bubbleBlob) ? rawBubble : null;
    const pinnedBubble = bubble
      ? (() => {
          const bx = bubbleBlob && Number.isFinite(bubbleBlob.x) ? bubbleBlob.x : R.panelW / 2;
          const by = bubbleBlob && Number.isFinite(bubbleBlob.y) ? bubbleBlob.y : 165;
          const left = Math.max(8, Math.min(R.panelW - 190, Math.round(bx - 80)));
          const top = Math.max(8, Math.min(R.panelH - 44, Math.round(by - 58)));
          return ui.row(
            {
              key: "sb-amo-bubble-pill",
              pin: { left, top },
              gap: 5,
              align: "center",
              px: 9,
              py: 4,
              fill: "#0D0D0F",
              border: blobAlpha(R.cfg.color, 0.55),
              radius: 12,
              role: "presentation",
            },
            [
              ui.box({ key: "sb-amo-bubble-dot", w: 5, h: 5, radius: 3, fill: R.cfg.color }),
              ui.text(roleTitle(bubble.role) + ": " + bubble.text, { key: "sb-amo-bubble-text", size: 10, weight: 650, color: AMO.text }),
            ],
          );
        })()
      : null;

    const hubHeader = ui.row({ key: "sb-amo-hub-head", w: "full", gap: 5, align: "center", wrap: true }, [
      ui.text(R.cfg.hubTitle, { key: "sb-amo-hub-eyebrow", size: 10, weight: 650, color: AMO.dim, grow: 1 }),
      smallDarkBtn("sb-amo-pause", R.paused ? "Resume" : "Pause", () => {
        R.paused = !R.paused;
        R.blobPhysics.last = 0;
        notifyPanelChanged();
      }, { fill: AMO.btn, gradient: undefined }),
      smallDarkBtn("sb-amo-sim", R.cfg.action, () => {
        if (R.mode === "error") poll();
        triggerAllBlobs();
        notifyPanelChanged();
      }, { fill: AMO.btn, gradient: undefined, border: blobAlpha(R.cfg.color, 0.35) }),
      ui.text(hubSub, { key: "sb-amo-hub-count", size: 10, weight: 650, color: R.cfg.color, tabular: true }),
    ]);

    const hubWellW = Math.max(180, R.panelW - 36);
    const hubWellH = 94;
    const hubInnerW = Math.min(188, hubWellW - 44);
    const hubInnerH = 66;
    const hubDashed = ui.canvas({
      key: "sb-amo-hub-dashed",
      w: hubInnerW,
      h: hubInnerH,
      viewBox: [hubInnerW, hubInnerH],
      role: "presentation",
      pin: { left: Math.round((hubWellW - hubInnerW) / 2), top: Math.round((hubWellH - hubInnerH) / 2) },
      shapes: [
        {
          kind: "rect",
          rect: [1, 1, hubInnerW - 2, hubInnerH - 2],
          radius: 9,
          gradient: {
            kind: "radial",
            center: [hubInnerW / 2, hubInnerH / 2],
            radius: hubInnerW * 0.58,
            stops: [
              { offset: 0, color: blobAlpha(R.cfg.color, 0.11) },
              { offset: 1, color: blobAlpha(R.cfg.color, 0) },
            ],
          },
          stroke: blobAlpha(R.cfg.color, 0.42),
          strokeWidth: 1,
          dash: [4, 3],
        },
      ],
    });
    return { hubHeader, hubDashed, hubWellW, hubWellH, hubInnerW, hubInnerH, pinnedBubble, hubSub };
  }

  function buildHubCenter(R, hub) {
    const { hubDashed, hubWellW, hubWellH, hubInnerW, hubInnerH, hubSub } = hub;
    const hubCenter = ui.box(
      {
        key: "sb-amo-hub-center",
        w: "full",
        h: hubWellH,
        align: "center",
        justify: "center",
        fill: AMO.card2,
        border: "#161618",
        radius: 6,
      },
      [
        hubDashed,
        ui.col({ key: "sb-amo-hub-center-inner", gap: 3, align: "center", justify: "center" }, [
          ui.row({ key: "sb-amo-hub-title-row", gap: 5, align: "center" }, [
            ui.box({ key: "sb-amo-hub-dot", w: 6, h: 6, radius: 3, fill: R.cfg.color }),
            ui.text("WORK HUB", { key: "sb-amo-hub-title", size: 10, weight: 750, color: R.cfg.color }),
          ]),
          ui.text(hubSub, { key: "sb-amo-hub-sub", size: 9, color: AMO.dim }),
        ]),
      ],
    );

    return hubCenter;
  }

  function buildWorkHub(R) {
    const hub = buildHubHeader(R);
    R.pinnedBubble = hub.pinnedBubble;
    const hubCenter = buildHubCenter(R, hub);
    const legend = ui.row(
      { key: "sb-amo-legend", w: "full", gap: 12, wrap: true, align: "center", justify: "center" },
      R.cfg.legend.map((it) =>
        ui.row({ key: "sb-amo-legend-" + it[0], gap: 5, align: "center" }, [
          ui.box({ key: "sb-amo-legend-dot-" + it[0], w: 10, h: 10, radius: 2, fill: it[1] }),
          ui.text(it[0], { key: "sb-amo-legend-text-" + it[0], size: 11, weight: 500, color: AMO.dim }),
        ]),
      ),
    );

    const workY0 = R.y + 6;
    const workH = 164;
    const workY1 = workY0 + workH;
    const workGlow = panelGlow({ key: "workhub", y0: workY0, y1: workY1, roster: R.panelRoster, mode: R.mode });
    const workHub = amoCard("sb-amo-workhub", [hub.hubHeader, hubCenter, legend].filter(Boolean), {
      border: R.mode === "error" ? blobAlpha(AMO.red, 0.5) : workGlow.border || AMO.line,
      glow: workGlow, offset: workGlow.offset, scale: workGlow.scale, rotate: workGlow.rotate, bends: workGlow.bends, gap: 6, pad: 8,
    });
    R.y = workY1;
    return workHub;
  }

  function buildObjective(R) {
    const objectiveLabel =
      R.mode === "error"
        ? R.failedTask
          ? "OBJECTIVE // FAILED"
          : "OBJECTIVE // BLOCKED"
        : "OBJECTIVE";
    const objectiveText =
      R.mode === "idle"
        ? "No active objective. Swarm is hibernating and awaiting next directive."
        : R.mode === "error" && R.failedTask
          ? "Failed: Task #" + R.failedTask.seq + (R.failedTask.label ? " — " + String(R.failedTask.label).slice(0, 48) : "")
          : R.mode === "error" && R.blockedTask
            ? "Blocked: Task #" + R.blockedTask.seq + (R.blockedTask.label ? " — " + String(R.blockedTask.label).slice(0, 48) : "")
            : (R.board && R.board.objective) || "No active objective yet.";
    const objectiveBadge =
      R.mode === "completed"
        ? ui.row({ key: "sb-amo-obj-badge", gap: 4, align: "center", px: 5, py: 1, fill: "#072116", border: "#34D39955", radius: 4 }, [
            ui.text("CHECK COMPLETE", { key: "sb-amo-obj-badge-text", size: 9, weight: 700, color: AMO.mint }),
          ])
        : R.mode === "error" && R.failedTask
          ? ui.text("ERR_TASK_" + R.failedTask.seq, { key: "sb-amo-obj-badge-text", size: 9, weight: 700, color: AMO.red })
          : R.mode === "error" && R.blockedTask
            ? ui.text("BLK_TASK_" + R.blockedTask.seq, { key: "sb-amo-obj-badge-text", size: 9, weight: 700, color: AMO.amber })
            : null;

    const objY0 = R.y + 6;
    const objH = objectiveText.length > 64 ? 76 : 62;
    const objY1 = objY0 + objH;
    const objGlow = panelGlow({ key: "objective", y0: objY0, y1: objY1, roster: R.panelRoster, mode: R.mode });
    const objective = amoCard(
      "sb-amo-objective",
      [
        ui.row({ key: "sb-amo-obj-head", w: "full", gap: 6, align: "center" }, [
          ui.text(objectiveLabel, { key: "sb-amo-obj-label", size: 10, weight: 700, color: R.mode === "error" ? AMO.red : AMO.dim, grow: 1 }),
          objectiveBadge,
        ]),
        ui.text(objectiveText, { key: "sb-amo-obj-text", size: 12, weight: 400, color: R.mode === "idle" ? AMO.dim : "#E5E7EB", wrap: true }),
      ],
      {
        border: R.mode === "error" ? blobAlpha(AMO.red, 0.5) : objGlow.border || AMO.line,
        glow: objGlow,
        offset: objGlow.offset,
        scale: objGlow.scale,
        rotate: objGlow.rotate,
        bends: objGlow.bends,
        gap: 4,
        pad: 8,
      },
    );

    // Members (compact chips; expand for detail).
    R.y = objY1;
    return objective;
  }

  function buildMembers(R) {
    const compactChips = R.roster.map((b) => {
      const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
      return ui.row(
        { key: "sb-amo-member-" + b.name, gap: 5, align: "center", pad: 3, px: 6, fill: "#0F0F10", border: AMO.line, radius: 5 },
        [
          ui.box(
            { key: "sb-amo-member-avatar-" + b.name, w: 20, h: 20, radius: 3, fill: st.base, align: "center", justify: "center" },
            [ui.text(roleInitials(b.role), { key: "sb-amo-member-initials-" + b.name, size: 9, weight: 750, color: "#000000" })],
          ),
          ui.text(roleTitle(b.role), { key: "sb-amo-member-role-" + b.name, size: 11, weight: 650, color: "#FFFFFF" }),
          ui.box({ key: "sb-amo-member-dot-" + b.name, w: 6, h: 6, radius: 3, fill: st.base }),
        ],
      );
    });

    const memberDetail = R.membersExpanded
      ? R.roster.map((b) => {
          const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
          return ui.row({ key: "sb-amo-member-detail-" + b.name, w: "full", gap: 6, align: "center", pad: 5, px: 8, fill: "#0F0F10", border: AMO.line, radius: 5 }, [
            ui.box({ key: "sb-amo-md-avatar-" + b.name, w: 24, h: 24, radius: 4, fill: st.base, align: "center", justify: "center" }, [
              ui.text(roleInitials(b.role), { key: "sb-amo-md-initials-" + b.name, size: 9, weight: 750, color: "#000000" }),
            ]),
            ui.col({ key: "sb-amo-md-info-" + b.name, gap: 0, grow: 1, minW: 0 }, [
              ui.row({ key: "sb-amo-md-top-" + b.name, gap: 5, align: "center" }, [
                ui.text(roleTitle(b.role), { key: "sb-amo-md-role-" + b.name, size: 12, weight: 650, color: "#FFFFFF", grow: 1 }),
                ui.row({ key: "sb-amo-md-state-pill-" + b.name, gap: 4, align: "center", pad: 1, px: 5, fill: "#0A0A0B", border: blobAlpha(st.base, 0.35), radius: 4 }, [
                  ui.box({ key: "sb-amo-md-state-dot-" + b.name, w: 5, h: 5, radius: 3, fill: st.base }),
                  ui.text(String(b.state).toLowerCase(), { key: "sb-amo-md-state-" + b.name, size: 9, weight: 650, color: st.base }),
                ]),
              ]),
              ui.text(b.activity || ("@" + b.name), {
                key: "sb-amo-md-meta-" + b.name,
                size: 10,
                color: AMO.muted,
                wrap: true,
              }),
            ]),
          ]);
        })
      : [];

    const membersBody = R.membersExpanded ? memberDetail : [ui.box({ key: "sb-amo-member-box", w: "full", pad: 6, fill: AMO.card2, border: "#18181A", radius: 6 }, [
      ui.row({ key: "sb-amo-member-grid", w: "full", gap: 5, wrap: true }, compactChips),
    ])];

    const memY0 = R.y + 6;
    const memH = R.membersExpanded ? Math.min(240, 36 + R.roster.length * 40) : Math.max(82, 46 + Math.ceil(R.roster.length / 4) * 32);
    const memY1 = memY0 + memH;
    const memGlow = panelGlow({ key: "members", y0: memY0, y1: memY1, roster: R.panelRoster, mode: R.mode });
    const membersCard = amoCard("sb-amo-R.members", [
      ui.row({ key: "sb-amo-R.members-head", w: "full", gap: 6, align: "center" }, [
        ui.text("MEMBERS", { key: "sb-amo-R.members-title", size: 11, weight: 650, color: AMO.dim, grow: 1 }),
        ui.text(blobCounts(R.roster, R.mode), { key: "sb-amo-R.members-meta", size: 10, weight: 500, color: AMO.dim }),
        smallDarkBtn("sb-amo-R.members-toggle", R.membersExpanded ? "▴" : (typeof ui.icon === "function" ? ui.icon("chevron-down", { key: "sb-amo-mem-chev", size: 10, color: AMO.dim }) : "▾"), () => {
          R.membersExpanded = !R.membersExpanded;
          notifyPanelChanged();
        }, { px: 5, py: 2, fill: AMO.btn, gradient: undefined }),
      ]),
      ...membersBody,
    ], { border: memGlow.border || AMO.line, glow: memGlow, offset: memGlow.offset, scale: memGlow.scale, rotate: memGlow.rotate, bends: memGlow.bends, pad: 8, gap: 5 });

    // Tasks (collapsed summary; expand for rows).
    R.y = memY1;
    return membersCard;
  }

  function buildTasks(R) {
    const progressPct = R.tasks.length ? Math.round((R.doneTasks / R.tasks.length) * 100) : 0;
    const taskRows = R.tasks.slice(0, 10).map((t) => {
      const st = String(t.status || "").toLowerCase();
      const isBlocked = ["blocked", "failed", "error"].includes(st);
      const tone = isBlocked ? AMO.red : st === "done" ? AMO.mint : st === "assigned" ? AMO.amber : AMO.violet;
      return ui.row(
        {
          key: "sb-amo-task-" + t.seq,
          w: "full",
          gap: 6,
          align: "center",
          pad: 4,
          px: 7,
          fill: "#0F0F10",
          radius: 5,
          border: isBlocked ? blobAlpha(AMO.red, 0.45) : AMO.line,
        },
        [
          ui.box({ key: "sb-amo-task-dot-" + t.seq, w: 6, h: 6, radius: 3, fill: tone }),
          ui.text(String(t.label || "").slice(0, 48), { key: "sb-amo-task-label-" + t.seq, size: 11, weight: st === "done" ? 500 : 600, color: st === "pending" ? AMO.dim : "#FFFFFF", grow: 1, wrap: true }),
          ui.text(st.toUpperCase(), { key: "sb-amo-task-status-" + t.seq, size: 8, weight: 700, color: tone }),
        ],
      );
    });

    const compactTaskChips = R.tasks.slice(0, 5).map((t) => {
      const st = String(t.status || "").toLowerCase();
      const isBlocked = ["blocked", "failed", "error"].includes(st);
      const tone = isBlocked ? AMO.red : st === "done" ? AMO.mint : st === "assigned" ? AMO.amber : AMO.violet;
      return ui.row({ key: "sb-amo-tchip-" + t.seq, gap: 5, align: "center", px: 7, py: 3, fill: "#0F0F10", border: blobAlpha(tone, 0.35), radius: 4 }, [
        ui.box({ key: "sb-amo-tchip-dot-" + t.seq, w: 6, h: 6, radius: 3, fill: tone }),
        ui.text(String(t.label || "").slice(0, 18), { key: "sb-amo-tchip-text-" + t.seq, size: 10, weight: 600, color: "#FFFFFF" }),
      ]);
    });

    const tasksBody = R.tasksExpanded
      ? [...(taskRows.length ? taskRows : [ui.text("No R.tasks yet.", { key: "sb-amo-R.tasks-empty", size: 10, color: AMO.muted })])]
      : [ui.box({ key: "sb-amo-R.tasks-box", w: "full", pad: 6, fill: AMO.card2, border: "#18181A", radius: 6 }, [
          ui.row({ key: "sb-amo-R.tasks-compact", w: "full", gap: 5, wrap: true }, compactTaskChips.length ? compactTaskChips : [ui.text("No R.tasks yet.", { key: "sb-amo-R.tasks-empty", size: 10, color: AMO.muted })]),
        ])];

    const taskY0 = R.y + 6;
    const taskH = R.tasksExpanded ? Math.min(240, 50 + Math.max(1, R.tasks.slice(0, 10).length) * 28) : 76;
    const taskY1 = taskY0 + taskH;
    const taskGlow = panelGlow({ key: "tasks", y0: taskY0, y1: taskY1, roster: R.panelRoster, mode: R.mode });
    const tasksCard = amoCard(
      "sb-amo-R.tasks",
      [
        ui.row({ key: "sb-amo-R.tasks-head", w: "full", gap: 6, align: "center" }, [
          ui.text("TASKS", { key: "sb-amo-R.tasks-title", size: 11, weight: 650, color: AMO.dim, grow: 1 }),
          ui.text(R.doneTasks + " of " + R.tasks.length + " done", { key: "sb-amo-R.tasks-meta", size: 11, weight: 600, color: R.mode === "error" ? AMO.red : AMO.mint, tabular: true }),
          smallDarkBtn("sb-amo-R.tasks-toggle", R.tasksExpanded ? "▴" : (typeof ui.icon === "function" ? ui.icon("chevron-down", { key: "sb-amo-task-chev", size: 10, color: AMO.dim }) : "▾"), () => {
            R.tasksExpanded = !R.tasksExpanded;
            notifyPanelChanged();
          }, { px: 5, py: 2, fill: AMO.btn, gradient: undefined }),
        ]),
        ...(R.tasksExpanded
          ? [ui.box({ key: "sb-amo-task-track", w: "full", h: 6, radius: 3, fill: AMO.card2, border: AMO.line }, [
              ui.box({ key: "sb-amo-task-fill", w: progressPct + "%", h: 4, radius: 2, fill: R.mode === "error" ? AMO.red : R.mode === "completed" ? AMO.mint : AMO.emerald }),
            ])]
          : []),
        ...tasksBody,
      ],
      { border: R.mode === "error" ? blobAlpha(AMO.red, 0.5) : taskGlow.border || AMO.line, glow: taskGlow, offset: taskGlow.offset, scale: taskGlow.scale, rotate: taskGlow.rotate, bends: taskGlow.bends, gap: 5, pad: 8 },
    );
    R.y = taskY1;
    return tasksCard;
  }

  function buildPosts(R) {
    // Recent R.posts (last 3).
    const recent = R.posts.slice(-3).reverse();
    const postRows = [];
    recent.forEach((p, idx) => {
      const kind = String(p.kind || "").toLowerCase();
      const tone = kind === "done" || kind === "verdict" ? AMO.mint : kind === "alert" ? AMO.red : AMO.amber;
      const stamp = fmtTime(p.createdAt);
      if (idx > 0) {
        postRows.push(ui.box({ key: "sb-amo-post-div-" + p.boardSeq, w: "full", h: 1, fill: "#18181A" }));
      }
      postRows.push(
        ui.row({ key: "sb-amo-post-" + p.boardSeq, w: "full", gap: 7, align: "center", py: 5, px: 7 }, [
          ui.box({ key: "sb-amo-post-seq-badge-" + p.boardSeq, px: 5, py: 1, fill: blobAlpha(tone, 0.14), border: blobAlpha(tone, 0.35), radius: 3 }, [
            ui.text("#" + p.boardSeq, { key: "sb-amo-post-seq-" + p.boardSeq, size: 9, weight: 700, color: tone, tabular: true }),
          ]),
          ui.col({ key: "sb-amo-post-col-" + p.boardSeq, gap: 1, grow: 1, minW: 0 }, [
            ui.text(String(p.body || "").slice(0, 140), { key: "sb-amo-post-body-" + p.boardSeq, size: 11, weight: 500, color: "#E5E7EB", wrap: true }),
            ui.text("@" + p.authorName + " · " + kind + (stamp ? " · " + stamp : ""), { key: "sb-amo-post-meta-" + p.boardSeq, size: 9, color: AMO.muted, wrap: true }),
          ]),
        ]),
      );
    });

    const postY0 = R.y + 6;
    const postH = recent.length ? Math.min(240, 50 + recent.length * 56) : 78;
    const postY1 = postY0 + postH;
    const postGlow = panelGlow({ key: "posts", y0: postY0, y1: postY1, roster: R.panelRoster, mode: R.mode });
    const postsCard = amoCard(
      "sb-amo-R.posts",
      [
        ui.row({ key: "sb-amo-R.posts-head", w: "full", gap: 6, align: "center" }, [
          ui.text("RECENT POSTS", { key: "sb-amo-R.posts-title", size: 11, weight: 650, color: AMO.dim, grow: 1 }),
          R.mode === "error" ? ui.text("error log", { key: "sb-amo-R.posts-meta", size: 9, color: AMO.red }) : null,
        ]),
        postRows.length
          ? ui.col({ key: "sb-amo-R.posts-well", w: "full", fill: AMO.card2, border: "#18181A", radius: 6, gap: 0 }, postRows)
          : ui.box({ key: "sb-amo-R.posts-empty-box", w: "full", pad: 10, fill: AMO.card2, border: "#18181A", align: "center", radius: 6 }, [
              ui.text("Feed quiet — no recent activity.", { key: "sb-amo-R.posts-empty", size: 11, color: AMO.muted }),
            ]),
      ],
      { border: R.mode === "completed" ? blobAlpha(AMO.violet, 0.5) : postGlow.border || AMO.line, glow: postGlow, offset: postGlow.offset, scale: postGlow.scale, rotate: postGlow.rotate, bends: postGlow.bends, gap: 5, pad: 8 },
    );
    R.y = postY1;
    return postsCard;
  }

  function buildFooter(R) {
    const resetRefresh = () => R.resetRefresh();

        const primaryPress = () => {
      resetRefresh();
    };

    const footerActions = ui.row({ key: "sb-amo-actions", w: "full", gap: 6, align: "center" }, [
      ui.row({ key: "sb-amo-primary-btn", gap: 6, align: "center", justify: "center", pad: 6, px: 10, fill: R.mode === "error" ? AMO.red : AMO.amber, border: R.mode === "error" ? "#FCA5A5" : "#FBBF24", radius: 6, grow: 1, onPress: primaryPress }, [
        typeof ui.icon === "function"
          ? ui.icon("refresh", { key: "sb-amo-primary-icon", size: 12, color: "#000000" })
          : null,
        ui.text(R.cfg.primary, { key: "sb-amo-primary-text", size: 12, weight: 750, color: "#000000" }),
      ]),
    ]);
    return footerActions;
  }

  function buildHitTargets(R) {
      const hitTargets = R.panelRoster.filter((b) => !(b.fade < 1)).map((b, i) => {
        const globalIdx = Number.isInteger(b._idx) ? b._idx : i;
        const x = Number.isFinite(b.x) ? b.x : 0;
        const y = Number.isFinite(b.y) ? b.y : 0;
        return ui.box({
          key: "sb-blob-hit-" + globalIdx,
          w: 64,
          h: 64,
          pin: { left: Math.round(x - 32), top: Math.round(y - 32) },
          radius: 32,
          fill: "#00000001",
          onPress: () => {
            triggerWake(globalIdx);
            notifyPanelChanged();
          },
          onHover: (ev) => {
            if (ev && ev.entered) {
              R.blobPhysics.pointer.x = typeof b.x === "number" ? b.x : R.blobPhysics.pointer.x;
              R.blobPhysics.pointer.y = typeof b.y === "number" ? b.y : R.blobPhysics.pointer.y;
              R.blobPhysics.pointer.at = Date.now();
              R.blobPhysics.pointer.inside = true;
              triggerWake(globalIdx);
              notifyPanelChanged();
            }
          },
        });
      });

    return hitTargets;
  }

  function buildBlobBadges(R) {
      const blobBadges = R.panelRoster.filter((b) => !(b.fade < 1)).map((b, i) => {
        const globalIdx = Number.isInteger(b._idx) ? b._idx : i;
        const x = Number.isFinite(b.x) ? b.x : 0;
        const y = Number.isFinite(b.y) ? b.y : 0;
        if (x < -16 || x > R.panelW + 16 || y < -16 || y > R.panelH + 16) return null;
        const st = BLOB_STYLE[b.state] || BLOB_STYLE.waiting;
        const scale = (globalIdx === 6 ? 0.92 : 0.98) * (Number.isFinite(b.depthScale) ? b.depthScale : 1);
        return ui.box(
          {
            key: "sb-blob-badge-" + globalIdx,
            px: 4,
            py: 1,
            pin: { left: Math.round(x - 10), top: Math.round(y + 20 * scale) },
            fill: "#0A0A0B",
            border: blobAlpha(st.base, 0.45),
            radius: 3,
            role: "presentation",
          },
          [
            ui.text(roleInitials(b.role), {
              key: "sb-blob-badge-text-" + globalIdx,
              size: 8,
              weight: 750,
              color: st.hi,
            }),
          ],
        );
      }).filter(Boolean);
    return blobBadges;
  }

  function buildChrome(R, parts_) {
      const { header, stats, workHub, objective, membersCard, tasksCard, postsCard, footerActions, pinnedBubble } = parts_;
      const content = ui.col({ key: "sb-amo-content", w: "full", grow: 1, minH: 0, scrollY: true, gap: 6, pad: 10, fill: "#00000000" }, [
        header,
        stats,
        workHub,
        objective,
        membersCard,
        tasksCard,
        postsCard,
        footerActions,
      ]);

      const layers = buildBlobLayers(R.panelRoster, R.mode, R.now);
      const backCanvas = ui.canvas({
        key: "sb-amo-overlay-back",
        w: "full",
        h: "full",
        pin: { left: 0, top: 0, right: 0, bottom: 0 },
        viewBox: [R.panelW, R.panelH],
        shapes: layers.back,
        role: "presentation",
      });
      const frontCanvas = ui.canvas({
        key: "sb-amo-overlay-front",
        w: "full",
        h: "full",
        pin: { left: 0, top: 0, right: 0, bottom: 0 },
        viewBox: [R.panelW, R.panelH],
        shapes: layers.front,
        role: "presentation",
      });

    const hitTargets = buildHitTargets(R);
    const blobBadges = buildBlobBadges(R);
    return ui.box(
      {
        key: "sb-amo-root",
        w: "full",
        h: "full",
        fill: AMO.bg,
      },
      [backCanvas, content, frontCanvas, ...blobBadges, pinnedBubble, ...hitTargets].filter(Boolean),
    );
  }

  function buildLogoNodes(R) {
    const logoImage = ensureLogoImage();
    if (logoImage && Images && typeof Images.State === "function") {
      try { Images.State(logoImage); } catch { /* ignore */ }
    }
    const wordmarkImage = ensureWordmarkImage();
    if (wordmarkImage && Images && typeof Images.State === "function") {
      try { Images.State(wordmarkImage); } catch { /* ignore */ }
    }
    const titleNode = wordmarkImage
      ? ui.image({ key: "sb-amo-title-img", image: wordmarkImage, w: 57, h: 16, fit: "contain" })
      : ui.text("Mote", { key: "sb-amo-title", size: 18, weight: 700, color: "#FFFFFF" });
    const logoNode = logoImage
      ? ui.image({ key: "sb-amo-logo-img", image: logoImage, w: 26, h: 26, fit: "cover" })
      : ui.image({ key: "sb-amo-logo-img", src: "assets/mote-logo.svg", w: 26, h: 26, fit: "cover" });
    const logoA = logoAnim(R.mode, R.tSec);
    return { logoNode, titleNode, logoA };
  }

  function buildStatusPill(R, pillColor, pillBorder, pillFill) {
    return ui.row(
              {
                key: "sb-amo-status-pill",
                gap: 8,
                align: "center",
                px: 10,
                py: 4,
                fill: pillFill,
                border: pillBorder,
                radius: 6,
              },
              [
                ui.canvas({
                  key: "sb-amo-status-ping",
                  w: 16,
                  h: 16,
                  viewBox: [16, 16],
                  shapes: statusPingShapes(pillColor, R.mode, R.tSec),
                  role: "presentation",
                }),
                ui.text(R.cfg.status, { key: "sb-amo-status-text", size: 11, weight: 600, color: pillColor, mono: true }),
              ],
            );
  }

  function buildHeader(R) {
    const headerBorder =
      R.mode === "error"
        ? blobAlpha(AMO.red, 0.6)
        : R.mode === "idle"
          ? blobAlpha(AMO.amber, 0.4)
          : blobAlpha(AMO.emerald, 0.5);
    const pillColor = R.mode === "error" ? AMO.red : R.mode === "idle" ? AMO.amber : AMO.emerald;
    const pillBorder =
      R.mode === "error" ? blobAlpha(AMO.red, 0.7) : R.mode === "idle" ? blobAlpha(AMO.amber, 0.6) : pillColor;
    const pillFill = R.mode === "error" ? "#0A0A0AE6" : "#000000D9";
    const { logoNode, titleNode, logoA } = buildLogoNodes(R);
    const header = ui.box(
      {
        key: "sb-amo-head",
        w: "full",
        h: 44,
        radius: 8,
        clip: true,
        fill: R.mode === "idle" ? "#09060E" : "#000000",
        border: headerBorder,
      },
      [
        ui.canvas({
          key: "sb-amo-head-bg",
          w: "full",
          h: "full",
          pin: { left: 0, top: 0, right: 0, bottom: 0 },
          viewBox: [400, 44],
          shapes: titleBarBgShapes(R.mode, R.tSec),
          role: "presentation",
        }),
        ui.row(
          {
            key: "sb-amo-head-fg",
            w: "full",
            h: "full",
            pin: { left: 0, top: 0, right: 0, bottom: 0 },
            px: 12,
            gap: 10,
            align: "center",
          },
          [
            ui.box(
              {
                key: "sb-amo-logo-frame",
                w: 28,
                h: 28,
                align: "center",
                justify: "center",
                offset: { x: logoA.x, y: logoA.y },
                scale: logoA.scale,
                rotate: logoA.rotate,
              },
              [
                logoNode,
              ],
            ),
            titleNode,
            ui.spacer({ key: "sb-amo-title-spacer", grow: 1 }),
            buildStatusPill(R, pillColor, pillBorder, pillFill),
        ],
      ),
    ],
  );
    return header;
  }

  function buildStats(R) {
    const activeMembers = R.hasBoard
      ? R.members.filter((m) => !["killed", "stopped"].includes(String(m && m.state).toLowerCase()))
      : R.members;
    const memberCount = R.hasBoard ? activeMembers.length : R.roster.length;
    const statW = Math.max(60, (R.panelW - 20 - 18) / 4);
    const statDefs = [
      ["sb-amo-stat-R.members", "MEMBERS", memberCount, undefined, R.mode === "idle" ? AMO.amber : undefined, "outline-pair"],
      ["sb-amo-stat-posts", "POSTS", R.postCount, undefined, undefined, "speech-bubble"],
      ["sb-amo-stat-R.tasks", "TASKS", R.doneTasks + "/" + R.tasks.length, R.mode === "error" ? AMO.red : undefined, R.mode === "error" ? AMO.red : undefined, "circle-check"],
      ["sb-amo-stat-R.claims", "CLAIMS", R.claims.length, undefined, undefined, "flag"],
    ];
    const stats = ui.row({ key: "sb-amo-stats", w: "full", gap: 6 }, statDefs.map((d, idx) => {
      const xL = 10 + idx * (statW + 6);
      const glow = panelGlow({ key: "stat-" + idx, y0: R.statsY0, y1: R.statsY1, roster: R.panelRoster, mode: R.mode, xL, xR: xL + statW });
      return amoStatTile({ key: d[0], label: d[1], value: d[2], accent: d[3], highlight: d[4], glow, iconName: d[5] });
    }));
    return stats;
  }

  return { buildHeader, buildStats, buildWorkHub, buildObjective, buildMembers, buildTasks, buildPosts, buildFooter, buildChrome };
}

module.exports = { createRenderSections };
