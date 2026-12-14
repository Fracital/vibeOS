/*
 * Windows XP Calculator (calc.exe, NT 5.1)
 * C11 reference implementation for 1:1 Rust port.
 *
 * Covers:
 * - Exact Win32 WM_* messages, VK_* virtual keys, and NT 5.1 calc.exe IDC_* / IDM_* IDs
 * - Exact RT_DIALOG DLU geometry tables (Dialogs 101 Scientific, 102 Standard,
 *   103 Statistics Box, 104 Long Operation) and Win32 MapDialogRect / MulDiv math
 * - Control visibility, enabled-state gating, and pixel hit-testing
 * - Standard (immediate execution) and Scientific (operator precedence + 25-level parens)
 * - Hex / Dec / Oct / Bin radices and Qword / Dword / Word / Byte integer masking
 * - Deg / Rad / Grad trig, Inv / Hyp modifiers, dms, ln/exp, log/10^x, x^y, x^2, x^3, n!, 1/x, Int, Not, Lsh
 * - Memory register (MC, MR, MS, M+) and Statistics Box (Sta, Dat, Ave, Sum, s, CD, CAD, LOAD, RET)
 * - Display formatting with digit grouping and WndProc message dispatch
 */

#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* ------------------------------------------------------------------------- */
/* Win32 message and virtual key constants                                   */
/* ------------------------------------------------------------------------- */

#define CALC_WM_CREATE      0x0001u
#define CALC_WM_DESTROY     0x0002u
#define CALC_WM_SIZE        0x0005u
#define CALC_WM_CLOSE       0x0010u
#define CALC_WM_KEYDOWN     0x0100u
#define CALC_WM_CHAR        0x0102u
#define CALC_WM_INITDIALOG  0x0110u
#define CALC_WM_COMMAND     0x0111u
#define CALC_WM_LBUTTONDOWN 0x0201u
#define CALC_WM_COPY        0x0301u
#define CALC_WM_PASTE       0x0302u

#define CALC_VK_BACK        0x08u
#define CALC_VK_RETURN      0x0Du
#define CALC_VK_ESCAPE      0x1Bu
#define CALC_VK_DELETE      0x2Eu
#define CALC_VK_F2          0x71u
#define CALC_VK_F3          0x72u
#define CALC_VK_F4          0x73u
#define CALC_VK_F5          0x74u
#define CALC_VK_F6          0x75u
#define CALC_VK_F7          0x76u
#define CALC_VK_F8          0x77u
#define CALC_VK_F9          0x78u
#define CALC_VK_F12         0x7Bu

/* ------------------------------------------------------------------------- */
/* NT 5.1 calc.exe dialog, menu, and control resource IDs                    */
/* ------------------------------------------------------------------------- */

#define IDD_CALC_SCIENTIFIC 101u
#define IDD_CALC_STANDARD   102u
#define IDD_CALC_STATISTICS 103u
#define IDD_CALC_LONG_OP    104u

#define IDC_SIGN            80u
#define IDC_CLEAR           81u
#define IDC_CE              82u
#define IDC_BACKSPACE       83u
#define IDC_STA             84u
#define IDC_PNT             85u
#define IDC_AND             86u
#define IDC_OR              87u
#define IDC_XOR             88u
#define IDC_LSH             89u
#define IDC_DIV             90u
#define IDC_MUL             91u
#define IDC_ADD             92u
#define IDC_SUB             93u
#define IDC_MOD             94u
#define IDC_PWR             95u
#define IDC_CHOP            96u
#define IDC_COM             97u
#define IDC_SIN             98u
#define IDC_COS             99u
#define IDC_TAN             100u
#define IDC_LN              101u
#define IDC_LOG             102u
#define IDC_SQRT            103u
#define IDC_SQR             104u
#define IDC_CUB             105u
#define IDC_FAC             106u
#define IDC_REC             107u
#define IDC_DMS             108u
#define IDC_PERCENT         109u
#define IDC_FE              110u
#define IDC_PI              111u
#define IDC_EQU             112u
#define IDC_MC              113u
#define IDC_MR              114u
#define IDC_MS              115u
#define IDC_MPLUS           116u
#define IDC_EXP             117u
#define IDC_AVE             118u
#define IDC_SUM             119u
#define IDC_DEV             120u
#define IDC_DATA            121u
#define IDC_OPENP           122u
#define IDC_CLOSEP          123u
#define IDC_0               124u
#define IDC_1               125u
#define IDC_2               126u
#define IDC_3               127u
#define IDC_4               128u
#define IDC_5               129u
#define IDC_6               130u
#define IDC_7               131u
#define IDC_8               132u
#define IDC_9               133u
#define IDC_A               134u
#define IDC_B               135u
#define IDC_C               136u
#define IDC_D               137u
#define IDC_E               138u
#define IDC_F               139u
#define IDC_INV             140u
#define IDC_HYP             141u

#define IDM_COPY            300u
#define IDM_PASTE           301u
#define IDM_ABOUT           302u
#define IDM_DIGIT_GROUPING  303u
#define IDM_SCIENTIFIC      304u
#define IDM_STANDARD        305u
#define IDC_HEX             306u
#define IDC_DEC             307u
#define IDC_OCT             308u
#define IDC_BIN             309u
#define IDC_QWORD           310u
#define IDC_DWORD           311u
#define IDC_WORD            312u
#define IDC_BYTE            313u
#define IDC_DEG             314u
#define IDC_RAD             315u
#define IDC_GRAD            316u
#define IDM_HELP_TOPICS     317u

#define IDC_MEM_IND         401u
#define IDC_PAREN_IND       402u
#define IDC_DISPLAY         403u
#define IDC_STAT_CD         404u
#define IDC_STAT_CAD        405u
#define IDC_STAT_LIST       407u
#define IDC_STAT_COUNT      408u
#define IDC_STAT_NLABEL     409u
#define IDC_STAT_LOAD       410u
#define IDC_STAT_RET        411u
#define IDC_SENTINEL        1000u
#define IDC_STATIC_NONE     0xFFFFFFFFu

/* ------------------------------------------------------------------------- */
/* Engine limits and math constants                                          */
/* ------------------------------------------------------------------------- */

#define CALC_PI             3.14159265358979323846
#define CALC_TWO_PI         6.28318530717958647692
#define CALC_MAX_PARENS     25u
#define CALC_MAX_OPS        64u
#define CALC_MAX_STATS      256u
#define CALC_MAX_INPUT      64u
#define CALC_MAX_DISPLAY    128u

#define CALC_DLU_DEFAULT_X  6
#define CALC_DLU_DEFAULT_Y  13

/* ------------------------------------------------------------------------- */
/* Enumerations                                                              */
/* ------------------------------------------------------------------------- */

typedef enum CalcMode {
    CALC_MODE_STANDARD = 0,
    CALC_MODE_SCIENTIFIC = 1
} CalcMode;

typedef enum CalcRadix {
    CALC_RADIX_BIN = 2,
    CALC_RADIX_OCT = 8,
    CALC_RADIX_DEC = 10,
    CALC_RADIX_HEX = 16
} CalcRadix;

typedef enum CalcWordWidth {
    CALC_WIDTH_BYTE = 8,
    CALC_WIDTH_WORD = 16,
    CALC_WIDTH_DWORD = 32,
    CALC_WIDTH_QWORD = 64
} CalcWordWidth;

typedef enum CalcAngleMode {
    CALC_ANGLE_DEG = 0,
    CALC_ANGLE_RAD = 1,
    CALC_ANGLE_GRAD = 2
} CalcAngleMode;

typedef enum CalcError {
    CALC_ERR_NONE = 0,
    CALC_ERR_DIV_ZERO = 1,
    CALC_ERR_INVALID_INPUT = 2,
    CALC_ERR_OVERFLOW = 3
} CalcError;

typedef enum CalcBinaryOp {
    CALC_OP_NONE = 0,
    CALC_OP_OR = 1,
    CALC_OP_XOR = 2,
    CALC_OP_AND = 3,
    CALC_OP_ADD = 4,
    CALC_OP_SUB = 5,
    CALC_OP_MUL = 6,
    CALC_OP_DIV = 7,
    CALC_OP_MOD = 8,
    CALC_OP_LSH = 9,
    CALC_OP_RSH = 10,
    CALC_OP_PWR = 11,
    CALC_OP_ROOT = 12
} CalcBinaryOp;

typedef enum CalcControlKind {
    CALC_CTRL_EDIT = 0,
    CALC_CTRL_BUTTON = 1,
    CALC_CTRL_CHECKBOX = 2,
    CALC_CTRL_RADIO = 3,
    CALC_CTRL_GROUPBOX = 4,
    CALC_CTRL_STATIC = 5,
    CALC_CTRL_LISTBOX = 6
} CalcControlKind;

/* ------------------------------------------------------------------------- */
/* DLU layout types                                                          */
/* ------------------------------------------------------------------------- */

typedef struct CalcDluUnits {
    int32_t base_x;
    int32_t base_y;
} CalcDluUnits;

typedef struct CalcDluRect {
    int32_t x;
    int32_t y;
    int32_t cx;
    int32_t cy;
} CalcDluRect;

typedef struct CalcPxRect {
    int32_t left;
    int32_t top;
    int32_t right;
    int32_t bottom;
} CalcPxRect;

typedef struct CalcControlSpec {
    uint32_t id;
    CalcControlKind kind;
    const char *text;
    int32_t x;
    int32_t y;
    int32_t cx;
    int32_t cy;
} CalcControlSpec;

typedef struct CalcDialogSpec {
    uint32_t res_id;
    const char *title;
    int32_t cx;
    int32_t cy;
    const CalcControlSpec *controls;
    uint32_t control_count;
} CalcDialogSpec;

/* ------------------------------------------------------------------------- */
/* Exact NT 5.1 calc.exe RT_DIALOG control tables                            */
/* ------------------------------------------------------------------------- */

