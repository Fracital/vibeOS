/*
 * NT 5.1 (Windows XP SP1) Microsoft Hearts (mshearts.exe) core game engine
 * and computer AI ported to standalone freestanding wasm32.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/mshearts/:
 *   - card.h:       Card ID encoding (0..51), Suit/Value/Value2, constants
 *                   (EMPTY, FACEUP, FACEDOWN, HILITE, CARDBACK, TWOCLUBS,
 *                   BLACKLADY, CLUBS, DIAMONDS, HEARTS, SPADES, POPSPACING).
 *   - player.h/cpp: modetype, CompareCards, Sort, ResetCardsWon, WinCard,
 *                   EvaluateScore (with moon shot check), ReturnSelectedCards,
 *                   ReceiveSelectedCards.
 *   - computer.h/cpp: _VectorPriority, _SuitPriority, CountBits, ComputeVectors,
 *                   PassCardsInVector, SelectCardsToPass (5-priority passing AI).
 *   - comp2.cpp:    Setup, SafeCard, SelectNonLeadCard, SelectCardToPlay.
 *   - lead.cpp:     SelectLeadCard, NotifyNewRound, NotifyEndHand, CardsAboveLow,
 *                   CardsBelowLow, BestSuitToLose, BestSuitToDump, MidSlot,
 *                   CardsAbove, CardBelow, SureLossSuit.
 *   - human.cpp:    PopCard selection rules and PlayCard move legality checks
 *                   (lead 2 of clubs, hearts broken, follow suit, first blood).
 *   - main.h/cpp, main2.cpp, dlg.h/cpp:
 *                   WINWIDTH/WINHEIGHT, passdir rotation (LEFT/RIGHT/ACROSS/NOPASS),
 *                   Shuffle, HandlePassing, FirstMove, EndHand, DispatchCards,
 *                   moon shot (-26/+26) adjustment, CScoreDlg history and >= 100
 *                   game-over check.
 *
 * Zero imports, no UI stubs, no mocks, plain ASCII only.
 */

#include <stdint.h>

#define HEARTS_EXPORT __attribute__((visibility("default")))

/* ---- card.h constants ---- */

#define EMPTY       (-1)
#define FACEUP      0
#define FACEDOWN    1
#define HILITE      2
#define CARDBACK    54

#define ACE         0
#define QUEEN       11
#define KING        12

#define TWOCLUBS    4
#define BLACKLADY   47

#define CLUBS       0
#define DIAMONDS    1
#define HEARTS      2
#define SPADES      3
#define MAXSUIT     4

#define POPSPACING  20

/* card statetype */
#define CARD_NORMAL   0
#define CARD_SELECTED 1
#define CARD_PLAYED   2
#define CARD_HIDDEN   3

/* ---- player.h constants ---- */

#define HORZSPACING 15
#define VERTSPACING 15
#define IDGE        3
#define MAXCARDSWON 14
#define MAXSLOT     13
#define MAXPLAYER   4
#define MAXHANDS    12

/* modetype */
#define MODE_STARTING       0
#define MODE_SELECTING      1
#define MODE_DONE_SELECTING 2
#define MODE_WAITING        3
#define MODE_ACCEPTING      4
#define MODE_PLAYING        5
#define MODE_SCORING        6

/* ---- main.h constants ---- */

#define WINWIDTH    540
#define WINHEIGHT   480

#define PASS_LEFT   0
#define PASS_RIGHT  1
#define PASS_ACROSS 2
#define PASS_NOPASS 3

/* ---- computer.h bitmask vectors ---- */

#define INDEX_CLUBS    0
#define INDEX_DIAMONDS 1
#define INDEX_HEARTS   2
#define INDEX_SPADES   3

#define VECTOR_ACE   0x0001
#define VECTOR_2     0x0002
#define VECTOR_3     0x0004
#define VECTOR_4     0x0008
#define VECTOR_5     0x0010
#define VECTOR_6     0x0020
#define VECTOR_7     0x0040
#define VECTOR_8     0x0080
#define VECTOR_9     0x0100
#define VECTOR_10    0x0200
#define VECTOR_JACK  0x0400
#define VECTOR_QUEEN 0x0800
#define VECTOR_KING  0x1000

#define LOW_CARDS  (VECTOR_2 | VECTOR_3 | VECTOR_4 | VECTOR_5 | VECTOR_6 | VECTOR_7)
#define HIGH_CARDS (VECTOR_8 | VECTOR_9 | VECTOR_10 | VECTOR_JACK | VECTOR_QUEEN | VECTOR_KING | VECTOR_ACE)
#define QKA_CARDS  (VECTOR_QUEEN | VECTOR_KING | VECTOR_ACE)
#define JQKA_CARDS (VECTOR_JACK | VECTOR_QUEEN | VECTOR_KING | VECTOR_ACE)

/* ---- Move validation error codes (human.cpp PlayCard) ---- */

#define MOVE_OK              0
#define MOVE_ERR_BAD_PLAYER  1
#define MOVE_ERR_WRONG_MODE  2
#define MOVE_ERR_EMPTY_SLOT  3
#define MOVE_ERR_LEAD_2C     4
#define MOVE_ERR_LEAD_HEARTS 5
#define MOVE_ERR_FOLLOW_SUIT 6
#define MOVE_ERR_FIRST_BLOOD 7

/* ---- Data structures ---- */

typedef struct {
    int32_t id;     /* 0 to 51, or EMPTY (-1) */
    int32_t state;  /* CARD_NORMAL / SELECTED / PLAYED / HIDDEN */
} Card;

typedef struct {
    int32_t id;
    int32_t is_human;
    int32_t score;
    int32_t mode;
    Card    cd[MAXSLOT];
    int32_t cardswon[MAXCARDSWON];
    int32_t numcardswon;

    /* computer AI private state (computer.h) */
    int32_t card_vectors[MAXSUIT];
    int32_t available[MAXSUIT][KING + 2];

    int32_t b_first;
    int32_t b_last;
    int32_t card_led_id;
    int32_t n_suit_led;
    int32_t n_value_led;
    int32_t current_val;
    int32_t n_points;

    int32_t s_black_lady;
    int32_t s_high_card[MAXSUIT];
    int32_t n_high_val[MAXSUIT];
    int32_t s_low_card[MAXSUIT];
    int32_t n_low_val[MAXSUIT];
    int32_t s_highest_card;
    int32_t n_highest_val;
    int32_t s_lowest_card;
    int32_t n_lowest_val;
} Player;

