# =============================================================================
# Shanghai Rummy --- Backend main.py
# =============================================================================

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from typing import List, Dict, Optional
import json
import random
import asyncio
import time

app = FastAPI()

# =============================================================================
# 0. Time and Round Variables
# =============================================================================
CARDS_DEALT = 7

EVAL_WINDOW_SECONDS = 10
BUY_WINDOW_SECONDS = 5

SPIN_DURATION_SECONDS = 3
GAME_START_COUNTDOWN_SECONDS = 5
NEXT_ROUND_COUNTDOWN_SECONDS = 3
ROUND_END_PAUSE_SECONDS = 3

ROUND_CONTRACTS = {
    1: [{"type": "Set", "size": 3},{"type": "Set", "size": 3}],
    2: [{"type": "Set", "size": 3},{"type": "Run", "size": 4}],
}
TOTAL_ROUNDS = len(ROUND_CONTRACTS)

# =============================================================================
# 1. GAME CLASSES & SCORING
# =============================================================================

CARD_POINT_VALUES = {
    'A': 15,
    'K': 10, 'Q': 10, 'J': 10, 'T': 10,
    '3': 5, '4': 5, '5': 5, '6': 5, '7': 5, '8': 5, '9': 5
}


def get_card_points(card: "Card") -> int:
    if card.is_wild():
        return 20
    return CARD_POINT_VALUES.get(card.value, 0)


class Card:
    def __init__(self, value, suit):
        self.value = value
        self.suit = suit

    def to_dict(self):
        return {"value": self.value, "suit": self.suit}

    def returns(self):
        return {'value': self.value, 'suit': self.suit, 'display': f"{self.value} of {self.suit}"}

    def is_wild(self):
        return self.value in ['Joker', '2']


class Deck_of_Cards:
    def __init__(self, jokers=True, number_of_Decks=2):
        self.jokers = jokers
        self.number_of_Decks = number_of_Decks
        self.cards = []
        self.build()

    def build(self):
        n = 0
        while n < self.number_of_Decks:
            for suit in ["\u2660", "\u2661", "\u2662", "\u2663"]:
                for value in ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A']:
                    self.cards.append(Card(value, suit))
            if self.jokers:
                self.cards.append(Card('Joker', "\u2605"))
                self.cards.append(Card('Joker', "\u2606"))
            n += 1
        random.shuffle(self.cards)


class Player:
    def __init__(self, hand):
        self.status = 'Up'
        self.buys_remaining = 3
        self.score = 0
        self.hand = hand
        self.table = []
        self.is_ready = False
        self.has_drawn = False
        self.has_laid_down = False
        self.laid_down_this_turn = False
        self.valueDict = {'Joker': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, 'T': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14}

    def sortHand(self, suit=False):
        if suit:
            self.hand = sorted(self.hand, key=lambda x: (not x.is_wild(), x.suit, self.valueDict[x.value]), reverse=True)
        else:
            self.hand = sorted(self.hand, key=lambda x: self.valueDict[x.value], reverse=True)


