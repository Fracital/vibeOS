/*
 * NT 5.1 (Windows XP SP1) Solitaire (sol.exe) core logic port to standalone wasm32.
 *
 * Source references (verbatim NT 5.1 tree):
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/crd.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/col.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/col.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/game.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/game.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/klond.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/klond.c
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/undo.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/games/sol/sol.c
 *
 * Freestanding C module with zero host imports and static game state.
 */

#include <stdint.h>
#include <stddef.h>

#define SOL_EXPORT __attribute__((visibility("default")))

/* Card encoding from crd.h */
#define SU_CLUB     0
#define SU_DIAMOND  1
#define SU_HEART    2
#define SU_SPADE    3
#define SU_MAX      4

#define RA_ACE      0
#define RA_DEUCE    1
#define RA_TRES     2
#define RA_FOUR     3
#define RA_FIVE     4
#define RA_SIX      5
#define RA_SEVEN    6
#define RA_EIGHT    7
#define RA_NINE     8
#define RA_TEN      9
#define RA_JACK     10
#define RA_QUEEN    11
#define RA_KING     12
#define RA_MAX      13
#define RA_NIL      15

#define CD_NIL      0x3c

#define SU_FROM_CD(cd) ((cd) & 0x03)
#define RA_FROM_CD(cd) ((cd) >> 2)
#define MAKE_CD(ra, su) (((ra) << 2) | (su))

/* Column classes from klond.h */
#define TCLS_DECK     1
#define TCLS_DISCARD  2
#define TCLS_FOUND    3
#define TCLS_TAB      4

/* Column indices from klond.h */
#define ICOL_NIL         (-1)
#define ICOL_DECK        0
#define ICOL_DISCARD     1
#define ICOL_FOUND_FIRST 2
#define CCOL_FOUND       4
#define ICOL_TAB_FIRST   6
#define CCOL_TAB         7
#define ICOL_MAX         13

/* Column capacities from klond.h / undo.h */
#define ICRD_DECK_MAX    52
#define ICRD_DISCARD_MAX (ICRD_DECK_MAX - (1 + 2 + 3 + 4 + 5 + 6 + 7))
#define ICRD_FOUND_MAX   13
#define ICRD_TAB_MAX     19
#define ICRD_UNDO_MAX    52

#define ICRD_NIL         0x1fff
#define ICRD_EMPTY       0x1ffe
#define ICRD_TO_END      0x1ffd
#define CCRD_TO_END      (-2)
#define ICRD_END         0x1ffc

/* Score modes from game.h */
#define SMD_STANDARD 0
#define SMD_VEGAS    1
#define SMD_NONE     2

/* Change score notification codes from klond.h and game.h */
#define CS_NIL            (-1)
#define CS_ABS            (-2)
#define CS_DEL            (-3)
#define CS_DEL_POS        (-4)

#define CS_KLOND_TIME      0
#define CS_KLOND_DECK_FLIP 1
#define CS_KLOND_FOUND     2
#define CS_KLOND_TAB       3
#define CS_KLOND_TAB_FLIP  4
#define CS_KLOND_FOUND_TAB 5
#define CS_KLOND_DEAL      6
#define CS_KLOND_WIN       7
#define CS_KLOND_MAX       8

#define ISWITCH_MAX        5

typedef struct {
    int32_t x;
    int32_t y;
} SOL_PT;

typedef struct {
    int32_t xLeft;
    int32_t yTop;
    int32_t xRight;
    int32_t yBot;
} SOL_RC;

typedef struct {
    uint16_t cd  : 15;
    uint16_t fUp : 1;
    SOL_PT pt;
} SOL_CRD;

typedef struct {
    int32_t tcls;
    int32_t dxUp;
    int32_t dyUp;
    int32_t dxDn;
    int32_t dyDn;
    int32_t dcrdUp;
    int32_t dcrdDn;
} SOL_COLCLS;

typedef struct {
    SOL_COLCLS cls;
    SOL_RC rc;
    int32_t icrdMac;
    int32_t icrdMax;
    SOL_CRD rgcrd[ICRD_UNDO_MAX];
} SOL_COL;

typedef struct {
    int32_t fAvail;
    int32_t fEndDeck;
    int32_t sco;
    int32_t icol1;
    int32_t icol2;
    int32_t irep;
    SOL_COL rgcol[2];
} SOL_UDR;

typedef struct {
    SOL_UDR udr;
    int32_t fDealt;
    int32_t fInput;
    int32_t fWon;
    int32_t sco;
    int32_t iqsecScore;
    int32_t dqsecScore;
    int32_t ccrdDeal;
    int32_t irep;
    int32_t icolSel;
    int32_t icrdSel;
    int32_t ccrdSel;
    int32_t icolKbd;
    int32_t icrdKbd;
    int32_t dyDragMax;
    int32_t icolMac;
    int32_t icolMax;
    SOL_COL rgcol[ICOL_MAX];
} SOL_GM;

/* Global state matching sol.c globals */
static uint32_t g_rand_state = 1u;
static int32_t g_dxCrd = 71;
static int32_t g_dyCrd = 96;
static int32_t g_fHalfCards = 0;
static int32_t g_xCardMargin = 11;
static int32_t g_smd = SMD_STANDARD;
static int32_t g_fTimedGame = 1;
static int32_t g_fKeepScore = 0;
static int32_t g_ccrdDeal = 3;
static int32_t g_igmCur = 1;
static int32_t g_fMegaDiscardHack = 0;