typedef struct {
    int32_t playerled;
    int32_t turn;
    int32_t cardplayed[MAXPLAYER]; /* card ID, or EMPTY if not played yet */
    int32_t b_hearts_broken;
    int32_t b_qs_played;
    int32_t b_shooting_risk;
    int32_t n_moon_shooter;
    int32_t b_human_shooter;
} HandInfo;

typedef struct {
    uint32_t rng_state;
    int32_t  game_number;
    int32_t  passdir;
    int32_t  enforce_first_blood;
    int32_t  tricks_left;
    int32_t  trick_winner;
    int32_t  last_moon_shooter;

    HandInfo hand;
    Player   players[MAXPLAYER];

    /* CScoreDlg state */
    int32_t  score_sheet[MAXPLAYER][MAXHANDS + 1];
    int32_t  hands_played;
    int32_t  game_over;
} GameState;

/* ---- Tables from computer.cpp and main2.cpp ---- */

static const int32_t g_vector_priority[13] = {
    VECTOR_ACE,
    VECTOR_KING,
    VECTOR_QUEEN,
    VECTOR_JACK,
    VECTOR_10,
    VECTOR_9,
    VECTOR_8,
    VECTOR_7,
    VECTOR_6,
    VECTOR_5,
    VECTOR_4,
    VECTOR_3,
    VECTOR_2
};

static const int32_t g_suit_priority[4] = {
    INDEX_HEARTS,
    INDEX_SPADES,
    INDEX_DIAMONDS,
    INDEX_CLUBS
};

static const int32_t g_pass_offset[MAXPLAYER] = { 1, 3, 2, 0 };

static GameState g_state;

/* ---- Card helpers (card.h) ---- */

static int32_t card_suit(int32_t id) {
    return id % MAXSUIT;
}

static int32_t card_value(int32_t id) {
    return id / MAXSUIT;
}

static int32_t card_value2(int32_t id) {
    int32_t v = card_value(id);
    return (v == ACE) ? (KING + 1) : v;
}

static int32_t card_to_vector(int32_t id) {
    return 1 << card_value(id);
}

static int32_t card_is_in_hand(const Card *c) {
    return (c->id != EMPTY) && (c->state == CARD_NORMAL || c->state == CARD_SELECTED);
}

static int32_t card_is_valid(const Card *c) {
    return (c->id != EMPTY) && (c->state != CARD_PLAYED) && (c->state != CARD_HIDDEN);
}

static int32_t card_is_heart(int32_t id) {
    return (id != EMPTY) && (card_suit(id) == HEARTS);
}

/* ---- NT 5.1 CRT LCG PRNG ---- */

static void lcg_srand(uint32_t seed) {
    g_state.rng_state = seed;
}

static int32_t lcg_rand(void) {
    g_state.rng_state = g_state.rng_state * 214013u + 2531011u;
    return (int32_t)((g_state.rng_state >> 16) & 0x7FFFu);
}

/* ---- player.cpp CompareCards / Sort ---- */

static int32_t compare_cards(const Card *c1, const Card *c2) {
    int32_t v1 = card_is_in_hand(c1) ? card_value2(c1->id) : EMPTY;
    int32_t v2 = card_is_in_hand(c2) ? card_value2(c2->id) : EMPTY;
    int32_t s1 = card_is_in_hand(c1) ? card_suit(c1->id) : EMPTY;
    int32_t s2 = card_is_in_hand(c2) ? card_suit(c2->id) : EMPTY;

    if (v1 == EMPTY || v2 == EMPTY) {
        if (v1 == v2) {
            return 0;
        }
        return (v1 == EMPTY) ? 1 : -1;
    }

    if (s1 != s2) {
        if (s1 == HEARTS && s2 == SPADES) {
            return 1;
        }
        if (s1 == SPADES && s2 == HEARTS) {
            return -1;
        }
        return s1 - s2;
    }

    return v1 - v2;
}

static void player_sort(Player *p) {
    int32_t i;
    int32_t j;
    for (i = 1; i < MAXSLOT; i++) {
        Card key = p->cd[i];
        j = i - 1;
        while (j >= 0 && compare_cards(&p->cd[j], &key) > 0) {
            p->cd[j + 1] = p->cd[j];
            j--;
        }
        p->cd[j + 1] = key;
    }
}

static void player_reset_cards_won(Player *p) {
    int32_t i;
    for (i = 0; i < MAXCARDSWON; i++) {
        p->cardswon[i] = EMPTY;
    }
    p->numcardswon = 0;
}

static int32_t player_get_slot(const Player *p, int32_t card_id) {
    int32_t s;
    for (s = 0; s < MAXSLOT; s++) {
        if (p->cd[s].id == card_id) {
            return s;
        }
    }
    return EMPTY;
}

static void player_return_selected(const Player *p, int32_t out[3]) {
    int32_t i;
    int32_t j = 0;
    out[0] = EMPTY;
    out[1] = EMPTY;
    out[2] = EMPTY;
    if (p->mode == MODE_STARTING || p->mode == MODE_SELECTING) {
        return;
    }
    for (i = 0; i < MAXSLOT && j < 3; i++) {
        if (p->cd[i].state == CARD_SELECTED) {
            out[j++] = p->cd[i].id;
        }
    }
}

static void player_receive_selected(Player *p, const int32_t in_cards[3]) {
    int32_t i;
    int32_t j = 0;
    for (i = 0; i < MAXSLOT && j < 3; i++) {
        if (p->cd[i].state == CARD_SELECTED) {
            p->cd[i].id = in_cards[j++];
            p->cd[i].state = CARD_NORMAL;
        }
    }
    p->mode = p->is_human ? MODE_ACCEPTING : MODE_WAITING;
}

