/*
 * NT 5.1 (Windows XP SP1) winmine.exe core game engine ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/shell/osshell/ep/winmine/:
 *   - main.h:    MINWIDTH, MINHEIGHT, DEFWIDTH, DEFHEIGHT, xBoxFromXpos,
 *                yBoxFromYpos, menu state flags
 *   - grafix.h:  dxBlk, dyBlk, dxLed, dyLed, dxButton, dyButton, spacing and
 *                grid offset constants
 *   - rtns.h:    block codes (iBlk*), MaskBomb/MaskVisit/MaskFlags/MaskData,
 *                cBlkMax (27*32), LED codes, button states, game types, status flags
 *   - rtns.c:    ClearField, CountBombs, CountMarks, ShowBombs, GameOver,
 *                DoTimer, StepXY, StepBox (100-entry ring buffer), StepSquare
 *                (with first-click bomb relocation), StepBlock (chording),
 *                StartGame, PushBoxDown, PopBoxUp, TrackMouse, MakeGuess,
 *                DoButton1Up, PauseGame, ResumeGame, UpdateBombCount
 *   - pref.h:    PREF structure and best times/names storage
 *   - util.c:    Rnd using the NT 5.1 CRT LCG PRNG formula
 *   - winmine.c: rgLevelData[3][3], PrefDlgProc clamping, AdjustWindow size
 *                calculation, BestDlgProc reset, XYZZY cheat state machine
 *
 * Zero imports, no UI stubs, no mocks, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- main.h definitions ---- */

#define fTrue  1
#define fFalse 0

#define fmenuAlwaysOn 0x00
#define fmenuOff      0x01
#define fmenuOn       0x02

#define MINWIDTH  9
#define DEFWIDTH  9
#define MINHEIGHT 9
#define DEFHEIGHT 9
#define MAXWIDTH  30
#define MAXHEIGHT 24
#define MINMINES  10
#define MAXMINES  999

/* ---- grafix.h definitions ---- */

#define dxBlk 16
#define dyBlk 16

#define dxLed 13
#define dyLed 23

#define dxButton 24
#define dyButton 24

#define dxFudge 2

#define dxLeftSpace   12
#define dxRightSpace  12
#define dyTopSpace    12
#define dyBottomSpace 12

#define dyTopLed    (dyTopSpace + 4)
#define dxGridOff   dxLeftSpace
#define dyGridOff   (dyTopLed + dyLed + 16)
#define dxLeftBomb  (dxLeftSpace + 5)
#define dxRightTime (dxRightSpace + 5)

#define xBoxFromXpos(x) (((x) - (dxGridOff - dxBlk)) >> 4)
#define yBoxFromYpos(y) (((y) - (dyGridOff - dyBlk)) >> 4)

/* ---- rtns.h definitions ---- */

#define iBlkBlank   0
#define iBlk1       1
#define iBlk2       2
#define iBlk8       8
#define iBlkGuessDn 9
#define iBlkBombDn  10
#define iBlkWrong   11
#define iBlkExplode 12
#define iBlkGuessUp 13
#define iBlkBombUp  14
#define iBlkBlankUp 15
#define iBlkMax     16

#define MaskBomb    0x80
#define MaskVisit   0x40
#define MaskFlags   0xE0
#define MaskData    0x1F
#define NOTMaskBomb 0x7F

#define cBlkMax (27 * 32)

#define iLed0        0
#define iLed1        1
#define iLed9        9
#define iLedBlank    10
#define iLedNegative 11
#define iLedMax      12

#define iButtonHappy   0
#define iButtonCaution 1
#define iButtonLose    2
#define iButtonWin     3
#define iButtonDown    4
#define iButtonMax     5

#define wGameBegin  0
#define wGameInter  1
#define wGameExpert 2
#define wGameOther  3

#define fPlay  0x01
#define fPause 0x02
#define fPanic 0x04
#define fIcon  0x08
#define fDemo  0x10

#define fLose fFalse
#define fWin  fTrue

/* ---- pref.h definitions ---- */

#define cchNameMax 32

