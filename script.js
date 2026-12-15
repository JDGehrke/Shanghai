// =============================================================================
// Shanghai Rummy --- Frontend script.js
// =============================================================================

let ws;
let myName = "";
let selectedIndices = new Set();
let isSpinningActive = false;

// --- Inline Lay Down State & Helpers ---
let isLaydownActive = false;
let assignedHandIndices = {}; // Maps slotIndex -> original hand index
let lastKnownState = null;

// --- Table Play Targeting State ---
let isTablePlayActive = false;

// --- Round End Animation State ---
let animatedRoundKey = null;
let stampClearTimer = null;

// --- Deal Minigame & Pre-Eval Dealing State ---
let dealMeterRafId = null;
let dealMeterStartMs = 0;
let dealMeterCurrentValue = 0;
let dealMeterLocked = false;
let playedDealAnimKey = null;

let activeDealSequenceTimer = null;
let activeDealSeq = null;
let dealStepIndex = 0;
let activeDealCardsPerPlayer = 0;
let lastAnimatedDealKey = null;
let dealAnimFinishedAtMs = 0;
let isDealSequenceRunning = false;
let liveDealtCountsByPlayer = new Map();
let evalWindowOpenedForDeal = false;
let revealedDealSeq = null;
let visibleGroupsWithOrigIdx = [];

/* Card Back Section */
const CARD_BACK_STORAGE_KEY = "cardBackTheme";
let preserveCardBackOnNextConnect = false;

function resetCardBackToFirst() {
    const themes = window.CARD_BACK_THEMES || [];
    if (!themes.length) return;
    const firstSlug = themes[0].slug;
    preserveCardBackOnNextConnect = false;
    applyCardBackTheme(firstSlug);
    const lobbySelect = document.getElementById("lobbyCardBackSelect");
    if (lobbySelect) {
        lobbySelect.value = firstSlug;
    }
}

function formatCardBackLabel(theme) {
  if (theme.label) return theme.label;
  return theme.slug
    .split("-")
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function injectCardBackStyles(themes = window.CARD_BACK_THEMES || []) {
  let styleEl = document.getElementById("card-back-theme-styles");
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "card-back-theme-styles";
    document.head.appendChild(styleEl);
  }

  styleEl.textContent = themes.map((t, idx) => {
    const selector = idx === 0
      ? `:root, body[data-card-back="${t.slug}"]`
      : `body[data-card-back="${t.slug}"]`;

    return `
      ${selector} {
        --card-back-bg: ${t.bg};
        --card-back-bg-size: ${t.bgSize || "auto"};
        --card-back-bg-pos: ${t.bgPos || "0 0"};
        --card-back-border: ${t.border};
        --card-back-accent: ${t.accent};
        --card-back-text: ${t.text};
      }
    `;
  }).join("\n");
}

function applyCardBackTheme(slug) {
  const themes = window.CARD_BACK_THEMES || [];
  if (!themes.length) return;

  const matched = themes.find(t => t.slug === slug) || themes[0];
  document.body.dataset.cardBack = matched.slug;
  try {
    localStorage.setItem(CARD_BACK_STORAGE_KEY, matched.slug);
    if (myName) {
      localStorage.setItem(getPlayerCardBackKey(myName), matched.slug);
    }
  } catch (_) {}

  document.querySelectorAll("[data-card-back-option]").forEach(el => {
    const isSelected = el.dataset.cardBackOption === matched.slug;
    el.classList.toggle("active", isSelected);
    el.setAttribute("aria-pressed", String(isSelected));
  });

  document.querySelectorAll("select[data-card-back-select], #cardBackList, #lobbyCardBackSelect").forEach(selectEl => {
    if (selectEl.tagName === "SELECT" && selectEl.value !== matched.slug) {
      selectEl.value = matched.slug;
    }
  });
}

function getPlayerCardBackKey(playerName) {
    const cleanName = String(playerName || myName || "").trim();
    return cleanName ? `${CARD_BACK_STORAGE_KEY}:${cleanName}` : CARD_BACK_STORAGE_KEY;
}

function getSavedCardBackSlug(playerName = myName) {
    const themes = window.CARD_BACK_THEMES || [];
    if (!themes.length) return null;

    try {
        const playerSlug = localStorage.getItem(getPlayerCardBackKey(playerName));
        if (playerSlug && themes.some(t => t.slug === playerSlug)) {
            return playerSlug;
        }
    } catch (_) {}

    try {
        const globalSlug = localStorage.getItem(CARD_BACK_STORAGE_KEY);
        if (globalSlug && themes.some(t => t.slug === globalSlug)) {
            return globalSlug;
        }
    } catch (_) {}

    const bodySlug = document.body?.dataset?.cardBack;
    if (bodySlug && themes.some(t => t.slug === bodySlug)) {
        return bodySlug;
    }

    return null;
}

function getInitialCardBackSlug() {
    const themes = window.CARD_BACK_THEMES || [];
    if (!themes.length) return null;

    const shouldPreserve = Boolean(preserveCardBackOnNextConnect);
    preserveCardBackOnNextConnect = false;

    if (shouldPreserve) {
        return getSavedCardBackSlug() || themes[0].slug;
    }

    return themes[0].slug;
}

function renderCardBackList(container) {
    const themes = window.CARD_BACK_THEMES || [];
    injectCardBackStyles(themes);
    if (!container) return;

    const savedSlug = (() => {
        try {
            return localStorage.getItem(CARD_BACK_STORAGE_KEY);
        } catch (_) {
            return null;
        }
    })();

    const initialSlug = getInitialCardBackSlug();

    if (container.tagName === "SELECT") {
        container.dataset.cardBackSelect = "true";
        container.innerHTML = "";

        themes.forEach(theme => {
            const opt = document.createElement("option");
            opt.value = theme.slug;
            opt.textContent = formatCardBackLabel(theme);
            container.appendChild(opt);
        });

        container.addEventListener("change", () => applyCardBackTheme(container.value));
    } else {
        container.innerHTML = "";

        themes.forEach(theme => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.dataset.cardBackOption = theme.slug;
            btn.textContent = formatCardBackLabel(theme);
            btn.addEventListener("click", () => applyCardBackTheme(theme.slug));
            container.appendChild(btn);
        });
    }

    if (initialSlug) {
        applyCardBackTheme(initialSlug);
    }
}

function renderLobbyCardBackPicker() {
    const container = document.getElementById("lobbyCardBackList");
    const themes = window.CARD_BACK_THEMES || [];
    if (!container || !themes.length) return;

    injectCardBackStyles(themes);
    container.innerHTML = "";
    container.style.display = "flex";
    container.style.alignItems = "center";
    container.style.justifyContent = "center";
    container.style.gap = "12px";

    const currentSlug = getInitialCardBackSlug() || themes[0].slug;
    const previewCard = document.createElement("div");
    previewCard.className = "opponent-mini-back";
    previewCard.style.width = "36px";
    previewCard.style.height = "52px";
    previewCard.style.marginLeft = "0";
    previewCard.style.flexShrink = "0";

    const select = document.createElement("select");
    select.id = "lobbyCardBackSelect";
    select.style.padding = "8px 12px";
    select.style.borderRadius = "6px";
    select.style.border = "1px solid rgba(241, 196, 15, 0.55)";
    select.style.background = "rgba(10, 32, 25, 0.92)";
    select.style.color = "#fff";
    select.style.fontSize = "14px";
    select.style.fontWeight = "700";
    select.style.cursor = "pointer";

    themes.forEach(theme => {
        const opt = document.createElement("option");
        opt.value = theme.slug;
        opt.textContent = formatCardBackLabel(theme);
        if (theme.slug === currentSlug) opt.selected = true;
        select.appendChild(opt);
    });

    select.addEventListener("change", () => {
        selectMyLobbyCardBack(select.value);
    });

    container.appendChild(previewCard);
    container.appendChild(select);
    selectMyLobbyCardBack(select.value);
}

function selectMyLobbyCardBack(slug) {
    const themes = window.CARD_BACK_THEMES || [];
    if (!themes.length) return;

    const matched = themes.find(t => t.slug === slug) || themes[0];
    applyCardBackTheme(matched.slug);

    document.querySelectorAll("#lobbyCardBackList [data-card-back-option]").forEach(btn => {
        const active = btn.dataset.cardBackOption === matched.slug;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
    });

    if (typeof sendAction === "function") {
        sendAction("SET_CARD_BACK", { cardBack: matched.slug });
    }
}
/* END Card Back Section */

/* Game Info Functions */
function openGameInfoModal(state) {
    const overlay = document.getElementById("gameInfoOverlay");
    const body = document.getElementById("gameInfoBody");
    if (!overlay || !body) return;

    const activeState = state || lastKnownState || {};
    const players = activeState.players ? Object.entries(activeState.players) : [];
    const scoresHtml = players.length
        ? players
            .sort((a, b) => (a[1]?.score ?? 0) - (b[1]?.score ?? 0))
            .map(([name, info]) => {
                const label = name === myName ? `${name} (You)` : name;
                return `<li style="display:flex; justify-content:space-between; padding:4px 0;"><span>${label}</span><strong>${info?.score ?? 0} pts</strong></li>`;
            })
            .join("")
        : "<li>No score data available yet.</li>";

    const currentRound = Number(activeState.current_round || window.currentGameRound || 1);
    const roundKeys = Object.keys(roundContractStructure || {})
        .map(Number)
        .filter(n => Number.isFinite(n))
        .sort((a, b) => a - b);

    const roundsHtml = roundKeys.length
        ? roundKeys.map((rNum) => {
            const reqText = formatRoundRequirement(rNum).replace(/^Round \d+:\s*/, "");
            const isCurrent = rNum === currentRound;
            const isDone = rNum < currentRound;
            const arrow = isCurrent
                ? `<span style="position:absolute; left:4px; top:3px; color:#e74c3c; font-weight:900; line-height:1.5;">▶</span>`
                : "";
            const rowStyle = isCurrent
                ? "color:#f1c40f; font-weight:700;"
                : (isDone ? "color:#7f8c8d; text-decoration:line-through;" : "color:#e8f3ef;");
            return `<li style="position:relative; padding:3px 0 3px 22px; ${rowStyle}">${arrow}<span><strong>Round ${rNum}:</strong> ${reqText}</span></li>`;
        }).join("")
        : `<li style="position:relative; padding:3px 0 3px 22px;"><span style="position:absolute; left:4px; top:3px; color:#e74c3c; font-weight:900; line-height:1.5;">▶</span><strong>Round ${currentRound}</strong></li>`;
    
    body.innerHTML = `
        <section style="margin-bottom:16px;">
            <h3 style="margin:0 0 8px 0; font-size:14px; text-transform:uppercase; letter-spacing:0.6px; color:#2ecc71;">Current Scores</h3>
            <ul style="list-style:none; padding:0; margin:0;">${scoresHtml}</ul>
        </section>
        <section style="margin-bottom:16px;">
            <h3 style="margin:0 0 8px 0; font-size:14px; text-transform:uppercase; letter-spacing:0.6px; color:#2ecc71;">Card Point Values</h3>
            <ul style="list-style:none; padding:0; margin:0; line-height:1.6;">
                <li style="display:flex; justify-content:space-between;"><span>9 &amp; down</span><strong>5 pts</strong></li>
                <li style="display:flex; justify-content:space-between;"><span>10 &amp; up</span><strong>10 pts</strong></li>
                <li style="display:flex; justify-content:space-between;"><span>Aces</span><strong>15 pts</strong></li>
                <li style="display:flex; justify-content:space-between;"><span>Wilds</span><strong>20 pts</strong></li>
            </ul>
        </section>
        <section>
            <h3 style="margin:0 0 8px 0; font-size:14px; text-transform:uppercase; letter-spacing:0.6px; color:#2ecc71;">Rounds &amp; Contracts</h3>
            <ul style="list-style:none; padding:0; margin:0; line-height:1.5;">${roundsHtml}</ul>
        </section>
    `;

    overlay.style.display = "block";
}

function closeGameInfoModal() {
    const overlay = document.getElementById("gameInfoOverlay");
    if (overlay) overlay.style.display = "none";
}

document.addEventListener("DOMContentLoaded", () => {
    const infoBtn = document.getElementById("gameInfoBtn");
    const closeBtn = document.getElementById("closeGameInfoBtn");
    const overlay = document.getElementById("gameInfoOverlay");

    if (infoBtn) {
        infoBtn.addEventListener("click", () => openGameInfoModal(lastKnownState));
    }
    if (closeBtn) {
        closeBtn.addEventListener("click", closeGameInfoModal);
    }
    if (overlay) {
        overlay.addEventListener("click", (e) => {
            if (e.target === overlay) closeGameInfoModal();
        });
    }
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") closeGameInfoModal();
    });
    document.addEventListener("click", (e) => {
        const overlay = document.getElementById("gameInfoOverlay");
        const modal = overlay ? overlay.querySelector(".game-info-modal") : null;
        const infoBtn = document.getElementById("gameInfoBtn");
        if (!overlay || overlay.style.display === "none") return;

        const clickedInsideModal = modal && modal.contains(e.target);
        const clickedTrigger = infoBtn && infoBtn.contains(e.target);
        if (!clickedInsideModal && !clickedTrigger) {
            closeGameInfoModal();
        }
    });
});
/* END Game Info Functions */

/* Deal Meter Functions */
function stopDealMeterSweep() {
    if (dealMeterRafId !== null) {
        cancelAnimationFrame(dealMeterRafId);
        dealMeterRafId = null;
    }
}

function resetDealMeterOutcome() {
    const outcomeEl = document.getElementById("deal-meter-outcome");
    if (outcomeEl) {
        outcomeEl.style.display = "none";
        outcomeEl.innerText = "";
    }
}

function showDealMeterOutcome(stoppedVal, targetVal, isClean) {
    const panel = document.getElementById("deal-meter-panel");
    const stopBtn = document.getElementById("deal-meter-stop-btn");
    if (!panel) return;

    const host = (stopBtn && stopBtn.parentElement && stopBtn.parentElement !== panel)
        ? stopBtn.parentElement
        : panel;

    let outcomeEl = document.getElementById("deal-meter-outcome");
    if (!outcomeEl) {
        outcomeEl = document.createElement("div");
        outcomeEl.id = "deal-meter-outcome";
        outcomeEl.style.cssText = [
            "margin-bottom: 6px",
            "padding: 5px 10px",
            "border-radius: 6px",
            "font-size: 12px",
            "font-weight: 800",
            "text-align: center",
            "width: 100%",
            "box-sizing: border-box",
            "pointer-events: none"
        ].join(";");
    }

    if (stopBtn && stopBtn.parentElement === host) {
        host.insertBefore(outcomeEl, stopBtn);
    } else if (outcomeEl.parentElement !== host) {
        host.appendChild(outcomeEl);
    }

    outcomeEl.style.display = "block";
    if (isClean) {
        outcomeEl.style.background = "rgba(34, 197, 94, 0.22)";
        outcomeEl.style.border = "1px solid #22c55e";
        outcomeEl.style.color = "#4ade80";
        outcomeEl.innerText = `Perfect Deal! (-20 pts)`;
    } else {
        outcomeEl.style.background = "rgba(239, 68, 68, 0.22)";
        outcomeEl.style.border = "1px solid #ef4444";
        outcomeEl.style.color = "#fca5a5";
        outcomeEl.innerText = `Missed Target — Stopped at ${stoppedVal} (Target: ${targetVal})`;
    }
}

function lockDealMeterNow() {
    if (dealMeterLocked) return;
    dealMeterLocked = true;
    stopDealMeterSweep();

    const stopBtn = document.getElementById("deal-meter-stop-btn");
    if (stopBtn) stopBtn.disabled = true;

    const stoppedVal = Math.max(0, Math.round(dealMeterCurrentValue));
    const mg = (lastKnownState && lastKnownState.deal_minigame) ? lastKnownState.deal_minigame : {};
    const playerCount = Math.max(1, Object.keys((lastKnownState && lastKnownState.players) || {}).length);
    const cardsPerPlayer = Number(mg.cards_per_player) || 7;
    const totalTargetCards = Number(mg.target_cards) || (cardsPerPlayer * playerCount);
    const isClean = stoppedVal === totalTargetCards;

    showDealMeterOutcome(stoppedVal, totalTargetCards, isClean);

    if (isClean && typeof triggerCleanDealBroadcastVisual === "function") {
        triggerCleanDealBroadcastVisual({
            seq: `local-${Date.now()}`,
            player: myName,
            target: totalTargetCards,
            stopped_value: stoppedVal,
            bonus: -20
        });
    }
    playCardFlick(220);

    setTimeout(() => {
        sendAction("LOCK_DEAL_METER", { stoppedValue: stoppedVal });
    }, 1000);
}

function triggerCleanDealBroadcastVisual(eventObj) {
    if (!eventObj || !eventObj.player) return;
    if (eventObj.player === myName) return;

    const playerName = eventObj.player;

    if (typeof attachPlayerStamp === "function") {
        attachPlayerStamp(playerName, "CLEAN_DEAL");
    }

    const targetEl =
        document.querySelector(`[data-player="${CSS.escape(playerName)}"]`) ||
        document.getElementById(`player-${playerName}`) ||
        document.body;

    const stampFlyer = document.createElement("div");
    stampFlyer.textContent = "CLEAN DEAL";
    stampFlyer.style.position = "fixed";
    stampFlyer.style.left = "50%";
    stampFlyer.style.top = "38%";
    stampFlyer.style.transform = "translate(-50%, -50%) scale(2.1) rotate(-14deg)";
    stampFlyer.style.zIndex = "10000";
    stampFlyer.style.padding = "8px 16px";
    stampFlyer.style.border = "3px solid #22c55e";
    stampFlyer.style.borderRadius = "8px";
    stampFlyer.style.color = "#22c55e";
    stampFlyer.style.background = "rgba(20, 83, 45, 0.92)";
    stampFlyer.style.fontWeight = "900";
    stampFlyer.style.letterSpacing = "0.08em";
    stampFlyer.style.pointerEvents = "none";
    stampFlyer.style.transition = "transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 420ms ease-out";
    stampFlyer.style.opacity = "1";
    document.body.appendChild(stampFlyer);

    const rect = targetEl.getBoundingClientRect();
    const destX = rect.left + rect.width / 2;
    const destY = rect.top + rect.height / 2;

    requestAnimationFrame(() => {
        stampFlyer.style.left = `${destX}px`;
        stampFlyer.style.top = `${destY}px`;
        stampFlyer.style.transform = "translate(-50%, -50%) scale(1) rotate(-10deg)";
        stampFlyer.style.opacity = "0.95";
    });

    if (typeof playStampSlam === "function") {
        playStampSlam(true);
    }

    setTimeout(() => {
        stampFlyer.style.opacity = "0";
        setTimeout(() => stampFlyer.remove(), 220);
    }, 1100);
}

function clearDealSequenceAnimation() {
    dealAnimFinishedAtMs = 0;
    isDealSequenceRunning = false;
    dealStepIndex = 0;
    activeDealCardsPerPlayer = 0;
    liveDealtCountsByPlayer = new Map();
    if (activeDealSequenceTimer) {
        clearTimeout(activeDealSequenceTimer);
        activeDealSequenceTimer = null;
    }
    document.querySelectorAll(".deal-preview-card, .deal-preview-fan").forEach(el => el.remove());
}

function resolveCardsPerPlayer(state) {
    const direct = Number(
        state.deal_minigame?.cards_per_player ??
        state.cards_per_player ??
        state.cardsPerPlayer ??
        state.hand_size ??
        state.deal_cards_count ??
        0
    );
    if (direct > 0) return direct;

    const players = state.players ? Object.values(state.players) : [];
    const maxHandLen = players.reduce((max, p) => {
        const len = Array.isArray(p?.hand) ? p.hand.length : Number(p?.hand_count ?? 0);
        return Math.max(max, Number.isFinite(len) ? len : 0);
    }, 0);

    return maxHandLen || 7;
}

function buildDealQueue(state, cardsPerPlayer) {
    const order = (Array.isArray(state.player_order) && state.player_order.length > 0)
        ? state.player_order.filter(name => state.players && state.players[name])
        : Object.keys(state.players || {});

    const perPlayer = Math.max(0, Number(cardsPerPlayer) || 0);
    const queue = [];

    for (let cardNum = 0; cardNum < perPlayer; cardNum++) {
        for (const playerName of order) {
            queue.push({
                player: playerName,
                cardIndex: cardNum
            });
        }
    }
    return queue;
}

let dealtSeqForEvalTracking = null;

function runOneByOneDealAnimation(state, dealQueue, perPlayerCount) {
    if (!Array.isArray(dealQueue) || dealQueue.length === 0) {
        isDealSequenceRunning = false;
        return;
    }

    const seq = state.deal_seq ?? state.deal_minigame?.seq ?? 0;

    if (seq !== activeDealSeq) {
        activeDealSeq = seq;
        dealStepIndex = 0;
        activeDealCardsPerPlayer = Math.max(1, Number(perPlayerCount));
        liveDealtCountsByPlayer = new Map();
        if (activeDealSequenceTimer) {
            clearTimeout(activeDealSequenceTimer);
            activeDealSequenceTimer = null;
        }
        const handEl = document.getElementById("player-hand") || document.querySelector(".player-hand");
        if (handEl) {
            handEl.innerHTML = "";
            handEl.classList.add("deal-hidden");
        }
    }

    if (isDealSequenceRunning && activeDealSequenceTimer) {
        return;
    }

    isDealSequenceRunning = true;

    function stepNext() {
        if (dealStepIndex >= dealQueue.length) {
            isDealSequenceRunning = false;
            activeDealSequenceTimer = null;
            dealAnimFinishedAtMs = Date.now() + 350;
            revealedDealSeq = seq;

            activeDealSequenceTimer = setTimeout(() => {
                activeDealSequenceTimer = null;
                dealAnimFinishedAtMs = 0;
                document
                    .querySelectorAll(".deal-preview-card, .deal-preview-fan")
                    .forEach((el) => el.remove());
                if (typeof renderGameCurrentState === "function") {
                    renderGameCurrentState();
                }
            }, 360);
            return;
        }

        const item = dealQueue[dealStepIndex];
        dealStepIndex += 1;

        const nextCount = (liveDealtCountsByPlayer.get(item.player) || 0) + 1;
        liveDealtCountsByPlayer.set(item.player, nextCount);
        syncDealCardBacks(item.player, nextCount, activeDealCardsPerPlayer);

        if (typeof animateFlyingCard === "function") {
            animateFlyingCard("to_player", item.player, null, false);
        }
        playCardFlick(60);

        if (typeof animateSingleDealStep === "function") {
            animateSingleDealStep(item, dealStepIndex, dealQueue.length);
        }

        activeDealSequenceTimer = setTimeout(stepNext, 85);
    }

    stepNext();
}

function startDealMeterSweep(totalTargetCards, totalDeckCards, isDealer) {
    stopDealMeterSweep();
    dealMeterLocked = false;
    resetDealMeterOutcome();

    const maxScale = Math.max(totalTargetCards + 1, Number(totalDeckCards) || 108);
    const targetPct = Math.min(96, Math.max(4, (totalTargetCards / maxScale) * 100));

    const tickEl = document.getElementById("deal-meter-target-tick");
    const needleEl = document.getElementById("deal-meter-needle");
    const liveEl = document.getElementById("deal-meter-live-readout");
    const hintEl = document.getElementById("deal-meter-hint");
    if (tickEl) tickEl.style.left = `${targetPct}%`;
    if (liveEl) liveEl.style.display = "none";
    if (hintEl) hintEl.style.display = "none";

    dealMeterStartMs = performance.now();
    const sweepDurationMs = 1500;

    function tick(now) {
        const activeMinigame = Boolean(lastKnownState && lastKnownState.deal_minigame && lastKnownState.deal_minigame.active);
        if (!activeMinigame) {
            stopDealMeterSweep();
            return;
        }

        const elapsed = now - dealMeterStartMs;
        const cycle = (elapsed % (sweepDurationMs * 2)) / sweepDurationMs;
        const pingPong = cycle <= 1 ? cycle : 2 - cycle;
        const val = pingPong * maxScale;
        dealMeterCurrentValue = val;

        const pct = Math.min(100, Math.max(0, (val / maxScale) * 100));
        if (needleEl) needleEl.style.left = `${pct}%`;

        if (!dealMeterLocked) {
            dealMeterRafId = requestAnimationFrame(tick);
        }
    }

    if (isDealer) {
        dealMeterRafId = requestAnimationFrame(tick);
    }
}