static int32_t player_evaluate_score(Player *p, int32_t *moon_shot) {
    int32_t i;
    for (i = 0; i < MAXCARDSWON; i++) {
        if (p->cardswon[i] == BLACKLADY) {
            p->score += 13;
        } else if (p->cardswon[i] != EMPTY) {
            p->score += 1;
        }
    }
    *moon_shot = (p->cardswon[MAXCARDSWON - 1] != EMPTY) ? 1 : 0;
    return p->score;
}

/* ---- computer.cpp helpers ---- */

static int32_t count_bits(int32_t x) {
    x = ((x >> 1) & 0x5555) + (x & 0x5555);
    x = ((x >> 2) & 0x3333) + (x & 0x3333);
    x = ((x >> 4) & 0x0f0f) + (x & 0x0f0f);
    x = ((x >> 8) & 0x00ff) + (x & 0x00ff);
    return x;
}

static void computer_compute_vectors(Player *p) {
    int32_t i;
    for (i = 0; i < MAXSUIT; i++) {
        p->card_vectors[i] = 0;
    }
    for (i = 0; i < MAXSLOT; i++) {
        if (card_is_in_hand(&p->cd[i])) {
            int32_t id = p->cd[i].id;
            p->card_vectors[card_suit(id)] |= card_to_vector(id);
        }
    }
}

static void computer_pass_cards_in_vector(Player *p, int32_t vec, int32_t suit, int32_t *pc_passed) {
    int32_t m;
    int32_t i;
    if (vec == 0 || *pc_passed >= 3) {
        return;
    }
    for (m = 0; m < 13 && *pc_passed < 3; m++) {
        int32_t tmp = vec & g_vector_priority[m];
        if (tmp == 0) {
            continue;
        }
        for (i = 0; i < MAXSLOT; i++) {
            int32_t id = p->cd[i].id;
            if (!card_is_in_hand(&p->cd[i])) {
                continue;
            }
            if (card_suit(id) != suit) {
                continue;
            }
            if ((tmp & card_to_vector(id)) == 0) {
                continue;
            }
            p->cd[i].state = CARD_SELECTED;
            vec &= ~card_to_vector(id);
            p->card_vectors[suit] &= ~card_to_vector(id);
            (*pc_passed)++;
            break;
        }
        if (vec == 0) {
            break;
        }
    }
}

static void computer_select_cards_to_pass(Player *p) {
    int32_t c_passed = 0;
    int32_t i;

    computer_compute_vectors(p);

    /* Priority 1: Queen, King, Ace of Spades */
    computer_pass_cards_in_vector(p, p->card_vectors[INDEX_SPADES] & QKA_CARDS, INDEX_SPADES, &c_passed);

    /* Priority 2: Jack, Queen, King, Ace of Hearts */
    computer_pass_cards_in_vector(p, p->card_vectors[INDEX_HEARTS] & JQKA_CARDS, INDEX_HEARTS, &c_passed);

    /* Priority 3: High cards not accompanied by two or more low cards */
    for (i = 0; i < MAXSUIT && c_passed < 3; i++) {
        int32_t suit = g_suit_priority[i];
        if (suit == INDEX_SPADES) {
            continue;
        }
        if (count_bits(p->card_vectors[suit] & LOW_CARDS) < 2) {
            computer_pass_cards_in_vector(p, p->card_vectors[suit] & HIGH_CARDS, suit, &c_passed);
        }
    }

    /* Priority 4: Short-suit opportunity */
    for (i = 0; i < MAXSUIT && c_passed < 3; i++) {
        int32_t suit = g_suit_priority[i];
        if (count_bits(p->card_vectors[suit]) <= (3 - c_passed)) {
            computer_pass_cards_in_vector(p, p->card_vectors[suit], suit, &c_passed);
        }
    }

    /* Priority 5: Remaining cards by suit priority */
    for (i = 0; i < MAXSUIT && c_passed < 3; i++) {
        int32_t suit = g_suit_priority[i];
        computer_pass_cards_in_vector(p, p->card_vectors[suit], suit, &c_passed);
    }

    p->mode = MODE_DONE_SELECTING;
}

/* ---- lead.cpp helpers ---- */

static void computer_notify_new_round(Player *p) {
    int32_t suit;
    int32_t i;
    int32_t s;
    for (suit = 0; suit < MAXSUIT; suit++) {
        for (i = 0; i < KING + 2; i++) {
            p->available[suit][i] = 1;
        }
    }
    for (s = 0; s < MAXSLOT; s++) {
        if (p->cd[s].id != EMPTY) {
            p->available[card_suit(p->cd[s].id)][card_value2(p->cd[s].id)] = 0;
        }
    }
}

static void computer_notify_end_hand(Player *p, const HandInfo *h) {
    int32_t i;
    for (i = 0; i < MAXPLAYER; i++) {
        int32_t cid = h->cardplayed[i];
        if (cid != EMPTY) {
            p->available[card_suit(cid)][card_value2(cid)] = 0;
        }
    }
}

static int32_t computer_cards_above_low(const Player *p, int32_t suit) {
    int32_t count = 0;
    int32_t i;
    for (i = p->n_low_val[suit] + 1; i < KING + 2; i++) {
        if (p->available[suit][i]) {
            count++;
        }
    }
    return count;
}

static int32_t computer_cards_below_low(const Player *p, int32_t suit) {
    int32_t count = 0;
    int32_t i;
    for (i = ACE + 1; i < p->n_low_val[suit]; i++) {
        if (p->available[suit][i]) {
            count++;
        }
    }
    return count;
}

static int32_t computer_cards_above(const Player *p, int32_t slot) {
    int32_t id = p->cd[slot].id;
    int32_t suit = card_suit(id);
    int32_t count = 0;
    int32_t i;
    for (i = card_value2(id) + 1; i < KING + 2; i++) {
        if (p->available[suit][i]) {
            count++;
        }
    }
    return count;
}

static int32_t computer_card_below(const Player *p, int32_t slot) {
    int32_t s_below = EMPTY;
    int32_t suit = card_suit(p->cd[slot].id);
    int32_t value = card_value2(p->cd[slot].id);
    int32_t best = -1;
    int32_t s;
    for (s = 0; s < MAXSLOT; s++) {
        if (card_is_valid(&p->cd[s]) && card_suit(p->cd[s].id) == suit) {
            int32_t v = card_value2(p->cd[s].id);
            if (v < value && v > best) {
                best = v;
                s_below = s;
            }
        }
    }
    return s_below;
}

