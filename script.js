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

// --- Drag-to-Split Hand Group Tracking ---
// Each group is an array of card identity keys (e.g. "K|♠#0") so groups track cards
// cleanly across reorders, discards, and laydowns, and vanish automatically when empty.
let handGroups = []; // Array<Array<string>>
let cardInstanceKeys = []; // Parallel to myData.hand
let activeDraggedCardKey = null;
let activeDraggedFromIndex = null;
let activeDraggedGroupIdx = null;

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

    // Update local state first and ensure synchronous re-render even if server echoes stale hand
    lastKnownState.players[myName].hand = reorderedHand;
    previousHandSnapshot = reorderedHand.map(c => ({ value: c.value, suit: c.suit }));
    selectedIndices.clear();
    syncHandGroupsWithHand(reorderedHand);
    renderGame(lastKnownState);
    if (ws && ws.readyState === WebSocket.OPEN) {
        sendAction("REORDER_HAND", { hand: reorderedHand });
    }
}

function syncHandGroupsWithHand(hand) {
    if (!Array.isArray(hand)) {
        handGroups = [];
        cardInstanceKeys = [];
        return;
    }

    // Build unique instance keys for each card currently in hand
    const totalOccurrences = new Map();
    hand.forEach(c => {
        const baseKey = cardKey(c);
        totalOccurrences.set(baseKey, (totalOccurrences.get(baseKey) || 0) + 1);
    });

    const seenOccurrences = new Map();
    const nextInstanceKeys = hand.map(c => {
        const baseKey = cardKey(c);
        const seen = seenOccurrences.get(baseKey) || 0;
        seenOccurrences.set(baseKey, seen + 1);
        return totalOccurrences.get(baseKey) > 1 ? `${baseKey}#${seen}` : baseKey;
    });

    const validKeySet = new Set(nextInstanceKeys);

    // Filter existing groups to only cards still present in hand, dropping empty groups
    const prunedGroups = [];
    const placedKeys = new Set();

    handGroups.forEach(group => {
        const kept = group.filter(k => {
            if (validKeySet.has(k) && !placedKeys.has(k)) {
                placedKeys.add(k);
                return true;
            }
            return false;
        });
        if (kept.length > 0) {
            prunedGroups.push(kept);
        }
    });

    // Any cards not yet in a group (e.g. initial deal or newly drawn cards)
    const ungroupedKeys = nextInstanceKeys.filter(k => !placedKeys.has(k));

    if (prunedGroups.length === 0) {
        // Default single group until player splits cards out
        handGroups = ungroupedKeys.length > 0 ? [ungroupedKeys] : [];
    } else {
        if (ungroupedKeys.length > 0) {
            // Put newly drawn / remaining cards into the last group
            prunedGroups[prunedGroups.length - 1].push(...ungroupedKeys);
        }
        handGroups = prunedGroups.filter(g => g.length > 0);
    }

    cardInstanceKeys = nextInstanceKeys;
}