function getStampConfig(kind) {
    if (kind === "DOWN_AND_OUT") {
        return { text: "DOWN AND OUT", extraClass: "stamp-down-and-out" };
    }
    if (kind === "BOUGHT") {
        return { text: "BOUGHT", extraClass: "stamp-bought" };
    }
    if (kind === "CLEAN_DEAL") {
        return { text: "CLEAN DEAL -20", extraClass: "stamp-clean-deal" };
    }
    return { text: "OUT", extraClass: "" };
}

function attachPlayerStamp(targetPlayerName, kind) {
    if (!targetPlayerName || !kind) return;
    const { text, extraClass } = getStampConfig(kind);

    const stamp = document.createElement("div");
    stamp.className = targetPlayerName === myName
        ? `out-stamp hand-zone-stamp ${extraClass}`.trim()
        : `out-stamp ${extraClass}`.trim();
    stamp.innerText = text;

    if (targetPlayerName === myName) {
        const handZoneEl = document.getElementById("my-hand") || document.querySelector(".player-zone");
        if (handZoneEl) handZoneEl.appendChild(stamp);
    } else {
        const targetPod = document.querySelector(`.opponent-pod[data-player-name="${CSS.escape(targetPlayerName)}"]`);
        const targetNameAnchor = targetPod ? (targetPod.querySelector(".player-pill") || targetPod) : null;
        if (targetNameAnchor) targetNameAnchor.appendChild(stamp);
    }
}

// --- New Card Highlight Tracking ---
let previousHandSnapshot = null;
let newCardCounts = new Map();
let newCardIndices = new Set();

// --- Drag-to-Split Hand Group Tracking ---
let handGroups = [];
let cardInstanceKeys = [];
let activeDraggedCardKey = null;
let activeDraggedFromIndex = null;
let activeDraggedGroupIdx = null;

// --- Live Window Countdown Timers (Eval & Buy Windows) ---
let evalEndsAtMs = 0;
let buyEndsAtMs = 0;
let windowTimerInterval = null;

function formatCountdownSeconds(endsAtMs) {
    const remainingMs = Math.max(0, endsAtMs - Date.now());
    const tenths = Math.ceil(remainingMs / 100);
    return (tenths / 10).toFixed(1);
}

function syncDealCardBacks(playerName, dealtCount, totalCardsPerPlayer) {
    const safeCount = Math.max(0, Number(dealtCount) || 0);

    if (playerName === myName) {
        const handEl = document.getElementById("my-hand");
        if (!handEl) return;
        handEl.style.display = "flex";
        handEl.innerHTML = "";

        for (let i = 0; i < safeCount; i++) {
            const cardBackEl = document.createElement("div");
            cardBackEl.className = "card deck-back deal-preview-card";
            cardBackEl.innerText = "DECK";
            if (i > 0) {
                cardBackEl.style.marginLeft = "-50px";
            }
            cardBackEl.style.position = "relative";
            cardBackEl.style.zIndex = String(i + 1);
            handEl.appendChild(cardBackEl);
        }
        return;
    }

    const pods = document.querySelectorAll(".opponent-pod");
    for (const pod of pods) {
        if (pod.dataset && pod.dataset.playerName === playerName) {
            let fanEl = pod.querySelector(".opponent-card-fan");
            if (!fanEl) {
                fanEl = document.createElement("div");
                fanEl.className = "opponent-card-fan deal-preview-fan";
                pod.insertBefore(fanEl, pod.firstChild);
            }
            fanEl.innerHTML = "";
            const visualCount = Math.min(safeCount, 8);
            fanEl.title = `${safeCount} ${safeCount === 1 ? "card" : "cards"} dealt`;
            for (let i = 0; i < visualCount; i++) {
                const miniBack = document.createElement("div");
                miniBack.className = "opponent-mini-back";
                miniBack.style.zIndex = String(i + 1);
                fanEl.appendChild(miniBack);
            }

            const metaEl = pod.querySelector(".player-pill-meta");
            if (metaEl) {
                const buysMatch = metaEl.textContent.match(/Buys:\s*\d+/);
                const buysText = buysMatch ? buysMatch[0] : "Buys: 3";
                metaEl.textContent = `${safeCount} ${safeCount === 1 ? "card" : "cards"} · ${buysText}`;
            }
            break;
        }
    }
}

function syncWindowDeadlines(state) {
    const evalWin = state && state.eval_window ? state.eval_window : { open: false, remaining_seconds: 0 };
    const buyWin = state && state.buy_window ? state.buy_window : { open: false, remaining_seconds: 0 };

    if (evalWin.open) {
        const incomingEvalMs = Date.now() + (Number(evalWin.remaining_seconds) || 0) * 1000;
        if (Math.abs(incomingEvalMs - evalEndsAtMs) > 350) {
            evalEndsAtMs = incomingEvalMs;
        }
    } else {
        evalEndsAtMs = 0;
    }

    if (buyWin.open) {
        const incomingBuyMs = Date.now() + (Number(buyWin.remaining_seconds) || 0) * 1000;
        if (buyEndsAtMs === 0 || Math.abs(incomingBuyMs - buyEndsAtMs) > 350) {
            buyEndsAtMs = incomingBuyMs;
        }
    } else {
        buyEndsAtMs = 0;
    }

    updateWindowCountdownDisplays();
}

function updateWindowCountdownDisplays() {
    const now = Date.now();
    const evalActive = evalEndsAtMs > now;
    const buyActive = buyEndsAtMs > now;

    const bannerEl = document.getElementById("turn-banner");
    if (bannerEl && evalActive) {
        bannerEl.innerText = `⏱ Evaluating Hands: ${formatCountdownSeconds(evalEndsAtMs)}s`;
    }

    const buyTimerEl = document.getElementById("buy-countdown-timer");
    if (buyTimerEl && buyActive) {
        buyTimerEl.innerText = `${formatCountdownSeconds(buyEndsAtMs)}s`;
    }
}

if (!windowTimerInterval) {
    windowTimerInterval = setInterval(() => {
        if (!lastKnownState || lastKnownState.status !== "PLAYING") return;

        const evalExpired = evalEndsAtMs > 0 && evalEndsAtMs <= Date.now();
        const buyExpired = buyEndsAtMs > 0 && buyEndsAtMs <= Date.now();

        if (evalExpired || buyExpired) {
            if (evalExpired) evalEndsAtMs = 0;
            if (buyExpired) buyEndsAtMs = 0;
            renderGameCurrentState();
            return;
        }

        updateWindowCountdownDisplays();
    }, 100);
}

// --- GHOST CARD ---
let floatingCardGhost = null;
let floatingGroupGhost = null;
let lastPointerX = null;
let lastPointerY = null;

function createFloatingCardGhost(sourceCardEl, clientX, clientY) {
    removeFloatingCardGhost();
    if (!sourceCardEl) return null;

    const rect = sourceCardEl.getBoundingClientRect();
    const ghost = sourceCardEl.cloneNode(true);
    ghost.classList.remove("selected", "new-draw", "is-dragging-reorder", "dragging-hidden-slot");
    ghost.style.cssText = [
        "position: fixed",
        `width: ${Math.round(rect.width)}px`,
        `height: ${Math.round(rect.height)}px`,
        "left: -9999px",
        "top: -9999px",
        "margin: 0",
        "transform: translate(-50%, -50%) scale(1)",
        "opacity: .5",
        "box-shadow: none",
        "filter: none",
        "pointer-events: none",
        "z-index: 9999"
    ].join(";");

    document.body.appendChild(ghost);
    floatingCardGhost = ghost;

    const startX = (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0)
        ? clientX
        : (rect.left + rect.width / 2);
    const startY = (typeof clientY === "number" && Number.isFinite(clientY) && clientY !== 0)
        ? clientY
        : (rect.top + rect.height / 2);

    positionFloatingCardGhost(startX, startY);
    return ghost;
}

function positionFloatingCardGhost(clientX, clientY) {
    if (!floatingCardGhost) return;
    if (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0) {
        lastPointerX = clientX;
    }
    if (typeof clientY === "number" && Number.isFinite(clientY) && clientY !== 0) {
        lastPointerY = clientY;
    }
    if (lastPointerX === null || lastPointerY === null) return;

    floatingCardGhost.style.left = `${lastPointerX}px`;
    floatingCardGhost.style.top = `${lastPointerY}px`;
}

function removeFloatingCardGhost() {
    if (floatingCardGhost && floatingCardGhost.parentNode) {
        floatingCardGhost.parentNode.removeChild(floatingCardGhost);
    }
    floatingCardGhost = null;
}

function createFloatingGroupGhost(sourceClusterEl, clientX, clientY) {
    removeFloatingGroupGhost();
    if (!sourceClusterEl) return null;

    const rect = sourceClusterEl.getBoundingClientRect();
    const ghost = sourceClusterEl.cloneNode(true);
    ghost.classList.remove("dragging-group", "drag-over");
    ghost.querySelectorAll(".group-split-guide, .hand-insert-marker, .group-insert-marker").forEach(el => el.remove());

    ghost.style.cssText = [
        "position: fixed",
        `width: ${Math.round(rect.width)}px`,
        `height: ${Math.round(rect.height)}px`,
        "left: -9999px",
        "top: -9999px",
        "margin: 0",
        "transform: translate(-50%, -50%) scale(1)",
        "opacity: .5",
        "pointer-events: none",
        "z-index: 9999",
        "box-shadow: 0 12px 24px rgba(0, 0, 0, 0.4)"
    ].join(";");

    document.body.appendChild(ghost);
    floatingGroupGhost = ghost;

    const startX = (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0)
        ? clientX
        : (rect.left + rect.width / 2);
    const startY = (typeof clientY === "number" && Number.isFinite(clientY) && clientY !== 0)
        ? clientY
        : (rect.top + rect.height / 2);

    positionFloatingGroupGhost(startX, startY);
    return ghost;
}

function positionFloatingGroupGhost(clientX, clientY) {
    if (!floatingGroupGhost) return;
    if (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0) {
        lastPointerX = clientX;
    }
    if (typeof clientY === "number" && Number.isFinite(clientY) && clientY !== 0) {
        lastPointerY = clientY;
    }
    if (lastPointerX === null || lastPointerY === null) return;

    floatingGroupGhost.style.left = `${lastPointerX}px`;
    floatingGroupGhost.style.top = `${lastPointerY}px`;
}

function removeFloatingGroupGhost() {
    if (floatingGroupGhost && floatingGroupGhost.parentNode) {
        floatingGroupGhost.parentNode.removeChild(floatingGroupGhost);
    }
    floatingGroupGhost = null;
}

function handleDragMoveVisual(e) {
    if (!e) return;
    if (floatingCardGhost) {
        positionFloatingCardGhost(e.clientX, e.clientY);
    }
    if (floatingGroupGhost) {
        positionFloatingGroupGhost(e.clientX, e.clientY);
    }
}
document.addEventListener("drag", handleDragMoveVisual, true);
document.addEventListener("dragover", handleDragMoveVisual, true);
document.addEventListener("drop", removeFloatingCardGhost, true);
document.addEventListener("dragend", removeFloatingCardGhost, true);

// --- Web Audio Tabletop Sound Effects ---
let audioCtx = null;
let isMuted = localStorage.getItem("shanghai_muted") === "true";
const lastSoundTimeByKey = new Map();

function canPlaySound(key, minGapMs = 65) {
    const now = performance.now();
    const prev = lastSoundTimeByKey.get(key) || 0;
    if (now - prev < minGapMs) return false;
    lastSoundTimeByKey.set(key, now);
    return true;
}

let hasUserGesture = false;

["pointerdown", "keydown", "click"].forEach((evtName) => {
    window.addEventListener(evtName, () => {
        hasUserGesture = true;
        if (!isMuted && audioCtx && audioCtx.state === "suspended") {
            audioCtx.resume().catch(() => {});
        }
    }, { passive: true });
});

function getAudioContext() {
    if (isMuted || !hasUserGesture) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) {
        audioCtx = new AudioCtx();
    }
    if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
    }
    return audioCtx;
}

function syncMuteButtonLabel() {
    const label = isMuted ? "🔇 Muted" : "🔊 Sound On";
    const opacity = isMuted ? "0.75" : "1";

    ["lobby-mute-toggle-btn", "ingame-mute-toggle-btn"].forEach(id => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.innerText = label;
        btn.style.opacity = opacity;
    });
}

function toggleMuteAudio() {
    isMuted = !isMuted;
    localStorage.setItem("shanghai_muted", String(isMuted));
    syncMuteButtonLabel();
    if (!isMuted) {
        getAudioContext();
        playCardFlick(180);
    }
}

function playWheelTick(stepRatio = 0) {
    if (!canPlaySound("wheel_tick", 28)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    const startFreq = 720 - stepRatio * 180;
    osc.type = "triangle";
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.028);

    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.03);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.032);
}

function playWheelWinnerChime() {
    if (!canPlaySound("wheel_winner", 300)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + idx * 0.065;

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.13, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.26);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.28);
    });
}

let activeShuffleNodes = [];

function stopShuffleRiffle() {
    activeShuffleNodes.forEach((node) => {
        try {
            node.stop();
            node.disconnect();
        } catch (err) {}
    });
    activeShuffleNodes = [];
}

function playShuffleRiffle(durationSec = 2.35) {
    if (!canPlaySound("shuffle_riffle", 250)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    stopShuffleRiffle();

    const totalSec = Math.max(0.25, Number(durationSec) || 1);
    const hardCutoffSec = Math.max(0.15, totalSec - 0.12);
    const passCount = Math.max(1, Math.min(4, Math.floor(totalSec / 0.75) || 1));
    const slotSec = hardCutoffSec / passCount;
    const passDur = Math.max(0.08, Math.min(0.42, slotSec * 0.75));
    const stagger = Math.min(0.035, passDur * 0.12);
    const cardSnaps = Math.max(6, Math.min(16, Math.round(passDur * 32)));
    const now = ctx.currentTime;
    const maxAudioTime = now + hardCutoffSec;

    function rifflePass(offsetSec, duration, snaps, minFreq, maxFreq, gainScale) {
        let elapsed = 0;
        const weights = [];

        for (let i = 0; i < snaps; i++) {
            const pos = i / Math.max(1, snaps - 1);
            const middleSpeedBoost = 0.45 + 0.85 * Math.pow(Math.sin(pos * Math.PI), 1.4);
            const jitter = 0.82 + Math.random() * 0.36;
            weights.push(jitter / middleSpeedBoost);
        }

        const totalWeight = weights.reduce((acc, w) => acc + w, 0);

        for (let i = 0; i < snaps; i++) {
            const pos = i / Math.max(1, snaps - 1);
            const start = now + offsetSec + (elapsed / totalWeight) * duration;
            elapsed += weights[i];

            if (start >= maxAudioTime - 0.01) break;
            const snapDur = Math.min(0.02, Math.max(0.01, maxAudioTime - start));
            if (snapDur <= 0.008) break;

            const samples = Math.max(1, Math.floor(ctx.sampleRate * snapDur));
            const buf = ctx.createBuffer(1, samples, ctx.sampleRate);
            const ch = buf.getChannelData(0);

            for (let s = 0; s < samples; s++) {
                const t = s / samples;
                ch[s] = (Math.random() * 2 - 1) * Math.exp(-t * 6.5);
            }

            const src = ctx.createBufferSource();
            src.buffer = buf;

            const bp = ctx.createBiquadFilter();
            bp.type = "bandpass";
            const arch = Math.sin(pos * Math.PI);
            const centerHz = minFreq + arch * (maxFreq - minFreq) + (Math.random() * 220 - 110);
            bp.frequency.setValueAtTime(Math.max(400, centerHz), start);
            bp.Q.setValueAtTime(3.0 + Math.random() * 1.2, start);

            const hp = ctx.createBiquadFilter();
            hp.type = "highpass";
            hp.frequency.setValueAtTime(750, start);

            const g = ctx.createGain();
            const peak = gainScale * (0.55 + 0.45 * arch) * (0.85 + Math.random() * 0.3);
            g.gain.setValueAtTime(peak, start);
            g.gain.exponentialRampToValueAtTime(0.001, start + snapDur);

            src.connect(bp);
            bp.connect(hp);
            hp.connect(g);
            g.connect(ctx.destination);

            src.onended = () => {
                activeShuffleNodes = activeShuffleNodes.filter(n => n !== src);
            };
            activeShuffleNodes.push(src);
            src.start(start);
        }
    }

    for (let p = 0; p < passCount; p++) {
        const startOffset = p * slotSec;
        const baseFreq = 1320 + (p % 3) * 40;
        const topFreq = 2220 + (p % 3) * 40;
        const gain = 0.125 + (p === passCount - 1 ? 0.01 : 0);

        rifflePass(startOffset, passDur, cardSnaps, baseFreq, topFreq, gain);
        if (startOffset + stagger < hardCutoffSec - 0.02) {
            rifflePass(startOffset + stagger, passDur, cardSnaps, baseFreq + 200, topFreq + 200, gain - 0.01);
        }
    }
}

function playCardFlick(pitchBoost = 0) {
    if (!canPlaySound("flick", 60)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const duration = 0.045;
    const bufferSize = Math.floor(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.35));
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(1400 + pitchBoost, now);
    filter.Q.setValueAtTime(1.8, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);
}

function playMeldTap(count = 2) {
    if (!canPlaySound("meld_tap", 90)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const taps = Math.max(1, Math.min(count, 4));
    for (let i = 0; i < taps; i++) {
        const start = ctx.currentTime + i * 0.065;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        osc.frequency.setValueAtTime(210 + i * 25, start);
        osc.frequency.exponentialRampToValueAtTime(85, start + 0.055);

        gain.gain.setValueAtTime(0.14, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.06);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.065);
    }
}

function playStampSlam(isBig = false) {
    if (!canPlaySound("stamp", 140)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc.frequency.setValueAtTime(isBig ? 145 : 120, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.16);

    gain.gain.setValueAtTime(isBig ? 0.28 : 0.2, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.18);
}

function playSoftErrorTap() {
    if (!canPlaySound("error_tap", 220)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    [0, 0.11].forEach((offset, idx) => {
        const start = ctx.currentTime + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        const baseFreq = idx === 0 ? 165 : 135;
        osc.frequency.setValueAtTime(baseFreq, start);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.7, start + 0.075);

        gain.gain.setValueAtTime(0.12, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.08);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.085);
    });
}

function playLayDownCheer() {
    if (!canPlaySound("lay_down_cheer", 1500)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    const clapCount = 44;
    for (let i = 0; i < clapCount; i++) {
        const progress = i / (clapCount - 1);
        const start = now + progress * 1.18 + (Math.random() * 0.04 - 0.02);
        const dur = 0.036 + Math.random() * 0.026;
        const samples = Math.max(1, Math.floor(ctx.sampleRate * dur));
        const buf = ctx.createBuffer(1, samples, ctx.sampleRate);
        const ch = buf.getChannelData(0);

        for (let s = 0; s < samples; s++) {
            const t = s / samples;
            ch[s] = (Math.random() * 2 - 1) * Math.exp(-t * 8.2);
        }

        const src = ctx.createBufferSource();
        src.buffer = buf;

        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.setValueAtTime(1450 + Math.random() * 750, start);
        bp.Q.setValueAtTime(1.1 + Math.random() * 0.7, start);

        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.setValueAtTime(550, start);

        const g = ctx.createGain();
        const swell = 0.35 + 0.65 * Math.sin(progress * Math.PI);
        const peak = 0.075 * swell * (0.75 + Math.random() * 0.5);
        g.gain.setValueAtTime(peak, start);
        g.gain.exponentialRampToValueAtTime(0.001, start + dur);

        src.connect(bp);
        bp.connect(hp);
        hp.connect(g);
        g.connect(ctx.destination);

        src.start(start);
    }

    const chordFreqs = [523.25, 659.25, 783.99, 1046.5];
    chordFreqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();

        const start = now + 0.05 + idx * 0.03;
        const totalDur = 1.3;

        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq * 0.992, start);
        osc.frequency.linearRampToValueAtTime(freq, start + 0.22);

        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2200, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.045, start + 0.18);
        gain.gain.setValueAtTime(0.04, start + 0.75);
        gain.gain.exponentialRampToValueAtTime(0.001, start + totalDur);

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        osc.start(start);
        osc.stop(start + totalDur + 0.03);
    });
}

function playBuyChime() {
    if (!canPlaySound("buy_chime", 220)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    [587.33, 880].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + idx * 0.07;

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.11, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.24);
    });
}

// --- Flying Draw / Pickup Card Animation ---
let prevDeckCountForAnim = null;
let prevPileTopForAnim = null;
let prevCardCountsForAnim = new Map();
let prevMeldCountsForAnim = new Map();
let prevMeldWildCountsForAnim = new Map();
let prevMeldCardCountsForAnim = new Map();
let prevTurnPlayerForAnim = null;
let prevCountdownKeyForSound = null;
let prevTurnForChime = null;
let playedRoundCheerKey = null;

function findOpponentPodElement(playerName) {
    const pods = document.querySelectorAll(".opponent-pod");
    for (const pod of pods) {
        if (pod.dataset && pod.dataset.playerName === playerName) {
            return pod.querySelector(".player-pill") || pod;
        }
        const nameRow = pod.querySelector(".player-pill-name-row");
        if (nameRow && nameRow.textContent.includes(playerName)) {
            return pod.querySelector(".player-pill") || pod;
        }
    }
    return null;
}

function findMeldElement(ownerName, meldIdx) {
    const selector = `.meld-group[data-meld-owner="${CSS.escape(ownerName)}"][data-meld-index="${meldIdx}"]`;
    return document.querySelector(selector);
}

function animateFlyingCard(direction, playerName, cardObj = null, usePileAsSource = false, targetMeldEl = null) {
    const pileEl = document.querySelector("#discard-pile .playing-card") || document.getElementById("discard-pile");
    const deckEl = document.querySelector("#active-game-board .card.deck-back");
    const playerEl = playerName === myName
        ? document.getElementById("my-hand")
        : findOpponentPodElement(playerName);

    let sourceEl = null;
    let targetEl = null;

    if (direction === "to_player") {
        sourceEl = usePileAsSource ? pileEl : deckEl;
        targetEl = playerEl;
    } else if (direction === "to_pile") {
        sourceEl = playerEl;
        targetEl = pileEl;
    } else if (direction === "to_meld") {
        sourceEl = playerEl;
        targetEl = targetMeldEl;
    } else if (direction === "from_meld_to_player") {
        sourceEl = targetMeldEl;
        targetEl = playerEl;
    }

    if (!sourceEl || !targetEl) return;

    const startRect = sourceEl.getBoundingClientRect();
    const endRect = targetEl.getBoundingClientRect();
    if (startRect.width === 0 || startRect.height === 0 || endRect.width === 0 || endRect.height === 0) return;

    const flyer = document.createElement("div");
    flyer.style.position = "fixed";
    flyer.style.left = `${startRect.left}px`;
    flyer.style.top = `${startRect.top}px`;
    flyer.style.width = `${startRect.width}px`;
    flyer.style.height = `${startRect.height}px`;
    flyer.style.zIndex = "2000";
    flyer.style.pointerEvents = "none";
    flyer.style.transition = "left 0.36s cubic-bezier(0.22, 1, 0.36, 1), top 0.36s cubic-bezier(0.22, 1, 0.36, 1), width 0.36s cubic-bezier(0.22, 1, 0.36, 1), height 0.36s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.36s ease";

    const showFaceCard = cardObj && (direction === "to_pile" || direction === "to_meld" || direction === "from_meld_to_player" || usePileAsSource);
    if (showFaceCard) {
        const isRed = (cardObj.suit === "♥" || cardObj.suit === "♦" || cardObj.suit === "♡" || cardObj.suit === "♢");
        const isWild = isWildCard(cardObj);
        flyer.className = `playing-card ${isRed ? "red" : ""} ${isWild ? "wild" : ""} ${isJokerCard(cardObj) ? "joker-card" : ""}`;
        flyer.innerHTML = buildPlayingCardInnerHTML(cardObj, false);
    } else {
        flyer.className = "card deck-back";
        flyer.innerText = "DECK";
    }

    document.body.appendChild(flyer);

    const destWidth = direction === "to_pile"
        ? (endRect.width || 82)
        : direction === "to_meld"
            ? 56
            : (playerName === myName ? 64 : 44);
    const destHeight = direction === "to_pile"
        ? (endRect.height || 118)
        : direction === "to_meld"
            ? 80
            : (playerName === myName ? 92 : 64);
    const destLeft = endRect.left + Math.max(0, (endRect.width - destWidth) / 2);
    const destTop = endRect.top + Math.max(0, (endRect.height - destHeight) / 2);

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            flyer.style.left = `${destLeft}px`;
            flyer.style.top = `${destTop}px`;
            flyer.style.width = `${destWidth}px`;
            flyer.style.height = `${destHeight}px`;
            flyer.style.opacity = direction === "to_player" || direction === "from_meld_to_player" ? "0.9" : "1";
        });
    });

    setTimeout(() => {
        if (flyer.parentNode) {
            flyer.parentNode.removeChild(flyer);
        }
    }, 390);
}

