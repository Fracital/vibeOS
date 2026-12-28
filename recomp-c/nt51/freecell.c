/*
 * NT 5.1 (Windows XP SP1) FreeCell (freecell.exe) core engine port to
 * standalone wasm32-freestanding.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/ep/freecell/:
 *   - freecell.h:  EMPTY, IDGHOST, MAXPOS, MAXCOL, MAXMOVELIST, TOPROW,
 *                  SUIT/VALUE/COLOUR macros, card/home/homesuit/movelist
 *                  state, MOVE struct, game constants
 *   - freecons.h:  dialog/menu/string IDs
 *   - display.c:   CalcOffsets, ShuffleDeck (Microsoft CRT rand LCG + deals
 *                  -1 and -2), Card2Point, Point2Card
 *   - game.c:      SetFromLoc, ProcessMoveRequest, ProcessDoubleClick,
 *                  IsValidMove, Cleanup, Useless
 *   - game2.c:     MaxTransfer, MaxTransfer2, NumberToTransfer, FitsUnder,
 *                  IsGameLost, FindLastPos, UpdateLossCount, Undo
 *   - transfer.c:  Transfer, MoveCol, MultiMove, QueueTransfer, MoveCards
 *   - dialog.c:    CalcPercentage
 *
 * Freestanding C module with zero host imports and static game state.
 * Plain ASCII only.
 */

#include <stdint.h>

#define FC_EXPORT __attribute__((visibility("default")))

/* ---- freecell.h constants ---- */

#define FC_EMPTY        0xFFFFFFFFu
#define FC_IDGHOST      52u

#define FC_MAXPOS       21u
#define FC_MAXCOL       9u      /* column 0 is top row (4 free + 4 home) */
#define FC_MAXMOVELIST  150u
#define FC_TOPROW       0u

#define FC_BLACK        0u
#define FC_RED          1u

#define FC_ACE          0u
#define FC_DEUCE        1u

#define FC_CLUB         0u
#define FC_DIAMOND      1u
#define FC_HEART        2u
#define FC_SPADE        3u

#define FC_FROM         0u
#define FC_TO           1u

#define FC_MAXGAMENUM   1000000
#define FC_CANCELGAME   (FC_MAXGAMENUM + 1)

#define FC_LOST         0u
#define FC_WON          1u

#define FC_CHEAT_NONE   0u
#define FC_CHEAT_LOSE   1u
#define FC_CHEAT_WIN    2u

#define FC_SUIT(c)      ((c) % 4u)
#define FC_VALUE(c)     ((c) / 4u)
#define FC_COLOUR(c)    ((FC_SUIT(c) == FC_DIAMOND || FC_SUIT(c) == FC_HEART) ? FC_RED : FC_BLACK)

/* Default XP cards.dll dimensions */
#define FC_DEF_DXCRD    71u
#define FC_DEF_DYCRD    96u
#define FC_ICONWIDTH    32u
#define FC_ICONHEIGHT   32u

typedef uint32_t FC_CARD;

typedef struct {
    uint32_t fcol;
    uint32_t fpos;
    uint32_t tcol;
    uint32_t tpos;
} FC_MOVE;

/* ---- Global state (mirrors freecell.h and display.c) ---- */

static FC_CARD  g_card[FC_MAXCOL][FC_MAXPOS];
static FC_CARD  g_shadow[FC_MAXCOL][FC_MAXPOS];
static FC_CARD  g_home[4];
static FC_CARD  g_homesuit[4];

static FC_MOVE  g_movelist[FC_MAXMOVELIST];
static uint32_t g_moveindex;
static uint32_t g_cUndo;

static uint32_t g_wCardCount;
static uint32_t g_wFromCol;
static uint32_t g_wFromPos;
static uint32_t g_wMouseMode;

static int32_t  g_gamenumber;
static int32_t  g_oldgamenumber;
static uint32_t g_bWonState;
static uint32_t g_bLostState;
static uint32_t g_bGameInProgress;
static uint32_t g_bCheating;
static uint32_t g_bDblClick;
static uint32_t g_bMessages;
static uint32_t g_cMoves;
static uint32_t g_cFlashes;
static uint32_t g_lastError;

/* Session and lifetime statistics */
static uint32_t g_cWins;
static uint32_t g_cLosses;
static uint32_t g_cGames;
static uint32_t g_cTotalWins;
static uint32_t g_cTotalLosses;
static uint32_t g_cBestWinStreak;
static uint32_t g_cBestLossStreak;
static uint32_t g_cStreak;
static uint32_t g_wSType;

/* Layout state from display.c */
static uint32_t g_dxCrd = FC_DEF_DXCRD;
static uint32_t g_dyCrd = FC_DEF_DYCRD;
static uint32_t g_wOffset[FC_MAXCOL];
static uint32_t g_wIconOffset;
static uint32_t g_wVSpace;
static uint32_t g_dyTops;

/* CRT LCG state for published FreeCell deal numbers */
static uint32_t g_holdrand = 1u;

/* ---- Internal helpers (no libc imports) ---- */

static void copy_cards(FC_CARD dst[FC_MAXCOL][FC_MAXPOS],
                       const FC_CARD src[FC_MAXCOL][FC_MAXPOS]) {
    uint32_t col, pos;
    for (col = 0; col < FC_MAXCOL; col++) {
        for (pos = 0; pos < FC_MAXPOS; pos++) {
            dst[col][pos] = src[col][pos];
        }
    }
}