static int32_t computer_best_suit_to_lose(const Player *p, int32_t include_hearts) {
    int32_t best = -1;
    int32_t best_suit = EMPTY;
    int32_t suit;
    for (suit = 0; suit < MAXSUIT; suit++) {
        if (p->s_low_card[suit] != EMPTY && (suit != HEARTS || include_hearts)) {
            int32_t count = computer_cards_above_low(p, suit);
            if (count == best) {
                if (best_suit != EMPTY && p->n_low_val[suit] < p->n_low_val[best_suit]) {
                    best_suit = suit;
                    best = count;
                }
            } else if (count > best) {
                best_suit = suit;
                best = count;
            }
        }
    }
    return (best_suit == EMPTY) ? HEARTS : best_suit;
}

static int32_t computer_best_suit_to_dump(const Player *p, int32_t include_hearts) {
    int32_t best = -1;
    int32_t best_suit = EMPTY;
    int32_t suit;
    for (suit = 0; suit < MAXSUIT; suit++) {
        if (p->s_low_card[suit] != EMPTY && (suit != HEARTS || include_hearts)) {
            int32_t count = computer_cards_below_low(p, suit);
            if (count == best) {
                if (best_suit != EMPTY && p->n_low_val[suit] > p->n_low_val[best_suit]) {
                    best_suit = suit;
                    best = count;
                }
            } else if (count > best) {
                best_suit = suit;
                best = count;
            }
        }
    }
    return (best_suit == EMPTY) ? HEARTS : best_suit;
}

static int32_t computer_mid_slot(const Player *p, int32_t suit) {
    int32_t mid_slot = p->s_low_card[suit];
    int32_t max_tricks = computer_cards_above(p, mid_slot);
    int32_t tricks = max_tricks;
    int32_t s;
    for (s = 0; s < MAXSLOT; s++) {
        if (card_is_valid(&p->cd[s]) && card_suit(p->cd[s].id) == suit && s != p->s_low_card[suit]) {
            int32_t above = computer_cards_above(p, s);
            if (above < tricks && above > (max_tricks / 2)) {
                mid_slot = s;
                tricks = above;
            }
        }
    }
    return mid_slot;
}

static int32_t computer_sure_loss_suit(const Player *p, int32_t include_hearts) {
    int32_t suit;
    for (suit = MAXSUIT - 1; suit >= 0; suit--) {
        if (p->s_low_card[suit] != EMPTY && (suit != HEARTS || include_hearts)) {
            if (computer_cards_above_low(p, suit) > 0 && computer_cards_below_low(p, suit) == 0) {
                return suit;
            }
        }
    }
    return EMPTY;
}

/* ---- comp2.cpp Setup / SafeCard / SelectLeadCard / SelectNonLeadCard ---- */

static void computer_setup(Player *p, const HandInfo *h) {
    int32_t suit;
    int32_t i;
    int32_t s;

    p->card_led_id = h->cardplayed[h->playerled];
    if (p->card_led_id != EMPTY) {
        p->n_suit_led = card_suit(p->card_led_id);
        p->n_value_led = card_value2(p->card_led_id);
    } else {
        p->n_suit_led = EMPTY;
        p->n_value_led = EMPTY;
    }

    p->n_points = 0;

    for (suit = 0; suit < MAXSUIT; suit++) {
        p->s_high_card[suit] = EMPTY;
        p->s_low_card[suit] = EMPTY;
        p->n_high_val[suit] = ACE - 1;
        p->n_low_val[suit] = KING + 2;
    }
    p->s_highest_card = EMPTY;
    p->s_lowest_card = EMPTY;
    p->n_highest_val = ACE - 1;
    p->n_lowest_val = KING + 2;

    p->current_val = p->n_value_led;
    for (i = 0; i < MAXPLAYER; i++) {
        int32_t cid = h->cardplayed[i];
        if (cid != EMPTY) {
            if (card_suit(cid) == HEARTS) {
                p->n_points += 1;
            }
            if (cid == BLACKLADY) {
                p->n_points += 13;
            }
            if (card_suit(cid) == p->n_suit_led) {
                int32_t v = card_value2(cid);
                if (v > p->current_val) {
                    p->current_val = v;
                }
            }
        }
    }

    p->b_first = (h->playerled == p->id) ? 1 : 0;
    p->b_last = (((h->playerled + (MAXPLAYER - 1)) % MAXPLAYER) == p->id) ? 1 : 0;
    p->s_black_lady = EMPTY;

    for (s = 0; s < MAXSLOT; s++) {
        if (card_is_valid(&p->cd[s])) {
            int32_t cid = p->cd[s].id;
            int32_t csuit = card_suit(cid);
            int32_t v = card_value2(cid);

            if (cid == BLACKLADY) {
                p->s_black_lady = s;
            }
            if (v < p->n_low_val[csuit]) {
                p->n_low_val[csuit] = v;
                p->s_low_card[csuit] = s;
            }
            if (v < p->n_lowest_val) {
                p->n_lowest_val = v;
                p->s_lowest_card = s;
            }
            if (v > p->n_high_val[csuit]) {
                p->n_high_val[csuit] = v;
                p->s_high_card[csuit] = s;
            }
            if (v > p->n_highest_val) {
                p->n_highest_val = v;
                p->s_highest_card = s;
            }
        }
    }
}

static int32_t computer_safe_card(const Player *p) {
    int32_t s_safe = EMPTY;
    int32_t n_safe_val = -1;
    int32_t s;

    if (p->s_black_lady != EMPTY && p->n_suit_led == SPADES && p->current_val == (KING + 1)) {
        return p->s_black_lady;
    }

    for (s = 0; s < MAXSLOT; s++) {
        if (card_is_valid(&p->cd[s]) && card_suit(p->cd[s].id) == p->n_suit_led) {
            int32_t v = card_value2(p->cd[s].id);
            if (v < p->current_val && v > n_safe_val) {
                s_safe = s;
                n_safe_val = v;
            }
        }
    }
    return s_safe;
}