/* Cards Shifting during Reorder */
let draggingHandCardKey = null;
let reorderInsertIndex = null;
let lastHandDragClientX = null;

function clearReorderIndicators(rowEl) {
    reorderInsertIndex = null;
    lastHandDragClientX = null;
    if (!rowEl) return;
    rowEl.querySelectorAll(".hand-insert-marker").forEach(m => m.remove());
    rowEl.querySelectorAll(".playing-card").forEach(el => {
        el.classList.remove("shift-left", "shift-right");
        if (!el.classList.contains("dragging-hidden-slot")) {
            el.style.transform = "";
        }
    });
}

function fitHandRowToContainer(handContainer) {
    if (!handContainer) return;

    const clusters = Array.from(handContainer.querySelectorAll(".hand-group-cluster"));
    const newGroupZone = handContainer.querySelector(".hand-new-group-zone");
    const allCards = Array.from(handContainer.querySelectorAll(".playing-card"));
    if (allCards.length === 0) return;

    // 1. Reset to full natural CSS sizes
    handContainer.style.display = "flex";
    handContainer.style.flexWrap = "nowrap";
    handContainer.style.alignItems = "flex-start";
    handContainer.style.justifyContent = "center";
    handContainer.style.gap = "8px";
    handContainer.style.paddingLeft = "0px";
    handContainer.style.paddingRight = "0px";

    clusters.forEach((cluster) => {
        cluster.style.flex = "0 0 auto";
        cluster.style.minWidth = "0";
        cluster.style.padding = "";
        cluster.style.gap = "";
        cluster.style.background = "";
        cluster.style.borderColor = "";
        cluster.style.boxShadow = "";
        const handle = cluster.querySelector(".hand-group-drag-handle");
        if (handle) {
            handle.style.opacity = "";
            handle.style.fontSize = "";
            handle.style.lineHeight = "";
        }
    });

    allCards.forEach((card) => {
        card.style.width = "";
        card.style.height = "";
        card.style.marginLeft = "";
        card.style.fontSize = "";
        card.querySelectorAll(".card-rank").forEach((rankEl) => {
            rankEl.style.whiteSpace = "";
        });
    });

    if (newGroupZone) {
        newGroupZone.style.flex = "0 0 auto";
        newGroupZone.style.width = "";
        newGroupZone.style.height = "";
        newGroupZone.style.marginTop = "";
        newGroupZone.style.padding = "";
        newGroupZone.style.minWidth = "0";
        newGroupZone.style.fontSize = "";
    }

    const parentWidth = handContainer.parentElement
        ? handContainer.parentElement.clientWidth
        : window.innerWidth;
    const availableWidth = Math.max(280, (handContainer.clientWidth || parentWidth || window.innerWidth) - 16);
    const naturalWidth = handContainer.scrollWidth;

    if (naturalWidth <= availableWidth) {
        return;
    }

    // 2. Compute exact scale factor from actual rendered width vs available width
    const scale = Math.min(1, availableWidth / naturalWidth);
    const baseCardWidth = allCards[0].offsetWidth || 72;
    const baseCardHeight = allCards[0].offsetHeight || 104;
    const aspectRatio = baseCardHeight / Math.max(1, baseCardWidth);

    const cardWidth = Math.max(36, Math.floor(baseCardWidth * scale));
    const cardHeight = Math.round(cardWidth * aspectRatio);
    const gap = Math.max(2, Math.floor(8 * scale));
    const overlapRatio = 0.34;
    const manySingletons = clusters.length >= 8;

    handContainer.style.gap = `${gap}px`;

    clusters.forEach((cluster) => {
        const rowCards = Array.from(cluster.querySelectorAll(".playing-card"));
        const isSingleton = rowCards.length === 1;
        const handle = cluster.querySelector(".hand-group-drag-handle");

        if (manySingletons && isSingleton) {
            cluster.style.padding = "2px";
            cluster.style.background = "transparent";
            cluster.style.borderColor = "transparent";
            cluster.style.boxShadow = "none";
            if (handle) {
                handle.style.opacity = "0.45";
                handle.style.fontSize = "9px";
                handle.style.lineHeight = "1";
            }
        } else {
            cluster.style.padding = `${Math.max(2, Math.round(5 * scale))}px`;
        }

        rowCards.forEach((card, idx) => {
            card.style.width = `${cardWidth}px`;
            card.style.height = `${cardHeight}px`;
            card.style.fontSize = `${Math.max(0.72, scale).toFixed(2)}em`;
            if (idx > 0) {
                card.style.marginLeft = `-${Math.round(cardWidth * overlapRatio)}px`;
            }
            card.querySelectorAll(".card-rank").forEach((rankEl) => {
                rankEl.style.whiteSpace = "nowrap";
            });
        });
    });

    if (newGroupZone) {
        const baseNgWidth = newGroupZone.offsetWidth || 69;
        newGroupZone.style.width = `${Math.max(40, Math.floor(baseNgWidth * scale))}px`;
        newGroupZone.style.height = `${cardHeight + 6}px`;
        newGroupZone.style.marginTop = "2px";
        newGroupZone.style.padding = "3px 2px";
        newGroupZone.style.fontSize = `${Math.max(9, Math.round(11 * Math.max(0.8, scale)))}px`;
    }
}

function getTargetSlotInRow(rowEl, clientX, draggedKey) {
    const others = Array.from(rowEl.querySelectorAll(".playing-card"))
        .filter(el => el.dataset.cardKey !== draggedKey);

    if (others.length === 0) return 0;

    const x = (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0)
        ? clientX
        : lastHandDragClientX;

    if (typeof x !== "number" || !Number.isFinite(x)) {
        return reorderInsertIndex !== null ? reorderInsertIndex : others.length;
    }

    for (let i = 0; i < others.length; i++) {
        const rect = others[i].getBoundingClientRect();
        const midpoint = rect.left + rect.width / 2;
        if (x < midpoint) {
            return i;
        }
    }

    return others.length;
}

function clearAllHandInsertMarkers() {
    document.querySelectorAll(".hand-insert-marker").forEach(m => m.remove());
    document.querySelectorAll(".hand-group-cards-row .playing-card").forEach(el => {
        el.classList.remove("shift-left", "shift-right");
        if (!el.classList.contains("dragging-hidden-slot")) {
            el.style.transform = "";
        }
    });
}

function updateReorderShiftPreview(rowEl, clientX, draggedKey) {
    if (!rowEl) return;
    if (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0) {
        lastHandDragClientX = clientX;
    }

    const allCards = Array.from(rowEl.querySelectorAll(".playing-card"));
    const others = allCards.filter(el => el.dataset.cardKey !== draggedKey);
    const nextIdx = getTargetSlotInRow(rowEl, lastHandDragClientX, draggedKey);
    reorderInsertIndex = nextIdx;

    // Clear any leftover transforms so cards never bounce during dragover
    document.querySelectorAll(".playing-card").forEach((el) => {
        el.classList.remove("shift-left", "shift-right");
        if (!el.classList.contains("dragging-hidden-slot")) {
            el.style.transform = "";
        }
    });

    let marker = document.querySelector(".hand-insert-marker");
    if (!marker) {
        marker = document.createElement("div");
        marker.className = "hand-insert-marker";
        marker.style.cssText = [
            "width: 4px",
            "min-height: 78px",
            "height: 100%",
            "background: #f1c40f",
            "box-shadow: 0 0 10px rgba(241, 196, 15, 0.85)",
            "border-radius: 999px",
            "flex: 0 0 4px",
            "pointer-events: none",
            "align-self: stretch"
        ].join(";");
    }

    const refNode = nextIdx < others.length
        ? others[nextIdx]
        : (others.length > 0 ? others[others.length - 1].nextSibling : null);

    if (marker.parentNode !== rowEl || marker.nextSibling !== refNode) {
        rowEl.insertBefore(marker, refNode);
    }
}
/* END Cards Shifting during Reorder */

function syncHandGroupsWithHand(hand) {
    if (!Array.isArray(hand)) {
        handGroups = [];
        cardInstanceKeys = [];
        return;
    }

    const usedKeys = new Set();
    const nextKeys = hand.map((card) => {
        const base = cardKey(card);
        let candidate = base;
        let suffix = 1;
        while (usedKeys.has(candidate)) {
            candidate = `${base}#${suffix}`;
            suffix += 1;
        }
        usedKeys.add(candidate);
        return candidate;
    });

    const validSet = new Set(nextKeys);
    const placed = new Set();
    const keptGroups = [];

    for (const grp of handGroups) {
        const filtered = grp.filter((k) => {
            if (validSet.has(k) && !placed.has(k)) {
                placed.add(k);
                return true;
            }
            return false;
        });
        if (filtered.length > 0) {
            keptGroups.push(filtered);
        }
    }

    const leftover = nextKeys.filter((k) => !placed.has(k));
    if (keptGroups.length === 0) {
        handGroups = leftover.length > 0 ? [leftover] : [];
    } else {
        if (leftover.length > 0) {
            keptGroups[keptGroups.length - 1].push(...leftover);
        }
        handGroups = keptGroups;
    }

    cardInstanceKeys = nextKeys;
}

/* Groups of Cards Shifting during Reorder */
let groupReorderInsertIndex = null;
let lastGroupDragClientX = null;

function clearGroupReorderIndicators(handEl) {
    groupReorderInsertIndex = null;
    lastGroupDragClientX = null;
    if (!handEl) return;
    handEl.querySelectorAll(".group-insert-marker").forEach(m => m.remove());
    handEl.querySelectorAll(".hand-group-cluster").forEach(el => {
        el.style.transform = "";
    });
}

function getGroupDropSlot(handEl, clientX, draggedGroupIdx) {
    const allClusters = Array.from(handEl.querySelectorAll(".hand-group-cluster"));
    const others = allClusters.filter(el => Number(el.dataset.groupIdx) !== draggedGroupIdx);
    if (others.length === 0) return 0;

    const x = (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0)
        ? clientX
        : lastGroupDragClientX;

    if (typeof x !== "number" || !Number.isFinite(x)) {
        return groupReorderInsertIndex !== null ? groupReorderInsertIndex : others.length;
    }

    for (let i = 0; i < others.length; i++) {
        const rect = others[i].getBoundingClientRect();
        const midpoint = rect.left + rect.width / 2;
        if (x < midpoint) {
            return i;
        }
    }

    return others.length;
}

function updateGroupReorderShiftPreview(handEl, clientX, draggedGroupIdx) {
    if (!handEl) return;
    if (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0) {
        lastGroupDragClientX = clientX;
    }

    const allClusters = Array.from(handEl.querySelectorAll(".hand-group-cluster"));
    const others = allClusters.filter(el => Number(el.dataset.groupIdx) !== draggedGroupIdx);
    const nextIdx = getGroupDropSlot(handEl, lastGroupDragClientX, draggedGroupIdx);
    groupReorderInsertIndex = nextIdx;

    others.forEach((el) => {
        el.style.transition = "";
        el.style.transform = "";
    });

    let marker = document.querySelector(".group-insert-marker");
    if (!marker) {
        marker = document.createElement("div");
        marker.className = "group-insert-marker";
        marker.style.cssText = [
            "width: 4px",
            "height: 118px",
            "margin-top: 15px",
            "background: #f1c40f",
            "box-shadow: 0 0 10px rgba(241, 196, 15, 0.85)",
            "border-radius: 999px",
            "flex: 0 0 4px",
            "pointer-events: none",
            "align-self: flex-start"
        ].join(";");
    }

    const refNode = nextIdx < others.length
        ? others[nextIdx]
        : (others.length > 0 ? others[others.length - 1].nextSibling : null);

    if (marker.parentNode !== handEl || marker.nextSibling !== refNode) {
        handEl.insertBefore(marker, refNode);
    }
}
/* END Groups of Cards Shifting during Reorder */

function reorderHandGroupsAtSlot(fromGroupIdx, slotIndex) {
    if (
        fromGroupIdx === null ||
        fromGroupIdx === undefined ||
        isNaN(fromGroupIdx) ||
        !lastKnownState?.players?.[myName]?.hand
    ) return;

    const handEl = document.getElementById("my-hand");
    const hand = lastKnownState.players[myName].hand;
    if (hand.length === 0) return;

    syncHandGroupsWithHand(hand);
    if (fromGroupIdx < 0 || fromGroupIdx >= handGroups.length) return;

    const otherClusters = handEl
        ? Array.from(handEl.querySelectorAll(".hand-group-cluster"))
            .filter(el => Number(el.dataset.groupIdx) !== fromGroupIdx)
        : [];

    const otherOrigIndices = otherClusters.length > 0
        ? otherClusters.map(el => Number(el.dataset.groupIdx)).filter(idx => !isNaN(idx))
        : visibleGroupsWithOrigIdx.map(entry => entry.origIdx).filter(idx => idx !== fromGroupIdx);

    if (otherOrigIndices.length === 0) return;

    const clampedSlot = Math.max(0, Math.min(slotIndex ?? otherOrigIndices.length, otherOrigIndices.length));
    const [movedGroup] = handGroups.splice(fromGroupIdx, 1);

    // Build remaining groups in their visual order, then splice movedGroup at clampedSlot
    const remainingInVisualOrder = otherOrigIndices
        .map(origIdx => {
            // Adjust for removal of fromGroupIdx
            return origIdx > fromGroupIdx ? origIdx - 1 : origIdx;
        })
        .map(adjIdx => handGroups[adjIdx])
        .filter(Boolean);

    remainingInVisualOrder.splice(clampedSlot, 0, movedGroup);
    handGroups = remainingInVisualOrder;

    const { resultHand } = applyHandGroupOrderToHand(hand, handGroups, cardInstanceKeys);

    lastKnownState.players[myName].hand = resultHand;
    window._pendingReorderHand = resultHand.map(c => ({ value: c.value, suit: c.suit }));
    window._pendingReorderUntil = Date.now() + 1500;
    previousHandSnapshot = resultHand.map(c => ({ value: c.value, suit: c.suit }));
    selectedIndices.clear();
    syncHandGroupsWithHand(resultHand);
    renderGame(lastKnownState);

    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: resultHand });
    }
}

function reorderHandGroups(fromGroupIdx, toGroupIdx) {
    if (
        fromGroupIdx === null ||
        toGroupIdx === null ||
        isNaN(fromGroupIdx) ||
        isNaN(toGroupIdx) ||
        fromGroupIdx === toGroupIdx ||
        !lastKnownState ||
        !lastKnownState.players ||
        !lastKnownState.players[myName]
    ) return;

    const hand = lastKnownState.players[myName].hand || [];
    if (hand.length === 0) return;

    syncHandGroupsWithHand(hand);
    if (
        fromGroupIdx < 0 ||
        fromGroupIdx >= handGroups.length ||
        toGroupIdx < 0 ||
        toGroupIdx >= handGroups.length
    ) return;

    const [movedGroup] = handGroups.splice(fromGroupIdx, 1);
    handGroups.splice(toGroupIdx, 0, movedGroup);

    const keyToCard = new Map();
    hand.forEach((c, idx) => {
        const k = cardInstanceKeys[idx] || cardKey(c);
        keyToCard.set(k, c);
    });

    const reorderedHand = [];
    const seenKeys = new Set();
    handGroups.forEach(g => {
        g.forEach(k => {
            if (keyToCard.has(k) && !seenKeys.has(k)) {
                reorderedHand.push(keyToCard.get(k));
                seenKeys.add(k);
            }
        });
    });
    hand.forEach((c, idx) => {
        const k = cardInstanceKeys[idx] || cardKey(c);
        if (!seenKeys.has(k)) {
            reorderedHand.push(c);
            seenKeys.add(k);
        }
    });

    lastKnownState.players[myName].hand = reorderedHand;
    previousHandSnapshot = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));
    selectedIndices.clear();
    syncHandGroupsWithHand(reorderedHand);
    renderGame(lastKnownState);
    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: reorderedHand });
    }
}

function moveCardToGroup(cardKeyToMove, targetGroupIndex) {
    if (!cardKeyToMove || !lastKnownState || !lastKnownState.players || !lastKnownState.players[myName]) return;
    const hand = lastKnownState.players[myName].hand || [];
    if (hand.length === 0) return;

    syncHandGroupsWithHand(hand);

    for (let g = 0; g < handGroups.length; g++) {
        const idxInGroup = handGroups[g].indexOf(cardKeyToMove);
        if (idxInGroup !== -1) {
            handGroups[g].splice(idxInGroup, 1);
            break;
        }
    }

    const nonEmptyGroups = [];
    let adjustedTargetIdx = targetGroupIndex;
    handGroups.forEach((g, idx) => {
        if (g.length > 0) {
            nonEmptyGroups.push(g);
        } else if (idx < targetGroupIndex) {
            adjustedTargetIdx = Math.max(0, adjustedTargetIdx - 1);
        }
    });

    if (targetGroupIndex >= nonEmptyGroups.length) {
        nonEmptyGroups.push([cardKeyToMove]);
    } else {
        const safeTarget = Math.max(0, Math.min(adjustedTargetIdx, nonEmptyGroups.length - 1));
        if (!nonEmptyGroups[safeTarget].includes(cardKeyToMove)) {
            nonEmptyGroups[safeTarget].push(cardKeyToMove);
        }
    }

    handGroups = nonEmptyGroups.filter(g => g.length > 0);

    const keyToCard = new Map();
    hand.forEach((c, idx) => {
        const k = cardInstanceKeys[idx] || cardKey(c);
        keyToCard.set(k, c);
    });

    const reorderedHand = [];
    const seenKeys = new Set();
    handGroups.forEach(g => {
        g.forEach(k => {
            if (keyToCard.has(k) && !seenKeys.has(k)) {
                reorderedHand.push(keyToCard.get(k));
                seenKeys.add(k);
            }
        });
    });
    hand.forEach((c, idx) => {
        const k = cardInstanceKeys[idx] || cardKey(c);
        if (!seenKeys.has(k)) {
            reorderedHand.push(c);
            seenKeys.add(k);
        }
    });

    lastKnownState.players[myName].hand = reorderedHand;
    previousHandSnapshot = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));
    selectedIndices.clear();
    syncHandGroupsWithHand(reorderedHand);
    renderGameCurrentState();
    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: reorderedHand });
    }
}

function applyHandGroupOrderToHand(hand, groups, instanceKeys) {
    const keyToCard = new Map();
    hand.forEach((c, i) => {
        const k = (instanceKeys && instanceKeys[i]) || cardKey(c);
        if (!keyToCard.has(k)) keyToCard.set(k, c);
    });

    const resultHand = [];
    const resultKeys = [];
    const used = new Set();

    groups.forEach(grp => {
        grp.forEach(k => {
            if (keyToCard.has(k) && !used.has(k)) {
                used.add(k);
                resultHand.push(keyToCard.get(k));
                resultKeys.push(k);
            }
        });
    });

    hand.forEach((c, i) => {
        const k = (instanceKeys && instanceKeys[i]) || cardKey(c);
        if (!used.has(k)) {
            used.add(k);
            resultHand.push(c);
            resultKeys.push(k);
        }
    });

    return { resultHand, resultKeys };
}

/* Group Splitting/Combine Section */
function splitHandGroupAt(groupIdx, splitIndex) {
    if (
        !lastKnownState ||
        !lastKnownState.players ||
        !lastKnownState.players[myName] ||
        !Array.isArray(lastKnownState.players[myName].hand)
    ) return;

    const hand = lastKnownState.players[myName].hand;
    syncHandGroupsWithHand(hand);

    const targetGroup = handGroups[groupIdx];
    if (!Array.isArray(targetGroup) || targetGroup.length < 2) return;
    if (splitIndex <= 0 || splitIndex >= targetGroup.length) return;

    const leftPart = targetGroup.slice(0, splitIndex);
    const rightPart = targetGroup.slice(splitIndex);

    handGroups.splice(groupIdx, 1, leftPart, rightPart);

    const keyToCard = new Map();
    hand.forEach((c, idx) => {
        const k = cardInstanceKeys[idx] || cardKey(c);
        if (!keyToCard.has(k)) keyToCard.set(k, c);
    });

    const reorderedHand = [];
    const seen = new Set();
    handGroups.forEach(grp => {
        grp.forEach(k => {
            if (keyToCard.has(k) && !seen.has(k)) {
                seen.add(k);
                reorderedHand.push(keyToCard.get(k));
            }
        });
    });

    lastKnownState.players[myName].hand = reorderedHand;
    window._pendingReorderHand = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));
    window._pendingReorderUntil = Date.now() + 1500;
    previousHandSnapshot = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));
    selectedIndices.clear();
    syncHandGroupsWithHand(reorderedHand);
    renderGameCurrentState();

    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: reorderedHand });
    }
}

function findGroupSplitBoundary(rowEl, clientX, hitRadiusPx = 9) {
    if (!rowEl || typeof clientX !== "number" || !Number.isFinite(clientX)) return null;
    const cards = Array.from(rowEl.querySelectorAll(".playing-card"));
    if (cards.length < 2) return null;

    const rowRect = rowEl.getBoundingClientRect();
    let best = null;

    for (let i = 1; i < cards.length; i++) {
        const prevRect = cards[i - 1].getBoundingClientRect();
        const currRect = cards[i].getBoundingClientRect();

        const seamX = prevRect.right <= currRect.left
            ? (prevRect.right + currRect.left) / 2
            : currRect.left + 2;

        const dist = Math.abs(clientX - seamX);
        if (dist <= hitRadiusPx && (!best || dist < best.dist)) {
            best = {
                splitIndex: i,
                seamX,
                localLeft: seamX - rowRect.left,
                dist
            };
        }
    }

    return best;
}

function mergeHandGroups(sourceGroupIdx, targetGroupIdx) {
    if (
        sourceGroupIdx === null ||
        sourceGroupIdx === undefined ||
        targetGroupIdx === null ||
        targetGroupIdx === undefined ||
        sourceGroupIdx === targetGroupIdx ||
        !lastKnownState?.players?.[myName]?.hand
    ) return;

    const hand = lastKnownState.players[myName].hand;
    syncHandGroupsWithHand(hand);

    const sourceGroup = handGroups[sourceGroupIdx];
    const targetGroup = handGroups[targetGroupIdx];
    if (!Array.isArray(sourceGroup) || !Array.isArray(targetGroup)) return;

    const mergedTarget = [...targetGroup, ...sourceGroup];
    const nextGroups = [];

    for (let i = 0; i < handGroups.length; i++) {
        if (i === sourceGroupIdx) continue;
        if (i === targetGroupIdx) {
            nextGroups.push(mergedTarget);
        } else {
            nextGroups.push(handGroups[i]);
        }
    }

    handGroups = nextGroups.filter(grp => grp.length > 0);

    const { resultHand } = applyHandGroupOrderToHand(hand, handGroups, cardInstanceKeys);

    lastKnownState.players[myName].hand = resultHand;
    window._pendingReorderHand = resultHand.map(c => ({ value: c.value, suit: c.suit }));
    window._pendingReorderUntil = Date.now() + 1500;
    previousHandSnapshot = resultHand.map(c => ({ value: c.value, suit: c.suit }));
    selectedIndices.clear();
    syncHandGroupsWithHand(resultHand);
    renderGame(lastKnownState);

    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: resultHand });
    }
}
/* END Group Splitting/Combine Section */