static void clear_cards(void) {
    uint32_t col, pos;
    for (col = 0; col < FC_MAXCOL; col++) {
        for (pos = 0; pos < FC_MAXPOS; pos++) {
            g_card[col][pos] = FC_EMPTY;
        }
    }
}

static void reset_homes(void) {
    uint32_t i;
    for (i = 0; i < 4u; i++) {
        g_home[i] = FC_EMPTY;
        g_homesuit[i] = FC_EMPTY;
    }
}

/* MSVC CRT srand/rand LCG used by NT 5.1 freecell.exe */
FC_EXPORT void fc_srand(uint32_t seed) {
    g_holdrand = seed;
}

FC_EXPORT uint32_t fc_rand(void) {
    g_holdrand = g_holdrand * 214013u + 2531011u;
    return (g_holdrand >> 16) & 0x7FFFu;
}

/* ---- Card encoding macros as exports ---- */

FC_EXPORT uint32_t fc_suit(uint32_t card) {
    return (card == FC_EMPTY) ? FC_EMPTY : FC_SUIT(card);
}

FC_EXPORT uint32_t fc_value(uint32_t card) {
    return (card == FC_EMPTY) ? FC_EMPTY : FC_VALUE(card);
}

FC_EXPORT uint32_t fc_colour(uint32_t card) {
    return (card == FC_EMPTY) ? FC_EMPTY : FC_COLOUR(card);
}

/* ---- Layout from display.c ---- */

FC_EXPORT void fc_calc_offsets(uint32_t client_w, uint32_t dx_crd, uint32_t dy_crd, uint32_t ega_mode) {
    uint32_t i;
    uint32_t leftedge;
    uint32_t step;

    if (dx_crd > 0u) g_dxCrd = dx_crd;
    if (dy_crd > 0u) g_dyCrd = dy_crd;

    if (client_w >= 4u * g_dxCrd) {
        g_wOffset[FC_TOPROW] = client_w - (4u * g_dxCrd);
    } else {
        g_wOffset[FC_TOPROW] = 0u;
    }

    if (client_w >= (FC_MAXCOL - 1u) * g_dxCrd) {
        leftedge = (client_w - ((FC_MAXCOL - 1u) * g_dxCrd)) / FC_MAXCOL;
    } else {
        leftedge = 0u;
    }

    step = (client_w >= leftedge) ? (client_w - leftedge) : 0u;
    for (i = 1u; i < FC_MAXCOL; i++) {
        g_wOffset[i] = leftedge + (((i - 1u) * step) / (FC_MAXCOL - 1u));
    }

    g_wIconOffset = (client_w >= FC_ICONWIDTH) ? ((client_w - FC_ICONWIDTH) / 2u) : 0u;
    g_wVSpace = ega_mode ? 4u : 10u;
    g_dyTops = (g_dyCrd * 9u) / 46u;
    if (ega_mode) {
        g_dyTops = (g_dyTops * 4u) / 5u;
    }
    if (g_dyTops == 0u) {
        g_dyTops = 1u;
    }
}

FC_EXPORT uint32_t fc_get_col_offset(uint32_t col) {
    return (col < FC_MAXCOL) ? g_wOffset[col] : 0u;
}

FC_EXPORT uint32_t fc_get_dy_tops(void) {
    return g_dyTops;
}

FC_EXPORT uint32_t fc_card2point(uint32_t col, uint32_t pos) {
    uint32_t x, y;
    if (col >= FC_MAXCOL || pos > FC_MAXPOS) {
        return 0xFFFFFFFFu;
    }
    if (col == FC_TOPROW) {
        y = 0u;
        x = pos * g_dxCrd;
        if (pos > 3u) {
            x += g_wOffset[FC_TOPROW] - (4u * g_dxCrd);
        }
    } else {
        x = g_wOffset[col];
        y = g_dyCrd + g_wVSpace + (pos * g_dyTops);
    }
    return ((y & 0xFFFFu) << 16) | (x & 0xFFFFu);
}

/* Returns (1 << 31) | (col << 16) | pos if hit, or 0 if miss (or empty col encoded). */
FC_EXPORT uint32_t fc_point2card(uint32_t x, uint32_t y) {
    uint32_t col, pos, col_step;

    if (y < g_dyCrd) {
        if (x < 4u * g_dxCrd) {
            col = FC_TOPROW;
            pos = x / g_dxCrd;
            return 0x80000000u | (col << 16) | (pos & 0xFFFFu);
        }
        if (x < g_wOffset[FC_TOPROW]) {
            return 0u;
        }
        x -= g_wOffset[FC_TOPROW];
        if (x < 4u * g_dxCrd) {
            col = FC_TOPROW;
            pos = (x / g_dxCrd) + 4u;
            return 0x80000000u | (col << 16) | (pos & 0xFFFFu);
        }
        return 0u;
    }

    if (y < g_dyCrd + g_wVSpace) {
        return 0u;
    }
    if (x < g_wOffset[1]) {
        return 0u;
    }

    col_step = g_wOffset[2] - g_wOffset[1];
    if (col_step == 0u) {
        return 0u;
    }
    col = ((x - g_wOffset[1]) / col_step) + 1u;
    if (col >= FC_MAXCOL) {
        return 0u;
    }
    if (x > g_wOffset[col] + g_dxCrd) {
        return 0u;
    }

    y -= (g_dyCrd + g_wVSpace);
    pos = y / g_dyTops;
    if (pos >= FC_MAXPOS) {
        pos = FC_MAXPOS - 1u;
    }

    if (g_card[col][0] == FC_EMPTY) {
        return (col << 16);
    }

    if (pos < FC_MAXPOS - 1u && g_card[col][pos + 1u] != FC_EMPTY) {
        return 0x80000000u | (col << 16) | (pos & 0xFFFFu);
    }

    while (pos > 0u && g_card[col][pos] == FC_EMPTY) {
        pos--;
    }

    if (y > (pos * g_dyTops) + g_dyCrd) {
        return 0u;
    }
    return 0x80000000u | (col << 16) | (pos & 0xFFFFu);
}