static const CalcControlSpec CALC_DIALOG_101_CONTROLS[] = {
    { IDC_DISPLAY,     CALC_CTRL_EDIT,     "",          5,   1, 305, 14 },
    { IDC_HYP,         CALC_CTRL_CHECKBOX, "Hyp",      49,  41,  34, 10 },
    { IDC_INV,         CALC_CTRL_CHECKBOX, "Inv",       8,  41,  34, 10 },
    { IDC_STATIC_NONE, CALC_CTRL_GROUPBOX, "",          5,  34,  84, 20 },
    { IDC_STA,         CALC_CTRL_BUTTON,   "Sta",       5,  60,  24, 18 },
    { IDC_HEX,         CALC_CTRL_RADIO,    "Hex",       8,  21,  30, 10 },
    { IDC_DEC,         CALC_CTRL_RADIO,    "Dec",      41,  21,  30, 10 },
    { IDC_OCT,         CALC_CTRL_RADIO,    "Oct",      74,  21,  30, 10 },
    { IDC_BIN,         CALC_CTRL_RADIO,    "Bin",     107,  21,  30, 10 },
    { IDC_STATIC_NONE, CALC_CTRL_GROUPBOX, "",          5,  14, 141, 20 },
    { IDC_STATIC_NONE, CALC_CTRL_GROUPBOX, "",        147,  14, 163, 20 },
    { IDC_DEG,         CALC_CTRL_RADIO,    "Degrees", 150,  21,  41, 10 },
    { IDC_RAD,         CALC_CTRL_RADIO,    "Radians", 204,  21,  41, 10 },
    { IDC_GRAD,        CALC_CTRL_RADIO,    "Grads",   258,  21,  41, 10 },
    { IDC_QWORD,       CALC_CTRL_RADIO,    "Qword",   150,  21,  38, 10 },
    { IDC_DWORD,       CALC_CTRL_RADIO,    "Dword",   190,  21,  38, 10 },
    { IDC_WORD,        CALC_CTRL_RADIO,    "Word",    230,  21,  38, 10 },
    { IDC_BYTE,        CALC_CTRL_RADIO,    "Byte",    270,  21,  38, 10 },
    { IDC_AVE,         CALC_CTRL_BUTTON,   "Ave",       5,  80,  24, 18 },
    { IDC_SUM,         CALC_CTRL_BUTTON,   "Sum",       5, 100,  24, 18 },
    { IDC_DEV,         CALC_CTRL_BUTTON,   "s",         5, 120,  24, 18 },
    { IDC_DATA,        CALC_CTRL_BUTTON,   "Dat",       5, 140,  24, 18 },
    { IDC_FE,          CALC_CTRL_BUTTON,   "F-E",      38,  60,  24, 18 },
    { IDC_DMS,         CALC_CTRL_BUTTON,   "dms",      38,  80,  24, 18 },
    { IDC_SIN,         CALC_CTRL_BUTTON,   "sin",      38, 100,  24, 18 },
    { IDC_COS,         CALC_CTRL_BUTTON,   "cos",      38, 120,  24, 18 },
    { IDC_TAN,         CALC_CTRL_BUTTON,   "tan",      38, 140,  24, 18 },
    { IDC_OPENP,       CALC_CTRL_BUTTON,   "(",        64,  60,  24, 18 },
    { IDC_EXP,         CALC_CTRL_BUTTON,   "Exp",      64,  80,  24, 18 },
    { IDC_PWR,         CALC_CTRL_BUTTON,   "x^y",      64, 100,  24, 18 },
    { IDC_CUB,         CALC_CTRL_BUTTON,   "x^3",      64, 120,  24, 18 },
    { IDC_SQR,         CALC_CTRL_BUTTON,   "x^2",      64, 140,  24, 18 },
    { IDC_CLOSEP,      CALC_CTRL_BUTTON,   ")",        90,  60,  24, 18 },
    { IDC_LN,          CALC_CTRL_BUTTON,   "ln",       90,  80,  24, 18 },
    { IDC_LOG,         CALC_CTRL_BUTTON,   "log",      90, 100,  24, 18 },
    { IDC_FAC,         CALC_CTRL_BUTTON,   "n!",       90, 120,  24, 18 },
    { IDC_REC,         CALC_CTRL_BUTTON,   "1/x",      90, 140,  24, 18 },
    { IDC_MC,          CALC_CTRL_BUTTON,   "MC",      123,  60,  24, 18 },
    { IDC_MR,          CALC_CTRL_BUTTON,   "MR",      123,  80,  24, 18 },
    { IDC_MS,          CALC_CTRL_BUTTON,   "MS",      123, 100,  24, 18 },
    { IDC_MPLUS,       CALC_CTRL_BUTTON,   "M+",      123, 120,  24, 18 },
    { IDC_PI,          CALC_CTRL_BUTTON,   "pi",      123, 140,  24, 18 },
    { IDC_7,           CALC_CTRL_BUTTON,   "7",       156,  60,  24, 18 },
    { IDC_4,           CALC_CTRL_BUTTON,   "4",       156,  80,  24, 18 },
    { IDC_1,           CALC_CTRL_BUTTON,   "1",       156, 100,  24, 18 },
    { IDC_0,           CALC_CTRL_BUTTON,   "0",       156, 120,  24, 18 },
    { IDC_A,           CALC_CTRL_BUTTON,   "A",       156, 140,  24, 18 },
    { IDC_8,           CALC_CTRL_BUTTON,   "8",       182,  60,  24, 18 },
    { IDC_5,           CALC_CTRL_BUTTON,   "5",       182,  80,  24, 18 },
    { IDC_2,           CALC_CTRL_BUTTON,   "2",       182, 100,  24, 18 },
    { IDC_SIGN,        CALC_CTRL_BUTTON,   "+/-",     182, 120,  24, 18 },
    { IDC_B,           CALC_CTRL_BUTTON,   "B",       182, 140,  24, 18 },
    { IDC_9,           CALC_CTRL_BUTTON,   "9",       208,  60,  24, 18 },
    { IDC_6,           CALC_CTRL_BUTTON,   "6",       208,  80,  24, 18 },
    { IDC_3,           CALC_CTRL_BUTTON,   "3",       208, 100,  24, 18 },
    { IDC_PNT,         CALC_CTRL_BUTTON,   ".",       208, 120,  24, 18 },
    { IDC_C,           CALC_CTRL_BUTTON,   "C",       208, 140,  24, 18 },
    { IDC_DIV,         CALC_CTRL_BUTTON,   "/",       234,  60,  24, 18 },
    { IDC_MUL,         CALC_CTRL_BUTTON,   "*",       234,  80,  24, 18 },
    { IDC_SUB,         CALC_CTRL_BUTTON,   "-",       234, 100,  24, 18 },
    { IDC_ADD,         CALC_CTRL_BUTTON,   "+",       234, 120,  24, 18 },
    { IDC_D,           CALC_CTRL_BUTTON,   "D",       234, 140,  24, 18 },
    { IDC_MOD,         CALC_CTRL_BUTTON,   "Mod",     260,  60,  24, 18 },
    { IDC_OR,          CALC_CTRL_BUTTON,   "OR",      260,  80,  24, 18 },
    { IDC_LSH,         CALC_CTRL_BUTTON,   "Lsh",     260, 100,  24, 18 },
    { IDC_EQU,         CALC_CTRL_BUTTON,   "=",       260, 120,  24, 18 },
    { IDC_E,           CALC_CTRL_BUTTON,   "E",       260, 140,  24, 18 },
    { IDC_AND,         CALC_CTRL_BUTTON,   "And",     286,  60,  24, 18 },
    { IDC_XOR,         CALC_CTRL_BUTTON,   "Xor",     286,  80,  24, 18 },
    { IDC_COM,         CALC_CTRL_BUTTON,   "Not",     286, 100,  24, 18 },
    { IDC_CHOP,        CALC_CTRL_BUTTON,   "Int",     286, 120,  24, 18 },
    { IDC_F,           CALC_CTRL_BUTTON,   "F",       286, 140,  24, 18 },
    { IDC_BACKSPACE,   CALC_CTRL_BUTTON,   "Backspace", 177, 38, 43, 18 },
    { IDC_CE,          CALC_CTRL_BUTTON,   "CE",      222,  38,  43, 18 },
    { IDC_CLEAR,       CALC_CTRL_BUTTON,   "C",       267,  38,  43, 18 },
    { IDC_MEM_IND,     CALC_CTRL_STATIC,   "",        126,  38,  18, 16 },
    { IDC_PAREN_IND,   CALC_CTRL_STATIC,   "",         93,  38,  18, 16 },
    { IDC_SENTINEL,    CALC_CTRL_STATIC,   "",          0, 162,   1,  1 }
};

static const CalcControlSpec CALC_DIALOG_102_CONTROLS[] = {
    { IDC_DISPLAY,     CALC_CTRL_EDIT,     "",          5,   1, 159, 14 },
    { IDC_MC,          CALC_CTRL_BUTTON,   "MC",        5,  45,  24, 18 },
    { IDC_MR,          CALC_CTRL_BUTTON,   "MR",        5,  65,  24, 18 },
    { IDC_MS,          CALC_CTRL_BUTTON,   "MS",        5,  85,  24, 18 },
    { IDC_MPLUS,       CALC_CTRL_BUTTON,   "M+",        5, 105,  24, 18 },
    { IDC_7,           CALC_CTRL_BUTTON,   "7",        36,  45,  24, 18 },
    { IDC_4,           CALC_CTRL_BUTTON,   "4",        36,  65,  24, 18 },
    { IDC_1,           CALC_CTRL_BUTTON,   "1",        36,  85,  24, 18 },
    { IDC_0,           CALC_CTRL_BUTTON,   "0",        36, 105,  24, 18 },
    { IDC_8,           CALC_CTRL_BUTTON,   "8",        62,  45,  24, 18 },
    { IDC_5,           CALC_CTRL_BUTTON,   "5",        62,  65,  24, 18 },
    { IDC_2,           CALC_CTRL_BUTTON,   "2",        62,  85,  24, 18 },
    { IDC_SIGN,        CALC_CTRL_BUTTON,   "+/-",      62, 105,  24, 18 },
    { IDC_9,           CALC_CTRL_BUTTON,   "9",        88,  45,  24, 18 },
    { IDC_6,           CALC_CTRL_BUTTON,   "6",        88,  65,  24, 18 },
    { IDC_3,           CALC_CTRL_BUTTON,   "3",        88,  85,  24, 18 },
    { IDC_PNT,         CALC_CTRL_BUTTON,   ".",        88, 105,  24, 18 },
    { IDC_DIV,         CALC_CTRL_BUTTON,   "/",       114,  45,  24, 18 },
    { IDC_MUL,         CALC_CTRL_BUTTON,   "*",       114,  65,  24, 18 },
    { IDC_SUB,         CALC_CTRL_BUTTON,   "-",       114,  85,  24, 18 },
    { IDC_ADD,         CALC_CTRL_BUTTON,   "+",       114, 105,  24, 18 },
    { IDC_EQU,         CALC_CTRL_BUTTON,   "=",       140, 105,  24, 18 },
    { IDC_BACKSPACE,   CALC_CTRL_BUTTON,   "Backspace", 36, 23,  42, 18 },
    { IDC_CE,          CALC_CTRL_BUTTON,   "CE",       80,  23,  41, 18 },
    { IDC_CLEAR,       CALC_CTRL_BUTTON,   "C",       123,  23,  41, 18 },
    { IDC_MEM_IND,     CALC_CTRL_STATIC,   "",          8,  24,  18, 16 },
    { IDC_REC,         CALC_CTRL_BUTTON,   "1/x",     140,  85,  24, 18 },
    { IDC_SQRT,        CALC_CTRL_BUTTON,   "sqrt",    140,  45,  24, 18 },
    { IDC_PERCENT,     CALC_CTRL_BUTTON,   "%",       140,  65,  24, 18 },
    { IDC_SENTINEL,    CALC_CTRL_STATIC,   "",          0, 127,   1,  1 }
};

