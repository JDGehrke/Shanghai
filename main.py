# =============================================================================
# Shanghai Rummy --- Backend main.py
# =============================================================================

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from typing import List, Dict, Optional, Tuple
from itertools import combinations
import json
import random
import asyncio
import time

app = FastAPI()


@app.get("/health")
async def server_health():
    return JSONResponse({"status": "ready"}, headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"})


LOCAL_SANDBOX_ENABLED = False

# =============================================================================
# 0. Time and Round Variables
# =============================================================================
CARDS_DEALT = 11

DEAL_MINIGAME_SECONDS = 10
EVAL_WINDOW_SECONDS = 30
BUY_WINDOW_SECONDS = 10

SPIN_DURATION_SECONDS = 2.5
GAME_START_COUNTDOWN_SECONDS = 5
NEXT_ROUND_COUNTDOWN_SECONDS = 3
ROUND_END_PAUSE_SECONDS = 5

ROUND_CONTRACTS = {
    1: [{"type": "Set", "size": 3}, {"type": "Set", "size": 3}],
    2: [{"type": "Set", "size": 3}, {"type": "Run", "size": 4}],
    3: [{"type": "Run", "size": 4}, {"type": "Run", "size": 4}],
    4: [{"type": "Set", "size": 3}, {"type": "Set", "size": 3}, {"type": "Set", "size": 3}],
    5: [{"type": "Set", "size": 3}, {"type": "Run", "size": 7}],
    6: [{"type": "Set", "size": 3}, {"type": "Set", "size": 3}, {"type": "Run", "size": 5}],
    7: [{"type": "Run", "size": 4}, {"type": "Run", "size": 4}, {"type": "Run", "size": 4}],
    8: [{"type": "Set", "size": 3}, {"type": "Run", "size": 10}],
    9: [{"type": "Set", "size": 3}, {"type": "Set", "size": 3}, {"type": "Set", "size": 3}, {"type": "Run", "size": 5}],
    10: [{"type": "Run", "size": 5}, {"type": "Run", "size": 5}, {"type": "Run", "size": 5}],
}
TOTAL_ROUNDS = len(ROUND_CONTRACTS)

# BOT VARIABLES
TARGET_PLAYERS = 4
BOT_NAME_POOL = ["Thor", "Odin", "Freya","Tyr"]

# =============================================================================
# 1. GAME CLASSES & SCORING
# =============================================================================
CLEAN_DEAL_BONUS = -20
CARD_POINT_VALUES = {
    "A": 15,
    "K": 10, "Q": 10, "J": 10, "T": 10,
    "3": 5, "4": 5, "5": 5, "6": 5, "7": 5, "8": 5, "9": 5,
}

SUITS = ["\u2661", "\u2660", "\u2662", "\u2663"] #HEART,SPADE,DIAMOND,CLUB
SUIT_ORDER = {suit: idx for idx, suit in enumerate(SUITS)}
RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "T", "J", "Q", "K", "A"]


def get_card_points(card: "Card") -> int:
    if card.is_wild():
        return 20
    return CARD_POINT_VALUES.get(card.value, 0)


class Card:
    def __init__(self, value: str, suit: str):
        self.value = value
        self.suit = suit

    def to_dict(self) -> Dict[str, str]:
        return {"value": self.value, "suit": self.suit}

    def returns(self) -> Dict[str, str]:
        return {"value": self.value, "suit": self.suit, "display": f"{self.value} of {self.suit}"}

    def is_wild(self) -> bool:
        return self.value in ["Joker", "2"]


class Deck_of_Cards:
    def __init__(self, jokers: bool = True, number_of_Decks: int = 2):
        self.jokers = jokers
        self.number_of_Decks = number_of_Decks
        self.cards: List[Card] = []
        self.build()

    def build(self):
        self.cards = []
        for _ in range(self.number_of_Decks):
            for suit in SUITS:
                for value in RANKS:
                    self.cards.append(Card(value, suit))
            if self.jokers:
                self.cards.append(Card("Joker", "\u2605"))
                self.cards.append(Card("Joker", "\u2606"))
        random.shuffle(self.cards)


class Player:
    def __init__(self, hand: List[Card], is_bot: bool = False):
        self.status = "Up"
        self.buys_remaining = 3
        self.score = 0
        self.hand: List[Card] = list(hand)
        self.table: List[Dict] = []
        self.is_ready = True if is_bot else False
        self.is_bot = is_bot
        self.is_disconnected = False
        self.has_drawn = False
        self.has_laid_down = False
        self.laid_down_this_turn = False
        self.clean_deal_applied_this_round = False
        self.bot_acquired_cards: set = set()
        self.valueDict = {
            "Joker": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7,
            "8": 8, "9": 9, "T": 10, "J": 11, "Q": 12, "K": 13, "A": 14,
        }

    def sortHand(self, contract: Optional[List[Dict]] = None, suit: Optional[bool] = None):
        if contract is not None:
            has_run = any(m.get("type") == "Run" for m in contract)
        else:
            has_run = bool(suit)

        if has_run:
            self.hand = sorted(
                self.hand,
                key=lambda x: (
                    1 if x.is_wild() else 0,
                    SUIT_ORDER.get(x.suit, len(SUIT_ORDER)),
                    -self.valueDict.get(x.value, 0),
                ),
            )
        else:
            self.hand = sorted(
                self.hand,
                key=lambda x: (
                    1 if x.is_wild() else 0,
                    -self.valueDict.get(x.value, 0),
                    SUIT_ORDER.get(x.suit, len(SUIT_ORDER)),
                ),
            )


class MeldValidator:
    VALUE_MAP = {
        "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8,
        "9": 9, "T": 10, "J": 11, "Q": 12, "K": 13, "A": 14,
    }

    @classmethod
    def validate_set(
        cls,
        cards: List[Card],
        allow_wild_majority: bool = False,
        existing_cards: Optional[List[Card]] = None,
    ) -> bool:
        if not cards:
            return False

        if existing_cards is not None:
            existing_naturals = [c for c in existing_cards if not c.is_wild()]
            added_start_idx = len(existing_cards)
            added_naturals = [c for c in cards[added_start_idx:] if not c.is_wild()]
            if not existing_naturals and added_naturals:
                return False

        wilds = [c for c in cards if c.is_wild()]
        non_wilds = [c for c in cards if not c.is_wild()]

        if not non_wilds:
            return True

        if not allow_wild_majority and len(wilds) > len(non_wilds):
            return False

        target_value = non_wilds[0].value
        return all(c.value == target_value for c in non_wilds)

    MIN_RUN_VAL = 3
    MAX_RUN_VAL = 14

    @classmethod
    def validate_run(cls, cards: List[Card], allow_wild_majority: bool = False) -> bool:
        if not cards:
            return False
        wilds = [c for c in cards if c.is_wild()]
        non_wilds = [c for c in cards if not c.is_wild()]

        if not non_wilds:
            return False

        if not allow_wild_majority and len(wilds) > len(non_wilds):
            return False

        target_suit = non_wilds[0].suit
        if any(c.suit != target_suit for c in non_wilds):
            return False

        numeric_vals = []
        for c in non_wilds:
            val = cls.VALUE_MAP.get(c.value)
            if val is None:
                return False
            numeric_vals.append(val)

        if len(numeric_vals) != len(set(numeric_vals)):
            return False

        numeric_vals.sort()
        min_v, max_v = numeric_vals[0], numeric_vals[-1]
        span = max_v - min_v + 1
        internal_gaps = span - len(non_wilds)
        if internal_gaps < 0 or internal_gaps > len(wilds):
            return False

        # Ensure remaining wilds cannot pad below 3 (low) or above 14 (Ace)
        remaining_wilds = len(wilds) - internal_gaps
        room_below = max(0, min_v - cls.MIN_RUN_VAL)
        room_above = max(0, cls.MAX_RUN_VAL - max_v)
        return remaining_wilds <= (room_below + room_above)

    @classmethod
    def sort_meld(
        cls,
        cards: List[Card],
        meld_type: str,
        wild_placement: str = "high",
        wild_placements: Optional[List[str]] = None,
    ) -> List[Card]:
        if not cards:
            return []

        wilds = [c for c in cards if c.is_wild()]
        non_wilds = [c for c in cards if not c.is_wild()]

        if meld_type == "Set":
            non_wilds.sort(key=lambda x: cls.VALUE_MAP.get(x.value, 0), reverse=True)
            return  wilds + non_wilds

        if meld_type == "Run":
            non_wilds.sort(key=lambda x: cls.VALUE_MAP.get(x.value, 0), reverse=True)
            if not non_wilds:
                return wilds

            max_val = cls.VALUE_MAP[non_wilds[0].value]
            min_val = cls.VALUE_MAP[non_wilds[-1].value]

            non_wild_by_val: Dict[int, Card] = {}
            for c in non_wilds:
                v = cls.VALUE_MAP.get(c.value)
                if v is not None and v not in non_wild_by_val:
                    non_wild_by_val[v] = c

            wild_pool = list(wilds)
            slots: Dict[int, Card] = {}
            high_slot = max_val
            low_slot = min_val

            for v in range(max_val, min_val - 1, -1):
                if v in non_wild_by_val:
                    slots[v] = non_wild_by_val[v]
                elif wild_pool:
                    slots[v] = wild_pool.pop(0)

            placements = list(wild_placements) if wild_placements else []
            idx = 0
            while wild_pool:
                choice = placements[idx] if idx < len(placements) else wild_placement
                idx += 1
                w_card = wild_pool.pop(0)

                can_high = high_slot < cls.MAX_RUN_VAL
                can_low = low_slot > cls.MIN_RUN_VAL

                if choice == "low":
                    if can_low:
                        low_slot -= 1
                        slots[low_slot] = w_card
                    elif can_high:
                        high_slot += 1
                        slots[high_slot] = w_card
                else:
                    if can_high:
                        high_slot += 1
                        slots[high_slot] = w_card
                    elif can_low:
                        low_slot -= 1
                        slots[low_slot] = w_card

            ordered_vals = sorted(slots.keys(), reverse=True)
            return [slots[v] for v in ordered_vals] + wild_pool

        return cards

    @classmethod
    def extract_reclaimed_wilds(
        cls,
        existing_cards: List[Card],
        played_cards: List[Card],
        meld_type: str,
    ) -> List[Card]:
        if meld_type != "Run" or not existing_cards or not played_cards:
            return []

        first_nw_idx = None
        first_nw_val = None
        target_suit = None

        for idx, card in enumerate(existing_cards):
            if not card.is_wild() and card.value in cls.VALUE_MAP:
                first_nw_idx = idx
                first_nw_val = cls.VALUE_MAP[card.value]
                target_suit = card.suit
                break

        if first_nw_idx is None or first_nw_val is None:
            return []

        wild_slot_map: Dict[int, Card] = {}
        for idx, card in enumerate(existing_cards):
            if card.is_wild():
                slot_rank = first_nw_val + (first_nw_idx - idx)
                if cls.MIN_RUN_VAL <= slot_rank <= cls.MAX_RUN_VAL:
                    wild_slot_map[slot_rank] = card

        if not wild_slot_map:
            return []

        reclaimed: List[Card] = []
        for p_card in played_cards:
            if not p_card.is_wild() and p_card.suit == target_suit and p_card.value in cls.VALUE_MAP:
                p_val = cls.VALUE_MAP[p_card.value]
                if p_val in wild_slot_map:
                    reclaimed.append(wild_slot_map.pop(p_val))

        return reclaimed