static int32_t computer_select_lead_card(const Player *p, const HandInfo *h) {
    int32_t s_2c = EMPTY;
    int32_t tricks_left = 0;
    int32_t s;
    int32_t suit;

    for (s = 0; s < MAXSLOT; s++) {
        if (card_is_valid(&p->cd[s])) {
            tricks_left++;
            if (p->cd[s].id == TWOCLUBS) {
                s_2c = s;
            }
        }
    }
    if (s_2c != EMPTY) {
        return s_2c;
    }

    if (!h->b_qs_played) {
        if (p->s_low_card[SPADES] != EMPTY && p->n_high_val[SPADES] < QUEEN) {
            return p->s_low_card[SPADES];
        }
    }

    suit = computer_sure_loss_suit(p, h->b_hearts_broken);
    if (suit == EMPTY) {
        suit = computer_best_suit_to_lose(p, h->b_hearts_broken);
    }

    if (tricks_left > 8 && suit != HEARTS && h->b_qs_played) {
        return computer_mid_slot(p, suit);
    }
    return p->s_low_card[suit];
}

static int32_t computer_select_non_lead_card(const Player *p, const HandInfo *h) {
    int32_t b_first_trick = (p->card_led_id == TWOCLUBS) ? 1 : 0;
    int32_t mvsuit;

    if (p->s_high_card[p->n_suit_led] != EMPTY) {
        if (p->s_high_card[p->n_suit_led] == p->s_low_card[p->n_suit_led]) {
            return p->s_high_card[p->n_suit_led];
        }
        if (b_first_trick) {
            return p->s_high_card[p->n_suit_led];
        }
        if (p->b_last && p->n_low_val[p->n_suit_led] > p->current_val) {
            if (p->s_high_card[p->n_suit_led] != p->s_black_lady) {
                return p->s_high_card[p->n_suit_led];
            }
            return p->s_low_card[p->n_suit_led];
        }
        if (p->b_last && p->n_high_val[p->n_suit_led] > p->current_val) {
            if (p->n_lowest_val < 7) {
                if (p->n_points == 0 && p->s_high_card[p->n_suit_led] != p->s_black_lady) {
                    return p->s_high_card[p->n_suit_led];
                }
                if (!h->b_qs_played && p->n_suit_led == SPADES && p->n_points < 4) {
                    if (p->n_high_val[SPADES] > QUEEN) {
                        return p->s_high_card[SPADES];
                    }
                }
            }
        }
        {
            int32_t safe = computer_safe_card(p);
            if (safe != EMPTY) {
                if (h->b_shooting_risk && h->b_human_shooter && h->n_moon_shooter != p->id) {
                    int32_t s2 = computer_card_below(p, safe);
                    if (s2 != EMPTY) {
                        safe = s2;
                    }
                }
                return safe;
            }
        }
        if (p->s_low_card[p->n_suit_led] != p->s_black_lady) {
            return p->s_low_card[p->n_suit_led];
        }
        return p->s_high_card[p->n_suit_led];
    }

    if (!b_first_trick || !g_state.enforce_first_blood) {
        if (p->s_black_lady != EMPTY) {
            return p->s_black_lady;
        }
    }

    if (!h->b_qs_played && p->n_high_val[SPADES] > QUEEN) {
        return p->s_high_card[SPADES];
    }

    mvsuit = computer_best_suit_to_dump(p, !b_first_trick);

    if (b_first_trick && g_state.enforce_first_blood && mvsuit == SPADES) {
        int32_t s = p->s_high_card[mvsuit];
        if (s != EMPTY && p->cd[s].id == BLACKLADY) {
            if (p->s_high_card[DIAMONDS] != EMPTY) {
                mvsuit = DIAMONDS;
            } else if (p->s_low_card[SPADES] != p->s_high_card[SPADES]) {
                return p->s_low_card[SPADES];
            } else {
                mvsuit = HEARTS;
            }
        }
    }

    if (p->s_high_card[mvsuit] == EMPTY) {
        int32_t s;
        for (s = 0; s < MAXSLOT; s++) {
            if (card_is_valid(&p->cd[s])) {
                return s;
            }
        }
    }

    if (h->b_shooting_risk && h->b_human_shooter && h->n_moon_shooter != p->id &&
        p->s_high_card[mvsuit] != p->s_low_card[mvsuit]) {
        int32_t s = p->s_high_card[mvsuit];
        int32_t s2 = computer_card_below(p, s);
        if (s2 != EMPTY) {
            s = s2;
        }
        return s;
    }

    return p->s_high_card[mvsuit];
}

/* ---- Referee / round flow (main.cpp, main2.cpp) ---- */

static void reset_hand_info(int32_t player_number) {
    int32_t i;
    g_state.hand.playerled = player_number;
    g_state.hand.turn = player_number;
    for (i = 0; i < MAXPLAYER; i++) {
        g_state.hand.cardplayed[i] = EMPTY;
    }
}

static void first_move(void) {
    int32_t pos;
    int32_t s;
    for (pos = 0; pos < MAXPLAYER; pos++) {
        g_state.players[pos].mode = MODE_WAITING;
        player_reset_cards_won(&g_state.players[pos]);
    }
    for (pos = 0; pos < MAXPLAYER; pos++) {
        for (s = 0; s < MAXSLOT; s++) {
            if (g_state.players[pos].cd[s].id == TWOCLUBS) {
                reset_hand_info(pos);
                g_state.hand.b_hearts_broken = 0;
                g_state.hand.b_qs_played = 0;
                g_state.hand.b_shooting_risk = 1;
                g_state.hand.n_moon_shooter = EMPTY;
                g_state.hand.b_human_shooter = 0;
                g_state.players[pos].mode = MODE_PLAYING;
                return;
            }
        }
    }
}