typedef struct {
    uint16_t wGameType;
    int32_t  Mines;
    int32_t  Height;
    int32_t  Width;
    int32_t  xWindow;
    int32_t  yWindow;
    int32_t  fSound;
    int32_t  fMark;
    int32_t  fTick;
    int32_t  fMenu;
    int32_t  fColor;
    int32_t  rgTime[3];
    uint8_t  szBegin[cchNameMax];
    uint8_t  szInter[cchNameMax];
    uint8_t  szExpert[cchNameMax];
} PREF;

/* ---- winmine.c preset difficulty table ---- */

#define iPrefMax 3
#define idRadMax 3

static const int32_t rgLevelData[idRadMax][iPrefMax] = {
    { 10, MINHEIGHT, MINWIDTH }, /* Beginner:     9x9,  10 mines */
    { 40, 16,        16       }, /* Intermediate: 16x16, 40 mines */
    { 99, 16,        30       }  /* Expert:       30x16, 99 mines */
};

/* ---- XYZZY cheat state (winmine.c) ---- */

#define cchXYZZY 5
static const uint8_t szXYZZY[cchXYZZY + 1] = { 'X', 'Y', 'Z', 'Z', 'Y', 0 };
static int32_t iXYZZY = 0;

/* ---- rtns.c global state ---- */

static PREF Preferences;

static int32_t xBoxMac = DEFWIDTH;
static int32_t yBoxMac = DEFHEIGHT;

static int32_t dxWindow = 0;
static int32_t dyWindow = 0;

static int32_t iButtonCur = iButtonHappy;

static int32_t cBombStart = 10;
static int32_t cBombLeft  = 10;
static int32_t cBoxVisit  = 0;
static int32_t cBoxVisitMac = 71;

static int32_t cSec = 0;

static int32_t fTimer = fFalse;
static int32_t fOldTimerStatus = fFalse;
static int32_t fStatus = fDemo | fIcon;
static int32_t fBlock = fFalse;

static int32_t xCur = -1;
static int32_t yCur = -1;

static uint8_t rgBlk[cBlkMax];

#define iStepMax 100
static int32_t rgStepX[iStepMax];
static int32_t rgStepY[iStepMax];
static int32_t iStepMac = 0;

/* ---- Notification / event counters for headless inspection ---- */

static uint32_t cLastTune = 0;
static uint32_t cNewRecord = 0;
static uint32_t cTimerStartCount = 0;

/* Tune IDs matching sound.h */
#define TUNE_TICK     1
#define TUNE_WINGAME  2
#define TUNE_LOSEGAME 3

/* ---- Macros from rtns.h ---- */

#define fInRange(x, y)   (((x) > 0) && ((y) > 0) && ((x) <= xBoxMac) && ((y) <= yBoxMac))
#define IBLK(x, y)       (rgBlk[((y) << 5) + (x)])
#define iBLK(x, y)       ((int32_t)(IBLK((x), (y)) & MaskData))
#define SetBorder(x, y)  (IBLK((x), (y)) = iBlkMax)
#define fBORDER(x, y)    (IBLK((x), (y)) == iBlkMax)
#define SetBomb(x, y)    (IBLK((x), (y)) |= MaskBomb)
#define ClearBomb(x, y)  (IBLK((x), (y)) &= NOTMaskBomb)
#define fISBOMB(x, y)    ((IBLK((x), (y)) & MaskBomb) != 0)
#define SetVisit(x, y)   (IBLK((x), (y)) |= MaskVisit)
#define fVISIT(x, y)     ((IBLK((x), (y)) & MaskVisit) != 0)
#define fGUESSBOMB(x, y) (iBLK((x), (y)) == iBlkBombUp)
#define fGUESSMARK(x, y) (iBLK((x), (y)) == iBlkGuessUp)
#define SetBlk(x, y, b)  (IBLK((x), (y)) = (uint8_t)((IBLK((x), (y)) & MaskFlags) | ((b) & MaskData)))

#define fValidStep(x, y) (!(fVISIT((x), (y)) || fGUESSBOMB((x), (y))))
#define fCheckWin()      (cBoxVisit == cBoxVisitMac)

#define fStatusPlay  (fStatus & fPlay)
#define fStatusPause (fStatus & fPause)

#define SetStatusPlay  (fStatus = fPlay)
#define SetStatusPause (fStatus |= fPause)
#define SetStatusDemo  (fStatus = fDemo)
#define ClrStatusPause (fStatus &= ~fPause)