static const CalcControlSpec CALC_DIALOG_103_CONTROLS[] = {
    { IDC_STAT_LIST,   CALC_CTRL_LISTBOX,  "",          3,   3, 140, 50 },
    { IDC_STAT_RET,    CALC_CTRL_BUTTON,   "&RET",      4,  58,  28, 14 },
    { IDC_STAT_LOAD,   CALC_CTRL_BUTTON,   "&LOAD",    40,  58,  28, 14 },
    { IDC_STAT_CD,     CALC_CTRL_BUTTON,   "&CD",      76,  58,  28, 14 },
    { IDC_STAT_CAD,    CALC_CTRL_BUTTON,   "C&AD",    112,  58,  28, 14 },
    { IDC_STAT_NLABEL, CALC_CTRL_STATIC,   "n=",        0,  76,  74,  8 },
    { IDC_STAT_COUNT,  CALC_CTRL_STATIC,   "0",        74,  76,  32,  8 }
};

static const CalcControlSpec CALC_DIALOG_104_CONTROLS[] = {
    { IDC_STATIC_NONE, CALC_CTRL_STATIC,   "#32515",    6,   6,  20, 20 },
    { IDC_STATIC_NONE, CALC_CTRL_STATIC,   "The requested operation may take a very long time to complete.", 34, 4, 198, 20 },
    { IDC_STATIC_NONE, CALC_CTRL_STATIC,   "Do you want to let the calculation continue, or stop the operation now?", 34, 31, 198, 20 },
    { 4u,              CALC_CTRL_BUTTON,   "&Continue", 73, 52,  40, 14 },
    { 2u,              CALC_CTRL_BUTTON,   "&Stop",    119, 52,  40, 14 }
};

static const CalcDialogSpec CALC_DIALOG_101_SCIENTIFIC = {
    IDD_CALC_SCIENTIFIC, "Calculator", 316, 164,
    CALC_DIALOG_101_CONTROLS,
    (uint32_t)(sizeof(CALC_DIALOG_101_CONTROLS) / sizeof(CALC_DIALOG_101_CONTROLS[0]))
};

static const CalcDialogSpec CALC_DIALOG_102_STANDARD = {
    IDD_CALC_STANDARD, "Calculator", 169, 129,
    CALC_DIALOG_102_CONTROLS,
    (uint32_t)(sizeof(CALC_DIALOG_102_CONTROLS) / sizeof(CALC_DIALOG_102_CONTROLS[0]))
};

static const CalcDialogSpec CALC_DIALOG_103_STATISTICS = {
    IDD_CALC_STATISTICS, "Statistics Box", 146, 86,
    CALC_DIALOG_103_CONTROLS,
    (uint32_t)(sizeof(CALC_DIALOG_103_CONTROLS) / sizeof(CALC_DIALOG_103_CONTROLS[0]))
};

static const CalcDialogSpec CALC_DIALOG_104_LONG_OP = {
    IDD_CALC_LONG_OP, "Calculator", 240, 70,
    CALC_DIALOG_104_CONTROLS,
    (uint32_t)(sizeof(CALC_DIALOG_104_CONTROLS) / sizeof(CALC_DIALOG_104_CONTROLS[0]))
};

/* ------------------------------------------------------------------------- */
/* Calculator state machine structures                                       */
/* ------------------------------------------------------------------------- */

typedef struct CalcOpFrame {
    double operand;
    CalcBinaryOp op;
    uint8_t paren_depth;
} CalcOpFrame;

typedef struct CalcXpState {
    CalcMode mode;
    CalcRadix radix;
    CalcWordWidth word_width;
    CalcAngleMode angle_mode;
    CalcError error;

    bool inv;
    bool hyp;
    bool sci_notation;
    bool digit_grouping;

    double current;
    uint64_t int_value;

    /* Text entry buffer for active user input */
    bool entering;
    bool has_decimal;
    bool in_exponent;
    bool exp_negative;
    int32_t exp_value;
    uint32_t exp_digits;
    char input_buf[CALC_MAX_INPUT];
    uint32_t input_len;

    /* Operator and parenthesis stack */
    CalcOpFrame op_stack[CALC_MAX_OPS];
    uint32_t op_depth;
    uint8_t paren_depth;
    bool op_just_pressed;

    /* Repeated equals state */
    CalcBinaryOp last_op;
    double last_rhs;
    bool has_last_op;

    /* Memory register */
    double memory;
    bool has_memory;

    /* Statistics Box state */
    bool stat_open;
    double stat_items[CALC_MAX_STATS];
    uint32_t stat_count;
    int32_t stat_selected;

    /* Dialog layout units */
    CalcDluUnits dlu_units;

    /* Formatted display cache */
    char display_text[CALC_MAX_DISPLAY];
    char clipboard_text[CALC_MAX_DISPLAY];
} CalcXpState;

/* ------------------------------------------------------------------------- */
/* Exact Win32 MulDiv and MapDialogRect DLU layout math                      */
/* ------------------------------------------------------------------------- */

int32_t calc_mul_div(int32_t number, int32_t numerator, int32_t denominator) {
    if (denominator == 0) {
        return -1;
    }
    int64_t prod = (int64_t)number * (int64_t)numerator;
    int64_t den = (int64_t)denominator;
    bool neg = (prod < 0) ^ (den < 0);
    uint64_t abs_prod = prod < 0 ? (uint64_t)(-(prod + 1)) + 1u : (uint64_t)prod;
    uint64_t abs_den = den < 0 ? (uint64_t)(-(den + 1)) + 1u : (uint64_t)den;
    uint64_t rounded = (abs_prod + (abs_den / 2u)) / abs_den;
    if (neg) {
        if (rounded > 2147483648u) {
            return -2147483647 - 1;
        }
        return -(int32_t)rounded;
    }
    if (rounded > 2147483647u) {
        return 2147483647;
    }
    return (int32_t)rounded;
}

CalcPxRect calc_dlu_rect_to_px(CalcDluRect dlu, CalcDluUnits units) {
    CalcPxRect r;
    r.left = calc_mul_div(dlu.x, units.base_x, 4);
    r.top = calc_mul_div(dlu.y, units.base_y, 8);
    r.right = calc_mul_div(dlu.x + dlu.cx, units.base_x, 4);
    r.bottom = calc_mul_div(dlu.y + dlu.cy, units.base_y, 8);
    return r;
}

const CalcDialogSpec *calc_dialog_spec_for_mode(CalcMode mode) {
    return (mode == CALC_MODE_SCIENTIFIC)
        ? &CALC_DIALOG_101_SCIENTIFIC
        : &CALC_DIALOG_102_STANDARD;
}

const CalcDialogSpec *calc_dialog_spec_by_id(uint32_t res_id) {
    switch (res_id) {
        case IDD_CALC_SCIENTIFIC: return &CALC_DIALOG_101_SCIENTIFIC;
        case IDD_CALC_STANDARD:   return &CALC_DIALOG_102_STANDARD;
        case IDD_CALC_STATISTICS: return &CALC_DIALOG_103_STATISTICS;
        case IDD_CALC_LONG_OP:    return &CALC_DIALOG_104_LONG_OP;
        default:                  return NULL;
    }
}

CalcPxRect calc_dialog_client_px(const CalcDialogSpec *spec, CalcDluUnits units) {
    CalcDluRect dlu = { 0, 0, spec ? spec->cx : 0, spec ? spec->cy : 0 };
    return calc_dlu_rect_to_px(dlu, units);
}

bool calc_control_visible(CalcMode mode, CalcRadix radix, uint32_t id) {
    if (mode == CALC_MODE_STANDARD) {
        return true;
    }
    if (id == IDC_DEG || id == IDC_RAD || id == IDC_GRAD) {
        return radix == CALC_RADIX_DEC;
    }
    if (id == IDC_QWORD || id == IDC_DWORD || id == IDC_WORD || id == IDC_BYTE) {
        return radix != CALC_RADIX_DEC;
    }
    return true;
}

bool calc_control_enabled(const CalcXpState *st, uint32_t id) {
    if (!st) {
        return false;
    }
    if (id == IDC_AVE || id == IDC_SUM || id == IDC_DEV || id == IDC_DATA) {
        return st->stat_open;
    }
    if (id >= IDC_0 && id <= IDC_F) {
        uint32_t digit = id - IDC_0;
        return digit < (uint32_t)st->radix;
    }
    if (st->radix != CALC_RADIX_DEC) {
        switch (id) {
            case IDC_PNT:
            case IDC_FE:
            case IDC_DMS:
            case IDC_SIN:
            case IDC_COS:
            case IDC_TAN:
            case IDC_EXP:
            case IDC_LN:
            case IDC_LOG:
            case IDC_PI:
                return false;
            default:
                break;
        }
    }
    return true;
}