static void shuffle_deal(void) {
    int32_t temp[52];
    int32_t n_left = 52;
    int32_t i;

    for (i = 0; i < 52; i++) {
        temp[i] = i;
    }
    for (i = 0; i < 52; i++) {
        int32_t j = lcg_rand() % n_left;
        int32_t id = i / MAXSLOT;
        int32_t slot = i % MAXSLOT;
        g_state.players[id].cd[slot].id = temp[j];
        g_state.players[id].cd[slot].state = CARD_NORMAL;
        temp[j] = temp[--n_left];
    }

    for (i = 0; i < MAXPLAYER; i++) {
        if (g_state.passdir != PASS_NOPASS) {
            if (g_state.players[i].is_human) {
                g_state.players[i].mode = MODE_SELECTING;
            } else {
                computer_select_cards_to_pass(&g_state.players[i]);
            }
        } else {
            g_state.players[i].mode = MODE_DONE_SELECTING;
            computer_notify_new_round(&g_state.players[i]);
        }
    }

    player_sort(&g_state.players[0]);
    g_state.tricks_left = MAXSLOT;
    g_state.trick_winner = EMPTY;
    g_state.last_moon_shooter = EMPTY;

    if (g_state.passdir == PASS_NOPASS) {
        g_state.passdir = PASS_LEFT;
        first_move();
    }
}

static int32_t record_scores_and_check_gameover(const int32_t scores[MAXPLAYER]) {
    int32_t p;
    int32_t worst = 0;
    if (g_state.hands_played == MAXHANDS) {
        int32_t h;
        for (h = 1; h < MAXHANDS; h++) {
            for (p = 0; p < MAXPLAYER; p++) {
                g_state.score_sheet[p][h - 1] = g_state.score_sheet[p][h];
            }
        }
        g_state.hands_played--;
    }
    for (p = 0; p < MAXPLAYER; p++) {
        g_state.score_sheet[p][g_state.hands_played] = scores[p];
        if (scores[p] > worst) {
            worst = scores[p];
        }
    }
    g_state.hands_played++;
    g_state.game_over = (worst >= 100) ? 1 : 0;
    return g_state.game_over;
}

static void end_trick_and_dispatch(void) {
    int32_t playerled = g_state.hand.playerled;
    int32_t cardled = g_state.hand.cardplayed[playerled];
    int32_t suitled = card_suit(cardled);
    int32_t best_val = card_value2(cardled);
    int32_t winner = playerled;
    int32_t i;
    int32_t b_points = 0;

    for (i = 0; i < MAXPLAYER; i++) {
        computer_notify_end_hand(&g_state.players[i], &g_state.hand);
    }

    for (i = playerled; i < playerled + MAXPLAYER; i++) {
        int32_t j = i % MAXPLAYER;
        int32_t c = g_state.hand.cardplayed[j];
        if (card_suit(c) == suitled) {
            int32_t v = card_value2(c);
            if (v > best_val) {
                best_val = v;
                winner = j;
            }
        }
    }
    g_state.trick_winner = winner;

    if (g_state.hand.b_shooting_risk) {
        for (i = 0; i < MAXPLAYER; i++) {
            int32_t c = g_state.hand.cardplayed[i];
            if (card_is_heart(c) || c == BLACKLADY) {
                b_points = 1;
            }
        }
        if (b_points) {
            if (g_state.hand.n_moon_shooter == EMPTY) {
                g_state.hand.n_moon_shooter = winner;
                g_state.hand.b_human_shooter = g_state.players[winner].is_human;
            } else if (g_state.hand.n_moon_shooter != winner) {
                g_state.hand.b_shooting_risk = 0;
            }
        }
    }

    for (i = 0; i < MAXPLAYER; i++) {
        int32_t c = g_state.hand.cardplayed[i];
        if (card_is_heart(c) || c == BLACKLADY) {
            Player *pw = &g_state.players[winner];
            if (pw->numcardswon < MAXCARDSWON) {
                pw->cardswon[pw->numcardswon++] = c;
            }
        }
    }

    reset_hand_info(winner);
    g_state.tricks_left--;

    if (g_state.tricks_left > 0) {
        g_state.players[winner].mode = MODE_PLAYING;
        return;
    }

    /* End of round scoring */
    {
        int32_t scores[MAXPLAYER];
        int32_t n_moon_shot = EMPTY;
        for (i = 0; i < MAXPLAYER; i++) {
            int32_t b_moon = 0;
            scores[i] = player_evaluate_score(&g_state.players[i], &b_moon);
            if (b_moon) {
                n_moon_shot = i;
            }
            g_state.players[i].mode = MODE_SCORING;
        }
        if (n_moon_shot != EMPTY) {
            for (i = 0; i < MAXPLAYER; i++) {
                if (i == n_moon_shot) {
                    scores[i] -= 26;
                } else {
                    scores[i] += 26;
                }
                g_state.players[i].score = scores[i];
            }
        }
        g_state.last_moon_shooter = n_moon_shot;
        record_scores_and_check_gameover(scores);
    }
}

static int32_t validate_move(const Player *p, int32_t slot) {
    int32_t cid;
    int32_t cardled;
    int32_t i;

    if (slot < 0 || slot >= MAXSLOT || !card_is_valid(&p->cd[slot])) {
        return MOVE_ERR_EMPTY_SLOT;
    }

    cid = p->cd[slot].id;
    cardled = g_state.hand.cardplayed[g_state.hand.playerled];

    if (g_state.hand.playerled == p->id) {
        if (cid != TWOCLUBS) {
            for (i = 0; i < MAXSLOT; i++) {
                if (i != slot && card_is_valid(&p->cd[i]) && p->cd[i].id == TWOCLUBS) {
                    return MOVE_ERR_LEAD_2C;
                }
            }
        }
        if (card_suit(cid) == HEARTS && !g_state.hand.b_hearts_broken) {
            for (i = 0; i < MAXSLOT; i++) {
                if (card_is_valid(&p->cd[i]) && card_suit(p->cd[i].id) != HEARTS) {
                    return MOVE_ERR_LEAD_HEARTS;
                }
            }
        }
    } else if (cardled != EMPTY && card_suit(cid) != card_suit(cardled)) {
        for (i = 0; i < MAXSLOT; i++) {
            if (card_is_valid(&p->cd[i]) && card_suit(p->cd[i].id) == card_suit(cardled)) {
                return MOVE_ERR_FOLLOW_SUIT;
            }
        }
        if (cardled == TWOCLUBS && g_state.enforce_first_blood) {
            int32_t b_point_card = (card_suit(cid) == HEARTS || cid == BLACKLADY) ? 1 : 0;
            int32_t b_others = 0;
            for (i = 0; i < MAXSLOT; i++) {
                if (card_is_valid(&p->cd[i]) && card_suit(p->cd[i].id) != HEARTS && p->cd[i].id != BLACKLADY) {
                    b_others = 1;
                }
            }
            if (b_point_card && b_others) {
                return MOVE_ERR_FIRST_BLOOD;
            }
        }
    }

    return MOVE_OK;
}