/* ---- Core rules from game2.c ---- */

FC_EXPORT uint32_t fc_find_last_pos(uint32_t col) {
    uint32_t pos = 0u;

    /* Guard >= FC_MAXCOL (NT 5.1 checked col > 9 against MAXCOL=9). */
    if (col >= FC_MAXCOL) {
        return FC_EMPTY;
    }

    while (pos < FC_MAXPOS && g_card[col][pos] != FC_EMPTY) {
        pos++;
    }
    if (pos == 0u) {
        return FC_EMPTY;
    }
    return pos - 1u;
}

FC_EXPORT uint32_t fc_fits_under(uint32_t fcard, uint32_t tcard) {
    if (fcard == FC_EMPTY || tcard == FC_EMPTY) {
        return 0u;
    }
    if (((int32_t)FC_VALUE(tcard) - (int32_t)FC_VALUE(fcard)) != 1) {
        return 0u;
    }
    if (FC_COLOUR(fcard) == FC_COLOUR(tcard)) {
        return 0u;
    }
    return 1u;
}

FC_EXPORT uint32_t fc_max_transfer2(uint32_t freecells, uint32_t freecols) {
    if (freecols == 0u) {
        return freecells + 1u;
    }
    return freecells + 1u + fc_max_transfer2(freecells, freecols - 1u);
}

FC_EXPORT uint32_t fc_max_transfer(void) {
    uint32_t freecells = 0u;
    uint32_t freecols = 0u;
    uint32_t col, pos;

    for (pos = 0u; pos < 4u; pos++) {
        if (g_card[FC_TOPROW][pos] == FC_EMPTY) {
            freecells++;
        }
    }
    for (col = 1u; col < FC_MAXCOL; col++) {
        if (g_card[col][0] == FC_EMPTY) {
            freecols++;
        }
    }
    return fc_max_transfer2(freecells, freecols);
}

FC_EXPORT uint32_t fc_number_to_transfer(uint32_t fcol, uint32_t tcol) {
    uint32_t fpos, tpos;
    FC_CARD tcard;
    uint32_t number = 0u;

    if (fcol == 0u || fcol >= FC_MAXCOL || tcol == 0u || tcol >= FC_MAXCOL) {
        return 0u;
    }
    if (g_card[fcol][0] == FC_EMPTY) {
        return 0u;
    }
    if (fcol == tcol) {
        return 1u;
    }

    fpos = fc_find_last_pos(fcol);

    if (g_card[tcol][0] == FC_EMPTY) {
        while (fpos > 0u) {
            if (!fc_fits_under(g_card[fcol][fpos], g_card[fcol][fpos - 1u])) {
                break;
            }
            fpos--;
            number++;
        }
        return number + 1u;
    } else {
        tpos = fc_find_last_pos(tcol);
        tcard = g_card[tcol][tpos];
        for (;;) {
            number++;
            if (fc_fits_under(g_card[fcol][fpos], tcard)) {
                return number;
            }
            if (fpos == 0u) {
                return 0u;
            }
            if (!fc_fits_under(g_card[fcol][fpos], g_card[fcol][fpos - 1u])) {
                return 0u;
            }
            fpos--;
        }
    }
}

/* ---- Cleanup / Useless from game.c ---- */

FC_EXPORT uint32_t fc_useless(uint32_t c) {
    uint32_t limit;

    if (c == FC_EMPTY) {
        return 0u;
    }
    if (g_bCheating == FC_CHEAT_WIN) {
        return 1u;
    }
    if (FC_VALUE(c) == FC_ACE) {
        return 1u;
    }
    if (FC_VALUE(c) == FC_DEUCE) {
        return (g_home[FC_SUIT(c)] == FC_ACE) ? 1u : 0u;
    }

    limit = FC_VALUE(c) - 1u;
    if (g_home[FC_SUIT(c)] != limit) {
        return 0u;
    }

    if (FC_COLOUR(c) == FC_RED) {
        if (g_home[FC_CLUB] == FC_EMPTY || g_home[FC_SPADE] == FC_EMPTY) {
            return 0u;
        }
        return (g_home[FC_CLUB] >= limit && g_home[FC_SPADE] >= limit) ? 1u : 0u;
    } else {
        if (g_home[FC_DIAMOND] == FC_EMPTY || g_home[FC_HEART] == FC_EMPTY) {
            return 0u;
        }
        return (g_home[FC_DIAMOND] >= limit && g_home[FC_HEART] >= limit) ? 1u : 0u;
    }
}