class MeldValidator:
    VALUE_MAP = {'3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8,
                 '9': 9, 'T': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14}

    @classmethod
    def validate_set(cls, cards: List[Card], allow_wild_majority: bool = False):
        wilds = [c for c in cards if c.is_wild()]
        non_wilds = [c for c in cards if not c.is_wild()]

        if all(c.is_wild() for c in cards):
            return True

        if not allow_wild_majority and len(wilds) > len(non_wilds):
            return False

        target_value = non_wilds[0].value
        for c in non_wilds:
            if c.value != target_value:
                return False
        return True

    @classmethod
    def validate_run(cls, cards: List[Card], allow_wild_majority: bool = False):
        wilds = [c for c in cards if c.is_wild()]
        non_wilds = [c for c in cards if not c.is_wild()]

        if not non_wilds:
            return False

        if not allow_wild_majority and len(wilds) > len(non_wilds):
            return False

        target_suit = non_wilds[0].suit

        for c in non_wilds:
            if c.suit != target_suit:
                return False

        numeric_vals = []
        for c in non_wilds:
            val = c.value
            if val not in cls.VALUE_MAP:
                return False
            numeric_vals.append(cls.VALUE_MAP[val])

        if len(numeric_vals) != len(set(numeric_vals)):
            return False

        numeric_vals.sort()
        span = numeric_vals[-1] - numeric_vals[0] + 1
        internal_gaps = span - len(non_wilds)

        if internal_gaps < 0 or internal_gaps > len(wilds):
            return False

        return True

    @classmethod
    def sort_meld(
        cls,
        cards: List[Card],
        meld_type: str,
        wild_placement: str = "high",
        wild_placements: List[str] = None
    ) -> List[Card]:
        if not cards:
            return []

        wilds = [c for c in cards if c.is_wild()]
        non_wilds = [c for c in cards if not c.is_wild()]

        if meld_type == "Set":
            non_wilds.sort(key=lambda x: cls.VALUE_MAP.get(x.value, 0), reverse=True)
            return non_wilds + wilds

        if meld_type == "Run":
            non_wilds.sort(key=lambda x: cls.VALUE_MAP.get(x.value, 0), reverse=True)
            if not non_wilds:
                return wilds

            max_val = cls.VALUE_MAP[non_wilds[0].value]
            min_val = cls.VALUE_MAP[non_wilds[-1].value]

            non_wild_by_val = {}
            for c in non_wilds:
                v = cls.VALUE_MAP.get(c.value)
                if v is not None and v not in non_wild_by_val:
                    non_wild_by_val[v] = c

            wild_pool = list(wilds)
            sorted_run = []

            for v in range(max_val, min_val - 1, -1):
                if v in non_wild_by_val:
                    sorted_run.append(non_wild_by_val[v])
                elif wild_pool:
                    sorted_run.append(wild_pool.pop(0))

            placements = list(wild_placements) if wild_placements else []
            for idx, w_card in enumerate(wild_pool):
                choice = placements[idx] if idx < len(placements) else wild_placement
                if choice == "low":
                    sorted_run.append(w_card)
                else:
                    sorted_run.insert(0, w_card)

            return sorted_run

        return cards

    @classmethod
    def extract_reclaimed_wilds(cls, existing_cards: List[Card], played_cards: List[Card], meld_type: str) -> List[Card]:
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

        wild_slot_map = {}
        for idx, card in enumerate(existing_cards):
            if card.is_wild():
                slot_rank = first_nw_val + (first_nw_idx - idx)
                wild_slot_map[slot_rank] = card

        if not wild_slot_map:
            return []

        reclaimed = []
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
    if player_count >= 8:
        return 4
    if player_count >= 6:
        return 3
    return 2