uint32_t calc_hit_test_px(const CalcXpState *st, int32_t px, int32_t py) {
    if (!st) {
        return 0u;
    }
    const CalcDialogSpec *dlg = calc_dialog_spec_for_mode(st->mode);
    for (uint32_t i = 0; i < dlg->control_count; ++i) {
        const CalcControlSpec *c = &dlg->controls[i];
        if (c->kind == CALC_CTRL_GROUPBOX || c->id == IDC_STATIC_NONE || c->id == IDC_SENTINEL) {
            continue;
        }
        if (!calc_control_visible(st->mode, st->radix, c->id)) {
            continue;
        }
        CalcDluRect dlu = { c->x, c->y, c->cx, c->cy };
        CalcPxRect r = calc_dlu_rect_to_px(dlu, st->dlu_units);
        if (px >= r.left && px < r.right && py >= r.top && py < r.bottom) {
            return c->id;
        }
    }
    return 0u;
}

/* ------------------------------------------------------------------------- */
/* Word-width masking and integer helpers                                    */
/* ------------------------------------------------------------------------- */

uint64_t calc_word_mask(CalcWordWidth width) {
    switch (width) {
        case CALC_WIDTH_BYTE:  return 0xFFull;
        case CALC_WIDTH_WORD:  return 0xFFFFull;
        case CALC_WIDTH_DWORD: return 0xFFFFFFFFull;
        case CALC_WIDTH_QWORD:
        default:               return 0xFFFFFFFFFFFFFFFFull;
    }
}

int64_t calc_sign_extend(uint64_t v, CalcWordWidth width) {
    uint64_t masked = v & calc_word_mask(width);
    switch (width) {
        case CALC_WIDTH_BYTE:  return (int64_t)(int8_t)(masked & 0xFFu);
        case CALC_WIDTH_WORD:  return (int64_t)(int16_t)(masked & 0xFFFFu);
        case CALC_WIDTH_DWORD: return (int64_t)(int32_t)(masked & 0xFFFFFFFFu);
        case CALC_WIDTH_QWORD:
        default:               return (int64_t)masked;
    }
}

uint64_t calc_double_to_masked_u64(double val, CalcWordWidth width) {
    double t = trunc(val);
    uint64_t raw = 0u;
    if (!isfinite(t)) {
        raw = 0u;
    } else if (t < 0.0) {
        int64_t s = (int64_t)t;
        raw = (uint64_t)s;
    } else if (t >= 18446744073709551616.0) {
        raw = 0xFFFFFFFFFFFFFFFFull;
    } else {
        raw = (uint64_t)t;
    }
    return raw & calc_word_mask(width);
}

static uint8_t calc_op_precedence(CalcBinaryOp op) {
    switch (op) {
        case CALC_OP_OR:
        case CALC_OP_XOR:
            return 1u;
        case CALC_OP_AND:
            return 2u;
        case CALC_OP_ADD:
        case CALC_OP_SUB:
            return 3u;
        case CALC_OP_MUL:
        case CALC_OP_DIV:
        case CALC_OP_MOD:
        case CALC_OP_LSH:
        case CALC_OP_RSH:
            return 4u;
        case CALC_OP_PWR:
        case CALC_OP_ROOT:
            return 5u;
        default:
            return 0u;
    }
}

static double calc_angle_to_rad(double v, CalcAngleMode angle) {
    switch (angle) {
        case CALC_ANGLE_DEG:  return v * (CALC_PI / 180.0);
        case CALC_ANGLE_GRAD: return v * (CALC_PI / 200.0);
        case CALC_ANGLE_RAD:
        default:              return v;
    }
}

static double calc_rad_to_angle(double r, CalcAngleMode angle) {
    switch (angle) {
        case CALC_ANGLE_DEG:  return r * (180.0 / CALC_PI);
        case CALC_ANGLE_GRAD: return r * (200.0 / CALC_PI);
        case CALC_ANGLE_RAD:
        default:              return r;
    }
}

/* ------------------------------------------------------------------------- */
/* Display formatting                                                        */
/* ------------------------------------------------------------------------- */

static void calc_apply_grouping(const char *src, char sep, uint32_t group_size,
                                char *dst, size_t dst_cap) {
    size_t len = strlen(src);
    size_t out = 0;
    size_t start = 0;

    if (len > 0 && (src[0] == '-' || src[0] == '+')) {
        if (out + 1 < dst_cap) {
            dst[out++] = src[0];
        }
        start = 1;
    }

    size_t end = start;
    while (end < len && src[end] != '.' && src[end] != 'e' && src[end] != 'E') {
        end++;
    }

    size_t int_digits = end - start;
    for (size_t i = 0; i < int_digits; ++i) {
        if (i > 0 && ((int_digits - i) % group_size == 0)) {
            if (out + 1 < dst_cap) {
                dst[out++] = sep;
            }
        }
        if (out + 1 < dst_cap) {
            dst[out++] = src[start + i];
        }
    }

    for (size_t i = end; i < len; ++i) {
        if (out + 1 < dst_cap) {
            dst[out++] = src[i];
        }
    }
    if (dst_cap > 0) {
        dst[out < dst_cap ? out : dst_cap - 1] = '\0';
    }
}

static void calc_format_radix_u64(uint64_t val, CalcRadix radix, bool grouping,
                                  char *dst, size_t dst_cap) {
    char raw[72];
    uint32_t base = (uint32_t)radix;
    static const char HEX_DIGITS[] = "0123456789ABCDEF";
    size_t pos = 0;

    if (val == 0u) {
        raw[pos++] = '0';
    } else {
        uint64_t v = val;
        while (v > 0u && pos + 1 < sizeof(raw)) {
            raw[pos++] = HEX_DIGITS[v % base];
            v /= base;
        }
        for (size_t i = 0; i < pos / 2; ++i) {
            char tmp = raw[i];
            raw[i] = raw[pos - 1 - i];
            raw[pos - 1 - i] = tmp;
        }
    }
    raw[pos] = '\0';

    if (grouping) {
        uint32_t grp = (radix == CALC_RADIX_OCT) ? 3u : 4u;
        calc_apply_grouping(raw, ' ', grp, dst, dst_cap);
    } else {
        snprintf(dst, dst_cap, "%s", raw);
    }
}

void calc_refresh_display(CalcXpState *st) {
    if (!st) {
        return;
    }
    if (st->error != CALC_ERR_NONE) {
        switch (st->error) {
            case CALC_ERR_DIV_ZERO:
                snprintf(st->display_text, sizeof(st->display_text),
                         "Cannot divide by zero.");
                return;
            case CALC_ERR_INVALID_INPUT:
                snprintf(st->display_text, sizeof(st->display_text),
                         "Invalid input for function.");
                return;
            case CALC_ERR_OVERFLOW:
            default:
                snprintf(st->display_text, sizeof(st->display_text),
                         "Result of function is undefined.");
                return;
        }
    }

    if (st->radix != CALC_RADIX_DEC) {
        uint64_t v = st->int_value & calc_word_mask(st->word_width);
        calc_format_radix_u64(v, st->radix, st->digit_grouping,
                              st->display_text, sizeof(st->display_text));
        return;
    }

    if (st->entering) {
        char raw[CALC_MAX_DISPLAY];
        if (st->in_exponent) {
            snprintf(raw, sizeof(raw), "%se%c%d",
                     st->input_buf,
                     st->exp_negative ? '-' : '+',
                     st->exp_value);
        } else {
            snprintf(raw, sizeof(raw), "%s", st->input_buf);
        }
        if (st->digit_grouping) {
            calc_apply_grouping(raw, ',', 3u, st->display_text, sizeof(st->display_text));
        } else {
            snprintf(st->display_text, sizeof(st->display_text), "%s", raw);
        }
        return;
    }

    double val = st->current;
    if (val == 0.0) {
        val = 0.0; /* eliminate -0.0 */
    }

    char raw[CALC_MAX_DISPLAY];
    double abs_val = fabs(val);
    bool use_sci = st->sci_notation ||
                   (abs_val != 0.0 && (abs_val >= 1e15 || abs_val < 1e-12));
    if (use_sci) {
        snprintf(raw, sizeof(raw), "%.12e", val);
    } else {
        snprintf(raw, sizeof(raw), "%.15g", val);
    }

    if (st->digit_grouping && !use_sci) {
        calc_apply_grouping(raw, ',', 3u, st->display_text, sizeof(st->display_text));
    } else {
        snprintf(st->display_text, sizeof(st->display_text), "%s", raw);
    }
}

/* ------------------------------------------------------------------------- */
/* Input buffer commit and clear helpers                                     */
/* ------------------------------------------------------------------------- */

static double calc_parse_dec_input(const CalcXpState *st) {
    double mant = 0.0;
    bool neg = false;
    size_t i = 0;
    if (st->input_len > 0 && st->input_buf[0] == '-') {
        neg = true;
        i = 1;
    }
    double frac_div = 1.0;
    bool after_dot = false;
    for (; i < st->input_len; ++i) {
        char ch = st->input_buf[i];
        if (ch == '.') {
            after_dot = true;
            continue;
        }
        if (ch >= '0' && ch <= '9') {
            int d = ch - '0';
            if (!after_dot) {
                mant = mant * 10.0 + (double)d;
            } else {
                frac_div *= 10.0;
                mant += (double)d / frac_div;
            }
        }
    }
    if (neg) {
        mant = -mant;
    }
    if (st->in_exponent) {
        int32_t e = st->exp_negative ? -st->exp_value : st->exp_value;
        mant *= pow(10.0, (double)e);
    }
    return mant;
}

static void calc_commit_input(CalcXpState *st) {
    if (!st->entering) {
        return;
    }
    if (st->radix == CALC_RADIX_DEC) {
        double v = calc_parse_dec_input(st);
        if (!isfinite(v)) {
            st->error = CALC_ERR_OVERFLOW;
            st->current = 0.0;
            st->int_value = 0u;
        } else {
            st->current = v;
            st->int_value = calc_double_to_masked_u64(v, st->word_width);
        }
    } else {
        st->int_value &= calc_word_mask(st->word_width);
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
    }
    st->entering = false;
    st->has_decimal = false;
    st->in_exponent = false;
    st->exp_negative = false;
    st->exp_value = 0;
    st->exp_digits = 0;
}