static SOL_GM g_gm;
static SOL_CRD g_temp_crds[ICRD_UNDO_MAX];

/* Scoring tables verbatim from klond.c */
static const int32_t mpcsdscoStd[CS_KLOND_MAX]   = { -2, -20, 10, 5, 5, -15,   0, 0 };
static const int32_t mpcsdscoVegas[CS_KLOND_MAX] = {  0,   0,  5, 0, 0,  -5, -52, 0 };

/* MSVCRT-compatible rand() / srand() */
static void sol_srand_internal(uint32_t seed) {
    g_rand_state = seed;
}

static int32_t sol_rand_internal(void) {
    g_rand_state = g_rand_state * 214013u + 2531011u;
    return (int32_t)((g_rand_state >> 16) & 0x7fffu);
}

static int32_t w_max(int32_t a, int32_t b) {
    return a > b ? a : b;
}

static int32_t w_min(int32_t a, int32_t b) {
    return a < b ? a : b;
}

static int32_t mul_div(int32_t nNumber, int32_t nNumerator, int32_t nDenominator) {
    if (nDenominator == 0) {
        return -1;
    }
    int64_t prod = (int64_t)nNumber * (int64_t)nNumerator;
    if (prod >= 0) {
        return (int32_t)((prod + (int64_t)(nDenominator / 2)) / (int64_t)nDenominator);
    }
    return (int32_t)((prod - (int64_t)(nDenominator / 2)) / (int64_t)nDenominator);
}

static void copy_cards(SOL_CRD *dst, const SOL_CRD *src, int32_t count) {
    if (count <= 0 || dst == src) {
        return;
    }
    if (dst < src) {
        for (int32_t i = 0; i < count; i++) {
            dst[i] = src[i];
        }
    } else {
        for (int32_t i = count - 1; i >= 0; i--) {
            dst[i] = src[i];
        }
    }
}

static void copy_col(SOL_COL *dst, const SOL_COL *src, int32_t fAll) {
    if (fAll) {
        dst->cls = src->cls;
        dst->rc = src->rc;
        dst->icrdMax = src->icrdMax;
    }
    int32_t count = src->icrdMac;
    if (count < 0) {
        count = 0;
    }
    if (count > dst->icrdMax) {
        count = dst->icrdMax;
    }
    copy_cards(dst->rgcrd, src->rgcrd, count);
    dst->icrdMac = count;
}

static void clear_col(SOL_COL *pcol) {
    pcol->icrdMac = 0;
}

static int32_t col_num_cards(const SOL_COL *pcol, int32_t fUpOnly) {
    if (!fUpOnly) {
        return pcol->icrdMac;
    }
    int32_t icrd = pcol->icrdMac - 1;
    while (icrd >= 0 && pcol->rgcrd[icrd].fUp) {
        icrd--;
    }
    return pcol->icrdMac - 1 - icrd;
}

/* DefComputeCrdPos from col.c */
static int32_t compute_crd_pos(SOL_COL *pcol, int32_t icrdFirst, int32_t fAssumeDown) {
    if (icrdFirst < 0) {
        icrdFirst = 0;
    }
    SOL_PT pt;
    if (icrdFirst == 0 || pcol->icrdMac == 0) {
        pt.x = pcol->rc.xLeft;
        pt.y = pcol->rc.yTop;
        icrdFirst = 0;
    } else {
        if (icrdFirst >= pcol->icrdMac) {
            icrdFirst = pcol->icrdMac - 1;
        }
        pt = pcol->rgcrd[--icrdFirst].pt;
        if (g_fMegaDiscardHack) {
            icrdFirst++;
        }
    }

    const SOL_COLCLS *pcls = &pcol->cls;
    for (int32_t icrd = icrdFirst; icrd < pcol->icrdMac; icrd++) {
        SOL_CRD *pcrd = &pcol->rgcrd[icrd];
        pcrd->pt = pt;
        if (pcrd->fUp && !fAssumeDown) {
            if (pcls->dcrdUp > 0 && (icrd % pcls->dcrdUp) == (pcls->dcrdUp - 1)) {
                pt.x += pcls->dxUp;
                pt.y += pcls->dyUp;
            }
        } else if (pcls->dcrdDn > 0 && (icrd % pcls->dcrdDn) == (pcls->dcrdDn - 1)) {
            pt.x += pcls->dxDn;
            pt.y += pcls->dyDn;
        }
    }
    return 1;
}

/* DefShuffle from col.c */
static void shuffle_col(SOL_COL *pcol) {
    if (pcol->icrdMac <= 1) {
        return;
    }
    for (int32_t iSwitch = 0; iSwitch < ISWITCH_MAX; iSwitch++) {
        for (int32_t icrd = 0; icrd < pcol->icrdMac; icrd++) {
            int32_t target = sol_rand_internal() % pcol->icrdMac;
            SOL_CRD crdT = pcol->rgcrd[icrd];
            pcol->rgcrd[icrd] = pcol->rgcrd[target];
            pcol->rgcrd[target] = crdT;
        }
    }
}