class GameRoom:
    def __init__(self, room_id: str):
        self.room_id = room_id
        self.connections: Dict[str, WebSocket] = {}
        self.players: Dict[str, Player] = {}
        self.player_order: List[str] = []
        self.current_turn_index = 0
        self.deck = None
        self.pile = []
        self.status = "WAITING"
        self.countdown = 0
        self.selected_starter = None
        self.round_summary = None
        self.score_history = {}
        self.round_contracts = ROUND_CONTRACTS
        self.max_rounds = TOTAL_ROUNDS
        self.current_round = 1

        #Round Finish
        self.round_summary = None
        self.round_winner: Optional[str] = None
        self.round_pause_ends_at: float = 0.0
        self._round_pause_task: Optional[asyncio.Task] = None
        self.recent_event = None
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
        if not self.replenish_draw_pile_if_needed():
            return False
        target_player.hand.append(self.deck.cards.pop())
        return True

    def cancel_buy_window(self):
        self.buy_window_open = False
        self.buy_window_ends_at = 0.0
        self.buy_interested = []
        if self._buy_timer_task and not self._buy_timer_task.done():
            self._buy_timer_task.cancel()
        self._buy_timer_task = None

    def open_buy_window(self, duration: float = BUY_WINDOW_SECONDS):
        self.cancel_buy_window()
        if not self.pile or self.status != "PLAYING":
            return
        self.buy_window_open = True
        self.buy_window_ends_at = time.time() + duration
        self.buy_interested = []
        self._buy_timer_task = asyncio.create_task(self._buy_window_countdown(duration))

    async def _buy_window_countdown(self, duration: float):
        try:
            await asyncio.sleep(duration)
            await self.resolve_buy_window()
        except asyncio.CancelledError:
            pass

    async def resolve_buy_window(self):
        if not self.buy_window_open:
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
        active_player_name = self.player_order[active_idx]
        active_player = self.players.get(active_player_name)

        # Priority order: next player after active turn, wrapping around to active player last
        priority_names = [
            self.player_order[(active_idx + offset) % n]
            for offset in range(1, n + 1)
        ]

        winning_buyer_name = None
        for candidate_name in priority_names:
            candidate = self.players.get(candidate_name)
            if candidate and candidate_name in interested_set and candidate.buys_remaining > 0:
                winning_buyer_name = candidate_name
                break

        if winning_buyer_name:
            buyer = self.players[winning_buyer_name]
            bought_card = self.pile.pop()
            buyer.hand.append(bought_card)
            buyer.buys_remaining -= 1
            self.record_table_event(winning_buyer_name, "BOUGHT", duration=2.0)
            self.draw_single_deck_card(buyer)

            # Active player automatically receives a card from the draw pile since discard was bought
            if active_player and not active_player.has_drawn:
                if self.draw_single_deck_card(active_player):
                    active_player.has_drawn = True

        await self.broadcast_state()

    def cancel_eval_window(self):
        self.eval_window_open = False
        self.eval_window_ends_at = 0.0
        if self._eval_timer_task and not self._eval_timer_task.done():
            self._eval_timer_task.cancel()
        self._eval_timer_task = None

    def open_eval_window(self, duration: float = EVAL_WINDOW_SECONDS):
        self.cancel_eval_window()
        self.cancel_buy_window()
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
        except asyncio.CancelledError:
            pass

    async def add_connection(self, username: str, websocket: WebSocket):
        await websocket.accept()
        self.connections[username] = websocket
        if username not in self.players:
            self.players[username] = Player([])
            self.player_order.append(username)

    def remove_connection(self, username: str):
        if username in self.connections:
            del self.connections[username]
        if username in self.buy_interested:
            self.buy_interested.remove(username)

        # In the lobby ("WAITING"), remove the player completely so their name frees up
        # and doesn't block remaining players from readying up / starting.
        if self.status == "WAITING":
            if username in self.players:
                del self.players[username]
            if username in self.player_order:
                self.player_order.remove(username)
            if username in self.score_history:
                del self.score_history[username]

    def start_game(self):
        self.cancel_buy_window()
        self.deck = Deck_of_Cards(jokers=True, number_of_Decks=get_decks_for_player_count(len(self.player_order)))
        self.pile = []
        self.round_summary = None
        for username in self.player_order:
            player = self.players[username]
            player.hand = [self.deck.cards.pop() for _ in range(CARDS_DEALT)]
            player.sortHand(suit=False)
            player.has_drawn = False
            player.has_laid_down = False
            player.laid_down_this_turn = False
            player.buys_remaining = 3
            player.table = []

        # Seed initial discard pile and open buy window for the first turn
        self.pile.append(self.deck.cards.pop())
        self.status = "PLAYING"
        self.current_turn_index = 0
        self.players[self.player_order[0]].has_drawn = False
        self.open_eval_window(EVAL_WINDOW_SECONDS)
        self.open_buy_window()

    def cancel_round_pause(self):
        self.round_pause_ends_at = 0.0
        if self._round_pause_task and not self._round_pause_task.done():
            self._round_pause_task.cancel()
        self._round_pause_task = None

    def record_table_event(self, player_name: str, kind: str, duration: float = 2.0):
        self._event_seq += 1
        self.recent_event = {
            "player": player_name,
            "kind": kind,
            "seq": self._event_seq,
            "expires_at": time.time() + duration,
        }

    def _build_round_summary(self, out_player_name: str):
        summary_rows = []
        for name, p in self.players.items():
            prev_score = p.score
            if name == out_player_name:
                round_pts = 0
            else:
                round_pts = sum(get_card_points(c) for c in p.hand)
            new_score = prev_score + round_pts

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

    def _finalize_scores_and_open_scoreboard(self, summary_rows):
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
            "standings": summary_rows,
            "score_history": self.score_history,
        }
        self.round_pause_ends_at = 0.0
        self._round_pause_task = None
        self.status = "ROUND_END"

    async def _round_end_pause_countdown(self, duration: float, summary_rows):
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
        summary_rows = self._build_round_summary(out_player_name)
        self.round_summary = {
            "round_number": self.current_round,
            "winner": out_player_name,
            "standings": [
                {k: v for k, v in row.items() if not k.startswith("_")}
                for row in summary_rows
            ],
            "score_history": {
                k: list(v) for k, v in self.score_history.items()
            },
        }

        if ROUND_END_PAUSE_SECONDS > 0:
            self.status = "ROUND_OUT_PAUSE"
            self.round_pause_ends_at = time.time() + ROUND_END_PAUSE_SECONDS
            self._round_pause_task = asyncio.create_task(
                self._round_end_pause_countdown(ROUND_END_PAUSE_SECONDS, summary_rows)
            )
        else:
            self._finalize_scores_and_open_scoreboard(summary_rows)

    def start_next_round(self, total_rounds: int = TOTAL_ROUNDS):
        self.cancel_buy_window()
        if self.current_round >= total_rounds:
            self.status = "GAME_OVER"
            return

        self.current_round += 1
        if len(self.player_order) > 1:
            self.player_order = self.player_order[1:] + self.player_order[:1]
        self.start_game()

    def get_public_state(self, viewer_name: str):
        current_turn_player = self.player_order[self.current_turn_index] if self.player_order else None
        remaining_eval_sec = max(0.0, self.eval_window_ends_at - time.time()) if self.eval_window_open else 0.0
        remaining_buy_sec = max(0.0, self.buy_window_ends_at - time.time()) if self.buy_window_open else 0.0
        
        players_data = {}
        for name, p in self.players.items():
            players_data[name] = {
                "status": p.status,
                "buys_remaining": p.buys_remaining,
                "score": p.score,
                "is_ready": p.is_ready,
                "has_drawn": p.has_drawn,
                "has_laid_down": p.has_laid_down,
                "card_count": len(p.hand),
                "hand": [c.returns() for c in p.hand] if name == viewer_name else [],
                "table": list(p.table)
            }

        return {
            "status": self.status,
            "countdown": self.countdown,
            "selected_starter": self.selected_starter,
            "current_round": self.current_round,
            "total_rounds": self.max_rounds,
            "round_contracts": self.round_contracts,
            "current_turn": current_turn_player,
            "pile_top": self.pile[-1].returns() if self.pile else None,
            "deck_count": len(self.deck.cards) if self.deck else 0,
            "players": players_data,
            "player_order": self.player_order,
            "recent_event": self.recent_event if (self.recent_event and time.time() < self.recent_event.get("expires_at", 0)) else None,
            "round_summary": self.round_summary,
            "round_winner": self.round_winner,
            "round_pause_remaining": round(max(0.0, self.round_pause_ends_at - time.time()), 1) if self.status == "ROUND_OUT_PAUSE" else 0.0,
            "eval_window": {
                "open": self.eval_window_open,
                "remaining_seconds": round(remaining_eval_sec, 1)
            },
            "buy_window": {
                "open": self.buy_window_open,
                "remaining_seconds": round(remaining_buy_sec, 1),
                "interested": list(self.buy_interested)
            }
        }

    async def broadcast_state(self):
        def sanitize(obj):
            if hasattr(obj, "to_dict"):
                return obj.to_dict()
            if isinstance(obj, dict):
                return {k: sanitize(v) for k, v in obj.items()}
            if isinstance(obj, list):
                return [sanitize(item) for item in obj]
            if hasattr(obj, "__dict__"):
                return {k: sanitize(v) for k, v in obj.__dict__.items() if not k.startswith('_')}
            return obj

        for name, websocket in self.connections.items():
            state = self.get_public_state(name)
            clean_state = sanitize(state)
            try:
                await websocket.send_text(json.dumps({
                    "type": "GAME_STATE",
                    "state": clean_state
                }))
            except Exception as e:
                print(f"Error broadcasting to {name}: {e}")