static void calc_set_value(CalcXpState *st, double val) {
    if (!isfinite(val)) {
        st->error = CALC_ERR_OVERFLOW;
        st->current = 0.0;
        st->int_value = 0u;
        st->entering = false;
        return;
    }
    if (val == 0.0) {
        val = 0.0;
    }
    st->entering = false;
    st->has_decimal = false;
    st->in_exponent = false;
    st->exp_negative = false;
    st->exp_value = 0;
    st->exp_digits = 0;
    if (st->radix != CALC_RADIX_DEC) {
        st->int_value = calc_double_to_masked_u64(val, st->word_width);
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
    } else {
        st->current = val;
        st->int_value = calc_double_to_masked_u64(val, st->word_width);
    }
}

/* ------------------------------------------------------------------------- */
/* Binary and unary arithmetic core                                          */
/* ------------------------------------------------------------------------- */

static double calc_apply_binary(CalcXpState *st, double lhs, CalcBinaryOp op, double rhs) {
    if (st->radix != CALC_RADIX_DEC) {
        uint64_t mask = calc_word_mask(st->word_width);
        uint64_t a = calc_double_to_masked_u64(lhs, st->word_width);
        uint64_t b = calc_double_to_masked_u64(rhs, st->word_width);
        uint64_t res = 0u;

        switch (op) {
            case CALC_OP_ADD: res = (a + b) & mask; break;
            case CALC_OP_SUB: res = (a - b) & mask; break;
            case CALC_OP_MUL: res = (a * b) & mask; break;
            case CALC_OP_DIV:
                if (b == 0u) {
                    st->error = CALC_ERR_DIV_ZERO;
                    return 0.0;
                }
                res = (a / b) & mask;
                break;
            case CALC_OP_MOD:
                if (b == 0u) {
                    st->error = CALC_ERR_DIV_ZERO;
                    return 0.0;
                }
                res = (a % b) & mask;
                break;
            case CALC_OP_AND: res = (a & b) & mask; break;
            case CALC_OP_OR:  res = (a | b) & mask; break;
            case CALC_OP_XOR: res = (a ^ b) & mask; break;
            case CALC_OP_LSH:
                res = (b >= (uint64_t)st->word_width) ? 0u : ((a << b) & mask);
                break;
            case CALC_OP_RSH:
                res = (b >= (uint64_t)st->word_width) ? 0u : ((a >> b) & mask);
                break;
            case CALC_OP_PWR: {
                double p = pow((double)a, (double)b);
                if (!isfinite(p)) {
                    st->error = CALC_ERR_OVERFLOW;
                    return 0.0;
                }
                res = calc_double_to_masked_u64(p, st->word_width);
                break;
            }
            case CALC_OP_ROOT: {
                if (b == 0u) {
                    st->error = CALC_ERR_DIV_ZERO;
                    return 0.0;
                }
                double p = pow((double)a, 1.0 / (double)b);
                if (!isfinite(p)) {
                    st->error = CALC_ERR_INVALID_INPUT;
                    return 0.0;
                }
                res = calc_double_to_masked_u64(p, st->word_width);
                break;
            }
            default:
                res = b;
                break;
        }
        return (double)calc_sign_extend(res, st->word_width);
    }

    double result = rhs;
    switch (op) {
        case CALC_OP_ADD: result = lhs + rhs; break;
        case CALC_OP_SUB: result = lhs - rhs; break;
        case CALC_OP_MUL: result = lhs * rhs; break;
        case CALC_OP_DIV:
            if (rhs == 0.0) {
                st->error = CALC_ERR_DIV_ZERO;
                return 0.0;
            }
            result = lhs / rhs;
            break;
        case CALC_OP_MOD:
            if (rhs == 0.0) {
                st->error = CALC_ERR_DIV_ZERO;
                return 0.0;
            }
            result = fmod(lhs, rhs);
            break;
        case CALC_OP_AND: {
            int64_t ia = (int64_t)trunc(lhs);
            int64_t ib = (int64_t)trunc(rhs);
            result = (double)(ia & ib);
            break;
        }
        case CALC_OP_OR: {
            int64_t ia = (int64_t)trunc(lhs);
            int64_t ib = (int64_t)trunc(rhs);
            result = (double)(ia | ib);
            break;
        }
        case CALC_OP_XOR: {
            int64_t ia = (int64_t)trunc(lhs);
            int64_t ib = (int64_t)trunc(rhs);
            result = (double)(ia ^ ib);
            break;
        }
        case CALC_OP_LSH: {
            int64_t ia = (int64_t)trunc(lhs);
            int64_t ib = (int64_t)trunc(rhs);
            if (ib < 0) {
                result = 0.0;
            } else if (ib >= 63) {
                result = 0.0;
            } else {
                result = (double)((uint64_t)ia << (uint32_t)ib);
            }
            break;
        }
        case CALC_OP_RSH: {
            int64_t ia = (int64_t)trunc(lhs);
            int64_t ib = (int64_t)trunc(rhs);
            if (ib < 0 || ib >= 63) {
                result = 0.0;
            } else {
                result = (double)(ia >> (uint32_t)ib);
            }
            break;
        }
        case CALC_OP_PWR:
            if (lhs == 0.0 && rhs < 0.0) {
                st->error = CALC_ERR_DIV_ZERO;
                return 0.0;
            }
            result = pow(lhs, rhs);
            if (isnan(result)) {
                st->error = CALC_ERR_INVALID_INPUT;
                return 0.0;
            }
            break;
        case CALC_OP_ROOT:
            if (rhs == 0.0) {
                st->error = CALC_ERR_DIV_ZERO;
                return 0.0;
            }
            if (lhs < 0.0) {
                double ir = trunc(rhs);
                if (ir == rhs && ((int64_t)ir % 2 != 0)) {
                    result = -pow(-lhs, 1.0 / rhs);
                } else {
                    st->error = CALC_ERR_INVALID_INPUT;
                    return 0.0;
                }
            } else {
                result = pow(lhs, 1.0 / rhs);
            }
            break;
        default:
            break;
    }

    if (!isfinite(result)) {
        st->error = CALC_ERR_OVERFLOW;
        return 0.0;
    }
    return result;
}

static void calc_push_binary_op(CalcXpState *st, CalcBinaryOp op) {
    if (st->error != CALC_ERR_NONE) {
        return;
    }
    calc_commit_input(st);
    if (st->error != CALC_ERR_NONE) {
        return;
    }

    if (st->op_just_pressed && st->op_depth > 0 &&
        st->op_stack[st->op_depth - 1].paren_depth == st->paren_depth) {
        st->op_stack[st->op_depth - 1].op = op;
        return;
    }

    if (st->mode == CALC_MODE_STANDARD) {
        while (st->op_depth > 0) {
            CalcOpFrame top = st->op_stack[--st->op_depth];
            double res = calc_apply_binary(st, top.operand, top.op, st->current);
            if (st->error != CALC_ERR_NONE) {
                return;
            }
            calc_set_value(st, res);
        }
    } else {
        uint8_t prec = calc_op_precedence(op);
        while (st->op_depth > 0) {
            CalcOpFrame top = st->op_stack[st->op_depth - 1];
            if (top.paren_depth != st->paren_depth) {
                break;
            }
            if (calc_op_precedence(top.op) < prec) {
                break;
            }
            st->op_depth--;
            double res = calc_apply_binary(st, top.operand, top.op, st->current);
            if (st->error != CALC_ERR_NONE) {
                return;
            }
            calc_set_value(st, res);
        }
    }

    if (st->op_depth < CALC_MAX_OPS) {
        st->op_stack[st->op_depth].operand = st->current;
        st->op_stack[st->op_depth].op = op;
        st->op_stack[st->op_depth].paren_depth = st->paren_depth;
        st->op_depth++;
    }
    st->op_just_pressed = true;
}

static void calc_press_equals(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE) {
        return;
    }
    calc_commit_input(st);
    if (st->error != CALC_ERR_NONE) {
        return;
    }

    if (st->op_depth > 0) {
        double rhs_for_repeat = st->current;
        CalcBinaryOp op_for_repeat = st->op_stack[st->op_depth - 1].op;
        while (st->op_depth > 0) {
            CalcOpFrame top = st->op_stack[--st->op_depth];
            double res = calc_apply_binary(st, top.operand, top.op, st->current);
            if (st->error != CALC_ERR_NONE) {
                st->paren_depth = 0;
                return;
            }
            calc_set_value(st, res);
        }
        st->paren_depth = 0;
        st->last_op = op_for_repeat;
        st->last_rhs = rhs_for_repeat;
        st->has_last_op = true;
    } else if (st->has_last_op) {
        double res = calc_apply_binary(st, st->current, st->last_op, st->last_rhs);
        if (st->error != CALC_ERR_NONE) {
            return;
        }
        calc_set_value(st, res);
    }
    st->op_just_pressed = false;
}

static void calc_press_digit(CalcXpState *st, uint32_t digit) {
    if (st->error != CALC_ERR_NONE) {
        return;
    }
    if (digit >= (uint32_t)st->radix) {
        return;
    }
    st->op_just_pressed = false;

    if (st->radix != CALC_RADIX_DEC) {
        uint64_t mask = calc_word_mask(st->word_width);
        uint64_t cur = st->entering ? (st->int_value & mask) : 0u;
        uint64_t base = (uint64_t)st->radix;
        uint64_t max_before = mask / base;
        if (cur > max_before) {
            return;
        }
        uint64_t next = cur * base + (uint64_t)digit;
        if ((next & mask) != next) {
            return;
        }
        st->int_value = next & mask;
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
        st->entering = true;
        return;
    }

    if (st->in_exponent) {
        if (st->exp_digits < 3u) {
            st->exp_value = st->exp_value * 10 + (int32_t)digit;
            st->exp_digits++;
        }
        return;
    }

    if (!st->entering) {
        st->entering = true;
        st->has_decimal = false;
        st->input_len = 0;
        st->input_buf[0] = '\0';
    }

    if (st->input_len == 1 && st->input_buf[0] == '0' && !st->has_decimal) {
        st->input_buf[0] = (char)('0' + digit);
        st->input_buf[1] = '\0';
        return;
    }
    if (st->input_len + 1 < CALC_MAX_INPUT - 8u) {
        st->input_buf[st->input_len++] = (char)('0' + digit);
        st->input_buf[st->input_len] = '\0';
    }
}