function cardKey(card) {
    return `${card.value}|${card.suit}`;
}

function isJokerCard(card) {
    const rawVal = String(card?.value ?? "").trim().toLowerCase();
    const rawSuit = String(card?.suit ?? "").trim().toLowerCase();
    return rawVal === "joker" || rawSuit === "joker" || rawVal === "jkr" || rawSuit === "jkr";
}

function getCardDisplayParts(card) {
    if (isJokerCard(card)) {
        return { rank: "JOKER", suit: "", isJoker: true };
    }
    const rawVal = String(card?.value ?? "").trim();
    const rawSuit = String(card?.suit ?? "").trim();
    const suit = rawSuit === "♡" ? "♥" : (rawSuit === "♢" ? "♦" : rawSuit);
    const rank = rawVal === "T" ? "10" : rawVal;
    return { rank, suit, isJoker: false };
}

function buildPlayingCardInnerHTML(card, isNewCard = false) {
    const { rank, suit, isJoker } = getCardDisplayParts(card);
    const suitMarkup = isJoker ? "" : `<span class="card-suit-sm">${suit}</span>`;
    return `
        <div class="card-corner-tl">
            <span class="card-rank">${rank}</span>
            ${suitMarkup}
        </div>
        <div class="card-corner-br">
            <span class="card-rank">${rank}</span>
            ${suitMarkup}
        </div>
        ${isNewCard ? `<div class="new-badge">NEW</div>` : ""}
    `;
}

const recentCueTimes = new Map();

function shouldTriggerCue(cueKey, dedupeWindowMs = 1600) {
    if (!cueKey) return true;
    const now = performance.now();
    const lastTime = recentCueTimes.get(cueKey) || 0;
    if (now - lastTime < dedupeWindowMs) {
        return false;
    }
    recentCueTimes.set(cueKey, now);
    return true;
}

function updateNewCardHighlights(state) {
    if (!state || !state.players || !state.players[myName]) return;
    const currentHand = state.players[myName].hand || [];

    if (previousHandSnapshot !== null && state.status === "PLAYING") {
        const prevLen = previousHandSnapshot.length;
        const currLen = currentHand.length;

        let isPrefix = currLen > prevLen;
        if (isPrefix) {
            for (let i = 0; i < prevLen; i++) {
                if (cardKey(previousHandSnapshot[i]) !== cardKey(currentHand[i])) {
                    isPrefix = false;
                    break;
                }
            }
        }

        if (isPrefix) {
            newCardIndices = new Set();
            for (let i = prevLen; i < currLen; i++) {
                newCardIndices.add(i);
            }
            newCardCounts = new Map();
        } else {
            const prevCounts = new Map();
            for (const c of previousHandSnapshot) {
                const k = cardKey(c);
                prevCounts.set(k, (prevCounts.get(k) || 0) + 1);
            }

            const currCounts = new Map();
            for (const c of currentHand) {
                const k = cardKey(c);
                currCounts.set(k, (currCounts.get(k) || 0) + 1);
            }

            const addedCounts = new Map();
            for (const [k, count] of currCounts.entries()) {
                const prevCount = prevCounts.get(k) || 0;
                if (count > prevCount) {
                    addedCounts.set(k, count - prevCount);
                }
            }

            if (addedCounts.size > 0) {
                newCardCounts = addedCounts;
                newCardIndices = new Set();
            }
        }
    }

    previousHandSnapshot = currentHand.map(c => ({ value: c.value, suit: c.suit }));
}

function clearNewCardHighlights() {
    newCardCounts = new Map();
    newCardIndices = new Set();
}

// --- Round Contract Definitions (Synced from Server ROUND_CONTRACTS) ---
let roundContractStructure = {};

const RUN_VALUE_MAP = {
    '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
    '9': 9, 'T': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14
};

function getExtraWildCountForRun(cards) {
    const wildCount = cards.filter(isWildCard).length;
    const nonWilds = cards.filter(c => !isWildCard(c));
    const vals = nonWilds
        .map(c => RUN_VALUE_MAP[c.value])
        .filter(v => v !== undefined);

    if (vals.length === 0) return wildCount;

    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const span = maxVal - minVal + 1;
    const internalGaps = Math.max(0, span - vals.length);

    return Math.max(0, wildCount - internalGaps);
}

function resolveAutoWildPlacement(cards) {
    const nonWildVals = (cards || [])
        .filter(c => !isWildCard(c))
        .map(c => RUN_VALUE_MAP[c.value])
        .filter(v => v !== undefined);

    if (nonWildVals.length === 0) return null;

    const minVal = Math.min(...nonWildVals);
    const maxVal = Math.max(...nonWildVals);
    const hasAce = maxVal >= 14;
    const hasThree = minVal <= 3;

    // Never place wilds above an Ace (rank 14)
    if (hasAce) return "low";
    if (hasThree) return "high";
    return null;
}

function chooseWildPlacementSplit(cards, labelPrefix, extraWilds) {
    return new Promise((resolve) => {
        const modal = document.getElementById("wild-placement-modal");
        const msgEl = document.getElementById("wild-placement-msg");
        const highCountEl = document.getElementById("wild-high-count");
        const lowCountEl = document.getElementById("wild-low-count");
        const remCountEl = document.getElementById("wild-remaining-count");
        const highBtn = document.getElementById("wild-high-btn");
        const lowBtn = document.getElementById("wild-low-btn");
        const resetBtn = document.getElementById("wild-reset-btn");
        const submitBtn = document.getElementById("wild-submit-btn");
        const cancelBtn = document.getElementById("wild-cancel-btn");

        if (!modal || !highBtn || !lowBtn || !submitBtn || !cancelBtn) {
            resolve(Array(extraWilds).fill("high"));
            return;
        }

        const nonWildVals = (cards || [])
            .filter(c => !isWildCard(c))
            .map(c => RUN_VALUE_MAP[c.value])
            .filter(v => v !== undefined);

        const highestNonWild = nonWildVals.length > 0 ? Math.max(...nonWildVals) : 0;
        const lowestNonWild = nonWildVals.length > 0 ? Math.min(...nonWildVals) : 15;
        const maxHighAllowed = nonWildVals.length > 0
            ? (highestNonWild >= 14 ? 0 : Math.max(0, 14 - highestNonWild))
            : extraWilds;
        const maxLowAllowed = nonWildVals.length > 0
            ? (lowestNonWild <= 3 ? 0 : Math.max(0, lowestNonWild - 3))
            : extraWilds;

        let highCount = 0;
        let lowCount = 0;

        const previewEl = document.getElementById("wild-run-preview");

        const sortedNonWilds = (cards || [])
            .filter(c => !isWildCard(c) && RUN_VALUE_MAP[c.value] !== undefined)
            .sort((a, b) => RUN_VALUE_MAP[b.value] - RUN_VALUE_MAP[a.value]);
        const wildPool = (cards || []).filter(isWildCard);

        const baseRun = [];
        if (sortedNonWilds.length > 0) {
            const byVal = new Map();
            sortedNonWilds.forEach(c => {
                const v = RUN_VALUE_MAP[c.value];
                if (!byVal.has(v)) byVal.set(v, c);
            });
            const hi = RUN_VALUE_MAP[sortedNonWilds[0].value];
            const lo = RUN_VALUE_MAP[sortedNonWilds[sortedNonWilds.length - 1].value];
            for (let v = hi; v >= lo; v--) {
                if (byVal.has(v)) {
                    baseRun.push(byVal.get(v));
                } else if (wildPool.length > 0) {
                    baseRun.push(wildPool.shift());
                }
            }
        }
        const extraWildCards = wildPool;

        const renderRunPreview = () => {
            if (!previewEl) return;
            const highWilds = extraWildCards.slice(0, highCount);
            const lowWilds = extraWildCards.slice(highCount, highCount + lowCount);
            const previewCards = [
                ...highWilds.map(c => ({ card: c, isPlacedExtra: true })),
                ...baseRun.map(c => ({ card: c, isPlacedExtra: false })),
                ...lowWilds.map(c => ({ card: c, isPlacedExtra: true }))
            ];

            const fan = document.createElement("div");
            fan.className = "meld-cards-fan";
            previewCards.forEach(({ card, isPlacedExtra }) => {
                const isRed = (card.suit === "♥" || card.suit === "♦" || card.suit === "♡" || card.suit === "♢");
                const isWild = isWildCard(card);
                const el = document.createElement("div");
                el.className = `playing-card meld-size ${isRed ? "red" : ""} ${isWild ? "wild" : ""} ${isJokerCard(card) ? "joker-card" : ""}`;
                if (isPlacedExtra) {
                    el.style.outline = "2px solid #2ecc71";
                    el.style.boxShadow = "0 0 10px rgba(46, 204, 113, 0.75)";
                    el.style.transform = "translateY(-4px)";
                }
                el.innerHTML = buildPlayingCardInnerHTML(card, false);
                fan.appendChild(el);
            });

            previewEl.innerHTML = "";
            previewEl.appendChild(fan);
        };

        const updateUI = () => {
            const remaining = extraWilds - (highCount + lowCount);
            if (msgEl) {
                msgEl.innerText = `${labelPrefix}: You have ${extraWilds} additional wild${extraWilds === 1 ? "" : "s"} to place.`;
            }
            if (highCountEl) highCountEl.innerText = highCount;
            if (lowCountEl) lowCountEl.innerText = lowCount;
            if (remCountEl) remCountEl.innerText = remaining;

            const canAddHigh = remaining > 0 && highCount < maxHighAllowed;
            const canAddLow = remaining > 0 && lowCount < maxLowAllowed;

            highBtn.disabled = !canAddHigh;
            highBtn.style.opacity = canAddHigh ? "1" : "0.4";
            highBtn.style.cursor = canAddHigh ? "pointer" : "not-allowed";

            lowBtn.disabled = !canAddLow;
            lowBtn.style.opacity = canAddLow ? "1" : "0.4";
            lowBtn.style.cursor = canAddLow ? "pointer" : "not-allowed";

            const isReadyToSubmit = remaining === 0;
            submitBtn.disabled = !isReadyToSubmit;
            submitBtn.style.opacity = isReadyToSubmit ? "1" : "0.45";
            submitBtn.style.cursor = isReadyToSubmit ? "pointer" : "not-allowed";

            renderRunPreview();
        };

        highBtn.onclick = () => {
            const remaining = extraWilds - (highCount + lowCount);
            if (remaining > 0 && highCount < maxHighAllowed) {
                highCount++;
                updateUI();
            }
        };

        lowBtn.onclick = () => {
            const remaining = extraWilds - (highCount + lowCount);
            if (remaining > 0 && lowCount < maxLowAllowed) {
                lowCount++;
                updateUI();
            }
        };

        if (resetBtn) {
            resetBtn.onclick = () => {
                highCount = 0;
                lowCount = 0;
                updateUI();
            };
        }

        const cleanup = (result) => {
            modal.style.display = "none";
            highBtn.onclick = null;
            lowBtn.onclick = null;
            if (resetBtn) resetBtn.onclick = null;
            submitBtn.onclick = null;
            cancelBtn.onclick = null;
            resolve(result);
        };

        submitBtn.onclick = () => {
            if (highCount + lowCount !== extraWilds) return;
            const placements = [
                ...Array(highCount).fill("high"),
                ...Array(lowCount).fill("low")
            ];
            cleanup(placements);
        };

        cancelBtn.onclick = () => cleanup(null);

        updateUI();
        modal.style.display = "flex";
    });
}

async function resolveWildPlacementsForRun(cards, labelPrefix) {
    const extraWilds = getExtraWildCountForRun(cards);
    if (extraWilds <= 0) return [];

    const autoPlacement = resolveAutoWildPlacement(cards);
    if (autoPlacement) {
        return Array(extraWilds).fill(autoPlacement);
    }

    return await chooseWildPlacementSplit(cards, labelPrefix, extraWilds);
}

function isWildCard(card) {
    if (!card) return false;
    if (card.isWild === true || card.is_wild === true) return true;
    const val = String(card.value ?? "").trim().toLowerCase();
    const suit = String(card.suit ?? "").trim().toLowerCase();
    return val === "joker" || suit === "joker" || val === "2" || val === "two";
}

function getRunCardValue(card) {
    if (!card || card.value === undefined || card.value === null) return undefined;
    if (RUN_VALUE_MAP[card.value] !== undefined) return RUN_VALUE_MAP[card.value];
    const upper = String(card.value).trim().toUpperCase();
    return RUN_VALUE_MAP[upper];
}

function simulateRunAfterReclaim(existingCards, playedCards) {
    if (!existingCards || existingCards.length === 0) return [...(playedCards || [])];

    let firstNwIdx = null;
    let firstNwVal = null;
    let targetSuit = null;

    for (let i = 0; i < existingCards.length; i++) {
        const c = existingCards[i];
        const val = getRunCardValue(c);
        if (!isWildCard(c) && val !== undefined) {
            firstNwIdx = i;
            firstNwVal = val;
            targetSuit = String(c.suit ?? "").trim().toLowerCase();
            break;
        }
    }

    if (firstNwIdx === null || firstNwVal === null) {
        return [...existingCards, ...(playedCards || [])];
    }

    const wildSlotIndexMap = new Map();
    for (let i = 0; i < existingCards.length; i++) {
        if (isWildCard(existingCards[i])) {
            const slotRank = firstNwVal + (firstNwIdx - i);
            wildSlotIndexMap.set(slotRank, i);
        }
    }

    const reclaimedIndices = new Set();
    for (const pCard of (playedCards || [])) {
        const pVal = getRunCardValue(pCard);
        const pSuit = String(pCard.suit ?? "").trim().toLowerCase();
        if (!isWildCard(pCard) && pSuit === targetSuit && pVal !== undefined) {
            if (wildSlotIndexMap.has(pVal)) {
                reclaimedIndices.add(wildSlotIndexMap.get(pVal));
                wildSlotIndexMap.delete(pVal);
            }
        }
    }

    const remainingExisting = existingCards.filter((_, idx) => !reclaimedIndices.has(idx));
    return [...remainingExisting, ...(playedCards || [])];
}

function formatRoundRequirement(roundNum) {
    const { melds: structure } = getStrictRoundContract(roundNum);
    if (!structure || structure.length === 0) {
        return `Round ${roundNum}`;
    }

    const groups = [];
    for (const item of structure) {
        const existing = groups.find(g => g.type === item.type && g.size === item.size);
        if (existing) {
            existing.count += 1;
        } else {
            groups.push({ type: item.type, size: item.size, count: 1 });
        }
    }

    const parts = groups.map(g => {
        const plural = g.count > 1 ? "s" : "";
        return `${g.count} ${g.type}${plural} of ${g.size}`;
    });

    return `Round ${roundNum}: ${parts.join(", ")}`;
}

function startInlineLaydown() {
    isLaydownActive = true;
    assignedHandIndices = {};
    selectedIndices.clear();
    renderGameCurrentState();
}

function cancelInlineLaydown() {
    isLaydownActive = false;
    assignedHandIndices = {};
    selectedIndices.clear();
    renderGameCurrentState();
}

function getStrictRoundContract(roundNum) {
    if (!roundContractStructure || typeof roundContractStructure !== "object") {
        return { error: "Contract structure is not configured." };
    }

    const rawRoundContract = roundContractStructure[roundNum] ?? roundContractStructure[String(roundNum)];
    if (!Array.isArray(rawRoundContract) || rawRoundContract.length === 0) {
        return { error: `No contract defined for Round ${roundNum}.` };
    }

    const parsedMelds = [];
    for (let i = 0; i < rawRoundContract.length; i++) {
        const entry = rawRoundContract[i];
        const validType = entry && (entry.type === "Set" || entry.type === "Run");
        const validSize = entry && Number.isInteger(entry.size) && entry.size > 0;

        if (!validType || !validSize) {
            return {
                error: `Invalid contract format at Round ${roundNum}, item ${i + 1}: expected { type: "Set" | "Run", size: positive integer }.`
            };
        }

        parsedMelds.push({ type: entry.type, size: entry.size });
    }

    return { melds: parsedMelds };
}

function renderInlineSlots() {
    const container = document.getElementById("inline-slots-container");
    container.innerHTML = "";

    const currentRound = window.currentGameRound || (lastKnownState && lastKnownState.current_round) || 1;
    const { melds: structure, error } = getStrictRoundContract(currentRound);

    if (error || !structure) {
        const errBox = document.createElement("div");
        errBox.style.color = "#e74c3c";
        errBox.style.fontWeight = "bold";
        errBox.style.padding = "8px";
        errBox.innerText = error || `Missing contract definition for Round ${currentRound}.`;
        container.appendChild(errBox);
        return;
    }

    const myData = (lastKnownState && lastKnownState.players) ? lastKnownState.players[myName] : {};
    let globalSlotCounter = 0;

    structure.forEach((contractGroupInfo, meldIdx) => {
        const meldSize = contractGroupInfo.size;
        const groupType = contractGroupInfo.type;

        const meldSlotIndices = [];
        for (let i = 0; i < meldSize; i++) {
            meldSlotIndices.push(globalSlotCounter + i);
        }
        globalSlotCounter += meldSize;

        const meldGroup = document.createElement("div");
        meldGroup.style.background = "rgba(255,255,255,0.05)";
        meldGroup.style.border = "1px solid rgba(241, 196, 15, 0.3)";
        meldGroup.style.padding = "10px";
        meldGroup.style.borderRadius = "8px";
        meldGroup.style.display = "flex";
        meldGroup.style.flexDirection = "column";
        meldGroup.style.alignItems = "center";
        meldGroup.style.gap = "6px";
        meldGroup.style.cursor = "pointer";
        meldGroup.title = `Drop or click to place cards into ${groupType} ${meldIdx + 1}`;

        const label = document.createElement("div");
        label.style.fontSize = "12px";
        label.style.color = "#f1c40f";
        label.style.fontWeight = "bold";
        label.innerText = `${groupType} ${meldIdx + 1} (${meldSize} Cards)`;
        meldGroup.appendChild(label);

        const slotsRow = document.createElement("div");
        slotsRow.style.display = "flex";
        slotsRow.style.gap = "6px";

        meldSlotIndices.forEach(slotIdx => {
            const slot = document.createElement("div");
            slot.style.width = "40px";
            slot.style.height = "55px";
            slot.style.border = "2px dashed #aaa";
            slot.style.borderRadius = "6px";
            slot.style.display = "flex";
            slot.style.alignItems = "center";
            slot.style.justifyContent = "center";
            slot.style.background = "rgba(0,0,0,0.3)";
            slot.style.fontSize = "11px";
            slot.style.color = "#aaa";

            const assignedIdx = assignedHandIndices[slotIdx];
            if (assignedIdx !== undefined && myData.hand && myData.hand[assignedIdx]) {
                const c = myData.hand[assignedIdx];
                const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
                const isWild = isWildCard(c);
                const labelVal = c.value === "T" ? "10" : c.value;
                if (isWild) {
                    slot.style.background = "#fff9db";
                    slot.style.color = isRed ? "#d63031" : "#222";
                    slot.style.border = "1px solid #f1c40f";
                } else {
                    slot.style.background = isRed ? "#fff" : "#2f3640";
                    slot.style.color = isRed ? "#e74c3c" : "#f5f6fa";
                    slot.style.border = "1px solid #718093";
                }
                slot.style.flexDirection = "column";
                slot.style.fontWeight = "bold";
                const slotSuit = c.suit === "♡" ? "♥" : (c.suit === "♢" ? "♦" : c.suit);
                slot.innerHTML = isJokerCard(c)
                    ? `<div style="font-size:9px;">JOKER</div>`
                    : `<div style="font-size:9px;">${labelVal}</div><div style="font-size:14px;">${slotSuit}</div>`;

                slot.title = "Click to return this card to your hand";
                slot.onclick = (e) => {
                    e.stopPropagation();
                    delete assignedHandIndices[slotIdx];
                    renderGameCurrentState();
                };
            } else {
                slot.innerText = "+";
            }

            slotsRow.appendChild(slot);
        });

        meldGroup.appendChild(slotsRow);

        meldGroup.ondragover = (e) => {
            if (activeDraggedFromIndex !== null) {
                e.preventDefault();
                meldGroup.style.borderColor = "#2ecc71";
                meldGroup.style.background = "rgba(46, 204, 113, 0.14)";
            }
        };

        meldGroup.ondragleave = (e) => {
            if (!meldGroup.contains(e.relatedTarget)) {
                meldGroup.style.borderColor = "rgba(241, 196, 15, 0.3)";
                meldGroup.style.background = "rgba(255,255,255,0.05)";
            }
        };

        meldGroup.ondrop = (e) => {
            e.preventDefault();
            e.stopPropagation();
            meldGroup.style.borderColor = "rgba(241, 196, 15, 0.3)";
            meldGroup.style.background = "rgba(255,255,255,0.05)";

            if (activeDraggedFromIndex === null || activeDraggedFromIndex === undefined) return;

            let indicesToAssign = selectedIndices.has(activeDraggedFromIndex)
                ? Array.from(selectedIndices).sort((a, b) => a - b)
                : [activeDraggedFromIndex];

            const alreadyAssigned = new Set(Object.values(assignedHandIndices));
            indicesToAssign = indicesToAssign.filter(idx => !alreadyAssigned.has(idx));

            const emptySlots = meldSlotIndices.filter(idx => assignedHandIndices[idx] === undefined);
            const fillCount = Math.min(indicesToAssign.length, emptySlots.length);
            const overflowCount = indicesToAssign.length - fillCount;

            for (let i = 0; i < fillCount; i++) {
                assignedHandIndices[emptySlots[i]] = indicesToAssign[i];
            }

            selectedIndices.clear();
            activeDraggedFromIndex = null;
            activeDraggedCardKey = null;
            renderGameCurrentState();

            if (overflowCount > 0) {
                alert(`${groupType} ${meldIdx + 1} only has ${meldSize} slots (${emptySlots.length} open). ${overflowCount} extra card${overflowCount === 1 ? "" : "s"} stayed in your hand.`);
            }
        };

        meldGroup.onclick = () => {
            if (selectedIndices.size === 0) {
                meldSlotIndices.forEach(idx => delete assignedHandIndices[idx]);
                renderGameCurrentState();
                return;
            }

            const sortedSelectedIndices = Array.from(selectedIndices).sort((a, b) => a - b);
            const emptySlotsInMeld = meldSlotIndices.filter(idx => assignedHandIndices[idx] === undefined);

            const fillCount = Math.min(sortedSelectedIndices.length, emptySlotsInMeld.length);
            const overflowCount = sortedSelectedIndices.length - fillCount;
            for (let i = 0; i < fillCount; i++) {
                assignedHandIndices[emptySlotsInMeld[i]] = sortedSelectedIndices[i];
            }

            selectedIndices.clear();
            renderGameCurrentState();

            if (overflowCount > 0) {
                alert(`${groupType} ${meldIdx + 1} only has ${meldSize} slots (${emptySlotsInMeld.length} open). ${overflowCount} extra card${overflowCount === 1 ? "" : "s"} stayed in your hand.`);
            }
        };

        container.appendChild(meldGroup);
    });
}

async function submitInlineLaydown() {
    if (!lastKnownState || !lastKnownState.players || !lastKnownState.players[myName]) {
        alert("Game state not loaded yet!");
        return;
    }
    const myData = lastKnownState.players[myName];

    const currentRound = window.currentGameRound || lastKnownState.current_round || 1;
    const { melds: structure, error } = getStrictRoundContract(currentRound);
    if (error || !structure) {
        alert(error || `No contract defined for Round ${currentRound}.`);
        return;
    }

    let contractPayload = {};
    let globalSlotIdx = 0;

    for (let i = 0; i < structure.length; i++) {
        let groupInfo = structure[i];
        let groupCards = [];

        for (let j = 0; j < groupInfo.size; j++) {
            let assignedHandIdx = assignedHandIndices[globalSlotIdx];
            if (assignedHandIdx === undefined) {
                alert(`Please fill all slots before submitting your contract!`);
                return;
            }
            let cardObj = myData.hand[assignedHandIdx];
            groupCards.push(cardObj);
            globalSlotIdx++;
        }

        let wild_placements = [];
        if (groupInfo.type === "Run") {
            const chosen = await resolveWildPlacementsForRun(groupCards, `Run ${i + 1}`);
            if (chosen === null) return;
            wild_placements = chosen;
        }

        contractPayload[i] = {
            type: groupInfo.type,
            cards: groupCards,
            wild_placements: wild_placements,
            wild_placement: wild_placements[0] || "high"
        };
    }

    sendAction("SUBMIT_LAYDOWN", { contract: contractPayload });
    selectedIndices.clear();
    clearNewCardHighlights();
}