# =============================================================================
# 2. GAME ROOM & CONNECTION MANAGEMENT
# =============================================================================
def get_decks_for_player_count(player_count: int) -> int:
    if player_count == 1:
        return 1
    if player_count >= 8:
        return 4
    if player_count >= 6:
        return 3
    return 2


def _extract_card_spec(raw_card) -> Tuple[Optional[str], Optional[str]]:
    if isinstance(raw_card, dict):
        return raw_card.get("value"), raw_card.get("suit")
    return getattr(raw_card, "value", None), getattr(raw_card, "suit", None)


class GameRoom:
    def __init__(self, room_id: str):
        self.room_id = room_id
        self.connections: Dict[str, WebSocket] = {}
        self.players: Dict[str, Player] = {}
        self.player_order: List[str] = []
        self.current_turn_index = 0
        self.deck: Optional[Deck_of_Cards] = None
        self.pile: List[Card] = []
        self.status = "WAITING"
        self.countdown = 0
        self.selected_starter: Optional[str] = None
        self.score_history: Dict[str, List[int]] = {}
        self.round_contracts = ROUND_CONTRACTS
        self.max_rounds = TOTAL_ROUNDS
        self.current_round = 1
        self._bot_task: Optional[asyncio.Task] = None
        self._countdown_task: Optional[asyncio.Task] = None
        self._bot_checked_buy_for_discard_seq: set = set()
        self._bot_draw_ready_at: Optional[Tuple[str, float]] = None
        self.last_discard_by_player: Dict[str, Tuple[str, str]] = {}
        self.discard_blocked_for_turn: bool = False

        # Round Finish
        self.round_summary: Optional[Dict] = None
        self.round_winner: Optional[str] = None
        self.round_winners: Dict[int, str] = {}
        self.round_pause_ends_at: float = 0.0
        self._round_pause_task: Optional[asyncio.Task] = None
        self.recent_event: Optional[Dict] = None
        self._event_seq = 0

        # Eval window state
        self.eval_window_open = False
        self.eval_window_ends_at = 0.0
        self._eval_timer_task: Optional[asyncio.Task] = None

        # Buy window state
        self.buy_window_open = False
        self.buy_window_ends_at = 0.0
        self.buy_interested: List[str] = []
        self._buy_timer_task: Optional[asyncio.Task] = None

        # dealing minigame
        self.clean_deal_event = None
        self.deal_seq: int = 0
        self.dealing_ends_at: float = 0.0
        self.minigame_ends_at: float = 0.0
        self.minigame_scores: Dict[str, int] = {}
        self.minigame_winner: Optional[str] = None
        self._dealing_task: Optional[asyncio.Task] = None
        self._minigame_task: Optional[asyncio.Task] = None
        self.deal_meter_locked_event: asyncio.Event = asyncio.Event()
        self._deal_animation_pending: set = set()
        self._deal_animation_done_event: asyncio.Event = asyncio.Event()
        self._deal_lock_transition_task: Optional[asyncio.Task] = None
        self.deal_minigame = {
            "active": False,
            "dealing": False,
            "target_cards": CARDS_DEALT,
            "cards_per_player": CARDS_DEALT,
            "seq": 0,
        }

        # Shanghai call state (active during a buy window)
        self.shanghai_active: bool = False
        self.shanghai_phase: Optional[str] = None          # "choose_meld" | "discard" | None
        self.shanghai_caller: Optional[str] = None
        self.shanghai_discarder: Optional[str] = None
        self.shanghai_card: Optional[Card] = None
        self.shanghai_used_on_discard = None
        self.shanghai_locked_players: set = set()
        self.shanghai_valid_targets: List[str] = []       # ["ownerName:meldIdx", ...]
        self.shanghai_reopen_count: int = 0
        self.shanghai_max_reopens: int = 1
        self._shanghai_saved_buy_remaining: float = 0.0
        self._shanghai_saved_buy_interested: List[str] = []

    def cancel_countdown(self):
        self.countdown = 0
        if self._countdown_task and not self._countdown_task.done():
            self._countdown_task.cancel()
        self._countdown_task = None

    def cancel_deal_phases(self):
        self.dealing_ends_at = 0.0
        self.minigame_ends_at = 0.0
        if getattr(self, "_dealing_task", None) and not self._dealing_task.done():
            self._dealing_task.cancel()
        if getattr(self, "_minigame_task", None) and not self._minigame_task.done():
            self._minigame_task.cancel()
        self._dealing_task = None
        self._minigame_task = None

    def _deal_round_cards(self):
        self.deck = Deck_of_Cards(
            jokers=True,
            number_of_Decks=get_decks_for_player_count(len(self.player_order)),
        )
        self.pile = []
        round_melds = self.round_contracts.get(self.current_round, [])
        self._bot_draw_ready_at = None

        for username in self.player_order:
            player = self.players[username]
            player.hand = [self.deck.cards.pop() for _ in range(CARDS_DEALT) if self.deck.cards]
            player.sortHand(contract=round_melds)
            player.has_drawn = False
            player.bot_acquired_cards.clear()
            player.has_laid_down = False
            player.laid_down_this_turn = False
            player.buys_remaining = 3
            player.table = []

        if self.deck.cards:
            self.pile.append(self.deck.cards.pop())

    def _set_deal_lock_transition(self, delay: float = 1.5):
        if self._deal_lock_transition_task and not self._deal_lock_transition_task.done():
            self._deal_lock_transition_task.cancel()

        async def _hold_then_release():
            try:
                await asyncio.sleep(delay)
                if self.status in ("MINIGAME", "DEALING"):
                    self.deal_meter_locked_event.set()
            except asyncio.CancelledError:
                pass

        self._deal_lock_transition_task = asyncio.create_task(_hold_then_release())

    async def _run_dealing_and_minigame(self):
        """Hold 1.5s after lock so dealer sees outcome, then deal & emit center CLEAN DEAL stamp."""
        try:
            self.deal_seq += 1
            self.shanghai_locked_players.clear()
            cards_per_player = CARDS_DEALT
            player_count = max(1, len(self.players))
            total_dealt_target = cards_per_player * player_count

            for p in self.players.values():
                p.clean_deal_applied_this_round = False
                p.hand = []
                p.table = []

            self.deck = None
            self.pile = []
            self.minigame_scores = {}
            self.minigame_winner = None
            self.clean_deal_event = None
            self.deal_meter_locked_event.clear()

            self.deal_minigame = {
                "active": False,
                "dealing": True,
                "target_cards": total_dealt_target,
                "cards_per_player": cards_per_player,
                "seq": self.deal_seq,
                "scores": {name: 0 for name in self.players},
                "winner": None,
                "clean_deal_event": None,
                "stamp_duration_seconds": float(ROUND_END_PAUSE_SECONDS),
            }
            self.eval_window_open = False
            self.eval_window_ends_at = 0.0

            # 1. Brief DEALING intro
            self.status = "DEALING"
            self.dealing_ends_at = time.time() + 0.6
            await self.broadcast_state()
            await asyncio.sleep(0.6)
            self.dealing_ends_at = 0.0

            # 2. MINIGAME phase (waits for LOCK_DEAL_METER + 1.5s hold for human dealers)
            self.status = "MINIGAME"
            self.deal_minigame["active"] = True
            self.deal_minigame["dealing"] = False

            dealer_name = self.player_order[-1] if self.player_order else None
            dealer_player = self.players.get(dealer_name) if dealer_name else None
            is_bot_dealer = bool(
                getattr(dealer_player, "is_bot", False)
                or getattr(dealer_player, "is_disconnected", False)
            )

            minigame_duration = 1.25 if is_bot_dealer else float(DEAL_MINIGAME_SECONDS)
            self.minigame_ends_at = time.time() + minigame_duration
            await self.broadcast_state()

            if is_bot_dealer:
                await asyncio.sleep(minigame_duration)
            else:
                try:
                    # Wait until LOCK_DEAL_METER's 1.5s hold fires (or full minigame timeout)
                    await asyncio.wait_for(
                        self.deal_meter_locked_event.wait(),
                        timeout=minigame_duration + 1.5,
                    )
                except asyncio.TimeoutError:
                    pass

            if self._deal_lock_transition_task and not self._deal_lock_transition_task.done():
                self._deal_lock_transition_task.cancel()
            self._deal_lock_transition_task = None

            self._deal_animation_pending = set(self.connections).intersection(self.players)
            self._deal_animation_done_event.clear()
            if not self._deal_animation_pending:
                self._deal_animation_done_event.set()

            # 3. Deal cards, attach center-card CLEAN DEAL stamp with unified duration, start PLAYING
            self.deal_minigame["active"] = False
            self.deal_minigame["dealing"] = True
            self.minigame_ends_at = 0.0
            self._deal_round_cards()
            # Keep evaluation closed while the client side deal animation is running.
            # The countdown starts only after the dealing phase ends below.
            self.eval_window_open = False
            self.status = "PLAYING"

            clean_deal_player = (
                self.clean_deal_event.get("player")
                if isinstance(self.clean_deal_event, dict)
                else self.minigame_winner
            )
            if clean_deal_player:
                self.record_table_event(
                    clean_deal_player,
                    "CLEAN_DEAL",
                    duration=float(ROUND_END_PAUSE_SECONDS),
                )

            await self.broadcast_state()

            # Wait for each connected browser to finish landing its dealt card backs.
            # A timeout keeps the room moving if a client disappears mid-animation.
            try:
                await asyncio.wait_for(self._deal_animation_done_event.wait(), timeout=8.0)
            except asyncio.TimeoutError:
                pass

            self.deal_minigame["dealing"] = False
            if self.status == "PLAYING" and self.pile:
                self.open_eval_window(float(EVAL_WINDOW_SECONDS))
            await self.broadcast_state()

        except asyncio.CancelledError:
            pass

    def current_turn_player(self) -> Optional[str]:
        if not self.player_order:
            return None
        self.current_turn_index %= len(self.player_order)
        return self.player_order[self.current_turn_index]

    def _take_matching_cards_from_hand(self, player: Player, raw_cards: List) -> Optional[List[Card]]:
        """Remove requested cards from a copy of player.hand; return cards or None if missing."""
        taken: List[Card] = []
        temp_hand = list(player.hand)
        for rc in raw_cards:
            c_val, c_suit = _extract_card_spec(rc)
            matched_idx = next(
                (i for i, hc in enumerate(temp_hand) if hc.value == c_val and hc.suit == c_suit),
                None,
            )
            if matched_idx is None:
                return None
            taken.append(temp_hand.pop(matched_idx))
        player.hand = temp_hand
        return taken

    def _complete_turn_after_discard(self, username: str, player: Player, discarded: Card) -> bool:
        """Append discard to pile, advance turn or end round. Returns True if round ended."""
        self.pile.append(discarded)
        self.shanghai_used_on_discard = None
        self.last_discard_by_player[username] = (discarded.value, discarded.suit)
        self.record_table_event(username, "DISCARD", duration=1.5, card=discarded.to_dict())
        self.discard_blocked_for_turn = False
        self._bot_draw_ready_at = None
        player.has_drawn = False
        player.bot_acquired_cards.clear()

        if len(player.hand) == 0:
            if player.laid_down_this_turn:
                self.record_table_event(username, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
            else:
                self.record_table_event(username, "OUT", duration=ROUND_END_PAUSE_SECONDS)
            self.finish_round(username)
            return True

        self.current_turn_index = (self.current_turn_index + 1) % len(self.player_order)
        next_player_name = self.player_order[self.current_turn_index]
        self.players[next_player_name].has_drawn = False
        self.players[next_player_name].laid_down_this_turn = False
        self.open_buy_window()
        return False

    # BOT FUNCTIONS
    def human_player_count(self) -> int:
        return sum(1 for p in self.players.values() if not getattr(p, "is_bot", False))

    def bots_needed_for_four(self) -> int:
        return max(0, TARGET_PLAYERS - self.human_player_count())

    def _next_available_bot_name(self) -> str:
        available = [name for name in BOT_NAME_POOL if name not in self.players]
        if available:
            return random.choice(available)
        idx = 1
        while f"Bot {idx}" in self.players:
            idx += 1
        return f"Bot {idx}"

    def _prepare_four_player_seats(self):
        """Ensure bots fill remaining seats up to TARGET_PLAYERS before spinning/starting."""
        desired_bots = self.bots_needed_for_four()
        current_bots = [n for n in self.player_order if self.players.get(n) and self.players[n].is_bot]

        while len(current_bots) > desired_bots:
            bot_name = current_bots.pop()
            self.players.pop(bot_name, None)
            if bot_name in self.player_order:
                self.player_order.remove(bot_name)
            self.score_history.pop(bot_name, None)

        while len(current_bots) < desired_bots:
            bot_name = self._next_available_bot_name()
            bot_player = Player([], is_bot=True)
            bot_player.is_ready = True
            self.players[bot_name] = bot_player
            self.player_order.append(bot_name)
            current_bots.append(bot_name)

    def _clear_bots(self):
        for b_name in [n for n, p in list(self.players.items()) if p.is_bot]:
            self.players.pop(b_name, None)
            if b_name in self.player_order:
                self.player_order.remove(b_name)
            self.score_history.pop(b_name, None)

    def _has_active_bot_control(self, name: str) -> bool:
        p = self.players.get(name)
        return bool(p and (p.is_bot or p.is_disconnected))

    def schedule_bot_tick(self, delay: float = 1.5):
        """Schedule a single non-overlapping bot step after a pacing delay."""
        if self.eval_window_open or self.shanghai_active:
            return
        if self.status not in ("PLAYING", "ROUND_END"):
            return
        if self._bot_task and not self._bot_task.done():
            return
        self._bot_task = asyncio.create_task(self._bot_tick_loop(delay))

    async def _bot_tick_loop(self, initial_delay: float):
        try:
            await asyncio.sleep(initial_delay)
            while self.status in ("PLAYING", "ROUND_END"):
                if self.eval_window_open:
                    await asyncio.sleep(0.5)
                    continue
                acted = await self._step_bots_once()
                if not acted:
                    break
                await asyncio.sleep(1.5)
        except asyncio.CancelledError:
            pass
        finally:
            self._bot_task = None

    async def _step_bots_once(self) -> bool:
        """Perform at most one bot action (between-round ready or active turn). Returns True if state changed."""
        if self.eval_window_open or self.shanghai_active or self.deal_minigame.get("dealing"):
            return False

        if self.status == "PLAYING" and self.buy_window_open and not self.eval_window_open:
            if self._try_bot_flag_buy():
                await self.broadcast_state()
                return True

        if self.status == "ROUND_END" and self.players:
            changed_ready = False
            for p in self.players.values():
                if (getattr(p, "is_bot", False) or getattr(p, "is_disconnected", False)) and not p.is_ready:
                    p.is_ready = True
                    changed_ready = True

            if all(p.is_ready for p in self.players.values()):
                self._start_round_countdown()
                return True

            if changed_ready:
                await self.broadcast_state()
                return True
            return False

        if self.status != "PLAYING" or not self.player_order or self.eval_window_open:
            return False

        actor_name = self.current_turn_player()
        if not actor_name or not self._has_active_bot_control(actor_name):
            return False

        actor = self.players.get(actor_name)
        if not actor or (self.buy_window_open and actor.has_drawn):
            return False
        
        if self.eval_window_open or self.status != "PLAYING":
            return False

        if not actor.has_drawn:
            now = time.time()
            ready_actor, ready_at = self._bot_draw_ready_at or (None, None)
            if ready_actor != actor_name or ready_at is None:
                self._bot_draw_ready_at = (actor_name, now + 0.75)
                asyncio.get_running_loop().call_later(0.75, self.schedule_bot_tick, 0.0)
                return False

            remaining = ready_at - now
            if remaining > 0:
                asyncio.get_running_loop().call_later(remaining, self.schedule_bot_tick, 0.0)
                return False

            self._bot_draw_ready_at = None
            if self._try_bot_take_discard(actor):
                await self.broadcast_state()
                return True
            if self.buy_window_open:
                return False
            if self.draw_single_deck_card(actor):
                actor.has_drawn = True
                await self.broadcast_state()
                return True
            return False

        if not actor.has_laid_down and self._try_bot_laydown(actor):
            actor.has_laid_down = True
            actor.laid_down_this_turn = True
            if len(actor.hand) == 0:
                self.record_table_event(actor_name, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                self.finish_round(actor_name)
            await self.broadcast_state()
            return True

        if actor.has_laid_down and actor.hand and self._try_bot_play_on_table(actor):
            if len(actor.hand) == 0:
                if actor.laid_down_this_turn:
                    self.record_table_event(actor_name, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                self.finish_round(actor_name)
            await self.broadcast_state()
            return True

        if actor.hand:
            discard_idx = self._choose_bot_discard_index(actor.hand, actor)
            discarded = actor.hand.pop(discard_idx)
            self._complete_turn_after_discard(actor_name, actor, discarded)
            await self.broadcast_state()
            return True

        return False

    def _bot_name_for_player(self, player: Player) -> Optional[str]:
        for pname, p in self.players.items():
            if p is player:
                return pname
        return None

    def _bot_contract_missing(self, hand: List[Card]) -> int:
        """Estimate missing cards across the whole contract without reusing cards."""
        requirements = sorted(
            self.round_contracts.get(self.current_round, []),
            key=lambda req: (req.get("type") != "Run", -int(req.get("size", 3))),
        )
        if not requirements:
            return 0

        rank_masks = {}
        suit_rank_masks = {}
        wild_count = 0
        for idx, card in enumerate(hand):
            if card.is_wild():
                wild_count += 1
                continue
            rank_masks[card.value] = rank_masks.get(card.value, 0) | (1 << idx)
            key = (card.suit, MeldValidator.VALUE_MAP.get(card.value))
            suit_rank_masks[key] = suit_rank_masks.get(key, 0) | (1 << idx)

        # Each pattern contains the interchangeable natural-card masks for its slots.
        patterns = []
        for req in requirements:
            size = int(req.get("size", 3))
            if req.get("type") == "Set":
                choices = [(mask,) for mask in rank_masks.values()]
            else:
                choices = [
                    tuple(suit_rank_masks.get((suit, rank), 0) for rank in range(start, start + size))
                    for suit in SUITS
                    for start in range(MeldValidator.MIN_RUN_VAL, MeldValidator.MAX_RUN_VAL - size + 2)
                ]
            patterns.append((size, choices))

        # States retain used natural cards and wilds so different melds cannot share them.
        states = [(0, 0, 0)]  # missing, wilds used, natural mask
        for size, choices in patterns:
            next_states = {}
            for missing, wilds_used, used in states:
                key = (used, wilds_used)
                next_states[key] = min(next_states.get(key, 10**9), missing + size)
                for masks in choices:
                    available = [mask & ~used for mask in masks]
                    for wilds in range(min(size // 2, wild_count - wilds_used) + 1):
                        limit = size - wilds
                        selected = 0
                        for mask in available:
                            # A set has one mask with multiple cards; a run uses one per rank.
                            while mask and selected.bit_count() < limit:
                                bit = mask & -mask
                                selected |= bit
                                mask ^= bit
                                if len(masks) > 1:
                                    break
                        natural_count = selected.bit_count()
                        if not natural_count:
                            continue
                        key = (used | selected, wilds_used + wilds)
                        cost = missing + size - natural_count - wilds
                        next_states[key] = min(next_states.get(key, 10**9), cost)
            # Bound work for large hands while retaining several competing allocations.
            states = sorted(
                ((cost, wilds, mask) for (mask, wilds), cost in next_states.items()),
                key=lambda state: (state[0], state[1], state[2]),
            )[:48]
        return min(state[0] for state in states)

    def _bot_card_partner_count(self, hand: List[Card], card: Card) -> int:
        """Count natural partners in a possible contract meld."""
        if card.is_wild():
            return 0
        best = 0
        for req in self.round_contracts.get(self.current_round, []):
            size = int(req.get("size", 3))
            if req.get("type") == "Set":
                best = max(best, sum(not c.is_wild() and c.value == card.value for c in hand))
            elif req.get("type") == "Run":
                value = MeldValidator.VALUE_MAP.get(card.value)
                if value is None:
                    continue
                ranks = {
                    MeldValidator.VALUE_MAP.get(c.value)
                    for c in hand if not c.is_wild() and c.suit == card.suit
                }
                for start in range(MeldValidator.MIN_RUN_VAL, MeldValidator.MAX_RUN_VAL - size + 2):
                    if start <= value < start + size:
                        best = max(best, sum(start <= rank < start + size for rank in ranks if rank is not None))
        return best

    def _is_card_useful_for_bot(
        self,
        player: Player,
        card: Optional[Card],
        player_name: Optional[str] = None,
        require_deadwood_beat: bool = False,
    ) -> bool:
        if not card:
            return False
        resolved_name = player_name or self._bot_name_for_player(player)
        if resolved_name and self.last_discard_by_player.get(resolved_name) == (card.value, card.suit):
            return False
        if player.has_laid_down:
            return any(
                self._can_lay_off_on_meld(meld, card)
                for owner in self.players.values() for meld in owner.table
            )

        before = self._bot_contract_missing(player.hand)
        after = self._bot_contract_missing(player.hand + [card])
        if after >= before:
            return False
        if after == 0:
            return True

        partners = self._bot_card_partner_count(player.hand, card)
        if not card.is_wild() and partners == 0:
            return False
        if require_deadwood_beat:
            # Save the final buy for a card that completes the entire contract.
            if player.buys_remaining <= 1:
                return False
            if player.buys_remaining == 2:
                return after <= 2 or (not card.is_wild() and partners >= 2)
        return True

    def _try_bot_flag_buy(self) -> bool:
        if not self.buy_window_open or self.eval_window_open or not self.pile or not self.player_order:
            return False

        active_name = self.current_turn_player()
        top_card = self.pile[-1]
        discard_token = (self._event_seq, top_card.value, top_card.suit)
        changed = False

        for name in self.player_order:
            if name == active_name or not self._has_active_bot_control(name):
                continue

            check_key = (name, discard_token)
            if check_key in self._bot_checked_buy_for_discard_seq:
                continue
            self._bot_checked_buy_for_discard_seq.add(check_key)

            player = self.players.get(name)
            if not player or player.buys_remaining <= 0 or name in self.buy_interested:
                continue

            if self._is_card_useful_for_bot(player, top_card, player_name=name, require_deadwood_beat=True):
                self.buy_interested.append(name)
                changed = True

        return changed

    def _try_bot_take_discard(self, player: Player) -> bool:
        if not self.pile or player.has_drawn or self.eval_window_open or self.discard_blocked_for_turn:
            return False
        top_card = self.pile[-1]
        actor_name = self._bot_name_for_player(player)
        if not self._is_card_useful_for_bot(player, top_card, player_name=actor_name):
            return False

        if self.buy_window_open:
            self.cancel_buy_window()

        picked_card = self.pile.pop()
        player.hand.append(picked_card)
        player.bot_acquired_cards.add(picked_card)
        player.has_drawn = True
        self.record_table_event(actor_name, "DRAW_FROM_PILE", card=picked_card.to_dict())
        return True

    def _card_keep_value_for_bot(
        self,
        player: Player,
        card: Card,
        card_idx: int,
        player_name: Optional[str] = None,
        include_useful_bonus: bool = True,
    ) -> Tuple[int, int]:
        if card.is_wild():
            return (1000, -get_card_points(card))

        others = [other for idx, other in enumerate(player.hand) if idx != card_idx]
        keep_score = 12 * self._bot_card_partner_count(others, card) if not player.has_laid_down else 0

        c_val = MeldValidator.VALUE_MAP.get(card.value)
        for other_idx, other in enumerate(player.hand):
            if other_idx == card_idx or other.is_wild():
                continue
            if other.value == card.value:
                keep_score += 20
            if c_val is not None and other.suit == card.suit:
                o_val = MeldValidator.VALUE_MAP.get(other.value)
                if o_val is not None:
                    diff = abs(c_val - o_val)
                    if diff == 1:
                        keep_score += 18
                    elif diff == 2:
                        keep_score += 8

        return (keep_score, -get_card_points(card))

    def _choose_bot_discard_index(self, hand: List[Card], player: Optional[Player] = None) -> int:
        if not hand:
            return 0
        temp_player = player if player is not None else Player(hand)
        playable_indices = {
            idx
            for idx, card in enumerate(hand)
            if any(
                self._can_lay_off_on_meld(meld, card)
                for owner in self.players.values()
                for meld in owner.table
            )
        }
        unprotected = [idx for idx, card in enumerate(hand) if card not in temp_player.bot_acquired_cards]
        discardable_indices = [idx for idx in unprotected if idx not in playable_indices]
        candidate_indices = discardable_indices or unprotected or list(range(len(hand)))
        player_name = self._bot_name_for_player(temp_player)

        best_idx = candidate_indices[0]
        best_keep_key = self._card_keep_value_for_bot(
            temp_player, hand[best_idx], best_idx, player_name=player_name
        )

        for idx in candidate_indices[1:]:
            key = self._card_keep_value_for_bot(temp_player, hand[idx], idx, player_name=player_name)
            if key < best_keep_key:
                best_keep_key = key
                best_idx = idx

        return best_idx

    def _try_bot_laydown(self, player: Player) -> bool:
        required = self.round_contracts.get(self.current_round, [])
        if not required or len(player.hand) < sum(int(req.get("size", 3)) for req in required):
            return False

        # Try the most restrictive melds first and backtrack when cards overlap.
        order = sorted(
            range(len(required)),
            key=lambda i: (int(required[i].get("size", 3)), required[i].get("type") == "Run"),
            reverse=True,
        )
        failed = set()

        def find_melds(step, used):
            if step == len(order):
                return []
            key = (step, used)
            if key in failed:
                return None
            req = required[order[step]]
            size = int(req.get("size", 3))
            validator = MeldValidator.validate_set if req.get("type") == "Set" else MeldValidator.validate_run
            available = [i for i in range(len(player.hand)) if not used & (1 << i)]
            for indices in combinations(available, size):
                cards = [player.hand[i] for i in indices]
                if not validator(cards):
                    continue
                mask = sum(1 << i for i in indices)
                rest = find_melds(step + 1, used | mask)
                if rest is not None:
                    return [(order[step], indices)] + rest
            failed.add(key)
            return None

        result = find_melds(0, 0)
        if result is None:
            return False
        used = set()
        melds = [None] * len(required)
        for req_idx, indices in result:
            used.update(indices)
            meld_type = required[req_idx]["type"]
            cards = [player.hand[i] for i in indices]
            melds[req_idx] = {
                "type": meld_type,
                "cards": MeldValidator.sort_meld(cards, meld_type, wild_placement="high"),
            }
        player.hand = [card for i, card in enumerate(player.hand) if i not in used]
        player.table = melds
        return True

    def _try_bot_play_on_table(self, player: Player) -> bool:
        for h_idx, card in enumerate(list(player.hand)):
            for owner_name in self.player_order:
                owner = self.players.get(owner_name)
                if not owner:
                    continue
                for meld in owner.table:
                    meld_type = meld.get("type")
                    existing = list(meld.get("cards", []))
                    combined = existing + [card]
                    valid = (
                        MeldValidator.validate_set(combined,allow_wild_majority=True,existing_cards=existing,)
                        if meld_type == "Set"
                        else MeldValidator.validate_run(combined, allow_wild_majority=True)
                    )
                    if valid:
                        player.hand.pop(h_idx)
                        meld["cards"] = MeldValidator.sort_meld(combined, meld_type, wild_placement="high")
                        return True
        return False

    # GAME FUNCTIONS
    def replenish_draw_pile_if_needed(self) -> bool:
        if self.deck and len(self.deck.cards) > 0:
            return True
        if self.deck and len(self.pile) > 1:
            top_card = self.pile[-1]
            reshuffle_cards = self.pile[:-1]
            random.shuffle(reshuffle_cards)
            self.deck.cards = reshuffle_cards
            self.pile = [top_card]
            return len(self.deck.cards) > 0
        return False

    def draw_single_deck_card(self, target_player: Player) -> bool:
        if self.eval_window_open:
            return False
        if not self.replenish_draw_pile_if_needed():
            return False
        target_player.hand.append(self.deck.cards.pop())
        return True

    def cancel_buy_window(self):
        self.buy_window_open = False
        self.buy_window_ends_at = 0.0
        self.buy_interested = []
        self._bot_checked_buy_for_discard_seq = set()
        if self._buy_timer_task and not self._buy_timer_task.done():
            self._buy_timer_task.cancel()
        self._buy_timer_task = None

    def _buy_window_duration(self) -> float:
        everyone_laid_down = bool(self.players) and all(p.has_laid_down for p in self.players.values())
        return BUY_WINDOW_SECONDS / 2 if everyone_laid_down else BUY_WINDOW_SECONDS

    def open_buy_window(self, duration: Optional[float] = None):
        self.cancel_buy_window()
        if not self.pile or self.status != "PLAYING":
            return
        if duration is None:
            duration = self._buy_window_duration()
        self.buy_window_open = True
        self.buy_window_ends_at = time.time() + duration
        self.buy_interested = []
        self.schedule_bot_tick(0.75)
        self._buy_timer_task = asyncio.create_task(self._buy_window_countdown(duration))

    async def _buy_window_countdown(self, duration: float):
        try:
            await asyncio.sleep(duration)
            if self.shanghai_active:
                return
            await self.resolve_buy_window()
        except asyncio.CancelledError:
            pass

    async def resolve_buy_window(self):
        if not self.buy_window_open or self.eval_window_open or self.shanghai_active:
            return

        interested_set = set(self.buy_interested)
        self.buy_window_open = False
        self.buy_window_ends_at = 0.0
        self.buy_interested = []
        self._buy_timer_task = None

        if self.status != "PLAYING" or not self.player_order or not self.pile:
            await self.broadcast_state()
            return

        n = len(self.player_order)
        active_idx = self.current_turn_index % n
        priority_names = [
            self.player_order[(active_idx + offset) % n]
            for offset in range(1, n + 1)
        ]

        winning_buyer_name = next(
            (
                candidate_name
                for candidate_name in priority_names
                if candidate_name in interested_set
                and self.players.get(candidate_name)
                and self.players[candidate_name].buys_remaining > 0
            ),
            None,
        )

        if winning_buyer_name:
            buyer = self.players[winning_buyer_name]
            bought_card = self.pile.pop()
            buyer.hand.append(bought_card)
            if self._has_active_bot_control(winning_buyer_name):
                buyer.bot_acquired_cards.add(bought_card)
            buyer.buys_remaining -= 1
            self.discard_blocked_for_turn = True
            self.record_table_event(winning_buyer_name, "BOUGHT", duration=1.5)
            self.draw_single_deck_card(buyer)

        await self.broadcast_state()
        if self.status == "PLAYING":
            self.schedule_bot_tick(1.5)

    #Shanghai Functions 
    def reset_shanghai_state(self):
        self.shanghai_active = False
        self.shanghai_phase = None
        self.shanghai_caller = None
        self.shanghai_discarder = None
        self.shanghai_card = None
        self.shanghai_valid_targets = []
        self.shanghai_reopen_count = 0
        self._shanghai_saved_buy_remaining = 0.0
        self._shanghai_saved_buy_interested = []

    def _can_lay_off_on_meld(self, meld: Dict, card: Card) -> bool:
        meld_type = meld.get("type")
        existing = list(meld.get("cards", []))
        combined = existing + [card]
        if meld_type == "Set":
            return MeldValidator.validate_set(combined, allow_wild_majority=True, existing_cards=existing)
        if meld_type == "Run":
            return MeldValidator.validate_run(combined, allow_wild_majority=True)
        return False

    def _compute_shanghai_targets(self, card: Card) -> List[str]:
        targets: List[str] = []
        for owner_name in self.player_order:
            owner = self.players.get(owner_name)
            if not owner:
                continue
            for idx, meld in enumerate(owner.table):
                if self._can_lay_off_on_meld(meld, card):
                    targets.append(f"{owner_name}:{idx}")
        return targets

    def _pause_buy_window_for_shanghai(self):
        self._shanghai_saved_buy_remaining = max(0.0, self.buy_window_ends_at - time.time())
        self._shanghai_saved_buy_interested = list(self.buy_interested)
        self.buy_window_open = False
        self.buy_window_ends_at = 0.0
        if self._buy_timer_task and not self._buy_timer_task.done():
            self._buy_timer_task.cancel()
        self._buy_timer_task = None
        if self._bot_task and not self._bot_task.done():
            self._bot_task.cancel()
        self._bot_task = None

    def _resume_buy_window_after_shanghai(self, duration: Optional[float] = None, clear_interested: bool = False):
        if self.status != "PLAYING" or not self.pile:
            return
        rem = duration if duration is not None else max(2.0, self._shanghai_saved_buy_remaining)
        self.buy_window_open = True
        self.buy_window_ends_at = time.time() + rem
        self.buy_interested = [] if clear_interested else list(self._shanghai_saved_buy_interested)
        self._shanghai_saved_buy_remaining = 0.0
        self._shanghai_saved_buy_interested = []
        self._buy_timer_task = asyncio.create_task(self._buy_window_countdown(rem))

    def cancel_eval_window(self):
        self.eval_window_open = False
        self.eval_window_ends_at = 0.0
        if self._eval_timer_task and not self._eval_timer_task.done():
            self._eval_timer_task.cancel()
        self._eval_timer_task = None

    def open_eval_window(self, duration: float = EVAL_WINDOW_SECONDS):
        self.cancel_eval_window()
        self.cancel_buy_window()
        self.reset_shanghai_state()
        if self.status != "PLAYING" or not self.pile:
            return
        self.eval_window_open = True
        self.eval_window_ends_at = time.time() + duration
        self._eval_timer_task = asyncio.create_task(self._eval_window_countdown(duration))

    async def _eval_window_countdown(self, duration: float):
        try:
            await asyncio.sleep(duration)
            self.eval_window_open = False
            self.eval_window_ends_at = 0.0
            self._eval_timer_task = None
            if self.status == "PLAYING" and self.pile:
                self.open_buy_window()
            await self.broadcast_state()
            if self.status == "PLAYING":
                self.schedule_bot_tick(0.75)
        except asyncio.CancelledError:
            pass

    async def add_connection(self, username: str, websocket: WebSocket):
        await websocket.accept()
        self.connections[username] = websocket
        if username not in self.players:
            self.players[username] = Player([], is_bot=False)
            self.player_order.append(username)
        else:
            player = self.players[username]
            player.is_disconnected = False
            player.is_bot = False
            if username not in self.player_order:
                self.player_order.append(username)

    def remove_connection(self, username: str):
        self.connections.pop(username, None)
        self._deal_animation_pending.discard(username)
        if not self._deal_animation_pending:
            self._deal_animation_done_event.set()
        if username in self.buy_interested:
            self.buy_interested.remove(username)

        if self.status == "WAITING":
            self.players.pop(username, None)
            if username in self.player_order:
                self.player_order.remove(username)
            self.score_history.pop(username, None)
        else:
            player = self.players.get(username)
            if player and not player.is_bot:
                player.is_disconnected = True
                if self.status in ("PLAYING", "ROUND_END"):
                    self.schedule_bot_tick(1.5)

    def _start_game_start_sequence(self):
        self.cancel_countdown()
        self._prepare_four_player_seats()
        player_names = list(self.players.keys())
        random.shuffle(player_names)
        self.player_order = player_names
        self.current_turn_index = 0
        self.selected_starter = self.player_order[0] if self.player_order else None
        self._countdown_task = asyncio.create_task(self._run_spin_and_start_countdown())

    async def _run_spin_and_start_countdown(self):
        try:
            self.status = "SPINNING"
            await self.broadcast_state()
            await asyncio.sleep(SPIN_DURATION_SECONDS)

            if not (len(self.players) > 0 and all(p.is_ready for p in self.players.values())):
                self._clear_bots()
                self.status = "WAITING"
                self.countdown = 0
                await self.broadcast_state()
                return

            self.status = "COUNTDOWN"
            self.countdown = GAME_START_COUNTDOWN_SECONDS
            await self.broadcast_state()

            for i in range(GAME_START_COUNTDOWN_SECONDS, 0, -1):
                await asyncio.sleep(1)
                if not (len(self.players) > 0 and all(p.is_ready for p in self.players.values())):
                    self._clear_bots()
                    self.status = "WAITING"
                    self.countdown = 0
                    await self.broadcast_state()
                    return
                self.countdown = i - 1
                await self.broadcast_state()

            if self.status == "COUNTDOWN":
                self.start_game()
                await self.broadcast_state()
        except asyncio.CancelledError:
            pass

    def _start_round_countdown(self, total_rounds: Optional[int] = None):
        self.cancel_countdown()
        target_total = int(total_rounds) if total_rounds else self.max_rounds
        self._countdown_task = asyncio.create_task(self._run_next_round_countdown(target_total))

    async def _run_next_round_countdown(self, target_total: int):
        try:
            self.status = "ROUND_COUNTDOWN"
            self.countdown = NEXT_ROUND_COUNTDOWN_SECONDS
            await self.broadcast_state()

            for i in range(NEXT_ROUND_COUNTDOWN_SECONDS, 0, -1):
                await asyncio.sleep(1)
                if self.status != "ROUND_COUNTDOWN":
                    return
                if not all(p.is_ready for p in self.players.values()):
                    self.status = "ROUND_END"
                    self.countdown = 0
                    await self.broadcast_state()
                    return
                self.countdown = i - 1
                await self.broadcast_state()

            if self.status == "ROUND_COUNTDOWN":
                for p in self.players.values():
                    p.is_ready = False
                self.start_next_round(total_rounds=target_total)
                await self.broadcast_state()
        except asyncio.CancelledError:
            pass

    def start_game(self):
        self.cancel_buy_window()
        self.cancel_eval_window()
        self.cancel_round_pause()
        self.cancel_deal_phases()
        self.cancel_countdown()
        self.reset_shanghai_state()
        if self._deal_lock_transition_task and not self._deal_lock_transition_task.done():
            self._deal_lock_transition_task.cancel()
        self._deal_lock_transition_task = None

        self.deck = None
        self.pile = []
        self.round_summary = None
        self.round_winner = None
        self.last_discard_by_player.clear()
        self.discard_blocked_for_turn = False
        self.current_turn_index = 0
        self.minigame_scores = {}
        self.minigame_winner = None
        self.clean_deal_event = None
        if isinstance(self.deal_minigame, dict):
            self.deal_minigame["clean_deal_event"] = None
            self.deal_minigame["winner"] = None
        self.deal_meter_locked_event.clear()

        for username in self.player_order:
            player = self.players[username]
            player.hand = []
            player.has_drawn = False
            player.has_laid_down = False
            player.laid_down_this_turn = False
            player.clean_deal_applied_this_round = False
            player.buys_remaining = 3
            player.table = []

        self._dealing_task = asyncio.create_task(self._run_dealing_and_minigame())

    def cancel_round_pause(self):
        self.round_pause_ends_at = 0.0
        if self._round_pause_task and not self._round_pause_task.done():
            self._round_pause_task.cancel()
        self._round_pause_task = None

    def record_table_event(self, player_name: str, kind: str, duration: float = 2.0, card: Optional[Dict] = None):
        self._event_seq += 1
        self.recent_event = {
            "player": player_name,
            "kind": kind,
            "seq": self._event_seq,
            "expires_at": time.time() + duration,
        }
        if card is not None:
            self.recent_event["card"] = card

    def _build_round_summary(self, out_player_name: str) -> List[Dict]:
        summary_rows = []
        for name, p in self.players.items():
            prev_score = p.score
            hand_pts = 0 if name == out_player_name else sum(get_card_points(c) for c in p.hand)
            bonus_pts = CLEAN_DEAL_BONUS if getattr(p, "clean_deal_applied_this_round", False) else 0
            round_pts = hand_pts + bonus_pts
            new_score = prev_score + (0 if name == out_player_name else hand_pts)

            hist = list(self.score_history.get(name, []))
            hist.append(round_pts)

            summary_rows.append({
                "name": name,
                "previous_score": prev_score,
                "round_points": round_pts,
                "new_score": new_score,
                "went_out": (name == out_player_name),
                "_next_score": new_score,
                "_next_history": hist,
            })
        return summary_rows

    def _finalize_scores_and_open_scoreboard(self, summary_rows: List[Dict]):
        for row in summary_rows:
            name = row["name"]
            p = self.players.get(name)
            if p:
                p.is_ready = False
                p.score = row["_next_score"]
            self.score_history[name] = row["_next_history"]
            row.pop("_next_score", None)
            row.pop("_next_history", None)

        self.round_summary = {
            "round_number": self.current_round,
            "winner": self.round_winner,
            "round_winners": dict(self.round_winners),
            "standings": summary_rows,
            "score_history": self.score_history,
        }
        self.round_pause_ends_at = 0.0
        self._round_pause_task = None
        self.status = "ROUND_END"

    async def _round_end_pause_countdown(self, duration: float, summary_rows: List[Dict]):
        try:
            await asyncio.sleep(duration)
            if self.status == "ROUND_OUT_PAUSE":
                self._finalize_scores_and_open_scoreboard(summary_rows)
                await self.broadcast_state()
        except asyncio.CancelledError:
            pass

    def finish_round(self, out_player_name: str):
        self.cancel_buy_window()
        self.cancel_eval_window()
        self.cancel_round_pause()

        self.round_winner = out_player_name
        self.round_winners[self.current_round] = out_player_name
        summary_rows = self._build_round_summary(out_player_name)
        self.round_summary = {
            "round_number": self.current_round,
            "winner": out_player_name,
            "round_winners": dict(self.round_winners),
            "standings": [{k: v for k, v in row.items() if not k.startswith("_")} for row in summary_rows],
            "score_history": {k: list(v) for k, v in self.score_history.items()},
        }

        if ROUND_END_PAUSE_SECONDS > 0:
            self.status = "ROUND_OUT_PAUSE"
            self.round_pause_ends_at = time.time() + ROUND_END_PAUSE_SECONDS
            self._round_pause_task = asyncio.create_task(
                self._round_end_pause_countdown(ROUND_END_PAUSE_SECONDS, summary_rows)
            )
        else:
            self._finalize_scores_and_open_scoreboard(summary_rows)

    def start_next_round(self, total_rounds: Optional[int] = None):
        self.cancel_buy_window()
        target_total = int(total_rounds) if total_rounds else self.max_rounds
        if self.current_round >= target_total:
            self.status = "GAME_OVER"
            return

        self.current_round += 1
        if len(self.player_order) > 1:
            self.player_order = self.player_order[1:] + self.player_order[:1]
        self.start_game()

    def get_public_state(self, viewer_name: str) -> Dict:
        current_turn_player = self.current_turn_player()
        remaining_eval_sec = max(0.0, self.eval_window_ends_at - time.time()) if self.eval_window_open else 0.0
        remaining_buy_sec = max(0.0, self.buy_window_ends_at - time.time()) if self.buy_window_open else 0.0

        player_count = len(self.players)
        cards_per_player = CARDS_DEALT
        total_dealt_target = cards_per_player * player_count
        total_deck_cards = get_decks_for_player_count(player_count) * 54

        players_data = {}
        for name, p in self.players.items():
            players_data[name] = {
                "status": p.status,
                "buys_remaining": p.buys_remaining,
                "score": p.score,
                "is_ready": True if p.is_bot else p.is_ready,
                "is_bot": bool(p.is_bot or p.is_disconnected),
                "is_disconnected": bool(p.is_disconnected),
                "has_drawn": p.has_drawn,
                "has_laid_down": p.has_laid_down,
                "card_count": len(p.hand),
                "hand": [c.returns() for c in p.hand] if name == viewer_name else [],
                "table": list(p.table),
            }

        recent_evt = (
            self.recent_event
            if (self.recent_event and time.time() < self.recent_event.get("expires_at", 0))
            else None
        )

        return {
            "room_id": self.room_id,
            "status": self.status,
            "countdown": self.countdown,
            "selected_starter": self.selected_starter,
            "current_round": self.current_round,
            "total_rounds": self.max_rounds,
            "round_contracts": self.round_contracts,
            "current_turn": current_turn_player,
            "pile_top": self.pile[-1].returns() if self.pile else None,
            "deck_count": len(self.deck.cards) if self.deck else 0,
            "target_players": TARGET_PLAYERS,
            "players": players_data,
            "player_order": self.player_order,
            "bots_needed": self.bots_needed_for_four() if self.status == "WAITING" else 0,
            "recent_event": recent_evt,
            "round_summary": self.round_summary,
            "round_winner": self.round_winner,
            "round_pause_remaining": round(max(0.0, self.round_pause_ends_at - time.time()), 1) if self.status == "ROUND_OUT_PAUSE" else 0.0,
            "eval_window": {
                "open": self.eval_window_open,
                "remaining_seconds": round(remaining_eval_sec, 1),
            },
            "buy_window": {
                "open": self.buy_window_open,
                "remaining_seconds": round(remaining_buy_sec, 1),
                "interested": list(self.buy_interested),
            },
            "discard_blocked": self.discard_blocked_for_turn,
            "dealing_ends_at": self.dealing_ends_at,
            "minigame_ends_at": self.minigame_ends_at,
            "minigame_scores": dict(self.minigame_scores),
            "minigame_winner": self.minigame_winner,
            "dealer": self.player_order[-1] if self.player_order else None,
            "deal_seq": self.deal_seq,
            "deal_minigame": {
                "active": self.deal_minigame.get("active", False),
                "dealing": self.deal_minigame.get("dealing", False),
                "target_cards": total_dealt_target,
                "cards_per_player": cards_per_player,
                "total_deck_cards": total_deck_cards,
                "seq": self.deal_seq,
                "scores": dict(self.minigame_scores),
                "winner": self.minigame_winner,
                "clean_deal_event": self.clean_deal_event,
            },
            "timings": {
                "spin_duration_seconds": SPIN_DURATION_SECONDS,
                "game_start_countdown_seconds": GAME_START_COUNTDOWN_SECONDS,
                "next_round_countdown_seconds": NEXT_ROUND_COUNTDOWN_SECONDS,
            },
            "shanghai": {
                "active": self.shanghai_active,
                "phase": self.shanghai_phase,
                "callerId": self.shanghai_caller,
                "discarderId": self.shanghai_discarder,
                "discardCard": self.shanghai_card.returns() if self.shanghai_card else None,
                "validMeldTargets": list(self.shanghai_valid_targets),
                "reopenCount": self.shanghai_reopen_count,
                "maxReopens": self.shanghai_max_reopens,
                "calledForCurrentDiscard": bool(self.shanghai_used_on_discard),
                "lockedPlayers": sorted(self.shanghai_locked_players),
            },
        }

    async def broadcast_state(self, resumed_name: Optional[str] = None):
        def sanitize(obj):
            if hasattr(obj, "to_dict"):
                return obj.to_dict()
            if isinstance(obj, dict):
                return {k: sanitize(v) for k, v in obj.items()}
            if isinstance(obj, list):
                return [sanitize(item) for item in obj]
            if hasattr(obj, "__dict__"):
                return {k: sanitize(v) for k, v in obj.__dict__.items() if not k.startswith("_")}
            return obj

        for name, websocket in list(self.connections.items()):
            clean_state = sanitize(self.get_public_state(name))
            try:
                await websocket.send_text(json.dumps({
                    "type": "GAME_STATE",
                    "state": clean_state,
                    "resumed": name == resumed_name,
                }))
            except Exception as e:
                print(f"Error broadcasting to {name}: {e}")

        if self.status in ("PLAYING", "ROUND_END"):
            self.schedule_bot_tick(1.5)


active_rooms: Dict[str, GameRoom] = {}
lobby_counter = 1
current_active_room_id = f"lobby_{lobby_counter}"


def get_or_create_active_room() -> GameRoom:
    global current_active_room_id
    room = active_rooms.get(current_active_room_id)
    if room is None:
        room = GameRoom(current_active_room_id)
        active_rooms[current_active_room_id] = room
    return room


def rotate_to_new_lobby() -> GameRoom:
    global lobby_counter, current_active_room_id
    old_room = active_rooms.get(current_active_room_id)
    if old_room:
        old_room.cancel_buy_window()
        old_room.cancel_eval_window()
        old_room.cancel_round_pause()
        old_room.cancel_deal_phases()
        old_room.cancel_countdown()
        if old_room._bot_task and not old_room._bot_task.done():
            old_room._bot_task.cancel()

    lobby_counter += 1
    current_active_room_id = f"lobby_{lobby_counter}"
    new_room = GameRoom(current_active_room_id)
    active_rooms[current_active_room_id] = new_room
    return new_room


def lobby_for_departing_player(room: GameRoom) -> GameRoom:
    """Provide a waiting lobby while the original table continues."""
    global lobby_counter, current_active_room_id
    active = get_or_create_active_room()
    if active is not room and active.status == "WAITING":
        return active
    if active is room and room.status == "WAITING":
        return room
    lobby_counter += 1
    current_active_room_id = f"lobby_{lobby_counter}"
    new_room = GameRoom(current_active_room_id)
    active_rooms[current_active_room_id] = new_room
    return new_room


async def _reject_ws(websocket: WebSocket, message: str, code: Optional[int] = None):
    await websocket.accept()
    await websocket.send_text(json.dumps({"type": "ERROR", "message": message}))
    if code is not None:
        await websocket.close(code=code)
    else:
        await websocket.close()


@app.websocket("/ws/{room_id}/{username}")
async def websocket_endpoint(websocket: WebSocket, room_id: str, username: str):
    global LOCAL_SANDBOX_ENABLED
    username = (username or "").strip()
    if not username:
        await _reject_ws(websocket, "Please enter a valid name.")
        return

    room = active_rooms.get(room_id) if room_id != "family" else None
    room = room or get_or_create_active_room()
    if room.status == "GAME_OVER" and username not in room.players:
        room = lobby_for_departing_player(room)

    room_key = room.room_id

    if room.status == "WAITING" and username in room.connections:
        await _reject_ws(
            websocket,
            f'The name "{username}" is already in use in the lobby. Please choose another name.',
            code=1008,
        )
        return

    if room.status not in ("WAITING", "GAME_OVER") and username not in room.players:
        await _reject_ws(websocket, "Game already in progress!")
        return

    old_ws = room.connections.get(username)
    if old_ws is not None and old_ws is not websocket:
        try:
            await old_ws.close()
        except Exception:
            pass

    if username in room.connections:
        await _reject_ws(websocket, f'"{username}" is already connected to this table.', code=1008)
        return

    was_reconnecting = username in room.players and room.status != "WAITING"
    await room.add_connection(username, websocket)
    print(f"[JOIN] user={username} (room={room_key}) -> status={room.status}, players={list(room.players.keys())}")
    await room.broadcast_state(resumed_name=username if was_reconnecting else None)

    cleaned_up = False

    async def cleanup():
        nonlocal cleaned_up
        if cleaned_up:
            return
        cleaned_up = True

        if room.connections.get(username) is websocket:
            room.remove_connection(username)
            if room.status == "WAITING":
                room.players.pop(username, None)
                if username in room.player_order:
                    room.player_order.remove(username)
                room.score_history.pop(username, None)

        print(f"[LEAVE] user={username} -> status={room.status}, remaining_players={list(room.players.keys())}")

        if not room.connections:
            room.cancel_buy_window()
            room.cancel_eval_window()
            room.cancel_round_pause()
            room.cancel_deal_phases()
            room.cancel_countdown()
            if room._bot_task and not room._bot_task.done():
                room._bot_task.cancel()
            room.status = "WAITING"
            room.countdown = 0
            room.selected_starter = None
            room.round_summary = None
            room.score_history = {}
            room.players = {}
            room.player_order = []
            room.current_turn_index = 0
            room.deck = None
            room.pile = []
            active_rooms.pop(room_key, None)
            print(f"[ROOM CLOSED] {room_key} shut down and cleared.")
        else:
            await room.broadcast_state()

    try:
        while True:
            data = await websocket.receive_text()
            action = json.loads(data)
            action_type = action.get("actionType")

            if action_type in {"SANDBOX_STATUS", "SANDBOX_TOGGLE", "SANDBOX_HAND", "SANDBOX_START_ROUND"}:
                host = (websocket.url.hostname or "").lower()
                peer_host = websocket.client.host if websocket.client else ""
                is_local_connection = host in {"127.0.0.1", "localhost", "::1"} and (
                    peer_host in {"127.0.0.1", "::1"} or peer_host.startswith("::ffff:127.")
                )
                if not is_local_connection:
                    await websocket.send_json({"type": "ERROR", "message": "The sandbox is only available on a local connection."})
                    continue

                if action_type == "SANDBOX_STATUS":
                    await websocket.send_json({"type": "SANDBOX_STATUS", "enabled": LOCAL_SANDBOX_ENABLED})
                    continue

                if action_type == "SANDBOX_TOGGLE":
                    LOCAL_SANDBOX_ENABLED = action.get("enabled") is True
                    await websocket.send_json({"type": "SANDBOX_STATUS", "enabled": LOCAL_SANDBOX_ENABLED})
                    continue

                if not LOCAL_SANDBOX_ENABLED:
                    await websocket.send_json({"type": "ERROR", "message": "The local sandbox is disabled. Turn it on in Settings first."})
                    continue

                if action_type == "SANDBOX_START_ROUND":
                    player = room.players.get(username)
                    round_number = action.get("roundNumber")
                    if (
                        not player
                        or room.status == "WAITING"
                        or not isinstance(round_number, int)
                        or round_number not in room.round_contracts
                    ):
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": f"Choose a round from 1 to {room.max_rounds} while a game is active.",
                        })
                        continue

                    if room._bot_task and not room._bot_task.done():
                        room._bot_task.cancel()
                        room._bot_task = None
                    for name, game_player in room.players.items():
                        history = list(room.score_history.get(name, []))[:round_number - 1]
                        room.score_history[name] = history
                        game_player.score = sum(history)
                    room.round_winners = {
                        completed_round: winner
                        for completed_round, winner in room.round_winners.items()
                        if completed_round < round_number
                    }
                    room.current_round = round_number
                    room.round_summary = None
                    room.round_winner = None
                    room.status = "DEALING"
                    room.start_game()
                    await room.broadcast_state()
                    continue

                player = room.players.get(username)
                raw_cards = action.get("cards")
                mode = action.get("mode", "give")
                if not player or room.status != "PLAYING" or mode not in {"give", "set"} or not isinstance(raw_cards, list):
                    await websocket.send_json({"type": "ERROR", "message": "Sandbox cards can only be changed for your hand during a game."})
                    continue

                sandbox_cards = []
                valid_values = set(RANKS) | {"Joker"}
                valid_suits = set(SUITS) | {"Joker"}
                for raw_card in raw_cards:
                    if not isinstance(raw_card, dict):
                        sandbox_cards = []
                        break
                    value = str(raw_card.get("value", "")).strip()
                    suit = str(raw_card.get("suit", "")).strip()
                    if value == "10":
                        value = "T"
                    if value.lower() == "joker":
                        value, suit = "Joker", "Joker"
                    if value not in valid_values or suit not in valid_suits:
                        sandbox_cards = []
                        break
                    sandbox_cards.append(Card(value, suit))

                if len(sandbox_cards) != len(raw_cards):
                    await websocket.send_json({
                        "type": "ERROR",
                        "message": "Use cards like {value: '10', suit: '♠'}; valid values are 2–A or Joker.",
                    })
                    continue

                player.hand = (player.hand if mode == "give" else []) + sandbox_cards
                player.has_drawn = True
                await room.broadcast_state()

            elif action_type == "DEAL_ANIMATION_DONE":
                deal_seq = action.get("dealSeq")
                if (
                    room.status == "PLAYING"
                    and room.deal_minigame.get("dealing")
                    and deal_seq == room.deal_seq
                    and username in room._deal_animation_pending
                ):
                    room._deal_animation_pending.discard(username)
                    if not room._deal_animation_pending:
                        room._deal_animation_done_event.set()

            if action_type == "TOGGLE_READY" and room.status in ("WAITING", "SPINNING", "COUNTDOWN"):
                player = room.players.get(username)
                if player:
                    player.is_ready = not player.is_ready
                    all_ready = len(room.players) > 0 and all(p.is_ready for p in room.players.values())

                    if all_ready and room.status == "WAITING":
                        room._start_game_start_sequence()
                    elif not all_ready and room.status in ("SPINNING", "COUNTDOWN"):
                        room.cancel_countdown()
                        room._clear_bots()
                        room.status = "WAITING"
                        await room.broadcast_state()
                    else:
                        await room.broadcast_state()

            elif action_type == "START_GAME" and room.status == "WAITING":
                if len(room.players) > 0:
                    room._prepare_four_player_seats()
                    room.start_game()
                    await room.broadcast_state()

            elif action_type == "REORDER_HAND":
                if username in room.players:
                    player = room.players[username]
                    raw_hand = action.get("hand", [])
                    if isinstance(raw_hand, list) and len(raw_hand) == len(player.hand):
                        remaining = list(player.hand)
                        reordered: List[Card] = []
                        valid_reorder = True
                        for rc in raw_hand:
                            c_val, c_suit = _extract_card_spec(rc)
                            match_idx = next(
                                (i for i, hc in enumerate(remaining) if hc.value == c_val and hc.suit == c_suit),
                                None,
                            )
                            if match_idx is None:
                                valid_reorder = False
                                break
                            reordered.append(remaining.pop(match_idx))
                        if valid_reorder and len(reordered) == len(player.hand):
                            player.hand = reordered
                            await room.broadcast_state()

            elif action_type == "TOGGLE_BUY_INTEREST":
                if room.status == "PLAYING" and room.buy_window_open and username in room.players and username != room.current_turn_player():
                    player = room.players[username]
                    if player.buys_remaining > 0:
                        if username in room.buy_interested:
                            room.buy_interested.remove(username)
                        else:
                            room.buy_interested.append(username)
                        await room.broadcast_state()

            elif action_type == "DRAW_FROM_DECK":
                if room.status == "PLAYING" and not room.deal_minigame.get("dealing") and room.current_turn_player() == username:
                    if room.eval_window_open:
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Evaluating hands! Wait for the evaluation window to finish before drawing.",
                        })
                        continue
                    if room.buy_window_open:
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Buy window is open! Wait for it to finish or pick up the discard.",
                        })
                        continue

                    player = room.players[username]
                    if not player.has_drawn and room.draw_single_deck_card(player):
                        player.has_drawn = True
                        await room.broadcast_state()

            elif action_type == "DRAW_FROM_PILE":
                if room.status == "PLAYING" and not room.deal_minigame.get("dealing") and room.current_turn_player() == username:
                    if room.eval_window_open:
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Evaluating hands! Wait for the buy window to open before picking up from the pile.",
                        })
                        continue
                    if room.discard_blocked_for_turn:
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Discard pile is locked this turn after a buy! Draw from the deck instead.",
                        })
                        continue
                    player = room.players[username]
                    if not player.has_drawn and room.pile:
                        room.cancel_buy_window()
                        picked_card = room.pile.pop()
                        player.hand.append(picked_card)
                        player.has_drawn = True
                        room.record_table_event(username, "DRAW_FROM_PILE", card=picked_card.to_dict())
                        await room.broadcast_state()

            elif action_type == "DISCARD":
                card_index = action.get("cardIndex")
                if room.status == "PLAYING" and room.current_turn_player() == username:
                    player = room.players[username]
                    if player.has_drawn and isinstance(card_index, int) and 0 <= card_index < len(player.hand):
                        discarded = player.hand.pop(card_index)
                        room._complete_turn_after_discard(username, player, discarded)
                        room.shanghai_used_on_discard = None
                        await room.broadcast_state()

            elif action_type == "SHANGHAI_CALL":
                caller = room.players.get(username)
                active_turn = room.current_turn_player()
                if (
                    room.status == "PLAYING"
                    and caller
                    and room.buy_window_open
                    and not room.shanghai_active
                    and not room.shanghai_used_on_discard
                    and username not in room.shanghai_locked_players
                    and any(player.table for player in room.players.values())
                    and room.pile
                ):
                    room.shanghai_used_on_discard = True
                    top_card = room.pile[-1]
                    targets = room._compute_shanghai_targets(top_card)
                    if not targets:
                        room.shanghai_locked_players.add(username)
                        room.draw_single_deck_card(caller)
                        room.record_table_event(username, "SHANGHAI_PENALTY", duration=1.5)
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Invalid Shanghai call! +1 penalty card.",
                        })
                        await room.broadcast_state()
                        continue

                    room._pause_buy_window_for_shanghai()
                    room.shanghai_active = True
                    room.shanghai_phase = "choose_meld"
                    room.shanghai_caller = username
                    room.shanghai_discarder = active_turn
                    room.shanghai_card = top_card
                    room.shanghai_valid_targets = targets
                    room.record_table_event(username, "SHANGHAI", duration=1.5)
                    await room.broadcast_state()

            elif action_type == "SHANGHAI_SELECT_MELD":
                if (
                    room.status == "PLAYING"
                    and room.shanghai_active
                    and room.shanghai_phase == "choose_meld"
                    and room.shanghai_caller == username
                    and room.pile
                ):
                    target_player_name = action.get("targetPlayer")
                    meld_index = action.get("meldIndex")
                    target_key = f"{target_player_name}:{meld_index}"
                    owner = room.players.get(target_player_name)

                    if (
                        target_key in room.shanghai_valid_targets
                        and owner
                        and isinstance(meld_index, int)
                        and 0 <= meld_index < len(owner.table)
                    ):
                        card = room.pile.pop()
                        meld = owner.table[meld_index]
                        combined = list(meld["cards"]) + [card]
                        meld["cards"] = MeldValidator.sort_meld(combined, meld["type"], wild_placement="high")
                        room.shanghai_phase = "discard"
                        room.shanghai_valid_targets = []
                        await room.broadcast_state()

            elif action_type == "SHANGHAI_DISCARD":
                caller = room.players.get(username)
                card_index = action.get("cardIndex")
                if (
                    room.status == "PLAYING"
                    and caller
                    and room.shanghai_active
                    and room.shanghai_phase == "discard"
                    and room.shanghai_caller == username
                    and isinstance(card_index, int)
                    and 0 <= card_index < len(caller.hand)
                ):
                    extra_discard = caller.hand.pop(card_index)
                    room.pile.append(extra_discard)
                    room.shanghai_used_on_discard = None
                    room.record_table_event(username, "DISCARD", duration=1.0)
                    room.last_discard_by_player[username] = (extra_discard.value, extra_discard.suit)

                    reopen_allowed = room.shanghai_reopen_count < room.shanghai_max_reopens
                    next_reopen_count = room.shanghai_reopen_count + 1
                    room.reset_shanghai_state()

                    if len(caller.hand) == 0:
                        room.record_table_event(username, "OUT", duration=ROUND_END_PAUSE_SECONDS)
                        room.finish_round(username)
                    elif reopen_allowed:
                        room.shanghai_reopen_count = next_reopen_count
                        room._resume_buy_window_after_shanghai(duration=room._buy_window_duration(), clear_interested=False)
                    else:
                        room.buy_window_open = False
                        room.buy_window_ends_at = 0.0
                        room.buy_interested = []
                        room.schedule_bot_tick(0.75)

                    await room.broadcast_state()

            elif action_type == "MINIGAME_SCORE":
                if room.status == "MINIGAME" and username in room.players:
                    delta = action.get("delta", 1)
                    if isinstance(delta, (int, float)) and delta > 0:
                        room.minigame_scores[username] = room.minigame_scores.get(username, 0) + int(delta)
                        await room.broadcast_state()

            elif action_type == "LOCK_DEAL_METER":
                if room.status == "MINIGAME" and room.player_order and username == room.player_order[-1]:
                    stopped_val = action.get("stoppedValue")
                    total_dealt_target = CARDS_DEALT * max(1, len(room.players))
                    stopped_int = int(round(stopped_val)) if isinstance(stopped_val, (int, float)) else -1

                    already_locked = (
                        room.deal_meter_locked_event.is_set()
                        or (room._deal_lock_transition_task is not None and not room._deal_lock_transition_task.done())
                    )

                    if not already_locked:
                        hit_target = stopped_int == total_dealt_target
                        room.minigame_scores[username] = CLEAN_DEAL_BONUS if hit_target else 0
                        room.deal_minigame["scores"] = dict(room.minigame_scores)

                        if hit_target:
                            room.minigame_winner = username
                            room.deal_minigame["winner"] = username
                            room.clean_deal_event = {
                                "seq": room.deal_seq,
                                "player": username,
                                "target": total_dealt_target,
                                "stopped_value": stopped_int,
                                "bonus": CLEAN_DEAL_BONUS,
                                "duration": float(ROUND_END_PAUSE_SECONDS),
                            }
                            room.deal_minigame["clean_deal_event"] = room.clean_deal_event
                            player = room.players[username]
                            if not getattr(player, "clean_deal_applied_this_round", False):
                                player.clean_deal_applied_this_round = True
                                player.score += CLEAN_DEAL_BONUS

                        room._set_deal_lock_transition(1.5)
                        await websocket.send_json({
                            "type": "DEAL_METER_RESULT",
                            "stoppedValue": stopped_int,
                            "targetValue": total_dealt_target,
                            "isClean": hit_target,
                        })
                        await room.broadcast_state()

            elif action_type == "SUBMIT_LAYDOWN":
                if room.status == "PLAYING" and room.current_turn_player() == username:
                    player = room.players[username]
                    contract_payload = action.get("contract", {})
                    required_melds = room.round_contracts.get(room.current_round, [])

                    if not isinstance(contract_payload, dict) or len(contract_payload) != len(required_melds):
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": f"Round {room.current_round} requires {len(required_melds)} meld(s).",
                        })
                        continue

                    try:
                        sorted_keys = sorted(contract_payload.keys(), key=lambda k: int(k))
                    except (ValueError, TypeError):
                        sorted_keys = list(contract_payload.keys())

                    is_valid = True
                    error_msg = "Invalid contract layout! Check your sets/runs."
                    parsed_melds = []
                    temp_hand = list(player.hand)

                    for idx, req in enumerate(required_melds):
                        if idx >= len(sorted_keys):
                            is_valid = False
                            error_msg = f"Missing meld {idx + 1} for Round {room.current_round}."
                            break

                        meld_data = contract_payload[sorted_keys[idx]] or {}
                        meld_type = meld_data.get("type")
                        req_type = req.get("type")
                        req_size = int(req.get("size", 3))
                        raw_cards = meld_data.get("cards", [])

                        if meld_type != req_type:
                            is_valid = False
                            error_msg = f"Meld {idx + 1} must be a {req_type}, not {meld_type}."
                            break

                        if len(raw_cards) < req_size:
                            is_valid = False
                            error_msg = f"{req_type} {idx + 1} requires at least {req_size} cards."
                            break

                        cards = []
                        for rc in raw_cards:
                            c_val, c_suit = _extract_card_spec(rc)
                            matched_idx = next(
                                (i for i, hc in enumerate(temp_hand) if hc.value == c_val and hc.suit == c_suit),
                                None,
                            )
                            if matched_idx is None:
                                is_valid = False
                                error_msg = "One or more selected cards are not in your hand."
                                break
                            cards.append(temp_hand.pop(matched_idx))

                        if not is_valid:
                            break

                        if meld_type == "Set" and not MeldValidator.validate_set(cards):
                            is_valid = False
                            error_msg = f"Set {idx + 1} is not a valid set."
                            break
                        if meld_type == "Run" and not MeldValidator.validate_run(cards):
                            is_valid = False
                            error_msg = f"Run {idx + 1} is not a valid run."
                            break

                        sorted_cards = MeldValidator.sort_meld(
                            cards,
                            meld_type,
                            wild_placement=meld_data.get("wild_placement", "high"),
                            wild_placements=meld_data.get("wild_placements"),
                        )
                        parsed_melds.append({"type": meld_type, "cards": sorted_cards})

                    if is_valid:
                        player.hand = temp_hand
                        player.table = parsed_melds
                        player.has_laid_down = True
                        player.laid_down_this_turn = True

                        if len(player.hand) == 0:
                            if player.laid_down_this_turn:
                                room.record_table_event(username, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                            else:
                                room.record_table_event(username, "OUT", duration=ROUND_END_PAUSE_SECONDS)
                            room.finish_round(username)

                        await room.broadcast_state()
                    else:
                        await websocket.send_json({"type": "ERROR", "message": error_msg})

            elif action_type == "PLAY_ON_TABLE":
                player = room.players.get(username)
                if not player or room.status != "PLAYING":
                    continue

                if room.current_turn_player() != username:
                    await websocket.send_json({"type": "ERROR", "message": "It is not your turn!"})
                    continue

                if not player.has_drawn:
                    await websocket.send_json({"type": "ERROR", "message": "You must draw a card before playing on the table!"})
                    continue

                if not player.has_laid_down:
                    await websocket.send_json({"type": "ERROR", "message": "You must lay down your own contract first!"})
                    continue

                target_player_name = action.get("targetPlayer")
                meld_index = action.get("meldIndex")
                raw_cards = action.get("cards", [])

                target_player = room.players.get(target_player_name)
                if (
                    not target_player
                    or not isinstance(meld_index, int)
                    or meld_index < 0
                    or meld_index >= len(target_player.table)
                ):
                    await websocket.send_json({"type": "ERROR", "message": "Invalid target meld selected."})
                    continue

                if not raw_cards:
                    await websocket.send_json({"type": "ERROR", "message": "No cards selected to play."})
                    continue

                saved_hand = list(player.hand)
                cards_to_play = room._take_matching_cards_from_hand(player, raw_cards)
                if cards_to_play is None:
                    player.hand = saved_hand
                    await websocket.send_json({"type": "ERROR", "message": "Selected cards are not in your hand."})
                    continue

                target_meld = target_player.table[meld_index]
                meld_type = target_meld["type"]
                existing_cards = list(target_meld["cards"])
                reclaimed_wilds = MeldValidator.extract_reclaimed_wilds(
                    existing_cards=existing_cards,
                    played_cards=cards_to_play,
                    meld_type=meld_type,
                )

                updated_cards = existing_cards + cards_to_play
                if reclaimed_wilds:
                    reclaimed_ids = {id(card) for card in reclaimed_wilds}
                    updated_cards = [card for card in updated_cards if id(card) not in reclaimed_ids]

                is_valid_play = (
                    MeldValidator.validate_set(updated_cards,allow_wild_majority=True,existing_cards=existing_cards)
                    if meld_type == "Set"
                    else MeldValidator.validate_run(updated_cards, allow_wild_majority=True)
                )

                if not is_valid_play:
                    player.hand = saved_hand
                    await websocket.send_json({
                        "type": "ERROR",
                        "message": f"Invalid addition to {target_player_name}'s {meld_type}!",
                    })
                    continue

                player.hand.extend(reclaimed_wilds)
                target_meld["cards"] = MeldValidator.sort_meld(
                    updated_cards,
                    meld_type,
                    wild_placement=action.get("wild_placement", "high"),
                    wild_placements=action.get("wild_placements"),
                )

                if len(player.hand) == 0:
                    if player.laid_down_this_turn:
                        room.record_table_event(username, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                    else:
                        room.record_table_event(username, "OUT", duration=ROUND_END_PAUSE_SECONDS)
                    room.finish_round(username)

                await room.broadcast_state()

            elif action_type == "LEAVE_GAME":
                lobby = lobby_for_departing_player(room)
                await websocket.send_json({"type": "LEFT_GAME", "roomId": lobby.room_id, "joinLobby": lobby is not room})
                break

            elif action_type == "NEW_GAME":
                if room.status in ("GAME_OVER", "ROUND_END", "WAITING"):
                    new_room = rotate_to_new_lobby() if room.room_id == current_active_room_id else get_or_create_active_room()
                    await websocket.send_text(json.dumps({
                        "type": "NEW_LOBBY_READY",
                        "roomId": new_room.room_id,
                    }))
                else:
                    await websocket.send_text(json.dumps({
                        "type": "ERROR",
                        "message": "A game is currently in progress.",
                    }))

            elif action_type == "NEXT_ROUND":
                total_rounds = action.get("totalRounds")
                if room.status in ("ROUND_END", "ROUND_COUNTDOWN"):
                    player = room.players.get(username)
                    if player:
                        player.is_ready = not player.is_ready
                        for p in room.players.values():
                            if getattr(p, "is_bot", False) or getattr(p, "is_disconnected", False):
                                p.is_ready = True
                        all_ready = len(room.players) > 0 and all(p.is_ready for p in room.players.values())

                        if all_ready and room.status == "ROUND_END":
                            room._start_round_countdown(total_rounds=total_rounds)
                        elif not all_ready and room.status == "ROUND_COUNTDOWN":
                            room.cancel_countdown()
                            room.status = "ROUND_END"
                            await room.broadcast_state()
                        else:
                            await room.broadcast_state()

    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"[ERROR] user={username}: {e}")
    finally:
        await cleanup()