/* DeckInit from klond.c */
static void deck_init(SOL_COL *pcol) {
    for (int32_t icrd = 0; icrd < ICRD_DECK_MAX; icrd++) {
        pcol->rgcrd[icrd].cd = (uint16_t)icrd;
        pcol->rgcrd[icrd].pt.x = pcol->rc.xLeft;
        pcol->rgcrd[icrd].pt.y = pcol->rc.yTop;
        pcol->rgcrd[icrd].fUp = 0;
    }
    pcol->icrdMac = ICRD_DECK_MAX;
    shuffle_col(pcol);
    compute_crd_pos(pcol, 0, 0);
}

/* DefInvert from col.c */
static void invert_range(SOL_COL *pcol, int32_t icrdSel, int32_t ccrdSel) {
    int32_t icrdMid = icrdSel + ccrdSel / 2;
    for (int32_t icrd = icrdSel; icrd < icrdMid; icrd++) {
        int32_t other = 2 * icrdSel + ccrdSel - 1 - icrd;
        SOL_CRD tmp = pcol->rgcrd[icrd];
        pcol->rgcrd[icrd] = pcol->rgcrd[other];
        pcol->rgcrd[other] = tmp;
    }
}

/* DefFlip from col.c */
static void flip_range(SOL_COL *pcol, int32_t icrdSel, int32_t ccrdSel, int32_t fUp) {
    int32_t icrdMac = icrdSel + ccrdSel;
    if (icrdSel < 0) {
        icrdSel = 0;
    }
    if (icrdMac > pcol->icrdMac) {
        icrdMac = pcol->icrdMac;
    }
    for (int32_t icrd = icrdSel; icrd < icrdMac; icrd++) {
        pcol->rgcrd[icrd].fUp = (uint16_t)(fUp ? 1 : 0);
    }
}

/* Move cards from src[icrdSel..icrdSel+ccrdSel) to dst at end */
static int32_t move_cards_range(SOL_COL *dst, SOL_COL *src, int32_t icrdSel, int32_t ccrdSel) {
    if (icrdSel < 0 || ccrdSel <= 0 || icrdSel + ccrdSel > src->icrdMac) {
        return 0;
    }
    if (dst->icrdMac + ccrdSel > dst->icrdMax) {
        return 0;
    }
    int32_t icrdMacDestSav = dst->icrdMac;

    /* DefRemove into g_temp_crds */
    copy_cards(g_temp_crds, &src->rgcrd[icrdSel], ccrdSel);
    int32_t shift = src->icrdMac - (icrdSel + ccrdSel);
    if (shift > 0) {
        copy_cards(&src->rgcrd[icrdSel], &src->rgcrd[icrdSel + ccrdSel], shift);
    }
    src->icrdMac -= ccrdSel;

    /* DiscardMove special handling from klond.c */
    if (dst->cls.tcls == TCLS_DISCARD) {
        compute_crd_pos(dst, w_max(0, dst->icrdMac - 3), 1);
        g_fMegaDiscardHack = 1;
    }

    /* DefInsert at end */
    copy_cards(&dst->rgcrd[dst->icrdMac], g_temp_crds, ccrdSel);
    dst->icrdMac += ccrdSel;

    compute_crd_pos(dst, icrdMacDestSav, 0);
    g_fMegaDiscardHack = 0;
    return 1;
}

/* DefGmSaveUndo from game.c */
static void save_undo(SOL_GM *pgm, int32_t icol1, int32_t icol2) {
    if (icol1 < 0 || icol1 >= pgm->icolMac || icol2 < 0 || icol2 >= pgm->icolMac || icol1 == icol2) {
        return;
    }
    copy_col(&pgm->udr.rgcol[0], &pgm->rgcol[icol1], 1);
    copy_col(&pgm->udr.rgcol[1], &pgm->rgcol[icol2], 1);
    pgm->udr.icol1 = icol1;
    pgm->udr.icol2 = icol2;
    pgm->udr.fAvail = 1;
    pgm->udr.sco = pgm->sco;
    pgm->udr.irep = pgm->irep;

    if (pgm->udr.fEndDeck) {
        pgm->udr.fEndDeck = 0;
        pgm->udr.irep--;
    }
}

static void kill_undo(SOL_GM *pgm) {
    pgm->udr.fAvail = 0;
}

/* DefGmChangeScore from game.c */
static int32_t def_change_score(SOL_GM *pgm, int32_t cs, int32_t sco) {
    if (g_smd == SMD_NONE) {
        return 1;
    }
    switch (cs) {
        case CS_ABS:
            pgm->sco = sco;
            break;
        case CS_DEL:
            pgm->sco += sco;
            break;
        case CS_DEL_POS:
            pgm->sco = w_max(pgm->sco + sco, 0);
            break;
        default:
            break;
    }
    return 1;
}

/* KlondChangeScore from klond.c */
static int32_t klond_change_score(SOL_GM *pgm, int32_t cs, int32_t sco) {
    if (cs < 0) {
        return def_change_score(pgm, cs, sco);
    }
    if (cs >= CS_KLOND_MAX) {
        return 0;
    }

    const int32_t *pmpcsdsco;
    int32_t dsco;

    switch (g_smd) {
        case SMD_VEGAS:
            pmpcsdsco = mpcsdscoVegas;
            break;
        case SMD_STANDARD:
            pmpcsdsco = mpcsdscoStd;
            if (cs == CS_KLOND_WIN && g_fTimedGame) {
                if (pgm->iqsecScore >= 120) {
                    dsco = (20000 / (pgm->iqsecScore >> 2)) * (350 / 10);
                } else {
                    dsco = 0;
                }
                goto do_score;
            }
            if (cs == CS_KLOND_DECK_FLIP) {
                if (g_ccrdDeal == 1 && pgm->irep >= 1) {
                    dsco = -100;
                    goto do_score;
                } else if (g_ccrdDeal == 3 && pgm->irep > 3) {
                    break;
                } else {
                    return 1;
                }
            }
            break;
        default:
            return 1;
    }

    dsco = pmpcsdsco[cs];
do_score:
    {
        int32_t csNew = (g_smd == SMD_VEGAS) ? CS_DEL : CS_DEL_POS;
        int32_t ret = def_change_score(pgm, csNew, dsco);
        if (cs == CS_KLOND_WIN) {
            return dsco;
        }
        return ret;
    }
}