static int32_t wm_min(int32_t a, int32_t b) { return a < b ? a : b; }
static int32_t wm_max(int32_t a, int32_t b) { return a > b ? a : b; }

/* ---- NT 5.1 CRT LCG rand() / srand() ---- */

static uint32_t g_holdrand = 1u;

static void wm_srand(uint32_t seed) {
    g_holdrand = seed;
}

static int32_t wm_rand(void) {
    g_holdrand = g_holdrand * 214013u + 2531011u;
    return (int32_t)((g_holdrand >> 16) & 0x7fffu);
}

static int32_t wm_Rnd(int32_t rndMax) {
    if (rndMax <= 0) {
        return 0;
    }
    return wm_rand() % rndMax;
}

/* ---- Default string helper ---- */

static void wm_copy_anon(uint8_t *dst) {
    static const uint8_t anon[] = "Anonymous";
    uint32_t i = 0;
    while (anon[i] != 0 && i + 1u < cchNameMax) {
        dst[i] = anon[i];
        i++;
    }
    dst[i] = 0;
}

/* ---- Core internal helpers matching rtns.c / winmine.c ---- */

static void wm_calc_window(void) {
    dxWindow = dxBlk * xBoxMac + dxGridOff + dxRightSpace;
    dyWindow = dyBlk * yBoxMac + dyGridOff + dyBottomSpace;
}

static void wm_clear_field(void) {
    int32_t i;

    for (i = cBlkMax; i-- != 0; ) {
        rgBlk[i] = (uint8_t)iBlkBlankUp;
    }

    for (i = xBoxMac + 2; i-- != 0; ) {
        SetBorder(i, 0);
        SetBorder(i, yBoxMac + 1);
    }
    for (i = yBoxMac + 2; i-- != 0; ) {
        SetBorder(0, i);
        SetBorder(xBoxMac + 1, i);
    }
}

static void wm_update_bomb_count(int32_t bombAdjust) {
    cBombLeft += bombAdjust;
}

static int32_t wm_count_bombs(int32_t xCenter, int32_t yCenter) {
    int32_t x, y;
    int32_t cBombs = 0;

    for (y = yCenter - 1; y <= yCenter + 1; y++) {
        for (x = xCenter - 1; x <= xCenter + 1; x++) {
            if (fISBOMB(x, y)) {
                cBombs++;
            }
        }
    }
    return cBombs;
}

static int32_t wm_count_marks(int32_t xCenter, int32_t yCenter) {
    int32_t x, y;
    int32_t cMarks = 0;

    for (y = yCenter - 1; y <= yCenter + 1; y++) {
        for (x = xCenter - 1; x <= xCenter + 1; x++) {
            if (fGUESSBOMB(x, y)) {
                cMarks++;
            }
        }
    }
    return cMarks;
}

static void wm_show_bombs(int32_t iBlk) {
    int32_t x, y;

    for (y = 1; y <= yBoxMac; y++) {
        for (x = 1; x <= xBoxMac; x++) {
            if (!fVISIT(x, y)) {
                if (fISBOMB(x, y)) {
                    if (!fGUESSBOMB(x, y)) {
                        SetBlk(x, y, iBlk);
                    }
                } else if (fGUESSBOMB(x, y)) {
                    SetBlk(x, y, iBlkWrong);
                }
            }
        }
    }
}

static void wm_game_over(int32_t fWinLose) {
    fTimer = fFalse;
    iButtonCur = fWinLose ? iButtonWin : iButtonLose;
    wm_show_bombs(fWinLose ? iBlkBombUp : iBlkBombDn);
    if (fWinLose && (cBombLeft != 0)) {
        wm_update_bomb_count(-cBombLeft);
    }
    cLastTune = fWinLose ? TUNE_WINGAME : TUNE_LOSEGAME;
    SetStatusDemo;

    if (fWinLose && (Preferences.wGameType != wGameOther) &&
        (cSec < Preferences.rgTime[Preferences.wGameType])) {
        Preferences.rgTime[Preferences.wGameType] = cSec;
        cNewRecord++;
    }
}