function startInlineTablePlay() {
    if (selectedIndices.size === 0) {
        alert("Please select one or more cards from your hand first to play on a meld.");
        return;
    }
    isTablePlayActive = true;
    renderGameCurrentState();
}

function cancelTablePlay() {
    isTablePlayActive = false;
    renderGameCurrentState();
}

async function playSelectedOnMeld(targetPlayer, meldIndex) {
    if (selectedIndices.size === 0) return;

    if (!lastKnownState || !lastKnownState.players || !lastKnownState.players[myName]) {
        alert("Game state not loaded yet!");
        return;
    }

    const myData = lastKnownState.players[myName];
    const targetPlayerData = lastKnownState.players[targetPlayer];
    const targetMeld = targetPlayerData && targetPlayerData.table ? targetPlayerData.table[meldIndex] : null;

    const validIndices = Array.from(selectedIndices)
        .filter(idx => Number.isInteger(idx) && idx >= 0 && idx < (myData.hand || []).length);
    const cardsToPlay = validIndices.map(idx => ({
        value: myData.hand[idx].value,
        suit: myData.hand[idx].suit
    }));

    if (cardsToPlay.length === 0) return;

    let wild_placements = [];
    if (targetMeld && targetMeld.type === "Run") {
        const resultingRun = simulateRunAfterReclaim(targetMeld.cards || [], cardsToPlay);
        const chosen = await resolveWildPlacementsForRun(resultingRun, `Adding to ${targetPlayer}'s Run`);
        if (chosen === null) return;
        wild_placements = chosen;
    }

    sendAction("PLAY_ON_TABLE", {
        targetPlayer: targetPlayer,
        meldIndex: meldIndex,
        cards: cardsToPlay,
        wild_placements: wild_placements,
        wild_placement: wild_placements[0] || "high"
    });

    isTablePlayActive = false;
    selectedIndices.clear();
    clearNewCardHighlights();
}

function renderGameCurrentState() {
    if (lastKnownState) renderGame(lastKnownState);
}

const isLocalHost =
    window.location.protocol === "file:" ||
    window.location.hostname === "" ||
    window.location.hostname === "127.0.0.1" ||
    window.location.hostname === "localhost";

const RENDER_WS_BASE = isLocalHost
    ? "ws://127.0.0.1:8000"
    : "wss://shanghai-dtyp.onrender.com";

function resetClientGameState() {
    selectedIndices.clear();
    isSpinningActive = false;
    isLaydownActive = false;
    assignedHandIndices = {};
    lastKnownState = null;
    isTablePlayActive = false;
    animatedRoundKey = null;
    playedRoundCheerKey = null;
    previousHandSnapshot = null;
    newCardCounts = new Map();
    newCardIndices = new Set();
    handGroups = [];
    cardInstanceKeys = [];
    visibleGroupsWithOrigIdx = [];
    activeDraggedCardKey = null;
    activeDraggedFromIndex = null;
    activeDraggedGroupIdx = null;
    draggingHandCardKey = null;
    reorderInsertIndex = null;
    activeDealSeq = null;
    evalEndsAtMs = 0;
    buyEndsAtMs = 0;
    prevDeckCountForAnim = null;
    prevPileTopForAnim = null;
    prevCardCountsForAnim = new Map();
    prevMeldCountsForAnim = new Map();
    prevMeldWildCountsForAnim = new Map();
    prevMeldCardCountsForAnim = new Map();
    prevTurnPlayerForAnim = null;
    prevCountdownKeyForSound = null;
    prevTurnForChime = null;
    window._pregameOrderState = null;
    clearDealSequenceAnimation();
    lastAnimatedDealKey = null;
    dealAnimFinishedAtMs = 0;
    revealedDealSeq = null;

    if (stampClearTimer) {
        clearTimeout(stampClearTimer);
        stampClearTimer = null;
    }
    recentCueTimes.clear();
    document.querySelectorAll(".out-stamp").forEach(el => el.remove());
}

function startNewGameLobby() {
    preserveCardBackOnNextConnect = true;
    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("NEW_GAME");
    }

    const socketToClose = ws;
    ws = null;
    if (socketToClose) {
        setTimeout(() => {
            try {
                socketToClose.onclose = null;
                socketToClose.close(1000, "Starting new game");
            } catch (err) {}
        }, 80);
    }

    myName = "";
    resetClientGameState();

    const setupEl = document.getElementById("setup");
    const gameEl = document.getElementById("game");
    const lobbyEl = document.getElementById("lobby-container");
    const roundEndEl = document.getElementById("round-end-container");
    const activeBoardEl = document.getElementById("active-game-board");
    const inputEl = document.getElementById("username");

    if (roundEndEl) roundEndEl.style.display = "none";
    if (lobbyEl) lobbyEl.style.display = "none";
    if (activeBoardEl) activeBoardEl.style.display = "none";
    if (gameEl) gameEl.style.display = "none";
    if (setupEl) setupEl.style.display = "block";
    if (inputEl) {
        inputEl.value = "";
        inputEl.focus();
    }
}

function connect() {
    getAudioContext();
    syncMuteButtonLabel();

    const inputEl = document.getElementById("username");
    const enteredName = (inputEl ? inputEl.value : "").trim();
    if (!enteredName) return;
    
    const candidateName = enteredName;
    myName = candidateName;
    const roomId = "family";

    const existingPlayerSlug = getSavedCardBackSlug(candidateName);
    if (preserveCardBackOnNextConnect || existingPlayerSlug) {
        const slugToKeep = existingPlayerSlug || getSavedCardBackSlug(candidateName);
        if (slugToKeep) {
            applyCardBackTheme(slugToKeep);
        }
        preserveCardBackOnNextConnect = false;
    } else {
        resetCardBackToFirst();
    }

    const setupEl = document.getElementById("setup");
    const gameEl = document.getElementById("game");
    const lobbyEl = document.getElementById("lobby-container");
    const displayNameEl = document.getElementById("display-name");
    const statusEl = document.getElementById("status-msg");

    if (setupEl) setupEl.style.display = "none";
    if (gameEl) gameEl.style.display = "flex";
    if (lobbyEl) lobbyEl.style.display = "block";
    if (displayNameEl) displayNameEl.textContent = candidateName;
    if (statusEl) {
        statusEl.textContent = "Connecting to table (waking server if idle)...";
    }

    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
    }

    let rejectedByServer = false;
    const wsUrl = `${RENDER_WS_BASE}/ws/${encodeURIComponent(roomId)}/${encodeURIComponent(candidateName)}`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        if (preserveCardBackOnNextConnect) {
            const activeSlug = getSavedCardBackSlug(candidateName);
            if (activeSlug && typeof sendAction === "function") {
                sendAction("SET_CARD_BACK", { cardBack: activeSlug });
            }
            preserveCardBackOnNextConnect = false;
        }

        if (statusEl) {
            const muteLabel = isMuted ? "🔇 Muted" : "🔊 Sound On";
            statusEl.innerHTML = `Connected as <strong style="color:#f1c40f;">${candidateName}</strong> <button id="ingame-mute-toggle-btn" type="button" onclick="toggleMuteAudio()" style="margin-left:10px; padding:3px 10px; font-size:12px; background:rgba(10,32,25,0.85); color:#e8f3ef; border:1px solid rgba(255,255,255,0.25); border-radius:999px; cursor:pointer;">${muteLabel}</button>`;
        }
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            if (data.type === "NEW_LOBBY_READY") {
                return;
            }
            if (data.type === "ERROR") {
                playSoftErrorTap();
                rejectedByServer = true;
                const msg = data.message || "Not a valid Set/Run, try again!";
                isTablePlayActive = false;
                selectedIndices.clear();
                const alreadyInGame = Boolean(
                    lastKnownState &&
                    lastKnownState.status === "PLAYING" &&
                    lastKnownState.players &&
                    lastKnownState.players[candidateName]
                );

                if (!alreadyInGame) {
                    myName = "";
                    if (gameEl) gameEl.style.display = "none";
                    if (lobbyEl) lobbyEl.style.display = "none";
                    if (setupEl) setupEl.style.display = "block";
                    if (inputEl) {
                        inputEl.value = "";
                        inputEl.focus();
                    }
                } else if (lastKnownState) {
                    renderGame(lastKnownState);
                }

                alert(msg);
                return;
            }
            const nextState = data.state || data;
            if (nextState && nextState.players) {
                if (isLaydownActive && nextState.players[myName]?.has_laid_down) {
                    isLaydownActive = false;
                    assignedHandIndices = {};
                    selectedIndices.clear();
                    clearNewCardHighlights();
                }
                updateNewCardHighlights(nextState);
                renderGame(nextState);
            }
        } catch (err) {
            console.error("Failed to parse server message:", err, event.data);
        }
    };

    ws.onclose = (event) => {
        if (rejectedByServer) {
            preserveCardBackOnNextConnect = false;
            if (statusEl) {
                statusEl.textContent = "Name unavailable — enter a different name to join.";
            }
            return;
        }
        preserveCardBackOnNextConnect = true;
        if (statusEl) {
            statusEl.textContent = `Disconnected (code ${event.code}). Refresh or rejoin to reconnect.`;
        }
    };
}

function sendAction(actionType, extraData = {}) {
    getAudioContext();
    if (!ws || ws.readyState !== WebSocket.OPEN) {
        const statusEl = document.getElementById("status-msg");
        if (statusEl) {
            statusEl.textContent = "Not connected yet — wait for connection or rejoin.";
        }
        return;
    }
    const action = {
        actionType: actionType,
        ...extraData
    };
    ws.send(JSON.stringify(action));
}

function discardSelected() {
    if (selectedIndices.size !== 1) {
        alert("Please select exactly ONE card to discard.");
        return;
    }
    const cardIndex = Array.from(selectedIndices)[0];
    sendAction("DISCARD", { cardIndex: cardIndex });
    selectedIndices.clear();
    clearNewCardHighlights();
}

function toggleCardSelection(cardElement, index) {
    if (selectedIndices.has(index)) {
        selectedIndices.delete(index);
        cardElement.classList.remove("selected");
    } else {
        selectedIndices.add(index);
        cardElement.classList.add("selected");
    }
}

function renderRoundEndScreen(state) {
    const lobbyContainer = document.getElementById("lobby-container");
    const activeGameBoard = document.getElementById("active-game-board");
    const roundEndContainer = document.getElementById("round-end-container");
    const listEl = document.getElementById("round-scoreboard-list");
    const readyListEl = document.getElementById("round-ready-status-list");
    const buttonsContainer = document.getElementById("round-end-buttons");
    const ingameMuteBtn = document.getElementById("ingame-mute-toggle-btn");

    if (lobbyContainer) lobbyContainer.style.display = "none";
    if (activeGameBoard) activeGameBoard.style.display = "none";
    if (roundEndContainer) roundEndContainer.style.display = "block";
    if (ingameMuteBtn) ingameMuteBtn.style.display = "none";

    const summary = state.round_summary;
    if (!summary || !listEl) return;

    const roundKey = `${summary.round_number}-${summary.winner}`;
    const titleEl = document.getElementById("round-end-title");
    const subtitleEl = document.getElementById("round-end-subtitle");

    const totalRounds = Math.max(1, Object.keys(roundContractStructure).length);
    const isGameOver = summary.round_number >= totalRounds;

    if (playedRoundCheerKey !== roundKey && shouldTriggerCue(`round-cheer-${roundKey}`, 2000)) {
        playedRoundCheerKey = roundKey;
        playLayDownCheer();
    }

    if (titleEl) titleEl.innerText = isGameOver ? "🏆 Game Over - Final Standings!" : `Round ${summary.round_number} Complete!`;
    if (subtitleEl) subtitleEl.innerText = isGameOver ? "All rounds finished. Check out the final scores!" : `${summary.winner} went out! Tallying scores...`;

    if (readyListEl && state.players) {
        readyListEl.innerHTML = "";
        if (isGameOver) {
            readyListEl.style.display = "none";
        } else {
            readyListEl.style.display = "flex";
            const order = state.player_order && state.player_order.length > 0 ? state.player_order : Object.keys(state.players);
            order.forEach((pName) => {
                const pData = state.players[pName] || {};
                if (pData.is_bot) return;

                const pill = document.createElement("div");
                pill.style.padding = "6px 12px";
                pill.style.borderRadius = "999px";
                pill.style.fontSize = "13px";
                pill.style.fontWeight = "bold";
                pill.style.background = pData.is_ready ? "rgba(46, 204, 113, 0.2)" : "rgba(255, 255, 255, 0.08)";
                pill.style.color = pData.is_ready ? "#2ecc71" : "#bdc3c7";
                pill.style.border = pData.is_ready ? "1px solid #2ecc71" : "1px solid rgba(255,255,255,0.15)";
                const labelName = pName === myName ? `${pName} (You)` : pName;
                pill.innerText = `${labelName}: ${pData.is_ready ? "✓ Ready" : "Waiting..."}`;
                readyListEl.appendChild(pill);
            });
        }
    }

    if (buttonsContainer) {
        buttonsContainer.innerHTML = "";

        const detailedBtn = document.createElement("button");
        detailedBtn.innerText = "See Detailed Scores";
        detailedBtn.style.cssText = "flex:1; padding:14px; font-size:15px; background:#3498db; color:#fff; font-weight:bold; border-radius:6px; cursor:pointer;";
        detailedBtn.onclick = openDetailedScoresModal;
        buttonsContainer.appendChild(detailedBtn);

        if (isGameOver) {
            const newGameBtn = document.createElement("button");
            newGameBtn.innerText = "Start New Game";
            newGameBtn.style.cssText = "flex:1; padding:14px; font-size:15px; background:#e74c3c; color:#fff; font-weight:bold; border-radius:6px; cursor:pointer;";
            newGameBtn.onclick = startNewGameLobby;
            buttonsContainer.appendChild(newGameBtn);
        } else {
            const myPlayer = (state.players && state.players[myName]) ? state.players[myName] : {};
            const amIReady = Boolean(myPlayer.is_ready);

            const readyNextBtn = document.createElement("button");
            readyNextBtn.id = "next-round-btn";
            readyNextBtn.innerText = amIReady ? "Ready ✓ (Click to Cancel)" : `Ready for Round ${summary.round_number + 1}`;
            readyNextBtn.style.cssText = `flex:1; padding:14px; font-size:15px; background:${amIReady ? "#e67e22" : "#2ecc71"}; color:${amIReady ? "#fff" : "#143d30"}; font-weight:bold; border-radius:6px; cursor:pointer;`;
            readyNextBtn.onclick = () => sendAction("NEXT_ROUND", { totalRounds: totalRounds });
            buttonsContainer.appendChild(readyNextBtn);
        }
    }

    if (animatedRoundKey === roundKey) return;
    animatedRoundKey = roundKey;

    listEl.innerHTML = "";
    const rowMap = new Map();

    summary.standings.forEach((entry) => {
        const row = document.createElement("div");
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.padding = "12px 16px";
        row.style.borderRadius = "8px";
        row.style.background = "rgba(255,255,255,0.1)";
        row.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1), background 0.3s ease";

        const leftSide = document.createElement("div");
        leftSide.style.fontWeight = "bold";
        leftSide.style.fontSize = "16px";
        leftSide.innerText = entry.name === myName ? `${entry.name} (You)` : entry.name;

        const rightSide = document.createElement("div");
        rightSide.style.display = "flex";
        rightSide.style.alignItems = "center";
        rightSide.style.gap = "12px";

        const deltaBadge = document.createElement("span");
        deltaBadge.style.fontSize = "14px";
        deltaBadge.style.fontWeight = "bold";
        deltaBadge.style.color = "#f1c40f";
        deltaBadge.style.opacity = "0";
        deltaBadge.style.transition = "opacity 0.35s ease";
        deltaBadge.innerText = entry.went_out ? "OUT" : `+${entry.round_points}`;

        const scoreSpan = document.createElement("span");
        scoreSpan.style.fontSize = "18px";
        scoreSpan.style.fontWeight = "bold";
        scoreSpan.style.minWidth = "70px";
        scoreSpan.style.textAlign = "right";
        scoreSpan.innerText = `${entry.previous_score} pts`;

        rightSide.appendChild(deltaBadge);
        rightSide.appendChild(scoreSpan);
        row.appendChild(leftSide);
        row.appendChild(rightSide);
        listEl.appendChild(row);

        rowMap.set(entry.name, { row, leftSide, deltaBadge, scoreSpan, entry });
    });

    setTimeout(() => {
        summary.standings.forEach((entry) => {
            const item = rowMap.get(entry.name);
            if (!item) return;
            item.deltaBadge.style.opacity = "1";
            item.scoreSpan.innerText = `${entry.new_score} pts`;
            if (entry.went_out) {
                item.row.style.background = "rgba(46, 204, 113, 0.2)";
            }
        });
    }, 850);

    setTimeout(() => {
        const firstRects = new Map();
        rowMap.forEach((item, name) => {
            firstRects.set(name, item.row.getBoundingClientRect().top);
        });

        const sorted = [...summary.standings].sort((a, b) => a.new_score - b.new_score);
        sorted.forEach((entry, idx) => {
            const item = rowMap.get(entry.name);
            if (!item) return;
            const displayName = entry.name === myName ? `${entry.name} (You)` : entry.name;
            item.leftSide.innerText = `#${idx + 1} ${displayName}`;
            listEl.appendChild(item.row);
        });

        rowMap.forEach((item, name) => {
            const lastTop = item.row.getBoundingClientRect().top;
            const deltaY = firstRects.get(name) - lastTop;
            item.row.style.transition = "none";
            item.row.style.transform = `translateY(${deltaY}px)`;

            requestAnimationFrame(() => {
                item.row.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1), background 0.3s ease";
                item.row.style.transform = "translateY(0)";
            });
        });
    }, 1850);
}