static void calc_press_decimal_point(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE || st->radix != CALC_RADIX_DEC || st->in_exponent) {
        return;
    }
    st->op_just_pressed = false;
    if (!st->entering) {
        st->entering = true;
        st->has_decimal = true;
        st->input_buf[0] = '0';
        st->input_buf[1] = '.';
        st->input_buf[2] = '\0';
        st->input_len = 2;
        return;
    }
    if (!st->has_decimal && st->input_len + 1 < CALC_MAX_INPUT - 8u) {
        st->has_decimal = true;
        st->input_buf[st->input_len++] = '.';
        st->input_buf[st->input_len] = '\0';
    }
}

static void calc_press_backspace(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE || !st->entering) {
        return;
    }
    if (st->radix != CALC_RADIX_DEC) {
        st->int_value = (st->int_value & calc_word_mask(st->word_width)) / (uint64_t)st->radix;
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
        return;
    }
    if (st->in_exponent) {
        if (st->exp_digits > 0) {
            st->exp_value /= 10;
            st->exp_digits--;
        } else {
            st->in_exponent = false;
            st->exp_negative = false;
        }
        return;
    }
    if (st->input_len > 0) {
        char removed = st->input_buf[--st->input_len];
        st->input_buf[st->input_len] = '\0';
        if (removed == '.') {
            st->has_decimal = false;
        }
        if (st->input_len == 0 || (st->input_len == 1 && st->input_buf[0] == '-')) {
            st->input_buf[0] = '0';
            st->input_buf[1] = '\0';
            st->input_len = 1;
            st->has_decimal = false;
        }
    }
}

static void calc_press_sign(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE) {
        return;
    }
    if (st->radix != CALC_RADIX_DEC) {
        uint64_t mask = calc_word_mask(st->word_width);
        st->int_value = (0u - (st->int_value & mask)) & mask;
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
        return;
    }
    if (st->entering && st->in_exponent) {
        st->exp_negative = !st->exp_negative;
        return;
    }
    if (st->entering) {
        if (st->input_len > 0 && st->input_buf[0] == '-') {
            memmove(st->input_buf, st->input_buf + 1, st->input_len);
            st->input_len--;
        } else if (!(st->input_len == 1 && st->input_buf[0] == '0') &&
                   st->input_len + 1 < CALC_MAX_INPUT) {
            memmove(st->input_buf + 1, st->input_buf, st->input_len + 1);
            st->input_buf[0] = '-';
            st->input_len++;
        }
        return;
    }
    calc_set_value(st, -st->current);
}

static void calc_press_percent(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE || st->radix != CALC_RADIX_DEC) {
        return;
    }
    calc_commit_input(st);
    if (st->op_depth > 0) {
        double base = st->op_stack[st->op_depth - 1].operand;
        calc_set_value(st, (base * st->current) / 100.0);
    } else {
        calc_set_value(st, 0.0);
    }
    st->op_just_pressed = false;
}

static void calc_apply_trig(CalcXpState *st, uint32_t id) {
    if (st->error != CALC_ERR_NONE || st->radix != CALC_RADIX_DEC) {
        return;
    }
    calc_commit_input(st);
    double x = st->current;
    double res = 0.0;
    bool inv = st->inv;
    bool hyp = st->hyp;
    st->inv = false;
    st->hyp = false;

    if (!inv && !hyp) {
        double rad = calc_angle_to_rad(x, st->angle_mode);
        if (id == IDC_SIN) {
            res = sin(rad);
        } else if (id == IDC_COS) {
            res = cos(rad);
        } else {
            double c = cos(rad);
            if (fabs(c) < 1e-15) {
                st->error = CALC_ERR_INVALID_INPUT;
                return;
            }
            res = tan(rad);
        }
    } else if (inv && !hyp) {
        if (id == IDC_SIN) {
            if (x < -1.0 || x > 1.0) {
                st->error = CALC_ERR_INVALID_INPUT;
                return;
            }
            res = calc_rad_to_angle(asin(x), st->angle_mode);
        } else if (id == IDC_COS) {
            if (x < -1.0 || x > 1.0) {
                st->error = CALC_ERR_INVALID_INPUT;
                return;
            }
            res = calc_rad_to_angle(acos(x), st->angle_mode);
        } else {
            res = calc_rad_to_angle(atan(x), st->angle_mode);
        }
    } else if (!inv && hyp) {
        if (id == IDC_SIN) {
            res = sinh(x);
        } else if (id == IDC_COS) {
            res = cosh(x);
        } else {
            res = tanh(x);
        }
    } else {
        if (id == IDC_SIN) {
            res = asinh(x);
        } else if (id == IDC_COS) {
            if (x < 1.0) {
                st->error = CALC_ERR_INVALID_INPUT;
                return;
            }
            res = acosh(x);
        } else {
            if (x <= -1.0 || x >= 1.0) {
                st->error = CALC_ERR_INVALID_INPUT;
                return;
            }
            res = atanh(x);
        }
    }

    if (fabs(res) < 1e-15) {
        res = 0.0;
    }
    calc_set_value(st, res);
    st->op_just_pressed = false;
}

static void calc_apply_dms(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE || st->radix != CALC_RADIX_DEC) {
        return;
    }
    calc_commit_input(st);
    double x = st->current;
    bool inv = st->inv;
    st->inv = false;
    st->hyp = false;

    double sign = x < 0.0 ? -1.0 : 1.0;
    double ax = fabs(x);
    double res = 0.0;

    if (!inv) {
        /* Decimal degrees -> DD.MMSS */
        double deg = floor(ax);
        double rem_min = (ax - deg) * 60.0;
        double min = floor(rem_min);
        double sec = (rem_min - min) * 60.0;
        if (sec >= 59.9999995) {
            sec = 0.0;
            min += 1.0;
            if (min >= 60.0) {
                min = 0.0;
                deg += 1.0;
            }
        }
        res = sign * (deg + min / 100.0 + sec / 10000.0);
    } else {
        /* DD.MMSS -> Decimal degrees */
        double deg = floor(ax);
        double frac = (ax - deg) * 100.0;
        double min = floor(frac + 1e-12);
        double sec = (frac - min) * 100.0;
        res = sign * (deg + min / 60.0 + sec / 3600.0);
    }
    calc_set_value(st, res);
    st->op_just_pressed = false;
}

static void calc_apply_factorial(CalcXpState *st) {
    if (st->error != CALC_ERR_NONE) {
        return;
    }
    calc_commit_input(st);
    double x = st->current;
    st->inv = false;
    st->hyp = false;

    if (x < 0.0 || floor(x) != x) {
        st->error = CALC_ERR_INVALID_INPUT;
        return;
    }
    if (x > 170.0) {
        st->error = CALC_ERR_OVERFLOW;
        return;
    }
    uint32_t n = (uint32_t)x;
    double acc = 1.0;
    for (uint32_t i = 2u; i <= n; ++i) {
        acc *= (double)i;
    }
    calc_set_value(st, acc);
    st->op_just_pressed = false;
}

/* ------------------------------------------------------------------------- */
/* Statistics Box operations                                                 */
/* ------------------------------------------------------------------------- */

static void calc_stat_compute(CalcXpState *st, uint32_t id) {
    if (st->error != CALC_ERR_NONE || !st->stat_open) {
        return;
    }
    bool inv = st->inv;
    st->inv = false;
    st->hyp = false;

    if (st->stat_count == 0u) {
        if (id == IDC_SUM) {
            calc_set_value(st, 0.0);
        } else {
            st->error = CALC_ERR_INVALID_INPUT;
        }
        return;
    }

    double sum = 0.0;
    double sum_sq = 0.0;
    for (uint32_t i = 0; i < st->stat_count; ++i) {
        double v = st->stat_items[i];
        sum += v;
        sum_sq += v * v;
    }

    double n = (double)st->stat_count;
    if (id == IDC_SUM) {
        calc_set_value(st, inv ? sum_sq : sum);
    } else if (id == IDC_AVE) {
        calc_set_value(st, (inv ? sum_sq : sum) / n);
    } else if (id == IDC_DEV) {
        double mean = sum / n;
        double var_num = 0.0;
        for (uint32_t i = 0; i < st->stat_count; ++i) {
            double d = st->stat_items[i] - mean;
            var_num += d * d;
        }
        if (inv) {
            /* Population standard deviation (n) */
            calc_set_value(st, sqrt(var_num / n));
        } else {
            /* Sample standard deviation (n - 1) */
            if (st->stat_count < 2u) {
                st->error = CALC_ERR_INVALID_INPUT;
                return;
            }
            calc_set_value(st, sqrt(var_num / (n - 1.0)));
        }
    }
    st->op_just_pressed = false;
}

/* ------------------------------------------------------------------------- */
/* Lifecycle and reset                                                       */
/* ------------------------------------------------------------------------- */

void calc_xp_clear_all(CalcXpState *st) {
    if (!st) {
        return;
    }
    st->error = CALC_ERR_NONE;
    st->inv = false;
    st->hyp = false;
    st->current = 0.0;
    st->int_value = 0u;
    st->entering = false;
    st->has_decimal = false;
    st->in_exponent = false;
    st->exp_negative = false;
    st->exp_value = 0;
    st->exp_digits = 0;
    st->input_buf[0] = '0';
    st->input_buf[1] = '\0';
    st->input_len = 1;
    st->op_depth = 0;
    st->paren_depth = 0;
    st->op_just_pressed = false;
    st->last_op = CALC_OP_NONE;
    st->last_rhs = 0.0;
    st->has_last_op = false;
    calc_refresh_display(st);
}

void calc_xp_clear_entry(CalcXpState *st) {
    if (!st) {
        return;
    }
    st->error = CALC_ERR_NONE;
    st->current = 0.0;
    st->int_value = 0u;
    st->entering = false;
    st->has_decimal = false;
    st->in_exponent = false;
    st->exp_negative = false;
    st->exp_value = 0;
    st->exp_digits = 0;
    st->input_buf[0] = '0';
    st->input_buf[1] = '\0';
    st->input_len = 1;
    calc_refresh_display(st);
}