static void queue_transfer(uint32_t fcol, uint32_t fpos, uint32_t tcol, uint32_t tpos) {
    FC_CARD c;
    FC_MOVE move;

    if (g_moveindex >= FC_MAXMOVELIST || fcol >= FC_MAXCOL || tcol >= FC_MAXCOL ||
        fpos >= FC_MAXPOS || tpos >= FC_MAXPOS) {
        return;
    }

    move.fcol = fcol;
    move.fpos = fpos;
    move.tcol = tcol;
    move.tpos = tpos;
    g_movelist[g_moveindex++] = move;

    if (fcol == FC_TOPROW) {
        if (fpos > 3u || g_card[FC_TOPROW][fpos] == FC_EMPTY ||
            g_card[FC_TOPROW][fpos] == FC_IDGHOST) {
            return;
        }
    } else {
        fpos = fc_find_last_pos(fcol);
        if (fpos == FC_EMPTY) {
            return;
        }
        if (fcol == tcol) {
            return;
        }
    }

    if (tcol == FC_TOPROW) {
        if (tpos > 3u) {
            c = g_card[fcol][fpos];
            g_home[FC_SUIT(c)] = FC_VALUE(c);
        }
    } else {
        tpos = fc_find_last_pos(tcol);
        tpos = (tpos == FC_EMPTY) ? 0u : (tpos + 1u);
    }

    c = g_card[fcol][fpos];
    g_card[fcol][fpos] = FC_EMPTY;
    g_card[tcol][tpos] = c;

    if (FC_VALUE(c) == FC_ACE && tcol == FC_TOPROW && tpos > 3u) {
        g_homesuit[FC_SUIT(c)] = tpos;
    }
}

static void cleanup_cards(void) {
    uint32_t col, pos, i;
    FC_CARD c;
    uint32_t bMore = 1u;

    while (bMore) {
        bMore = 0u;

        for (pos = 0u; pos < 4u; pos++) {
            c = g_card[FC_TOPROW][pos];
            if (fc_useless(c)) {
                bMore = 1u;
                if (g_homesuit[FC_SUIT(c)] == FC_EMPTY) {
                    i = 4u;
                    while (i < 8u && g_card[FC_TOPROW][i] != FC_EMPTY) {
                        i++;
                    }
                    g_homesuit[FC_SUIT(c)] = i;
                }
                queue_transfer(FC_TOPROW, pos, FC_TOPROW, g_homesuit[FC_SUIT(c)]);
            }
        }

        for (col = 1u; col < FC_MAXCOL; col++) {
            pos = fc_find_last_pos(col);
            if (pos != FC_EMPTY) {
                c = g_card[col][pos];
                if (fc_useless(c)) {
                    bMore = 1u;
                    if (g_homesuit[FC_SUIT(c)] == FC_EMPTY) {
                        i = 4u;
                        while (i < 8u && g_card[FC_TOPROW][i] != FC_EMPTY) {
                            i++;
                        }
                        g_homesuit[FC_SUIT(c)] = i;
                    }
                    queue_transfer(col, pos, FC_TOPROW, g_homesuit[FC_SUIT(c)]);
                }
            }
        }
    }
}

static void move_col(uint32_t fcol, uint32_t tcol) {
    uint32_t freecells = 0u;
    uint32_t free[4];
    uint32_t trans;
    int32_t i;

    for (i = 0; i < 4; i++) {
        if (g_card[FC_TOPROW][i] == FC_EMPTY) {
            free[freecells++] = (uint32_t)i;
        }
    }

    if (fcol == FC_TOPROW || tcol == FC_TOPROW) {
        trans = 1u;
    } else {
        trans = fc_number_to_transfer(fcol, tcol);
    }

    if (trans > freecells + 1u) {
        trans = freecells + 1u;
    }
    if (trans == 0u) {
        return;
    }

    trans--;
    for (i = 0; i < (int32_t)trans; i++) {
        queue_transfer(fcol, 0u, FC_TOPROW, free[i]);
    }
    queue_transfer(fcol, 0u, tcol, 0u);
    for (i = (int32_t)trans - 1; i >= 0; i--) {
        queue_transfer(FC_TOPROW, free[i], tcol, 0u);
    }
}

static void multi_move(uint32_t fcol, uint32_t tcol) {
    uint32_t freecol[FC_MAXCOL];
    uint32_t freecells = 0u;
    uint32_t trans, col, pos;
    int32_t i;

    for (pos = 0u; pos < 4u; pos++) {
        if (g_card[FC_TOPROW][pos] == FC_EMPTY) {
            freecells++;
        }
    }

    trans = fc_number_to_transfer(fcol, tcol);
    if (trans > freecells + 1u) {
        i = 0;
        for (col = 1u; col < FC_MAXCOL; col++) {
            if (g_card[col][0] == FC_EMPTY) {
                freecol[i++] = col;
            }
        }
        i = 0;
        while (trans > freecells + 1u && i < (int32_t)FC_MAXCOL) {
            move_col(fcol, freecol[i]);
            trans -= (freecells + 1u);
            i++;
        }
        move_col(fcol, tcol);
        for (i--; i >= 0; i--) {
            move_col(freecol[i], tcol);
        }
    } else {
        move_col(fcol, tcol);
    }
}