static void commit_play(Player *p, int32_t slot) {
    int32_t cid = p->cd[slot].id;
    p->mode = MODE_WAITING;
    p->cd[slot].state = CARD_PLAYED;
    g_state.hand.cardplayed[p->id] = cid;

    if (!g_state.hand.b_hearts_broken && card_suit(cid) == HEARTS) {
        g_state.hand.b_hearts_broken = 1;
    }
    if (cid == BLACKLADY) {
        g_state.hand.b_qs_played = 1;
    }

    g_state.hand.turn = (g_state.hand.turn + 1) % MAXPLAYER;
    if (g_state.hand.turn == g_state.hand.playerled) {
        end_trick_and_dispatch();
    } else {
        g_state.players[g_state.hand.turn].mode = MODE_PLAYING;
    }
}

/* ---- Exported API ---- */

HEARTS_EXPORT int32_t mshearts_card_suit(int32_t id) {
    return (id < 0 || id >= 52) ? EMPTY : card_suit(id);
}

HEARTS_EXPORT int32_t mshearts_card_value(int32_t id) {
    return (id < 0 || id >= 52) ? EMPTY : card_value(id);
}

HEARTS_EXPORT int32_t mshearts_card_value2(int32_t id) {
    return (id < 0 || id >= 52) ? EMPTY : card_value2(id);
}

HEARTS_EXPORT int32_t mshearts_get_constant(int32_t which) {
    switch (which) {
        case 0: return WINWIDTH;
        case 1: return WINHEIGHT;
        case 2: return TWOCLUBS;
        case 3: return BLACKLADY;
        case 4: return HORZSPACING;
        case 5: return VERTSPACING;
        case 6: return POPSPACING;
        case 7: return MAXPLAYER;
        case 8: return MAXSLOT;
        case 9: return MAXHANDS;
        default: return EMPTY;
    }
}

HEARTS_EXPORT void mshearts_new_game(int32_t game_number, int32_t human_count, int32_t enforce_first_blood) {
    int32_t i;
    int32_t p;

    g_state.game_number = game_number;
    g_state.passdir = PASS_LEFT;
    g_state.enforce_first_blood = enforce_first_blood ? 1 : 0;
    g_state.hands_played = 0;
    g_state.game_over = 0;
    g_state.trick_winner = EMPTY;
    g_state.last_moon_shooter = EMPTY;

    if (human_count < 0) {
        human_count = 0;
    }
    if (human_count > MAXPLAYER) {
        human_count = MAXPLAYER;
    }

    for (p = 0; p < MAXPLAYER; p++) {
        g_state.players[p].id = p;
        g_state.players[p].is_human = (p < human_count) ? 1 : 0;
        g_state.players[p].score = 0;
        g_state.players[p].mode = MODE_STARTING;
        player_reset_cards_won(&g_state.players[p]);
        for (i = 0; i < MAXHANDS + 1; i++) {
            g_state.score_sheet[p][i] = 0;
        }
    }

    reset_hand_info(EMPTY);
    lcg_srand((uint32_t)game_number);
    shuffle_deal();
}

HEARTS_EXPORT int32_t mshearts_next_round(void) {
    if (g_state.game_over) {
        return 0;
    }
    shuffle_deal();
    return 1;
}

HEARTS_EXPORT int32_t mshearts_toggle_pass_card(int32_t player_id, int32_t slot) {
    Player *p;
    int32_t count = 0;
    int32_t i;

    if (player_id < 0 || player_id >= MAXPLAYER || slot < 0 || slot >= MAXSLOT) {
        return -1;
    }
    p = &g_state.players[player_id];
    if (p->mode != MODE_SELECTING || !card_is_in_hand(&p->cd[slot])) {
        return -1;
    }
    for (i = 0; i < MAXSLOT; i++) {
        if (p->cd[i].state == CARD_SELECTED) {
            count++;
        }
    }
    if (p->cd[slot].state == CARD_SELECTED) {
        p->cd[slot].state = CARD_NORMAL;
        return count - 1;
    }
    if (count >= 3) {
        return 3;
    }
    p->cd[slot].state = CARD_SELECTED;
    return count + 1;
}

HEARTS_EXPORT int32_t mshearts_confirm_pass(int32_t player_id) {
    Player *p;
    int32_t count = 0;
    int32_t i;
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return 0;
    }
    p = &g_state.players[player_id];
    if (p->mode != MODE_SELECTING) {
        return 0;
    }
    for (i = 0; i < MAXSLOT; i++) {
        if (p->cd[i].state == CARD_SELECTED) {
            count++;
        }
    }
    if (count != 3) {
        return 0;
    }
    p->mode = MODE_DONE_SELECTING;
    return 1;
}

HEARTS_EXPORT int32_t mshearts_handle_passing(void) {
    int32_t pos;
    int32_t passto[MAXPLAYER];
    int32_t temp[MAXPLAYER][3];

    if (g_state.passdir == PASS_NOPASS) {
        return 0;
    }
    for (pos = 0; pos < MAXPLAYER; pos++) {
        if (g_state.players[pos].mode != MODE_DONE_SELECTING) {
            return 0;
        }
    }
    for (pos = 0; pos < MAXPLAYER; pos++) {
        passto[pos] = (pos + g_pass_offset[g_state.passdir]) % MAXPLAYER;
        player_return_selected(&g_state.players[pos], temp[pos]);
    }
    for (pos = 0; pos < MAXPLAYER; pos++) {
        player_receive_selected(&g_state.players[passto[pos]], temp[pos]);
    }
    for (pos = 0; pos < MAXPLAYER; pos++) {
        player_sort(&g_state.players[pos]);
        computer_notify_new_round(&g_state.players[pos]);
    }
    g_state.tricks_left = MAXSLOT;
    g_state.passdir++;
    if (g_state.passdir > PASS_NOPASS) {
        g_state.passdir = PASS_LEFT;
    }
    return 1;
}