/* KlondScore from klond.c */
static int32_t klond_score(SOL_GM *pgm, const SOL_COL *pcolDest, const SOL_COL *pcolSrc) {
    if (g_smd == SMD_NONE) {
        return 1;
    }
    int32_t cs = CS_NIL;
    int32_t tclsSrc = pcolSrc->cls.tcls;
    int32_t tclsDest = pcolDest->cls.tcls;

    switch (tclsDest) {
        case TCLS_DECK:
            if (tclsSrc == TCLS_DISCARD) {
                cs = CS_KLOND_DECK_FLIP;
            }
            break;
        case TCLS_FOUND:
            if (tclsSrc == TCLS_DISCARD || tclsSrc == TCLS_TAB) {
                cs = CS_KLOND_FOUND;
            }
            break;
        case TCLS_TAB:
            if (tclsSrc == TCLS_DISCARD) {
                cs = CS_KLOND_TAB;
            } else if (tclsSrc == TCLS_FOUND) {
                cs = CS_KLOND_FOUND_TAB;
            }
            break;
        default:
            return 1;
    }
    if (cs != CS_NIL) {
        klond_change_score(pgm, cs, 0);
    }
    return 1;
}

/* FTabValidMove from klond.c */
static int32_t is_valid_tab_move(const SOL_COL *pcolDest, const SOL_COL *pcolSrc, int32_t icrdSel) {
    if (icrdSel < 0 || icrdSel >= pcolSrc->icrdMac || pcolSrc->icrdMac <= 0) {
        return 0;
    }
    if (!pcolSrc->rgcrd[icrdSel].fUp) {
        return 0;
    }
    int32_t cdSrc = pcolSrc->rgcrd[icrdSel].cd;
    int32_t raSrc = RA_FROM_CD(cdSrc);
    int32_t suSrc = SU_FROM_CD(cdSrc);
    if (raSrc == RA_KING) {
        return pcolDest->icrdMac == 0;
    }
    if (pcolDest->icrdMac == 0) {
        return 0;
    }
    const SOL_CRD *topDest = &pcolDest->rgcrd[pcolDest->icrdMac - 1];
    if (!topDest->fUp) {
        return 0;
    }
    int32_t cdDest = topDest->cd;
    int32_t raDest = RA_FROM_CD(cdDest);
    int32_t suDest = SU_FROM_CD(cdDest);
    return (((suSrc ^ suDest) < 0x03) && suSrc != suDest && raSrc + 1 == raDest) ? 1 : 0;
}

/* FFoundValidMove from klond.c */
static int32_t is_valid_found_move(const SOL_COL *pcolDest, const SOL_COL *pcolSrc, int32_t icrdSel, int32_t ccrdSel) {
    if (icrdSel < 0 || icrdSel >= pcolSrc->icrdMac || pcolSrc->icrdMac <= 0) {
        return 0;
    }
    if (ccrdSel != 1) {
        return 0;
    }
    if (!pcolSrc->rgcrd[icrdSel].fUp) {
        return 0;
    }
    int32_t cdSrc = pcolSrc->rgcrd[icrdSel].cd;
    int32_t raSrc = RA_FROM_CD(cdSrc);
    int32_t suSrc = SU_FROM_CD(cdSrc);
    if (pcolDest->icrdMac == 0) {
        return raSrc == RA_ACE ? 1 : 0;
    }
    int32_t cdDest = pcolDest->rgcrd[pcolDest->icrdMac - 1].cd;
    return (raSrc == RA_FROM_CD(cdDest) + 1 && suSrc == SU_FROM_CD(cdDest)) ? 1 : 0;
}

static int32_t is_valid_move_internal(const SOL_GM *pgm, int32_t icolSrc, int32_t icrdSel, int32_t icolDest) {
    if (icolSrc < 0 || icolSrc >= pgm->icolMac || icolDest < 0 || icolDest >= pgm->icolMac) {
        return 0;
    }
    if (icolSrc == icolDest) {
        return 0;
    }
    const SOL_COL *pcolSrc = &pgm->rgcol[icolSrc];
    const SOL_COL *pcolDest = &pgm->rgcol[icolDest];
    if (icrdSel < 0 || icrdSel >= pcolSrc->icrdMac) {
        return 0;
    }
    int32_t ccrdSel = pcolSrc->icrdMac - icrdSel;
    if (pcolDest->cls.tcls == TCLS_FOUND) {
        return is_valid_found_move(pcolDest, pcolSrc, icrdSel, ccrdSel);
    }
    if (pcolDest->cls.tcls == TCLS_TAB) {
        if (pcolSrc->cls.tcls == TCLS_DISCARD && ccrdSel != 1) {
            return 0;
        }
        return is_valid_tab_move(pcolDest, pcolSrc, icrdSel);
    }
    return 0;
}