static void transfer_card(uint32_t fcol, uint32_t fpos, uint32_t tcol, uint32_t tpos) {
    FC_CARD c;

    if (fcol >= FC_MAXCOL || tcol >= FC_MAXCOL || fpos >= FC_MAXPOS || tpos >= FC_MAXPOS) {
        return;
    }

    if (fcol == FC_TOPROW) {
        if (fpos > 3u || g_card[FC_TOPROW][fpos] == FC_EMPTY ||
            g_card[FC_TOPROW][fpos] == FC_IDGHOST) {
            return;
        }
    } else {
        fpos = fc_find_last_pos(fcol);
        if (fpos == FC_EMPTY) {
            return;
        }
        if (fcol == tcol) {
            return;
        }
    }

    if (tcol == FC_TOPROW) {
        if (tpos > 3u) {
            if (g_wCardCount > 0u) {
                g_wCardCount--;
            }
            c = g_card[fcol][fpos];
            g_home[FC_SUIT(c)] = FC_VALUE(c);
        }
    } else {
        tpos = fc_find_last_pos(tcol);
        tpos = (tpos == FC_EMPTY) ? 0u : (tpos + 1u);
    }

    c = g_card[fcol][fpos];
    g_card[fcol][fpos] = FC_EMPTY;
    g_card[tcol][tpos] = c;

    if (FC_VALUE(c) == FC_ACE && tcol == FC_TOPROW && tpos > 3u) {
        g_homesuit[FC_SUIT(c)] = tpos;
    }
}

/* ---- Stats from dialog.c and game2.c ---- */

FC_EXPORT uint32_t fc_calc_percentage(uint32_t wins, uint32_t losses) {
    uint32_t pct = 0u;
    uint32_t denom = wins + losses;

    if (denom != 0u) {
        pct = (((wins * 200u) + denom) / (2u * denom));
    }
    if (pct >= 100u && losses != 0u) {
        pct = 99u;
    }
    return pct;
}

static void record_win(void) {
    g_bGameInProgress = 0u;
    g_bCheating = FC_CHEAT_NONE;

    if (g_gamenumber > 0 && g_gamenumber != g_oldgamenumber) {
        g_cTotalWins++;
        g_cWins++;
        g_cGames++;
        if (g_wSType == FC_LOST) {
            g_wSType = FC_WON;
            g_cStreak = 1u;
        } else {
            g_cStreak++;
        }
        if (g_cBestWinStreak < g_cStreak) {
            g_cBestWinStreak = g_cStreak;
        }
    }
    g_bWonState = 1u;
    g_oldgamenumber = g_gamenumber;
    g_gamenumber = 0;
}

static void record_loss(void) {
    g_bGameInProgress = 0u;
    g_bCheating = FC_CHEAT_NONE;

    if (g_gamenumber > 0 && g_gamenumber != g_oldgamenumber) {
        g_cTotalLosses++;
        g_cLosses++;
        g_cGames++;
        if (g_wSType == FC_WON) {
            g_wSType = FC_LOST;
            g_cStreak = 1u;
        } else {
            g_cStreak++;
        }
        if (g_cBestLossStreak < g_cStreak) {
            g_cBestLossStreak = g_cStreak;
        }
    }
    g_bLostState = 1u;
    g_oldgamenumber = g_gamenumber;
    g_gamenumber = 0;
}

/* Returns: 0 = moves remain (>1), 1 = game lost (0 moves), 2 = 1 move left (flash). */
FC_EXPORT uint32_t fc_check_game_lost(void) {
    uint32_t col, pos, fcol, tcol;
    FC_CARD lastcard[FC_MAXCOL];
    FC_CARD c;
    uint32_t moves = 0u;

    if (g_bCheating == FC_CHEAT_LOSE) {
        g_cUndo = 0u;
        record_loss();
        return 1u;
    }

    for (pos = 0u; pos < 4u; pos++) {
        if (g_card[FC_TOPROW][pos] == FC_EMPTY) {
            return 0u;
        }
    }
    for (col = 1u; col < FC_MAXCOL; col++) {
        if (g_card[col][0] == FC_EMPTY) {
            return 0u;
        }
    }

    for (col = 1u; col < FC_MAXCOL; col++) {
        lastcard[col] = g_card[col][fc_find_last_pos(col)];
        c = lastcard[col];
        if (FC_VALUE(c) == FC_ACE) {
            moves++;
        } else if (g_home[FC_SUIT(c)] == (FC_VALUE(c) - 1u)) {
            moves++;
        }
    }

    for (pos = 0u; pos < 4u; pos++) {
        c = g_card[FC_TOPROW][pos];
        if (FC_VALUE(c) == FC_ACE) {
            moves++;
        } else if (g_home[FC_SUIT(c)] == (FC_VALUE(c) - 1u)) {
            moves++;
        }
    }

    for (pos = 0u; pos < 4u; pos++) {
        for (col = 1u; col < FC_MAXCOL; col++) {
            if (fc_fits_under(g_card[FC_TOPROW][pos], lastcard[col])) {
                moves++;
            }
        }
    }

    for (fcol = 1u; fcol < FC_MAXCOL; fcol++) {
        for (tcol = 1u; tcol < FC_MAXCOL; tcol++) {
            if (tcol != fcol && fc_fits_under(lastcard[fcol], lastcard[tcol])) {
                moves++;
            }
        }
    }

    if (moves > 0u) {
        if (moves == 1u) {
            g_cFlashes = 4u;
            return 2u;
        }
        return 0u;
    }

    g_cUndo = 0u;
    record_loss();
    return 1u;
}