static void wm_step_xy(int32_t x, int32_t y) {
    int32_t cBombs;
    int32_t idx = (y << 5) + x;
    uint8_t blk = rgBlk[idx];

    if ((blk & MaskVisit) ||
        ((blk &= MaskData) == iBlkMax) ||
        (blk == iBlkBombUp)) {
        return;
    }

    cBoxVisit++;
    cBombs = wm_count_bombs(x, y);
    rgBlk[idx] = (uint8_t)(MaskVisit | cBombs);

    if (cBombs != 0) {
        return;
    }

    rgStepX[iStepMac] = x;
    rgStepY[iStepMac] = y;

    if (++iStepMac == iStepMax) {
        iStepMac = 0;
    }
}

static void wm_step_box(int32_t x, int32_t y) {
    int32_t iStepCur = 0;

    iStepMac = 1;
    wm_step_xy(x, y);

    if (++iStepCur != iStepMac) {
        while (iStepCur != iStepMac) {
            x = rgStepX[iStepCur];
            y = rgStepY[iStepCur];

            wm_step_xy(x - 1, --y);
            wm_step_xy(x,     y);
            wm_step_xy(x + 1, y);

            wm_step_xy(x - 1, ++y);
            wm_step_xy(x + 1, y);

            wm_step_xy(x - 1, ++y);
            wm_step_xy(x,     y);
            wm_step_xy(x + 1, y);

            if (++iStepCur == iStepMax) {
                iStepCur = 0;
            }
        }
    }
}

static void wm_step_square(int32_t x, int32_t y) {
    if (fISBOMB(x, y)) {
        if (cBoxVisit == 0) {
            /* Authentic NT 5.1 first-click bomb relocation loop */
            int32_t xT, yT;
            for (yT = 1; yT < yBoxMac; yT++) {
                for (xT = 1; xT < xBoxMac; xT++) {
                    if (!fISBOMB(xT, yT)) {
                        IBLK(x, y) = (uint8_t)iBlkBlankUp;
                        SetBomb(xT, yT);
                        wm_step_box(x, y);
                        if (fCheckWin()) {
                            wm_game_over(fWin);
                        }
                        return;
                    }
                }
            }
        } else {
            SetBlk(x, y, iBlkExplode);
            SetVisit(x, y);
            wm_game_over(fLose);
        }
    } else {
        wm_step_box(x, y);
        if (fCheckWin()) {
            wm_game_over(fWin);
        }
    }
}

static void wm_push_box_down(int32_t x, int32_t y) {
    int32_t iBlk = iBLK(x, y);
    if (iBlk == iBlkGuessUp) {
        iBlk = iBlkGuessDn;
    } else if (iBlk == iBlkBlankUp) {
        iBlk = iBlkBlank;
    }
    SetBlk(x, y, iBlk);
}

static void wm_pop_box_up(int32_t x, int32_t y) {
    int32_t iBlk = iBLK(x, y);
    if (iBlk == iBlkGuessDn) {
        iBlk = iBlkGuessUp;
    } else if (iBlk == iBlkBlank) {
        iBlk = iBlkBlankUp;
    }
    SetBlk(x, y, iBlk);
}

static void wm_track_mouse(int32_t xNew, int32_t yNew) {
    int32_t xOld, yOld;

    if ((xNew == xCur) && (yNew == yCur)) {
        return;
    }

    xOld = xCur;
    yOld = yCur;
    xCur = xNew;
    yCur = yNew;

    if (fBlock) {
        int32_t x, y;
        int32_t fValidNew = fInRange(xNew, yNew);
        int32_t fValidOld = fInRange(xOld, yOld);

        int32_t yOldMin = wm_max(yOld - 1, 1);
        int32_t yOldMax = wm_min(yOld + 1, yBoxMac);
        int32_t yCurMin = wm_max(yCur - 1, 1);
        int32_t yCurMax = wm_min(yCur + 1, yBoxMac);
        int32_t xOldMin = wm_max(xOld - 1, 1);
        int32_t xOldMax = wm_min(xOld + 1, xBoxMac);
        int32_t xCurMin = wm_max(xCur - 1, 1);
        int32_t xCurMax = wm_min(xCur + 1, xBoxMac);

        if (fValidOld) {
            for (y = yOldMin; y <= yOldMax; y++) {
                for (x = xOldMin; x <= xOldMax; x++) {
                    if (!fVISIT(x, y)) {
                        wm_pop_box_up(x, y);
                    }
                }
            }
        }
        if (fValidNew) {
            for (y = yCurMin; y <= yCurMax; y++) {
                for (x = xCurMin; x <= xCurMax; x++) {
                    if (!fVISIT(x, y)) {
                        wm_push_box_down(x, y);
                    }
                }
            }
        }
    } else {
        if (fInRange(xOld, yOld) && !fVISIT(xOld, yOld)) {
            wm_pop_box_up(xOld, yOld);
        }
        if (fInRange(xNew, yNew) && fValidStep(xNew, yNew)) {
            wm_push_box_down(xCur, yCur);
        }
    }
}