/* KlondIsWinner from klond.c */
static int32_t klond_is_winner(const SOL_GM *pgm) {
    for (int32_t icol = ICOL_FOUND_FIRST; icol < ICOL_FOUND_FIRST + CCOL_FOUND; icol++) {
        if (pgm->rgcol[icol].icrdMac != ICRD_FOUND_MAX) {
            return 0;
        }
    }
    return 1;
}

/* PositionCols from klond.c */
static void position_cols_internal(SOL_GM *pgm) {
    for (int32_t icol = 0; icol < ICOL_MAX; icol++) {
        SOL_COL *pcol = &pgm->rgcol[icol];
        for (int32_t i = 0; i < pcol->icrdMac; i++) {
            pcol->rgcrd[i].pt.x -= pcol->rc.xLeft;
        }
    }

    int32_t dxMarg = g_xCardMargin;
    int32_t dyMarg = mul_div(g_dyCrd, 5, 100);
    int32_t dx = 0;
    int32_t xLeft = 0;
    int32_t xRight = 0;
    int32_t yTop = 0;
    int32_t yBot = 0;

    for (int32_t icol = 0; icol < ICOL_MAX; icol++) {
        switch (icol) {
            case ICOL_DECK:
                xLeft = dxMarg;
                yTop = dyMarg;
                xRight = xLeft + g_dxCrd + (ICRD_DECK_MAX / 10) * 2;
                yBot = yTop + g_dyCrd + (ICRD_DECK_MAX / 10);
                dx = 0;
                break;
            case ICOL_DISCARD:
                xLeft += dxMarg + g_dxCrd;
                xRight = xLeft + (7 * g_dxCrd) / 5 + (ICRD_DISCARD_MAX / 10) * 2;
                break;
            case ICOL_FOUND_FIRST:
                xLeft = 4 * dxMarg + 3 * g_dxCrd;
                xRight = xLeft + g_dxCrd + (ICRD_FOUND_MAX / 4) * 2;
                dx = dxMarg + g_dxCrd;
                break;
            case ICOL_TAB_FIRST: {
                int32_t dyCrdOffUp = (g_dyCrd * 4) / 25 - g_fHalfCards;
                int32_t dyCrdOffDn = g_dyCrd / 25;
                xLeft = dxMarg;
                xRight = xLeft + g_dxCrd;
                yTop = yBot + 1;
                yBot = yTop + 12 * dyCrdOffUp + g_dyCrd + 6 * dyCrdOffDn;
                break;
            }
            default:
                break;
        }

        SOL_COL *pcol = &pgm->rgcol[icol];
        pcol->rc.xLeft = xLeft;
        pcol->rc.yTop = yTop;
        pcol->rc.xRight = xRight;
        pcol->rc.yBot = yBot;

        xLeft += dx;
        xRight += dx;
    }

    for (int32_t icol = 0; icol < ICOL_MAX; icol++) {
        SOL_COL *pcol = &pgm->rgcol[icol];
        for (int32_t i = 0; i < pcol->icrdMac; i++) {
            pcol->rgcrd[i].pt.x += pcol->rc.xLeft;
        }
    }
}

/* DefGmInit from game.c */
static void def_gm_init(SOL_GM *pgm, int32_t fResetScore) {
    pgm->fDealt = 0;
    if (fResetScore) {
        pgm->sco = 0;
    }
    pgm->iqsecScore = 0;
    pgm->irep = 0;
    pgm->icolSel = ICOL_NIL;
    pgm->icrdSel = ICRD_NIL;
    pgm->ccrdSel = 0;
    pgm->icolKbd = 0;
    pgm->icrdKbd = 0;
    pgm->fInput = 0;
    pgm->fWon = 0;
    pgm->ccrdDeal = g_ccrdDeal;
}

/* Exported API */

SOL_EXPORT int32_t sol_make_card(int32_t ra, int32_t su) {
    return MAKE_CD(ra, su);
}

SOL_EXPORT int32_t sol_rank_from_card(int32_t cd) {
    return RA_FROM_CD(cd);
}

SOL_EXPORT int32_t sol_suit_from_card(int32_t cd) {
    return SU_FROM_CD(cd);
}

SOL_EXPORT void sol_set_options(int32_t scoreMode, int32_t timedGame, int32_t keepScore, int32_t drawCount) {
    if (scoreMode >= SMD_STANDARD && scoreMode <= SMD_NONE) {
        g_smd = scoreMode;
    }
    g_fTimedGame = timedGame ? 1 : 0;
    g_fKeepScore = keepScore ? 1 : 0;
    g_ccrdDeal = (drawCount == 1) ? 1 : 3;
    g_gm.ccrdDeal = g_ccrdDeal;
}

SOL_EXPORT void sol_set_card_metrics(int32_t dxCrd, int32_t dyCrd, int32_t xMargin, int32_t fHalfCards) {
    if (dxCrd > 0) {
        g_dxCrd = dxCrd;
    }
    if (dyCrd > 0) {
        g_dyCrd = dyCrd;
    }
    if (xMargin >= 0) {
        g_xCardMargin = xMargin;
    }
    g_fHalfCards = fHalfCards ? 1 : 0;
    position_cols_internal(&g_gm);
    for (int32_t icol = 0; icol < g_gm.icolMac; icol++) {
        compute_crd_pos(&g_gm.rgcol[icol], 0, 0);
    }
}