static uint32_t commit_moves(void) {
    uint32_t i;
    uint32_t count = g_moveindex;
    FC_CARD saved_home[4];
    FC_CARD saved_homesuit[4];

    if (count == 0u) {
        return 0u;
    }

    /* Restore card[][] and home state from before speculative queuing. */
    copy_cards(g_card, g_shadow);
    for (i = 0u; i < 4u; i++) {
        saved_home[i] = FC_EMPTY;
        saved_homesuit[i] = FC_EMPTY;
    }
    for (i = 4u; i < 8u; i++) {
        FC_CARD c = g_card[FC_TOPROW][i];
        if (c != FC_EMPTY) {
            saved_home[FC_SUIT(c)] = FC_VALUE(c);
            saved_homesuit[FC_SUIT(c)] = i;
        }
    }
    for (i = 0u; i < 4u; i++) {
        g_home[i] = saved_home[i];
        g_homesuit[i] = saved_homesuit[i];
    }

    for (i = 0u; i < count; i++) {
        transfer_card(g_movelist[i].fcol, g_movelist[i].fpos,
                      g_movelist[i].tcol, g_movelist[i].tpos);
    }

    if (count > 1u || g_movelist[0].fcol != g_movelist[0].tcol) {
        g_cUndo = count;
        g_cMoves++;
    } else {
        g_cUndo = 0u;
    }

    g_moveindex = 0u;

    if (g_wCardCount == 0u) {
        g_cUndo = 0u;
        record_win();
    } else {
        fc_check_game_lost();
    }
    return count;
}

/* ---- Shuffle / NewGame from display.c ---- */

FC_EXPORT int32_t fc_shuffle_deck(int32_t seed) {
    uint32_t i, j;
    uint32_t col, pos;
    uint32_t wLeft = 52u;
    FC_CARD deck[52];

    if (seed < -2 || seed > FC_MAXGAMENUM || seed == 0) {
        return 0;
    }

    g_gamenumber = seed;
    clear_cards();
    reset_homes();
    g_moveindex = 0u;
    g_cUndo = 0u;
    g_wCardCount = 52u;
    g_wFromCol = FC_EMPTY;
    g_wFromPos = FC_EMPTY;
    g_wMouseMode = FC_FROM;
    g_bWonState = 0u;
    g_bLostState = 0u;
    g_bGameInProgress = 1u;
    g_bCheating = FC_CHEAT_NONE;
    g_cMoves = 0u;
    g_cFlashes = 0u;
    g_lastError = 0u;

    for (i = 0u; i < 52u; i++) {
        deck[i] = i;
    }

    if (seed == -1) {
        i = 0u;
        for (pos = 0u; pos < 7u; pos++) {
            for (col = 1u; col < 5u; col++) {
                g_card[col][pos] = i++;
            }
            i += 4u;
        }
        for (pos = 0u; pos < 6u; pos++) {
            i -= 12u;
            for (col = 5u; col < 9u; col++) {
                g_card[col][pos] = i++;
            }
        }
    } else if (seed == -2) {
        i = 3u;
        for (col = 1u; col < 5u; col++) {
            g_card[col][0] = i--;
        }
        i = 51u;
        for (pos = 1u; pos < 7u; pos++) {
            for (col = 1u; col < 5u; col++) {
                g_card[col][pos] = i--;
            }
        }
        for (pos = 0u; pos < 6u; pos++) {
            for (col = 5u; col < 9u; col++) {
                g_card[col][pos] = i--;
            }
        }
    } else {
        fc_srand((uint32_t)seed);
        for (i = 0u; i < 52u; i++) {
            j = fc_rand() % wLeft;
            wLeft--;
            g_card[(i % 8u) + 1u][i / 8u] = deck[j];
            deck[j] = deck[wLeft];
        }
    }

    fc_calc_offsets(640u, FC_DEF_DXCRD, FC_DEF_DYCRD, 0u);
    return g_gamenumber;
}

FC_EXPORT int32_t fc_new_game(int32_t seed) {
    return fc_shuffle_deck(seed);
}

FC_EXPORT void fc_init(void) {
    clear_cards();
    reset_homes();
    g_moveindex = 0u;
    g_cUndo = 0u;
    g_wCardCount = 52u;
    g_wFromCol = FC_EMPTY;
    g_wFromPos = FC_EMPTY;
    g_wMouseMode = FC_FROM;
    g_gamenumber = 0;
    g_oldgamenumber = 0;
    g_bWonState = 0u;
    g_bLostState = 0u;
    g_bGameInProgress = 0u;
    g_bCheating = FC_CHEAT_NONE;
    g_bDblClick = 1u;
    g_bMessages = 0u;
    g_cMoves = 0u;
    g_cFlashes = 0u;
    g_lastError = 0u;
    g_cWins = 0u;
    g_cLosses = 0u;
    g_cGames = 0u;
    g_cTotalWins = 0u;
    g_cTotalLosses = 0u;
    g_cBestWinStreak = 0u;
    g_cBestLossStreak = 0u;
    g_cStreak = 0u;
    g_wSType = FC_WON;
    fc_calc_offsets(640u, FC_DEF_DXCRD, FC_DEF_DYCRD, 0u);
}

