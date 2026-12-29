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
let restoreRoundEndOnNextRender = false;
let stampClearTimer = null;

// --- Deal Minigame & Pre-Eval Dealing State ---
let dealMeterRafId = null;
let dealMeterStartMs = 0;
let dealMeterCurrentValue = 0;
let dealMeterLocked = false;
let playedDealAnimKey = null;

let activeDealSequenceTimer = null;
let activeDealSeq = null;
let lastHandledStateSeq = null;
let dealStepIndex = 0;
let activeDealCardsPerPlayer = 0;
let lastAnimatedDealKey = null;
let dealAnimFinishedAtMs = 0;
let isDealSequenceRunning = false;
let liveDealtCountsByPlayer = new Map();
let evalWindowOpenedForDeal = false;
let revealedDealSeq = null;
let visibleGroupsWithOrigIdx = [];
let pendingAutoNewGroupKeys = [];
let prevTotalTableCardsForAnim = null;

// --- Discard History ---
let discardHistory = [];
let discardLongPressTimer = null;
let discardHistoryOpen = false;
let suppressNextDiscardClick = false;
let discardPointerDownPos = null;
let discardSpreadScrollOffset = 0;
let activeDiscardPileEl = null;
let lastSyncedPileTop = null;

/* Shanghai Section */
const SHANGHAI_CONFIG = {
    botDelayMinMs: 1100,
    botDelayMaxMs: 2400,
    botMissChance: 0.35,          // 35% chance a bot misses a valid Shanghai
    botFalseCallChance: 0.04,     // 4% chance a bot makes a bad call on an invalid discard
    penaltyCards: 1,
    maxReopensPerDiscard: 1       // prevents infinite Shanghai chains on one card
};

const shanghaiState = {
    active: false,                // true while caller picks a meld or discards
    phase: null,                  // "choose_meld" | "discard" | null
    callerId: null,
    discardCard: null,
    validMeldTargets: [],         // array of { meldId, label } or meld indices
    claimedForCurrentDiscard: false,
    reopenCount: 0,
    botTimers: []
};

let lastShanghaiDiscardKey = null;

function getShanghaiDiscardKey(state) {
    const pile = Array.isArray(state?.discard_pile) ? state.discard_pile : [];
    const top = state?.pile_top || (pile.length ? pile[pile.length - 1] : null);
    const topKey = top ? `${top.value ?? top.rank ?? ""}|${top.suit ?? ""}` : "empty";
    const discardSeq = state?.discard_seq ?? pile.length;
    return `${discardSeq}|${pile.length}|${topKey}`;
}

function isShanghaiBlockingGame(state) {
    return Boolean(
        state?.shanghai?.active ||
        (shanghaiState.active && shanghaiState.claimedForCurrentDiscard)
    );
}

// Replace the body with your existing meld-layoff validator so rules never diverge.
function getValidShanghaiMeldTargets(card, tableMelds = []) {
    if (!card || !Array.isArray(tableMelds)) return [];
    const targets = [];
    tableMelds.forEach((meld, idx) => {
        if (typeof canLayOffOnMeld === "function" && canLayOffOnMeld(card, meld)) {
            targets.push(meld.id ?? idx);
        }
    });
    return targets;
}

function resetShanghaiForNewDiscard() {
    clearShanghaiBotTimers();
    shanghaiState.active = false;
    shanghaiState.phase = null;
    shanghaiState.callerId = null;
    shanghaiState.discarderId = null;
    shanghaiState.discardCard = null;
    shanghaiState.validMeldTargets = [];
    shanghaiState.claimedForCurrentDiscard = false;
    shanghaiState.reopenCount = 0;
}

function canDrawNow(state, playerName) {
    if (!state || state.status !== "PLAYING") return false;
    const pData = state.players?.[playerName];
    if (!pData || pData.has_drawn) return false;
    if (state.current_turn !== playerName) return false;
    // The active player may take the discard during the buy window. The deck
    // handler is disabled separately while that window is open.
    if (state.eval_window?.open) return false;
    if (isShanghaiBlockingGame(state)) return false;
    return true;
}

function pickUpDiscard() {
    const state = lastKnownState;
    if (!canDrawNow(state, myName) || state.discard_blocked || !state.pile_top) return;
    window._pendingPilePickupActor = myName;
    window._pendingPilePickupCard = state.pile_top;
    sendAction("DRAW_FROM_PILE");
}

function canActOnTurn(state, playerName, requireDrawn = true) {
    if (!state || state.status !== "PLAYING") return false;
    const pData = state.players?.[playerName];
    if (!pData) return false;
    if (state.current_turn !== playerName) return false;
    if (requireDrawn && !pData.has_drawn) return false;
    if (state.eval_window?.open || state.buy_window?.open) return false;
    if (isShanghaiBlockingGame(state)) return false;
    return true;
}

function clearShanghaiBotTimers() {
    if (Array.isArray(shanghaiState.botTimers)) {
        shanghaiState.botTimers.forEach(t => clearTimeout(t));
        shanghaiState.botTimers = [];
    }
}

function clearShanghaiClaimTimer() {
    if (window._shanghaiClaimResetTimer) {
        clearTimeout(window._shanghaiClaimResetTimer);
        window._shanghaiClaimResetTimer = null;
    }
}

function requestShanghaiCall() {
    const state = lastKnownState;
    if (!state || state.status !== "PLAYING") return false;
    if (shanghaiState.active || shanghaiState.claimedForCurrentDiscard) return false;

    const hasDiscard = Boolean(
        state.pile_top ||
        (Array.isArray(state.discard_pile) && state.discard_pile.length > 0)
    );
    if (!hasDiscard) return false;

    clearShanghaiClaimTimer();
    shanghaiState.claimedForCurrentDiscard = true;
    lastShanghaiDiscardKey = getShanghaiDiscardKey(state);

    sendAction("SHANGHAI_CALL");
    renderGame(state, { skipHandResize: true });
    return true;
}
/* END Shanghai Section */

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

function getPlayerCardBackKey(playerName) {
    const cleanName = String(playerName || myName || "").trim();
    return cleanName ? `${CARD_BACK_STORAGE_KEY}:${cleanName}` : CARD_BACK_STORAGE_KEY;
}

function applyCardBackTheme(slug) {
    const themes = window.CARD_BACK_THEMES || [];
    if (!themes.length) return;

    const matched = themes.find(t => t.slug === slug) || themes[0];
    document.body.dataset.cardBack = matched.slug;

    document.querySelectorAll("[data-card-back-option]").forEach(el => {
        const isSelected = el.dataset.cardBackOption === matched.slug;
        el.classList.toggle("active", isSelected);
        el.setAttribute("aria-pressed", String(isSelected));
    });

    document.querySelectorAll("select[data-card-back-select], #cardBackList, #lobbyCardBackSelect").forEach(selectEl => {
        updateThemeSelectHighlight(selectEl, themes, matched.slug, formatCardBackLabel);
    });
}

function updateThemeSelectHighlight(selectEl, themes, selectedSlug, labelFormatter) {
    if (!selectEl || selectEl.tagName !== "SELECT") return;
    Array.from(selectEl.options).forEach((option) => {
        const theme = themes.find(item => item.slug === option.value);
        if (!theme) return;
        const isSelected = option.value === selectedSlug;
        option.textContent = `${isSelected ? "✓ " : ""}${labelFormatter(theme)}`;
        option.selected = isSelected;
        option.style.fontWeight = isSelected ? "800" : "600";
        option.style.color = isSelected ? "#143d30" : "#fff";
    });
    selectEl.value = selectedSlug;
}

function clearSavedCardBackStorage(playerName = "") {
    try {
        localStorage.removeItem(CARD_BACK_STORAGE_KEY);
        const cleanName = String(playerName || myName || "").trim();
        if (cleanName) {
            localStorage.removeItem(getPlayerCardBackKey(cleanName));
        }
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const key = localStorage.key(i);
            if (key && key.startsWith(`${CARD_BACK_STORAGE_KEY}:`)) {
                localStorage.removeItem(key);
            }
        }
    } catch (_) {}
}

function getSavedCardBackSlug(playerName = "") {
    const themes = window.CARD_BACK_THEMES || [];
    const slug = document.body?.dataset?.cardBack;
    return themes.some(t => t.slug === slug) ? slug : null;
}

function getInitialCardBackSlug() {
    const themes = window.CARD_BACK_THEMES || [];
    return getSavedCardBackSlug() || themes[0]?.slug || null;
}