function moveCardToGroup(cardKeyToMove, targetGroupIndex) {
    if (!cardKeyToMove || !lastKnownState || !lastKnownState.players || !lastKnownState.players[myName]) return;
    const hand = lastKnownState.players[myName].hand || [];
    if (hand.length === 0) return;

    syncHandGroupsWithHand(hand);

    // Remove card from its current group; if that group becomes empty, remove the group
    let sourceGroupIdx = -1;
    for (let g = 0; g < handGroups.length; g++) {
        const idxInGroup = handGroups[g].indexOf(cardKeyToMove);
        if (idxInGroup !== -1) {
            sourceGroupIdx = g;
            handGroups[g].splice(idxInGroup, 1);
            break;
        }
    }

    // Prune any emptied group before computing target index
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

    // Rebuild flat hand order to match visual groups so REORDER_HAND stays in sync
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
                slot.innerHTML = isJokerCard(c) ? `<div style="font-size:9px;">JOKER</div>` : `<div style="font-size:9px;">${labelVal}</div><div style="font-size:14px;">${slotSuit}</div>`;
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

const RENDER_WS_BASE = "wss://shanghai-dtyp.onrender.com";

function connect() {
    const inputEl = document.getElementById("username");
    const enteredName = (inputEl ? inputEl.value : "").trim();
    if (!enteredName) return;

    myName = enteredName;
    const roomId = "family";

    const setupEl = document.getElementById("setup");
    const gameEl = document.getElementById("game");
    const lobbyEl = document.getElementById("lobby-container");
    const displayNameEl = document.getElementById("display-name");
    const statusEl = document.getElementById("status-msg");

    if (setupEl) setupEl.style.display = "none";
    if (gameEl) gameEl.style.display = "flex";
    if (lobbyEl) lobbyEl.style.display = "block";
    if (displayNameEl) displayNameEl.textContent = myName;
    if (statusEl) {
        statusEl.textContent = "Connecting to table (waking server if idle)...";
    }

    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        ws.close();
    }

    const wsUrl = `${RENDER_WS_BASE}/ws/${encodeURIComponent(roomId)}/${encodeURIComponent(myName)}`;
    ws = new WebSocket(wsUrl);

    ws.onopen = () => {
        if (statusEl) {
            statusEl.innerHTML = `Connected as <strong style="color:#f1c40f;">${myName}</strong>`;
        }
    };

    ws.onmessage = (event) => {
        try {
            const data = JSON.parse(event.data);
            const nextState = data.state || data;
            if (nextState && nextState.players) {
                updateNewCardHighlights(nextState);
                renderGame(nextState);
            }
        } catch (err) {
            console.error("Failed to parse server message:", err, event.data);
        }
    };

    ws.onclose = (event) => {
        if (statusEl) {
            statusEl.textContent = `Disconnected (code ${event.code}). Refresh or rejoin to reconnect.`;
        }
    };

    ws.onerror = () => {
        if (statusEl) {
            statusEl.textContent = "Connection error — server may still be spinning up or check WS path.";
        }
    };
}