/* ---- Move validation and execution from game.c ---- */

FC_EXPORT uint32_t fc_is_valid_move(uint32_t fcol, uint32_t fpos, uint32_t tcol, uint32_t tpos) {
    FC_CARD fcard, tcard;
    uint32_t trans;

    if (fcol >= FC_MAXCOL || tcol >= FC_MAXCOL || fpos >= FC_MAXPOS || tpos >= FC_MAXPOS) {
        return 0u;
    }
    if (fcol == FC_TOPROW && fpos > 3u) {
        return 0u;
    }
    if (fcol == FC_TOPROW && tcol == FC_TOPROW && fpos == tpos) {
        return 1u;
    }
    if (fcol != FC_TOPROW && fcol == tcol) {
        return 1u;
    }

    fcard = g_card[fcol][fpos];
    if (fcard == FC_EMPTY) {
        return 0u;
    }
    tcard = g_card[tcol][tpos];

    if (fcol != FC_TOPROW && tcol != FC_TOPROW && g_card[tcol][0] == FC_EMPTY) {
        trans = fc_number_to_transfer(fcol, tcol);
        return (trans > 0u) ? 1u : 0u;
    }

    if (tcol == FC_TOPROW) {
        if (tpos < 4u) {
            return (tcard == FC_EMPTY) ? 1u : 0u;
        }
        if (FC_VALUE(fcard) == FC_ACE && tcard == FC_EMPTY) {
            return 1u;
        }
        if (tcard != FC_EMPTY && FC_SUIT(fcard) == FC_SUIT(tcard) &&
            FC_VALUE(fcard) == (FC_VALUE(tcard) + 1u)) {
            return 1u;
        }
        return 0u;
    }

    if (g_card[tcol][0] == FC_EMPTY) {
        return 1u;
    }
    return fc_fits_under(fcard, tcard);
}

FC_EXPORT uint32_t fc_select_from(uint32_t col, uint32_t pos) {
    g_wFromCol = FC_EMPTY;
    g_wFromPos = FC_EMPTY;
    g_cUndo = 0u;

    if (col >= FC_MAXCOL) {
        return 0u;
    }
    if (col == FC_TOPROW) {
        if (pos > 3u || g_card[FC_TOPROW][pos] == FC_EMPTY) {
            return 0u;
        }
    } else {
        pos = fc_find_last_pos(col);
        if (pos == FC_EMPTY) {
            return 0u;
        }
    }

    g_wFromCol = col;
    g_wFromPos = pos;
    g_wMouseMode = FC_TO;
    return 1u;
}

/*
 * Executes a move from currently selected card to (tcol, tpos).
 * move_col_choice: 1 = move full legal column to empty col, 0 = single card.
 * Returns number of atomic card transfers executed (0 if illegal/rejected).
 */
FC_EXPORT uint32_t fc_move_to(uint32_t tcol, uint32_t tpos, uint32_t move_col_choice) {
    uint32_t trans, maxtrans;

    if (g_wFromCol == FC_EMPTY || tcol >= FC_MAXCOL) {
        g_lastError = 1u;
        return 0u;
    }

    copy_cards(g_shadow, g_card);
    g_moveindex = 0u;
    g_lastError = 0u;

    if (tcol == FC_TOPROW) {
        if (tpos > 7u) {
            tcol = g_wFromCol;
            tpos = g_wFromPos;
        }
    } else {
        tpos = fc_find_last_pos(tcol);
        if (tpos == FC_EMPTY) {
            tpos = 0u;
        }
    }

    if (g_wFromCol != FC_TOPROW && tcol != FC_TOPROW && g_card[tcol][0] != FC_EMPTY) {
        trans = fc_number_to_transfer(g_wFromCol, tcol);
        if (trans > 0u) {
            maxtrans = fc_max_transfer();
            if (trans <= maxtrans) {
                multi_move(g_wFromCol, tcol);
            } else {
                g_lastError = 2u; /* IDS_TOOFEWFREE */
                return 0u;
            }
        } else {
            g_lastError = 1u; /* IDS_ILLEGAL */
            return 0u;
        }
    } else {
        if (fc_is_valid_move(g_wFromCol, g_wFromPos, tcol, tpos)) {
            if (move_col_choice && g_wFromCol != FC_TOPROW && tcol != FC_TOPROW &&
                g_card[tcol][0] == FC_EMPTY) {
                move_col(g_wFromCol, tcol);
            } else {
                queue_transfer(g_wFromCol, g_wFromPos, tcol, tpos);
            }
        } else {
            g_lastError = 1u; /* IDS_ILLEGAL */
            return 0u;
        }
    }

    cleanup_cards();
    g_wMouseMode = FC_FROM;
    g_wFromCol = FC_EMPTY;
    g_wFromPos = FC_EMPTY;
    return commit_moves();
}

FC_EXPORT uint32_t fc_move(uint32_t fcol, uint32_t tcol, uint32_t fpos, uint32_t tpos, uint32_t move_col_choice) {
    if (!fc_select_from(fcol, fpos)) {
        g_lastError = 1u;
        return 0u;
    }
    return fc_move_to(tcol, tpos, move_col_choice);
}