/* FInitKlondGm from klond.c */
SOL_EXPORT int32_t sol_init(void) {
    SOL_GM *pgm = &g_gm;
    pgm->icolMax = ICOL_MAX;
    pgm->icolMac = 0;
    pgm->dqsecScore = 10 * 4;
    pgm->udr.fAvail = 0;
    pgm->udr.fEndDeck = 0;

    def_gm_init(pgm, 1);

    int32_t dxCrdOffUp = g_dxCrd / 5;
    int32_t dyCrdOffUp = (g_dyCrd * 4) / 25 - g_fHalfCards;
    int32_t dyCrdOffDn = g_dyCrd / 25;
    pgm->dyDragMax = g_dyCrd + 12 * dyCrdOffUp;

    for (int32_t icol = 0; icol < ICOL_MAX; icol++) {
        SOL_COL *pcol = &pgm->rgcol[icol];
        pcol->icrdMac = 0;
        pcol->rc.xLeft = 0;
        pcol->rc.yTop = 0;
        pcol->rc.xRight = 0;
        pcol->rc.yBot = 0;

        if (icol == ICOL_DECK) {
            pcol->cls = (SOL_COLCLS){ TCLS_DECK, 0, 0, 2, 1, 1, 10 };
            pcol->icrdMax = ICRD_DECK_MAX;
        } else if (icol == ICOL_DISCARD) {
            pcol->cls = (SOL_COLCLS){ TCLS_DISCARD, dxCrdOffUp, 1, 2, 1, 1, 10 };
            pcol->icrdMax = ICRD_DISCARD_MAX;
        } else if (icol >= ICOL_FOUND_FIRST && icol < ICOL_FOUND_FIRST + CCOL_FOUND) {
            pcol->cls = (SOL_COLCLS){ TCLS_FOUND, 2, 1, 0, 0, 4, 1 };
            pcol->icrdMax = ICRD_FOUND_MAX;
        } else {
            pcol->cls = (SOL_COLCLS){ TCLS_TAB, 0, dyCrdOffUp, 0, dyCrdOffDn, 1, 1 };
            pcol->icrdMax = ICRD_TAB_MAX;
        }
        pgm->icolMac++;
    }

    position_cols_internal(pgm);
    return 1;
}

/* KlondDeal from klond.c */
SOL_EXPORT int32_t sol_deal(uint32_t seed, int32_t fZeroScore) {
    SOL_GM *pgm = &g_gm;
    if (pgm->icolMac != ICOL_MAX) {
        sol_init();
    }

    g_igmCur = (int32_t)seed;
    sol_srand_internal(seed);

    for (int32_t icol = 0; icol < pgm->icolMac; icol++) {
        clear_col(&pgm->rgcol[icol]);
    }

    SOL_COL *pcolDeck = &pgm->rgcol[ICOL_DECK];
    deck_init(pcolDeck);

    kill_undo(pgm);
    def_gm_init(pgm, !(g_smd == SMD_VEGAS && g_fKeepScore) || fZeroScore);

    pgm->fDealt = 1;
    klond_change_score(pgm, CS_KLOND_DEAL, 0);
    pgm->fDealt = 0;

    for (int32_t irw = 0; irw < CCOL_TAB; irw++) {
        for (int32_t icol = irw; icol < CCOL_TAB; icol++) {
            int32_t icrdSel = pcolDeck->icrdMac - 1;
            if (icol == irw) {
                flip_range(pcolDeck, icrdSel, 1, 1);
            }
            move_cards_range(&pgm->rgcol[icol + ICOL_TAB_FIRST], pcolDeck, icrdSel, 1);
        }
    }

    pgm->icolKbd = 0;
    pgm->icrdKbd = w_max(0, pgm->rgcol[0].icrdMac - 1);
    pgm->fDealt = 1;
    return 1;
}

/* KlondMouseDown deck handling from klond.c */
SOL_EXPORT int32_t sol_click_deck(int32_t forceOne) {
    SOL_GM *pgm = &g_gm;
    if (!pgm->fDealt) {
        return 0;
    }
    pgm->fInput = 1;
    SOL_COL *pcolDeck = &pgm->rgcol[ICOL_DECK];
    SOL_COL *pcolDiscard = &pgm->rgcol[ICOL_DISCARD];

    if (pcolDeck->icrdMac == 0) {
        if (pcolDiscard->icrdMac == 0) {
            return 0;
        }
        if (g_smd == SMD_VEGAS && pgm->irep == g_ccrdDeal - 1) {
            return 0;
        }
        pgm->irep++;
        pgm->udr.fEndDeck = 1;

        save_undo(pgm, ICOL_DISCARD, ICOL_DECK);
        int32_t count = pcolDiscard->icrdMac;
        flip_range(pcolDiscard, 0, count, 0);
        invert_range(pcolDiscard, 0, count);
        klond_score(pgm, pcolDeck, pcolDiscard);
        move_cards_range(pcolDeck, pcolDiscard, 0, count);
        return 2;
    }

    int32_t ccrd = forceOne ? 1 : pgm->ccrdDeal;
    int32_t icrdSel = w_max(pcolDeck->icrdMac - ccrd, 0);
    int32_t count = pcolDeck->icrdMac - icrdSel;

    save_undo(pgm, ICOL_DISCARD, ICOL_DECK);
    flip_range(pcolDeck, icrdSel, count, 1);
    invert_range(pcolDeck, icrdSel, count);
    move_cards_range(pcolDiscard, pcolDeck, icrdSel, count);
    return 1;
}