void calc_xp_init(CalcXpState *st) {
    if (!st) {
        return;
    }
    memset(st, 0, sizeof(*st));
    st->mode = CALC_MODE_STANDARD;
    st->radix = CALC_RADIX_DEC;
    st->word_width = CALC_WIDTH_QWORD;
    st->angle_mode = CALC_ANGLE_DEG;
    st->dlu_units.base_x = CALC_DLU_DEFAULT_X;
    st->dlu_units.base_y = CALC_DLU_DEFAULT_Y;
    st->stat_selected = -1;
    calc_xp_clear_all(st);
}

/* ------------------------------------------------------------------------- */
/* Command, keyboard, paste, and WndProc dispatch                            */
/* ------------------------------------------------------------------------- */

void calc_xp_set_radix(CalcXpState *st, CalcRadix new_radix) {
    if (!st || st->error != CALC_ERR_NONE) {
        return;
    }
    calc_commit_input(st);
    if (st->radix == CALC_RADIX_DEC && new_radix != CALC_RADIX_DEC) {
        st->int_value = calc_double_to_masked_u64(st->current, st->word_width);
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
    } else if (new_radix != CALC_RADIX_DEC) {
        st->int_value &= calc_word_mask(st->word_width);
        st->current = (double)calc_sign_extend(st->int_value, st->word_width);
    }
    st->radix = new_radix;
    st->inv = false;
    st->hyp = false;
    calc_refresh_display(st);
}

void calc_xp_set_word_width(CalcXpState *st, CalcWordWidth width) {
    if (!st || st->error != CALC_ERR_NONE) {
        return;
    }
    calc_commit_input(st);
    st->word_width = width;
    if (st->radix != CALC_RADIX_DEC) {
        st->int_value &= calc_word_mask(width);
        st->current = (double)calc_sign_extend(st->int_value, width);
    }
    calc_refresh_display(st);
}

void calc_xp_set_mode(CalcXpState *st, CalcMode new_mode) {
    if (!st) {
        return;
    }
    if (st->mode != new_mode) {
        st->mode = new_mode;
        if (new_mode == CALC_MODE_STANDARD) {
            st->radix = CALC_RADIX_DEC;
            st->sci_notation = false;
            st->stat_open = false;
        }
        calc_xp_clear_all(st);
    }
}

bool calc_xp_handle_command(CalcXpState *st, uint32_t cmd_id) {
    if (!st) {
        return false;
    }

    /* Digits 0..F */
    if (cmd_id >= IDC_0 && cmd_id <= IDC_F) {
        calc_press_digit(st, cmd_id - IDC_0);
        calc_refresh_display(st);
        return true;
    }

    switch (cmd_id) {
        case IDC_CLEAR:
            calc_xp_clear_all(st);
            return true;
        case IDC_CE:
            calc_xp_clear_entry(st);
            return true;
        case IDC_BACKSPACE:
            calc_press_backspace(st);
            calc_refresh_display(st);
            return true;
        case IDC_SIGN:
            calc_press_sign(st);
            calc_refresh_display(st);
            return true;
        case IDC_PNT:
            calc_press_decimal_point(st);
            calc_refresh_display(st);
            return true;

        /* Binary operators */
        case IDC_ADD: calc_push_binary_op(st, CALC_OP_ADD); break;
        case IDC_SUB: calc_push_binary_op(st, CALC_OP_SUB); break;
        case IDC_MUL: calc_push_binary_op(st, CALC_OP_MUL); break;
        case IDC_DIV: calc_push_binary_op(st, CALC_OP_DIV); break;
        case IDC_MOD: calc_push_binary_op(st, CALC_OP_MOD); break;
        case IDC_AND: calc_push_binary_op(st, CALC_OP_AND); break;
        case IDC_OR:  calc_push_binary_op(st, CALC_OP_OR);  break;
        case IDC_XOR: calc_push_binary_op(st, CALC_OP_XOR); break;
        case IDC_LSH: {
            CalcBinaryOp op = st->inv ? CALC_OP_RSH : CALC_OP_LSH;
            st->inv = false;
            st->hyp = false;
            calc_push_binary_op(st, op);
            break;
        }
        case IDC_PWR: {
            CalcBinaryOp op = st->inv ? CALC_OP_ROOT : CALC_OP_PWR;
            st->inv = false;
            st->hyp = false;
            calc_push_binary_op(st, op);
            break;
        }
        case IDC_EQU:
            calc_press_equals(st);
            break;

        /* Parentheses */
        case IDC_OPENP:
            if (st->error == CALC_ERR_NONE && st->mode == CALC_MODE_SCIENTIFIC &&
                st->paren_depth < CALC_MAX_PARENS) {
                st->paren_depth++;
                st->entering = false;
                st->op_just_pressed = false;
            }
            break;
        case IDC_CLOSEP:
            if (st->error == CALC_ERR_NONE && st->mode == CALC_MODE_SCIENTIFIC &&
                st->paren_depth > 0) {
                calc_commit_input(st);
                while (st->op_depth > 0 &&
                       st->op_stack[st->op_depth - 1].paren_depth == st->paren_depth) {
                    CalcOpFrame top = st->op_stack[--st->op_depth];
                    double res = calc_apply_binary(st, top.operand, top.op, st->current);
                    if (st->error != CALC_ERR_NONE) {
                        break;
                    }
                    calc_set_value(st, res);
                }
                st->paren_depth--;
                st->op_just_pressed = false;
            }
            break;

        /* Unary and scientific functions */
        case IDC_PERCENT:
            calc_press_percent(st);
            break;
        case IDC_SQRT:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                if (st->current < 0.0) {
                    st->error = CALC_ERR_INVALID_INPUT;
                } else {
                    calc_set_value(st, sqrt(st->current));
                }
                st->op_just_pressed = false;
            }
            break;
        case IDC_REC:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                if (st->current == 0.0) {
                    st->error = CALC_ERR_DIV_ZERO;
                } else {
                    calc_set_value(st, 1.0 / st->current);
                }
                st->inv = false;
                st->hyp = false;
                st->op_just_pressed = false;
            }
            break;
        case IDC_SQR:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                bool inv = st->inv;
                st->inv = false;
                st->hyp = false;
                if (inv) {
                    if (st->current < 0.0) {
                        st->error = CALC_ERR_INVALID_INPUT;
                    } else {
                        calc_set_value(st, sqrt(st->current));
                    }
                } else {
                    calc_set_value(st, st->current * st->current);
                }
                st->op_just_pressed = false;
            }
            break;
        case IDC_CUB:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                bool inv = st->inv;
                st->inv = false;
                st->hyp = false;
                if (inv) {
                    calc_set_value(st, cbrt(st->current));
                } else {
                    calc_set_value(st, st->current * st->current * st->current);
                }
                st->op_just_pressed = false;
            }
            break;
        case IDC_LN:
            if (st->error == CALC_ERR_NONE && st->radix == CALC_RADIX_DEC) {
                calc_commit_input(st);
                bool inv = st->inv;
                st->inv = false;
                st->hyp = false;
                if (inv) {
                    calc_set_value(st, exp(st->current));
                } else if (st->current <= 0.0) {
                    st->error = CALC_ERR_INVALID_INPUT;
                } else {
                    calc_set_value(st, log(st->current));
                }
                st->op_just_pressed = false;
            }
            break;
        case IDC_LOG:
            if (st->error == CALC_ERR_NONE && st->radix == CALC_RADIX_DEC) {
                calc_commit_input(st);
                bool inv = st->inv;
                st->inv = false;
                st->hyp = false;
                if (inv) {
                    calc_set_value(st, pow(10.0, st->current));
                } else if (st->current <= 0.0) {
                    st->error = CALC_ERR_INVALID_INPUT;
                } else {
                    calc_set_value(st, log10(st->current));
                }
                st->op_just_pressed = false;
            }
            break;
        case IDC_FAC:
            calc_apply_factorial(st);
            break;
        case IDC_SIN:
        case IDC_COS:
        case IDC_TAN:
            calc_apply_trig(st, cmd_id);
            break;
        case IDC_DMS:
            calc_apply_dms(st);
            break;
        case IDC_CHOP:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                bool inv = st->inv;
                st->inv = false;
                st->hyp = false;
                double t = trunc(st->current);
                calc_set_value(st, inv ? (st->current - t) : t);
                st->op_just_pressed = false;
            }
            break;
        case IDC_COM:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                st->inv = false;
                st->hyp = false;
                if (st->radix != CALC_RADIX_DEC) {
                    uint64_t mask = calc_word_mask(st->word_width);
                    st->int_value = (~st->int_value) & mask;
                    st->current = (double)calc_sign_extend(st->int_value, st->word_width);
                } else {
                    int64_t iv = (int64_t)trunc(st->current);
                    calc_set_value(st, (double)(~iv));
                }
                st->op_just_pressed = false;
            }
            break;
        case IDC_PI:
            if (st->error == CALC_ERR_NONE && st->radix == CALC_RADIX_DEC) {
                bool inv = st->inv;
                st->inv = false;
                st->hyp = false;
                calc_set_value(st, inv ? CALC_TWO_PI : CALC_PI);
                st->op_just_pressed = false;
            }
            break;
        case IDC_FE:
            if (st->error == CALC_ERR_NONE && st->radix == CALC_RADIX_DEC) {
                calc_commit_input(st);
                st->sci_notation = !st->sci_notation;
            }
            break;
        case IDC_EXP:
            if (st->error == CALC_ERR_NONE && st->radix == CALC_RADIX_DEC && !st->in_exponent) {
                if (!st->entering) {
                    snprintf(st->input_buf, sizeof(st->input_buf), "%.15g", st->current);
                    st->input_len = (uint32_t)strlen(st->input_buf);
                    st->entering = true;
                }
                st->in_exponent = true;
                st->exp_negative = false;
                st->exp_value = 0;
                st->exp_digits = 0;
            }
            break;
        case IDC_INV:
            st->inv = !st->inv;
            break;
        case IDC_HYP:
            st->hyp = !st->hyp;
            break;

        /* Memory register */
        case IDC_MC:
            st->memory = 0.0;
            st->has_memory = false;
            break;
        case IDC_MR:
            if (st->error == CALC_ERR_NONE) {
                calc_set_value(st, st->memory);
                st->op_just_pressed = false;
            }
            break;
        case IDC_MS:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                st->memory = st->current;
                st->has_memory = true;
            }
            break;
        case IDC_MPLUS:
            if (st->error == CALC_ERR_NONE) {
                calc_commit_input(st);
                st->memory += st->current;
                st->has_memory = true;
            }
            break;

        /* Statistics Box */
        case IDC_STA:
            if (st->mode == CALC_MODE_SCIENTIFIC) {
                st->stat_open = true;
            }
            break;
        case IDC_DATA:
            if (st->error == CALC_ERR_NONE && st->stat_open && st->stat_count < CALC_MAX_STATS) {
                calc_commit_input(st);
                st->stat_items[st->stat_count++] = st->current;
                st->stat_selected = (int32_t)(st->stat_count - 1u);
            }
            break;
        case IDC_AVE:
        case IDC_SUM:
        case IDC_DEV:
            calc_stat_compute(st, cmd_id);
            break;
        case IDC_STAT_CD:
            if (st->stat_open && st->stat_count > 0u &&
                st->stat_selected >= 0 && (uint32_t)st->stat_selected < st->stat_count) {
                uint32_t idx = (uint32_t)st->stat_selected;
                for (uint32_t i = idx; i + 1u < st->stat_count; ++i) {
                    st->stat_items[i] = st->stat_items[i + 1u];
                }
                st->stat_count--;
                if (st->stat_count == 0u) {
                    st->stat_selected = -1;
                } else if ((uint32_t)st->stat_selected >= st->stat_count) {
                    st->stat_selected = (int32_t)(st->stat_count - 1u);
                }
            }
            break;
        case IDC_STAT_CAD:
            st->stat_count = 0u;
            st->stat_selected = -1;
            break;
        case IDC_STAT_LOAD:
            if (st->stat_open && st->stat_selected >= 0 &&
                (uint32_t)st->stat_selected < st->stat_count) {
                calc_set_value(st, st->stat_items[st->stat_selected]);
                st->op_just_pressed = false;
            }
            break;
        case IDC_STAT_RET:
            /* Returns focus to main calculator window; keeps stat_open true */
            break;

        /* View / Radix / Width / Angle / Edit menu commands */
        case IDM_STANDARD:
            calc_xp_set_mode(st, CALC_MODE_STANDARD);
            return true;
        case IDM_SCIENTIFIC:
            calc_xp_set_mode(st, CALC_MODE_SCIENTIFIC);
            return true;
        case IDM_DIGIT_GROUPING:
            st->digit_grouping = !st->digit_grouping;
            break;
        case IDC_HEX:   calc_xp_set_radix(st, CALC_RADIX_HEX); return true;
        case IDC_DEC:   calc_xp_set_radix(st, CALC_RADIX_DEC); return true;
        case IDC_OCT:   calc_xp_set_radix(st, CALC_RADIX_OCT); return true;
        case IDC_BIN:   calc_xp_set_radix(st, CALC_RADIX_BIN); return true;
        case IDC_QWORD: calc_xp_set_word_width(st, CALC_WIDTH_QWORD); return true;
        case IDC_DWORD: calc_xp_set_word_width(st, CALC_WIDTH_DWORD); return true;
        case IDC_WORD:  calc_xp_set_word_width(st, CALC_WIDTH_WORD);  return true;
        case IDC_BYTE:  calc_xp_set_word_width(st, CALC_WIDTH_BYTE);  return true;
        case IDC_DEG:   st->angle_mode = CALC_ANGLE_DEG; break;
        case IDC_RAD:   st->angle_mode = CALC_ANGLE_RAD; break;
        case IDC_GRAD:  st->angle_mode = CALC_ANGLE_GRAD; break;
        case IDM_COPY:
            calc_refresh_display(st);
            snprintf(st->clipboard_text, sizeof(st->clipboard_text), "%s", st->display_text);
            return true;
        case IDM_PASTE:
            for (size_t i = 0; st->clipboard_text[i] != '\0'; ++i) {
                char ch = st->clipboard_text[i];
                if (ch >= '0' && ch <= '9') {
                    calc_xp_handle_command(st, IDC_0 + (uint32_t)(ch - '0'));
                } else if (ch >= 'a' && ch <= 'f') {
                    calc_xp_handle_command(st, IDC_A + (uint32_t)(ch - 'a'));
                } else if (ch >= 'A' && ch <= 'F') {
                    calc_xp_handle_command(st, IDC_A + (uint32_t)(ch - 'A'));
                } else if (ch == '.') {
                    calc_xp_handle_command(st, IDC_PNT);
                }
            }
            return true;
        default:
            return false;
    }

    calc_refresh_display(st);
    return true;
}