function sendAction(actionType, extraData = {}) {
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
            readyNextBtn.onclick = () => sendAction("NEXT_ROUND", { totalRounds: Number(totalRounds) || Object.keys(roundContractStructure).length || 2 });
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

        if (!window._pregameOrderState) {
            window._pregameOrderState = {
                currentOrder: [],
                hasAnimatedTurnOrder: false,
                starterAnnounced: false,
                rowElements: new Map()
            };
        }
        const pregameAnim = window._pregameOrderState;

        if (state.status === "WAITING") {
            pregameAnim.currentOrder = [];
            pregameAnim.hasAnimatedTurnOrder = false;
            pregameAnim.starterAnnounced = false;
            pregameAnim.rowElements.clear();
        }

        const serverOrder = (state.player_order && state.player_order.length > 0)
            ? state.player_order.filter(n => state.players && state.players[n])
            : Object.keys(state.players || {});

        // During WAITING or SPINNING, keep the pre-spin list order so it doesn't jump while spinning
        if (pregameAnim.currentOrder.length === 0 || state.status === "WAITING") {
            pregameAnim.currentOrder = [...serverOrder];
        } else {
            // Sync any newly joined/left players while preserving current visual order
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
            nameSpan.innerText = prefix + (name === myName ? `${name} (You)` : name);
            if (idx === 0 && showSeatNumbers) {
                nameSpan.style.color = "#f1c40f";
                nameSpan.style.fontWeight = "bold";
            } else {
                nameSpan.style.color = "#fff";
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
            orderList.forEach((name, idx) => {
                const row = buildLobbyRow(name, idx, showSeatNumbers);
                lobbyList.appendChild(row);
                pregameAnim.rowElements.set(name, row);
            });
        }

        function animateReorderToGameOrder(targetOrder) {
            if (!targetOrder || targetOrder.length === 0 || pregameAnim.hasAnimatedTurnOrder) return;
            pregameAnim.hasAnimatedTurnOrder = true;

            // Ensure rows exist
            if (pregameAnim.rowElements.size === 0) {
                renderLobbyRows(pregameAnim.currentOrder, false);
            }

            // FLIP Step 1: capture starting Y positions
            const firstRects = new Map();
            pregameAnim.rowElements.forEach((row, name) => {
                firstRects.set(name, row.getBoundingClientRect().top);
            });

            // FLIP Step 2: reorder DOM to target game order + add #1, #2... seat badges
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

            // FLIP Step 3: invert & play smooth glide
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

        if (state.status === "WAITING") {
            isSpinningActive = false;
            wheelContainer.style.display = "none";
            countdownDisplay.style.display = "none";
            readyBtn.style.display = "block";
            subtitle.innerText = "Click Ready when you are set to play";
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
            subtitle.innerText = "All players ready! Determining turn order...";

            // Always render rows first in SPINNING so the last player's status immediately switches to ✓ Ready
            renderLobbyRows(pregameAnim.currentOrder, false);

            const spinningNameEl = document.getElementById("spinning-name");
            let namesPool = pregameAnim.currentOrder.length > 0 ? pregameAnim.currentOrder : Object.keys(state.players);
            let counter = 0;
            let speed = 40; 
            
            function spinCycle() {
                if (state.status !== "SPINNING" && state.status !== "COUNTDOWN") return;
                if (!pregameAnim.starterAnnounced) {
                    spinningNameEl.innerText = namesPool[Math.floor(Math.random() * namesPool.length)];
                    counter++;
                    if (counter < 50) {
                        setTimeout(spinCycle, speed);
                    } else {
                        pregameAnim.starterAnnounced = true;
                        spinningNameEl.innerText = `🎉 ${state.selected_starter} Goes First! 🎉`;
                        subtitle.innerText = `First Player: ${state.selected_starter}`;
                        if (state.countdown !== undefined && state.countdown !== null) {
                            countdownDisplay.style.display = "block";
                            countdownDisplay.innerText = `Game starting in ${state.countdown} seconds...`;
                        }
                        setTimeout(() => {
                            animateReorderToGameOrder(serverOrder);
                        }, 350);
                    }
                } else {
                    spinningNameEl.innerText = `🎉 ${state.selected_starter} Goes First! 🎉`;
                }
            }

            if (!isSpinningActive) {
                isSpinningActive = true;
                // Let the ✓ Ready swap render first before starting the spin ticks
                requestAnimationFrame(() => {
                    setTimeout(spinCycle, 120);
                });
            }
        } 
        else if (state.status === "COUNTDOWN") {
            isSpinningActive = false;
            wheelContainer.style.display = "block";
            readyBtn.style.display = "none";
            countdownDisplay.style.display = "block";
            countdownDisplay.innerText = `Game starting in ${state.countdown} seconds...`;
            subtitle.innerText = `First Player: ${state.selected_starter}`;

            const spinningNameEl = document.getElementById("spinning-name");
            if (spinningNameEl && state.selected_starter) {
                spinningNameEl.innerText = `🎉 ${state.selected_starter} Goes First! 🎉`;
            }

            if (!pregameAnim.hasAnimatedTurnOrder) {
                if (!pregameAnim.starterAnnounced) {
                    pregameAnim.starterAnnounced = true;
                    setTimeout(() => animateReorderToGameOrder(serverOrder), 350);
                } else {
                    animateReorderToGameOrder(serverOrder);
                }
            }
        }
        else if (state.status === "ROUND_COUNTDOWN") {
            isSpinningActive = false;
            wheelContainer.style.display = "none";
            readyBtn.style.display = "none";
            countdownDisplay.style.display = "block";
            const nextRoundNum = (state.round_summary && state.round_summary.round_number)
                ? state.round_summary.round_number + 1
                : ((state.current_round || 1) + 1);
            const cdVal = state.countdown ?? state.remaining_seconds ?? "";
            countdownDisplay.innerText = cdVal !== "" ? `Round ${nextRoundNum} starting in ${cdVal}...` : `Round ${nextRoundNum} starting soon...`;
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
    const fullReqText = roundContractStructure[window.currentGameRound]
        ? formatRoundRequirement(window.currentGameRound)
        : (state.round_requirement || `Round ${window.currentGameRound}`);
    const colonIdx = fullReqText.indexOf(":");
    const headingText = colonIdx !== -1 ? fullReqText.slice(0, colonIdx).trim() : `ROUND ${window.currentGameRound}`;
    const contractText = colonIdx !== -1 ? fullReqText.slice(colonIdx + 1).trim() : fullReqText;
    roundTitleEl.innerHTML = `
        <div class="round-heading">${headingText}</div>
        ${contractText ? `<div class="round-contract">${contractText}</div>` : ""}
    `;

    document.getElementById("deck-count").innerText = state.deck_count;
    const turnBanner = document.getElementById("turn-banner");

    if (state.current_turn === myName) {
        turnBanner.innerText = "YOUR TURN!";
        turnBanner.classList.remove("waiting-turn");
    } else {
        turnBanner.innerText = `${state.current_turn}'s Turn`;
        turnBanner.classList.add("waiting-turn");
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

    function buildMeldCardElement(ownerName, meldObj, meldIdx) {
        const meldGroup = document.createElement("div");
        meldGroup.className = "meld-group";
        if (isTablePlayActive) {
            meldGroup.style.outline = "2px dashed #2ecc71";
            meldGroup.style.outlineOffset = "4px";
            meldGroup.style.borderRadius = "8px";
            meldGroup.style.cursor = "pointer";
            meldGroup.title = `Click to play selected cards onto ${ownerName}'s ${meldObj.type} ${meldIdx + 1}`;
            meldGroup.onclick = () => playSelectedOnMeld(ownerName, meldIdx);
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

    // Rotate order so the player seated immediately after you is first (clockwise around the table!)
    const myIdx = orderedPlayers.indexOf(myName);
    let clockwiseOpponents = [];
    if (myIdx !== -1) {
        for (let step = 1; step < orderedPlayers.length; step++) {
            clockwiseOpponents.push(orderedPlayers[(myIdx + step) % orderedPlayers.length]);
        }
    } else {
        clockwiseOpponents = orderedPlayers.filter(n => n !== myName);
    }

    // Choose balanced spatial seat slots clockwise from bottom-left -> top-left -> top-center -> top-right -> bottom-right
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
        const wantsBuy = buyWindow.open && interestedList.includes(name);
        const isTheirTurn = state.current_turn === name;
        const initial = name.charAt(0).toUpperCase();

        const pod = document.createElement("div");
        pod.className = `opponent-pod ${isTheirTurn ? 'active-turn' : ''}`;

        const pill = document.createElement("div");
        pill.className = "player-pill";
        pill.innerHTML = `
            <span class="seat-initial">${initial}</span>
            <div class="player-pill-text">
                <div class="player-pill-name-row">
                    <span>${name}</span>
                    ${wantsBuy ? `<span class="buy-flag">🚩 Buy</span>` : ""}
                </div>
                <div class="player-pill-meta">${pData.card_count ?? 0} cards · Buys: ${buysLeft}</div>
            </div>
        `;
        pod.appendChild(pill);

        if (pData.table && pData.table.length > 0) {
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

    const discardContainer = document.getElementById("discard-pile");
    if (state.pile_top) {
        const c = state.pile_top;
        const isRed = (c.suit === "♥" || c.suit === "♦" || c.suit === "♡" || c.suit === "♢");
        const isWild = isWildCard(c);
        const inner = buildPlayingCardInnerHTML(c, false);
        if (evalWindow.open) {
            discardContainer.innerHTML = `
                <div class="playing-card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''} ${isJokerCard(c) ? 'joker-card' : ''}" style="opacity:0.65; cursor:not-allowed;" title="Evaluating hands (${evalWindow.remaining_seconds}s)">
                    ${inner}
                </div>
            `;
        } else {
            discardContainer.innerHTML = `
                <div class="playing-card ${isRed ? 'red' : ''} ${isWild ? 'wild' : ''}" onclick="sendAction('DRAW_FROM_PILE')" title="Click to pick up discard">
                    ${inner}
                </div>
            `;
        }
    } else {
        discardContainer.innerHTML = `<div class="card empty-slot">Empty</div>`;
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
        syncHandGroupsWithHand(myData.hand);

        const indexToInstanceKey = new Map();
        const instanceKeyToIndex = new Map();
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
            cardEl.ondragstart = (e) => {
                activeDraggedCardKey = instKey;
                activeDraggedFromIndex = index;
                e.dataTransfer.setData("text/plain", String(index));
                e.dataTransfer.setData("application/x-rummy-card-key", instKey);
            };
            cardEl.ondragend = () => {
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
                document.querySelectorAll(".hand-group-cluster.drag-over, .hand-new-group-zone.drag-over").forEach(el => {
                    el.classList.remove("drag-over");
                });
            };
            cardEl.ondragover = (e) => {
                e.preventDefault();
            };
            cardEl.ondrop = (e) => {
                if (activeDraggedGroupIdx !== null) {
                    return; // Let clusterEl handle whole-group drops
                }
                e.preventDefault();
                e.stopPropagation();
                const fromIndex = activeDraggedFromIndex !== null ? activeDraggedFromIndex : parseInt(e.dataTransfer.getData("text/plain"), 10);
                const toIndex = index;
                if (fromIndex !== toIndex && !isNaN(fromIndex) && myData.hand[fromIndex] && myData.hand[toIndex]) {
                    const fromKey = indexToInstanceKey.get(fromIndex);
                    const toKey = indexToInstanceKey.get(toIndex);

                    // Move card in handGroups to target card's group & position
                    for (let g = 0; g < handGroups.length; g++) {
                        const pos = handGroups[g].indexOf(fromKey);
                        if (pos !== -1) {
                            handGroups[g].splice(pos, 1);
                            break;
                        }
                    }
                    let placedInGroup = false;
                    for (let g = 0; g < handGroups.length; g++) {
                        const targetPos = handGroups[g].indexOf(toKey);
                        if (targetPos !== -1) {
                            handGroups[g].splice(targetPos, 0, fromKey);
                            placedInGroup = true;
                            break;
                        }
                    }
                    if (!placedInGroup) {
                        if (handGroups.length === 0) handGroups.push([]);
                        handGroups[handGroups.length - 1].push(fromKey);
                    }
                    handGroups = handGroups.filter(g => g.length > 0);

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
                    syncHandGroupsWithHand(myData.hand);
                    sendAction("REORDER_HAND", { hand: myData.hand });
                }
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
            };

            cardEl.onclick = () => {
                toggleCardSelection(cardEl, index);
            };

            return cardEl;
        }

        // Render visible groups; preserve original handGroups index so filtered indices never misalign
        const visibleGroupsWithOrigIdx = handGroups
            .map((g, origIdx) => ({
                origIdx,
                indices: g
                    .map(k => instanceKeyToIndex.get(k))
                    .filter(idx => idx !== undefined && !(isLaydownActive && assignedIndicesValues.includes(idx)))
            }))
            .filter(entry => entry.indices.length > 0);

        const visibleGroups = visibleGroupsWithOrigIdx.map(entry => entry.indices);

        visibleGroupsWithOrigIdx.forEach(({ origIdx: gIdx, indices: groupIndices }) => {
            const clusterEl = document.createElement("div");
            clusterEl.className = "hand-group-cluster";
            clusterEl.dataset.groupIdx = String(gIdx);

            // Subtle drag handle at bottom of group so dragging the whole group never clashes with dragging an individual card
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
                clusterEl.classList.add("dragging-group");
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("application/x-rummy-group-idx", String(gIdx));
                    e.dataTransfer.setData("text/plain", `group:${gIdx}`);
                    if (e.dataTransfer.setDragImage) {
                        e.dataTransfer.setDragImage(clusterEl, 36, 52);
                    }
                }
            };

            dragHandle.ondragend = () => {
                activeDraggedGroupIdx = null;
                document.querySelectorAll(".hand-group-cluster.dragging-group, .hand-group-cluster.drag-over").forEach(el => {
                    el.classList.remove("dragging-group");
                    el.classList.remove("drag-over");
                });
            };

            clusterEl.ondragenter = (e) => {
                e.preventDefault();
                if (activeDraggedGroupIdx !== null && activeDraggedGroupIdx !== gIdx) {
                    clusterEl.classList.add("drag-over");
                }
            };
            clusterEl.ondragover = (e) => {
                e.preventDefault();
                if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                if (activeDraggedGroupIdx === null || activeDraggedGroupIdx !== gIdx) {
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
                document.querySelectorAll(".hand-group-cluster.dragging-group, .hand-group-cluster.drag-over").forEach(el => {
                    el.classList.remove("dragging-group");
                    el.classList.remove("drag-over");
                });

                let draggedGroupIdx = activeDraggedGroupIdx;
                if (draggedGroupIdx === null && e.dataTransfer) {
                    const rawGroupIdx = e.dataTransfer.getData("application/x-rummy-group-idx");
                    if (rawGroupIdx !== "") {
                        draggedGroupIdx = parseInt(rawGroupIdx, 10);
                    } else {
                        const plain = e.dataTransfer.getData("text/plain") || "";
                        if (plain.startsWith("group:")) {
                            draggedGroupIdx = parseInt(plain.slice(6), 10);
                        }
                    }
                }

                if (draggedGroupIdx !== null && !isNaN(draggedGroupIdx)) {
                    reorderHandGroups(draggedGroupIdx, gIdx);
                } else {
                    const draggedKey = (e.dataTransfer && e.dataTransfer.getData("application/x-rummy-card-key")) || activeDraggedCardKey;
                    const plainVal = e.dataTransfer ? e.dataTransfer.getData("text/plain") : "";
                    const fallbackIdx = plainVal && !plainVal.startsWith("group:") ? parseInt(plainVal, 10) : NaN;
                    const resolvedKey = draggedKey || (!isNaN(fallbackIdx) ? indexToInstanceKey.get(fallbackIdx) : null);
                    if (resolvedKey) {
                        moveCardToGroup(resolvedKey, gIdx);
                    }
                }

                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
                activeDraggedGroupIdx = null;
            };

            const cardsRowEl = document.createElement("div");
            cardsRowEl.className = "hand-group-cards-row";

            groupIndices.forEach(idx => {
                const cardEl = buildCardElementForIndex(idx);
                if (cardEl) cardsRowEl.appendChild(cardEl);
            });

            clusterEl.appendChild(cardsRowEl);
            clusterEl.appendChild(dragHandle);
            handContainer.appendChild(clusterEl);
        });

        // Subtle "+ New Group" drop zone at the end of the hand for drag-to-split
        const activeVisibleCardsCount = visibleGroups.reduce((sum, g) => sum + g.length, 0);
        if (activeVisibleCardsCount > 1) {
            const newGroupZone = document.createElement("div");
            newGroupZone.className = "hand-new-group-zone";
            newGroupZone.innerText = "+ New\nGroup";
            newGroupZone.title = "Drag a card here to start a new group";

            newGroupZone.ondragover = (e) => {
                e.preventDefault();
                newGroupZone.classList.add("drag-over");
            };
            newGroupZone.ondragleave = (e) => {
                if (!newGroupZone.contains(e.relatedTarget)) {
                    newGroupZone.classList.remove("drag-over");
                }
            };
            newGroupZone.ondrop = (e) => {
                e.preventDefault();
                newGroupZone.classList.remove("drag-over");
                const draggedKey = e.dataTransfer.getData("application/x-rummy-card-key") || activeDraggedCardKey;
                const fallbackIdx = parseInt(e.dataTransfer.getData("text/plain"), 10);
                const resolvedKey = draggedKey || (!isNaN(fallbackIdx) ? indexToInstanceKey.get(fallbackIdx) : null);
                if (resolvedKey) {
                    moveCardToGroup(resolvedKey, visibleGroups.length);
                }
                activeDraggedCardKey = null;
                activeDraggedFromIndex = null;
            };

            handContainer.appendChild(newGroupZone);
        }
    }

    const inlineContainer = document.getElementById("inline-laydown-container");
    const meldsBoard = document.getElementById("melds-board");
    const myMeldsBoard = document.getElementById("my-melds-board");

    if (myMeldsBoard) {
        myMeldsBoard.innerHTML = "";
        const myTableMelds = myData && myData.table ? myData.table : [];
        if (myTableMelds.length > 0) {
            myMeldsBoard.style.display = "flex";
            const myLabel = document.createElement("div");
            myLabel.className = "meld-label";
            myLabel.style.alignSelf = "center";
            myLabel.style.marginRight = "4px";
            myLabel.innerText = "On Table";
            myMeldsBoard.appendChild(myLabel);

            myTableMelds.forEach((meldObj, meldIdx) => {
                myMeldsBoard.appendChild(buildMeldCardElement(myName, meldObj, meldIdx));
            });
        } else {
            myMeldsBoard.style.display = "none";
        }
    }

    if (isLaydownActive) {
        inlineContainer.style.display = "block";
        meldsBoard.style.display = "none";
        renderInlineSlots();
    } else {
        inlineContainer.style.display = "none";
        meldsBoard.innerHTML = "";

        if (isTablePlayActive) {
            meldsBoard.style.display = "flex";
            const promptBanner = document.createElement("div");
            promptBanner.style.width = "100%";
            promptBanner.style.color = "#2ecc71";
            promptBanner.style.fontWeight = "bold";
            promptBanner.style.textAlign = "center";
            promptBanner.innerText = "👉 Click any meld (in an opponent's pod or in your melds) to add your selected cards!";
            meldsBoard.appendChild(promptBanner);
        } else {
            meldsBoard.style.display = "none";
        }
    }
}