function openDetailedScoresModal() {
    const modal = document.getElementById("detailed-scores-modal");
    const container = document.getElementById("crosstable-container");
    if (!modal || !container || !lastKnownState || !lastKnownState.round_summary) return;

    const summary = lastKnownState.round_summary;
    const history = summary.score_history || {};
    const sortedStandings = [...summary.standings].sort((a, b) => a.new_score - b.new_score);
    const numRounds = summary.round_number;

    let html = `<table style="width:100%; border-collapse:collapse; text-align:center; font-size:14px; color:#fff;">
        <thead>
            <tr style="background:#2f3640; border-bottom:2px solid #f1c40f;">
                <th style="padding:10px; text-align:left;">Player</th>`;

    for (let r = 1; r <= numRounds; r++) {
        html += `<th style="padding:10px;">R${r}</th>`;
    }
    html += `<th style="padding:10px; color:#f1c40f;">Total</th></tr></thead><tbody>`;

    sortedStandings.forEach((entry, idx) => {
        const playerHistory = history[entry.name] || [];
        html += `<tr style="border-bottom:1px solid rgba(255,255,255,0.1);">
            <td style="padding:10px; text-align:left; font-weight:bold;">#${idx + 1} ${entry.name}</td>`;

        for (let r = 0; r < numRounds; r++) {
            const pts = playerHistory[r] !== undefined ? playerHistory[r] : "-";
            html += `<td style="padding:10px;">${pts}</td>`;
        }
        html += `<td style="padding:10px; font-weight:bold; color:#2ecc71;">${entry.new_score}</td></tr>`;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
    modal.style.display = "flex";
}

function closeDetailedScores() {
    const modal = document.getElementById("detailed-scores-modal");
    if (modal) modal.style.display = "none";
}

function buildOpponentCardFan(cardCount) {
    const fanEl = document.createElement("div");
    fanEl.className = "opponent-card-fan";

    const safeCount = Math.max(0, Number(cardCount) || 0);
    const visualCount = Math.min(safeCount, 8);
    fanEl.title = `${safeCount} ${safeCount === 1 ? "card" : "cards"} in hand`;

    for (let i = 0; i < visualCount; i++) {
        const miniBack = document.createElement("div");
        miniBack.className = "opponent-mini-back";
        miniBack.style.zIndex = String(i + 1);
        fanEl.appendChild(miniBack);
    }

    return fanEl;
}

window.addEventListener("beforeunload", () => {
    if (typeof ws !== "undefined" && ws && ws.readyState === WebSocket.OPEN) {
        ws.close(1000, "Tab closed");
    }
});
window.addEventListener("resize", () => {
    const handEl = document.getElementById("my-hand");
    if (handEl) fitHandRowToContainer(handEl);
});

function renderGame(state) {
    lastKnownState = state;
    if (
        window._pendingReorderHand &&
        Date.now() < window._pendingReorderUntil &&
        state?.players?.[myName]?.hand &&
        state.players[myName].hand.length === window._pendingReorderHand.length
    ) {
        const serverHand = state.players[myName].hand;
        const pendingHand = window._pendingReorderHand;
        const matches = serverHand.every(
            (c, idx) => c.value === pendingHand[idx].value && c.suit === pendingHand[idx].suit
        );
        if (matches) {
            window._pendingReorderHand = null;
            window._pendingReorderUntil = 0;
        } else {
            state.players[myName].hand = pendingHand.map(c => ({ value: c.value, suit: c.suit }));
        }
    }
    syncMuteButtonLabel();
    const lobbyContainer = document.getElementById("lobby-container");
    const activeGameBoard = document.getElementById("active-game-board");
    const roundEndContainer = document.getElementById("round-end-container");
    if (state.round_contracts && typeof state.round_contracts === "object") {
        roundContractStructure = state.round_contracts;
    }

    window.currentGameRound = state.current_round || 1;
    syncWindowDeadlines(state);

    if (state.status !== "COUNTDOWN" && state.status !== "ROUND_COUNTDOWN") {
        prevCountdownKeyForSound = null;
        if (typeof stopShuffleRiffle === "function") {
            stopShuffleRiffle();
        }
    }

    if (state.eval_window && state.eval_window.open && !isDealSequenceRunning) {
        evalWindowOpenedForDeal = true;
        document.querySelectorAll(".deal-preview-card, .deal-preview-fan").forEach(el => el.remove());
    }

    if (state.status === "WAITING" || state.status === "SPINNING" || state.status === "COUNTDOWN" || state.status === "ROUND_COUNTDOWN") {
        if (roundEndContainer) roundEndContainer.style.display = "none";
        lobbyContainer.style.display = "block";
        activeGameBoard.style.display = "none";
        stopDealMeterSweep();
        dealMeterLocked = false;
        resetDealMeterOutcome();
        playedDealAnimKey = null;
        const meterPanelOnWait = document.getElementById("deal-meter-panel");
        if (meterPanelOnWait) meterPanelOnWait.style.display = "none";
        const noticeOnWait = document.getElementById("dealer-status-notice");
        if (noticeOnWait) noticeOnWait.style.display = "none";

        const lobbyList = document.getElementById("lobby-player-list");

        if (!window._pregameOrderState) {
            window._pregameOrderState = {
                currentOrder: [],
                hasAnimatedTurnOrder: false,
                starterAnnounced: false,
                winnerChimePlayed: false,
                spinStartedAtMs: 0,
                spinEndsAtMs: 0,
                spinTimerId: null,
                rowElements: new Map()
            };
        }
        const pregameAnim = window._pregameOrderState;

        if (state.status === "WAITING") {
            if (pregameAnim.spinTimerId) {
                clearTimeout(pregameAnim.spinTimerId);
                pregameAnim.spinTimerId = null;
            }
            pregameAnim.currentOrder = [];
            pregameAnim.hasAnimatedTurnOrder = false;
            pregameAnim.starterAnnounced = false;
            pregameAnim.winnerChimePlayed = false;
            pregameAnim.spinStartedAtMs = 0;
            pregameAnim.spinEndsAtMs = 0;
            pregameAnim.rowElements.clear();
        }
        const cardBackPicker = document.getElementById("lobby-card-back-picker");
        if (cardBackPicker) cardBackPicker.style.display = "";

        const serverOrder = (state.player_order && state.player_order.length > 0)
            ? state.player_order.filter(n => state.players && state.players[n])
            : Object.keys(state.players || {});

        if (pregameAnim.currentOrder.length === 0 || state.status === "WAITING") {
            pregameAnim.currentOrder = [...serverOrder];
        } else {
            const filtered = pregameAnim.currentOrder.filter(n => serverOrder.includes(n));
            serverOrder.forEach(n => {
                if (!filtered.includes(n)) filtered.push(n);
            });
            pregameAnim.currentOrder = filtered;
        }

        let amIReady = false;
        Object.entries(state.players || {}).forEach(([name, pData]) => {
            if (name === myName && pData && pData.is_ready) {
                amIReady = true;
            }
        });

        function buildLobbyRow(name, idx, showSeatNumbers) {
            const pData = (state.players && state.players[name]) ? state.players[name] : {};
            const isBot = Boolean(pData.is_bot);
            const item = document.createElement("div");
            item.dataset.playerName = name;
            item.style.background = (idx === 0 && showSeatNumbers) ? "rgba(241, 196, 15, 0.16)" : "rgba(255,255,255,0.1)";
            item.style.border = (idx === 0 && showSeatNumbers) ? "1px solid rgba(241, 196, 15, 0.55)" : "1px solid transparent";
            item.style.padding = "10px 15px";
            item.style.borderRadius = "6px";
            item.style.display = "flex";
            item.style.justifyContent = "space-between";
            item.style.alignItems = "center";
            item.style.fontSize = "16px";
            item.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1), background 0.35s ease, border-color 0.35s ease";

            const nameSpan = document.createElement("span");
            const prefix = showSeatNumbers ? `#${idx + 1} ` : "";
            const baseLabel = name === myName ? `${name} (You)` : name;
            nameSpan.innerText = prefix + baseLabel + (isBot ? " 🤖" : "");
            if (idx === 0 && showSeatNumbers) {
                nameSpan.style.color = "#f1c40f";
                nameSpan.style.fontWeight = "bold";
            } else {
                nameSpan.style.color = isBot ? "#d0ece2" : "#fff";
                nameSpan.style.fontWeight = "normal";
            }

            const isReadyNow = Boolean(pData.is_ready) || (state.status && state.status !== "WAITING");
            const statusSpan = document.createElement("span");
            statusSpan.innerText = isReadyNow ? "✓ Ready" : "Waiting...";
            statusSpan.style.color = isReadyNow ? "#2ecc71" : "#e74c3c";
            statusSpan.style.fontWeight = "bold";

            item.appendChild(nameSpan);
            item.appendChild(statusSpan);
            return item;
        }

        function renderLobbyRows(orderList, showSeatNumbers) {
            lobbyList.innerHTML = "";
            pregameAnim.rowElements.clear();

            const isWaitingLobby = state.status === "WAITING";
            const visibleNames = isWaitingLobby
                ? orderList.filter(name => {
                    const pData = state.players && state.players[name];
                    return !(pData && pData.is_bot);
                })
                : [...orderList];

            visibleNames.forEach((name, idx) => {
                const row = buildLobbyRow(name, idx, showSeatNumbers);
                lobbyList.appendChild(row);
                pregameAnim.rowElements.set(name, row);
            });

            if (isWaitingLobby) {
                const explicitTarget = Number(state.target_players);
                const inferredTarget = typeof state.bots_needed === "number"
                    ? visibleNames.length + Number(state.bots_needed)
                    : 4;
                const targetPlayers = Number.isFinite(explicitTarget) && explicitTarget > 0
                    ? explicitTarget
                    : inferredTarget;
                const botsNeeded = Math.max(0, targetPlayers - visibleNames.length);

                if (visibleNames.length < targetPlayers && botsNeeded > 0) {
                    const botSummaryRow = document.createElement("div");
                    botSummaryRow.id = "lobby-bot-summary-row";
                    botSummaryRow.style.padding = "6px 12px";
                    botSummaryRow.style.borderRadius = "6px";
                    botSummaryRow.style.background = "rgba(255, 255, 255, 0.04)";
                    botSummaryRow.style.border = "1px dashed rgba(255, 255, 255, 0.16)";
                    botSummaryRow.style.color = "#95a5a6";
                    botSummaryRow.style.fontSize = "13px";
                    botSummaryRow.style.fontWeight = "600";
                    botSummaryRow.style.textAlign = "center";
                    botSummaryRow.innerText = `+ ${botsNeeded} ${botsNeeded === 1 ? "bot" : "bots"}`;
                    lobbyList.appendChild(botSummaryRow);
                }
            }
        }

        function animateReorderToGameOrder(targetOrder) {
            if (!targetOrder || targetOrder.length === 0 || pregameAnim.hasAnimatedTurnOrder) return;
            pregameAnim.hasAnimatedTurnOrder = true;

            if (pregameAnim.rowElements.size === 0) {
                renderLobbyRows(pregameAnim.currentOrder, false);
            }

            const firstRects = new Map();
            pregameAnim.rowElements.forEach((row, name) => {
                firstRects.set(name, row.getBoundingClientRect().top);
            });

            pregameAnim.currentOrder = [...targetOrder];
            const orderedRows = [];
            targetOrder.forEach((name, idx) => {
                const row = pregameAnim.rowElements.get(name) || buildLobbyRow(name, idx, true);
                const nameSpan = row.firstElementChild;
                const statusSpan = row.lastElementChild;
                if (nameSpan) {
                    const displayName = name === myName ? `${name} (You)` : name;
                    nameSpan.innerText = `#${idx + 1} ${displayName}`;
                    if (idx === 0) {
                        nameSpan.style.color = "#f1c40f";
                        nameSpan.style.fontWeight = "bold";
                    } else {
                        nameSpan.style.color = "#fff";
                        nameSpan.style.fontWeight = "normal";
                    }
                }
                if (statusSpan) {
                    statusSpan.innerText = "✓ Ready";
                    statusSpan.style.color = "#2ecc71";
                }
                row.style.background = idx === 0 ? "rgba(241, 196, 15, 0.16)" : "rgba(255,255,255,0.1)";
                row.style.border = idx === 0 ? "1px solid rgba(241, 196, 15, 0.55)" : "1px solid transparent";
                orderedRows.push(row);
            });

            orderedRows.forEach(row => lobbyList.appendChild(row));

            orderedRows.forEach((row) => {
                const name = row.dataset.playerName;
                const firstTop = firstRects.get(name);
                if (firstTop === undefined) return;
                const lastTop = row.getBoundingClientRect().top;
                const deltaY = firstTop - lastTop;

                row.style.transition = "none";
                row.style.transform = `translateY(${deltaY}px)`;

                requestAnimationFrame(() => {
                    row.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1), background 0.35s ease, border-color 0.35s ease";
                    row.style.transform = "translateY(0)";
                });
            });
        }

        const readyBtn = document.getElementById("ready-btn");
        const countdownDisplay = document.getElementById("countdown-display");
        const wheelContainer = document.getElementById("wheel-container");
        const subtitle = document.getElementById("lobby-subtitle");

        function revealCountdownAfterMove(cdVal) {
            const numericCd = Number(cdVal);
            if (!cdVal && cdVal !== 0) {
                countdownDisplay.style.display = "none";
                return;
            }
            if (numericCd <= 0) {
                countdownDisplay.style.display = "none";
                return;
            }
            if (prevCountdownKeyForSound !== "GAME_START") {
                prevCountdownKeyForSound = "GAME_START";
                const startCdSec = Number(lastKnownState?.timings?.game_start_countdown_seconds) || 1;
                playShuffleRiffle(startCdSec);
            }
            countdownDisplay.style.display = "block";
            countdownDisplay.innerText = `Game starting in ${numericCd} ${numericCd === 1 ? "second" : "seconds"}...`;
        }

        if (state.status === "WAITING") {
            isSpinningActive = false;
            pregameAnim.orderMoveFinished = false;
            if (pregameAnim.countdownRevealTimer) {
                clearTimeout(pregameAnim.countdownRevealTimer);
                pregameAnim.countdownRevealTimer = null;
            }
            wheelContainer.style.display = "none";
            countdownDisplay.style.display = "none";
            readyBtn.style.display = "block";
            subtitle.innerText = "Game will begin when all players are Ready!";
            renderLobbyRows(pregameAnim.currentOrder, false);

            if (amIReady) {
                readyBtn.innerText = "Not Ready (Click to Cancel)";
                readyBtn.style.background = "#e67e22";
            } else {
                readyBtn.innerText = "I'm Ready";
                readyBtn.style.background = "#2ecc71";
            }
        }
        else if (state.status === "SPINNING") {
            readyBtn.style.display = "none";
            wheelContainer.style.display = "block";
            countdownDisplay.style.display = "none";
            const cardBackPicker = document.getElementById("lobby-card-back-picker");
            if (cardBackPicker) cardBackPicker.style.display = "none";
            if (subtitle) {
                subtitle.innerText = "All players ready! Determining turn order...";
            }

            renderLobbyRows(pregameAnim.currentOrder, false);

            const spinningNameEl = document.getElementById("spinning-name");
            const namesPool = (serverOrder && serverOrder.length > 0)
                ? serverOrder
                : Object.keys(state.players || {});
            const fallbackPool = namesPool.length > 0 ? namesPool : [state.selected_starter || "Player 1"];

            const spinDurationSec = Math.max(0.25, Number(state.timings?.spin_duration_seconds) || 1);
            const spinDurationMs = spinDurationSec * 1000;
            const totalTicks = Math.max(6, Math.min(80, Math.round(spinDurationMs / 40)));
            const tickIntervalMs = spinDurationMs / totalTicks;
            const reorderDelayMs = Math.min(250, Math.round(spinDurationMs * 0.25));
            const reorderAnimMs = Math.min(680, Math.max(220, Math.round(spinDurationMs * 0.65)));

            function finishSpinAndRevealStarter() {
                if (pregameAnim.starterAnnounced) return;
                pregameAnim.starterAnnounced = true;
                isSpinningActive = false;
                if (pregameAnim.spinTimerId) {
                    clearTimeout(pregameAnim.spinTimerId);
                    pregameAnim.spinTimerId = null;
                }
                if (!pregameAnim.winnerChimePlayed) {
                    pregameAnim.winnerChimePlayed = true;
                    playWheelWinnerChime();
                }
                if (spinningNameEl) {
                    spinningNameEl.innerText = `🎉 ${state.selected_starter} Goes First! 🎉`;
                }
                //if (subtitle) {
                    //subtitle.innerText = `First Player: ${state.selected_starter}`;
                //}
                if (countdownDisplay) {
                    countdownDisplay.style.display = "none";
                }

                setTimeout(() => {
                    animateReorderToGameOrder(serverOrder);
                    pregameAnim.countdownRevealTimer = setTimeout(() => {
                        pregameAnim.orderMoveFinished = true;
                        if (lastKnownState && lastKnownState.status === "COUNTDOWN") {
                            revealCountdownAfterMove(lastKnownState.countdown);
                        }
                    }, reorderAnimMs);
                }, reorderDelayMs);
            }

            function spinStep() {
                if (pregameAnim.starterAnnounced) return;
                if (state.status !== "SPINNING" && state.status !== "COUNTDOWN") {
                    isSpinningActive = false;
                    return;
                }

                const nowMs = Date.now();
                if (nowMs >= pregameAnim.spinEndsAtMs) {
                    finishSpinAndRevealStarter();
                    return;
                }

                const progress = Math.min(1, (nowMs - pregameAnim.spinStartedAtMs) / spinDurationMs);
                if (spinningNameEl) {
                    spinningNameEl.innerText = fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
                }
                playWheelTick(progress);

                pregameAnim.spinTimerId = setTimeout(spinStep, tickIntervalMs);
            }

            if (!isSpinningActive && !pregameAnim.starterAnnounced) {
                isSpinningActive = true;
                pregameAnim.winnerChimePlayed = false;
                pregameAnim.spinStartedAtMs = Date.now();
                pregameAnim.spinEndsAtMs = pregameAnim.spinStartedAtMs + spinDurationMs;
                if (pregameAnim.spinTimerId) {
                    clearTimeout(pregameAnim.spinTimerId);
                }
                if (spinningNameEl) {
                    spinningNameEl.innerText = fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
                }
                spinStep();
            } else if (!pregameAnim.starterAnnounced && spinningNameEl) {
                spinningNameEl.innerText = fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
            }
        }
        else if (state.status === "COUNTDOWN") {
            wheelContainer.style.display = "block";
            readyBtn.style.display = "none";
            const cardBackPicker = document.getElementById("lobby-card-back-picker");
            if (cardBackPicker) cardBackPicker.style.display = "none";

            const spinningNameEl = document.getElementById("spinning-name");
            const spinStillRunning = pregameAnim.spinEndsAtMs && Date.now() < pregameAnim.spinEndsAtMs && !pregameAnim.starterAnnounced;

            if (!spinStillRunning) {
                isSpinningActive = false;
                pregameAnim.starterAnnounced = true;
                if (!pregameAnim.winnerChimePlayed) {
                    pregameAnim.winnerChimePlayed = true;
                    playWheelWinnerChime();
                }
                //if (subtitle) {
                    //subtitle.innerText = `First Player: ${state.selected_starter}`;
                //}
                if (spinningNameEl && state.selected_starter) {
                    spinningNameEl.innerText = `🎉 ${state.selected_starter} Goes First! 🎉`;
                }
            }

            if (pregameAnim.starterAnnounced) {
                if (!pregameAnim.hasAnimatedTurnOrder) {
                    countdownDisplay.style.display = "none";
                    animateReorderToGameOrder(serverOrder);
                    if (!pregameAnim.countdownRevealTimer) {
                        pregameAnim.countdownRevealTimer = setTimeout(() => {
                            pregameAnim.orderMoveFinished = true;
                            revealCountdownAfterMove(state.countdown);
                        }, 680);
                    }
                } else if (pregameAnim.orderMoveFinished) {
                    revealCountdownAfterMove(state.countdown);
                } else {
                    countdownDisplay.style.display = "none";
                }
            } else {
                countdownDisplay.style.display = "none";
            }
        }
        else if (state.status === "ROUND_COUNTDOWN") {
            const nextRoundNum = state.current_round
                ? Number(state.current_round)
                : ((state.round_summary && state.round_summary.round_number)
                    ? state.round_summary.round_number + 1
                    : 1);

            const roundCountdownKey = `ROUND_${nextRoundNum}`;
            if (prevCountdownKeyForSound !== roundCountdownKey) {
                prevCountdownKeyForSound = roundCountdownKey;
                const nextRoundCdSec = Number(state.timings?.next_round_countdown_seconds) || 3;
                playShuffleRiffle(nextRoundCdSec);
            }
            const cardBackPicker = document.getElementById("lobby-card-back-picker");
            if (cardBackPicker) cardBackPicker.style.display = "none";
            isSpinningActive = false;
            wheelContainer.style.display = "none";
            readyBtn.style.display = "none";
            countdownDisplay.style.display = "block";
            const cdVal = state.countdown ?? state.remaining_seconds ?? "";
            countdownDisplay.innerText = cdVal !== "" ? `Round ${nextRoundNum} starting in ${cdVal}...` : `Round ${nextRoundNum} starting soon...`;
            subtitle.innerText = "Get ready for the next round!";

            const baseOrder = (serverOrder && serverOrder.length > 0)
                ? [...serverOrder]
                : [...(pregameAnim.currentOrder || [])];

            const nextRoundOrder = baseOrder.length > 1
                ? [...baseOrder.slice(1), baseOrder[0]]
                : [...baseOrder];
            pregameAnim.currentOrder = [...nextRoundOrder];
            renderLobbyRows(nextRoundOrder, true);


            if (roundEndContainer) roundEndContainer.style.display = "none";
            lobbyContainer.style.display = "block";
            activeGameBoard.style.display = "none";
            return;
        }
        return;
    }

    if (state.status === "ROUND_END") {
        renderRoundEndScreen(state);
        return;
    }

    const isRoundOutPause = state.status === "ROUND_OUT_PAUSE";
    const roundWinner = isRoundOutPause
        ? (state.round_winner || (state.round_summary && state.round_summary.winner) || null)
        : null;

    if (roundEndContainer) roundEndContainer.style.display = "none";
    lobbyContainer.style.display = "none";
    activeGameBoard.style.display = "flex";

    const myData = (state.players && state.players[myName]) ? state.players[myName] : {};
    const isMyTurn = (state.current_turn === myName);

    const dealMeterPanel = document.getElementById("deal-meter-panel");
    const dealMeterStopBtn = document.getElementById("deal-meter-stop-btn");
    const dealTargetLabel = document.getElementById("deal-meter-target-label");
    const dealHintEl = document.getElementById("deal-meter-hint");

    const dealMinigame = state.deal_minigame || {};
    const isMinigameActive = Boolean(state.status === "MINIGAME" || dealMinigame.active);
    const isDealingPhase = Boolean(state.status === "DEALING" || dealMinigame.dealing);
    const isRoundEndingOrOut = state.status === "ROUND_END" || isRoundOutPause;
    const isPreDeal = (isMinigameActive || isDealingPhase) && !isRoundEndingOrOut;

    const isDealer = state.dealer === myName;
    const dealerName = state.dealer || "Dealer";
    const playerCount = Math.max(1, Object.keys(state.players || {}).length);
    const cardsPerPlayer = resolveCardsPerPlayer(state);
    const totalTargetCards = Number(dealMinigame.target_cards) || (cardsPerPlayer * playerCount);
    const totalDeckCards = Number(dealMinigame.total_deck_cards) || Math.max(totalTargetCards + 10, 108);

    const cleanDealEvt = dealMinigame.clean_deal_event;
    if (cleanDealEvt && cleanDealEvt.seq && window.__lastCleanDealSeq !== cleanDealEvt.seq) {
        window.__lastCleanDealSeq = cleanDealEvt.seq;
        if (typeof triggerCleanDealBroadcastVisual === "function") {
            triggerCleanDealBroadcastVisual(cleanDealEvt);
        }
    }

    const currentDealSeq = state.deal_seq ?? dealMinigame.seq ?? 0;
    if (
        dealtSeqForEvalTracking !== currentDealSeq ||
        state.status === "WAITING" ||
        state.status === "DEALING" ||
        state.status === "MINIGAME" ||
        state.status === "ROUND_END"
    ) {
        dealtSeqForEvalTracking = currentDealSeq;
        evalWindowOpenedForDeal = false;
    }

    if (state.eval_window && state.eval_window.open) {
        evalWindowOpenedForDeal = true;
    }

    const isDealingStatus = state.status === "DEALING";
    const isMinigameStatus = state.status === "MINIGAME";
    const hasRealCards = Boolean(
        state.pile_top ||
        Object.values(state.players || {}).some((p) => (p.card_count || 0) > 0)
    );

    if (state.status === "PLAYING" && hasRealCards && !isDealingStatus && !isMinigameStatus && evalWindowOpenedForDeal && !isDealSequenceRunning) {
        dealAnimFinishedAtMs = 0;
        if (activeDealSequenceTimer) {
            clearTimeout(activeDealSequenceTimer);
            activeDealSequenceTimer = null;
        }
        document
            .querySelectorAll(".deal-preview-card, .deal-preview-fan")
            .forEach((el) => el.remove());
    }

    const roundTitleEl = document.getElementById("round-title");
    const fullReqText = getStrictRoundContract(window.currentGameRound).melds
        ? formatRoundRequirement(window.currentGameRound)
        : (state.round_requirement || `Round ${window.currentGameRound}`);
    const colonIdx = fullReqText.indexOf(":");
    const headingText = colonIdx !== -1 ? fullReqText.slice(0, colonIdx).trim() : `ROUND ${window.currentGameRound}`;
    const contractText = colonIdx !== -1 ? fullReqText.slice(colonIdx + 1).trim() : fullReqText;
    roundTitleEl.innerHTML = `
        <div class="round-heading">${headingText}</div>
        ${contractText ? `<div class="round-contract">${contractText}</div>` : ""}
    `;

    let dealingNoticeEl = document.getElementById("dealer-status-notice");
    if (!dealingNoticeEl) {
        dealingNoticeEl = document.createElement("div");
        dealingNoticeEl.id = "dealer-status-notice";
        dealingNoticeEl.style.textAlign = "center";
        dealingNoticeEl.style.fontWeight = "700";
        dealingNoticeEl.style.fontSize = "1.05rem";
        dealingNoticeEl.style.margin = "12px auto";
        dealingNoticeEl.style.padding = "8px 16px";
        dealingNoticeEl.style.borderRadius = "8px";
        dealingNoticeEl.style.background = "rgba(15, 23, 42, 0.72)";
        dealingNoticeEl.style.color = "#f8fafc";
        if (dealMeterPanel && dealMeterPanel.parentNode) {
            dealMeterPanel.parentNode.insertBefore(dealingNoticeEl, dealMeterPanel);
        } else {
            activeGameBoard.insertBefore(dealingNoticeEl, activeGameBoard.firstChild);
        }
    }
    dealingNoticeEl.textContent = `${dealerName} is dealing...`;
    dealingNoticeEl.style.display = (isMinigameActive && !isDealer) || isDealingPhase ? "block" : "none";

    if (dealMeterPanel) {
        if (isMinigameActive && isDealer) {
            dealMeterPanel.style.display = "flex";
            if (dealTargetLabel) dealTargetLabel.innerText = `Target: ${totalTargetCards}`;
            if (dealHintEl) dealHintEl.style.display = "none";
            const liveReadoutEl = document.getElementById("deal-meter-live-readout");
            if (liveReadoutEl) liveReadoutEl.style.display = "none";
            if (dealMeterStopBtn) {
                dealMeterStopBtn.innerText = "Deal!";
                dealMeterStopBtn.disabled = dealMeterLocked;
                dealMeterStopBtn.onclick = lockDealMeterNow;
            }
            if (dealMeterRafId === null && !dealMeterLocked) {
                startDealMeterSweep(totalTargetCards, totalDeckCards, true);
            }
        } else {
            dealMeterPanel.style.display = "none";
            stopDealMeterSweep();
            if (!isPreDeal) {
                dealMeterLocked = false;
            }
            if (dealMeterStopBtn) {
                dealMeterStopBtn.onclick = null;
            }
        }
    }

    const evalWindow = state.eval_window || { open: false, remaining_seconds: 0 };
    const buyWindow = state.buy_window || { open: false, remaining_seconds: 0, interested: [] };
    const interestedList = buyWindow.interested || [];

    const awaitingEvalOpen =
        !isPreDeal &&
        !hasRealCards &&
        !evalWindow.open &&
        !evalWindowOpenedForDeal;
    const isDealVisualPhase = isDealSequenceRunning || awaitingEvalOpen;
    const dealSeqForRender = state.deal_seq ?? dealMinigame.seq ?? 0;
    const isHandStillDealing =
        state.status === "PLAYING" &&
        !isPreDeal &&
        !isDealingStatus &&
        !isMinigameStatus &&
        hasRealCards &&
        (isDealSequenceRunning || revealedDealSeq !== dealSeqForRender);

    const turnBanner = document.getElementById("turn-banner");
    const deckCardEl = document.querySelector("#active-game-board .card.deck-back");
    const deckPileWrapper = deckCardEl ? (deckCardEl.closest(".deck-pile, .pile-slot, .deck-container") || deckCardEl.parentElement) : null;
    const discardContainer = document.getElementById("discard-pile");
    const handContainer = document.getElementById("my-hand");

    if (isPreDeal) {
        if (turnBanner) turnBanner.style.display = "none";
        if (deckPileWrapper && deckPileWrapper !== activeGameBoard) {
            deckPileWrapper.style.display = "none";
        } else if (deckCardEl) {
            deckCardEl.style.display = "none";
        }
        if (discardContainer) discardContainer.style.display = "none";
        if (handContainer) {
            if (isDealSequenceRunning || awaitingEvalOpen || state.status === "DEALING" || state.status === "MINIGAME") {
                handContainer.classList.add("deal-hidden");
            } else {
                handContainer.classList.remove("deal-hidden");
            }
        }
    } else {
        if (turnBanner) turnBanner.style.display = "";
        if (deckPileWrapper && deckPileWrapper !== activeGameBoard) {
            deckPileWrapper.style.display = "";
        } else if (deckCardEl) {
            deckCardEl.style.display = "";
        }
        if (discardContainer) discardContainer.style.display = "";
        if (handContainer) {
            handContainer.classList.remove("deal-hidden");
        }
    }

    const deckCountEl = document.getElementById("deck-count");
    if (deckCountEl) deckCountEl.innerText = state.deck_count;

    const isEvalActive = !isPreDeal && !isDealVisualPhase && !isRoundOutPause && Boolean(evalWindow.open) && evalEndsAtMs > Date.now();
    const isBuyActive = !isPreDeal && !isDealVisualPhase && !isRoundOutPause && Boolean(buyWindow.open) && buyEndsAtMs > Date.now();

    if (turnBanner && !isPreDeal) {
        if (isRoundOutPause && roundWinner) {
            turnBanner.className = "turn-banner";
            turnBanner.innerText = `🏁 ${roundWinner} WENT OUT!`;
        } else if (isDealVisualPhase) {
            turnBanner.className = "turn-banner waiting-turn";
            turnBanner.innerText = `Dealing Cards...`;
        } else if (isEvalActive) {
            turnBanner.className = "window-countdown-pill eval-mode";
            turnBanner.innerText = `⏱ Evaluating Hands: ${formatCountdownSeconds(evalEndsAtMs)}s`;
        } else {
            turnBanner.className = state.current_turn === myName ? "turn-banner" : "turn-banner waiting-turn";
            turnBanner.innerText = state.current_turn === myName ? "YOUR TURN!" : `${state.current_turn}'s Turn`;
        }
    }

    if (deckCardEl && !isPreDeal) {
        if (isRoundOutPause || isDealVisualPhase || evalWindow.open) {
            deckCardEl.style.opacity = "0.45";
            deckCardEl.style.cursor = "not-allowed";
            deckCardEl.title = isRoundOutPause ? "Round ended" : (isDealVisualPhase ? "Dealing cards..." : `Evaluating hands (${evalWindow.remaining_seconds}s)`);
            deckCardEl.onclick = null;
        } else if (buyWindow.open) {
            deckCardEl.style.opacity = "0.45";
            deckCardEl.style.cursor = "not-allowed";
            deckCardEl.title = `Buy window open (${buyWindow.remaining_seconds}s)`;
            deckCardEl.onclick = null;
        } else {
            deckCardEl.style.opacity = "1";
            deckCardEl.style.cursor = "pointer";
            deckCardEl.title = "Draw from deck";
            deckCardEl.onclick = () => sendAction("DRAW_FROM_DECK");
        }
    }

    if (!isPreDeal && state.status === "PLAYING") {
        const dealCompletionKey = `round-${window.currentGameRound}-seq-${state.deal_seq ?? dealMinigame.seq ?? 0}-${state.dealer ?? ""}`;
        if (lastAnimatedDealKey !== dealCompletionKey) {
            lastAnimatedDealKey = dealCompletionKey;
            evalWindowOpenedForDeal = Boolean(evalWindow.open);
            const dealQueue = buildDealQueue(state, cardsPerPlayer);
            requestAnimationFrame(() => {
                runOneByOneDealAnimation(state, dealQueue, cardsPerPlayer);
            });
        }
    }

    function buildMeldCardElement(ownerName, meldObj, meldIdx) {
        const meldGroup = document.createElement("div");
        meldGroup.className = "meld-group";
        meldGroup.dataset.meldOwner = ownerName;
        meldGroup.dataset.meldIndex = String(meldIdx);

        const myPlayerObj = (state.players && state.players[myName]) ? state.players[myName] : {};
        const canPlayOnTableNow = (
            state.status === "PLAYING" &&
            !isDealVisualPhase &&
            state.current_turn === myName &&
            myPlayerObj.has_drawn &&
            myPlayerObj.has_laid_down
        );

        if (isTablePlayActive && !isRoundOutPause && !isDealVisualPhase) {
            meldGroup.style.outline = "2px dashed #2ecc71";
            meldGroup.style.outlineOffset = "4px";
            meldGroup.style.borderRadius = "8px";
            meldGroup.style.cursor = "pointer";
            meldGroup.title = `Click to play selected cards onto ${ownerName}'s ${meldObj.type} ${meldIdx + 1}`;
            meldGroup.onclick = () => playSelectedOnMeld(ownerName, meldIdx);
        }

        if (canPlayOnTableNow) {
            meldGroup.ondragover = (e) => {
                if (activeDraggedFromIndex !== null) {
                    e.preventDefault();
                    meldGroup.style.outline = "2px dashed #2ecc71";
                    meldGroup.style.outlineOffset = "4px";
                    meldGroup.style.borderRadius = "8px";
                    meldGroup.style.background = "rgba(46, 204, 113, 0.14)";
                }
            };
            meldGroup.ondragleave = (e) => {
                if (!meldGroup.contains(e.relatedTarget)) {
                    meldGroup.style.outline = isTablePlayActive ? "2px dashed #2ecc71" : "none";
                    meldGroup.style.background = "transparent";
                }
            };
            meldGroup.ondrop = async (e) => {
                e.preventDefault();
                e.stopPropagation();
                meldGroup.style.outline = "none";
                meldGroup.style.background = "transparent";

                if (activeDraggedFromIndex === null || activeDraggedFromIndex === undefined) return;

                if (!selectedIndices.has(activeDraggedFromIndex)) {
                    selectedIndices.clear();
                    selectedIndices.add(activeDraggedFromIndex);
                }
                activeDraggedFromIndex = null;
                activeDraggedCardKey = null;

                await playSelectedOnMeld(ownerName, meldIdx);
            };
        }

        const titleEl = document.createElement("div");
        titleEl.className = "meld-label";
        titleEl.innerText = `${ownerName === myName ? "Your" : ownerName + "'s"} ${meldObj.type} ${meldIdx + 1}`;
        meldGroup.appendChild(titleEl);

        const cardsRow = document.createElement("div");
        cardsRow.className = "meld-cards-fan";

        if (meldObj.cards) {
            meldObj.cards.forEach(c => {
                const miniCard = document.createElement("div");
                const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
                const isWild = isWildCard(c);
                miniCard.className = `playing-card meld-size ${isRed ? "red" : ""} ${isWild ? "wild" : ""} ${isJokerCard(c) ? "joker-card" : ""}`;
                miniCard.innerHTML = buildPlayingCardInnerHTML(c, false);
                cardsRow.appendChild(miniCard);
            });
        }

        meldGroup.appendChild(cardsRow);
        return meldGroup;
    }

    const seatIds = [
        "seat-top-left",
        "seat-top-center",
        "seat-top-right",
        "seat-mid-left",
        "seat-mid-right",
        "seat-bot-left",
        "seat-bot-right"
    ];
    seatIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = "";
    });

    const orderedPlayers = (state.player_order && state.player_order.length > 0)
        ? state.player_order.filter(n => state.players && state.players[n])
        : Object.keys(state.players || {});

    const myIdx = orderedPlayers.indexOf(myName);
    let clockwiseOpponents = [];
    if (myIdx !== -1) {
        for (let step = 1; step < orderedPlayers.length; step++) {
            clockwiseOpponents.push(orderedPlayers[(myIdx + step) % orderedPlayers.length]);
        }
    } else {
        clockwiseOpponents = orderedPlayers.filter(n => n !== myName);
    }

    function getSeatPlan(count) {
        if (count === 1) return ["seat-top-center"];
        if (count === 2) return ["seat-mid-left", "seat-mid-right"];
        if (count === 3) return ["seat-mid-left", "seat-top-center", "seat-mid-right"];
        if (count === 4) return ["seat-bot-left", "seat-top-left", "seat-top-right", "seat-bot-right"];
        if (count === 5) return ["seat-bot-left", "seat-top-left", "seat-top-center", "seat-top-right", "seat-bot-right"];
        return ["seat-bot-left", "seat-mid-left", "seat-top-left", "seat-top-center", "seat-top-right", "seat-mid-right", "seat-bot-right"];
    }

    const seatPlan = getSeatPlan(clockwiseOpponents.length);

    clockwiseOpponents.forEach((name, idx) => {
        const pData = state.players[name] || {};
        const buysLeft = pData.buys_remaining ?? 3;
        const wantsBuy = !isPreDeal && !isDealVisualPhase && buyWindow.open && interestedList.includes(name);
        const isTakeoverBot = Boolean(pData.is_disconnected);
        const isBotSeat = Boolean(pData.is_bot);
        const isTheirTurn = !isPreDeal && !isDealVisualPhase && state.current_turn === name;
        const initial = name.charAt(0).toUpperCase();
        const visibleOppCardCount = isPreDeal
            ? 0
            : (isDealVisualPhase ? (liveDealtCountsByPlayer.get(name) ?? 0) : (pData.card_count ?? 0));

        const pod = document.createElement("div");
        pod.className = `opponent-pod ${isTheirTurn && !isRoundOutPause ? 'active-turn' : ''}`;
        pod.dataset.playerName = name;

        if (!isPreDeal) {
            pod.appendChild(buildOpponentCardFan(visibleOppCardCount));
        }

        const botBadgeTitle = isTakeoverBot
            ? "Disconnected — bot playing this seat"
            : "Bot player";
        const botBadgeHtml = isBotSeat
            ? `<span class="buy-flag" style="background:rgba(52,152,219,0.22); color:#74b9ff; border-color:#3498db;" title="${botBadgeTitle}">🤖 Bot</span>`
            : "";

        const pill = document.createElement("div");
        pill.className = "player-pill";
        pill.innerHTML = `
            <span class="seat-initial">${initial}</span>
            <div class="player-pill-text">
                <div class="player-pill-name-row">
                    <span>${name}</span>
                    ${botBadgeHtml}
                    ${wantsBuy ? `<span class="buy-flag">🚩 Buy</span>` : ""}
                </div>
                <div class="player-pill-meta">${visibleOppCardCount} cards · Buys: ${buysLeft}</div>
            </div>
        `;
        pod.appendChild(pill);

        if (!isPreDeal && !isDealVisualPhase && pData.table && pData.table.length > 0) {
            const oppMeldsWrap = document.createElement("div");
            oppMeldsWrap.className = "opponent-melds-list";
            pData.table.forEach((meldObj, meldIdx) => {
                oppMeldsWrap.appendChild(buildMeldCardElement(name, meldObj, meldIdx));
            });
            pod.appendChild(oppMeldsWrap);
        }

        const targetSeatId = seatPlan[idx % seatPlan.length];
        const seatEl = document.getElementById(targetSeatId);
        if (seatEl) {
            seatEl.appendChild(pod);
        }
    });

    if (discardContainer && !isPreDeal) {
        if (state.pile_top) {
            const c = state.pile_top;
            const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
            const isWild = isWildCard(c);
            const jokerClass = isJokerCard(c) ? "joker-card" : "";
            const inner = buildPlayingCardInnerHTML(c, false);
            if (isRoundOutPause || isDealVisualPhase || evalWindow.open) {
                discardContainer.innerHTML = `
                    <div class="playing-card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''} ${jokerClass}" style="opacity:0.65; cursor:not-allowed;" title="${isRoundOutPause ? "Round ended" : (isDealVisualPhase ? "Dealing cards..." : `Evaluating hands (${evalWindow.remaining_seconds}s)`)}">
                        ${inner}
                    </div>
                `;
            } else {
                discardContainer.innerHTML = `
                    <div class="playing-card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''} ${jokerClass}" onclick="sendAction('DRAW_FROM_PILE')" title="Click to pick up discard">
                        ${inner}
                    </div>
                `;
            }
        } else {
            discardContainer.innerHTML = `<div class="card empty-slot">Empty</div>`;
        }

        const isMyTurnToDraw =
            state.status === "PLAYING" &&
            !isDealVisualPhase &&
            !isRoundOutPause &&
            isMyTurn &&
            Boolean(myData && !myData.has_drawn);

        const isDiscardLocked = Boolean(state.discard_blocked && isMyTurnToDraw);
        discardContainer.classList.toggle("discard-locked", isDiscardLocked);
        if (isDiscardLocked) {
            discardContainer.classList.remove("discard-drop-hover");
            const lockedCardEl = discardContainer.querySelector(".playing-card");
            if (lockedCardEl) {
                lockedCardEl.onclick = null;
                lockedCardEl.title = "Discard pile locked this turn after a buy — draw from the deck";
            }
        }

        const canDiscardNow = (
            state.status === "PLAYING" &&
            !isDealVisualPhase &&
            !isRoundOutPause &&
            isMyTurn &&
            Boolean(myData.has_drawn)
        );

        if (canDiscardNow) {
            discardContainer.ondragover = (e) => {
                if (activeDraggedFromIndex !== null) {
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                    discardContainer.classList.add("discard-drop-hover");
                }
            };
            discardContainer.ondragleave = (e) => {
                if (!discardContainer.contains(e.relatedTarget)) {
                    discardContainer.classList.remove("discard-drop-hover");
                }
            };
            discardContainer.ondrop = (e) => {
                e.preventDefault();
                e.stopPropagation();
                discardContainer.classList.remove("discard-drop-hover");

                let dropIdx = activeDraggedFromIndex;
                if ((dropIdx === null || dropIdx === undefined) && e.dataTransfer) {
                    const raw = e.dataTransfer.getData("text/plain");
                    if (raw && !raw.startsWith("group:")) {
                        dropIdx = parseInt(raw, 10);
                    }
                }

                activeDraggedFromIndex = null;
                activeDraggedCardKey = null;

                if (selectedIndices.size > 1) {
                    alert("You can only have one card selected when discarding.");
                    return;
                }

                if (Number.isInteger(dropIdx) && dropIdx >= 0 && dropIdx < (myData.hand || []).length) {
                    sendAction("DISCARD", { cardIndex: dropIdx });
                    selectedIndices.clear();
                    isTablePlayActive = false;
                    clearNewCardHighlights();
                }
            };
        } else {
            discardContainer.ondragover = null;
            discardContainer.ondragleave = null;
            discardContainer.ondrop = null;
            discardContainer.classList.remove("discard-drop-hover");
        }
    }

    const controlsContainer = document.getElementById("player-controls-container");
    controlsContainer.innerHTML = "";
    controlsContainer.style.gap = "10px";
    controlsContainer.style.flexWrap = "wrap";

    const myBuysRemaining = myData.buys_remaining ?? 3;
    const amIInterested = interestedList.includes(myName);

    const muteLabel = isMuted ? "🔇 Muted" : "🔊 Sound On";
    const muteOpacity = isMuted ? "0.75" : "1";
    const inlineMuteBtnHtml = `<button id="ingame-mute-toggle-btn" type="button" onclick="toggleMuteAudio()" style="margin-left:10px; padding:3px 10px; font-size:12px; background:rgba(10,32,25,0.85); color:#e8f3ef; border:1px solid rgba(255,255,255,0.25); border-radius:999px; cursor:pointer; opacity:${muteOpacity}; vertical-align:middle;">${muteLabel}</button>`;

    const statusMsgEl = document.getElementById("status-msg");
    if (statusMsgEl) {
        statusMsgEl.innerHTML = `Connected as <strong style="color:#f1c40f;">${myName}</strong> | Buys Left: <strong style="color:#2ecc71;">${myBuysRemaining}</strong>${(!isPreDeal && !isDealVisualPhase && buyWindow.open && amIInterested) ? ` <span class="buy-flag">🚩 Wants to Buy</span>` : ""}${inlineMuteBtnHtml}`;
    }

    if (isHandStillDealing) {
        const inlineContainer = document.getElementById("inline-laydown-container");
        const meldsBoard = document.getElementById("melds-board");
        const myMeldsBoard = document.getElementById("my-melds-board");
        if (inlineContainer) inlineContainer.style.display = "none";
        if (meldsBoard) meldsBoard.style.display = "none";
        if (myMeldsBoard) myMeldsBoard.style.display = "none";

        if (handContainer) {
            syncDealCardBacks(myName, liveDealtCountsByPlayer.get(myName) ?? 0, cardsPerPlayer);
        }
        return;
    }

    if (isPreDeal || isDealVisualPhase) {
        const inlineContainer = document.getElementById("inline-laydown-container");
        const meldsBoard = document.getElementById("melds-board");
        const myMeldsBoard = document.getElementById("my-melds-board");
        if (inlineContainer) inlineContainer.style.display = "none";
        if (meldsBoard) meldsBoard.style.display = "none";
        if (myMeldsBoard) myMeldsBoard.style.display = "none";

        if (isDealVisualPhase && handContainer) {
            syncDealCardBacks(myName, liveDealtCountsByPlayer.get(myName) ?? 0, cardsPerPlayer);
        }
        return;
    }

    if (isRoundOutPause && roundWinner) {
        const outNoticeEl = document.createElement("div");
        outNoticeEl.style.background = "rgba(231, 76, 60, 0.2)";
        outNoticeEl.style.border = "1px solid #e74c3c";
        outNoticeEl.style.padding = "8px 16px";
        outNoticeEl.style.borderRadius = "6px";
        outNoticeEl.style.color = "#ff7675";
        outNoticeEl.style.fontWeight = "bold";
        outNoticeEl.style.fontSize = "14px";
        outNoticeEl.innerText = `${roundWinner} went out! Opening scoreboard shortly...`;
        controlsContainer.appendChild(outNoticeEl);
    } else if (isEvalActive) {
        const evalInfoEl = document.createElement("div");
        evalInfoEl.className = "window-countdown-pill eval-mode";
        evalInfoEl.innerText = `Pre-Round Evaluation in progress — Buy window opens next`;
        controlsContainer.appendChild(evalInfoEl);
    } else if (isBuyActive) {
        const buyInfoEl = document.createElement("div");
        buyInfoEl.className = "window-countdown-pill buy-mode";
        const labelPrefix = isMyTurn
            ? "Buy Window (Grab discard or wait):"
            : "Buy Window (Flag interest to buy):";
        buyInfoEl.innerHTML = `<span>${labelPrefix}</span> <span id="buy-countdown-timer">${formatCountdownSeconds(buyEndsAtMs)}s</span>`;
        controlsContainer.appendChild(buyInfoEl);

        const buyBtn = document.createElement("button");
        if (myBuysRemaining <= 0) {
            buyBtn.innerText = "No Buys Remaining";
            buyBtn.disabled = true;
            buyBtn.classList.add("buy-btn-disabled");
        } else {
            buyBtn.innerText = amIInterested ? "🚩 Interested! (Click to Unflag)" : "🚩 Interested in Buying";
            buyBtn.style.background = amIInterested ? "#e67e22" : "#f1c40f";
            buyBtn.style.color = amIInterested ? "#fff" : "#143d30";
            buyBtn.onclick = () => sendAction("TOGGLE_BUY_INTEREST");
        }
        controlsContainer.appendChild(buyBtn);
    } else if (isMyTurn) {
        if (!myData.has_drawn) {
            if (!evalWindow.open && !buyWindow.open) {
                const promptEl = document.createElement("div");
                promptEl.style.background = "rgba(241, 196, 15, 0.2)";
                promptEl.style.border = "1px dashed #f1c40f";
                promptEl.style.padding = "8px 16px";
                promptEl.style.borderRadius = "6px";
                promptEl.style.color = "#f1c40f";
                promptEl.style.fontWeight = "bold";
                promptEl.style.fontSize = "15px";
                promptEl.innerText = "👉 Draw a Card from the Deck or Pickup the Discard Pile";
                controlsContainer.appendChild(promptEl);
            }
        } else {
            const actionBtn = document.createElement("button");

            if (!myData.has_laid_down) {
                actionBtn.innerText = "Lay Down Contract";
                actionBtn.onclick = startInlineLaydown;
            } else {
                if (!isTablePlayActive) {
                    actionBtn.innerText = "Play on Table";
                    actionBtn.onclick = startInlineTablePlay;
                } else {
                    actionBtn.innerText = "Cancel Table Play";
                    actionBtn.style.background = "#7f8c8d";
                    actionBtn.onclick = cancelTablePlay;
                }
            }
            actionBtn.style.marginRight = "10px";

            const discardBtn = document.createElement("button");
            discardBtn.innerText = "Discard Selected";
            discardBtn.style.background = "#e74c3c";
            discardBtn.onclick = discardSelected;

            controlsContainer.appendChild(actionBtn);
            controlsContainer.appendChild(discardBtn);
        }
    } else if (!evalWindow.open && !buyWindow.open) {
        const activePlayerName = state.current_turn;
        const activePlayerData = state.players[activePlayerName] || {};

        let statusText = `${activePlayerName} is thinking...`;
        if (!activePlayerData.has_drawn) {
            statusText = `${activePlayerName} is drawing a card...`;
        } else {
            statusText = `${activePlayerName} is deciding their move / laying down...`;
        }

        const waitingEl = document.createElement("div");
        waitingEl.style.color = "#aaa";
        waitingEl.style.fontStyle = "italic";
        waitingEl.style.fontSize = "14px";
        waitingEl.innerText = statusText;
        controlsContainer.appendChild(waitingEl);
    }

    handContainer.innerHTML = "";
    visibleGroupsWithOrigIdx = [];

    handContainer.ondragover = (e) => {
        if (activeDraggedGroupIdx === null) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        updateGroupReorderShiftPreview(handContainer, e.clientX, activeDraggedGroupIdx);
    };

    handContainer.ondragleave = (e) => {
        if (activeDraggedGroupIdx === null) return;
        if (!e.relatedTarget || !handContainer.contains(e.relatedTarget)) {
            clearGroupReorderIndicators(handContainer);
        }
    };

    handContainer.ondrop = (e) => {
        if (activeDraggedGroupIdx === null) return;
        e.preventDefault();
        e.stopPropagation();

        const fromIdx = activeDraggedGroupIdx;
        const dropSlot = getGroupDropSlot(handContainer, e.clientX, fromIdx);

        clearGroupReorderIndicators(handContainer);
        activeDraggedGroupIdx = null;
        document.querySelectorAll(".hand-group-cluster.dragging-group, .hand-group-cluster.drag-over").forEach(el => {
            el.classList.remove("dragging-group");
            el.classList.remove("drag-over");
        });

        reorderHandGroupsAtSlot(fromIdx, dropSlot);
    };

    let assignedIndicesValues = Object.values(assignedHandIndices);
    const remainingNewCounts = new Map(newCardCounts);

    let visibleGroups = [];
    let indexToInstanceKey = new Map();
    let instanceKeyToIndex = new Map();

    if (myData && myData.hand) {
        syncHandGroupsWithHand(myData.hand);
        myData.hand.forEach((c, index) => {
            const instKey = cardInstanceKeys[index] || cardKey(c);
            indexToInstanceKey.set(index, instKey);
            instanceKeyToIndex.set(instKey, index);
        });

        function buildCardElementForIndex(index) {
            const c = myData.hand[index];
            if (!c) return null;
            const instKey = indexToInstanceKey.get(index) || cardKey(c);

            const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
            const isWild = isWildCard(c);

            let isNewCard = false;
            if (newCardIndices.size > 0) {
                isNewCard = newCardIndices.has(index);
            } else {
                const k = cardKey(c);
                const leftToMark = remainingNewCounts.get(k) || 0;
                isNewCard = leftToMark > 0;
                if (isNewCard) {
                    remainingNewCounts.set(k, leftToMark - 1);
                }
            }

            const cardEl = document.createElement("div");
            cardEl.className = `playing-card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''} ${isJokerCard(c) ? 'joker-card' : ''} ${selectedIndices.has(index) ? 'selected' : ''} ${isNewCard ? 'new-draw' : ''}`;
            cardEl.innerHTML = buildPlayingCardInnerHTML(c, isNewCard);

            cardEl.draggable = true;
            cardEl.dataset.cardKey = instKey;
            cardEl.ondragstart = (e) => {
                activeDraggedCardKey = instKey;
                activeDraggedFromIndex = index;
                draggingHandCardKey = instKey;
                reorderInsertIndex = null;
                lastHandDragClientX = e.clientX || null;

                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", instKey);
                    e.dataTransfer.setData("application/x-rummy-card-key", instKey);
                    if (typeof e.dataTransfer.setDragImage === "function") {
                        const rect = cardEl.getBoundingClientRect();
                        const offsetX = Math.max(0, Math.min(rect.width, (e.clientX || rect.left + rect.width / 2) - rect.left));
                        const offsetY = Math.max(0, Math.min(rect.height, (e.clientY || rect.top + rect.height / 2) - rect.top));
                        e.dataTransfer.setDragImage(cardEl, Math.round(offsetX), Math.round(offsetY));
                    }
                }

                requestAnimationFrame(() => {
                    cardEl.style.opacity = "0.45";
                });
            };

            cardEl.ondragend = () => {
                cardEl.style.opacity = "";
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
                activeDraggedGroupIdx = null;
                draggingHandCardKey = null;
                reorderInsertIndex = null;
                lastHandDragClientX = null;
                removeFloatingCardGhost();
                removeFloatingGroupGhost();
                document.querySelectorAll(".playing-card").forEach((el) => {
                    el.classList.remove("is-dragging-reorder", "dragging-hidden-slot", "shift-left", "shift-right");
                    el.style.width = "";
                    el.style.minWidth = "";
                    el.style.marginLeft = "";
                    el.style.marginRight = "";
                    el.style.paddingLeft = "";
                    el.style.paddingRight = "";
                    el.style.borderWidth = "";
                    el.style.opacity = "";
                    el.style.transform = "";
                    el.style.overflow = "";
                    el.style.pointerEvents = "";
                });
                document.querySelectorAll(".hand-group-cards-row").forEach(row => clearReorderIndicators(row));
                document.querySelectorAll(".hand-insert-marker").forEach(marker => marker.remove());
                document.querySelectorAll(".hand-group-cluster.drag-over, .hand-new-group-zone.drag-over, #discard-pile.discard-drop-hover").forEach(el => {
                    el.classList.remove("drag-over");
                    el.classList.remove("discard-drop-hover");
                });
            };
            cardEl.ondragover = (e) => {
                if (activeDraggedGroupIdx !== null) return;
                const key = draggingHandCardKey || activeDraggedCardKey;
                if (!key) return;
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                const parentRow = cardEl.closest(".hand-group-cards-row");
                if (parentRow) {
                    updateReorderShiftPreview(parentRow, e.clientX, key);
                }
            };

            cardEl.ondrop = (e) => {
                if (activeDraggedGroupIdx !== null) return;
                const parentRow = cardEl.closest(".hand-group-cards-row");
                const key = draggingHandCardKey || activeDraggedCardKey;
                if (parentRow && key) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typeof e.clientX === "number" && Number.isFinite(e.clientX) && e.clientX !== 0) {
                        lastHandDragClientX = e.clientX;
                    }
                    if (typeof parentRow.ondrop === "function") {
                        parentRow.ondrop(e);
                    }
                    return;
                }
                e.preventDefault();
                e.stopPropagation();
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
            };
                
            cardEl.onclick = () => {
                toggleCardSelection(cardEl, index);
            };

            return cardEl;
        }

        visibleGroupsWithOrigIdx = handGroups
            .map((g, origIdx) => ({
                origIdx,
                indices: g
                    .map(k => instanceKeyToIndex.get(k))
                    .filter(idx => idx !== undefined && !(isLaydownActive && assignedIndicesValues.includes(idx)))
            }))
            .filter(entry => entry.indices.length > 0);

        visibleGroups = visibleGroupsWithOrigIdx.map(entry => entry.indices);

        visibleGroupsWithOrigIdx.forEach(({ origIdx: gIdx, indices: groupIndices }) => {
            const clusterEl = document.createElement("div");
            clusterEl.className = "hand-group-cluster";
            clusterEl.dataset.groupIdx = String(gIdx);

            const dragHandle = document.createElement("div");
            dragHandle.className = "hand-group-drag-handle";
            dragHandle.draggable = true;
            dragHandle.innerText = "⋮⋮";
            dragHandle.title = "Drag to reorder this group";

            dragHandle.ondragstart = (e) => {
                e.stopPropagation();
                activeDraggedGroupIdx = gIdx;
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
                draggingHandCardKey = null;
                clusterEl.classList.add("dragging-group");
                createFloatingGroupGhost(clusterEl, e.clientX, e.clientY);
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("application/x-rummy-group-idx", String(gIdx));
                    e.dataTransfer.setData("text/plain", `group:${gIdx}`);
                    if (typeof e.dataTransfer.setDragImage === "function") {
                        const emptyCanvas = document.createElement("canvas");
                        emptyCanvas.width = 1;
                        emptyCanvas.height = 1;
                        e.dataTransfer.setDragImage(emptyCanvas, 0, 0);
                    }
                }
            };

            dragHandle.ondragend = () => {
                activeDraggedGroupIdx = null;
                document.querySelectorAll(".hand-group-cluster.dragging-group, .hand-group-cluster.drag-over").forEach(el => {
                    el.classList.remove("dragging-group");
                    el.classList.remove("drag-over");
                });
                clearGroupReorderIndicators(handContainer);
                removeFloatingGroupGhost();
            };

            clusterEl.ondragenter = (e) => {
                e.preventDefault();
                if (activeDraggedGroupIdx !== null && activeDraggedGroupIdx !== gIdx) {
                    clusterEl.classList.add("drag-over");
                }
            };
            clusterEl.ondragover = (e) => {
                e.preventDefault();
                if (activeDraggedGroupIdx !== null && activeDraggedGroupIdx !== gIdx) {
                    const rect = clusterEl.getBoundingClientRect();
                    const x = (typeof e.clientX === "number" && Number.isFinite(e.clientX) && e.clientX !== 0)
                        ? e.clientX
                        : lastGroupDragClientX;
                    const groupCenterX = rect.left + rect.width / 2;
                    const mergeHalfWidth = Math.max(16, Math.min(rect.width * 0.175, 42));
                    const inMergeCore = typeof x === "number" && Number.isFinite(x) && Math.abs(x - groupCenterX) <= mergeHalfWidth;
                    if (clusterEl.classList.contains("drag-over") !== inMergeCore) {
                        clusterEl.classList.toggle("drag-over", inMergeCore);
                    }
                    updateGroupReorderShiftPreview(handContainer, e.clientX, activeDraggedGroupIdx);
                    return;
                }
                if (activeDraggedCardKey && !clusterEl.classList.contains("drag-over")) {
                    clusterEl.classList.add("drag-over");
                }
            };
            clusterEl.ondragleave = (e) => {
                if (!clusterEl.contains(e.relatedTarget)) {
                    clusterEl.classList.remove("drag-over");
                }
            };
            clusterEl.ondrop = (e) => {
                e.preventDefault();
                e.stopPropagation();
                clusterEl.classList.remove("drag-over");

                if (activeDraggedGroupIdx !== null) {
                    const fromIdx = activeDraggedGroupIdx;
                    const rect = clusterEl.getBoundingClientRect();
                    const dropX = (typeof e.clientX === "number" && Number.isFinite(e.clientX) && e.clientX !== 0)
                        ? e.clientX
                        : lastGroupDragClientX;

                    const groupCenterX = rect.left + rect.width / 2;
                    const mergeHalfWidth = Math.max(16, Math.min(rect.width * 0.175, 42));
                    const droppedDirectlyOnGroup =
                        gIdx !== fromIdx &&
                        typeof dropX === "number" &&
                        Number.isFinite(dropX) &&
                        Math.abs(dropX - groupCenterX) <= mergeHalfWidth;

                    const dropSlot = getGroupDropSlot(handContainer, e.clientX, fromIdx);

                    clearGroupReorderIndicators(handContainer);
                    activeDraggedGroupIdx = null;
                    document.querySelectorAll(".hand-group-cluster.dragging-group, .hand-group-cluster.drag-over").forEach(el => {
                        el.classList.remove("dragging-group");
                        el.classList.remove("drag-over");
                    });

                    if (droppedDirectlyOnGroup) {
                        mergeHandGroups(fromIdx, gIdx);
                    } else {
                        reorderHandGroupsAtSlot(fromIdx, dropSlot);
                    }
                    return;
                }

                const keyToMove = activeDraggedCardKey || (e.dataTransfer && e.dataTransfer.getData("application/x-rummy-card-key"));
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
                if (keyToMove) {
                    moveCardToGroup(keyToMove, gIdx);
                }
            };

            const cardsRowEl = document.createElement("div");
            cardsRowEl.className = "hand-group-cards-row";

            const splitGuideEl = document.createElement("div");
            splitGuideEl.className = "group-split-guide";
            splitGuideEl.style.cssText = [
                "display: none",
                "position: absolute",
                "top: 0",
                "bottom: 0",
                "width: 0",
                "border-left: 2px dashed rgba(148, 163, 184, 0.72)",
                "filter: drop-shadow(0 0 1px rgba(15, 23, 42, 0.45))",
                "pointer-events: none",
                "z-index: 25",
                "transform: translateX(-50%)"
            ].join(";");
            splitGuideEl.innerHTML = `<span style="position:absolute; top:-22px; left:50%; transform:translateX(-50%) rotate(90deg); display:inline-block; background:rgba(51, 65, 85, 0.85); color:#e2e8f0; border-radius:4px; padding:1px 4px; font-size:11px; font-weight:700; line-height:1.1; white-space:nowrap;">✂</span>`;

            if (cardsRowEl.style.position !== "relative" && cardsRowEl.style.position !== "absolute") {
                cardsRowEl.style.position = "relative";
            }
            cardsRowEl.appendChild(splitGuideEl);

            let splitDwellTimer = null;
            let pendingSplitBoundary = null;

            const clearSplitDwellTimer = () => {
                if (splitDwellTimer) {
                    clearTimeout(splitDwellTimer);
                    splitDwellTimer = null;
                }
                pendingSplitBoundary = null;
            };

            const hideSplitGuide = () => {
                clearSplitDwellTimer();
                splitGuideEl.style.display = "none";
                delete cardsRowEl.dataset.hoverSplitIndex;
            };

            cardsRowEl.onmousemove = (e) => {
                if (
                    draggingHandCardKey ||
                    activeDraggedCardKey ||
                    activeDraggedGroupIdx !== null ||
                    groupIndices.length < 2
                ) {
                    hideSplitGuide();
                    return;
                }

                const boundary = findGroupSplitBoundary(cardsRowEl, e.clientX, 6);
                if (!boundary) {
                    hideSplitGuide();
                    return;
                }

                if (cardsRowEl.dataset.hoverSplitIndex === String(boundary.splitIndex)) {
                    splitGuideEl.style.left = `${boundary.localLeft}px`;
                    splitGuideEl.style.display = "block";
                    return;
                }

                if (
                    pendingSplitBoundary &&
                    pendingSplitBoundary.splitIndex === boundary.splitIndex &&
                    splitDwellTimer
                ) {
                    pendingSplitBoundary = boundary;
                    return;
                }

                clearSplitDwellTimer();
                pendingSplitBoundary = boundary;
                splitDwellTimer = setTimeout(() => {
                    splitDwellTimer = null;
                    if (!pendingSplitBoundary) return;
                    cardsRowEl.dataset.hoverSplitIndex = String(pendingSplitBoundary.splitIndex);
                    splitGuideEl.style.left = `${pendingSplitBoundary.localLeft}px`;
                    splitGuideEl.style.display = "block";
                }, 140);
            };

            cardsRowEl.onmouseleave = () => {
                hideSplitGuide();
            };

            cardsRowEl.addEventListener("click", (e) => {
                if (
                    draggingHandCardKey ||
                    activeDraggedCardKey ||
                    activeDraggedGroupIdx !== null
                ) {
                    hideSplitGuide();
                    return;
                }

                const rawSplitIdx = cardsRowEl.dataset.hoverSplitIndex;
                const splitIdx = rawSplitIdx !== undefined ? Number(rawSplitIdx) : NaN;
                if (!Number.isInteger(splitIdx) || splitIdx <= 0 || splitIdx >= groupIndices.length) {
                    return;
                }

                e.preventDefault();
                e.stopPropagation();
                hideSplitGuide();
                splitHandGroupAt(gIdx, splitIdx);
            }, true);

            cardsRowEl.ondragover = (e) => {
                if (activeDraggedGroupIdx !== null) return;
                const key = draggingHandCardKey || activeDraggedCardKey;
                if (!key) return;
                e.preventDefault();
                e.stopPropagation();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                updateReorderShiftPreview(cardsRowEl, e.clientX, key);
            };

            cardsRowEl.ondragleave = (e) => {
                if (activeDraggedGroupIdx !== null) return;
                if (!e.relatedTarget || !clusterEl.contains(e.relatedTarget)) {
                    clearReorderIndicators(cardsRowEl);
                }
            };

            cardsRowEl.ondrop = (e) => {
                if (activeDraggedGroupIdx !== null) return;
                const movedKey = draggingHandCardKey || activeDraggedCardKey;
                if (!movedKey) return;

                e.preventDefault();
                e.stopPropagation();

                const dropSlot = getTargetSlotInRow(cardsRowEl, e.clientX, movedKey);
                clearReorderIndicators(cardsRowEl);
                draggingHandCardKey = null;
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;

                const orderedKeys = Array.from(cardsRowEl.querySelectorAll(".playing-card"))
                    .map(el => el.dataset.cardKey)
                    .filter(k => k && k !== movedKey);

                const clampedSlot = Math.max(0, Math.min(dropSlot, orderedKeys.length));
                orderedKeys.splice(clampedSlot, 0, movedKey);

                const keyToCard = new Map();
                myData.hand.forEach((c, i) => {
                    const k = indexToInstanceKey.get(i) || cardInstanceKeys[i] || cardKey(c);
                    keyToCard.set(k, c);
                });

                const reorderedGroupCards = orderedKeys
                    .map(k => keyToCard.get(k))
                    .filter(Boolean);

                if (reorderedGroupCards.length === 0) return;

                // Update handGroups in place for this group
                const movedSet = new Set(orderedKeys);
                handGroups = handGroups
                    .map((grp, idx) => idx === gIdx ? [...orderedKeys] : grp.filter(k => !movedSet.has(k)))
                    .filter(grp => grp.length > 0);

                // Rebuild full hand preserving order across all groups
                const fullReorderedHand = [];
                const seenCards = new Set();
                for (const grp of handGroups) {
                    for (const k of grp) {
                        const card = keyToCard.get(k);
                        if (card && !seenCards.has(k)) {
                            seenCards.add(k);
                            fullReorderedHand.push(card);
                        }
                    }
                }
                myData.hand.forEach((c, i) => {
                    const k = indexToInstanceKey.get(i) || cardInstanceKeys[i] || cardKey(c);
                    if (!seenCards.has(k)) {
                        seenCards.add(k);
                        fullReorderedHand.push(c);
                    }
                });

                myData.hand = fullReorderedHand;
                window._pendingReorderHand = fullReorderedHand.map(c => ({ value: c.value, suit: c.suit }));
                window._pendingReorderUntil = Date.now() + 1500;
                previousHandSnapshot = fullReorderedHand.map(c => ({ value: c.value, suit: c.suit }));
                selectedIndices.clear();
                syncHandGroupsWithHand(fullReorderedHand);
                renderGameCurrentState();

                if (ws && ws.readyState === WebSocket.OPEN) {
                    sendAction("REORDER_HAND", { hand: fullReorderedHand });
                }
            };

            groupIndices.forEach(idx => {
                const cardEl = buildCardElementForIndex(idx);
                if (cardEl) cardsRowEl.appendChild(cardEl);
            });
            clusterEl.appendChild(cardsRowEl);
            clusterEl.appendChild(dragHandle);
            handContainer.appendChild(clusterEl);
        });

        const totalVisibleCards = visibleGroups.reduce((sum, grp) => sum + grp.length, 0);
        if (totalVisibleCards > 0) {
            handContainer.style.display = "flex";
            handContainer.style.flexWrap = "nowrap";
            handContainer.style.justifyContent = "flex-start";
            handContainer.style.alignItems = "flex-start";
            handContainer.style.gap = "8px";
            handContainer.style.overflowX = "auto";
            handContainer.style.overflowY = "hidden";

            const newGroupZone = document.createElement("div");
            newGroupZone.className = "hand-new-group-zone";
            newGroupZone.style.flex = "0 0 auto";
            newGroupZone.style.flexShrink = "0";
            newGroupZone.style.whiteSpace = "nowrap";
            newGroupZone.innerHTML = `<span>+</span><span>New Group</span>`;

            newGroupZone.ondragover = (e) => {
                if (activeDraggedCardKey || activeDraggedGroupIdx !== null) {
                    e.preventDefault();
                    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                    newGroupZone.classList.add("drag-over");
                }
            };
            newGroupZone.ondragleave = (e) => {
                if (!newGroupZone.contains(e.relatedTarget)) {
                    newGroupZone.classList.remove("drag-over");
                }
            };
            newGroupZone.ondrop = (e) => {
                e.preventDefault();
                e.stopPropagation();
                newGroupZone.classList.remove("drag-over");

                const keyToMove = activeDraggedCardKey || (e.dataTransfer && e.dataTransfer.getData("application/x-rummy-card-key"));
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
                if (keyToMove) {
                    moveCardToGroup(keyToMove, handGroups.length);
                }
            };

            handContainer.appendChild(newGroupZone);
        }
    }

    const inlineContainer = document.getElementById("inline-laydown-container");
    if (isLaydownActive && !isRoundOutPause && !isDealVisualPhase) {
        inlineContainer.style.display = "block";
        renderInlineSlots();
    } else {
        inlineContainer.style.display = "none";
    }

    const meldsBoard = document.getElementById("melds-board");
    const myMeldsBoard = document.getElementById("my-melds-board");
    if (meldsBoard) meldsBoard.innerHTML = "";
    if (myMeldsBoard) myMeldsBoard.innerHTML = "";
    if (meldsBoard) meldsBoard.style.display = "none";

    if (myMeldsBoard) {
        const hasMyMelds = Boolean(myData && myData.table && myData.table.length > 0);
        myMeldsBoard.style.display = hasMyMelds ? "flex" : "none";
        if (hasMyMelds) {
            myData.table.forEach((meldObj, meldIdx) => {
                myMeldsBoard.appendChild(buildMeldCardElement(myName, meldObj, meldIdx));
            });
        }
    }

    const currentDeckCount = state.deck_count ?? 0;
    const currentPileTop = state.pile_top || null;
    const currentCardCounts = new Map();
    const currentMeldCounts = new Map();
    const currentMeldWildCounts = new Map();
    const currentMeldCardCounts = new Map();

    Object.entries(state.players || {}).forEach(([pName, pInfo]) => {
        currentCardCounts.set(pName, pInfo.card_count ?? 0);
        const tableArr = pInfo.table || [];
        currentMeldCounts.set(pName, tableArr.length);
        tableArr.forEach((mObj, mIdx) => {
            const wildCount = (mObj.cards || []).filter(isWildCard).length;
            currentMeldWildCounts.set(`${pName}:${mIdx}`, wildCount);
            currentMeldCardCounts.set(`${pName}:${mIdx}`, (mObj.cards || []).length);
        });
    });

    if (
        !isPreDeal &&
        !isDealVisualPhase &&
        prevDeckCountForAnim !== null &&
        prevCardCountsForAnim.size > 0 &&
        state.status === "PLAYING"
    ) {
        Object.entries(state.players || {}).forEach(([pName, pInfo]) => {
            const prevCount = prevCardCountsForAnim.get(pName) ?? 0;
            const currCount = pInfo.card_count ?? 0;

            if (currCount > prevCount) {
                const diff = currCount - prevCount;
                const deckDropped = currentDeckCount < prevDeckCountForAnim;
                const pileTopChanged = JSON.stringify(currentPileTop) !== JSON.stringify(prevPileTopForAnim);

                if (diff === 1 && !deckDropped && pileTopChanged && prevPileTopForAnim) {
                    animateFlyingCard("to_player", pName, prevPileTopForAnim, true);
                    playCardFlick(80);
                } else if (deckDropped) {
                    const countToFly = Math.min(diff, 2);
                    for (let i = 0; i < countToFly; i++) {
                        animateFlyingCard("to_player", pName, null, false);
                    }
                    playCardFlick(0);
                }
            } else if (currCount < prevCount) {
                const diff = prevCount - currCount;
                if (diff === 1 && currentPileTop && JSON.stringify(currentPileTop) !== JSON.stringify(prevPileTopForAnim)) {
                    animateFlyingCard("to_pile", pName, currentPileTop, false);
                    playCardFlick(-70);
                }
            }
        });
    }

    if (
        !isPreDeal &&
        !isDealVisualPhase &&
        prevMeldCountsForAnim.size > 0 &&
        state.status === "PLAYING"
    ) {
        Object.entries(state.players || {}).forEach(([pName, pInfo]) => {
            const tableArr = pInfo.table || [];
            const prevMCount = prevMeldCountsForAnim.get(pName) ?? 0;

            if (tableArr.length > prevMCount) {
                playMeldTap(tableArr.length - prevMCount + 1);
            }

            tableArr.forEach((mObj, mIdx) => {
                const key = `${pName}:${mIdx}`;

                const prevCards = prevMeldCardCountsForAnim.get(key);
                const currCards = (mObj.cards || []).length;
                if (prevCards !== undefined && currCards > prevCards && state.current_turn) {
                    const meldEl = findMeldElement(pName, mIdx);
                    const addedCount = currCards - prevCards;
                    const sampleCard = (mObj.cards && mObj.cards[mObj.cards.length - 1]) || { value: "A", suit: "♠" };
                    for (let i = 0; i < Math.min(addedCount, 3); i++) {
                        animateFlyingCard("to_meld", state.current_turn, sampleCard, false, meldEl);
                    }
                    playCardFlick(140);
                    playMeldTap(addedCount);
                }

                const prevWilds = prevMeldWildCountsForAnim.get(key);
                const currWilds = (mObj.cards || []).filter(isWildCard).length;
                if (prevWilds !== undefined && currWilds < prevWilds && state.current_turn) {
                    const meldEl = findMeldElement(pName, mIdx);
                    const wildCardObj = { value: "2", suit: "♠" };
                    animateFlyingCard("from_meld_to_player", state.current_turn, wildCardObj, false, meldEl);
                    playCardFlick(140);
                }
            });
        });
    }

    const recentEvt = state.recent_event;
    if (recentEvt && recentEvt.seq && recentEvt.player && recentEvt.kind) {
        const evtKey = `${recentEvt.seq}-${recentEvt.player}-${recentEvt.kind}`;
        if (window.__lastRenderedEventKey !== evtKey) {
            window.__lastRenderedEventKey = evtKey;

            if (recentEvt.kind === "BOUGHT" && typeof playBuyChime === "function") {
                playBuyChime();
            }
            if (typeof attachPlayerStamp === "function") {
                attachPlayerStamp(recentEvt.player, recentEvt.kind);
            }
            if (typeof playStampSlam === "function") {
                playStampSlam(recentEvt.kind === "DOWN_AND_OUT" || recentEvt.kind === "OUT");
            }
            if ((recentEvt.kind === "DOWN_AND_OUT" || recentEvt.kind === "OUT") && typeof playLayDownCheer === "function") {
                playLayDownCheer();
            }

            if (stampClearTimer) {
                clearTimeout(stampClearTimer);
            }
            stampClearTimer = setTimeout(() => {
                document.querySelectorAll(".out-stamp").forEach((el) => el.remove());
            }, 2200);
        }
    }

    if (!isPreDeal && !isDealVisualPhase && state.status === "PLAYING" && state.current_turn === myName && prevTurnForChime !== myName) {
        if (shouldTriggerCue(`my-turn-${window.currentGameRound}-${state.current_turn}`, 1200)) {
            playCardFlick(220);
        }
    }
    prevTurnForChime = state.current_turn;

    prevDeckCountForAnim = currentDeckCount;
    prevPileTopForAnim = currentPileTop;
    prevCardCountsForAnim = currentCardCounts;
    prevMeldCountsForAnim = currentMeldCounts;
    prevMeldWildCountsForAnim = currentMeldWildCounts;
    prevMeldCardCountsForAnim = currentMeldCardCounts;
    prevTurnPlayerForAnim = state.current_turn;
}