HEARTS_EXPORT void mshearts_accept_pass(void) {
    int32_t pos;
    int32_t s;
    for (pos = 0; pos < MAXPLAYER; pos++) {
        for (s = 0; s < MAXSLOT; s++) {
            if (g_state.players[pos].cd[s].state == CARD_SELECTED) {
                g_state.players[pos].cd[s].state = CARD_NORMAL;
            }
        }
    }
    first_move();
}

HEARTS_EXPORT int32_t mshearts_validate_play(int32_t player_id, int32_t slot) {
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return MOVE_ERR_BAD_PLAYER;
    }
    if (g_state.hand.turn != player_id || g_state.players[player_id].mode != MODE_PLAYING) {
        return MOVE_ERR_WRONG_MODE;
    }
    return validate_move(&g_state.players[player_id], slot);
}

HEARTS_EXPORT int32_t mshearts_play_card(int32_t player_id, int32_t slot) {
    int32_t rc = mshearts_validate_play(player_id, slot);
    if (rc != MOVE_OK) {
        return rc;
    }
    commit_play(&g_state.players[player_id], slot);
    return MOVE_OK;
}

HEARTS_EXPORT int32_t mshearts_ai_play_turn(void) {
    int32_t turn = g_state.hand.turn;
    Player *p;
    int32_t slot;
    int32_t cid;

    if (turn < 0 || turn >= MAXPLAYER) {
        return EMPTY;
    }
    p = &g_state.players[turn];
    if (p->mode != MODE_PLAYING) {
        return EMPTY;
    }
    computer_setup(p, &g_state.hand);
    if (p->b_first) {
        slot = computer_select_lead_card(p, &g_state.hand);
    } else {
        slot = computer_select_non_lead_card(p, &g_state.hand);
    }
    if (slot < 0 || slot >= MAXSLOT || !card_is_valid(&p->cd[slot])) {
        return EMPTY;
    }
    cid = p->cd[slot].id;
    commit_play(p, slot);
    return cid;
}

HEARTS_EXPORT int32_t mshearts_get_card_id(int32_t player_id, int32_t slot) {
    if (player_id < 0 || player_id >= MAXPLAYER || slot < 0 || slot >= MAXSLOT) {
        return EMPTY;
    }
    return g_state.players[player_id].cd[slot].id;
}

HEARTS_EXPORT int32_t mshearts_get_card_state(int32_t player_id, int32_t slot) {
    if (player_id < 0 || player_id >= MAXPLAYER || slot < 0 || slot >= MAXSLOT) {
        return CARD_HIDDEN;
    }
    return g_state.players[player_id].cd[slot].state;
}

HEARTS_EXPORT int32_t mshearts_find_card_slot(int32_t player_id, int32_t card_id) {
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return EMPTY;
    }
    return player_get_slot(&g_state.players[player_id], card_id);
}

HEARTS_EXPORT int32_t mshearts_get_player_mode(int32_t player_id) {
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return EMPTY;
    }
    return g_state.players[player_id].mode;
}

HEARTS_EXPORT int32_t mshearts_get_player_score(int32_t player_id) {
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return 0;
    }
    return g_state.players[player_id].score;
}

HEARTS_EXPORT int32_t mshearts_get_cards_won_count(int32_t player_id) {
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return 0;
    }
    return g_state.players[player_id].numcardswon;
}

HEARTS_EXPORT int32_t mshearts_get_turn(void) {
    return g_state.hand.turn;
}

HEARTS_EXPORT int32_t mshearts_get_player_led(void) {
    return g_state.hand.playerled;
}

HEARTS_EXPORT int32_t mshearts_get_card_played(int32_t player_id) {
    if (player_id < 0 || player_id >= MAXPLAYER) {
        return EMPTY;
    }
    return g_state.hand.cardplayed[player_id];
}

HEARTS_EXPORT int32_t mshearts_get_passdir(void) {
    return g_state.passdir;
}

HEARTS_EXPORT int32_t mshearts_get_tricks_left(void) {
    return g_state.tricks_left;
}

HEARTS_EXPORT int32_t mshearts_get_trick_winner(void) {
    return g_state.trick_winner;
}

HEARTS_EXPORT int32_t mshearts_is_hearts_broken(void) {
    return g_state.hand.b_hearts_broken;
}

HEARTS_EXPORT int32_t mshearts_is_qs_played(void) {
    return g_state.hand.b_qs_played;
}

HEARTS_EXPORT int32_t mshearts_is_game_over(void) {
    return g_state.game_over;
}

HEARTS_EXPORT int32_t mshearts_get_hands_played(void) {
    return g_state.hands_played;
}

HEARTS_EXPORT int32_t mshearts_get_last_moon_shooter(void) {
    return g_state.last_moon_shooter;
}

HEARTS_EXPORT int32_t mshearts_get_sheet_score(int32_t player_id, int32_t hand_index) {
    if (player_id < 0 || player_id >= MAXPLAYER || hand_index < 0 || hand_index >= g_state.hands_played) {
        return 0;
    }
    return g_state.score_sheet[player_id][hand_index];
}

HEARTS_EXPORT int32_t mshearts_get_place(int32_t player_id) {
    int32_t place = 0;
    int32_t i;
    int32_t target;
    if (player_id < 0 || player_id >= MAXPLAYER || g_state.hands_played == 0) {
        return 0;
    }
    target = g_state.score_sheet[player_id][g_state.hands_played - 1];
    for (i = 0; i < MAXPLAYER; i++) {
        if (i != player_id && g_state.score_sheet[i][g_state.hands_played - 1] < target) {
            place++;
        }
    }
    return place;
}

HEARTS_EXPORT int32_t mshearts_count_bits(int32_t x) {
    return count_bits(x);
}

HEARTS_EXPORT int32_t mshearts_get_mem_size(void) {
    return (int32_t)sizeof(g_state);
}
