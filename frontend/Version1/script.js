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

// --- New Card Highlight Tracking ---
let previousHandSnapshot = null;
let newCardCounts = new Map();
let newCardIndices = new Set();

function cardKey(card) {
    return `${card.value}|${card.suit}`;
}

function updateNewCardHighlights(state) {
    if (!state || !state.players || !state.players[myName]) return;
    const currentHand = state.players[myName].hand || [];

    if (previousHandSnapshot !== null && state.status === "PLAYING") {
        const prevLen = previousHandSnapshot.length;
        const currLen = currentHand.length;

        // Check if the previous hand is still an exact prefix of the current hand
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

// --- Round Contract Definitions (Type + Size) ---
let roundContractStructure = {
    1: [{type: "Set", size: 3}],                                  // Round 1: 1 Set of 3
    2: [{type: "Run", size: 4}]                                   // Round 2: 1 Run of 4
};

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

    // Can't go higher than Ace -> force low end
    if (hasAce && !hasThree) return "low";

    // Can't go lower than 3 -> force high end
    if (hasThree && !hasAce) return "high";

    // Both ends capped (e.g. A..3) -> nothing to choose between
    if (hasAce && hasThree) return "low";

    // Neither boundary hit -> ask the player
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

        // Calculate maximum allowed wilds on High (up to Ace=14) and Low (down to 3)
        const nonWildVals = (cards || [])
            .filter(c => !isWildCard(c))
            .map(c => RUN_VALUE_MAP[c.value])
            .filter(v => v !== undefined);

        const maxHighAllowed = nonWildVals.length > 0 ? Math.max(0, 14 - Math.max(...nonWildVals)) : extraWilds;
        const maxLowAllowed = nonWildVals.length > 0 ? Math.max(0, Math.min(...nonWildVals) - 3) : extraWilds;

        let highCount = 0;
        let lowCount = 0;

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

    console.log("Wild splitter opened:", { labelPrefix, extraWilds, cards });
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
    const structure = roundContractStructure[roundNum];
    if (!structure || structure.length === 0) {
        return { heading: `Round ${roundNum}`, detail: "" };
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

    return {
        heading: `Round ${roundNum}`,
        detail: parts.join(", ")
    };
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

function renderInlineSlots() {
    const container = document.getElementById("inline-slots-container");
    container.innerHTML = "";
    
    const currentRound = window.currentGameRound || 1;
    const structure = roundContractStructure[currentRound] || [{type: "Set", size: 3}];
    const myData = (lastKnownState && lastKnownState.players) ? lastKnownState.players[myName] : {};
    
    let globalSlotCounter = 0;

    structure.forEach((contractGroupInfo, meldIdx) => {
        const meldSize = contractGroupInfo.size;
        const groupType = contractGroupInfo.type; // "Set" or "Run"

        let meldSlotIndices = [];
        for(let i = 0; i < meldSize; i++) {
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
        meldGroup.title = `Click here to drop your selected cards into this ${groupType}`;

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
                const isRed = (c.suit === "♡" || c.suit === "♢");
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
                slot.innerHTML = `<div style="font-size:9px;">${labelVal}</div><div style="font-size:14px;">${c.suit}</div>`;
            } else {
                slot.innerText = "+";
            }
            slotsRow.appendChild(slot);
        });

        meldGroup.appendChild(slotsRow);

        meldGroup.onclick = () => {
            if (selectedIndices.size === 0) {
                meldSlotIndices.forEach(idx => delete assignedHandIndices[idx]);
                renderGameCurrentState();
                return;
            }

            let sortedSelectedIndices = Array.from(selectedIndices).sort((a,b) => a - b);
            let emptySlotsInMeld = meldSlotIndices.filter(idx => assignedHandIndices[idx] === undefined);

            let fillCount = Math.min(sortedSelectedIndices.length, emptySlotsInMeld.length);
            for (let i = 0; i < fillCount; i++) {
                assignedHandIndices[emptySlotsInMeld[i]] = sortedSelectedIndices[i];
            }

            selectedIndices.clear();
            renderGameCurrentState();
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
    const structure = roundContractStructure[currentRound];
    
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
    
    isLaydownActive = false;
    assignedHandIndices = {};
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

    let cardsToPlay = [];
    selectedIndices.forEach(idx => {
        if (myData.hand[idx]) {
            cardsToPlay.push(myData.hand[idx]);
        }
    });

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

function connect() {
    myName = document.getElementById("username").value.trim();
    if (!myName) { alert("Enter a name!"); return; }

    document.getElementById("setup").style.display = "none";
    document.getElementById("game").style.display = "flex";
    document.getElementById("display-name").innerText = myName;

    const roomId = "family-room";
    ws = new WebSocket(`ws://localhost:8000/ws/${roomId}/${myName}`);

    ws.onmessage = function(event) {
        const data = JSON.parse(event.data);
        if (data.type === "ERROR") {
            alert(data.message);
            return;
        }

        if (data.type === "GAME_STATE") {
            updateNewCardHighlights(data.state);
            lastKnownState = data.state;
            renderGame(data.state);
        }
    };
}

function sendAction(actionType, extraData = {}) {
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

    if (lobbyContainer) lobbyContainer.style.display = "none";
    if (activeGameBoard) activeGameBoard.style.display = "none";
    if (roundEndContainer) roundEndContainer.style.display = "block";

    const summary = state.round_summary;
    if (!summary || !listEl) return;

    const roundKey = `${summary.round_number}-${summary.winner}`;
    const titleEl = document.getElementById("round-end-title");
    const subtitleEl = document.getElementById("round-end-subtitle");

    const totalRounds = Object.keys(roundContractStructure).length;
    const isGameOver = summary.round_number >= totalRounds;

    if (titleEl) titleEl.innerText = isGameOver ? "🏆 Game Over - Final Standings!" : `Round ${summary.round_number} Complete!`;
    if (subtitleEl) subtitleEl.innerText = isGameOver ? "All rounds finished. Check out the final scores!" : `${summary.winner} went out! Tallying scores...`;

    // Render ready status for each player between rounds
    if (readyListEl && state.players) {
        readyListEl.innerHTML = "";
        if (isGameOver) {
            readyListEl.style.display = "none";
        } else {
            readyListEl.style.display = "flex";
            const order = state.player_order && state.player_order.length > 0 ? state.player_order : Object.keys(state.players);
            order.forEach((pName) => {
                const pData = state.players[pName] || {};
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

    // Always provide "See Detailed Scores" on between-round & end-game screens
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
            newGameBtn.onclick = () => location.reload();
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

    // Only run the initial score tally + FLIP rank animation once per round end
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
        deltaBadge.innerText = entry.went_out ? "OUT (0)" : `+${entry.round_points}`;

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

// Modal Handlers for Detailed Crosstable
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

function renderGame(state) {
    lastKnownState = state;
    const lobbyContainer = document.getElementById("lobby-container");
    const activeGameBoard = document.getElementById("active-game-board");
    const roundEndContainer = document.getElementById("round-end-container");

    window.currentGameRound = state.current_round || 1;

    if (state.status === "WAITING" || state.status === "SPINNING" || state.status === "COUNTDOWN" || state.status === "ROUND_COUNTDOWN") {
        if (roundEndContainer) roundEndContainer.style.display = "none";
        lobbyContainer.style.display = "block";
        activeGameBoard.style.display = "none";

        const lobbyList = document.getElementById("lobby-player-list");
        lobbyList.innerHTML = "";
        
        let amIReady = false;
        let displayOrder = state.player_order && state.player_order.length > 0 ? state.player_order : Object.keys(state.players);

        displayOrder.forEach((name, idx) => {
            const pData = state.players[name] || {};
            if (name === myName && pData.is_ready) {
                amIReady = true;
            }

            const item = document.createElement("div");
            item.style.background = "rgba(255,255,255,0.1)";
            item.style.padding = "10px 15px";
            item.style.borderRadius = "6px";
            item.style.display = "flex";
            item.style.justifyContent = "space-between";
            item.style.alignItems = "center";
            item.style.fontSize = "16px";
            
            const nameSpan = document.createElement("span");
            const prefix = state.status !== "WAITING" ? `#${idx + 1} ` : "";
            nameSpan.innerText = prefix + (name === myName ? `${name} (You)` : name);
            if (idx === 0 && state.status !== "WAITING") {
                nameSpan.style.color = "#f1c40f";
                nameSpan.style.fontWeight = "bold";
            }
            
            const statusSpan = document.createElement("span");
            statusSpan.innerText = pData.is_ready ? "✓ Ready" : "Waiting...";
            statusSpan.style.color = pData.is_ready ? "#2ecc71" : "#e74c3c";
            statusSpan.style.fontWeight = "bold";

            item.appendChild(nameSpan);
            item.appendChild(statusSpan);
            lobbyList.appendChild(item);
        });

        const readyBtn = document.getElementById("ready-btn");
        const countdownDisplay = document.getElementById("countdown-display");
        const wheelContainer = document.getElementById("wheel-container");
        const subtitle = document.getElementById("lobby-subtitle");

        if (state.status === "WAITING") {
            isSpinningActive = false;
            wheelContainer.style.display = "none";
            countdownDisplay.style.display = "none";
            readyBtn.style.display = "block";
            subtitle.innerText = "Click Ready when you are set to play";
            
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
            countdownDisplay.style.display = "none";
            wheelContainer.style.display = "block";
            subtitle.innerText = "All players ready! Determining turn order...";

            const spinningNameEl = document.getElementById("spinning-name");
            let namesPool = Object.keys(state.players);
            let counter = 0;
            let speed = 40; 
            
            function spinCycle() {
                if (state.status !== "SPINNING") return;
                spinningNameEl.innerText = namesPool[Math.floor(Math.random() * namesPool.length)];
                counter++;
                if (counter < 50) {
                    setTimeout(spinCycle, speed);
                } else {
                    spinningNameEl.innerText = `🎉 ${state.selected_starter} Goes First! 🎉`;
                }
            }

            if (!isSpinningActive) {
                isSpinningActive = true;
                spinCycle();
            }
        } 
        else if (state.status === "COUNTDOWN") {
            isSpinningActive = false;
            wheelContainer.style.display = "none";
            readyBtn.style.display = "none";
            countdownDisplay.style.display = "block";
            countdownDisplay.innerText = `Game starting in ${state.countdown} seconds...`;
            subtitle.innerText = `First Player: ${state.selected_starter}`;
        }
        else if (state.status === "ROUND_COUNTDOWN") {
            isSpinningActive = false;
            wheelContainer.style.display = "none";
            readyBtn.style.display = "none";
            countdownDisplay.style.display = "block";
            const nextRoundNum = (state.current_round || 1) + 1;
            countdownDisplay.innerText = `Round ${nextRoundNum} starting in ${state.countdown}...`;
            subtitle.innerText = "Get ready for the next round!";
        }
        return;
    }

    if (state.status === "ROUND_END") {
        renderRoundEndScreen(state);
        return;
    }

    if (roundEndContainer) roundEndContainer.style.display = "none";
    lobbyContainer.style.display = "none";
    activeGameBoard.style.display = "flex";

    const roundTitleEl = document.getElementById("round-title");
    if (roundContractStructure[window.currentGameRound]) {
        const formatted = formatRoundRequirement(window.currentGameRound);
        roundTitleEl.innerHTML = `
            <div class="round-heading">${formatted.heading}</div>
            ${formatted.detail ? `<div class="round-contract">${formatted.detail}</div>` : ""}
        `;
    } else {
        roundTitleEl.innerHTML = `
            <div class="round-heading">Round ${window.currentGameRound}</div>
            ${state.round_requirement ? `<div class="round-contract">${state.round_requirement}</div>` : ""}
        `;
    }

    document.getElementById("deck-count").innerText = state.deck_count;
    const turnBanner = document.getElementById("turn-banner");

    if (state.current_turn === myName) {
        turnBanner.innerText = "YOUR TURN!";
        turnBanner.style.color = "#2ecc71";
    } else {
        turnBanner.innerText = `${state.current_turn}'s Turn`;
        turnBanner.style.color = "#f1c40f";
    }

    const evalWindow = state.eval_window || { open: false, remaining_seconds: 0 };
    const buyWindow = state.buy_window || { open: false, remaining_seconds: 0, interested: [] };
    const interestedList = buyWindow.interested || [];

    const deckCardEl = document.querySelector("#active-game-board .card.deck-back");
    if (deckCardEl) {
        if (evalWindow.open) {
            deckCardEl.style.opacity = "0.45";
            deckCardEl.style.cursor = "not-allowed";
            deckCardEl.title = `Evaluating hands (${evalWindow.remaining_seconds}s)`;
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

    const opponentsContainer = document.getElementById("opponents-list");
    opponentsContainer.innerHTML = "";
    for (let [name, pData] of Object.entries(state.players)) {
        if (name === myName) continue;
        const buysLeft = pData.buys_remaining ?? 3;
        const wantsBuy = buyWindow.open && interestedList.includes(name);
        const badge = document.createElement("div");
        badge.className = `player-badge ${state.current_turn === name ? 'active-turn' : ''}`;
        badge.innerHTML = `
            <div><strong>${name}</strong></div>
            <div>${pData.card_count} cards | Buys: ${buysLeft}</div>
            ${wantsBuy ? `<div class="buy-flag">🚩 Wants to Buy</div>` : ""}
        `;
        opponentsContainer.appendChild(badge);
    }

    const discardContainer = document.getElementById("discard-pile");
    if (state.pile_top) {
        const c = state.pile_top;
        const isRed = (c.suit === "♡" || c.suit === "♢");
        const isWild = isWildCard(c);
        const label = c.value === "T" ? "10" : c.value;
        if (evalWindow.open) {
            discardContainer.innerHTML = `
                <div class="card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''}" style="opacity:0.65; cursor:not-allowed;" title="Evaluating hands (${evalWindow.remaining_seconds}s)">
                    <div>${label}</div>
                    <div style="font-size: 28px;">${c.suit}</div>
                </div>
            `;
        } else {
            discardContainer.innerHTML = `
                <div class="card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''}" onclick="sendAction('DRAW_FROM_PILE')" title="Click to pick up discard">
                    <div>${label}</div>
                    <div style="font-size: 28px;">${c.suit}</div>
                </div>
            `;
        }
    } else {
        discardContainer.innerHTML = `<div class="card" style="opacity:0.3; cursor:default; font-size:14px;">Empty</div>`;
    }

    const controlsContainer = document.getElementById("player-controls-container");
    controlsContainer.innerHTML = "";
    controlsContainer.style.gap = "10px";
    controlsContainer.style.flexWrap = "wrap";

    const myData = state.players[myName] || {};
    const myBuysRemaining = myData.buys_remaining ?? 3;
    const amIInterested = interestedList.includes(myName);
    const isMyTurn = (state.current_turn === myName);

    const statusMsgEl = document.getElementById("status-msg");
    if (statusMsgEl) {
        statusMsgEl.innerHTML = `Connected as <strong style="color:#f1c40f;">${myName}</strong> | Buys Left: <strong style="color:#2ecc71;">${myBuysRemaining}</strong>${(buyWindow.open && amIInterested) ? ` <span class="buy-flag">🚩 Wants to Buy</span>` : ""}`;
    }

    if (evalWindow.open) {
        const evalInfoEl = document.createElement("div");
        evalInfoEl.style.background = "rgba(52, 152, 219, 0.18)";
        evalInfoEl.style.border = "1px solid #3498db";
        evalInfoEl.style.padding = "7px 14px";
        evalInfoEl.style.borderRadius = "6px";
        evalInfoEl.style.color = "#74b9ff";
        evalInfoEl.style.fontWeight = "bold";
        evalInfoEl.style.fontSize = "14px";
        evalInfoEl.innerText = `Evaluating hands (${evalWindow.remaining_seconds}s) — Buy window opens when timer finishes`;
        controlsContainer.appendChild(evalInfoEl);
    } else if (buyWindow.open) {
        const buyInfoEl = document.createElement("div");
        buyInfoEl.style.background = "rgba(241, 196, 15, 0.16)";
        buyInfoEl.style.border = "1px solid #f1c40f";
        buyInfoEl.style.padding = "7px 14px";
        buyInfoEl.style.borderRadius = "6px";
        buyInfoEl.style.color = "#f1c40f";
        buyInfoEl.style.fontWeight = "bold";
        buyInfoEl.style.fontSize = "14px";
        buyInfoEl.innerText = isMyTurn
            ? `Buy Window (${buyWindow.remaining_seconds}s): Grab discard now or wait for buys`
            : `Buy Window (${buyWindow.remaining_seconds}s): Flag interest to buy top discard`;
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
    }

    if (isMyTurn) {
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

    const handContainer = document.getElementById("my-hand");
    handContainer.innerHTML = "";
    
    let assignedIndicesValues = Object.values(assignedHandIndices);
    const remainingNewCounts = new Map(newCardCounts);

    if (myData && myData.hand) {
        myData.hand.forEach((c, index) => {
            if (isLaydownActive && assignedIndicesValues.includes(index)) return;

            const isRed = (c.suit === "♡" || c.suit === "♢");
            const isWild = isWildCard(c);
            const label = c.value === "T" ? "10" : c.value;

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
            cardEl.className = `card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''} ${selectedIndices.has(index) ? 'selected' : ''} ${isNewCard ? 'new-draw' : ''}`;
            
            let htmlContent = `<div>${label}</div><div style="font-size: 28px;">${c.suit}</div>`;
            if (isNewCard) {
                htmlContent += `<div class="new-badge">New</div>`;
            }
            cardEl.innerHTML = htmlContent;

            cardEl.draggable = true;
            cardEl.ondragstart = (e) => {
                e.dataTransfer.setData("text/plain", index);
            };
            cardEl.ondragover = (e) => {
                e.preventDefault();
            };
            cardEl.ondrop = (e) => {
                e.preventDefault();
                const fromIndex = parseInt(e.dataTransfer.getData("text/plain"));
                const toIndex = index;
                if (fromIndex !== toIndex && !isNaN(fromIndex)) {
                    const movedCard = myData.hand.splice(fromIndex, 1)[0];
                    myData.hand.splice(toIndex, 0, movedCard);

                    if (newCardIndices.size > 0) {
                        const movedWasNew = newCardIndices.has(fromIndex);
                        const updatedIndices = new Set();
                        for (let i = 0; i < myData.hand.length; i++) {
                            if (i === toIndex) {
                                if (movedWasNew) updatedIndices.add(i);
                            } else if (fromIndex < toIndex) {
                                if (i >= fromIndex && i < toIndex && newCardIndices.has(i + 1)) {
                                    updatedIndices.add(i);
                                } else if ((i < fromIndex || i > toIndex) && newCardIndices.has(i)) {
                                    updatedIndices.add(i);
                                }
                            } else {
                                if (i > toIndex && i <= fromIndex && newCardIndices.has(i - 1)) {
                                    updatedIndices.add(i);
                                } else if ((i < toIndex || i > fromIndex) && newCardIndices.has(i)) {
                                    updatedIndices.add(i);
                                }
                            }
                        }
                        newCardIndices = updatedIndices;
                    }

                    selectedIndices.clear();

                    sendAction("REORDER_HAND", { hand: myData.hand });
                }
            };

            cardEl.onclick = () => {
                toggleCardSelection(cardEl, index);
            };

            handContainer.appendChild(cardEl);
        });
    }

    const inlineContainer = document.getElementById("inline-laydown-container");
    const meldsBoard = document.getElementById("melds-board");

    if (isLaydownActive) {
        inlineContainer.style.display = "block";
        meldsBoard.style.display = "none";
        renderInlineSlots();
    } else {
        inlineContainer.style.display = "none";
        meldsBoard.style.display = "flex";

        meldsBoard.innerHTML = "";
        let hasMelds = false;

        if (isTablePlayActive) {
            const promptBanner = document.createElement("div");
            promptBanner.style.width = "100%";
            promptBanner.style.color = "#2ecc71";
            promptBanner.style.fontWeight = "bold";
            promptBanner.style.textAlign = "center";
            promptBanner.style.marginBottom = "10px";
            promptBanner.innerText = "👉 Click any meld on the table below to add your selected cards to it!";
            meldsBoard.appendChild(promptBanner);
        }

        for (let [name, pData] of Object.entries(state.players)) {
            if (pData.table && pData.table.length > 0) {
                hasMelds = true;
                pData.table.forEach((meldObj, meldIdx) => {
                    const meldGroup = document.createElement("div");
                    meldGroup.className = "meld-group";
                    if (isTablePlayActive) {
                        meldGroup.style.border = "2px dashed #2ecc71";
                        meldGroup.style.cursor = "pointer";
                        meldGroup.title = `Click to play selected cards onto ${name}'s ${meldObj.type} ${meldIdx + 1}`;
                        meldGroup.onclick = () => playSelectedOnMeld(name, meldIdx);
                    }

                    const titleEl = document.createElement("div");
                    titleEl.style.fontSize = "12px";
                    titleEl.style.color = "#f1c40f";
                    titleEl.style.fontWeight = "bold";
                    titleEl.style.marginBottom = "6px";
                    titleEl.innerText = `${name}'s ${meldObj.type} ${meldIdx + 1}`;
                    meldGroup.appendChild(titleEl);

                    const cardsRow = document.createElement("div");
                    cardsRow.style.display = "flex";
                    cardsRow.style.gap = "4px";

                    if (meldObj.cards) {
                        meldObj.cards.forEach(c => {
                            const miniCard = document.createElement("div");
                            const isRed = (c.suit === "♡" || c.suit === "♢");
                            const isWild = isWildCard(c);
                            const labelVal = c.value === "T" ? "10" : c.value;
                            miniCard.style.width = "32px";
                            miniCard.style.height = "45px";
                            if (isWild) {
                                miniCard.style.background = "#fff9db";
                                miniCard.style.color = isRed ? "#d63031" : "#222";
                                miniCard.style.border = "1px solid #f1c40f";
                            } else {
                                miniCard.style.background = isRed ? "#fff" : "#2f3640";
                                miniCard.style.color = isRed ? "#e74c3c" : "#f5f6fa";
                            }
                            miniCard.style.borderRadius = "4px";
                            miniCard.style.display = "flex";
                            miniCard.style.flexDirection = "column";
                            miniCard.style.alignItems = "center";
                            miniCard.style.justifyContent = "center";
                            miniCard.style.fontSize = "10px";
                            miniCard.style.fontWeight = "bold";
                            miniCard.innerHTML = `<div>${labelVal}</div><div style="font-size:12px;">${c.suit}</div>`;
                            cardsRow.appendChild(miniCard);
                        });
                    }

                    meldGroup.appendChild(cardsRow);
                    meldsBoard.appendChild(meldGroup);
                });
            }
        }
        if (!hasMelds) {
            meldsBoard.innerHTML = `<span style="color:#888; font-size:13px;">Laid-down sets and runs will appear here</span>`;
        }
    }
}