/* TabHit face-down top card flip from klond.c */
SOL_EXPORT int32_t sol_flip_tab_top(int32_t icol) {
    SOL_GM *pgm = &g_gm;
    if (icol < ICOL_TAB_FIRST || icol >= ICOL_TAB_FIRST + CCOL_TAB) {
        return 0;
    }
    SOL_COL *pcol = &pgm->rgcol[icol];
    if (pcol->icrdMac <= 0) {
        return 0;
    }
    int32_t top = pcol->icrdMac - 1;
    if (pcol->rgcrd[top].fUp) {
        return 0;
    }
    kill_undo(pgm);
    flip_range(pcol, top, 1, 1);
    compute_crd_pos(pcol, top, 0);
    klond_change_score(pgm, CS_KLOND_TAB_FLIP, 0);
    return 1;
}

SOL_EXPORT int32_t sol_can_move(int32_t icolSrc, int32_t icrdSel, int32_t icolDest) {
    return is_valid_move_internal(&g_gm, icolSrc, icrdSel, icolDest);
}

SOL_EXPORT int32_t sol_move(int32_t icolSrc, int32_t icrdSel, int32_t icolDest) {
    SOL_GM *pgm = &g_gm;
    if (!pgm->fDealt) {
        return 0;
    }
    if (!is_valid_move_internal(pgm, icolSrc, icrdSel, icolDest)) {
        return 0;
    }
    pgm->fInput = 1;
    SOL_COL *pcolSrc = &pgm->rgcol[icolSrc];
    SOL_COL *pcolDest = &pgm->rgcol[icolDest];
    int32_t ccrdSel = pcolSrc->icrdMac - icrdSel;

    save_undo(pgm, icolDest, icolSrc);
    if (!move_cards_range(pcolDest, pcolSrc, icrdSel, ccrdSel)) {
        return 0;
    }
    klond_score(pgm, pcolDest, pcolSrc);
    if (klond_is_winner(pgm)) {
        klond_change_score(pgm, CS_KLOND_WIN, 0);
        pgm->udr.fAvail = 0;
        pgm->fDealt = 0;
        pgm->fWon = 1;
    }
    return 1;
}

/* TabDiscardDblClk from klond.c */
SOL_EXPORT int32_t sol_auto_move_to_found(int32_t icolSrc) {
    SOL_GM *pgm = &g_gm;
    if (!pgm->fDealt) {
        return 0;
    }
    if (icolSrc < 0 || icolSrc >= pgm->icolMac) {
        return 0;
    }
    if (icolSrc >= ICOL_FOUND_FIRST && icolSrc < ICOL_FOUND_FIRST + CCOL_FOUND) {
        return 0;
    }
    SOL_COL *pcolSrc = &pgm->rgcol[icolSrc];
    if (pcolSrc->icrdMac <= 0) {
        return 0;
    }
    int32_t top = pcolSrc->icrdMac - 1;
    if (!pcolSrc->rgcrd[top].fUp) {
        return 0;
    }
    for (int32_t icolDest = ICOL_FOUND_FIRST; icolDest < ICOL_FOUND_FIRST + CCOL_FOUND; icolDest++) {
        if (is_valid_move_internal(pgm, icolSrc, top, icolDest)) {
            return sol_move(icolSrc, top, icolDest);
        }
    }
    return 0;
}

/* DefGmMouseRightClk from game.c */
SOL_EXPORT int32_t sol_auto_complete_found(void) {
    SOL_GM *pgm = &g_gm;
    if (!pgm->fDealt) {
        return 0;
    }
    int32_t movedTotal = 0;
    int32_t iContinue;
    do {
        iContinue = 0;
        for (int32_t icol = 0; icol < pgm->icolMac; icol++) {
            if (icol >= ICOL_FOUND_FIRST && icol < ICOL_FOUND_FIRST + CCOL_FOUND) {
                continue;
            }
            if (sol_auto_move_to_found(icol)) {
                iContinue++;
                movedTotal++;
                if (pgm->fWon) {
                    return movedTotal;
                }
            }
        }
    } while (iContinue > 0);
    return movedTotal;
}

/* DefGmUndo from game.c */
SOL_EXPORT int32_t sol_undo(void) {
    SOL_GM *pgm = &g_gm;
    SOL_UDR *pudr = &pgm->udr;
    if (!pudr->fAvail) {
        return 0;
    }
    pgm->sco = pudr->sco;
    pgm->irep = pudr->irep;

    copy_col(&pgm->rgcol[pudr->icol1], &pudr->rgcol[0], 1);
    copy_col(&pgm->rgcol[pudr->icol2], &pudr->rgcol[1], 1);

    kill_undo(pgm);
    return 1;
}

/* KlondTimer from klond.c */
SOL_EXPORT int32_t sol_timer_tick(void) {
    SOL_GM *pgm = &g_gm;
    if (g_fTimedGame && pgm->fDealt && pgm->fInput) {
        pgm->iqsecScore = w_min(pgm->iqsecScore + 1, 0x7ffe);
        if (pgm->dqsecScore != 0 && (pgm->iqsecScore % pgm->dqsecScore) == 0) {
            klond_change_score(pgm, CS_KLOND_TIME, 0);
            return 1;
        }
    }
    return 0;
}