bool calc_xp_handle_key(CalcXpState *st, uint32_t vk) {
    if (!st) {
        return false;
    }
    switch (vk) {
        case CALC_VK_BACK:   return calc_xp_handle_command(st, IDC_BACKSPACE);
        case CALC_VK_RETURN: return calc_xp_handle_command(st, IDC_EQU);
        case CALC_VK_ESCAPE: return calc_xp_handle_command(st, IDC_CLEAR);
        case CALC_VK_DELETE: return calc_xp_handle_command(st, IDC_CE);
        case CALC_VK_F2:     return calc_xp_handle_command(st, IDC_DEG);
        case CALC_VK_F3:     return calc_xp_handle_command(st, IDC_RAD);
        case CALC_VK_F4:     return calc_xp_handle_command(st, IDC_GRAD);
        case CALC_VK_F5:     return calc_xp_handle_command(st, IDC_HEX);
        case CALC_VK_F6:     return calc_xp_handle_command(st, IDC_DEC);
        case CALC_VK_F7:     return calc_xp_handle_command(st, IDC_OCT);
        case CALC_VK_F8:     return calc_xp_handle_command(st, IDC_BIN);
        case CALC_VK_F9:     return calc_xp_handle_command(st, IDC_SIGN);
        case CALC_VK_F12:    return calc_xp_handle_command(st, IDC_QWORD);
        default:             return false;
    }
}

bool calc_xp_handle_char(CalcXpState *st, char ch) {
    if (!st) {
        return false;
    }
    if (ch >= '0' && ch <= '9') {
        return calc_xp_handle_command(st, IDC_0 + (uint32_t)(ch - '0'));
    }
    if (ch >= 'A' && ch <= 'F') {
        return calc_xp_handle_command(st, IDC_A + (uint32_t)(ch - 'A'));
    }
    if (ch >= 'a' && ch <= 'f') {
        return calc_xp_handle_command(st, IDC_A + (uint32_t)(ch - 'a'));
    }
    switch (ch) {
        case '.': return calc_xp_handle_command(st, IDC_PNT);
        case '+': return calc_xp_handle_command(st, IDC_ADD);
        case '-': return calc_xp_handle_command(st, IDC_SUB);
        case '*': return calc_xp_handle_command(st, IDC_MUL);
        case '/': return calc_xp_handle_command(st, IDC_DIV);
        case '%': return calc_xp_handle_command(st, IDC_PERCENT);
        case '=': return calc_xp_handle_command(st, IDC_EQU);
        case '(': return calc_xp_handle_command(st, IDC_OPENP);
        case ')': return calc_xp_handle_command(st, IDC_CLOSEP);
        case '&': return calc_xp_handle_command(st, IDC_AND);
        case '|': return calc_xp_handle_command(st, IDC_OR);
        case '^': return calc_xp_handle_command(st, IDC_XOR);
        case '~': return calc_xp_handle_command(st, IDC_COM);
        case '!': return calc_xp_handle_command(st, IDC_FAC);
        case 'r': return calc_xp_handle_command(st, IDC_REC);
        case '@': return calc_xp_handle_command(st, IDC_SQR);
        case '#': return calc_xp_handle_command(st, IDC_CUB);
        case 'p': return calc_xp_handle_command(st, IDC_PI);
        case 'i': return calc_xp_handle_command(st, IDC_INV);
        case 'h': return calc_xp_handle_command(st, IDC_HYP);
        case 's': return calc_xp_handle_command(st, IDC_SIN);
        case 'o': return calc_xp_handle_command(st, IDC_COS);
        case 't': return calc_xp_handle_command(st, IDC_TAN);
        case 'n': return calc_xp_handle_command(st, IDC_LN);
        case 'l': return calc_xp_handle_command(st, IDC_LOG);
        case 'y': return calc_xp_handle_command(st, IDC_PWR);
        case 'v': return calc_xp_handle_command(st, IDC_FE);
        case 'x': return calc_xp_handle_command(st, IDC_EXP);
        case 'm': return calc_xp_handle_command(st, IDC_DMS);
        default:  return false;
    }
}

intptr_t calc_xp_wnd_proc(CalcXpState *st, uint32_t msg, uintptr_t wparam, intptr_t lparam) {
    if (!st) {
        return 0;
    }
    switch (msg) {
        case CALC_WM_CREATE:
        case CALC_WM_INITDIALOG:
            calc_xp_init(st);
            return 1;
        case CALC_WM_COMMAND: {
            uint32_t cmd_id = (uint32_t)(wparam & 0xFFFFu);
            return calc_xp_handle_command(st, cmd_id) ? 1 : 0;
        }
        case CALC_WM_KEYDOWN:
            return calc_xp_handle_key(st, (uint32_t)wparam) ? 1 : 0;
        case CALC_WM_CHAR:
            return calc_xp_handle_char(st, (char)(wparam & 0xFFu)) ? 1 : 0;
        case CALC_WM_LBUTTONDOWN: {
            int32_t px = (int32_t)(int16_t)(lparam & 0xFFFF);
            int32_t py = (int32_t)(int16_t)((lparam >> 16) & 0xFFFF);
            uint32_t hit = calc_hit_test_px(st, px, py);
            if (hit != 0u && calc_control_enabled(st, hit)) {
                return calc_xp_handle_command(st, hit) ? 1 : 0;
            }
            return 0;
        }
        case CALC_WM_COPY:
            return calc_xp_handle_command(st, IDM_COPY) ? 1 : 0;
        case CALC_WM_PASTE:
            return calc_xp_handle_command(st, IDM_PASTE) ? 1 : 0;
        default:
            return 0;
    }
}