FC_EXPORT uint32_t fc_double_click(uint32_t col) {
    uint32_t freecell = FC_EMPTY;
    int32_t i;

    if (col == 0u || col >= FC_MAXCOL) {
        return 0u;
    }
    if (!fc_select_from(col, 0u)) {
        return 0u;
    }
    for (i = 3; i >= 0; i--) {
        if (g_card[FC_TOPROW][i] == FC_EMPTY) {
            freecell = (uint32_t)i;
        }
    }
    if (freecell == FC_EMPTY) {
        return 0u;
    }

    copy_cards(g_shadow, g_card);
    g_moveindex = 0u;
    queue_transfer(g_wFromCol, g_wFromPos, FC_TOPROW, freecell);
    cleanup_cards();
    g_wMouseMode = FC_FROM;
    g_wFromCol = FC_EMPTY;
    g_wFromPos = FC_EMPTY;
    return commit_moves();
}

FC_EXPORT uint32_t fc_undo(void) {
    int32_t i;
    uint32_t undone = 0u;

    if (g_cUndo == 0u) {
        return 0u;
    }

    for (i = (int32_t)g_cUndo - 1; i >= 0; i--) {
        FC_CARD c;
        uint32_t fcol = g_movelist[i].tcol;
        uint32_t fpos = g_movelist[i].tpos;
        uint32_t tcol = g_movelist[i].fcol;
        uint32_t tpos = g_movelist[i].fpos;

        if (fcol != FC_TOPROW && fcol == tcol) {
            break;
        }
        if (fcol != FC_TOPROW) {
            fpos = fc_find_last_pos(fcol);
            if (fpos == FC_EMPTY) {
                continue;
            }
        }
        if (tcol != FC_TOPROW) {
            uint32_t lp = fc_find_last_pos(tcol);
            tpos = (lp == FC_EMPTY) ? 0u : (lp + 1u);
        }

        c = g_card[fcol][fpos];
        if (c == FC_EMPTY) {
            continue;
        }

        if (fcol == FC_TOPROW && fpos > 3u) {
            g_wCardCount++;
            if (FC_VALUE(c) == FC_ACE) {
                g_home[FC_SUIT(c)] = FC_EMPTY;
                g_card[fcol][fpos] = FC_EMPTY;
                g_homesuit[FC_SUIT(c)] = FC_EMPTY;
            } else {
                g_home[FC_SUIT(c)]--;
                g_card[fcol][fpos] -= 4u;
            }
        } else {
            g_card[fcol][fpos] = FC_EMPTY;
        }

        g_card[tcol][tpos] = c;
        undone++;
    }

    g_cUndo = 0u;
    g_wMouseMode = FC_FROM;
    g_wFromCol = FC_EMPTY;
    g_wFromPos = FC_EMPTY;
    return undone;
}

FC_EXPORT uint32_t fc_cleanup(void) {
    copy_cards(g_shadow, g_card);
    g_moveindex = 0u;
    cleanup_cards();
    return commit_moves();
}

FC_EXPORT void fc_set_cheat(uint32_t mode) {
    g_bCheating = mode;
}

FC_EXPORT void fc_clear_stats(void) {
    g_cWins = 0u;
    g_cLosses = 0u;
    g_cGames = 0u;
    g_cTotalWins = 0u;
    g_cTotalLosses = 0u;
    g_cBestWinStreak = 0u;
    g_cBestLossStreak = 0u;
    g_cStreak = 0u;
    g_wSType = FC_WON;
}

/* ---- State accessors ---- */

FC_EXPORT uint32_t fc_get_card(uint32_t col, uint32_t pos) {
    if (col >= FC_MAXCOL || pos >= FC_MAXPOS) {
        return FC_EMPTY;
    }
    return g_card[col][pos];
}

FC_EXPORT uint32_t fc_get_home(uint32_t suit) {
    return (suit < 4u) ? g_home[suit] : FC_EMPTY;
}

FC_EXPORT uint32_t fc_get_homesuit(uint32_t suit) {
    return (suit < 4u) ? g_homesuit[suit] : FC_EMPTY;
}

FC_EXPORT uint32_t fc_get_card_count(void) {
    return g_wCardCount;
}

FC_EXPORT uint32_t fc_get_move_count(void) {
    return g_cMoves;
}

FC_EXPORT uint32_t fc_get_undo_count(void) {
    return g_cUndo;
}

FC_EXPORT int32_t fc_get_game_number(void) {
    return g_gamenumber;
}

FC_EXPORT uint32_t fc_get_won(void) {
    return g_bWonState;
}

FC_EXPORT uint32_t fc_get_lost(void) {
    return g_bLostState;
}

FC_EXPORT uint32_t fc_get_wins(void) {
    return g_cWins;
}

FC_EXPORT uint32_t fc_get_losses(void) {
    return g_cLosses;
}

FC_EXPORT uint32_t fc_get_last_error(void) {
    return g_lastError;
}

FC_EXPORT uint32_t fc_get_mouse_mode(void) {
    return g_wMouseMode;
}

FC_EXPORT uint32_t fc_get_from_col(void) {
    return g_wFromCol;
}

FC_EXPORT uint32_t fc_get_from_pos(void) {
    return g_wFromPos;
}