/* KlondForceWin from klond.c */
SOL_EXPORT int32_t sol_force_win(void) {
    SOL_GM *pgm = &g_gm;
    for (int32_t icol = 0; icol < pgm->icolMac; icol++) {
        clear_col(&pgm->rgcol[icol]);
    }
    for (int32_t su = 0; su < SU_MAX; su++) {
        SOL_COL *pcol = &pgm->rgcol[ICOL_FOUND_FIRST + su];
        for (int32_t ra = 0; ra < RA_MAX; ra++) {
            pcol->rgcrd[ra].cd = (uint16_t)MAKE_CD(ra, su);
            pcol->rgcrd[ra].pt.x = pcol->rc.xLeft;
            pcol->rgcrd[ra].pt.y = pcol->rc.yTop;
            pcol->rgcrd[ra].fUp = 1;
        }
        pcol->icrdMac = ICRD_FOUND_MAX;
    }
    if (klond_is_winner(pgm)) {
        int32_t bonus = klond_change_score(pgm, CS_KLOND_WIN, 0);
        pgm->udr.fAvail = 0;
        pgm->fDealt = 0;
        pgm->fWon = 1;
        return bonus;
    }
    return 0;
}

/* Inspection getters */

SOL_EXPORT int32_t sol_get_score(void) {
    return g_gm.sco;
}

SOL_EXPORT int32_t sol_get_time_seconds(void) {
    return g_gm.iqsecScore >> 2;
}

SOL_EXPORT int32_t sol_get_iqsec(void) {
    return g_gm.iqsecScore;
}

SOL_EXPORT int32_t sol_get_deck_passes(void) {
    return g_gm.irep;
}

SOL_EXPORT int32_t sol_get_draw_count(void) {
    return g_gm.ccrdDeal;
}

SOL_EXPORT int32_t sol_get_score_mode(void) {
    return g_smd;
}

SOL_EXPORT int32_t sol_get_game_number(void) {
    return g_igmCur;
}

SOL_EXPORT int32_t sol_is_dealt(void) {
    return g_gm.fDealt;
}

SOL_EXPORT int32_t sol_is_winner(void) {
    return klond_is_winner(&g_gm);
}

SOL_EXPORT int32_t sol_can_undo(void) {
    return g_gm.udr.fAvail;
}

SOL_EXPORT int32_t sol_get_col_count(void) {
    return g_gm.icolMac;
}

SOL_EXPORT int32_t sol_get_col_card_count(int32_t icol, int32_t fUpOnly) {
    if (icol < 0 || icol >= g_gm.icolMac) {
        return 0;
    }
    return col_num_cards(&g_gm.rgcol[icol], fUpOnly);
}

SOL_EXPORT int32_t sol_get_card_cd(int32_t icol, int32_t icrd) {
    if (icol < 0 || icol >= g_gm.icolMac) {
        return CD_NIL;
    }
    const SOL_COL *pcol = &g_gm.rgcol[icol];
    if (icrd < 0 || icrd >= pcol->icrdMac) {
        return CD_NIL;
    }
    return pcol->rgcrd[icrd].cd;
}

SOL_EXPORT int32_t sol_get_card_face_up(int32_t icol, int32_t icrd) {
    if (icol < 0 || icol >= g_gm.icolMac) {
        return 0;
    }
    const SOL_COL *pcol = &g_gm.rgcol[icol];
    if (icrd < 0 || icrd >= pcol->icrdMac) {
        return 0;
    }
    return pcol->rgcrd[icrd].fUp;
}

SOL_EXPORT int32_t sol_get_card_x(int32_t icol, int32_t icrd) {
    if (icol < 0 || icol >= g_gm.icolMac) {
        return 0;
    }
    const SOL_COL *pcol = &g_gm.rgcol[icol];
    if (icrd < 0 || icrd >= pcol->icrdMac) {
        return 0;
    }
    return pcol->rgcrd[icrd].pt.x;
}

SOL_EXPORT int32_t sol_get_card_y(int32_t icol, int32_t icrd) {
    if (icol < 0 || icol >= g_gm.icolMac) {
        return 0;
    }
    const SOL_COL *pcol = &g_gm.rgcol[icol];
    if (icrd < 0 || icrd >= pcol->icrdMac) {
        return 0;
    }
    return pcol->rgcrd[icrd].pt.y;
}

SOL_EXPORT int32_t sol_get_col_rect(int32_t icol, int32_t field) {
    if (icol < 0 || icol >= g_gm.icolMac) {
        return 0;
    }
    const SOL_RC *rc = &g_gm.rgcol[icol].rc;
    switch (field) {
        case 0: return rc->xLeft;
        case 1: return rc->yTop;
        case 2: return rc->xRight;
        case 3: return rc->yBot;
        default: return 0;
    }
}

SOL_EXPORT int32_t sol_get_std_score_delta(int32_t cs) {
    if (cs < 0 || cs >= CS_KLOND_MAX) {
        return 0;
    }
    return mpcsdscoStd[cs];
}

SOL_EXPORT int32_t sol_get_vegas_score_delta(int32_t cs) {
    if (cs < 0 || cs >= CS_KLOND_MAX) {
        return 0;
    }
    return mpcsdscoVegas[cs];
}

SOL_EXPORT int32_t sol_get_dy_drag_max(void) {
    return g_gm.dyDragMax;
}