function renderCardBackList(container) {
    const themes = window.CARD_BACK_THEMES || [];
    injectCardBackStyles(themes);
    if (!container) return;

    const initialSlug = getInitialCardBackSlug();

    if (container.tagName === "SELECT") {
        container.dataset.cardBackSelect = "true";
        container.innerHTML = "";

        [...themes]
            .sort((a, b) => formatCardBackLabel(a).localeCompare(formatCardBackLabel(b), undefined, { sensitivity: "base" }))
            .forEach(theme => {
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
    container.style.flexDirection = "column";
    container.style.alignItems = "center";
    container.style.justifyContent = "center";
    container.style.gap = "8px";
    container.style.width = "100%";

    const initialSlug = getInitialCardBackSlug() || themes[0].slug;
    let currentIdx = Math.max(0, themes.findIndex(t => t.slug === initialSlug));

    const controlsRow = document.createElement("div");
    controlsRow.style.display = "flex";
    controlsRow.style.alignItems = "center";
    controlsRow.style.justifyContent = "space-between";
    controlsRow.style.gap = "6px";
    controlsRow.style.width = "100%";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.innerText = "◀";
    prevBtn.title = "Previous card back";
    prevBtn.style.background = "rgba(255, 255, 255, 0.08)";
    prevBtn.style.color = "#e8ece9";
    prevBtn.style.border = "1px solid rgba(255, 255, 255, 0.22)";
    prevBtn.style.borderRadius = "6px";
    prevBtn.style.padding = "5px 9px";
    prevBtn.style.fontSize = "12px";
    prevBtn.style.lineHeight = "1";
    prevBtn.style.cursor = "pointer";
    prevBtn.style.flexShrink = "0";

    const labelEl = document.createElement("span");
    labelEl.id = "lobbyCardBackLabel";
    labelEl.style.flex = "1";
    labelEl.style.textAlign = "center";
    labelEl.style.fontSize = "12px";
    labelEl.style.fontWeight = "700";
    labelEl.style.color = "#fff";
    labelEl.style.lineHeight = "1.2";

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.innerText = "▶";
    nextBtn.title = "Next card back";
    nextBtn.style.background = "rgba(255, 255, 255, 0.08)";
    nextBtn.style.color = "#e8ece9";
    nextBtn.style.border = "1px solid rgba(255, 255, 255, 0.22)";
    nextBtn.style.borderRadius = "6px";
    nextBtn.style.padding = "5px 9px";
    nextBtn.style.fontSize = "12px";
    nextBtn.style.lineHeight = "1";
    nextBtn.style.cursor = "pointer";
    nextBtn.style.flexShrink = "0";

    const previewCard = document.createElement("div");
    previewCard.className = "opponent-mini-back";
    previewCard.style.width = "54px";
    previewCard.style.height = "78px";
    previewCard.style.marginLeft = "0";
    previewCard.style.flexShrink = "0";

    const syncCycle = (delta) => {
        currentIdx = (currentIdx + delta + themes.length) % themes.length;
        const chosen = themes[currentIdx];
        labelEl.innerText = formatCardBackLabel(chosen);
        selectMyLobbyCardBack(chosen.slug);
    };

    prevBtn.onclick = () => syncCycle(-1);
    nextBtn.onclick = () => syncCycle(1);

    labelEl.innerText = formatCardBackLabel(themes[currentIdx]);
    controlsRow.append(prevBtn, labelEl, nextBtn);
    container.append(controlsRow, previewCard);
    selectMyLobbyCardBack(themes[currentIdx].slug);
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

/* Card Front Section */
const CARD_FRONT_STORAGE_KEY = "cardFrontTheme";
let preserveCardFrontOnNextConnect = false;

function resetCardFrontToFirst() {
    const themes = window.CARD_FRONT_THEMES || [];
    if (!themes.length) return;
    const firstSlug = themes[0].slug;
    preserveCardFrontOnNextConnect = false;
    applyCardFrontTheme(firstSlug);
    const lobbySelect = document.getElementById("lobbyCardFrontSelect");
    if (lobbySelect) {
        lobbySelect.value = firstSlug;
    }
}

function formatCardFrontLabel(theme) {
    if (theme.label) return theme.label;
    return theme.slug
        .split("-")
        .map(w => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
}

function getPlayerCardFrontKey(playerName) {
    const cleanName = String(playerName || myName || "").trim();
    return cleanName ? `${CARD_FRONT_STORAGE_KEY}:${cleanName}` : CARD_FRONT_STORAGE_KEY;
}

function clearSavedCardFrontStorage(playerName = "") {
    try {
        localStorage.removeItem(CARD_FRONT_STORAGE_KEY);
        const cleanName = String(playerName || myName || "").trim();
        if (cleanName) {
            localStorage.removeItem(getPlayerCardFrontKey(cleanName));
        }
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const key = localStorage.key(i);
            if (key && key.startsWith(`${CARD_FRONT_STORAGE_KEY}:`)) {
                localStorage.removeItem(key);
            }
        }
    } catch (_) {}
    if (document.body?.dataset) {
        delete document.body.dataset.cardFront;
    }
}

function getSavedCardFrontSlug(playerName = "") {
    const themes = window.CARD_FRONT_THEMES || [];
    const slug = document.body?.dataset?.cardFront;
    return themes.some(t => t.slug === slug) ? slug : null;
}

function getInitialCardFrontSlug() {
    const themes = window.CARD_FRONT_THEMES || [];
    return getSavedCardFrontSlug() || themes[0]?.slug || null;
}

function getActiveCardFrontTheme() {
    const themes = window.CARD_FRONT_THEMES || [];
    if (!themes.length) {
        return {
            slug: "classic",
            bg: "#ffffff",
            border: "#718093",
            frame: "rgba(113, 128, 147, 0.45)",
            wildBg: "#fff9db",
            wildBorder: "#f1c40f",
            wildFrame: "rgba(212, 160, 23, 0.45)",
            inkBlack: "#1e272e",
            inkRed: "#d63031"
        };
    }

    const slug = getSavedCardFrontSlug();
    return themes.find(t => t.slug === slug) || themes[0];
}

function injectCardFrontStyles(themes = window.CARD_FRONT_THEMES || []) {
    let styleEl = document.getElementById("card-front-theme-styles");
    if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "card-front-theme-styles";
        document.head.appendChild(styleEl);
    }

    styleEl.textContent = themes.map((t, idx) => {
        const inkBlack = t.inkBlack || "#18201d";
        const inkRed = t.inkRed || "#c62828";
        const inkJoker = t.inkJoker || inkBlack;
        const wildInkBlack = t.wildInkBlack || t.inkWild || inkBlack;
        const wildInkRed = t.wildInkRed || inkRed;
        const wildInkJoker = t.wildInkJoker || t.inkJoker || wildInkBlack;
        const wildFrame = t.wildFrame || "rgba(212, 160, 23, 0.45)";
        const divider = t.divider || "linear-gradient(90deg, transparent, rgba(168, 152, 122, 0.34), transparent)";
        const selector = idx === 0
            ? `:root, body[data-card-front="${t.slug}"]`
            : `body[data-card-front="${t.slug}"]`;

        return `
          ${selector} {
            --card-front-bg: ${t.bg};
            --card-front-border: ${t.border};
            --card-front-frame: ${t.frame};
            --card-front-divider: ${divider};
            --card-front-ink-black: ${inkBlack};
            --card-front-ink-red: ${inkRed};
            --card-front-ink-joker: ${inkJoker};
            --card-front-ink-wild: ${wildInkBlack};
            --card-front-wild-bg: ${t.wildBg};
            --card-front-wild-border: ${t.wildBorder};
            --card-front-wild-frame: ${wildFrame};
          }
          body[data-card-front="${t.slug}"] .playing-card.wild {
            color: ${wildInkBlack};
          }
          body[data-card-front="${t.slug}"] .playing-card.wild.red {
            color: ${wildInkRed};
          }
          body[data-card-front="${t.slug}"] .playing-card.wild.joker-card {
            color: ${wildInkJoker};
          }
        `;
    }).join("\n");
}

function applyCardFrontTheme(slug) {
    const themes = window.CARD_FRONT_THEMES || [];
    if (!themes.length) return;

    const matched = themes.find(t => t.slug === slug) || themes[0];
    if (document.body) {
        document.body.dataset.cardFront = matched.slug;
    }

    document.querySelectorAll("[data-card-front-option]").forEach(el => {
        const isSelected = el.dataset.cardFrontOption === matched.slug;
        el.classList.toggle("active", isSelected);
        el.setAttribute("aria-pressed", String(isSelected));
    });

    document.querySelectorAll("select[data-card-front-select], #cardFrontList, #lobbyCardFrontSelect").forEach(selectEl => {
        updateThemeSelectHighlight(selectEl, themes, matched.slug, formatCardFrontLabel);
    });

    const labelEl = document.getElementById("lobbyCardFrontLabel");
    if (labelEl) {
        labelEl.innerText = formatCardFrontLabel(matched);
    }

    document.querySelectorAll("[data-card-front-preview]").forEach((el) => {
        el.style.position = "relative";
        el.style.width = "122px";
        el.style.height = "78px";
        el.style.overflow = "visible";
        el.style.alignSelf = "center";
        el.innerHTML = "";

        const samples = [
            { value: "K", suit: "♠", className: "" },
            { value: "Q", suit: "♥", className: "red" },
            { value: "Joker", suit: "★", className: "wild joker-card" },
        ];

        samples.forEach((card, index) => {
            const cardEl = document.createElement("div");
            cardEl.className = `playing-card lobby-front-sample ${card.className}`;
            cardEl.style.position = "absolute";
            cardEl.style.left = `${index * 34}px`;
            cardEl.style.top = "0";
            cardEl.style.width = "54px";
            cardEl.style.height = "78px";
            cardEl.style.padding = "4px";
            cardEl.style.borderRadius = "7px";
            cardEl.style.boxShadow = "0 2px 6px rgba(0, 0, 0, 0.28)";
            cardEl.style.zIndex = String(index + 1);
            cardEl.innerHTML = card.value === "Joker"
                ? `<div class="card-corner-tl"><span class="card-rank">J</span></div><div class="lobby-joker-mark">★</div><div class="card-corner-br"><span class="card-rank">J</span></div>`
                : buildPlayingCardInnerHTML(card);
            el.appendChild(cardEl);
        });
    });

    if (isLaydownActive && lastKnownState) {
        renderInlineSlots();
    }
}

function renderCardFrontList(container) {
    const themes = window.CARD_FRONT_THEMES || [];
    injectCardFrontStyles(themes);
    if (!container) return;

    const initialSlug = getInitialCardFrontSlug();

    if (container.tagName === "SELECT") {
        container.dataset.cardFrontSelect = "true";
        container.innerHTML = "";

        [...themes]
            .sort((a, b) => formatCardFrontLabel(a).localeCompare(formatCardFrontLabel(b), undefined, { sensitivity: "base" }))
            .forEach(theme => {
            const opt = document.createElement("option");
            opt.value = theme.slug;
            opt.textContent = formatCardFrontLabel(theme);
            container.appendChild(opt);
            });

        container.addEventListener("change", () => applyCardFrontTheme(container.value));
    } else {
        container.innerHTML = "";

        themes.forEach(theme => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.dataset.cardFrontOption = theme.slug;
            btn.textContent = formatCardFrontLabel(theme);
            btn.addEventListener("click", () => applyCardFrontTheme(theme.slug));
            container.appendChild(btn);
        });
    }

    if (initialSlug) {
        applyCardFrontTheme(initialSlug);
    }
}

function renderLobbyCardFrontPicker() {
    const container = document.getElementById("lobbyCardFrontList");
    const themes = window.CARD_FRONT_THEMES || [];
    if (!container || !themes.length) return;

    injectCardFrontStyles(themes);
    container.innerHTML = "";
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.alignItems = "center";
    container.style.justifyContent = "center";
    container.style.gap = "8px";
    container.style.width = "100%";

    const initialSlug = getInitialCardFrontSlug() || themes[0].slug;
    let currentIdx = Math.max(0, themes.findIndex(t => t.slug === initialSlug));

    const controlsRow = document.createElement("div");
    controlsRow.style.display = "flex";
    controlsRow.style.alignItems = "center";
    controlsRow.style.justifyContent = "space-between";
    controlsRow.style.gap = "6px";
    controlsRow.style.width = "100%";

    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.innerText = "◀";
    prevBtn.title = "Previous card front";
    prevBtn.style.background = "rgba(255, 255, 255, 0.08)";
    prevBtn.style.color = "#e8ece9";
    prevBtn.style.border = "1px solid rgba(255, 255, 255, 0.22)";
    prevBtn.style.borderRadius = "6px";
    prevBtn.style.padding = "5px 9px";
    prevBtn.style.fontSize = "12px";
    prevBtn.style.lineHeight = "1";
    prevBtn.style.cursor = "pointer";
    prevBtn.style.flexShrink = "0";

    const labelEl = document.createElement("span");
    labelEl.id = "lobbyCardFrontLabel";
    labelEl.style.flex = "1";
    labelEl.style.textAlign = "center";
    labelEl.style.fontSize = "12px";
    labelEl.style.fontWeight = "700";
    labelEl.style.color = "#fff";
    labelEl.style.lineHeight = "1.2";

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.innerText = "▶";
    nextBtn.title = "Next card front";
    nextBtn.style.background = "rgba(255, 255, 255, 0.08)";
    nextBtn.style.color = "#e8ece9";
    nextBtn.style.border = "1px solid rgba(255, 255, 255, 0.22)";
    nextBtn.style.borderRadius = "6px";
    nextBtn.style.padding = "5px 9px";
    nextBtn.style.fontSize = "12px";
    nextBtn.style.lineHeight = "1";
    nextBtn.style.cursor = "pointer";
    nextBtn.style.flexShrink = "0";

    const previewCard = document.createElement("div");
    previewCard.setAttribute("data-card-front-preview", "true");

    const syncCycle = (delta) => {
        currentIdx = (currentIdx + delta + themes.length) % themes.length;
        const chosen = themes[currentIdx];
        labelEl.innerText = formatCardFrontLabel(chosen);
        selectMyLobbyCardFront(chosen.slug);
    };

    prevBtn.onclick = () => syncCycle(-1);
    nextBtn.onclick = () => syncCycle(1);

    labelEl.innerText = formatCardFrontLabel(themes[currentIdx]);
    controlsRow.append(prevBtn, labelEl, nextBtn);
    container.append(controlsRow, previewCard);
    selectMyLobbyCardFront(themes[currentIdx].slug);
}

function selectMyLobbyCardFront(slug) {
    const themes = window.CARD_FRONT_THEMES || [];
    if (!themes.length) return;

    const matched = themes.find(t => t.slug === slug) || themes[0];
    applyCardFrontTheme(matched.slug);

    document.querySelectorAll("#lobbyCardFrontList [data-card-front-option]").forEach(btn => {
        const active = btn.dataset.cardFrontOption === matched.slug;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
    });

    if (typeof sendAction === "function") {
        sendAction("SET_CARD_FRONT", { cardFront: matched.slug });
    }
}
/* END Card Front Section */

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
                const currentPlayerStyle = name === myName ? "color:#f1c40f; font-weight:700;" : "";
                return `<li style="display:flex; justify-content:space-between; padding:4px 0; ${currentPlayerStyle}"><span>${label}</span><strong>${info?.score ?? 0} pts</strong></li>`;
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
            <ul style="list-style:none; padding:0 0 0 22px; margin:0;">${scoresHtml}</ul>
        </section>
        <section style="margin-bottom:16px;">
            <h3 style="margin:0 0 8px 0; font-size:14px; text-transform:uppercase; letter-spacing:0.6px; color:#2ecc71;">Card Point Values</h3>
            <ul style="list-style:none; padding:0 0 0 22px; margin:0; line-height:1.6;">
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

let settingsCardThemeDraft = { back: null, front: null };

function renderSettingsCardThemePicker(containerId, themes, kind, selectedSlug) {
    const container = document.getElementById(containerId);
    if (!container || !themes.length) return;

    const isBack = kind === "back";
    const getLabel = isBack ? formatCardBackLabel : formatCardFrontLabel;
    const currentSlug = themes.some(theme => theme.slug === selectedSlug) ? selectedSlug : themes[0].slug;
    let currentIdx = themes.findIndex(theme => theme.slug === currentSlug);

    container.innerHTML = "";
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.alignItems = "center";
    container.style.gap = "8px";
    container.style.width = "100%";

    const controls = document.createElement("div");
    controls.style.cssText = "display:flex; align-items:center; justify-content:space-between; gap:6px; width:100%;";

    const makeArrow = (text, title) => {
        const button = document.createElement("button");
        button.type = "button";
        button.innerText = text;
        button.title = title;
        button.style.cssText = "background:rgba(255,255,255,0.08); color:#e8ece9; border:1px solid rgba(255,255,255,0.22); border-radius:6px; padding:5px 9px; font-size:12px; line-height:1; cursor:pointer; flex-shrink:0;";
        return button;
    };

    const previous = makeArrow("◀", `Previous card ${kind}`);
    const next = makeArrow("▶", `Next card ${kind}`);
    const label = document.createElement("span");
    label.style.cssText = "flex:1; text-align:center; font-size:12px; font-weight:700; color:#fff; line-height:1.2;";

    let preview;
    if (isBack) {
        preview = document.createElement("div");
        preview.className = "opponent-mini-back";
        preview.style.cssText = "width:54px; height:78px; margin-left:0; flex-shrink:0;";
    } else {
        preview = document.createElement("div");
        preview.style.cssText = "position:relative; width:122px; height:78px; overflow:visible; align-self:center;";
    }

    const syncPreview = () => {
        const theme = themes[currentIdx];
        label.innerText = getLabel(theme);
        if (isBack) {
            preview.style.background = theme.bg;
            preview.style.backgroundSize = theme.bgSize || "auto";
            preview.style.backgroundPosition = theme.bgPos || "0 0";
            preview.style.borderColor = theme.border;
            preview.style.setProperty("--card-back-accent", theme.accent);
            return;
        }

        preview.innerHTML = "";
        const samples = [
            { value: "K", suit: "♠", className: "" },
            { value: "Q", suit: "♥", className: "red" },
            { value: "Joker", suit: "★", className: "wild joker-card" },
        ];
        samples.forEach((card, index) => {
            const cardEl = document.createElement("div");
            cardEl.className = `playing-card lobby-front-sample ${card.className}`;
            cardEl.style.position = "absolute";
            cardEl.style.left = `${index * 34}px`;
            cardEl.style.top = "0";
            cardEl.style.width = "54px";
            cardEl.style.height = "78px";
            cardEl.style.padding = "4px";
            cardEl.style.borderRadius = "7px";
            cardEl.style.boxShadow = "0 2px 6px rgba(0,0,0,0.28)";
            cardEl.style.zIndex = String(index + 1);
            cardEl.style.setProperty("--card-front-bg", theme.bg);
            cardEl.style.setProperty("--card-front-border", theme.border);
            cardEl.style.setProperty("--card-front-frame", theme.frame);
            cardEl.style.setProperty("--card-front-divider", theme.divider || "linear-gradient(90deg, transparent, rgba(168,152,122,0.34), transparent)");
            cardEl.style.setProperty("--card-front-ink-black", theme.inkBlack || "#18201d");
            cardEl.style.setProperty("--card-front-ink-red", theme.inkRed || "#c62828");
            cardEl.style.setProperty("--card-front-ink-joker", theme.inkJoker || theme.inkBlack || "#18201d");
            cardEl.style.setProperty("--card-front-ink-wild", theme.wildInkBlack || theme.inkBlack || "#18201d");
            cardEl.style.setProperty("--card-front-wild-bg", theme.wildBg);
            cardEl.style.setProperty("--card-front-wild-border", theme.wildBorder);
            cardEl.style.setProperty("--card-front-wild-frame", theme.wildFrame || "rgba(212,160,23,0.45)");
            // Preview the browsed theme even while another theme is applied to the game.
            cardEl.style.color = card.value === "Joker"
                ? (theme.wildInkJoker || theme.inkJoker || theme.wildInkBlack || theme.inkBlack || "#18201d")
                : card.className === "red" ? (theme.inkRed || "#c62828") : (theme.inkBlack || "#18201d");
            cardEl.innerHTML = card.value === "Joker"
                ? `<div class="card-corner-tl"><span class="card-rank">J</span></div><div class="lobby-joker-mark">★</div><div class="card-corner-br"><span class="card-rank">J</span></div>`
                : buildPlayingCardInnerHTML(card);
            preview.appendChild(cardEl);
        });
    };

    const step = delta => {
        currentIdx = (currentIdx + delta + themes.length) % themes.length;
        settingsCardThemeDraft[isBack ? "back" : "front"] = themes[currentIdx].slug;
        syncPreview();
    };
    previous.onclick = () => step(-1);
    next.onclick = () => step(1);
    controls.append(previous, label, next);
    container.append(controls, preview);
    syncPreview();
}

function renderSettingsCardThemePickers() {
    const backThemes = window.CARD_BACK_THEMES || [];
    const frontThemes = window.CARD_FRONT_THEMES || [];
    if (!backThemes.length || !frontThemes.length) return;
    settingsCardThemeDraft.back = getSavedCardBackSlug() || backThemes[0].slug;
    settingsCardThemeDraft.front = getSavedCardFrontSlug() || frontThemes[0].slug;
    renderSettingsCardThemePicker("settingsCardBackPicker", backThemes, "back", settingsCardThemeDraft.back);
    renderSettingsCardThemePicker("settingsCardFrontPicker", frontThemes, "front", settingsCardThemeDraft.front);
}

function applySettingsCardThemes() {
    if (settingsCardThemeDraft.back) applyCardBackTheme(settingsCardThemeDraft.back);
    if (settingsCardThemeDraft.front) applyCardFrontTheme(settingsCardThemeDraft.front);
}

function openCardSettingsModal() {
    closeGameInfoModal();
    renderSettingsCardThemePickers();
    const overlay = document.getElementById("cardSettingsOverlay");
    if (overlay) overlay.style.display = "block";
    if (isLocalHost) sendAction("SANDBOX_STATUS");
}

function closeCardSettingsModal() {
    const overlay = document.getElementById("cardSettingsOverlay");
    if (overlay) overlay.style.display = "none";
}

document.addEventListener("DOMContentLoaded", () => {
    const infoBtn = document.getElementById("gameInfoBtn");
    const closeInfoBtn = document.getElementById("closeGameInfoBtn");
    const infoOverlay = document.getElementById("gameInfoOverlay");

    const settingsBtn = document.getElementById("cardSettingsBtn");
    const closeSettingsBtn = document.getElementById("closeCardSettingsBtn");
    const settingsOverlay = document.getElementById("cardSettingsOverlay");
    const soundToggleBtn = document.getElementById("soundToggleBtn");
    const fullscreenBtn = document.getElementById("fullscreenToggleBtn");
    const leaveGameBtn = document.getElementById("leaveGameBtn");
    const sandboxSection = document.getElementById("sandboxSettingsSection");
    const sandboxToggleBtn = document.getElementById("sandboxSettingsToggle");
    const applyCardThemesBtn = document.getElementById("applyCardThemesBtn");
    if (sandboxSection) sandboxSection.style.display = isLocalHost ? "flex" : "none";

    if (applyCardThemesBtn) applyCardThemesBtn.addEventListener("click", applySettingsCardThemes);

    const syncFullscreenButton = () => {
        if (!fullscreenBtn) return;
        fullscreenBtn.textContent = document.fullscreenElement ? "Windowed" : "Fullscreen";
        fullscreenBtn.disabled = !document.documentElement.requestFullscreen || !document.fullscreenEnabled;
        if (fullscreenBtn.disabled) fullscreenBtn.textContent = "Unavailable";
    };
    if (fullscreenBtn) {
        syncFullscreenButton();
        document.addEventListener("fullscreenchange", syncFullscreenButton);
        fullscreenBtn.addEventListener("click", async () => {
            try {
                if (document.fullscreenElement) await document.exitFullscreen();
                else await document.documentElement.requestFullscreen();
            } catch (err) {
                console.warn("Full screen is unavailable:", err);
            }
            syncFullscreenButton();
        });
    }
    if (leaveGameBtn) leaveGameBtn.addEventListener("click", () => {
        closeCardSettingsModal();
        if (ws && ws.readyState === WebSocket.OPEN) {
            sendAction("LEAVE_GAME");
        } else {
            startNewGameLobby(false);
        }
    });

    if (sandboxToggleBtn) {
        sandboxToggleBtn.addEventListener("click", () => {
            sendAction("SANDBOX_TOGGLE", { enabled: !localSandboxEnabled });
        });
    }

    if (infoBtn) {
        infoBtn.addEventListener("click", () => {
            if (infoOverlay && infoOverlay.style.display !== "none") {
                closeGameInfoModal();
                return;
            }
            closeCardSettingsModal();
            openGameInfoModal(lastKnownState);
        });
    }
    if (closeInfoBtn) closeInfoBtn.addEventListener("click", closeGameInfoModal);
    if (infoOverlay) {
        infoOverlay.addEventListener("click", (e) => {
            if (e.target === infoOverlay) closeGameInfoModal();
        });
    }

    if (settingsBtn) {
        settingsBtn.addEventListener("click", () => {
            if (settingsOverlay && settingsOverlay.style.display !== "none") {
                closeCardSettingsModal();
                return;
            }
            openCardSettingsModal();
        });
    }
    if (closeSettingsBtn) closeSettingsBtn.addEventListener("click", closeCardSettingsModal);
    if (settingsOverlay) {
        settingsOverlay.addEventListener("click", (e) => {
            if (e.target === settingsOverlay) closeCardSettingsModal();
        });
    }
    if (soundToggleBtn) {
        syncMuteButtonLabel();
        soundToggleBtn.addEventListener("click", () => {
            toggleMuteAudio();
        });
    }

    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            closeGameInfoModal();
            closeCardSettingsModal();
        }
    });

    document.addEventListener("click", (e) => {
        const infoModal = infoOverlay ? infoOverlay.querySelector(".game-info-modal") : null;
        if (infoOverlay && infoOverlay.style.display !== "none") {
            const inside = infoModal && infoModal.contains(e.target);
            const trigger = infoBtn && infoBtn.contains(e.target);
            if (!inside && !trigger) closeGameInfoModal();
        }

        const settingsModal = settingsOverlay ? settingsOverlay.querySelector(".game-info-modal") : null;
        if (settingsOverlay && settingsOverlay.style.display !== "none") {
            const inside = settingsModal && settingsModal.contains(e.target);
            const trigger = settingsBtn && settingsBtn.contains(e.target);
            if (!inside && !trigger) closeCardSettingsModal();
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
    playCardFlick(220);

    sendAction("LOCK_DEAL_METER", { stoppedValue: stoppedVal });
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
            handEl.classList.remove("deal-hidden");
        }
    }

    if (isDealSequenceRunning && activeDealSequenceTimer) {
        return;
    }

    isDealSequenceRunning = true;

    function stepNext() {
        if (dealStepIndex >= dealQueue.length) {
            // Let the final card finish landing in its hand slot before revealing hands.
            const finishDealWhenServerIsReady = () => {
                if (lastKnownState?.deal_minigame?.dealing) {
                    if (window._dealAnimationAckSeq !== seq) {
                        window._dealAnimationAckSeq = seq;
                        sendAction("DEAL_ANIMATION_DONE", { dealSeq: seq });
                    }
                    activeDealSequenceTimer = setTimeout(finishDealWhenServerIsReady, 80);
                    return;
                }
                isDealSequenceRunning = false;
                activeDealSequenceTimer = null;
                dealAnimFinishedAtMs = 0;
                revealedDealSeq = seq;
                document
                    .querySelectorAll(".deal-preview-card, .deal-preview-fan")
                    .forEach((el) => el.remove());
                if (typeof renderGameCurrentState === "function") {
                    renderGameCurrentState();
                }
            };
            activeDealSequenceTimer = setTimeout(finishDealWhenServerIsReady, 330);
            return;
        }

        const item = dealQueue[dealStepIndex];
        dealStepIndex += 1;

        const nextCount = (liveDealtCountsByPlayer.get(item.player) || 0) + 1;
        liveDealtCountsByPlayer.set(item.player, nextCount);
        syncDealCardBacks(item.player, nextCount, activeDealCardsPerPlayer);

        if (typeof animateFlyingCard === "function") {
            const targetSelector = item.player === myName
                ? `#my-hand .deal-preview-card:nth-child(${nextCount})`
                : `.opponent-pod[data-player-name="${CSS.escape(item.player)}"] .opponent-card-fan .opponent-mini-back:nth-child(${nextCount})`;
            const dealTargetCard = document.querySelector(targetSelector);
            if (dealTargetCard) {
                dealTargetCard.style.visibility = "hidden";
                const flightStarted = animateDealCardFlight(dealTargetCard);
                if (flightStarted) {
                    setTimeout(() => {
                        if (dealTargetCard.isConnected) dealTargetCard.style.visibility = "";
                    }, 390);
                } else {
                    dealTargetCard.style.visibility = "";
                }
            }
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
        return { text: "PERFECT DEAL -20", extraClass: "stamp-clean-deal" };
    }
    if (kind === "OUT") {
        return { text: "OUT", extraClass: "" };
    }
    if (kind === "SHANGHAI") {
        return { text: "SHANGHAI", extraClass: "stamp-shanghai" };
    }
    if (kind === "SHANGHAI_PENALTY") {
        return { text: "SHANGHAI PENALTY", extraClass: "stamp-shanghai-penalty" };
    }
    return null;
}

function attachPlayerStamp(targetPlayerName, kind) {
    if (!targetPlayerName || !kind) return;
    const config = getStampConfig(kind);
    if (!config) return;

    const { text, extraClass } = config;

    const stamp = document.createElement("div");
    stamp.className = [
        "out-stamp",
        targetPlayerName === myName ? "hand-zone-stamp" : "",
        extraClass
    ].filter(Boolean).join(" ");
    stamp.innerText = text;

    if (targetPlayerName === myName) {
        const handEl = document.getElementById("my-hand");
        const hostEl = (handEl && handEl.parentElement) ? handEl.parentElement : document.querySelector(".player-zone");
        if (hostEl) {
            if (getComputedStyle(hostEl).position === "static") {
                hostEl.style.position = "relative";
            }
            hostEl.style.overflow = "hidden";
            hostEl.appendChild(stamp);
        }
    } else {
        const targetPod = document.querySelector(`.opponent-pod[data-player-name="${CSS.escape(targetPlayerName)}"]`);
        const targetNameAnchor = targetPod ? (targetPod.querySelector(".player-pill") || targetPod) : null;
        if (targetNameAnchor) targetNameAnchor.appendChild(stamp);
    }
}

function showCleanDealStamp(event, deckCard) {
    if (!event?.player || !deckCard) return false;
    const rect = deckCard.getBoundingClientRect();
    if (!rect.width || !rect.height || getComputedStyle(deckCard).visibility === "hidden") return false;

    document.querySelectorAll(".out-stamp.stamp-clean-deal").forEach(el => el.remove());
    const stamp = document.createElement("div");
    stamp.className = "out-stamp stamp-clean-deal center-card-stamp";
    stamp.textContent = "PERFECT DEAL -20";
    stamp.setAttribute("aria-label", `${event.player} got a perfect deal, minus 20 points`);
    stamp.style.position = "fixed";
    stamp.style.left = `${rect.left + rect.width / 2}px`;
    stamp.style.top = `${rect.top + rect.height / 2}px`;
    stamp.style.zIndex = "2001";
    document.body.appendChild(stamp);
    playPerfectDealHorns();
    setTimeout(() => stamp.remove(), Math.max(1000, (Number(event.duration) || 3) * 1000));
    return true;
}

// --- New Card Highlight Tracking ---
let previousHandSnapshot = null;
let newCardCounts = new Map();
let newCardIndices = new Set();

// --- Drag-to-Split Hand Group Tracking ---
let handGroups = [];
let handGroupCategories = [];
let handRunWildRanks = new Map();
let cardInstanceKeys = [];
let pendingDiscardInstance = null;
let activeDraggedCardKey = null;
let activeDraggedFromIndex = null;
let activeDraggedCardKeys = [];
let activeDraggedFromIndices = [];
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
        const targetCount = Math.max(0, Number(totalCardsPerPlayer) || safeCount);
        while (handEl.querySelectorAll(":scope > .deal-preview-card").length > targetCount) {
            handEl.lastElementChild?.remove();
        }
        while (handEl.querySelectorAll(":scope > .deal-preview-card").length < targetCount) {
            const cardBackEl = document.createElement("div");
            cardBackEl.className = "card deck-back deal-preview-card";
            cardBackEl.style.position = "relative";
            handEl.appendChild(cardBackEl);
        }
        Array.from(handEl.querySelectorAll(":scope > .deal-preview-card")).forEach((cardBackEl, index) => {
            cardBackEl.style.marginLeft = index > 0 ? "-50px" : "";
            cardBackEl.style.zIndex = String(index + 1);
            if (index < safeCount - 1) cardBackEl.style.visibility = "";
            else cardBackEl.style.visibility = "hidden";
        });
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
            const targetCount = Math.min(Math.max(0, Number(totalCardsPerPlayer) || safeCount), 8);
            while (fanEl.children.length > targetCount) fanEl.lastElementChild?.remove();
            while (fanEl.children.length < targetCount) {
                const miniBack = document.createElement("div");
                miniBack.className = "opponent-mini-back";
                fanEl.appendChild(miniBack);
            }
            const visualCount = Math.min(safeCount, targetCount);
            fanEl.title = `${safeCount} ${safeCount === 1 ? "card" : "cards"} dealt`;
            Array.from(fanEl.children).forEach((miniBack, i) => {
                miniBack.style.zIndex = String(i + 1);
                miniBack.style.visibility = i < visualCount - 1 ? "" : "hidden";
            });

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

    const shanghaiBlockingBuy = Boolean(
        state?.shanghai?.active ||
        (shanghaiState.active && shanghaiState.claimedForCurrentDiscard)
    );

    if (buyWin.open && !shanghaiBlockingBuy) {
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
            renderGame(lastKnownState, { skipHandResize: true });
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

/* Discard History Functions */
function extractDiscardPileList(state) {
    if (!state) return null;
    const candidates = [
        state.discard_pile,
        state.discard,
        state.discards,
        state.pile,
        state.discard_stack,
        state.discard_cards
    ];
    for (const candidate of candidates) {
        if (Array.isArray(candidate)) {
            return candidate;
        }
    }
    return null;
}

let lastSeenPileTopKey = null;

function getCardIdentityKey(card) {
    if (!card || card.value === undefined || card.suit === undefined) return null;
    const normSuit = card.suit === "♡" ? "♥" : (card.suit === "♢" ? "♦" : card.suit);
    const normVal = card.value === "T" ? "10" : card.value;
    return `${normVal}|${normSuit}`;
}

function getDiscardEventKey(state) {
    const ev = state?.recent_event;
    const pile = Array.isArray(state?.discard_pile) ? state.discard_pile : [];
    const topCard = pile.length ? pile[pile.length - 1] : (state?.pile_top ?? null);
    const topKey = typeof topCard === "string"
        ? topCard
        : `${topCard?.rank ?? ""}-${topCard?.suit ?? ""}`;

    const eventSeq =
        state?.discard_seq ??
        state?.state_seq ??
        ev?.seq ??
        ev?.event_id ??
        ev?.timestamp ??
        "";

    const isDiscardEvent = ev?.kind === "DISCARD" || ev?.type === "DISCARD";
    return [
        isDiscardEvent ? "DISCARD" : "OTHER",
        eventSeq,
        ev?.player ?? ev?.actor ?? "",
        pile.length,
        topKey,
    ].join("|");
}

function removeTopCardFromDiscardHistory(card) {
    if (!Array.isArray(discardHistory) || discardHistory.length === 0) return;

    if (!card) {
        discardHistory.pop();
        return;
    }

    const targetKey = getCardIdentityKey(card);
    const lastIdx = discardHistory.length - 1;
    const lastKey = getCardIdentityKey(discardHistory[lastIdx]);

    if (!targetKey || !lastKey || targetKey === lastKey) {
        discardHistory.pop();
    }
}

function resetDiscardPilePreview() {
    discardStack = [];
    discardHistory = [];
    prevDiscardPileTopForStack = null;
    discardHistoryOpen = false;
    suppressNextDiscardClick = false;
    discardPointerDownPos = null;
    discardSpreadScrollOffset = 0;
    lastSyncedPileTop = null;
    lastSeenPileTopKey = null;
    discardHistoryDealSeq = null;
    if (discardLongPressTimer) {
        clearTimeout(discardLongPressTimer);
        discardLongPressTimer = null;
    }
    hideDiscardHistoryStrip();
}

const MAX_DISCARD_STACK = 30;
const MAX_DISCARD_HISTORY = 15;
let discardStack = [];
let prevDiscardPileTopForStack = null;
let discardHistoryDealSeq = null;

function cloneDiscardCard(card) {
    if (!card || card.value === undefined || card.suit === undefined) return null;
    return { value: card.value, suit: card.suit };
}

function sameDiscardCard(a, b) {
    if (!a || !b) return false;
    return getCardIdentityKey(a) === getCardIdentityKey(b);
}

function pushDiscardStackCard(card) {
    if (!card || card.value === undefined || card.suit === undefined) return;
    discardStack.push({ value: card.value, suit: card.suit });
    if (discardStack.length > MAX_DISCARD_STACK) discardStack.shift();
    discardHistory = discardStack.slice(-MAX_DISCARD_HISTORY);
}

function popDiscardStackCard() {
    const popped = discardStack.pop() || null;
    discardHistory = discardStack.slice(-MAX_DISCARD_HISTORY);
    return popped;
}

function syncDiscardHistoryWithState(state) {
    if (!state || state.status !== "PLAYING") return;

    const dealSeq = state.deal_seq ?? state.deal_minigame?.seq ?? null;
    let isNewDealSequence = false;
    if (dealSeq !== null && discardHistoryDealSeq !== dealSeq) {
        discardStack = [];
        discardHistory = [];
        discardHistoryDealSeq = dealSeq;
        isNewDealSequence = true;
    }

    const pileList = extractDiscardPileList(state);
    if (pileList) {
        discardStack = pileList
            .filter(c => c && c.value !== undefined && c.suit !== undefined)
            .slice(-MAX_DISCARD_STACK)
            .map(c => ({ value: c.value, suit: c.suit }));
        discardHistory = discardStack.slice(-MAX_DISCARD_HISTORY);
        return;
    }

    if (!state.pile_top) {
        discardStack = [];
        discardHistory = [];
        return;
    }

    const ev = state.recent_event || null;
    const evKind = ev?.kind || ev?.type || "";
    const isInitialSeedWithoutDiscardEvent =
        discardStack.length === 0 &&
        (isNewDealSequence || evKind !== "DISCARD");

    if (isInitialSeedWithoutDiscardEvent) {
        pushDiscardStackCard(state.pile_top);
    }
}

function hideDiscardHistoryStrip() {
    discardHistoryOpen = false;
    if (discardLongPressTimer) {
        clearTimeout(discardLongPressTimer);
        discardLongPressTimer = null;
    }
    const strip = document.getElementById("discard-history-strip");
    if (strip) {
        strip.remove();
    }
}

function finishDiscardHold() {
    discardPointerDownPos = null;
    if (discardLongPressTimer) {
        clearTimeout(discardLongPressTimer);
        discardLongPressTimer = null;
    }
    if (discardHistoryOpen) {
        hideDiscardHistoryStrip();
    }
}

function getMaxDiscardSpreadShift(cardCount) {
    const stepPx = 34;
    const totalSpan = Math.max(0, (cardCount - 1) * stepPx);
    return Math.max(0, totalSpan - 120);
}

function updateDiscardSpreadVisual(strip, scrubOffsetPx = discardSpreadScrollOffset) {
    if (!strip) return;
    const cards = Array.from(strip.querySelectorAll(".discard-spread-card"));
    if (!cards.length) return;

    const stepPx = 34;
    const maxShift = getMaxDiscardSpreadShift(cards.length);
    const clampedOffset = Math.max(0, Math.min(maxShift, scrubOffsetPx));
    discardSpreadScrollOffset = clampedOffset;

    cards.forEach((cardEl, idx) => {
        const xPos = idx * stepPx - clampedOffset;
        cardEl.style.left = `${Math.round(xPos)}px`;
        cardEl.style.transform = "translateY(0px) scale(1)";
        cardEl.style.zIndex = String(idx + 1);
    });
}

function showDiscardHistoryStrip(pileContainer) {
    if (!pileContainer) return;
    hideDiscardHistoryStrip();

    if (!Array.isArray(discardHistory) || discardHistory.length < 2) {
        return;
    }

    const priorCards = discardHistory.slice(0, -1);
    if (priorCards.length === 0) return;

    discardHistoryOpen = true;
    suppressNextDiscardClick = true;

    const strip = document.createElement("div");
    strip.id = "discard-history-strip";
    strip.style.cssText = [
        "position: fixed",
        "z-index: 1800",
        "height: 112px",
        "width: 210px",
        "max-width: calc(100vw - 24px)",
        "padding-top: 12px",
        "overflow: hidden",
        "pointer-events: none",
        "background: transparent",
        "border: none",
        "box-shadow: none"
    ].join(";");

    const orderedHistory = priorCards.slice().reverse();
    orderedHistory.forEach((c) => {
        const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
        const isWild = isWildCard(c);
        const cardEl = document.createElement("div");
        cardEl.className = `playing-card meld-size discard-spread-card ${isRed ? "red" : ""} ${isWild ? "wild" : ""} ${isJokerCard(c) ? "joker-card" : ""}`;
        cardEl.style.position = "absolute";
        cardEl.style.top = "12px";
        cardEl.style.margin = "0";
        cardEl.style.pointerEvents = "none";
        cardEl.style.transition = "transform 120ms ease, left 120ms ease";
        cardEl.style.boxShadow = "0 8px 18px rgba(0, 0, 0, 0.45)";
        cardEl.innerHTML = buildPlayingCardInnerHTML(c, false);
        strip.appendChild(cardEl);
    });

    document.body.appendChild(strip);

    const rect = pileContainer.getBoundingClientRect();
    const stripWidth = strip.offsetWidth || 210;
    const idealLeft = rect.right + 6;
    const left = Math.max(8, Math.min(window.innerWidth - stripWidth - 8, idealLeft));
    const top = Math.max(8, Math.min(window.innerHeight - 120, rect.top - 8));
    strip.style.left = `${Math.round(left)}px`;
    strip.style.top = `${Math.round(top)}px`;

    updateDiscardSpreadVisual(strip, discardSpreadScrollOffset);
}

window.addEventListener("pointerup", finishDiscardHold);
window.addEventListener("pointercancel", finishDiscardHold);
/* END Discard History Functions */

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

    ["lobby-mute-toggle-btn", "soundToggleBtn"].forEach((id) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.innerText = label;
        btn.style.opacity = opacity;
        btn.setAttribute("aria-pressed", String(isMuted));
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

function playShanghaiSiren() {
    if (!canPlaySound("shanghai_siren", 2100)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(480, now);
    osc.frequency.linearRampToValueAtTime(740, now + 0.32);
    osc.frequency.linearRampToValueAtTime(480, now + 0.64);
    osc.frequency.linearRampToValueAtTime(740, now + 0.96);
    osc.frequency.linearRampToValueAtTime(480, now + 1.28);
    osc.frequency.linearRampToValueAtTime(740, now + 1.6);
    osc.frequency.linearRampToValueAtTime(480, now + 2.04);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.11, now + 0.07);
    gain.gain.setValueAtTime(0.11, now + 1.65);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 2.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 2.18);
}

function playPerfectDealHorns() {
    if (!canPlaySound("perfect_deal_horns", 1500)) return;
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;
    // Two short blasts followed by a longer celebratory horn.
    for (const [offset, duration] of [[0, 0.16], [0.22, 0.16], [0.44, 0.65]]) {
        const start = now + offset;
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        filter.type = "bandpass";
        filter.frequency.value = 1150;
        filter.Q.value = 0.75;
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.13, start + 0.025);
        gain.gain.setValueAtTime(0.13, start + duration - 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
        filter.connect(gain);
        gain.connect(ctx.destination);
        for (const baseFrequency of [185, 233, 277]) {
            const frequency = baseFrequency * Math.pow(2, 2 / 12);
            for (const voice of [
                { type: "sawtooth", detune: -7, level: 0.7 },
                { type: "square", detune: 7, level: 0.3 }
            ]) {
                const osc = ctx.createOscillator();
                const voiceGain = ctx.createGain();
                osc.type = voice.type;
                osc.detune.value = voice.detune;
                osc.frequency.setValueAtTime(frequency * 0.96, start);
                osc.frequency.linearRampToValueAtTime(frequency, start + 0.025);
                voiceGain.gain.value = voice.level;
                osc.connect(voiceGain);
                voiceGain.connect(filter);
                osc.start(start);
                osc.stop(start + duration);
            }
        }
    }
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
let prevMeldCardsForAnim = new Map();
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

function animateDealCardFlight(targetEl) {
    const sourceEl = document.getElementById("draw-deck-card");
    if (!sourceEl || !targetEl) return false;

    const startRect = sourceEl.getBoundingClientRect();
    const endRect = targetEl.getBoundingClientRect();
    if (!startRect.width || !startRect.height || !endRect.width || !endRect.height) return false;

    const flyer = sourceEl.cloneNode(true);
    flyer.removeAttribute("id");
    flyer.style.position = "fixed";
    flyer.style.display = "flex";
    flyer.style.visibility = "visible";
    flyer.style.opacity = "1";
    flyer.style.left = `${startRect.left}px`;
    flyer.style.top = `${startRect.top}px`;
    flyer.style.width = `${startRect.width}px`;
    flyer.style.height = `${startRect.height}px`;
    flyer.style.margin = "0";
    flyer.style.zIndex = "9999";
    flyer.style.pointerEvents = "none";
    flyer.style.transition = "left 0.36s cubic-bezier(0.22, 1, 0.36, 1), top 0.36s cubic-bezier(0.22, 1, 0.36, 1), width 0.36s cubic-bezier(0.22, 1, 0.36, 1), height 0.36s cubic-bezier(0.22, 1, 0.36, 1)";
    document.body.appendChild(flyer);
    void flyer.offsetWidth;

    const destWidth = endRect.width;
    const destHeight = endRect.height;
    flyer.style.left = `${endRect.left + (endRect.width - destWidth) / 2}px`;
    flyer.style.top = `${endRect.top + (endRect.height - destHeight) / 2}px`;
    flyer.style.width = `${destWidth}px`;
    flyer.style.height = `${destHeight}px`;

    setTimeout(() => flyer.remove(), 390);
    return true;
}

function animateFlyingCard(direction, playerName, cardObj = null, usePileAsSource = false, targetMeldEl = null, targetOverride = null) {
    const pileEl = document.querySelector("#discard-pile .playing-card") || document.getElementById("discard-pile");
    const deckEl = document.getElementById("draw-deck-card") || document.querySelector("#active-game-board .card.deck-back");
    const playerEl = playerName === myName
        ? document.getElementById("my-hand")
        : findOpponentPodElement(playerName);

    let sourceEl = null;
    let targetEl = null;

    if (direction === "to_player") {
        sourceEl = usePileAsSource ? pileEl : deckEl;
        targetEl = targetOverride || playerEl;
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

    if (!sourceEl || !targetEl) return false;

    const startRect = sourceEl.getBoundingClientRect();
    const endRect = targetEl.getBoundingClientRect();
    if (startRect.width === 0 || startRect.height === 0 || endRect.width === 0 || endRect.height === 0) return false;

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
        flyer.setAttribute("aria-hidden", "true");
    }

    document.body.appendChild(flyer);

    const destWidth = targetOverride
        ? endRect.width
        : direction === "to_pile"
        ? (endRect.width || 82)
        : direction === "to_meld"
            ? 56
            : (playerName === myName ? 64 : 44);
    const destHeight = targetOverride
        ? endRect.height
        : direction === "to_pile"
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
    return true;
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

const handResizeState = {
    lastKey: "",
    pendingReason: null,
    pendingOptions: null,
    rafId: null,
};

function computeHandLayoutKey(state, handEl) {
    const handCount = Array.isArray(state?.players?.[myName]?.hand)
        ? state.players[myName].hand.length
        : 0;
    const groupCount = Array.isArray(handGroups) ? handGroups.length : 0;
    const isCompact = window.innerWidth <= 768 ? 1 : 0;
    return `${handCount}|${groupCount}|${isCompact}`;
}

function requestHandResize(reason = "action", options = {}) {
    handResizeState.pendingReason = reason;
    handResizeState.pendingOptions = {
        force: Boolean(options.force),
        allowSpacingUpdate: options.allowSpacingUpdate !== false,
    };
    if (handResizeState.rafId !== null) return;

    handResizeState.rafId = requestAnimationFrame(() => {
        handResizeState.rafId = null;
        const handEl = document.getElementById("my-hand");
        const state = lastKnownState;
        const reasonNow = handResizeState.pendingReason;
        const opts = handResizeState.pendingOptions || { force: false, allowSpacingUpdate: true };

        handResizeState.pendingReason = null;
        handResizeState.pendingOptions = null;

        if (!handEl || !state) return;

        const nextKey = computeHandLayoutKey(state, handEl);
        if (reasonNow === "forced" || opts.force || nextKey !== handResizeState.lastKey) {
            fitHandRowToContainer(handEl, {
                force: reasonNow === "forced" || opts.force,
                allowSpacingUpdate: opts.allowSpacingUpdate,
            });
            handResizeState.lastKey = nextKey;
        }
    });
}

function fitHandRowToContainer(handContainer, options = {}) {
    if (!handContainer) return;

    const { force = false, allowSpacingUpdate = true } = options;
    const clusters = Array.from(handContainer.querySelectorAll(".hand-group-cluster"));
    const allCards = Array.from(handContainer.querySelectorAll(".playing-card"));
    if (allCards.length === 0) return;

    if (!handContainer.dataset.layoutInitialized || (force && allowSpacingUpdate)) {
        handContainer.dataset.layoutInitialized = "true";

        handContainer.style.display = "flex";
        handContainer.style.flexWrap = "wrap";
        handContainer.style.justifyContent = "center";
        handContainer.style.alignItems = "flex-start";
        handContainer.style.alignContent = "flex-start";
        handContainer.style.gap = "6px 6px";
    }

    const controlsEl = document.getElementById("player-controls-container");
    const myPlayer = lastKnownState?.players?.[myName];
    const notLaidDown = !Boolean(myPlayer && myPlayer.has_laid_down);

    const uniqueRowTops = [];
    clusters.forEach((cl) => {
        const top = Math.round(cl.getBoundingClientRect().top);
        if (!uniqueRowTops.some(t => Math.abs(t - top) <= 20)) {
            uniqueRowTops.push(top);
        }
    });

    const needsTwoRows = notLaidDown && uniqueRowTops.length > 1;
    const rowStateKey = `${notLaidDown ? 1 : 0}:${needsTwoRows ? 2 : 1}`;
    const nextMinHeight = needsTwoRows ? "210px" : "126px";
    const nextMarginTop = needsTwoRows ? "-14px" : "0px";

    handContainer.style.height = "auto";
    handContainer.style.maxHeight = "none";
    handContainer.style.overflow = "visible";

    if (handContainer.dataset.lastRowStateKey !== rowStateKey) {
        handContainer.dataset.lastRowStateKey = rowStateKey;
        if (handContainer.style.minHeight !== nextMinHeight) {
            handContainer.style.minHeight = nextMinHeight;
        }
        if (controlsEl) {
            controlsEl.style.position = "relative";
            controlsEl.style.zIndex = "5";
            controlsEl.style.transition = "none";
            if (controlsEl.style.marginTop !== nextMarginTop) {
                controlsEl.style.marginTop = nextMarginTop;
            }
            controlsEl.style.transform = "translateY(0px)";
        }
    }
}

let pendingNewGroup = false;

function syncHandGroupCategories() {
    const previous = handGroupCategories;
    const next = handGroups.map(group => ({ keys: [...group], type: "" }));
    const matches = [];
    next.forEach((group, nextIndex) => {
        const keys = new Set(group.keys);
        previous.forEach((old, oldIndex) => {
            const overlap = old.keys.filter(key => keys.has(key)).length;
            if (overlap) matches.push({ nextIndex, oldIndex, overlap });
        });
    });
    matches.sort((a, b) => b.overlap - a.overlap);
    const usedNext = new Set();
    const usedOld = new Set();
    for (const match of matches) {
        if (usedNext.has(match.nextIndex) || usedOld.has(match.oldIndex)) continue;
        next[match.nextIndex].type = previous[match.oldIndex].type;
        usedNext.add(match.nextIndex);
        usedOld.add(match.oldIndex);
    }
    handGroupCategories = next;
}

function applyGroupSpacing(row, indices, hand, category) {
    row.classList.toggle("run-group", category === "Run");
    row.classList.toggle("set-group", category === "Set");
    row.classList.toggle("discard-group", category === "Discard");
    const cards = Array.from(row.querySelectorAll(".playing-card"));
    const groupCards = indices.map(index => hand[index]);
    if (category === "Set") {
        cards.forEach((el, index) => {
            if (!index) return;
            const a = groupCards[index - 1], b = groupCards[index];
            if (a && b && !isWildCard(a) && !isWildCard(b) && getRunCardValue(a) !== getRunCardValue(b)) {
                el.style.setProperty("--run-gap", "14px");
            }
        });
    }
    if (category !== "Run") return;

    const natural = groupCards.map(card => card && !isWildCard(card) ? getRunCardValue(card) : undefined);
    const naturalRanks = natural.filter(value => value !== undefined);
    let direction = -1;
    for (let i = 1; i < naturalRanks.length; i++) {
        if (naturalRanks[i] !== naturalRanks[i - 1]) {
            direction = Math.sign(naturalRanks[i] - naturalRanks[i - 1]);
            break;
        }
    }
    row.dataset.runDirection = String(direction);
    const ranks = [...natural];
    groupCards.forEach((card, index) => {
        if (!card || !isWildCard(card)) return;
        const key = cardInstanceKeys[indices[index]];
        const previous = ranks.slice(0, index).findLast(value => value !== undefined);
        const following = natural.slice(index + 1).find(value => value !== undefined);
        const inferred = previous !== undefined ? previous + direction : following !== undefined ? following - direction : undefined;
        const autoRank = inferred >= 3 && inferred <= 14 ? inferred : undefined;
        ranks[index] = handRunWildRanks.get(key) ?? autoRank;
    });
    cards.forEach((el, index) => {
        if (ranks[index] !== undefined) el.dataset.runRank = String(ranks[index]);
        if (!index) return;
        const a = ranks[index - 1], b = ranks[index];
        const previous = groupCards[index - 1], current = groupCards[index];
        if (a === undefined || b === undefined || !previous || !current) return;
        if (!isWildCard(previous) && !isWildCard(current) && previous.suit !== current.suit) return;
        if (Math.sign(b - a) !== direction) return;
        const missing = Math.abs(b - a) - 1;
        if (missing > 0) el.style.setProperty("--run-gap", `${Math.min(missing, 4) * 14}px`);
    });
}

// A wild dropped into a wide run gap takes the rank nearest the pointer.
function setRunWildRankFromDrop(row, key, clientX) {
    const hand = lastKnownState?.players?.[myName]?.hand || [];
    const card = hand[cardInstanceKeys.indexOf(key)];
    if (!card || !isWildCard(card)) return;
    handRunWildRanks.delete(key);
    if (!row?.classList.contains("run-group") || !Number.isFinite(clientX)) return;
    const cards = Array.from(row.querySelectorAll(".playing-card"))
        .filter(el => el.dataset.cardKey !== key && el.dataset.runRank);
    for (let i = 1; i < cards.length; i++) {
        const left = cards[i - 1], right = cards[i];
        const a = Number(left.dataset.runRank), b = Number(right.dataset.runRank);
        const missing = Math.abs(b - a) - 1;
        const leftCard = hand[cardInstanceKeys.indexOf(left.dataset.cardKey)];
        const rightCard = hand[cardInstanceKeys.indexOf(right.dataset.cardKey)];
        if (missing <= 0 || Math.sign(b - a) !== Number(row.dataset.runDirection) ||
            (!isWildCard(leftCard) && !isWildCard(rightCard) && leftCard?.suit !== rightCard?.suit)) continue;
        const leftRect = left.getBoundingClientRect(), rightRect = right.getBoundingClientRect();
        const start = leftRect.left + Math.min(leftRect.width, 46) / 2;
        const end = rightRect.left + Math.min(rightRect.width, 46) / 2;
        if (end <= start || clientX < start || clientX >= end) continue;
        const slot = Math.min(missing - 1, Math.floor((clientX - start) / (end - start) * missing));
        handRunWildRanks.set(key, a + Math.sign(b - a) * (slot + 1));
        return;
    }
}

function normalizeHandGroups() {
    if (!Array.isArray(handGroups)) {
        handGroups = [];
        return;
    }
    handGroups = handGroups
        .filter(grp => Array.isArray(grp) && grp.length > 0)
        .map(grp => Array.from(new Set(grp)));
}

function toggleCardSelection(cardEl, index) {
    if (!Number.isInteger(index) || index < 0) return;

    const hand = lastKnownState?.players?.[myName]?.hand || [];
    const instKey = cardInstanceKeys[index] || (hand[index] ? cardKey(hand[index]) : null);

    // If "+ New Group" was armed with no cards selected yet, start a new group with this card
    if (pendingNewGroup && instKey) {
        clearNewCardHighlights();
        pendingNewGroup = false;
        for (const grp of handGroups) {
            const existingIdx = grp.indexOf(instKey);
            if (existingIdx !== -1) {
                grp.splice(existingIdx, 1);
            }
        }
        handGroups = handGroups.filter(grp => grp.length > 0);
        handGroups.push([instKey]);
        normalizeHandGroups();
        selectedIndices.clear();
        if (lastKnownState) {
            renderGame(lastKnownState, { resizeHand: true, resizeReason: "group-change", forceResize: true });
        }
        return;
    }

    if (selectedIndices.has(index)) {
        selectedIndices.delete(index);
        cardEl?.classList.remove("selected");
    } else {
        selectedIndices.add(index);
        cardEl?.classList.add("selected");
    }

    // Keep "+ New Group (N)" label and laydown/table-play state in sync
    if (lastKnownState) {
        renderGame(lastKnownState, { skipHandResize: true });
    }
}

function handleNewGroupAction() {
    const hand = (lastKnownState && lastKnownState.players && lastKnownState.players[myName] && lastKnownState.players[myName].hand) || [];
    if (selectedIndices.size > 0) {
        const keysToMove = [];
        const sortedIndices = Array.from(selectedIndices).sort((a, b) => a - b);
        for (const idx of sortedIndices) {
            const k = cardInstanceKeys[idx] || (hand[idx] ? cardKey(hand[idx]) : null);
            if (k && !keysToMove.includes(k)) {
                keysToMove.push(k);
            }
        }
        if (keysToMove.length > 0) {
            clearNewCardHighlights();
            for (const grp of handGroups) {
                for (let i = grp.length - 1; i >= 0; i--) {
                    if (keysToMove.includes(grp[i])) {
                        grp.splice(i, 1);
                    }
                }
            }
            handGroups.push(keysToMove);
            normalizeHandGroups();
            pendingNewGroup = false;
            selectedIndices.clear();
            renderGame(lastKnownState, { resizeHand: true, resizeReason: "group-change", forceResize: true });
        }
        return;
    }

    pendingNewGroup = !pendingNewGroup;
    renderGameCurrentState();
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
        const visibleMidpoint = rect.left + Math.min(rect.width, 46) * 0.5;
        if (x < visibleMidpoint) {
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

// Drag events can skip a row's dragleave when crossing overlapping cards.
// Clear the previous row as soon as the pointer enters a different target.
document.addEventListener("dragover", (e) => {
    if (!draggingHandCardKey && !activeDraggedCardKey) return;
    const target = e.target instanceof Element ? e.target : null;
    const row = target?.closest(".hand-group-cards-row") || null;
    document.querySelectorAll(".hand-insert-marker").forEach(marker => {
        const previousRow = marker.closest(".hand-group-cards-row");
        if (previousRow && previousRow !== row) clearReorderIndicators(previousRow);
    });
    const cluster = target?.closest(".hand-group-cluster") || null;
    document.querySelectorAll(".hand-group-cluster.drag-over").forEach(el => {
        if (el !== cluster) el.classList.remove("drag-over");
    });
}, true);

function updateReorderShiftPreview(rowEl, clientX, draggedKey) {
    if (!rowEl) return;
    if (typeof clientX === "number" && Number.isFinite(clientX) && clientX !== 0) {
        lastHandDragClientX = clientX;
    }

    if (getComputedStyle(rowEl).position === "static") {
        rowEl.style.position = "relative";
    }

    const others = Array.from(rowEl.querySelectorAll(".playing-card"))
        .filter(el => el.dataset.cardKey !== draggedKey);
    const nextIdx = getTargetSlotInRow(rowEl, lastHandDragClientX, draggedKey);
    reorderInsertIndex = nextIdx;

    let marker = rowEl.querySelector(".hand-insert-marker");
    if (!marker) {
        marker = document.createElement("div");
        marker.className = "hand-insert-marker";
        rowEl.appendChild(marker);
    }

    const rowRect = rowEl.getBoundingClientRect();
    let targetPageX;
    if (others.length === 0) {
        targetPageX = rowRect.left + rowRect.width / 2;
    } else if (nextIdx <= 0) {
        targetPageX = others[0].getBoundingClientRect().left - 4;
    } else if (nextIdx >= others.length) {
        targetPageX = others[others.length - 1].getBoundingClientRect().right + 4;
    } else {
        const prevRect = others[nextIdx - 1].getBoundingClientRect();
        const currRect = others[nextIdx].getBoundingClientRect();
        targetPageX = prevRect.right <= currRect.left
            ? (prevRect.right + currRect.left) / 2
            : currRect.left - 2;
    }

    const localLeft = Math.max(2, Math.min(rowRect.width - 2, targetPageX - rowRect.left));
    marker.style.cssText = [
        "position: absolute",
        `left: ${Math.round(localLeft)}px`,
        "top: 6px",
        "width: 4px",
        "height: 84px",
        "transform: translateX(-50%)",
        "background: #f1c40f",
        "box-shadow: 0 0 10px rgba(241, 196, 15, 0.95)",
        "border-radius: 999px",
        "pointer-events: none",
        "z-index: 60"
    ].join(";");
}
/* END Cards Shifting during Reorder */

function getHandIndicesForGroup(groupIdx, hand) {
    if (
        groupIdx === null ||
        groupIdx === undefined ||
        !Array.isArray(hand) ||
        !Array.isArray(handGroups[groupIdx])
    ) {
        return [];
    }

    const keyToIdx = new Map();
    hand.forEach((c, idx) => {
        const k = cardInstanceKeys[idx] || cardKey(c);
        if (!keyToIdx.has(k)) {
            keyToIdx.set(k, idx);
        }
    });

    return handGroups[groupIdx]
        .map(k => keyToIdx.get(k))
        .filter(idx => typeof idx === "number" && idx >= 0 && idx < hand.length);
}

function syncHandGroupsWithHand(hand) {
    if (!Array.isArray(hand)) {
        handGroups = [];
        cardInstanceKeys = [];
        return;
    }

    const usedKeys = new Set();
    const nextKeys = hand.map((card, index) => {
        const base = cardKey(card);
        const existingKey = cardInstanceKeys[index];
        if (existingKey && existingKey.split("#")[0] === base && !usedKeys.has(existingKey)) {
            usedKeys.add(existingKey);
            return existingKey;
        }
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

function rememberPendingDiscardInstance(cardIndex) {
    const hand = lastKnownState?.players?.[myName]?.hand;
    if (!Array.isArray(hand) || !Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= hand.length) {
        pendingDiscardInstance = null;
        return;
    }
    pendingDiscardInstance = {
        index: cardIndex,
        handLength: hand.length,
        requestedAt: Date.now(),
    };
}

function reconcilePendingDiscardInstance(state) {
    if (!pendingDiscardInstance) return;
    if (Date.now() - pendingDiscardInstance.requestedAt > 5000) {
        pendingDiscardInstance = null;
        return;
    }

    const event = state?.recent_event;
    const hand = state?.players?.[myName]?.hand;
    const isOurConfirmedDiscard =
        (event?.kind === "DISCARD" || event?.type === "DISCARD") &&
        (event?.player === myName || event?.actor === myName) &&
        Array.isArray(hand) &&
        hand.length === pendingDiscardInstance.handLength - 1 &&
        cardInstanceKeys.length === pendingDiscardInstance.handLength;

    if (!isOurConfirmedDiscard) return;

    cardInstanceKeys.splice(pendingDiscardInstance.index, 1);
    pendingDiscardInstance = null;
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

    clearNewCardHighlights();
    const clampedSlot = Math.max(0, Math.min(slotIndex ?? otherOrigIndices.length, otherOrigIndices.length));
    const [movedGroup] = handGroups.splice(fromGroupIdx, 1);

    const remainingInVisualOrder = otherOrigIndices
        .map(origIdx => origIdx > fromGroupIdx ? origIdx - 1 : origIdx)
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

    clearNewCardHighlights();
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

function moveCardToGroup(cardKeysToMove, targetGroupIndex, insertAtIndex = null) {
    const keysList = Array.isArray(cardKeysToMove)
        ? cardKeysToMove.filter(Boolean)
        : (cardKeysToMove ? [cardKeysToMove] : []);
    if (keysList.length === 0 || !lastKnownState?.players?.[myName]) return;

    const hand = lastKnownState.players[myName].hand || [];
    if (hand.length === 0) return;

    clearNewCardHighlights();
    syncHandGroupsWithHand(hand);
    const moveSet = new Set(keysList);
    const targetGroup = handGroups[targetGroupIndex] || null;
    const groupsBeforeTarget = handGroups
        .slice(0, Math.max(0, targetGroupIndex))
        .filter((grp) => grp.some((key) => !moveSet.has(key)))
        .length;

    for (let g = 0; g < handGroups.length; g++) {
        handGroups[g] = handGroups[g].filter((k) => !moveSet.has(k));
    }

    const nonEmptyGroups = handGroups.filter((grp) => grp.length > 0);
    const survivingTargetIndex = targetGroup ? nonEmptyGroups.indexOf(targetGroup) : -1;
    const intendedTargetIndex = survivingTargetIndex >= 0 ? survivingTargetIndex : groupsBeforeTarget;
    const clampedTarget = Math.max(0, Math.min(intendedTargetIndex, nonEmptyGroups.length));

    if (!nonEmptyGroups[clampedTarget]) {
        nonEmptyGroups.splice(clampedTarget, 0, []);
    }

    const targetArr = nonEmptyGroups[clampedTarget];
    const dedupedKeys = keysList.filter((k) => !targetArr.includes(k));

    if (typeof insertAtIndex === "number" && Number.isFinite(insertAtIndex)) {
        const clampedSlot = Math.max(0, Math.min(Math.round(insertAtIndex), targetArr.length));
        targetArr.splice(clampedSlot, 0, ...dedupedKeys);
    } else {
        targetArr.push(...dedupedKeys);
    }

    handGroups = nonEmptyGroups.filter((grp) => grp.length > 0);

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
    window._pendingReorderHand = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));
    window._pendingReorderUntil = Date.now() + 1500;
    previousHandSnapshot = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));

    const handContainerEl = document.getElementById("my-hand");
    if (handContainerEl) {
        delete handContainerEl.dataset.lastRenderKey;
        delete handContainerEl.dataset.lastHandGroupsKey;
    }

    clearMultiCardDragState();
    selectedIndices.clear();
    syncHandGroupsWithHand(reorderedHand);
    renderGame(lastKnownState, { resizeHand: true, resizeReason: "group-change", forceResize: true });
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

    clearNewCardHighlights();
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

    const handContainerEl = document.getElementById("my-hand");
    if (handContainerEl) {
        delete handContainerEl.dataset.lastRenderKey;
        delete handContainerEl.dataset.lastHandGroupsKey;
    }

    renderGame(lastKnownState, { resizeHand: true, resizeReason: "group-change", forceResize: true });

    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: reorderedHand });
    }
}

function attachGroupSplitHover(cardsRowEl, groupIdx, groupCardCount) {
    if (!cardsRowEl || groupCardCount < 2) return;

    cardsRowEl.querySelectorAll(".group-split-guide").forEach(el => el.remove());

    const SHOW_DELAY_MS = 900;

    const splitGuideEl = document.createElement("button");
    splitGuideEl.type = "button";
    splitGuideEl.className = "group-split-guide";
    splitGuideEl.title = "Split group here";
    splitGuideEl.style.cssText = [
        "display: none",
        "position: absolute",
        "top: -18px",
        "bottom: 0",
        "left: 0px",
        "width: 0",
        "height: auto",
        "margin: 0",
        "padding: 0",
        "border: none",
        "border-radius: 0",
        "background: transparent",
        "box-shadow: none",
        "cursor: pointer",
        "z-index: 80",
        "overflow: visible",
        "transform: none !important"
    ].join(";");

    splitGuideEl.innerHTML =
        `<span style="position:absolute;top:18px;bottom:0;left:0;width:0;transform:translateX(-50%);` +
        `border-left:2px dashed rgba(241,196,15,0.95);pointer-events:none;"></span>` +
        `<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" ` +
        `style="position:absolute;top:0;left:0;transform:translateX(-50%);` +
        `color:#0b0f14;filter:drop-shadow(0 0 4px rgba(250,204,21,0.95)) drop-shadow(0 0 1.5px rgba(250,204,21,0.9));` +
        `overflow:visible;pointer-events:none;">` +
        `<g transform="translate(12 12) rotate(90) translate(-12 -12)">` +
        `<path d="M10.8 12L4.2 8.9a1.25 1.25 0 0 1 1-2.3L12 11.0l6.8-3.7a1.25 1.25 0 0 1 1 2.3L13.2 12l6.6 3.1a1.25 1.25 0 0 1-1 2.3L12 13.0l-6.8 3.7a1.25 1.25 0 0 1-1-2.3L10.8 12z" ` +
        `fill="currentColor"/>` +
        `<circle cx="5.2" cy="8.7" r="2.15" fill="none" stroke="currentColor" stroke-width="1.85"/>` +
        `<circle cx="5.2" cy="15.3" r="2.15" fill="none" stroke="currentColor" stroke-width="1.85"/>` +
        `<circle cx="12" cy="12" r="1.15" fill="#facc15"/>` +
        `</g></svg>`;

    if (getComputedStyle(cardsRowEl).position === "static") {
        cardsRowEl.style.position = "relative";
    }
    cardsRowEl.style.overflow = "visible";
    cardsRowEl.appendChild(splitGuideEl);

    let showTimer = null;
    let pendingBoundary = null;

    const clearShowTimer = () => {
        if (showTimer) {
            clearTimeout(showTimer);
            showTimer = null;
        }
        pendingBoundary = null;
    };

    const hideGuide = () => {
        clearShowTimer();
        splitGuideEl.style.display = "none";
        delete splitGuideEl.dataset.splitIndex;
        delete cardsRowEl.dataset.hoverSplitIndex;
    };

    const applyBoundary = (boundary) => {
        splitGuideEl.dataset.splitIndex = String(boundary.splitIndex);
        cardsRowEl.dataset.hoverSplitIndex = String(boundary.splitIndex);
        splitGuideEl.style.left = `${boundary.localLeft}px`;
        splitGuideEl.style.display = "block";
    };

    splitGuideEl.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const splitIdx = Number(splitGuideEl.dataset.splitIndex);
        hideGuide();
        if (Number.isInteger(splitIdx) && splitIdx > 0 && splitIdx < groupCardCount) {
            splitHandGroupAt(groupIdx, splitIdx);
        }
    });

    cardsRowEl.addEventListener("pointermove", (e) => {
        if (activeDraggedGroupIdx !== null || activeDraggedCardKey) {
            hideGuide();
            return;
        }
        const boundary = findGroupSplitBoundary(cardsRowEl, e.clientX, 16);
        if (!boundary) {
            hideGuide();
            return;
        }

        if (splitGuideEl.style.display === "block" && cardsRowEl.dataset.hoverSplitIndex === String(boundary.splitIndex)) {
            splitGuideEl.style.left = `${boundary.localLeft}px`;
            return;
        }

        if (pendingBoundary && pendingBoundary.splitIndex === boundary.splitIndex && showTimer) {
            pendingBoundary = boundary;
            return;
        }

        clearShowTimer();
        pendingBoundary = boundary;
        showTimer = setTimeout(() => {
            const target = pendingBoundary;
            showTimer = null;
            pendingBoundary = null;
            if (target) {
                applyBoundary(target);
            }
        }, SHOW_DELAY_MS);
    });

    cardsRowEl.addEventListener("pointerleave", (e) => {
        if (e.relatedTarget === splitGuideEl || splitGuideEl.contains(e.relatedTarget)) return;
        hideGuide();
    });
}

function findGroupSplitBoundary(rowEl, clientX, hitRadiusPx = 22) {
    if (!rowEl || typeof clientX !== "number" || !Number.isFinite(clientX)) return null;
    const cards = Array.from(rowEl.querySelectorAll(".playing-card"));
    if (cards.length < 2) return null;

    const rowRect = rowEl.getBoundingClientRect();
    let best = null;

    for (let i = 1; i < cards.length; i++) {
        const prevRect = cards[i - 1].getBoundingClientRect();
        const currRect = cards[i].getBoundingClientRect();

        // Overlapping cards meet at the right card's left edge; non-overlapping meet at the midpoint.
        const seamX = prevRect.right > currRect.left
            ? currRect.left
            : (prevRect.right + currRect.left) / 2;

        const dist = Math.abs(clientX - seamX);
        if (dist <= hitRadiusPx && (!best || dist < best.dist)) {
            best = {
                splitIndex: i,
                seamX,
                localLeft: Math.round(seamX - rowRect.left),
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

    clearNewCardHighlights();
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

function clearMultiCardDragState() {
    activeDraggedCardKey = null;
    activeDraggedFromIndex = null;
    activeDraggedCardKeys = [];
    activeDraggedFromIndices = [];
    activeDraggedGroupIdx = null;
    draggingHandCardKey = null;
    reorderInsertIndex = null;
    lastHandDragClientX = null;
    removeFloatingCardGhost();
    removeFloatingGroupGhost();

    document.querySelectorAll(".playing-card").forEach((el) => {
        el.style.opacity = "";
        el.style.transform = "";
        el.classList.remove("is-dragging-reorder", "dragging-hidden-slot", "shift-left", "shift-right");
    });
    document.querySelectorAll(".hand-group-cluster.drag-over, .hand-group-cluster.dragging-group").forEach((el) => {
        el.classList.remove("drag-over", "dragging-group");
    });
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

        const inlineLaydownEl = document.getElementById("inline-laydown-container");
        if (inlineLaydownEl) {
            inlineLaydownEl.style.display = "none";
        }

        const cleanup = (result) => {
            modal.style.display = "none";
            highBtn.onclick = null;
            lowBtn.onclick = null;
            if (resetBtn) resetBtn.onclick = null;
            submitBtn.onclick = null;
            cancelBtn.onclick = null;
            if (typeof renderGameCurrentState === "function") {
                renderGameCurrentState();
            }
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

function isWildPlacementModalOpen() {
    const wildModal = document.getElementById("wild-placement-modal");
    if (!wildModal) return false;
    const style = window.getComputedStyle(wildModal);
    return style.display !== "none" && style.visibility !== "hidden";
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
            // Aces are high (14) — never map a wild slot above 14
            if (slotRank <= 14) {
                wildSlotIndexMap.set(slotRank, i);
            }
        }
    }

    const reclaimedIndices = new Set();
    for (const pCard of (playedCards || [])) {
        const pVal = getRunCardValue(pCard);
        const pSuit = String(pCard.suit ?? "").trim().toLowerCase();
        if (pVal !== undefined && pVal <= 14 && !isWildCard(pCard) && pSuit === targetSuit) {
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
    if (!canActOnTurn(lastKnownState, myName, true)) return;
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
    const activeFront = getActiveCardFrontTheme();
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
        label.innerText = `${groupType} ${meldIdx + 1}`;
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
                const slotSuit = c.suit === "♡" ? "♥" : (c.suit === "♢" ? "♦" : c.suit);

                const inkColor = isWild
                    ? (activeFront.inkBlack || (isRed ? "#d63031" : "#222"))
                    : (isRed ? (activeFront.inkRed || "#e74c3c") : (activeFront.inkBlack || "#f5f6fa"));

                slot.style.background = isWild
                    ? (activeFront.wildBg || "#fff9db")
                    : (activeFront.bg || (isRed ? "#fff" : "#2f3640"));
                slot.style.border = isWild
                    ? `1px solid ${activeFront.wildBorder || "#f1c40f"}`
                    : `1px solid ${activeFront.border || "#718093"}`;
                slot.style.boxShadow = activeFront.frame
                    ? `inset 0 0 0 1px ${activeFront.frame}`
                    : "none";
                slot.style.color = inkColor;
                slot.style.flexDirection = "column";
                slot.style.fontWeight = "bold";

                slot.innerHTML = isJokerCard(c)
                    ? `<div style="font-size:9px; color:${inkColor};">JOKER</div>`
                    : `<div style="font-size:9px; color:${inkColor};">${labelVal}</div><div style="font-size:14px; color:${inkColor};">${slotSuit}</div>`;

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
            if (activeDraggedFromIndex !== null || activeDraggedGroupIdx !== null) {
                e.preventDefault();
                meldGroup.style.borderColor = "#2ecc71";
                meldGroup.style.background = "rgba(46, 204, 113, 0.14)";
            }
        };

        meldGroup.ondrop = (e) => {
            e.preventDefault();
            e.stopPropagation();
            meldGroup.style.borderColor = "rgba(241, 196, 15, 0.3)";
            meldGroup.style.background = "rgba(255,255,255,0.05)";

            let indicesToAssign = [];
            if (activeDraggedGroupIdx !== null && activeDraggedGroupIdx !== undefined) {
                indicesToAssign = getHandIndicesForGroup(activeDraggedGroupIdx, myData.hand || []);
            } else if (activeDraggedFromIndex !== null && activeDraggedFromIndex !== undefined) {
                indicesToAssign = selectedIndices.has(activeDraggedFromIndex)
                    ? Array.from(selectedIndices).sort((a, b) => a - b)
                    : [activeDraggedFromIndex];
            } else {
                return;
            }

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
            activeDraggedGroupIdx = null;
            activeDraggedCardKey = null;
            renderGameCurrentState();

            if (overflowCount > 0) {
                alert(`${groupType} ${meldIdx + 1} only has ${meldSize} slots (${emptySlots.length} open). ${overflowCount} extra card${overflowCount === 1 ? "" : "s"} stayed in your hand.`);
            }
        };

        meldGroup.ondragleave = (e) => {
            if (!meldGroup.contains(e.relatedTarget)) {
                meldGroup.style.borderColor = "rgba(241, 196, 15, 0.3)";
                meldGroup.style.background = "rgba(255,255,255,0.05)";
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

    if (!canActOnTurn(lastKnownState, myName, true)) {
        alert("Wait for your turn after drawing to lay down a contract.");
        return;
    }
    sendAction("SUBMIT_LAYDOWN", { contract: contractPayload });
    selectedIndices.clear();
    clearNewCardHighlights();
    if (lastKnownState) renderGame(lastKnownState, { resizeHand: true, resizeReason: "laydown" });
}

function startInlineTablePlay() {
    if (!canActOnTurn(lastKnownState, myName, true)) return;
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
    if (!canActOnTurn(lastKnownState, myName, true)) return;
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
    if (targetMeld && targetMeld.type === "Run" && cardsToPlay.some(isWildCard)) {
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
    if (lastKnownState) renderGame(lastKnownState, { resizeHand: true, resizeReason: "table-play" });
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

function showConnectionScreen(title, detail) {
    const screen = document.getElementById("connection-screen");
    if (!screen) return;
    document.getElementById("connection-title").textContent = title;
    document.getElementById("connection-detail").textContent = detail;
    screen.style.display = "flex";
}

function hideConnectionScreen() {
    const screen = document.getElementById("connection-screen");
    if (screen) screen.style.display = "none";
}

async function waitForGameServer() {
    const started = Date.now();
    const healthUrl = `${RENDER_WS_BASE.replace(/^ws/, "http")}/health`;
    showConnectionScreen("Connecting to server", "Checking the game server. It may take a moment to wake up.");
    while (true) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 65000);
        try {
            const response = await fetch(healthUrl, { signal: controller.signal, cache: "no-store" });
            if (response.ok && (await response.json()).status === "ready") {
                hideConnectionScreen();
                const setup = document.getElementById("setup");
                if (setup) setup.style.display = "";
                return;
            }
        } catch (err) {
            // A sleeping server or a temporary connection failure can be retried.
        } finally {
            clearTimeout(timeout);
        }
        showConnectionScreen("Connecting to server", Date.now() - started > 15000
            ? "The server may be waking up. Retrying automatically."
            : "Waiting for the game server. Retrying automatically.");
        await new Promise(resolve => setTimeout(resolve, 3000));
    }
}

document.addEventListener("DOMContentLoaded", waitForGameServer);

function resetClientGameState() {
    selectedIndices.clear();
    pendingDiscardInstance = null;
    isSpinningActive = false;
    isLaydownActive = false;
    assignedHandIndices = {};
    lastKnownState = null;
    isTablePlayActive = false;
    animatedRoundKey = null;
    restoreRoundEndOnNextRender = false;
    playedRoundCheerKey = null;
    previousHandSnapshot = null;
    newCardCounts = new Map();
    newCardIndices = new Set();
    handGroups = [];
    handGroupCategories = [];
    handRunWildRanks.clear();
    cardInstanceKeys = [];
    visibleGroupsWithOrigIdx = [];
    pendingAutoNewGroupKeys = [];
    const handElOnReset = document.getElementById("my-hand");
    if (handElOnReset) {
        delete handElOnReset.dataset.lastRenderKey;
        delete handElOnReset.dataset.lastGroupSignature;
        delete handElOnReset.dataset.appliedOverlapTier;
        delete handElOnReset.dataset.layoutInitialized;
    }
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
    prevMeldCardsForAnim = new Map();
    prevTurnPlayerForAnim = null;
    prevCountdownKeyForSound = null;
    prevTurnForChime = null;
    window._pregameOrderState = null;
    clearDealSequenceAnimation();
    lastAnimatedDealKey = null;
    dealAnimFinishedAtMs = 0;
    revealedDealSeq = null;
    lastHandledStateSeq = null;
    window.__lastCleanDealSeq = null;
    window.__lastRenderedEventKey = null;
    handResizeState.lastKey = "";
    handResizeState.pendingReason = null;
    handResizeState.pendingOptions = null;
    document.querySelectorAll(".out-stamp.stamp-clean-deal, .clean-deal-deck-flyer").forEach((el) => el.remove());
    resetDiscardPilePreview();
    resetShanghaiForNewDiscard();

    if (stampClearTimer) {
        clearTimeout(stampClearTimer);
        stampClearTimer = null;
    }
    recentCueTimes.clear();
    document.querySelectorAll(".out-stamp").forEach(el => el.remove());
}

function startNewGameLobby(requestNewLobby = true) {
    hideConnectionScreen();
    sessionStorage.removeItem("shanghai_room_id");
    const activeBackSlug = requestNewLobby ? (getSavedCardBackSlug() || document.body?.dataset?.cardBack || null) : null;
    preserveCardBackOnNextConnect = Boolean(activeBackSlug);

    const activeFrontSlug = requestNewLobby ? (getSavedCardFrontSlug() || document.body?.dataset?.cardFront || null) : null;
    preserveCardFrontOnNextConnect = Boolean(activeFrontSlug);

    if (requestNewLobby && ws && ws.readyState === WebSocket.OPEN) {
        sendAction("NEW_GAME");
    }

    const socketToClose = ws;
    ws = null;
    if (socketToClose) {
        socketToClose.onclose = null;
        socketToClose.onmessage = null;
        if (!requestNewLobby) {
            try { socketToClose.close(1000, "Leaving game"); } catch (err) {}
        } else {
        setTimeout(() => {
            try {
                socketToClose.close(1000, "Starting new game");
            } catch (err) {}
        }, 80);
        }
    }

    myName = "";
    resetClientGameState();
    clearSavedCardBackStorage();
    clearSavedCardFrontStorage();

    if (!requestNewLobby) {
        resetCardBackToFirst();
        resetCardFrontToFirst();
    }

    if (activeBackSlug) {
        applyCardBackTheme(activeBackSlug);
    }
    if (activeFrontSlug) {
        applyCardFrontTheme(activeFrontSlug);
    }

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
    const roomId = sessionStorage.getItem("shanghai_room_id") || "family";

    if (preserveCardBackOnNextConnect) {
        const slugToKeep = getSavedCardBackSlug();
        if (slugToKeep) applyCardBackTheme(slugToKeep);
        else resetCardBackToFirst();
    } else {
        resetCardBackToFirst();
    }
    if (preserveCardFrontOnNextConnect) {
        const frontToKeep = getSavedCardFrontSlug();
        if (frontToKeep) applyCardFrontTheme(frontToKeep);
        else resetCardFrontToFirst();
    } else {
        resetCardFrontToFirst();
    }
    preserveCardBackOnNextConnect = false;
    preserveCardFrontOnNextConnect = false;

    const setupEl = document.getElementById("setup");
    const gameEl = document.getElementById("game");
    const lobbyEl = document.getElementById("lobby-container");
    const displayNameEl = document.getElementById("display-name");
    const statusEl = document.getElementById("status-msg");

    if (setupEl) setupEl.style.display = "none";
    if (gameEl) gameEl.style.display = "none";
    if (lobbyEl) lobbyEl.style.display = "none";
    showConnectionScreen("Connecting to table", "Waiting for the game server to send the current table state.");
    const setupMessage = document.getElementById("setup-connection-message");
    if (setupMessage) setupMessage.textContent = "";
    if (displayNameEl) displayNameEl.textContent = candidateName;
    if (statusEl) {
        statusEl.textContent = "Connecting to table (waking server if idle)...";
    }

    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
    }

    let rejectedByServer = false;
    let receivedGameState = false;
    const wsUrl = `${RENDER_WS_BASE}/ws/${encodeURIComponent(roomId)}/${encodeURIComponent(candidateName)}`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        if (isLocalHost) sendAction("SANDBOX_STATUS");
        if (statusEl) {
            statusEl.innerHTML = `Connected as <strong style="color:#f1c40f;">${candidateName}</strong>`;
        }
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            if (data.type === "GAME_STATE" && !receivedGameState) {
                receivedGameState = true;
                hideConnectionScreen();
                if (gameEl) gameEl.style.display = "flex";
            }
            if (data.type === "LEFT_GAME") {
                startNewGameLobby(false);
                if (data.joinLobby) {
                    sessionStorage.setItem("shanghai_room_id", data.roomId);
                    if (inputEl) inputEl.value = candidateName;
                    connect();
                }
                return;
            }
            if (data.type === "GAME_STATE" && data.state?.room_id) {
                sessionStorage.setItem("shanghai_room_id", data.state.room_id);
            }
            if (data.resumed && (data.state?.status === "ROUND_END" || data.state?.status === "GAME_OVER")) {
                animatedRoundKey = null;
                restoreRoundEndOnNextRender = true;
            }
            if (data.type === "DEAL_METER_RESULT") {
                showDealMeterOutcome(data.stoppedValue, data.targetValue, data.isClean === true);
                return;
            }
            if (data.type === "SANDBOX_STATUS") {
                localSandboxEnabled = data.enabled === true;
                updateSandboxSettingsControl();
                return;
            }
            if (data.type === "NEW_LOBBY_READY") {
                return;
            }
            if (data.type === "ERROR") {
                rejectedByServer = true;
                const msg = data.message || "Not a valid Set/Run, try again!";
                const isShanghaiPenalty = /shanghai/i.test(msg);
                const alreadyInGame = Boolean(
                    lastKnownState &&
                    lastKnownState.status === "PLAYING" &&
                    lastKnownState.players &&
                    lastKnownState.players[candidateName]
                );

                window._pendingPilePickupActor = null;
                window._pendingPilePickupCard = null;
                isTablePlayActive = false;
                if (!shanghaiState.active) {
                    clearShanghaiClaimTimer();
                    shanghaiState.claimedForCurrentDiscard = false;
                }

                handleGameState(data, { source: "ws" });

                if (!alreadyInGame) {
                    hideConnectionScreen();
                    myName = "";
                    if (gameEl) gameEl.style.display = "none";
                    if (lobbyEl) lobbyEl.style.display = "none";
                    if (setupEl) setupEl.style.display = "block";
                    if (inputEl) {
                        inputEl.value = "";
                        inputEl.focus();
                    }
                    alert(msg);
                    return;
                }

                if (!isShanghaiPenalty) {
                    alert(msg);
                } else {
                    const statusEl = document.getElementById("status-msg");
                    if (statusEl) {
                        statusEl.dataset.shanghaiNotice = msg;
                    }
                }
                return;
            }

            handleGameState(data, { source: "ws" });
        } catch (err) {
            console.error("Failed to parse server message:", err, event.data);
        }
    };

    ws.onclose = (event) => {
        if (!receivedGameState && !rejectedByServer) {
            if (gameEl) gameEl.style.display = "none";
            if (lobbyEl) lobbyEl.style.display = "none";
            if (setupEl) setupEl.style.display = "none";
            if (setupMessage) setupMessage.textContent = "The table connection failed. Please try joining again.";
            waitForGameServer();
            return;
        }
        if (rejectedByServer) {
            preserveCardBackOnNextConnect = false;
            clearSavedCardBackStorage(candidateName);
            resetCardBackToFirst();

            preserveCardFrontOnNextConnect = false;
            clearSavedCardFrontStorage(candidateName);
            resetCardFrontToFirst();

            if (statusEl) {
                statusEl.textContent = "Name unavailable — enter a different name to join.";
            }
            return;
        }
        if (!preserveCardBackOnNextConnect) {
            clearSavedCardBackStorage(candidateName);
            resetCardBackToFirst();
        }
        if (!preserveCardFrontOnNextConnect) {
            clearSavedCardFrontStorage(candidateName);
            resetCardFrontToFirst();
        }
        if (statusEl) {
            statusEl.textContent = `Disconnected (code ${event.code}). Refresh or rejoin to reconnect.`;
        }
    };
}

let localSandboxEnabled = false;

function updateSandboxSettingsControl() {
    const toggleBtn = document.getElementById("sandboxSettingsToggle");
    const statusEl = document.getElementById("sandboxSettingsStatus");
    if (toggleBtn) {
        toggleBtn.textContent = localSandboxEnabled ? "On" : "Off";
        toggleBtn.setAttribute("aria-checked", String(localSandboxEnabled));
        toggleBtn.style.background = localSandboxEnabled ? "#2ecc71" : "#34423c";
        toggleBtn.style.color = localSandboxEnabled ? "#103526" : "#e8f3ef";
    }
    if (statusEl) {
        statusEl.textContent = localSandboxEnabled
            ? "Enabled developer commands for this local server session."
            : "Turn on to allow local developer commands.";
    }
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

// Local-only helpers for reproducing card edge cases. The server independently
// verifies that this WebSocket connection is local before accepting sandbox actions.
if (isLocalHost) {
    window.shanghaiSandbox = Object.freeze({
        give(cards) {
            if (!Array.isArray(cards)) throw new TypeError("give(cards) expects an array of { value, suit } cards.");
            sendAction("SANDBOX_HAND", { mode: "give", cards });
        },
        setHand(cards) {
            if (!Array.isArray(cards)) throw new TypeError("setHand(cards) expects an array of { value, suit } cards.");
            sendAction("SANDBOX_HAND", { mode: "set", cards });
        },
        startRound(roundNumber) {
            if (!Number.isInteger(roundNumber)) throw new TypeError("startRound(roundNumber) expects an integer round number.");
            if (!localSandboxEnabled) throw new Error("Turn on Local Sandbox in Settings first.");
            sendAction("SANDBOX_START_ROUND", { roundNumber });
        }
    });
}

function canDiscardNow(isMyTurn) {
  const isShanghaiDiscardCaller = Boolean(
    shanghaiState &&
      shanghaiState.active &&
      shanghaiState.phase === "discard" &&
      shanghaiState.callerId === myName
  );
  return Boolean(isMyTurn || isShanghaiDiscardCaller);
}

function discardSelected() {
    if (!lastKnownState) return;

    const isShanghaiDiscardCaller = Boolean(
        shanghaiState.active &&
        shanghaiState.phase === "discard" &&
        shanghaiState.callerId === myName
    );

    if (shanghaiState.active && !isShanghaiDiscardCaller) {
        return;
    }

    if (selectedIndices.size !== 1) {
        setStatus("Select exactly 1 card to discard.");
        return;
    }

    const cardIndex = Array.from(selectedIndices)[0];
    const myData = lastKnownState.players?.[myName];
    const card = myData?.hand?.[cardIndex];
    if (!card) return;

    if (isShanghaiDiscardCaller) {
        selectedIndices.clear();
        rememberPendingDiscardInstance(cardIndex);
        sendAction("SHANGHAI_DISCARD", { cardIndex, card });
        return;
    }

    if (lastKnownState.current_turn !== myName || !myData?.has_drawn) {
        return;
    }

    selectedIndices.clear();
    rememberPendingDiscardInstance(cardIndex);
    sendAction("DISCARD", { cardIndex });
}

function renderRoundEndScreen(state) {
    const lobbyContainer = document.getElementById("lobby-container");
    const activeGameBoard = document.getElementById("active-game-board");
    const roundEndContainer = document.getElementById("round-end-container");
    const listEl = document.getElementById("round-scoreboard-list");
    const readyListEl = document.getElementById("round-ready-status-list");
    const buttonsContainer = document.getElementById("round-end-buttons");

    if (lobbyContainer) lobbyContainer.style.display = "none";
    if (activeGameBoard) activeGameBoard.style.display = "none";
    if (roundEndContainer) roundEndContainer.style.display = "block";
    resetDiscardPilePreview();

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

    if (titleEl) titleEl.innerText = isGameOver ? "🏆 Game Over - Final Standings 🏆" : `Round ${summary.round_number} Complete!`;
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
        detailedBtn.innerText = "Detailed Scores";
        detailedBtn.style.cssText = "flex:1; padding:14px; font-size:15px; background:#3498db; color:#123653; font-weight:bold; border-radius:6px; cursor:pointer;";
        detailedBtn.onclick = openDetailedScoresModal;
        buttonsContainer.appendChild(detailedBtn);

        if (isGameOver) {
            const newGameBtn = document.createElement("button");
            newGameBtn.innerText = "New Game";
            newGameBtn.style.cssText = "flex:1; padding:14px; font-size:15px; background:#e74c3c; color:#511913; font-weight:bold; border-radius:6px; cursor:pointer;";
            newGameBtn.onclick = () => startNewGameLobby(true);
            buttonsContainer.appendChild(newGameBtn);
        } else {
            const myPlayer = (state.players && state.players[myName]) ? state.players[myName] : {};
            const amIReady = Boolean(myPlayer.is_ready);

            const readyNextBtn = document.createElement("button");
            readyNextBtn.id = "next-round-btn";
            readyNextBtn.innerText = amIReady ? "Ready ✓ (Click to Cancel)" : `Ready for Round ${summary.round_number + 1}`;
            readyNextBtn.style.cssText = `flex:1; padding:14px; font-size:15px; background:${amIReady ? "#e74c3c" : "#2ecc71"}; color:${amIReady ? "#511913" : "#103526"}; font-weight:bold; border-radius:6px; cursor:pointer;`;
            readyNextBtn.onclick = () => sendAction("NEXT_ROUND", { totalRounds: totalRounds });
            buttonsContainer.appendChild(readyNextBtn);
        }
    }

    if (animatedRoundKey === roundKey) return;
    animatedRoundKey = roundKey;

    const restoreStandings = restoreRoundEndOnNextRender;
    restoreRoundEndOnNextRender = false;

    listEl.innerHTML = "";
    const rowMap = new Map();

    const prevOrderStandings = [...summary.standings].sort((a, b) => {
        if (restoreStandings) return a.new_score - b.new_score || String(a.name).localeCompare(String(b.name));
        const aPrev = a.previous_score ?? (a.new_score - (a.went_out ? 0 : (a.round_points ?? 0)));
        const bPrev = b.previous_score ?? (b.new_score - (b.went_out ? 0 : (b.round_points ?? 0)));
        const prevDiff = aPrev - bPrev;
        if (prevDiff !== 0) return prevDiff;
        return String(a.name).localeCompare(String(b.name));
    });

    const previousRanks = getScoreRankLabels(summary.standings, entry => entry.previous_score ?? (entry.new_score - (entry.went_out ? 0 : (entry.round_points ?? 0))));
    const finalRanks = getScoreRankLabels(summary.standings, entry => entry.new_score);

    prevOrderStandings.forEach((entry, idx) => {
        const isCurrentPlayer = entry.name === myName;

        const rowWrap = document.createElement("div");
        rowWrap.className = "round-rank-row";
        rowWrap.style.display = "flex";
        rowWrap.style.alignItems = "center";
        rowWrap.style.gap = "12px";
        rowWrap.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1)";

        const rankBadge = document.createElement("div");
        rankBadge.style.width = "38px";
        rankBadge.style.flex = "0 0 38px";
        rankBadge.style.textAlign = "right";
        rankBadge.style.fontWeight = "800";
        rankBadge.style.fontSize = "16px";
        rankBadge.style.color = isCurrentPlayer ? "#f8fafc" : "rgba(248, 250, 252, 0.65)";
        rankBadge.innerText = (restoreStandings ? finalRanks : previousRanks).get(entry.name);

        const row = document.createElement("div");
        row.style.flex = "1";
        row.style.display = "flex";
        row.style.justifyContent = "space-between";
        row.style.alignItems = "center";
        row.style.padding = "12px 16px";
        row.style.borderRadius = "8px";
        row.style.background = isCurrentPlayer ? "rgba(248, 250, 252, 0.14)" : "rgba(255,255,255,0.08)";
        row.style.border = isCurrentPlayer ? "1px solid rgba(248, 250, 252, 0.36)" : "1px solid transparent";
        row.style.boxShadow = isCurrentPlayer
            ? "inset 3px 0 0 rgba(248, 250, 252, 0.85), 0 0 12px rgba(248, 250, 252, 0.08)"
            : "none";
        row.style.transition = "background 0.3s ease, border-color 0.3s ease, box-shadow 0.3s ease";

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
        deltaBadge.style.opacity = restoreStandings ? "1" : "0";
        deltaBadge.style.transition = "opacity 0.35s ease";
        deltaBadge.innerText = entry.went_out
            ? "OUT"
            : (entry.round_points >= 0 ? `+${entry.round_points}` : `${entry.round_points}`);

        const scoreSpan = document.createElement("span");
        scoreSpan.style.fontSize = "18px";
        scoreSpan.style.fontWeight = "bold";
        scoreSpan.style.minWidth = "70px";
        scoreSpan.style.textAlign = "right";
        scoreSpan.innerText = `${restoreStandings ? entry.new_score : entry.previous_score} pts`;

        rightSide.appendChild(deltaBadge);
        rightSide.appendChild(scoreSpan);
        row.appendChild(leftSide);
        row.appendChild(rightSide);
        rowWrap.appendChild(rankBadge);
        rowWrap.appendChild(row);
        listEl.appendChild(rowWrap);

        rowMap.set(entry.name, { rowWrap, rankBadge, row, leftSide, deltaBadge, scoreSpan, entry });
    });

    if (restoreStandings) return;

    setTimeout(() => {
        summary.standings.forEach((entry) => {
            const item = rowMap.get(entry.name);
            if (!item) return;
            item.deltaBadge.style.opacity = "1";
            item.scoreSpan.innerText = `${entry.new_score} pts`;
        });
    }, 850);

    setTimeout(() => {
        const firstRects = new Map();
        rowMap.forEach((item, name) => {
            firstRects.set(name, item.rowWrap.getBoundingClientRect().top);
        });

        const sorted = [...summary.standings].sort((a, b) => a.new_score - b.new_score || String(a.name).localeCompare(String(b.name)));
        sorted.forEach((entry, idx) => {
            const item = rowMap.get(entry.name);
            if (!item) return;
            const displayName = entry.name === myName ? `${entry.name} (You)` : entry.name;
            item.rankBadge.innerText = finalRanks.get(entry.name);
            item.leftSide.innerText = displayName;
            listEl.appendChild(item.rowWrap);
        });

        rowMap.forEach((item, name) => {
            const lastTop = item.rowWrap.getBoundingClientRect().top;
            const deltaY = firstRects.get(name) - lastTop;
            item.rowWrap.style.transition = "none";
            item.rowWrap.style.transform = `translateY(${deltaY}px)`;

            requestAnimationFrame(() => {
                item.rowWrap.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1)";
                item.rowWrap.style.transform = "translateY(0)";
            });
        });
    }, 1850);
}

function getScoreRankLabels(entries, getScore) {
    const sorted = [...entries].sort((a, b) => getScore(a) - getScore(b) || String(a.name).localeCompare(String(b.name)));
    const counts = new Map();
    sorted.forEach(entry => counts.set(getScore(entry), (counts.get(getScore(entry)) || 0) + 1));
    const labels = new Map();
    let rank = 0;
    sorted.forEach((entry, index) => {
        const score = getScore(entry);
        if (index === 0 || score !== getScore(sorted[index - 1])) rank = index + 1;
        labels.set(entry.name, counts.get(score) > 1 ? `T-${rank}` : String(rank));
    });
    return labels;
}

function openDetailedScoresModal() {
    const modal = document.getElementById("detailed-scores-modal");
    const container = document.getElementById("crosstable-container");
    if (!modal || !container || !lastKnownState || !lastKnownState.round_summary) return;

    const modalCard = modal.querySelector(".modal-content, .modal-box, .scores-modal-card") || modal.firstElementChild;
    if (modalCard) {
        modalCard.style.background = "rgba(15, 20, 24, 0.96)";
    }

    const summary = lastKnownState.round_summary;
    const history = summary.score_history || {};
    const sortedStandings = [...summary.standings].sort((a, b) => a.new_score - b.new_score || String(a.name).localeCompare(String(b.name)));
    const scoreRanks = getScoreRankLabels(sortedStandings, entry => entry.new_score);
    const numRounds = Number(summary.round_number) || 0;

    const winnersByRound = {
        ...(summary.round_winners || {})
    };
    if (numRounds && summary.winner) {
        winnersByRound[numRounds] = summary.winner;
    }

    let headerRoundCells = "";
    for (let r = 1; r <= numRounds; r++) {
        headerRoundCells += `<th class="score-round-heading">R${r}</th>`;
    }

    const roundColumnWidth = 40;
    const playerColumnWidth = Math.min(240, Math.max(210, ...sortedStandings.map(entry => (entry.name.length + (entry.name === myName ? 6 : 0)) * 8 + 24)));
    const totalColumnWidth = 96;
    const scoreTableWidth = 36 + playerColumnWidth + numRounds * roundColumnWidth + totalColumnWidth;

    let html = `
        <table class="detailed-scores-table" style="--score-table-width:${scoreTableWidth}px;">
            <colgroup>
                <col style="width:36px;">
                <col style="width:${playerColumnWidth}px;">
                ${Array.from({ length: numRounds }, () => `<col style="width:${roundColumnWidth}px;">`).join("")}
                <col style="width:${totalColumnWidth}px;">
            </colgroup>
            <thead>
                <tr>
                    <th>#</th>
                    <th class="score-player">Player</th>
                    ${headerRoundCells}
                    <th>Total</th>
                </tr>
            </thead>
            <tbody>
    `;

    sortedStandings.forEach((entry, idx) => {
        const isCurrentPlayer = entry.name === myName;
        const playerHistory = history[entry.name] || [];
        const rankColor = isCurrentPlayer ? "#f8fafc" : "rgba(248, 250, 252, 0.65)";
        const playerLabel = isCurrentPlayer ? `${entry.name} (You)` : entry.name;

        let roundCells = "";
        for (let r = 0; r < numRounds; r++) {
            const roundNum = r + 1;
            const pts = playerHistory[r] !== undefined ? playerHistory[r] : "-";
            const outPlayer = winnersByRound[roundNum] ?? winnersByRound[String(roundNum)];
            const wonThisRound = outPlayer === entry.name;

            roundCells += `<td${wonThisRound ? ' class="score-round-winner"' : ""}>${pts}</td>`;
        }

        html += `
            <tr class="${isCurrentPlayer ? "score-current-row" : ""}">
                <td class="score-rank" style="color:${rankColor};">${scoreRanks.get(entry.name)}</td>
                <td class="score-player" title="${playerLabel}">${playerLabel}</td>
                ${roundCells}
                <td class="score-total">${entry.new_score}</td>
            </tr>
        `;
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
    if (lastKnownState) {
        requestHandResize("viewport", { force: false, allowSpacingUpdate: false });
    }
});

function handleGameState(incoming, options = {}) {
    if (!incoming || typeof incoming !== "object") return null;

    const {
        force = false,
        source = "ws",
        rejectIfUnknownPlayer = false
    } = options;

    if (incoming.type === "NEW_LOBBY_READY") {
        return lastKnownState;
    }

    if (incoming.type === "ERROR") {
        pendingDiscardInstance = null;
        // The shared penalty stamp plays its own cue when the event arrives.
        if (!/invalid shanghai call/i.test(incoming.message || "")) playSoftErrorTap();
        isTablePlayActive = false;
        selectedIndices.clear();
        if (lastKnownState) {
            renderGame(lastKnownState);
        }
        return lastKnownState;
    }

    const nextState = incoming.state && typeof incoming.state === "object"
        ? incoming.state
        : incoming;

    if (!nextState || !nextState.players || typeof nextState.players !== "object") {
        return lastKnownState;
    }

    if (rejectIfUnknownPlayer && myName && !nextState.players[myName]) {
        return lastKnownState;
    }

    reconcilePendingDiscardInstance(nextState);

    // Clear stale local modals/flags if turn or round changed under us
    if (
        lastKnownState &&
        (lastKnownState.current_turn !== nextState.current_turn ||
         lastKnownState.current_round !== nextState.current_round ||
         nextState.status !== "PLAYING")
    ) {
        isTablePlayActive = false;
        if (nextState.current_turn !== myName) {
            isLaydownActive = false;
            assignedHandIndices = {};
        }
    }

    const sh = nextState.shanghai || null;

    if (sh && sh.active) {
        clearShanghaiClaimTimer();
        shanghaiState.claimedForCurrentDiscard = true;
    } else if (!window._shanghaiClaimResetTimer) {
        shanghaiState.claimedForCurrentDiscard = false;
    }

    const stateSeq =
        nextState.state_seq ??
        nextState.seq ??
        incoming.seq ??
        null;

    if (!force && stateSeq !== null && lastHandledStateSeq === stateSeq) {
        return lastKnownState;
    }
    if (stateSeq !== null) {
        lastHandledStateSeq = stateSeq;
    }

    // Reset stale client hand groups before a fresh deal renders
    const incomingDealSeq = nextState.deal_seq ?? nextState.deal_minigame?.seq ?? null;
    const isFreshDealTransition =
        nextState.status === "ROUND_COUNTDOWN" ||
        (
            incomingDealSeq !== null &&
            incomingDealSeq !== activeDealSeq &&
            (nextState.status === "DEALING" || nextState.status === "MINIGAME")
        );

    if (isFreshDealTransition) {
        handGroups = [];
        handGroupCategories = [];
        handRunWildRanks.clear();
        cardInstanceKeys = [];
        previousHandSnapshot = null;
        selectedIndices.clear();
        window._pendingReorderHand = null;
        window._pendingReorderUntil = 0;
        resetDiscardPilePreview();
    }

    if (incomingDealSeq !== null && (nextState.status === "DEALING" || nextState.status === "MINIGAME" || activeDealSeq === null)) {
        activeDealSeq = incomingDealSeq;
    }

    // Preserve local optimistic hand reorder while server catches up
    if (
        window._pendingReorderHand &&
        Date.now() < (window._pendingReorderUntil || 0) &&
        nextState.players[myName]?.hand &&
        nextState.players[myName].hand.length === window._pendingReorderHand.length
    ) {
        const serverHand = nextState.players[myName].hand;
        const pendingHand = window._pendingReorderHand;
        const matches = serverHand.every(
            (c, idx) => c.value === pendingHand[idx].value && c.suit === pendingHand[idx].suit
        );
        if (matches) {
            window._pendingReorderHand = null;
            window._pendingReorderUntil = 0;
        } else {
            nextState.players[myName].hand = pendingHand.map(c => ({ value: c.value, suit: c.suit }));
        }
    }

    const nextDiscardToken = `${nextState.recent_event?.seq ?? 0}|${nextState.pile_top?.value ?? ""}|${nextState.pile_top?.suit ?? ""}`;
    if (shanghaiState._lastDiscardToken !== nextDiscardToken) {
        shanghaiState._lastDiscardToken = nextDiscardToken;
        if (!sh || !sh.active) {
            shanghaiState.claimedForCurrentDiscard = false;
        }
    }

    if (!sh || !sh.active) {
        shanghaiState.active = false;
        shanghaiState.phase = null;
        shanghaiState.callerId = null;
        shanghaiState.discarderId = null;
        shanghaiState.discardCard = null;
        shanghaiState.validMeldTargets = [];
        shanghaiState.reopenCount = 0;
    } else {
        shanghaiState.active = true;
        shanghaiState.phase = sh.phase || null;
        shanghaiState.callerId = sh.caller_id ?? sh.callerId ?? null;
        shanghaiState.discarderId = sh.discarder_id ?? sh.discarderId ?? null;
        shanghaiState.discardCard = sh.discard_card ?? sh.discardCard ?? null;
        shanghaiState.validMeldTargets = Array.isArray(sh.valid_meld_targets)
            ? sh.valid_meld_targets
            : (Array.isArray(sh.validMeldTargets) ? sh.validMeldTargets : []);
        shanghaiState.reopenCount = sh.reopen_count ?? sh.reopenCount ?? 0;
        shanghaiState.claimedForCurrentDiscard = true;
    }

    // Exit inline laydown mode once server confirms laydown
    if (isLaydownActive && nextState.players[myName]?.has_laid_down) {
        isLaydownActive = false;
        assignedHandIndices = {};
        selectedIndices.clear();
        if (typeof clearNewCardHighlights === "function") {
            clearNewCardHighlights();
        }
    }

    if (nextState.round_contracts && typeof nextState.round_contracts === "object") {
        roundContractStructure = nextState.round_contracts;
    }
    window.currentGameRound = nextState.current_round || 1;

    if (
        nextState.status === "WAITING" ||
        nextState.status === "SPINNING" ||
        nextState.status === "ROUND_COUNTDOWN"
    ) {
        lastHandledStateSeq = null;
    }

    if (typeof updateNewCardHighlights === "function") {
        updateNewCardHighlights(nextState);
    }

    if (source !== "local_render") {
        const isDealOrRoundReset = Boolean(
            isFreshDealTransition ||
            nextState.status === "DEALING" ||
            nextState.status === "MINIGAME"
        );
        const resizeReason = isDealOrRoundReset
            ? "deal"
            : (nextState.recent_event?.kind === "BOUGHT" ? "buy" : undefined);
        renderGame(nextState, resizeReason ? { resizeHand: true, resizeReason } : {});
    } else {
        lastKnownState = nextState;
    }
    return lastKnownState;
}

function renderGame(state, options = {}) {
    const isLocalRender = state === lastKnownState;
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

    const isShanghaiDiscardCaller = Boolean(
        shanghaiState.active &&
        shanghaiState.phase === "discard" &&
        shanghaiState.callerId === myName
    );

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
        const cardsPicker = document.getElementById("lobby-cards-picker");
        if (cardsPicker) cardsPicker.style.display = "block";
        if (typeof renderLobbyCardBackPicker === "function") renderLobbyCardBackPicker();
        if (typeof renderLobbyCardFrontPicker === "function") renderLobbyCardFrontPicker();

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
            const isCurrentPlayer = name === myName;

            const rowWrap = document.createElement("div");
            rowWrap.className = "lobby-rank-row";
            rowWrap.dataset.playerName = name;
            rowWrap.style.display = "flex";
            rowWrap.style.alignItems = "center";
            rowWrap.style.gap = "12px";
            rowWrap.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1)";

            const rankBadge = document.createElement("div");
            rankBadge.className = "lobby-rank-badge";
            rankBadge.style.width = "38px";
            rankBadge.style.flex = "0 0 38px";
            rankBadge.style.textAlign = "right";
            rankBadge.style.fontWeight = "800";
            rankBadge.style.fontSize = "16px";
            rankBadge.style.color = isCurrentPlayer ? "#f8fafc" : "rgba(248, 250, 252, 0.65)";
            rankBadge.style.display = showSeatNumbers ? "block" : "none";
            rankBadge.innerText = `#${idx + 1}`;

            const item = document.createElement("div");
            item.className = "lobby-row-item";
            item.dataset.playerName = name;
            item.style.flex = "1 1 auto";
            item.style.minWidth = "0";
            item.style.background = isCurrentPlayer ? "rgba(248, 250, 252, 0.14)" : "rgba(255,255,255,0.1)";
            item.style.border = isCurrentPlayer ? "1px solid rgba(248, 250, 252, 0.36)" : "1px solid transparent";
            item.style.boxShadow = isCurrentPlayer ? "inset 3px 0 0 rgba(248, 250, 252, 0.85), 0 0 12px rgba(248, 250, 252, 0.08)" : "none";
            item.style.padding = "10px 15px";
            item.style.borderRadius = "6px";
            item.style.display = "flex";
            item.style.justifyContent = "space-between";
            item.style.alignItems = "center";
            item.style.gap = "12px";
            item.style.fontSize = "16px";
            item.style.transition = "transform 0.65s cubic-bezier(0.22, 1, 0.36, 1), background 0.35s ease, border-color 0.35s ease, box-shadow 0.35s ease";

            const nameSpan = document.createElement("span");
            const baseLabel = isCurrentPlayer ? `${name} (You)` : name;
            nameSpan.innerText = baseLabel + (isBot ? " 🤖" : "");
            nameSpan.style.flex = "1 1 auto";
            nameSpan.style.minWidth = "0";
            nameSpan.style.textAlign = "left";
            nameSpan.style.whiteSpace = "nowrap";
            nameSpan.style.overflow = "hidden";
            nameSpan.style.textOverflow = "ellipsis";
            nameSpan.style.color = isCurrentPlayer ? "#f8fafc" : (isBot ? "#d0ece2" : "#fff");
            nameSpan.style.fontWeight = isCurrentPlayer ? "700" : "normal";

            const isReadyNow = Boolean(pData.is_ready) || (state.status && state.status !== "WAITING");
            const statusSpan = document.createElement("span");
            statusSpan.innerText = isReadyNow ? "✓ Ready" : "Waiting...";
            statusSpan.style.flex = "0 0 auto";
            statusSpan.style.whiteSpace = "nowrap";
            statusSpan.style.color = isReadyNow ? "#2ecc71" : "#e74c3c";
            statusSpan.style.fontWeight = "bold";

            item.appendChild(nameSpan);
            item.appendChild(statusSpan);
            rowWrap.appendChild(rankBadge);
            rowWrap.appendChild(item);
            return rowWrap;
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
                const pData = (state.players && state.players[name]) ? state.players[name] : {};
                const isBot = Boolean(pData.is_bot);
                const isCurrentPlayer = name === myName;

                const rankBadge = row.querySelector(".lobby-rank-badge") || row.firstElementChild;
                const item = row.querySelector(".lobby-row-item") || row.lastElementChild;
                const nameSpan = item ? item.firstElementChild : null;
                const statusSpan = item ? item.lastElementChild : null;

                if (rankBadge) {
                    rankBadge.style.display = "block";
                    rankBadge.innerText = `#${idx + 1}`;
                    rankBadge.style.color = isCurrentPlayer ? "#f8fafc" : "rgba(248, 250, 252, 0.65)";
                }
                if (nameSpan) {
                    const displayName = isCurrentPlayer ? `${name} (You)` : name;
                    nameSpan.innerText = displayName + (isBot ? " 🤖" : "");
                    nameSpan.style.color = isCurrentPlayer ? "#f8fafc" : (isBot ? "#d0ece2" : "#fff");
                    nameSpan.style.fontWeight = isCurrentPlayer ? "700" : "normal";
                }
                if (statusSpan) {
                    statusSpan.innerText = "✓ Ready";
                    statusSpan.style.color = "#2ecc71";
                }
                if (item) {
                    item.style.background = isCurrentPlayer ? "rgba(248, 250, 252, 0.14)" : "rgba(255,255,255,0.1)";
                    item.style.border = isCurrentPlayer ? "1px solid rgba(248, 250, 252, 0.36)" : "1px solid transparent";
                    item.style.boxShadow = isCurrentPlayer
                        ? "inset 3px 0 0 rgba(248, 250, 252, 0.85), 0 0 12px rgba(248, 250, 252, 0.08)"
                        : "none";
                }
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
            
            subtitle.innerText = "Game will begin when all players are ready!";
            renderLobbyRows(pregameAnim.currentOrder, false);
            const cardsPicker = document.getElementById("lobby-cards-picker");
            if (cardsPicker) cardsPicker.style.display = "block";
            const lobbyMuteBtn = document.getElementById("lobby-mute-toggle-btn");
            if (lobbyMuteBtn) lobbyMuteBtn.style.display = "";
            if (amIReady) {
                readyBtn.innerText = "Not Ready (Click to Cancel)";
                readyBtn.style.background = "#e74c3c";
                readyBtn.style.color = "#511913";
            } else {
                readyBtn.innerText = "I'm Ready";
                readyBtn.style.background = "#2ecc71";
                readyBtn.style.color = "#103526";
            }
        }
        else if (state.status === "SPINNING") {
            readyBtn.style.display = "none";
            wheelContainer.style.display = "block";
            countdownDisplay.style.display = "none";
            const cardsPicker = document.getElementById("lobby-cards-picker");
            if (cardsPicker) cardsPicker.style.display = "none";
            const lobbyMuteBtn = document.getElementById("lobby-mute-toggle-btn");
            if (lobbyMuteBtn) lobbyMuteBtn.style.display = "none";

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
            const cardsPicker = document.getElementById("lobby-cards-picker");
            if (cardsPicker) cardsPicker.style.display = "none";
            const lobbyMuteBtn = document.getElementById("lobby-mute-toggle-btn");
            if (lobbyMuteBtn) lobbyMuteBtn.style.display = "none";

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
            const handEl = document.getElementById("my-hand");
            if (handEl) {
                handEl.innerHTML = "";
                handEl.classList.add("deal-hidden");
            }
            liveDealtCountsByPlayer = new Map();
            activeDealSeq = null;
            dealStepIndex = 0;
            isDealSequenceRunning = false;
            revealedDealSeq = null;
            resetDiscardPilePreview();
            document.querySelectorAll(".deal-preview-card, .deal-preview-fan").forEach(el => el.remove());

            const finishedRoundNum = Number(
                state.round_summary?.round_number ??
                state.round_number ??
                0
            );
            const nextRoundNum = finishedRoundNum > 0
                ? finishedRoundNum + 1
                : Number(state.current_round || 1);

            const roundCountdownKey = `ROUND_${nextRoundNum}`;
            if (prevCountdownKeyForSound !== roundCountdownKey) {
                prevCountdownKeyForSound = roundCountdownKey;
                const nextRoundCdSec = Number(state.timings?.next_round_countdown_seconds) || 3;
                playShuffleRiffle(nextRoundCdSec);
            }
            const cardsPicker = document.getElementById("lobby-cards-picker");
            if (cardsPicker) cardsPicker.style.display = "none";
            const lobbyMuteBtn = document.getElementById("lobby-mute-toggle-btn");
            if (lobbyMuteBtn) lobbyMuteBtn.style.display = "none";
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

    if (state.status === "ROUND_END" || state.status === "GAME_OVER") {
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
    const isLiveDealAnimation = state.status === "PLAYING" && isDealingPhase;
    const isRoundEndingOrOut = state.status === "ROUND_END" || isRoundOutPause;
    const isPreDeal = (isMinigameActive || isDealingPhase) && !isRoundEndingOrOut;

    const isDealer = state.dealer === myName;
    const dealerName = state.dealer || "Dealer";
    const playerCount = Math.max(1, Object.keys(state.players || {}).length);
    const cardsPerPlayer = resolveCardsPerPlayer(state);
    const totalTargetCards = Number(dealMinigame.target_cards) || (cardsPerPlayer * playerCount);
    const totalDeckCards = Number(dealMinigame.total_deck_cards) || Math.max(totalTargetCards + 10, 108);

    const dealMinigameState = state?.deal_minigame || {};
    const cleanDealEvt = dealMinigameState.clean_deal_event;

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
    const isDealVisualPhase = isDealSequenceRunning || isDealingPhase || awaitingEvalOpen;
    const dealSeqForRender = state.deal_seq ?? dealMinigame.seq ?? 0;
    const isHandStillDealing =
        state.status === "PLAYING" &&
        !isPreDeal &&
        !isDealingStatus &&
        !isMinigameStatus &&
        hasRealCards &&
        (isDealSequenceRunning || revealedDealSeq !== dealSeqForRender);

    const shanghaiBanner = document.getElementById("shanghai-banner");
    if (shanghaiBanner) {
        shanghaiBanner.style.display = "none";
        shanghaiBanner.textContent = "";
    }

    const turnBanner = document.getElementById("turn-banner");
    const deckCardEl = document.querySelector("#active-game-board .card.deck-back");
    const deckPileWrapper = deckCardEl ? (deckCardEl.closest(".deck-pile, .pile-slot, .deck-container") || deckCardEl.parentElement) : null;
    const discardContainer = document.getElementById("discard-pile");
    const handContainer = document.getElementById("my-hand");

    const preserveDealPreview = isLiveDealAnimation || isDealSequenceRunning;
    if (isPreDeal) {
        if (!preserveDealPreview) {
            liveDealtCountsByPlayer = new Map();
            document.querySelectorAll(".deal-preview-card, .deal-preview-fan").forEach(el => el.remove());
        }
        if (turnBanner) turnBanner.style.display = "none";
        if (isLiveDealAnimation) {
            if (deckPileWrapper && deckPileWrapper !== activeGameBoard) deckPileWrapper.style.display = "";
            if (deckCardEl) deckCardEl.style.display = "";
        } else if (deckPileWrapper && deckPileWrapper !== activeGameBoard) {
            deckPileWrapper.style.display = "none";
        } else if (deckCardEl) {
            deckCardEl.style.display = "none";
        }
        if (discardContainer) discardContainer.style.display = isLiveDealAnimation ? "" : "none";
        if (handContainer && !preserveDealPreview) {
            handContainer.innerHTML = "";
            handContainer.classList.add("deal-hidden");
        }
    } else {
        if (!isDealSequenceRunning) {
            liveDealtCountsByPlayer = new Map();
            document.querySelectorAll(".deal-preview-card, .deal-preview-fan").forEach(el => el.remove());
        }
        if (turnBanner) turnBanner.style.display = "";
        if (deckPileWrapper && deckPileWrapper !== activeGameBoard) {
            deckPileWrapper.style.display = "";
        } else if (deckCardEl) {
            deckCardEl.style.display = "";
        }
        if (discardContainer) discardContainer.style.display = "";
        if (handContainer && !isDealSequenceRunning) {
            handContainer.classList.remove("deal-hidden");
        }
    }


    const deckCountEl = document.getElementById("deck-count");
    if (deckCountEl) deckCountEl.innerText = state.deck_count;

    const isEvalActive = !isPreDeal && !isDealVisualPhase && !isRoundOutPause && Boolean(evalWindow.open) && evalEndsAtMs > Date.now();
    const isBuyActive = !isPreDeal && !isDealVisualPhase && !isRoundOutPause && Boolean(buyWindow.open) && buyEndsAtMs > Date.now();
    const buyTimerPill = document.getElementById("buy-window-timer-pill");
    const turnStatusStack = buyTimerPill?.parentElement;
    if (turnStatusStack) turnStatusStack.classList.toggle("is-buy-active", isBuyActive);
    if (buyTimerPill) {
        buyTimerPill.classList.toggle("is-active", isBuyActive);
        buyTimerPill.setAttribute("aria-hidden", String(!isBuyActive));
    }

    if (turnBanner && !isPreDeal) {
        if (shanghaiState.active && shanghaiState.callerId) {
            turnBanner.className = "turn-banner shanghai-active";
            turnBanner.innerText = `⚡ ${shanghaiState.callerId} called Shanghai!`;
        } else if (isRoundOutPause && roundWinner) {
            turnBanner.className = "turn-banner round-out-banner";
            turnBanner.innerText = `${roundWinner} WENT OUT`;
        } else if (isDealVisualPhase) {
            turnBanner.className = "turn-banner waiting-turn";
            turnBanner.innerText = `${dealerName} is dealing...`;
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
            deckCardEl.title = `Buy window open`;
            deckCardEl.onclick = null;
        } else {
            deckCardEl.style.opacity = "1";
            deckCardEl.style.cursor = "pointer";
            deckCardEl.title = "Draw from deck";
            deckCardEl.onclick = () => {
                if (!canDrawNow(lastKnownState, myName)) return;
                sendAction("DRAW_FROM_DECK");
            };
        }
    }

    if (state.status === "PLAYING" && hasRealCards) {
        if (!isDealSequenceRunning && !isDealingPhase && revealedDealSeq === dealSeqForRender &&
            cleanDealEvt && cleanDealEvt.seq !== window.__lastCleanDealSeq && showCleanDealStamp(cleanDealEvt, deckCardEl)) {
            window.__lastCleanDealSeq = cleanDealEvt.seq;
        }
        const dealCompletionKey = `round-${window.currentGameRound}-seq-${state.deal_seq ?? dealMinigame.seq ?? 0}-${state.dealer ?? ""}`;
        if (lastAnimatedDealKey !== dealCompletionKey) {
            lastAnimatedDealKey = dealCompletionKey;
            evalWindowOpenedForDeal = Boolean(evalWindow.open);
            isDealSequenceRunning = true;
            if (handContainer) {
                handContainer.innerHTML = "";
                handContainer.classList.remove("deal-hidden");
                handContainer.style.display = "flex";
                // Match the sizing applied by fitHandRowToContainer once the
                // real cards render. The stylesheet starts at 250px, but the
                // finished one-row hand uses auto height and a 126px minimum;
                // applying that before the deal prevents a first-round reflow.
                handContainer.style.height = "auto";
                handContainer.style.maxHeight = "none";
                handContainer.style.minHeight = "126px";
                handContainer.style.flexWrap = "wrap";
                handContainer.style.justifyContent = "center";
                handContainer.style.alignItems = "flex-start";
                handContainer.style.alignContent = "flex-start";
                handContainer.style.overflow = "visible";
                // Build the hidden destination slots before measuring the first
                // flight. This makes the initial Round 1 hand layout match the
                // already-established layout used by later rounds.
                syncDealCardBacks(myName, 0, cardsPerPlayer);
            }
            const dealQueue = buildDealQueue(state, cardsPerPlayer);
            // Let the newly shown game board finish layout before measuring deal endpoints.
            requestAnimationFrame(() => requestAnimationFrame(() => {
                runOneByOneDealAnimation(state, dealQueue, cardsPerPlayer);
            }));
        }
    }

    function buildMeldCardElement(ownerName, meldObj, meldIdx) {
        const meldGroup = document.createElement("div");
        meldGroup.className = "meld-group";
        meldGroup.dataset.meldOwner = ownerName;
        meldGroup.dataset.meldIndex = String(meldIdx);

        const meldKey = `${ownerName}:${meldIdx}`;
        const isShanghaiTarget =
            shanghaiState.active &&
            shanghaiState.phase === "choose_meld" &&
            shanghaiState.callerId === myName &&
            shanghaiState.validMeldTargets.includes(meldKey);

        if (isShanghaiTarget) {
            meldGroup.classList.add("shanghai-target-meld");
            meldGroup.style.outline = "2px dashed #f1c40f";
            meldGroup.style.outlineOffset = "4px";
            meldGroup.style.cursor = "pointer";
            meldGroup.onclick = () => {
                sendAction("SHANGHAI_SELECT_MELD", { targetPlayer: ownerName, meldIndex: meldIdx });
            };
        }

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
                if (activeDraggedFromIndex !== null || activeDraggedGroupIdx !== null) {
                    e.preventDefault();
                    meldGroup.style.outline = "2px dashed #2ecc71";
                    meldGroup.style.outlineOffset = "4px";
                    meldGroup.style.borderRadius = "8px";
                    meldGroup.style.background = "rgba(46, 204, 113, 0.14)";
                }
            };

            meldGroup.ondrop = async (e) => {
                e.preventDefault();
                e.stopPropagation();
                meldGroup.style.outline = "none";
                meldGroup.style.background = "transparent";

                if (activeDraggedGroupIdx !== null && activeDraggedGroupIdx !== undefined) {
                    const groupIndices = getHandIndicesForGroup(activeDraggedGroupIdx, myPlayerObj.hand || []);
                    activeDraggedGroupIdx = null;
                    activeDraggedFromIndex = null;
                    activeDraggedCardKey = null;
                    if (groupIndices.length === 0) return;

                    selectedIndices = new Set(groupIndices);
                    await playSelectedOnMeld(ownerName, meldIdx);
                    return;
                }

                if (activeDraggedFromIndex === null || activeDraggedFromIndex === undefined) return;

                if (!selectedIndices.has(activeDraggedFromIndex)) {
                    selectedIndices.clear();
                    selectedIndices.add(activeDraggedFromIndex);
                }
                activeDraggedFromIndex = null;
                activeDraggedCardKey = null;

                await playSelectedOnMeld(ownerName, meldIdx);
            };
            meldGroup.ondragleave = (e) => {
                if (!meldGroup.contains(e.relatedTarget)) {
                    meldGroup.style.outline = isTablePlayActive ? "2px dashed #2ecc71" : "none";
                    meldGroup.style.background = "transparent";
                }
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
        const visibleOppCardCount = isPreDeal && !isLiveDealAnimation
            ? 0
            : (isDealVisualPhase ? (liveDealtCountsByPlayer.get(name) ?? 0) : (pData.card_count ?? 0));

        const pod = document.createElement("div");
        pod.className = `opponent-pod ${isTheirTurn && !isRoundOutPause ? 'active-turn' : ''}`;
        pod.dataset.playerName = name;

        const opponentFan = buildOpponentCardFan(isPreDeal ? cardsPerPlayer : visibleOppCardCount);
        if (isPreDeal) {
            opponentFan.querySelectorAll(".opponent-mini-back").forEach((card, index) => {
                card.style.visibility = index < visibleOppCardCount ? "" : "hidden";
            });
        }
        pod.appendChild(opponentFan);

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
            oppMeldsWrap.style.display = "flex";
            oppMeldsWrap.style.flexDirection = "row";
            oppMeldsWrap.style.flexWrap = "wrap";
            oppMeldsWrap.style.justifyContent = "center";
            oppMeldsWrap.style.alignItems = "flex-start";
            oppMeldsWrap.style.gap = "6px 8px";
            oppMeldsWrap.style.marginTop = "4px";
            pData.table.forEach((meldObj, meldIdx) => {
                const meldEl = buildMeldCardElement(name, meldObj, meldIdx);
                meldEl.style.flex = "0 0 auto";
                oppMeldsWrap.appendChild(meldEl);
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
        if (state.status === "PLAYING") {
            syncDiscardHistoryWithState(state);
        }
        activeDiscardPileEl = discardContainer;

        const canDrawFromPileNow = !(
            isRoundOutPause ||
            isDealVisualPhase ||
            evalWindow.open ||
            (!isMyTurn && buyWindow.open) ||
            Boolean(state.discard_blocked && isMyTurn && myData && !myData.has_drawn)
        );

        if (state.pile_top && !isDealingPhase && !isDealSequenceRunning && !isHandStillDealing) {
            const c = state.pile_top;
            const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
            const isWild = isWildCard(c);
            const jokerClass = isJokerCard(c) ? "joker-card" : "";
            const inner = buildPlayingCardInnerHTML(c, false);

            discardContainer.innerHTML = `
                <div class="playing-card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''} ${jokerClass}" style="${canDrawFromPileNow ? '' : 'opacity:0.65; cursor:default;'}" title="${canDrawFromPileNow ? 'Click to pick up discard (hold to view history)' : 'Hold to view previous discards'}">
                    ${inner}
                </div>
            `;
        } else {
            discardContainer.innerHTML = `<div class="card empty-slot">Empty</div>`;
        }

        discardContainer.style.touchAction = "none";

        discardContainer.onpointerdown = (e) => {
            if (e.button !== undefined && e.button !== 0) return;
            discardPointerDownPos = { x: e.clientX, y: e.clientY };
            suppressNextDiscardClick = false;
            if (discardLongPressTimer) clearTimeout(discardLongPressTimer);
            discardLongPressTimer = setTimeout(() => {
                showDiscardHistoryStrip(activeDiscardPileEl || discardContainer);
            }, 300);
        };

        discardContainer.onpointermove = (e) => {
            if (discardHistoryOpen) return;
            if (!discardPointerDownPos) return;
            const dx = e.clientX - discardPointerDownPos.x;
            const dy = e.clientY - discardPointerDownPos.y;
            if (Math.hypot(dx, dy) > 8 && discardLongPressTimer) {
                clearTimeout(discardLongPressTimer);
                discardLongPressTimer = null;
            }
        };

        discardContainer.onwheel = (e) => {
            if (!discardHistoryOpen) return;
            e.preventDefault();
            const strip = document.getElementById("discard-history-strip");
            if (!strip) return;
            const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
            updateDiscardSpreadVisual(strip, discardSpreadScrollOffset + delta * 0.6);
        };

        discardContainer.onpointerup = finishDiscardHold;
        discardContainer.onpointercancel = finishDiscardHold;

        discardContainer.onclick = (e) => {
            if (suppressNextDiscardClick) {
                suppressNextDiscardClick = false;
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            // Discard pile click handler:
            pickUpDiscard();
        };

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
            (
                (isMyTurn && Boolean(myData.has_drawn)) ||
                isShanghaiDiscardCaller
            )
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

                const hand = Array.isArray(myData.hand) ? myData.hand : [];
                let dropIdx = activeDraggedFromIndex;

                if ((dropIdx === null || dropIdx === undefined) && e.dataTransfer) {
                    const raw = e.dataTransfer.getData("text/plain");
                    if (raw && !raw.startsWith("group:")) {
                        const parsed = parseInt(raw, 10);
                        if (Number.isInteger(parsed)) {
                            dropIdx = parsed;
                        } else {
                            dropIdx = hand.findIndex((c, i) => (cardInstanceKeys[i] || cardKey(c)) === raw);
                        }
                    }
                }

                const draggedCard = (Number.isInteger(dropIdx) && dropIdx >= 0 && dropIdx < hand.length)
                    ? hand[dropIdx]
                    : null;

                activeDraggedFromIndex = null;
                activeDraggedFromIndices = [];
                activeDraggedCardKey = null;
                activeDraggedCardKeys = [];

                if (selectedIndices.size > 1) {
                    alert("You can only have one card selected when discarding.");
                    return;
                }

                if (!Number.isInteger(dropIdx) || dropIdx < 0 || dropIdx >= hand.length) {
                    return;
                }

                selectedIndices.clear();
                isTablePlayActive = false;
                clearNewCardHighlights();

                if (isShanghaiDiscardCaller) {
                    rememberPendingDiscardInstance(dropIdx);
                    sendAction("SHANGHAI_DISCARD", { cardIndex: dropIdx, card: draggedCard });
                } else {
                    rememberPendingDiscardInstance(dropIdx);
                    sendAction("DISCARD", { cardIndex: dropIdx });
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
    controlsContainer.style.position = "relative";
    controlsContainer.style.zIndex = "120";
    controlsContainer.style.display = "flex";
    controlsContainer.style.flexDirection = "row";
    controlsContainer.style.flexWrap = "nowrap";
    controlsContainer.style.alignItems = "center";
    controlsContainer.style.justifyContent = "center";
    controlsContainer.style.minHeight = "44px";
    controlsContainer.style.maxWidth = "100%";
    controlsContainer.style.gap = "10px";
    controlsContainer.style.overflow = "visible";

    const playerZone = controlsContainer.closest(".player-zone");
    if (playerZone) {
        playerZone.style.position = "relative";
        playerZone.style.zIndex = "110";
        playerZone.style.overflow = "visible";
    }

    const myBuysRemaining = myData.buys_remaining ?? 3;
    const amIInterested = interestedList.includes(myName);

    const statusMsgEl = document.getElementById("status-msg");
    if (statusMsgEl) {
        statusMsgEl.innerHTML = `Connected as <strong style="color:#f1c40f;">${myName}</strong> | Buys Left: <strong style="color:#2ecc71;">${myBuysRemaining}</strong>${(!isPreDeal && !isDealVisualPhase && buyWindow.open && amIInterested) ? ` <span class="buy-flag">🚩 Wants to Buy</span>` : ""}`;

        statusMsgEl.querySelector(".buy-flag")?.remove();
        Array.from(statusMsgEl.childNodes).forEach((node) => {
            if (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) node.remove();
        });

        let newGroupBtn = document.getElementById("new-group-btn");
        if (!newGroupBtn) {
            newGroupBtn = document.createElement("button");
            newGroupBtn.id = "new-group-btn";
            newGroupBtn.type = "button";
            newGroupBtn.onclick = handleNewGroupAction;
        }
        newGroupBtn.innerText = "+ New Group";
        newGroupBtn.style.cssText = `position:relative; top:-2px; margin-left:6px; padding:0 10px; height:22px; display:${(!isPreDeal && !isDealVisualPhase) ? "inline-flex" : "none"}; align-items:center; justify-content:center; line-height:1; font-size:12px; font-weight:700; background:rgba(148,163,184,0.14); color:#d1d5db; border:1px solid rgba(148,163,184,0.42); border-radius:999px; cursor:pointer; vertical-align:middle;`;
        statusMsgEl.appendChild(document.createTextNode(" "));
        statusMsgEl.appendChild(newGroupBtn);
    }

    if (isPreDeal || isDealSequenceRunning) {
        if (turnBanner && isPreDeal) turnBanner.style.display = "none";
        if (deckPileWrapper && isPreDeal && !isLiveDealAnimation) {
            if (deckPileWrapper !== activeGameBoard) {
                deckPileWrapper.style.display = "none";
            } else if (deckCardEl) {
                deckCardEl.style.display = "none";
            }
        }
        if (discardContainer && isPreDeal && !isLiveDealAnimation) discardContainer.style.display = "none";

        const inlineContainer = document.getElementById("inline-laydown-container");
        const meldsBoard = document.getElementById("melds-board");
        const myMeldsBoard = document.getElementById("my-melds-board");
        if (inlineContainer) inlineContainer.style.display = "none";
        if (meldsBoard) meldsBoard.style.display = "none";
        if (myMeldsBoard) myMeldsBoard.style.display = "none";

        if (handContainer) {
            handContainer.classList.remove("deal-hidden");
            syncDealCardBacks(myName, liveDealtCountsByPlayer.get(myName) ?? 0, cardsPerPlayer);
        }

        return;
    } else if (handContainer) {
        handContainer.classList.remove("deal-hidden");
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
        const buyBtn = document.createElement("button");
        if (isMyTurn) {
            buyBtn.innerText = "Pick Up Discard";
            buyBtn.style.background = "#f1c40f";
            buyBtn.style.color = "#574800";
            buyBtn.disabled = !canDrawNow(state, myName) || Boolean(state.discard_blocked) || !state.pile_top;
            buyBtn.onclick = pickUpDiscard;
        } else if (myBuysRemaining <= 0) {
            buyBtn.innerText = "No Buys Remaining";
            buyBtn.disabled = true;
            buyBtn.classList.add("buy-btn-disabled");
        } else {
            buyBtn.innerText = amIInterested ? "Interested! (Click to Unflag)" : "Interested in Buying 🚩";
            buyBtn.style.background = amIInterested ? "#e74c3c" : "#f1c40f";
            buyBtn.style.color = amIInterested ? "#511913" : "#574800";
            buyBtn.onclick = () => sendAction("TOGGLE_BUY_INTEREST");
        }
        controlsContainer.appendChild(buyBtn);

        const discardKey = getShanghaiDiscardKey(state);
        if (lastShanghaiDiscardKey !== discardKey) {
            lastShanghaiDiscardKey = discardKey;
            if (!shanghaiState.active) {
                shanghaiState.claimedForCurrentDiscard = false;
            }
        }

        let shanghaiBtn = document.getElementById("shanghai-call-btn");
        if (!shanghaiBtn) {
            shanghaiBtn = document.createElement("button");
            shanghaiBtn.id = "shanghai-call-btn";
            shanghaiBtn.type = "button";
            shanghaiBtn.innerText = "⚡ Shanghai!";
        }

        const hasDiscard = Boolean(state.pile_top || (Array.isArray(state.discard_pile) && state.discard_pile.length > 0));
        const hasTableMeld = Object.values(state.players || {}).some(
            player => Array.isArray(player.table) && player.table.length > 0
        );
        const shanghaiCalled = Boolean(state.shanghai?.calledForCurrentDiscard);
        const shanghaiLocked = Array.isArray(state.shanghai?.lockedPlayers) && state.shanghai.lockedPlayers.includes(myName);
        const canCallShanghai = Boolean(
            state.status === "PLAYING" &&
            !isRoundOutPause &&
            !isDealVisualPhase &&
            hasDiscard &&
            hasTableMeld &&
            !shanghaiCalled &&
            !shanghaiLocked &&
            !shanghaiState.active &&
            !shanghaiState.claimedForCurrentDiscard
        );

        shanghaiBtn.style.display = "inline-flex";
        shanghaiBtn.disabled = !canCallShanghai;
        shanghaiBtn.style.opacity = canCallShanghai ? "1" : "0.5";
        shanghaiBtn.style.cursor = canCallShanghai ? "pointer" : "not-allowed";
        shanghaiBtn.title = shanghaiLocked
            ? "Shanghai is unavailable for you until the next round after an incorrect call."
            : "Call Shanghai on the current discard";
        shanghaiBtn.onclick = canCallShanghai ? () => requestShanghaiCall() : null;
        controlsContainer.appendChild(shanghaiBtn);
        controlsContainer.insertBefore(shanghaiBtn, controlsContainer.firstChild);
    } else if (isShanghaiDiscardCaller) {
        const shanghaiPromptEl = document.createElement("div");
        shanghaiPromptEl.style.cssText =
            "background:rgba(241,196,15,0.18); border:1px solid #f1c40f; padding:7px 14px; border-radius:6px; color:#f1c40f; font-weight:700; font-size:13px;";
        shanghaiPromptEl.innerText = "⚡ Select 1 card to discard for Shanghai";
        controlsContainer.appendChild(shanghaiPromptEl);

        const shanghaiDiscardBtn = document.createElement("button");
        shanghaiDiscardBtn.id = "shanghai-discard-btn";
        shanghaiDiscardBtn.type = "button";
        shanghaiDiscardBtn.innerText = "Discard for Shanghai";
        shanghaiDiscardBtn.style.background = "#e74c3c";
        shanghaiDiscardBtn.style.color = "#511913";
        shanghaiDiscardBtn.disabled = selectedIndices.size !== 1;
        shanghaiDiscardBtn.style.opacity = selectedIndices.size === 1 ? "1" : "0.5";
        shanghaiDiscardBtn.onclick = discardSelected;
        controlsContainer.appendChild(shanghaiDiscardBtn);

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
                actionBtn.innerText = "Lay Down";
                actionBtn.onclick = startInlineLaydown;
            } else {
                if (!isTablePlayActive) {
                    actionBtn.innerText = "Play on Table";
                    actionBtn.onclick = startInlineTablePlay;
                } else {
                    actionBtn.innerText = "Cancel Table Play";
                    actionBtn.style.background = "#7f8c8d";
                    actionBtn.style.color = "#26302f";
                    actionBtn.onclick = cancelTablePlay;
                }
            }
            actionBtn.style.marginRight = "10px";

            const discardBtn = document.createElement("button");
            discardBtn.innerText = "Discard Selected";
            discardBtn.style.background = "#e74c3c";
            discardBtn.style.color = "#511913";
            discardBtn.onclick = discardSelected;

            controlsContainer.appendChild(actionBtn);
            controlsContainer.appendChild(discardBtn);
        }
    } else if (shanghaiState.active && shanghaiState.callerId === myName) {
        const waitEl = document.createElement("div");
        waitEl.style.cssText =
            "background:rgba(241,196,15,0.16); border:1px solid #f1c40f; padding:7px 14px; border-radius:6px; color:#f1c40f; font-weight:700; font-size:13px;";
        waitEl.innerText = shanghaiState.phase === "choose_meld"
            ? "⚡ Select a highlighted meld for Shanghai"
            : "⚡ Preparing Shanghai discard...";
        controlsContainer.appendChild(waitEl);
    
    } else if (!evalWindow.open && !buyWindow.open) {
        const activePlayerName = state.current_turn;
        const activePlayerData = state.players[activePlayerName] || {};

        let statusText = `${activePlayerName} is thinking...`;
        if (!activePlayerData.has_drawn) {
            statusText = `${activePlayerName} is drawing a card...`;
        } else {
            statusText = `${activePlayerName} is deciding their move...`;
        }

        const waitingEl = document.createElement("div");
        waitingEl.style.color = "#aaa";
        waitingEl.style.fontStyle = "italic";
        waitingEl.style.fontSize = "14px";
        waitingEl.innerText = statusText;
        controlsContainer.appendChild(waitingEl);
    }

    if (Array.isArray(myData?.hand)) syncHandGroupsWithHand(myData.hand);
    syncHandGroupCategories();
    const normalizedGroupKey = JSON.stringify(handGroups);
    const newCountsKey = Array.from(newCardCounts.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([k, v]) => `${k}:${v}`);

    const handRenderKey = JSON.stringify({
        groups: handGroups,
        categories: handGroupCategories.map(group => group.type),
        wildRanks: Array.from(handRunWildRanks.entries()),
        hand: (myData.hand || []).map(c => `${c.value}|${c.suit}`),
        selected: Array.from(selectedIndices).sort((a, b) => a - b),
        assigned: isLaydownActive ? assignedHandIndices : null,
        isLaydownActive,
        newIdx: Array.from(newCardIndices).sort((a, b) => a - b),
        newCounts: newCountsKey,
        round: window.currentGameRound,
        laidDown: Boolean(myData.has_laid_down),
    });

    const prevGroupKey = handContainer.dataset.lastHandGroupsKey || "";
    const groupsChanged = prevGroupKey !== normalizedGroupKey;
    const shouldRebuildHand = handContainer.dataset.lastRenderKey !== handRenderKey;

    if (shouldRebuildHand) {
        handContainer.dataset.lastRenderKey = handRenderKey;
        handContainer.dataset.lastHandGroupsKey = normalizedGroupKey;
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
                    const isMultiDrag = selectedIndices.has(index) && selectedIndices.size > 1;
                    const batchIndices = isMultiDrag
                        ? Array.from(selectedIndices).sort((a, b) => a - b)
                        : [index];
                    const batchKeys = batchIndices
                        .map((idx) => indexToInstanceKey.get(idx) || cardInstanceKeys[idx] || cardKey(myData.hand[idx]))
                        .filter(Boolean);

                    activeDraggedCardKey = instKey;
                    activeDraggedFromIndex = index;
                    activeDraggedCardKeys = batchKeys;
                    activeDraggedFromIndices = batchIndices;
                    draggingHandCardKey = instKey;
                    reorderInsertIndex = null;
                    lastHandDragClientX = e.clientX || null;

                    createFloatingCardGhost(cardEl, e.clientX, e.clientY);

                    if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", instKey);
                        e.dataTransfer.setData("application/x-rummy-card-key", instKey);
                        e.dataTransfer.setData("application/x-rummy-card-keys", JSON.stringify(batchKeys));
                        if (typeof e.dataTransfer.setDragImage === "function") {
                            const emptyCanvas = document.createElement("canvas");
                            emptyCanvas.width = 1;
                            emptyCanvas.height = 1;
                            e.dataTransfer.setDragImage(emptyCanvas, 0, 0);
                        }
                    }

                    requestAnimationFrame(() => {
                        document.querySelectorAll(".playing-card").forEach((el) => {
                            if (batchKeys.includes(el.dataset.cardKey)) {
                                el.style.opacity = "0.35";
                            }
                        });
                    });
                };

                cardEl.ondragend = () => {
                    cardEl.style.opacity = "";
                    activeDraggedCardKey = null;
                    activeDraggedFromIndex = null;
                    activeDraggedCardKeys = [];
                    activeDraggedFromIndices = [];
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
                    e.preventDefault();
                    e.stopPropagation();

                    const key = draggingHandCardKey || activeDraggedCardKey;
                    if (!key) return;

                    const targetCluster = cardEl.closest(".hand-group-cluster");
                    const targetGroupIdx = targetCluster ? Number(targetCluster.dataset.groupIdx) : NaN;
                    const sourceCluster = document.querySelector(`.playing-card[data-card-key="${CSS.escape(key)}"]`)?.closest(".hand-group-cluster");
                    const sourceGroupIdx = sourceCluster ? Number(sourceCluster.dataset.groupIdx) : NaN;

                    let keysToMove = activeDraggedCardKeys.length > 0 ? [...activeDraggedCardKeys] : [key];
                    if (keysToMove.length <= 1 && e.dataTransfer) {
                        const rawBatch = e.dataTransfer.getData("application/x-rummy-card-keys");
                        if (rawBatch) {
                            try {
                                const parsed = JSON.parse(rawBatch);
                                if (Array.isArray(parsed) && parsed.length > 0) keysToMove = parsed;
                            } catch (_) {}
                        }
                    }

                    if (Number.isInteger(targetGroupIdx) && Number.isInteger(sourceGroupIdx) && targetGroupIdx !== sourceGroupIdx) {
                        const targetRow = cardEl.closest(".hand-group-cards-row");
                        const dropSlot = targetRow ? getTargetSlotInRow(targetRow, e.clientX, key) : null;
                        if (keysToMove.length === 1) setRunWildRankFromDrop(targetRow, key, e.clientX);
                        clearMultiCardDragState();
                        moveCardToGroup(keysToMove, targetGroupIdx, dropSlot);
                        return;
                    }

                    const parentRow = cardEl.closest(".hand-group-cards-row");
                    if (parentRow && typeof parentRow.ondrop === "function") {
                        if (typeof e.clientX === "number" && Number.isFinite(e.clientX) && e.clientX !== 0) {
                            lastHandDragClientX = e.clientX;
                        }
                        parentRow.ondrop(e);
                    } else {
                        clearMultiCardDragState();
                    }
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

                    // 1) Group-onto-group drag
                    if (activeDraggedGroupIdx !== null && activeDraggedGroupIdx !== undefined) {
                        const sourceGroupIdx = activeDraggedGroupIdx;
                        const shouldMerge = clusterEl.classList.contains("drag-over") && sourceGroupIdx !== gIdx;
                        const dropSlot = groupReorderInsertIndex;

                        clearGroupReorderIndicators(handContainer);
                        clearMultiCardDragState();

                        if (shouldMerge) {
                            mergeHandGroups(sourceGroupIdx, gIdx);
                        } else if (sourceGroupIdx !== gIdx) {
                            reorderHandGroupsAtSlot(sourceGroupIdx, dropSlot);
                        }
                        return;
                    }

                    // 2) Card / multi-card drop onto cluster
                    let keysToMove = [];
                    if (activeDraggedCardKeys.length > 0) {
                        keysToMove = [...activeDraggedCardKeys];
                    } else if (e.dataTransfer) {
                        const rawBatch = e.dataTransfer.getData("application/x-rummy-card-keys");
                        if (rawBatch) {
                            try {
                                const parsed = JSON.parse(rawBatch);
                                if (Array.isArray(parsed)) keysToMove = parsed;
                            } catch (_) {}
                        }
                        if (keysToMove.length === 0) {
                            const single = activeDraggedCardKey || e.dataTransfer.getData("application/x-rummy-card-key");
                            if (single) keysToMove = [single];
                        }
                    }

                    clearMultiCardDragState();
                    if (keysToMove.length > 0) {
                        moveCardToGroup(keysToMove, gIdx);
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
                    "border-left: 2px dashed rgba(148, 163, 184, 0.85)",
                    "filter: drop-shadow(0 0 1px rgba(15, 23, 42, 0.55))",
                    "pointer-events: none",
                    "z-index: 40",
                    "transform: translateX(-50%)"
                ].join(";");
                const splitScissorGradientId = `split-scissor-gold-${gIdx}`;
                splitGuideEl.innerHTML = `<span class="group-split-scissors" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="${splitScissorGradientId}" x1="3" y1="4" x2="21" y2="20" gradientUnits="userSpaceOnUse"><stop stop-color="#fff2a6"/><stop offset="0.48" stop-color="#f1c40f"/><stop offset="1" stop-color="#d28b08"/></linearGradient></defs><circle cx="5.1" cy="6.4" r="3.25" fill="#101b16" stroke="url(#${splitScissorGradientId})" stroke-width="1.8"/><circle cx="5.1" cy="17.6" r="3.25" fill="#101b16" stroke="url(#${splitScissorGradientId})" stroke-width="1.8"/><path d="M7.7 8.4 11.4 11.5 21 4.2M7.7 15.6 11.4 12.5 21 19.8" stroke="url(#${splitScissorGradientId})" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/><circle cx="11.5" cy="12" r="1.55" fill="#fff2a6" stroke="#8f6500" stroke-width="0.7"/></svg></span>`;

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
                    if (!activeDraggedCardKey) return;
                    if (activeDraggedCardKeys.length > 1) {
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
                    }, 700);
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
                    if (!e.relatedTarget || !cardsRowEl.contains(e.relatedTarget)) {
                        clearReorderIndicators(cardsRowEl);
                    }
                };

                cardsRowEl.ondrop = (e) => {
                    if (activeDraggedGroupIdx !== null) return;
                    const movedKey = draggingHandCardKey || activeDraggedCardKey;
                    if (!movedKey) return;

                    e.preventDefault();
                    e.stopPropagation();

                    let batchSnapshot = activeDraggedCardKeys.length > 0 ? [...activeDraggedCardKeys] : [];
                    if (batchSnapshot.length <= 1 && e.dataTransfer) {
                        const rawBatch = e.dataTransfer.getData("application/x-rummy-card-keys");
                        if (rawBatch) {
                            try {
                                const parsed = JSON.parse(rawBatch);
                                if (Array.isArray(parsed) && parsed.length > 1) {
                                    batchSnapshot = parsed;
                                }
                            } catch (_) {}
                        }
                    }

                    const dropSlot = reorderInsertIndex !== null
                        ? reorderInsertIndex
                        : getTargetSlotInRow(cardsRowEl, e.clientX, movedKey);

                    if (batchSnapshot.length <= 1) setRunWildRankFromDrop(cardsRowEl, movedKey, e.clientX);
                    clearReorderIndicators(cardsRowEl);
                    clearNewCardHighlights();
                    clearMultiCardDragState();

                    const existingKeySet = new Set(
                        Array.from(cardsRowEl.querySelectorAll(".playing-card"))
                            .map(el => el.dataset.cardKey)
                            .filter(Boolean)
                    );
                    const keysToInsert = (batchSnapshot.length > 1 && batchSnapshot.includes(movedKey))
                        ? batchSnapshot.filter(k => existingKeySet.has(k))
                        : [movedKey];
                    const insertSet = new Set(keysToInsert);

                    const orderedKeys = Array.from(cardsRowEl.querySelectorAll(".playing-card"))
                        .map(el => el.dataset.cardKey)
                        .filter(k => k && !insertSet.has(k));

                    const clampedSlot = Math.max(0, Math.min(dropSlot, orderedKeys.length));
                    orderedKeys.splice(clampedSlot, 0, ...keysToInsert);

                    const keyToCard = new Map();
                    myData.hand.forEach((c, i) => {
                        const k = indexToInstanceKey.get(i) || cardInstanceKeys[i] || cardKey(c);
                        keyToCard.set(k, c);
                    });

                    const reorderedGroupCards = orderedKeys
                        .map(k => keyToCard.get(k))
                        .filter(Boolean);
                    if (reorderedGroupCards.length === 0) return;

                    handGroups = handGroups
                        .map((grp, idx) => {
                            const filtered = grp.filter(k => !insertSet.has(k));
                            return idx === gIdx ? [...orderedKeys] : filtered;
                        })
                        .filter(grp => grp.length > 0);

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

                    clearNewCardHighlights();
                    myData.hand = fullReorderedHand;
                    window._pendingReorderHand = fullReorderedHand.map(c => ({ value: c.value, suit: c.suit }));
                    window._pendingReorderUntil = Date.now() + 1500;
                    previousHandSnapshot = fullReorderedHand.map(c => ({ value: c.value, suit: c.suit }));
                    selectedIndices.clear();
                    syncHandGroupsWithHand(fullReorderedHand);

                    const handContainerEl = document.getElementById("my-hand");
                    if (handContainerEl) {
                        delete handContainerEl.dataset.lastRenderKey;
                        delete handContainerEl.dataset.lastHandGroupsKey;
                    }

                    renderGame(lastKnownState, { resizeHand: true, resizeReason: "group-change", forceResize: true });

                    if (ws && ws.readyState === WebSocket.OPEN) {
                        sendAction("REORDER_HAND", { hand: fullReorderedHand });
                    }
                };

                groupIndices.forEach(idx => {
                    const cardEl = buildCardElementForIndex(idx);
                    if (cardEl) cardsRowEl.appendChild(cardEl);
                });
                const category = handGroupCategories[gIdx]?.type ?? "";
                const categoryLabel = document.createElement("label");
                categoryLabel.className = "hand-group-category";
                const categorySelect = document.createElement("select");
                categorySelect.setAttribute("aria-label", `Group ${gIdx + 1} type`);
                for (const type of ["", "Run", "Set", "Discard"]) {
                    categorySelect.add(new Option(type, type, false, type === category));
                }
                categorySelect.addEventListener("change", () => {
                    if (!handGroupCategories[gIdx]) return;
                    handGroupCategories[gIdx].type = categorySelect.value;
                    renderGame(lastKnownState, { resizeHand: true, resizeReason: "group-change", forceResize: true });
                });
                categoryLabel.appendChild(categorySelect);
                applyGroupSpacing(cardsRowEl, groupIndices, myData.hand, category);
                attachGroupSplitHover(cardsRowEl, gIdx, groupIndices.length);
                clusterEl.appendChild(categoryLabel);
                clusterEl.appendChild(cardsRowEl);
                clusterEl.appendChild(dragHandle);
                handContainer.appendChild(clusterEl);
            });

            const totalVisibleCards = (myData && Array.isArray(myData.hand))
                ? myData.hand.filter((_, idx) => !(isLaydownActive && Object.values(assignedHandIndices).includes(idx))).length
                : 0;

            if (totalVisibleCards > 0) {
                handContainer.style.display = "flex";
                handContainer.style.flexWrap = "wrap";
                handContainer.style.justifyContent = "center";
                handContainer.style.alignItems = "flex-start";
                handContainer.style.alignContent = "flex-start";
                handContainer.style.width = "100%";
                handContainer.style.overflow = "visible";

                if (!options.skipHandResize) {
                    const sizeActionReasons = new Set([
                        "draw",
                        "buy",
                        "discard",
                        "laydown",
                        "table-play",
                        "group-change",
                        "deal",
                        "forced",
                    ]);
                    const requestedResize = Boolean(
                        options.resizeHand || (options.resizeReason && sizeActionReasons.has(options.resizeReason))
                    );

                   const isWindowTransitionOnly =
                        !options.resizeHand &&
                        !options.forceResize &&
                        options.resizeReason !== "group-change" &&
                        handContainer.dataset.layoutInitialized === "true";

                    if (requestedResize || (!isWindowTransitionOnly && groupsChanged) || !handContainer.dataset.layoutInitialized) {
                        requestHandResize(options.resizeReason || (groupsChanged ? "group-change" : "init"), {
                            force: Boolean(
                                (options.forceResize && options.resizeReason !== "group-change") ||
                                !handContainer.dataset.layoutInitialized
                            ),
                            allowSpacingUpdate: true,
                        });
                    }
                }
            } else {
                const controlsEl = document.getElementById("player-controls-container");
                handContainer.style.transform = "translateY(0px)";
                if (controlsEl) {
                    controlsEl.style.transform = "translateY(0px)";
                    controlsEl.style.marginTop = "0px";
                }
            }
        }
    }

    const inlineContainer = document.getElementById("inline-laydown-container");
    if (inlineContainer) {
        if (isLaydownActive && !isRoundOutPause && !isDealVisualPhase && !isWildPlacementModalOpen()) {
            inlineContainer.style.display = "block";
            inlineContainer.style.position = "fixed";
            inlineContainer.style.top = "44%";
            inlineContainer.style.left = "50%";
            inlineContainer.style.transform = "translate(-50%, -50%)";
            inlineContainer.style.zIndex = "1500";
            inlineContainer.style.width = "fit-content";
            inlineContainer.style.minWidth = "260px";
            inlineContainer.style.maxWidth = "92vw";
            inlineContainer.style.maxHeight = "70vh";
            inlineContainer.style.overflowY = "auto";
            inlineContainer.style.opacity = "1";
            inlineContainer.style.background = "#0f2920";
            inlineContainer.style.boxShadow = "0 18px 42px rgba(0, 0, 0, 0.7)";
            renderInlineSlots();
        } else {
            inlineContainer.style.display = "none";
        }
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
    const currentMeldCardsForAnim = new Map();

    Object.entries(state.players || {}).forEach(([pName, pInfo]) => {
        currentCardCounts.set(pName, pInfo.card_count ?? 0);
        const tableArr = pInfo.table || [];
        currentMeldCounts.set(pName, tableArr.length);
        tableArr.forEach((mObj, mIdx) => {
            const wildCount = (mObj.cards || []).filter(isWildCard).length;
            currentMeldWildCounts.set(`${pName}:${mIdx}`, wildCount);
            currentMeldCardCounts.set(`${pName}:${mIdx}`, (mObj.cards || []).length);
            currentMeldCardsForAnim.set(
                `${pName}:${mIdx}`,
                (mObj.cards || []).map(c => getCardIdentityKey(c) || cardKey(c))
            );
        });
    });

    const currTotalTableCards = Object.values(state.players || {}).reduce((sum, pInfo) => {
        const table = pInfo?.table || [];
        return sum + table.reduce((mSum, mObj) => mSum + (mObj?.cards?.length || 0), 0);
    }, 0);

    if (
        !isLocalRender &&
        !isPreDeal &&
        !isDealVisualPhase &&
        prevDeckCountForAnim !== null &&
        prevCardCountsForAnim.size > 0 &&
        state.status === "PLAYING"
    ) {
        const ev = state.recent_event || null;
        const evKind = String(ev?.kind || ev?.type || "").toUpperCase();
        const isBuyEvent = evKind === "BOUGHT" || evKind === "BUY";
        const isMeldEvent =
            evKind.includes("MELD") ||
            evKind.includes("LAY") ||
            evKind.includes("OFF") ||
            evKind.includes("TABLE");
        const isPilePickupEvent =
            evKind === "DRAW_FROM_PILE" ||
            evKind === "PICKUP_DISCARD" ||
            evKind === "DRAW_DISCARD";

        const tableCardsGrew =
            prevTotalTableCardsForAnim !== null && currTotalTableCards > prevTotalTableCardsForAnim;
        const pileTopChanged = JSON.stringify(currentPileTop) !== JSON.stringify(prevPileTopForAnim);
        let didPopDiscard = false;
        let handledPileChange = false;

        if (isBuyEvent && discardStack.length > 0) {
            popDiscardStackCard();
            didPopDiscard = true;
        }

        const pickupActor =
            (isPilePickupEvent && (ev?.player || ev?.actor)) ||
            window._pendingPilePickupActor ||
            null;
        const pickupCard = ev?.card || prevPileTopForAnim || window._pendingPilePickupCard || null;

        const pickupActorCountIncreased = Boolean(
            pickupActor &&
            (state.players?.[pickupActor]?.card_count ?? 0) >
                (prevCardCountsForAnim.get(pickupActor) ?? 0)
        );
        if (isPilePickupEvent && pickupActor && pickupCard && pickupActorCountIncreased && !handledPileChange) {
            handledPileChange = true;
            // The picked-up top card is no longer in the discard history. Pop
            // exactly one occurrence even when another identical card remains.
            popDiscardStackCard();
            window._pendingPilePickupActor = null;
            window._pendingPilePickupCard = null;
            animateFlyingCard("to_player", pickupActor, pickupCard, true);
            playCardFlick(80);
        }

        Object.entries(state.players || {}).forEach(([pName, pInfo]) => {
            const prevCount = prevCardCountsForAnim.get(pName) ?? 0;
            const currCount = pInfo.card_count ?? 0;

            if (currCount > prevCount) {
                const diff = currCount - prevCount;
                const deckDropped = currentDeckCount < prevDeckCountForAnim;

                if (!deckDropped && prevPileTopForAnim && !didPopDiscard && !handledPileChange && (isBuyEvent || ev?.player === pName || window._pendingPilePickupActor === pName)) {
                    if (discardStack.length > 0) popDiscardStackCard();
                    didPopDiscard = true;
                    handledPileChange = true;
                    window._pendingPilePickupActor = null;
                    window._pendingPilePickupCard = null;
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
                const actorMatches = !ev?.player || ev.player === pName;
                const isTablePlay = isMeldEvent || tableCardsGrew;
                const isDiscard =
                    diff === 1 &&
                    currentPileTop &&
                    actorMatches &&
                    !isTablePlay &&
                    !isBuyEvent;

                if (isDiscard && !handledPileChange) {
                    handledPileChange = true;
                    pushDiscardStackCard(currentPileTop);
                    animateFlyingCard("to_pile", pName, currentPileTop, false);
                    playCardFlick(-70);
                }
            }
        });
    }
    if (!isLocalRender) prevTotalTableCardsForAnim = currTotalTableCards;

    if (
        !isLocalRender &&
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
                const prevWilds = prevMeldWildCountsForAnim.get(key);
                const currWilds = (mObj.cards || []).filter(isWildCard).length;
                const reclaimedWilds = prevWilds !== undefined ? Math.max(0, prevWilds - currWilds) : 0;
                let incomingFlightStarted = false;
                if (prevCards !== undefined && (currCards > prevCards || reclaimedWilds > 0) && state.current_turn) {
                    const meldEl = findMeldElement(pName, mIdx);
                    const prevKeys = prevMeldCardsForAnim.get(key) || [];
                    const remainingPrevKeys = [...prevKeys];
                    const addedCards = [];

                    for (const c of (mObj.cards || [])) {
                        const k = getCardIdentityKey(c) || cardKey(c);
                        const foundIdx = remainingPrevKeys.indexOf(k);
                        if (foundIdx !== -1) {
                            remainingPrevKeys.splice(foundIdx, 1);
                        } else {
                            addedCards.push(c);
                        }
                    }

                    for (const card of addedCards.slice(0, 3)) {
                        incomingFlightStarted = animateFlyingCard("to_meld", state.current_turn, card, false, meldEl) || incomingFlightStarted;
                    }
                    if (addedCards.length) {
                        playCardFlick(140);
                        playMeldTap(addedCards.length);
                    }
                }

                if (reclaimedWilds > 0 && state.current_turn) {
                    const actor = state.current_turn;
                    const returnWild = () => {
                        const meldEl = findMeldElement(pName, mIdx);
                        if (animateFlyingCard("from_meld_to_player", actor, { value: "2", suit: "♠" }, false, meldEl)) {
                            playCardFlick(140);
                        }
                    };
                    if (incomingFlightStarted) setTimeout(returnWild, 420);
                    else returnWild();
                }
            });
        });
    }

    const recentEvt = state.recent_event;
    if (recentEvt && recentEvt.seq && recentEvt.player && recentEvt.kind && recentEvt.kind !== "CLEAN_DEAL") {
        const evtKey = `${recentEvt.seq}-${recentEvt.player}-${recentEvt.kind}`;
        if (window.__lastRenderedEventKey !== evtKey) {
            window.__lastRenderedEventKey = evtKey;

           if (recentEvt.kind === "BOUGHT" && typeof playBuyChime === "function") {
                playBuyChime();
            }
            if (recentEvt.kind === "SHANGHAI") playShanghaiSiren();
            if (recentEvt.kind === "SHANGHAI_PENALTY") playSoftErrorTap();
            if (typeof attachPlayerStamp === "function") {
                attachPlayerStamp(recentEvt.player, recentEvt.kind);
            }
            if (recentEvt.kind === "DOWN_AND_OUT" || recentEvt.kind === "OUT") {
                if (typeof playStampSlam === "function") playStampSlam(true);
                if (typeof playLayDownCheer === "function") playLayDownCheer();
            }

            if (stampClearTimer) {
                clearTimeout(stampClearTimer);
            }
            stampClearTimer = setTimeout(() => {
                document.querySelectorAll(".out-stamp:not(.stamp-clean-deal)").forEach((el) => el.remove());
            }, 2200);
        }
    }

    if (!isPreDeal && !isDealVisualPhase && state.status === "PLAYING" && state.current_turn === myName && prevTurnForChime !== myName) {
        if (shouldTriggerCue(`my-turn-${window.currentGameRound}-${state.current_turn}`, 1200)) {
            playCardFlick(220);
        }
    }
    prevTurnForChime = state.current_turn;

    if (!isLocalRender) {
        prevDeckCountForAnim = currentDeckCount;
        prevPileTopForAnim = currentPileTop;
        prevCardCountsForAnim = currentCardCounts;
        prevMeldCountsForAnim = currentMeldCounts;
        prevMeldWildCountsForAnim = currentMeldWildCounts;
        prevMeldCardCountsForAnim = currentMeldCardCounts;
        prevMeldCardsForAnim = currentMeldCardsForAnim;
    }
    prevTurnPlayerForAnim = state.current_turn;
}