static void wm_step_block(int32_t xCenter, int32_t yCenter) {
    int32_t x, y;
    int32_t fLost = fFalse;

    if ((!fVISIT(xCenter, yCenter)) ||
        (iBLK(xCenter, yCenter) != wm_count_marks(xCenter, yCenter))) {
        wm_track_mouse(-2, -2);
        return;
    }

    for (y = yCenter - 1; y <= yCenter + 1; y++) {
        for (x = xCenter - 1; x <= xCenter + 1; x++) {
            if (!fGUESSBOMB(x, y) && fISBOMB(x, y)) {
                fLost = fTrue;
                SetBlk(x, y, iBlkExplode);
                SetVisit(x, y);
            } else {
                wm_step_box(x, y);
            }
        }
    }

    if (fLost) {
        wm_game_over(fLose);
    } else if (fCheckWin()) {
        wm_game_over(fWin);
    }
}

static void wm_start_game(void) {
    int32_t x, y;

    fTimer = fFalse;
    fOldTimerStatus = fFalse;
    fBlock = fFalse;
    xCur = -1;
    yCur = -1;

    xBoxMac = Preferences.Width;
    yBoxMac = Preferences.Height;

    wm_clear_field();
    iButtonCur = iButtonHappy;

    cBombStart = Preferences.Mines;
    if (cBombStart < 1) {
        cBombStart = 1;
    }
    if (cBombStart >= xBoxMac * yBoxMac) {
        cBombStart = xBoxMac * yBoxMac - 1;
    }

    do {
        do {
            x = wm_Rnd(xBoxMac) + 1;
            y = wm_Rnd(yBoxMac) + 1;
        } while (fISBOMB(x, y));

        SetBomb(x, y);
    } while (--cBombStart);

    cSec = 0;
    cBombStart = Preferences.Mines;
    cBombLeft = cBombStart;
    cBoxVisit = 0;
    cBoxVisitMac = (xBoxMac * yBoxMac) - cBombLeft;
    cLastTune = 0;
    SetStatusPlay;
    wm_calc_window();
}

/* ---- Exported WASM API ---- */

WASM_EXPORT void wm_init(uint32_t seed) {
    wm_srand(seed);

    Preferences.wGameType = wGameBegin;
    Preferences.Mines = rgLevelData[wGameBegin][0];
    Preferences.Height = rgLevelData[wGameBegin][1];
    Preferences.Width = rgLevelData[wGameBegin][2];
    Preferences.xWindow = 80;
    Preferences.yWindow = 80;
    Preferences.fSound = 0;
    Preferences.fMark = fTrue;
    Preferences.fTick = fFalse;
    Preferences.fMenu = fmenuAlwaysOn;
    Preferences.fColor = fTrue;
    Preferences.rgTime[wGameBegin] = 999;
    Preferences.rgTime[wGameInter] = 999;
    Preferences.rgTime[wGameExpert] = 999;
    wm_copy_anon(Preferences.szBegin);
    wm_copy_anon(Preferences.szInter);
    wm_copy_anon(Preferences.szExpert);

    iXYZZY = 0;
    cNewRecord = 0;
    cTimerStartCount = 0;

    wm_start_game();
}

WASM_EXPORT void wm_set_seed(uint32_t seed) {
    wm_srand(seed);
}

WASM_EXPORT int32_t wm_rand_next(int32_t rndMax) {
    return wm_Rnd(rndMax);
}

WASM_EXPORT void wm_set_difficulty(int32_t level) {
    if (level < wGameBegin || level > wGameExpert) {
        return;
    }
    Preferences.wGameType = (uint16_t)level;
    Preferences.Mines = rgLevelData[level][0];
    Preferences.Height = rgLevelData[level][1];
    Preferences.Width = rgLevelData[level][2];
    wm_start_game();
}