active_rooms: Dict[str, GameRoom] = {}
DEFAULT_ROOM_ID = "default" #THIS LOCKS IT TO ONLY 1 ROOM ID


@app.websocket("/ws/{room_id}/{username}")
async def websocket_endpoint(websocket: WebSocket, room_id: str, username: str):
    username = (username or "").strip()
    if not username:
        await websocket.accept()
        await websocket.send_text(json.dumps({"type": "ERROR", "message": "Please enter a valid name."}))
        await websocket.close()
        return

    # Force a single shared room so all players land in the same lobby
    room_key = "default"
    if room_key not in active_rooms:
        active_rooms[room_key] = GameRoom(room_key)

    room = active_rooms[room_key]

    if room.status == "WAITING" and username in room.connections:
        await websocket.accept()
        await websocket.send_text(json.dumps({
            "type": "ERROR",
            "message": f'The name "{username}" is already in use in the lobby. Please choose another name.'
        }))
        await websocket.close(code=1008)
        return

    if room.status == "PLAYING" and username not in room.players:
        await websocket.accept()
        await websocket.send_text(json.dumps({"type": "ERROR", "message": "Game already in progress!"}))
        await websocket.close()
        return

    # Replace any existing connection for this username cleanly
    old_ws = room.connections.get(username)
    if old_ws is not None and old_ws is not websocket:
        try:
            await old_ws.close()
        except Exception:
            pass

    await room.add_connection(username, websocket)
    print(f"[JOIN] user={username} (raw_room={room_id}) -> status={room.status}, players={list(room.players.keys())}")
    await room.broadcast_state()

    cleaned_up = False

    async def cleanup():
        nonlocal cleaned_up
        if cleaned_up:
            return
        cleaned_up = True

        is_current_socket = room.connections.get(username) is websocket
        if is_current_socket:
            room.remove_connection(username)
            if room.status == "WAITING":
                room.players.pop(username, None)
                if username in room.player_order:
                    room.player_order.remove(username)
                room.score_history.pop(username, None)

        print(f"[LEAVE] user={username} (current_socket={is_current_socket}) -> status={room.status}, remaining_players={list(room.players.keys())}, conns={list(room.connections.keys())}")

        if not room.connections:
            room.cancel_buy_window()
            room.cancel_eval_window()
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

            if action_type == "TOGGLE_READY" and room.status == "WAITING":
                player = room.players.get(username)
                if player:
                    player.is_ready = not player.is_ready
                    all_ready = len(room.players) > 0 and all(p.is_ready for p in room.players.values())

                    if all_ready:
                        player_names = list(room.players.keys())
                        random.shuffle(player_names)
                        room.player_order = player_names
                        room.current_turn_index = 0
                        room.selected_starter = room.player_order[0]

                        room.status = "SPINNING"
                        await room.broadcast_state()

                        await asyncio.sleep(SPIN_DURATION_SECONDS)

                        room.status = "COUNTDOWN"
                        room.countdown = GAME_START_COUNTDOWN_SECONDS
                        await room.broadcast_state()

                        for i in range(GAME_START_COUNTDOWN_SECONDS, 0, -1):
                            await asyncio.sleep(1)
                            if not all(p.is_ready for p in room.players.values()):
                                room.status = "WAITING"
                                room.countdown = 0
                                await room.broadcast_state()
                                break
                            room.countdown = i - 1
                            await room.broadcast_state()
                        else:
                            if room.status == "COUNTDOWN":
                                room.start_game()

                    await room.broadcast_state()

            elif action_type == "START_GAME" and room.status == "WAITING":
                if len(room.players) > 0:
                    room.start_game()
                    await room.broadcast_state()

            elif action_type == "REORDER_HAND":
                if username in room.players:
                    raw_hand = action.get("hand", [])
                    room.players[username].hand = [Card(c.get("value"), c.get("suit")) if isinstance(c, dict) else c for c in raw_hand]
                    await room.broadcast_state()

            elif action_type == "TOGGLE_BUY_INTEREST":
                if room.status == "PLAYING" and room.buy_window_open and username in room.players:
                    player = room.players[username]
                    if player.buys_remaining > 0:
                        if username in room.buy_interested:
                            room.buy_interested.remove(username)
                        else:
                            room.buy_interested.append(username)
                        await room.broadcast_state()

            elif action_type == "DRAW_FROM_DECK":
                if room.status == "PLAYING" and room.player_order[room.current_turn_index] == username:
                    if room.buy_window_open:
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Buy window is open! Wait for it to finish or pick up the discard."
                        })
                        continue

                    player = room.players[username]
                    if not player.has_drawn:
                        if room.draw_single_deck_card(player):
                            player.has_drawn = True
                            await room.broadcast_state()

            elif action_type == "DRAW_FROM_PILE":
                if room.status == "PLAYING" and room.player_order[room.current_turn_index] == username:
                    if room.eval_window_open:
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": "Evaluating hands! Wait for the buy window to open before picking up from the pile."
                        })
                        continue
                    player = room.players[username]
                    if not player.has_drawn:
                        if room.pile:
                            # Free pickup by active player immediately cancels any open buy window
                            room.cancel_buy_window()
                            card = room.pile.pop()
                            player.hand.append(card)
                            player.has_drawn = True
                            await room.broadcast_state()

            elif action_type == "DISCARD":
                card_index = action.get("cardIndex")
                if room.status == "PLAYING" and room.player_order[room.current_turn_index] == username:
                    player = room.players[username]
                    if player.has_drawn:
                        if 0 <= card_index < len(player.hand):
                            discarded = player.hand.pop(card_index)
                            room.pile.append(discarded)
                            player.has_drawn = False

                            if len(player.hand) == 0:
                                if player.laid_down_this_turn:
                                    room.record_table_event(username, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                                room.finish_round(username)
                                await room.broadcast_state()
                                continue

                            room.current_turn_index = (room.current_turn_index + 1) % len(room.player_order)
                            next_player_name = room.player_order[room.current_turn_index]
                            room.players[next_player_name].has_drawn = False
                            room.players[next_player_name].laid_down_this_turn = False
                            room.open_buy_window()
                            await room.broadcast_state()

            elif action_type == "SUBMIT_LAYDOWN":
                if room.status == "PLAYING" and room.player_order[room.current_turn_index] == username:
                    player = room.players[username]
                    contract_payload = action.get("contract", {})
                    required_melds = room.round_contracts.get(room.current_round, [])

                    if not isinstance(contract_payload, dict) or len(contract_payload) != len(required_melds):
                        await websocket.send_json({
                            "type": "ERROR",
                            "message": f"Round {room.current_round} requires {len(required_melds)} meld(s)."
                        })
                        continue

                    # Sort payload keys numerically ("0", "1", ...) so meld slots align cleanly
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
                            c_val = rc.get("value") if isinstance(rc, dict) else getattr(rc, "value", None)
                            c_suit = rc.get("suit") if isinstance(rc, dict) else getattr(rc, "suit", None)
                            matched_idx = None
                            for h_i, hc in enumerate(temp_hand):
                                if hc.value == c_val and hc.suit == c_suit:
                                    matched_idx = h_i
                                    break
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

                        wild_placement = meld_data.get("wild_placement", "high")
                        wild_placements = meld_data.get("wild_placements")
                        sorted_cards = MeldValidator.sort_meld(
                            cards,
                            meld_type,
                            wild_placement=wild_placement,
                            wild_placements=wild_placements
                        )

                        parsed_melds.append({
                            "type": meld_type,
                            "cards": sorted_cards
                        })

                    if is_valid:
                        player.hand = temp_hand
                        player.table = parsed_melds
                        player.has_laid_down = True
                        player.laid_down_this_turn = True

                        if len(player.hand) == 0:
                            if player.laid_down_this_turn:
                                room.record_table_event(username, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                            room.finish_round(username)
                            await room.broadcast_state()
                            continue

                        await room.broadcast_state()
                    else:
                        await websocket.send_json({"type": "ERROR", "message": error_msg})

            elif action_type == "PLAY_ON_TABLE":
                player = room.players.get(username)
                if not player or room.status != "PLAYING":
                    continue

                current_turn_player = (
                    room.player_order[room.current_turn_index]
                    if room.player_order
                    else None
                )
                if current_turn_player != username:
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
                if not target_player or meld_index is None or meld_index < 0 or meld_index >= len(target_player.table):
                    await websocket.send_json({"type": "ERROR", "message": "Invalid target meld selected."})
                    continue

                if not raw_cards:
                    await websocket.send_json({"type": "ERROR", "message": "No cards selected to play."})
                    continue

                cards_to_play = []
                temp_hand = list(player.hand)
                missing_card = False

                for rc in raw_cards:
                    c_val = rc.get("value") if isinstance(rc, dict) else getattr(rc, "value", None)
                    c_suit = rc.get("suit") if isinstance(rc, dict) else getattr(rc, "suit", None)
                    matched_idx = None
                    for i, hc in enumerate(temp_hand):
                        if hc.value == c_val and hc.suit == c_suit:
                            matched_idx = i
                            break
                    if matched_idx is None:
                        missing_card = True
                        break
                    cards_to_play.append(temp_hand.pop(matched_idx))

                if missing_card:
                    await websocket.send_json({"type": "ERROR", "message": "Selected cards are not in your hand."})
                    continue

                target_meld = target_player.table[meld_index]
                meld_type = target_meld["type"]
                combined_cards = list(target_meld["cards"]) + cards_to_play

                is_valid_play = False
                if meld_type == "Set":
                    is_valid_play = MeldValidator.validate_set(combined_cards, allow_wild_majority=True)
                elif meld_type == "Run":
                    is_valid_play = MeldValidator.validate_run(combined_cards, allow_wild_majority=True)

                if not is_valid_play:
                    await websocket.send_json({
                        "type": "ERROR",
                        "message": f"Invalid addition to {target_player_name}'s {meld_type}!"
                    })
                    continue

                reclaimed_wilds = MeldValidator.extract_reclaimed_wilds(
                    existing_cards=target_meld["cards"],
                    played_cards=cards_to_play,
                    meld_type=meld_type
                )

                player.hand = temp_hand

                updated_cards = list(target_meld["cards"]) + cards_to_play
                for w_card in reclaimed_wilds:
                    for i, c in enumerate(updated_cards):
                        if c is w_card:
                            updated_cards.pop(i)
                            break

                if reclaimed_wilds and not MeldValidator.validate_run(updated_cards, allow_wild_majority=True):
                    updated_cards.extend(reclaimed_wilds)
                    reclaimed_wilds = []

                player.hand.extend(reclaimed_wilds)
                target_meld["cards"] = MeldValidator.sort_meld(
                    updated_cards,
                    meld_type,
                    wild_placement=action.get("wild_placement", "high"),
                    wild_placements=action.get("wild_placements")
                )

                if len(player.hand) == 0:
                    if player.laid_down_this_turn:
                        room.record_table_event(username, "DOWN_AND_OUT", duration=ROUND_END_PAUSE_SECONDS)
                    room.finish_round(username)

                await room.broadcast_state()

            elif action_type == "NEXT_ROUND":
                total_rounds = action.get("totalRounds")
                if room.status == "ROUND_END":
                    player = room.players.get(username)
                    if player:
                        player.is_ready = not player.is_ready
                        all_ready = len(room.players) > 0 and all(p.is_ready for p in room.players.values())

                        if all_ready:
                            next_round_num = room.current_round + 1
                            room.status = "ROUND_COUNTDOWN"
                            room.countdown = NEXT_ROUND_COUNTDOWN_SECONDS
                            await room.broadcast_state()

                            for i in range(NEXT_ROUND_COUNTDOWN_SECONDS, 0, -1):
                                await asyncio.sleep(1)
                                if not all(p.is_ready for p in room.players.values()):
                                    room.status = "ROUND_END"
                                    room.countdown = 0
                                    await room.broadcast_state()
                                    break
                                room.countdown = i - 1
                                await room.broadcast_state()
                            else:
                                if room.status == "ROUND_COUNTDOWN":
                                    for p in room.players.values():
                                        p.is_ready = False
                                    room.start_next_round(total_rounds=total_rounds)

                        await room.broadcast_state()

    except WebSocketDisconnect:
        pass
    except Exception as e:
        print(f"[ERROR] user={username}: {e}")
    finally:
        await cleanup()