/* Matches winmine.c PrefDlgProc clamping rules exactly */
WASM_EXPORT void wm_set_custom(int32_t width, int32_t height, int32_t mines) {
    int32_t maxMines;

    height = wm_max(MINHEIGHT, wm_min(MAXHEIGHT, height));
    width  = wm_max(MINWIDTH,  wm_min(MAXWIDTH,  width));
    maxMines = wm_min(MAXMINES, (height - 1) * (width - 1));
    mines  = wm_max(MINMINES,  wm_min(maxMines, mines));

    Preferences.wGameType = wGameOther;
    Preferences.Height = height;
    Preferences.Width = width;
    Preferences.Mines = mines;
    wm_start_game();
}

WASM_EXPORT void wm_set_marks(int32_t fMark) {
    Preferences.fMark = fMark ? fTrue : fFalse;
}

WASM_EXPORT void wm_start_game_api(void) {
    wm_start_game();
}

WASM_EXPORT void wm_clear_field_api(void) {
    wm_clear_field();
}

WASM_EXPORT int32_t wm_count_bombs_at(int32_t x, int32_t y) {
    if (!fInRange(x, y)) {
        return 0;
    }
    return wm_count_bombs(x, y);
}

WASM_EXPORT int32_t wm_count_marks_at(int32_t x, int32_t y) {
    if (!fInRange(x, y)) {
        return 0;
    }
    return wm_count_marks(x, y);
}

/* Direct left-click reveal helper (combines TrackMouse + DoButton1Up) */
WASM_EXPORT int32_t wm_click(int32_t x, int32_t y) {
    if (!fStatusPlay || !fInRange(x, y)) {
        return iButtonCur;
    }
    fBlock = fFalse;
    xCur = x;
    yCur = y;

    if ((cBoxVisit == 0) && (cSec == 0)) {
        cLastTune = TUNE_TICK;
        cSec++;
        fTimer = fTrue;
        cTimerStartCount++;
    }

    if (fValidStep(xCur, yCur)) {
        wm_step_square(xCur, yCur);
    }
    return iButtonCur;
}

/* Chorded reveal (both buttons / middle click) */
WASM_EXPORT int32_t wm_chord(int32_t x, int32_t y) {
    if (!fStatusPlay || !fInRange(x, y)) {
        return iButtonCur;
    }
    fBlock = fTrue;
    xCur = x;
    yCur = y;
    wm_step_block(xCur, yCur);
    fBlock = fFalse;
    return iButtonCur;
}

/* Right-click flag / question mark / clear cycle (MakeGuess) */
WASM_EXPORT int32_t wm_make_guess(int32_t x, int32_t y) {
    int32_t iBlk;

    if (!fStatusPlay || !fInRange(x, y)) {
        return -1;
    }
    if (fVISIT(x, y)) {
        return iBLK(x, y);
    }

    if (fGUESSBOMB(x, y)) {
        iBlk = Preferences.fMark ? iBlkGuessUp : iBlkBlankUp;
        wm_update_bomb_count(+1);
    } else if (fGUESSMARK(x, y)) {
        iBlk = iBlkBlankUp;
    } else {
        iBlk = iBlkBombUp;
        wm_update_bomb_count(-1);
    }

    SetBlk(x, y, iBlk);

    if (fGUESSBOMB(x, y) && fCheckWin()) {
        wm_game_over(fWin);
    }
    return iBLK(x, y);
}

WASM_EXPORT void wm_track_mouse_api(int32_t x, int32_t y, int32_t blockMode) {
    fBlock = blockMode ? fTrue : fFalse;
    wm_track_mouse(x, y);
}

WASM_EXPORT void wm_do_timer(void) {
    if (fTimer && (cSec < 999)) {
        cSec++;
        cLastTune = TUNE_TICK;
    }
}

WASM_EXPORT void wm_pause_game(void) {
    if (!fStatusPause) {
        fOldTimerStatus = fTimer;
    }
    if (fStatusPlay) {
        fTimer = fFalse;
    }
    SetStatusPause;
}

WASM_EXPORT void wm_resume_game(void) {
    if (fStatusPlay) {
        fTimer = fOldTimerStatus;
    }
    ClrStatusPause;
}

WASM_EXPORT void wm_reset_best_times(void) {
    Preferences.rgTime[wGameBegin] = 999;
    Preferences.rgTime[wGameInter] = 999;
    Preferences.rgTime[wGameExpert] = 999;
    wm_copy_anon(Preferences.szBegin);
    wm_copy_anon(Preferences.szInter);
    wm_copy_anon(Preferences.szExpert);
    cNewRecord = 0;
}

/* XYZZY cheat state machine from winmine.c */
WASM_EXPORT int32_t wm_xyzzy_key(uint32_t vkCode) {
    if (vkCode == 0x10u) { /* VK_SHIFT */
        if (iXYZZY >= cchXYZZY) {
            iXYZZY ^= 20;
        }
    } else if (iXYZZY < cchXYZZY) {
        iXYZZY = (szXYZZY[iXYZZY] == (uint8_t)vkCode) ? (iXYZZY + 1) : 0;
    }
    return iXYZZY;
}

WASM_EXPORT int32_t wm_xyzzy_pixel(int32_t x, int32_t y, int32_t ctrlDown) {
    if (iXYZZY == 0 || !fInRange(x, y)) {
        return -1;
    }
    if ((iXYZZY == cchXYZZY && ctrlDown) || (iXYZZY > cchXYZZY)) {
        return fISBOMB(x, y) ? 0x000000 : 0xFFFFFF;
    }
    return -1;
}

/* ---- Coordinate hit-testing matching main.h ---- */

WASM_EXPORT int32_t wm_xbox_from_xpos(int32_t xpos) {
    return xBoxFromXpos(xpos);
}

WASM_EXPORT int32_t wm_ybox_from_ypos(int32_t ypos) {
    return yBoxFromYpos(ypos);
}

/* ---- State getters ---- */

WASM_EXPORT int32_t wm_get_width(void)       { return xBoxMac; }
WASM_EXPORT int32_t wm_get_height(void)      { return yBoxMac; }
WASM_EXPORT int32_t wm_get_dx_window(void)   { return dxWindow; }
WASM_EXPORT int32_t wm_get_dy_window(void)   { return dyWindow; }
WASM_EXPORT int32_t wm_get_game_type(void)   { return (int32_t)Preferences.wGameType; }
WASM_EXPORT int32_t wm_get_mines(void)       { return cBombStart; }
WASM_EXPORT int32_t wm_get_bombs_left(void)  { return cBombLeft; }
WASM_EXPORT int32_t wm_get_visited(void)     { return cBoxVisit; }
WASM_EXPORT int32_t wm_get_visit_max(void)   { return cBoxVisitMac; }
WASM_EXPORT int32_t wm_get_seconds(void)     { return cSec; }
WASM_EXPORT int32_t wm_get_button(void)      { return iButtonCur; }
WASM_EXPORT int32_t wm_get_status(void)      { return fStatus; }
WASM_EXPORT int32_t wm_get_timer_on(void)    { return fTimer; }
WASM_EXPORT int32_t wm_get_last_tune(void)   { return (int32_t)cLastTune; }
WASM_EXPORT int32_t wm_get_new_records(void) { return (int32_t)cNewRecord; }
WASM_EXPORT int32_t wm_get_best_time(int32_t level) {
    if (level < wGameBegin || level > wGameExpert) {
        return 999;
    }
    return Preferences.rgTime[level];
}

/* Cell inspection */
WASM_EXPORT uint32_t wm_get_raw_cell(int32_t x, int32_t y) {
    if (x < 0 || y < 0 || x >= 32 || y >= 27) {
        return iBlkMax;
    }
    return (uint32_t)IBLK(x, y);
}

WASM_EXPORT int32_t wm_get_blk(int32_t x, int32_t y) {
    if (x < 0 || y < 0 || x >= 32 || y >= 27) {
        return iBlkMax;
    }
    return iBLK(x, y);
}

WASM_EXPORT int32_t wm_is_bomb(int32_t x, int32_t y) {
    if (!fInRange(x, y)) {
        return 0;
    }
    return fISBOMB(x, y) ? 1 : 0;
}

WASM_EXPORT int32_t wm_is_visited(int32_t x, int32_t y) {
    if (!fInRange(x, y)) {
        return 0;
    }
    return fVISIT(x, y) ? 1 : 0;
}

WASM_EXPORT uint8_t *wm_get_grid_ptr(void) {
    return rgBlk;
}
