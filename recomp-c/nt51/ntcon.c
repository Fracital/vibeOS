/*
 * NT 5.1 (Windows XP) Console Subsystem (windows/core/ntcon -> winsrv console)
 * ported to standalone freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - windows/core/ntcon/inc/input.h:       DEFAULT_NUMBER_OF_EVENTS,
 *                                           INPUT_BUFFER_SIZE_INCREMENT,
 *                                           INPUT_INFORMATION, TAB_SIZE,
 *                                           TAB_MASK, NUMBER_OF_SPACES_IN_TAB,
 *                                           LoadKeyEvent, UNICODE_* control chars
 *   - windows/core/ntcon/inc/output.h:      CHAR_ROW, SCREEN_INFORMATION,
 *                                           TEXT_BUFFER_INFO, WINDOW_LIMITS,
 *                                           CONSOLE_TEXTMODE_BUFFER,
 *                                           VALID_TEXT_ATTRIBUTES,
 *                                           CURSOR_SMALL_SIZE, CURSOR_BIG_SIZE,
 *                                           CURSOR_SIZE_IN_PIXELS,
 *                                           CURSOR_Y_OFFSET_IN_PIXELS,
 *                                           WINDOW_SIZE_X, WINDOW_SIZE_Y
 *   - windows/core/ntcon/inc/server.h:      CONSOLE_INFORMATION, CONSOLE_CTRL_*,
 *                                           CONSOLE_* flags
 *   - windows/core/ntcon/server/cursor.c:   ConsoleShowCursor, ConsoleHideCursor,
 *                                           SetCursorInformation, SetCursorMode
 *   - windows/core/ntcon/server/getset.c:   SrvGetConsoleMode, SrvSetConsoleMode,
 *                                           SrvGetConsoleNumberOfInputEvents,
 *                                           SrvGetConsoleScreenBufferInfo,
 *                                           SrvSetConsoleScreenBufferSize,
 *                                           SrvSetConsoleWindowInfo,
 *                                           SrvSetConsoleTextAttribute,
 *                                           SrvGetConsoleCP, SrvSetConsoleCP,
 *                                           SrvGetConsoleOutputCP,
 *                                           SrvSetConsoleOutputCP
 *   - windows/core/ntcon/server/input.c:    CreateInputBuffer,
 *                                           GetNumberOfReadyEvents,
 *                                           FlushInputBuffer, FlushAllButKeys,
 *                                           ReadBuffer, WriteInputBuffer
 *   - windows/core/ntcon/server/output.c:   GetScreenBufferInformation,
 *                                           ScrollRegion, row dirty tracking
 *   - windows/core/ntcon/server/directio.c: Read/Write/Fill output char/attr/rect
 *   - windows/core/ntcon/server/stream.c:   WriteChars stream processing
 *   - windows/core/ntcon/server/srvinit.c:  Default VGA ColorTable[16]
 *   - public/sdk/inc/wincon.h:              KEY_EVENT, MOUSE_EVENT,
 *                                           WINDOW_BUFFER_SIZE_EVENT,
 *                                           MENU_EVENT, FOCUS_EVENT,
 *                                           FOREGROUND_*, BACKGROUND_*,
 *                                           COMMON_LVB_*, ENABLE_* mode flags
 *
 * Zero imports, static pools, no stubs or fake bridges, plain ASCII only.
 * Any 8-bit parameter callable from JS wasm uses BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BOOLEAN;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint16_t USHORT;
typedef uint32_t DWORD;
typedef uint32_t ULONG;
typedef uint32_t UINT;
typedef uint32_t COLORREF;
typedef int16_t  SHORT;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;

#define TRUE  1u
#define FALSE 0u

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes ---- */

#define STATUS_SUCCESS            ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL       ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_HANDLE     ((NTSTATUS)0xC0000008)
#define STATUS_INVALID_PARAMETER  ((NTSTATUS)0xC000000D)
#define STATUS_NO_MEMORY          ((NTSTATUS)0xC0000017)
#define STATUS_BUFFER_TOO_SMALL   ((NTSTATUS)0xC0000023)
#define STATUS_BUFFER_OVERFLOW    ((NTSTATUS)0x80000005)

/* ---- Win32 console constants (public/sdk/inc/wincon.h) ---- */

#define KEY_EVENT                 0x0001u
#define MOUSE_EVENT               0x0002u
#define WINDOW_BUFFER_SIZE_EVENT  0x0004u
#define MENU_EVENT                0x0008u
#define FOCUS_EVENT               0x0010u

#define FOREGROUND_BLUE           0x0001u
#define FOREGROUND_GREEN          0x0002u
#define FOREGROUND_RED            0x0004u
#define FOREGROUND_INTENSITY      0x0008u
#define BACKGROUND_BLUE           0x0010u
#define BACKGROUND_GREEN          0x0020u
#define BACKGROUND_RED            0x0040u
#define BACKGROUND_INTENSITY      0x0080u

#define COMMON_LVB_LEADING_BYTE    0x0100u
#define COMMON_LVB_TRAILING_BYTE   0x0200u
#define COMMON_LVB_GRID_HORIZONTAL 0x0400u
#define COMMON_LVB_GRID_LVERTICAL  0x0800u
#define COMMON_LVB_GRID_RVERTICAL  0x1000u
#define COMMON_LVB_REVERSE_VIDEO   0x4000u
#define COMMON_LVB_UNDERSCORE      0x8000u

#define VALID_TEXT_ATTRIBUTES ( \
    FOREGROUND_BLUE | FOREGROUND_GREEN | FOREGROUND_RED | FOREGROUND_INTENSITY | \
    BACKGROUND_BLUE | BACKGROUND_GREEN | BACKGROUND_RED | BACKGROUND_INTENSITY | \
    COMMON_LVB_LEADING_BYTE | COMMON_LVB_TRAILING_BYTE | \
    COMMON_LVB_GRID_HORIZONTAL | COMMON_LVB_GRID_LVERTICAL | \
    COMMON_LVB_GRID_RVERTICAL | COMMON_LVB_REVERSE_VIDEO | \
    COMMON_LVB_UNDERSCORE )

#define ENABLE_PROCESSED_INPUT    0x0001u
#define ENABLE_LINE_INPUT         0x0002u
#define ENABLE_ECHO_INPUT         0x0004u
#define ENABLE_WINDOW_INPUT       0x0008u
#define ENABLE_MOUSE_INPUT        0x0010u
#define ENABLE_INSERT_MODE        0x0020u
#define ENABLE_QUICK_EDIT_MODE    0x0040u
#define ENABLE_PRIVATE_FLAGS      0x0080u

#define INPUT_MODES ( \
    ENABLE_PROCESSED_INPUT | ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT | \
    ENABLE_WINDOW_INPUT | ENABLE_MOUSE_INPUT )
#define PRIVATE_MODES ( \
    ENABLE_INSERT_MODE | ENABLE_QUICK_EDIT_MODE | ENABLE_PRIVATE_FLAGS )

#define ENABLE_PROCESSED_OUTPUT   0x0001u
#define ENABLE_WRAP_AT_EOL_OUTPUT 0x0002u
#define OUTPUT_MODES (ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT)

/* ---- Internal NT5.1 ntcon constants (inc/input.h, inc/output.h, inc/server.h) ---- */

#define DEFAULT_NUMBER_OF_EVENTS     50u
#define INPUT_BUFFER_SIZE_INCREMENT  10u

#define UNICODE_BACKSPACE       ((WCHAR)0x0008u)
#define UNICODE_BACKSPACE2      ((WCHAR)0x25D8u)
#define UNICODE_CARRIAGERETURN  ((WCHAR)0x000Du)
#define UNICODE_LINEFEED        ((WCHAR)0x000Au)
#define UNICODE_BELL            ((WCHAR)0x0007u)
#define UNICODE_TAB             ((WCHAR)0x0009u)
#define UNICODE_SPACE           ((WCHAR)0x0020u)

#define TAB_SIZE 8
#define TAB_MASK (TAB_SIZE - 1)
#define NUMBER_OF_SPACES_IN_TAB(pos) (TAB_SIZE - ((pos) & TAB_MASK))

#define CONSOLE_TEXTMODE_BUFFER 1u
#define CONSOLE_GRAPHICS_BUFFER 2u
#define CONSOLE_OEMFONT_DISPLAY 4u

#define CONSOLE_QUICK_EDIT_MODE   0x00000800u
#define CONSOLE_USE_PRIVATE_FLAGS 0x00080000u

#define CURSOR_SMALL_SIZE 25u
#define CURSOR_BIG_SIZE   50u
#define DEFAULT_FONT_Y    16u

#define CURSOR_SIZE_IN_PIXELS(fontY, size) \
    ((((ULONG)(fontY) * (ULONG)(size)) + 99u) / 100u)
#define CURSOR_Y_OFFSET_IN_PIXELS(fontY, ySize) \
    ((ULONG)(fontY) - (ULONG)(ySize))

#define WINDOW_SIZE_X(w) ((SHORT)((w)->Right - (w)->Left + 1))
#define WINDOW_SIZE_Y(w) ((SHORT)((w)->Bottom - (w)->Top + 1))

#define DEFAULT_ATTRIBUTES       ((WORD)(FOREGROUND_BLUE | FOREGROUND_GREEN | FOREGROUND_RED))
#define DEFAULT_POPUP_ATTRIBUTES ((WORD)(BACKGROUND_BLUE | BACKGROUND_GREEN | BACKGROUND_RED | BACKGROUND_INTENSITY | FOREGROUND_BLUE | FOREGROUND_RED))
#define DEFAULT_CODE_PAGE        437u

#define NTCON_RGB(r, g, b) \
    ((COLORREF)(((DWORD)(BYTE)(r)) | (((DWORD)(BYTE)(g)) << 8) | (((DWORD)(BYTE)(b)) << 16)))

/* ---- Static pool limits ---- */

#define NTCON_MAX_CONSOLES        4u
#define NTCON_MAX_SCREEN_BUFFERS  8u
#define NTCON_MAX_COLS            160u
#define NTCON_MAX_ROWS            64u
#define NTCON_DEFAULT_COLS        80u
#define NTCON_DEFAULT_ROWS        25u
#define NTCON_MAX_EVENTS          128u
#define NTCON_RING_SLOTS          (NTCON_MAX_EVENTS + 1u)
#define NTCON_MAX_TITLE_CHARS     256u
#define NTCON_SCRATCH_BYTES       16384u

/* ---- Core structures ---- */

typedef struct _NTCON_COORD {
    SHORT X;
    SHORT Y;
} NTCON_COORD;

typedef struct _NTCON_SMALL_RECT {
    SHORT Left;
    SHORT Top;
    SHORT Right;
    SHORT Bottom;
} NTCON_SMALL_RECT;

typedef struct _NTCON_CHAR_INFO {
    WCHAR UnicodeChar;
    WORD  Attributes;
} NTCON_CHAR_INFO;

typedef struct _NTCON_KEY_EVENT_RECORD {
    DWORD bKeyDown;
    WORD  wRepeatCount;
    WORD  wVirtualKeyCode;
    WORD  wVirtualScanCode;
    WCHAR UnicodeChar;
    WORD  ReservedPad;
    DWORD dwControlKeyState;
} NTCON_KEY_EVENT_RECORD;

typedef struct _NTCON_MOUSE_EVENT_RECORD {
    NTCON_COORD dwMousePosition;
    DWORD       dwButtonState;
    DWORD       dwControlKeyState;
    DWORD       dwEventFlags;
} NTCON_MOUSE_EVENT_RECORD;

typedef struct _NTCON_WINDOW_BUFFER_SIZE_RECORD {
    NTCON_COORD dwSize;
} NTCON_WINDOW_BUFFER_SIZE_RECORD;

typedef struct _NTCON_MENU_EVENT_RECORD {
    UINT dwCommandId;
} NTCON_MENU_EVENT_RECORD;

typedef struct _NTCON_FOCUS_EVENT_RECORD {
    DWORD bSetFocus;
} NTCON_FOCUS_EVENT_RECORD;

typedef struct _NTCON_INPUT_RECORD {
    WORD EventType;
    WORD Padding;
    union {
        NTCON_KEY_EVENT_RECORD          KeyEvent;
        NTCON_MOUSE_EVENT_RECORD        MouseEvent;
        NTCON_WINDOW_BUFFER_SIZE_RECORD WindowBufferSizeEvent;
        NTCON_MENU_EVENT_RECORD         MenuEvent;
        NTCON_FOCUS_EVENT_RECORD        FocusEvent;
    } Event;
} NTCON_INPUT_RECORD;

typedef struct _NTCON_CHAR_ROW_META {
    SHORT Left;
    SHORT Right;
    SHORT OldLeft;
    SHORT OldRight;
} NTCON_CHAR_ROW_META;

typedef struct _NTCON_INPUT_INFO {
    NTCON_INPUT_RECORD Ring[NTCON_RING_SLOTS];
    DWORD Capacity;   /* usable events (<= NTCON_MAX_EVENTS) */
    DWORD RingLen;    /* Capacity + 1 slots used in Ring */
    DWORD In;         /* next free slot index */
    DWORD Out;        /* next readable slot index */
    DWORD InputMode;
} NTCON_INPUT_INFO;

typedef struct _NTCON_SCREEN_BUFFER {
    BOOLEAN             InUse;
    BYTE                ConsoleIndex;   /* 0-based index into g_Consoles */
    WORD                Attributes;
    WORD                PopupAttributes;
    ULONG               Flags;
    DWORD               OutputMode;
    ULONG               RefCount;
    NTCON_COORD         ScreenBufferSize;
    NTCON_SMALL_RECT    Window;
    NTCON_COORD         MaxWindowSize;
    SHORT               FirstRow;       /* circular top row index */
    BOOLEAN             CursorMoved;
    BOOLEAN             CursorVisible;
    BOOLEAN             CursorOn;
    BOOLEAN             DoubleCursor;
    NTCON_COORD         CursorPosition;
    ULONG               CursorSize;     /* 1..100 */
    WORD                CursorYSize;    /* pixels */
    WORD                UpdatingScreen;
    WORD                FontY;
    WORD                Pad;
    NTCON_CHAR_ROW_META RowMeta[NTCON_MAX_ROWS];
    NTCON_CHAR_INFO     Cells[NTCON_MAX_ROWS * NTCON_MAX_COLS];
} NTCON_SCREEN_BUFFER;

typedef struct _NTCON_CONSOLE {
    BOOLEAN          InUse;
    BOOLEAN          InsertMode;
    BYTE             ActiveScreenIndex; /* 0-based index, 0xFF if none */
    BYTE             Pad;
    ULONG            RefCount;
    DWORD            Flags;
    DWORD            BellCount;
    UINT             CP;
    UINT             OutputCP;
    USHORT           TitleLength;
    USHORT           OriginalTitleLength;
    WCHAR            Title[NTCON_MAX_TITLE_CHARS];
    WCHAR            OriginalTitle[NTCON_MAX_TITLE_CHARS];
    COLORREF         ColorTable[16];
    NTCON_INPUT_INFO Input;
} NTCON_CONSOLE;

/* ---- Global static pools ---- */

static NTCON_CONSOLE       g_Consoles[NTCON_MAX_CONSOLES];
static NTCON_SCREEN_BUFFER g_Screens[NTCON_MAX_SCREEN_BUFFERS];
static BYTE                g_Scratch[NTCON_SCRATCH_BYTES];
static BOOLEAN             g_Initialized = FALSE;

/* Exact NT 5.1 default VGA palette from server/srvinit.c:2298-2313 */
static const COLORREF g_DefaultColorTable[16] = {
    NTCON_RGB(0x00, 0x00, 0x00),
    NTCON_RGB(0x00, 0x00, 0x80),
    NTCON_RGB(0x00, 0x80, 0x00),
    NTCON_RGB(0x00, 0x80, 0x80),
    NTCON_RGB(0x80, 0x00, 0x00),
    NTCON_RGB(0x80, 0x00, 0x80),
    NTCON_RGB(0x80, 0x80, 0x00),
    NTCON_RGB(0xC0, 0xC0, 0xC0),
    NTCON_RGB(0x80, 0x80, 0x80),
    NTCON_RGB(0x00, 0x00, 0xFF),
    NTCON_RGB(0x00, 0xFF, 0x00),
    NTCON_RGB(0x00, 0xFF, 0xFF),
    NTCON_RGB(0xFF, 0x00, 0x00),
    NTCON_RGB(0xFF, 0x00, 0xFF),
    NTCON_RGB(0xFF, 0xFF, 0x00),
    NTCON_RGB(0xFF, 0xFF, 0xFF)
};

/* ---- Freestanding memory helpers ---- */

static void ntcon_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void ntcon_copy_bytes(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    if (d == s || n == 0) {
        return;
    }
    if (d < s) {
        for (i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else {
        for (i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

static SHORT ntcon_clamp_short(SHORT v, SHORT lo, SHORT hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

/* ---- Lookup helpers (handles are 1-based) ---- */

static NTCON_CONSOLE *ntcon_get_console(DWORD handle) {
    DWORD idx;
    if (handle == 0 || handle > NTCON_MAX_CONSOLES) {
        return NULL;
    }
    idx = handle - 1u;
    if (!g_Consoles[idx].InUse) {
        return NULL;
    }
    return &g_Consoles[idx];
}

static NTCON_SCREEN_BUFFER *ntcon_get_screen(DWORD handle) {
    DWORD idx;
    if (handle == 0 || handle > NTCON_MAX_SCREEN_BUFFERS) {
        return NULL;
    }
    idx = handle - 1u;
    if (!g_Screens[idx].InUse) {
        return NULL;
    }
    return &g_Screens[idx];
}

static SHORT ntcon_phys_row(const NTCON_SCREEN_BUFFER *sb, SHORT y) {
    LONG r = (LONG)sb->FirstRow + (LONG)y;
    LONG h = (LONG)sb->ScreenBufferSize.Y;
    if (h <= 0) {
        return 0;
    }
    r %= h;
    if (r < 0) {
        r += h;
    }
    return (SHORT)r;
}

static NTCON_CHAR_INFO *ntcon_cell_ptr(NTCON_SCREEN_BUFFER *sb, SHORT x, SHORT y) {
    SHORT pr = ntcon_phys_row(sb, y);
    return &sb->Cells[(DWORD)pr * (DWORD)sb->ScreenBufferSize.X + (DWORD)x];
}

static const NTCON_CHAR_INFO *ntcon_cell_cptr(const NTCON_SCREEN_BUFFER *sb, SHORT x, SHORT y) {
    SHORT pr = ntcon_phys_row(sb, y);
    return &sb->Cells[(DWORD)pr * (DWORD)sb->ScreenBufferSize.X + (DWORD)x];
}

static void ntcon_reset_row_meta(NTCON_SCREEN_BUFFER *sb, SHORT physRow) {
    sb->RowMeta[physRow].Left = sb->ScreenBufferSize.X;
    sb->RowMeta[physRow].Right = 0;
    sb->RowMeta[physRow].OldLeft = -1;
    sb->RowMeta[physRow].OldRight = -1;
}

static void ntcon_mark_row_dirty(NTCON_SCREEN_BUFFER *sb, SHORT y, SHORT left, SHORT rightExclusive) {
    SHORT pr = ntcon_phys_row(sb, y);
    NTCON_CHAR_ROW_META *m = &sb->RowMeta[pr];
    if (left < 0) left = 0;
    if (rightExclusive > sb->ScreenBufferSize.X) rightExclusive = sb->ScreenBufferSize.X;
    if (rightExclusive <= left) {
        return;
    }
    if (m->Left > left) {
        m->Left = left;
    }
    if (m->Right < rightExclusive) {
        m->Right = rightExclusive;
    }
}

static void ntcon_clear_row(NTCON_SCREEN_BUFFER *sb, SHORT y, WCHAR fillChar, WORD fillAttr) {
    SHORT pr = ntcon_phys_row(sb, y);
    SHORT x;
    NTCON_CHAR_INFO *row = &sb->Cells[(DWORD)pr * (DWORD)sb->ScreenBufferSize.X];
    for (x = 0; x < sb->ScreenBufferSize.X; x++) {
        row[x].UnicodeChar = fillChar;
        row[x].Attributes = fillAttr;
    }
    ntcon_reset_row_meta(sb, pr);
}

static void ntcon_init_input(NTCON_INPUT_INFO *in, DWORD capacity) {
    if (capacity == 0) {
        capacity = DEFAULT_NUMBER_OF_EVENTS;
    }
    if (capacity > NTCON_MAX_EVENTS) {
        capacity = NTCON_MAX_EVENTS;
    }
    ntcon_zero(in, sizeof(*in));
    in->Capacity = capacity;
    in->RingLen = capacity + 1u;
    in->In = 0;
    in->Out = 0;
    /* Exact default mode from server/input.c:CreateInputBuffer */
    in->InputMode = ENABLE_LINE_INPUT | ENABLE_PROCESSED_INPUT |
                    ENABLE_ECHO_INPUT | ENABLE_MOUSE_INPUT;
}

static void ntcon_ensure_init(void) {
    if (!g_Initialized) {
        ntcon_zero(g_Consoles, sizeof(g_Consoles));
        ntcon_zero(g_Screens, sizeof(g_Screens));
        ntcon_zero(g_Scratch, sizeof(g_Scratch));
        g_Initialized = TRUE;
    }
}

/* ---- Internal scroll helper ---- */

static NTSTATUS ntcon_scroll_region(
    NTCON_SCREEN_BUFFER *sb,
    SHORT srcLeft, SHORT srcTop, SHORT srcRight, SHORT srcBottom,
    BOOLEAN hasClip,
    SHORT clipLeft, SHORT clipTop, SHORT clipRight, SHORT clipBottom,
    SHORT destX, SHORT destY,
    WCHAR fillChar, WORD fillAttr
) {
    SHORT w = sb->ScreenBufferSize.X;
    SHORT h = sb->ScreenBufferSize.Y;
    SHORT srL, srT, srR, srB;
    SHORT clL, clT, clR, clB;
    SHORT dx, dy;
    SHORT dstL, dstT, dstR, dstB;
    SHORT rowStep, colStep;
    SHORT x, y;
    SHORT validW, validH;
    NTCON_CHAR_INFO fill;

    if (srcRight < srcLeft || srcBottom < srcTop) {
        return STATUS_INVALID_PARAMETER;
    }

    srL = ntcon_clamp_short(srcLeft, 0, (SHORT)(w - 1));
    srT = ntcon_clamp_short(srcTop, 0, (SHORT)(h - 1));
    srR = ntcon_clamp_short(srcRight, 0, (SHORT)(w - 1));
    srB = ntcon_clamp_short(srcBottom, 0, (SHORT)(h - 1));

    if (hasClip) {
        if (clipRight < clipLeft || clipBottom < clipTop) {
            return STATUS_INVALID_PARAMETER;
        }
        clL = ntcon_clamp_short(clipLeft, 0, (SHORT)(w - 1));
        clT = ntcon_clamp_short(clipTop, 0, (SHORT)(h - 1));
        clR = ntcon_clamp_short(clipRight, 0, (SHORT)(w - 1));
        clB = ntcon_clamp_short(clipBottom, 0, (SHORT)(h - 1));
    } else {
        clL = 0;
        clT = 0;
        clR = (SHORT)(w - 1);
        clB = (SHORT)(h - 1);
    }

    /* Fast path: full-width vertical scroll up with no clip rect rotates FirstRow */
    if (!hasClip && srL == 0 && srR == (SHORT)(w - 1) &&
        srT == 1 && srB == (SHORT)(h - 1) && destX == 0 && destY == 0) {
        sb->FirstRow = (SHORT)((sb->FirstRow + 1) % h);
        ntcon_clear_row(sb, (SHORT)(h - 1), fillChar, fillAttr);
        ntcon_mark_row_dirty(sb, (SHORT)(h - 1), 0, w);
        return STATUS_SUCCESS;
    }

    dx = (SHORT)(destX - srcLeft);
    dy = (SHORT)(destY - srcTop);

    fill.UnicodeChar = fillChar;
    fill.Attributes = fillAttr;

    /* Compute clipped destination intersection */
    dstL = (SHORT)(srL + dx);
    dstT = (SHORT)(srT + dy);
    dstR = (SHORT)(srR + dx);
    dstB = (SHORT)(srB + dy);

    if (dstL < clL) dstL = clL;
    if (dstT < clT) dstT = clT;
    if (dstR > clR) dstR = clR;
    if (dstB > clB) dstB = clB;

    validW = (SHORT)(dstR - dstL + 1);
    validH = (SHORT)(dstB - dstT + 1);

    /* Copy overlapping region safely */
    if (validW > 0 && validH > 0) {
        SHORT yStart, yEnd, xStart, xEnd;
        if (dy > 0) {
            yStart = dstB;
            yEnd = (SHORT)(dstT - 1);
            rowStep = -1;
        } else {
            yStart = dstT;
            yEnd = (SHORT)(dstB + 1);
            rowStep = 1;
        }
        if (dx > 0) {
            xStart = dstR;
            xEnd = (SHORT)(dstL - 1);
            colStep = -1;
        } else {
            xStart = dstL;
            xEnd = (SHORT)(dstR + 1);
            colStep = 1;
        }
        for (y = yStart; y != yEnd; y = (SHORT)(y + rowStep)) {
            SHORT srcY = (SHORT)(y - dy);
            for (x = xStart; x != xEnd; x = (SHORT)(x + colStep)) {
                SHORT srcX = (SHORT)(x - dx);
                *ntcon_cell_ptr(sb, x, y) = *ntcon_cell_cptr(sb, srcX, srcY);
            }
            ntcon_mark_row_dirty(sb, y, dstL, (SHORT)(dstR + 1));
        }
    }

    /* Fill vacated source cells that fall inside clip rect and outside written dst rect */
    for (y = srT; y <= srB; y++) {
        if (y < clT || y > clB) {
            continue;
        }
        for (x = srL; x <= srR; x++) {
            if (x < clL || x > clR) {
                continue;
            }
            if (validW > 0 && validH > 0 &&
                x >= dstL && x <= dstR && y >= dstT && y <= dstB) {
                continue;
            }
            *ntcon_cell_ptr(sb, x, y) = fill;
            ntcon_mark_row_dirty(sb, y, x, (SHORT)(x + 1));
        }
    }

    return STATUS_SUCCESS;
}

static void ntcon_scroll_up_one_line(NTCON_SCREEN_BUFFER *sb) {
    SHORT w = sb->ScreenBufferSize.X;
    SHORT h = sb->ScreenBufferSize.Y;
    if (h <= 0) {
        return;
    }
    ntcon_scroll_region(
        sb,
        0, 1, (SHORT)(w - 1), (SHORT)(h - 1),
        FALSE, 0, 0, 0, 0,
        0, 0,
        UNICODE_SPACE, sb->Attributes
    );
}

static void ntcon_advance_line(NTCON_SCREEN_BUFFER *sb) {
    sb->CursorPosition.X = 0;
    if ((SHORT)(sb->CursorPosition.Y + 1) < sb->ScreenBufferSize.Y) {
        sb->CursorPosition.Y = (SHORT)(sb->CursorPosition.Y + 1);
    } else {
        ntcon_scroll_up_one_line(sb);
    }
    sb->CursorMoved = TRUE;
}

static void ntcon_put_char_cell(NTCON_SCREEN_BUFFER *sb, WCHAR ch) {
    SHORT x = sb->CursorPosition.X;
    SHORT y = sb->CursorPosition.Y;
    NTCON_CHAR_INFO *cell = ntcon_cell_ptr(sb, x, y);
    cell->UnicodeChar = ch;
    cell->Attributes = sb->Attributes;
    ntcon_mark_row_dirty(sb, y, x, (SHORT)(x + 1));

    if ((SHORT)(x + 1) < sb->ScreenBufferSize.X) {
        sb->CursorPosition.X = (SHORT)(x + 1);
    } else if (sb->OutputMode & ENABLE_WRAP_AT_EOL_OUTPUT) {
        ntcon_advance_line(sb);
    }
    sb->CursorMoved = TRUE;
}

static DWORD ntcon_input_ready_count(const NTCON_INPUT_INFO *in) {
    if (in->In >= in->Out) {
        return in->In - in->Out;
    }
    return (in->RingLen - in->Out) + in->In;
}

static NTSTATUS ntcon_input_push(NTCON_INPUT_INFO *in, const NTCON_INPUT_RECORD *rec) {
    DWORD next = (in->In + 1u) % in->RingLen;
    if (next == in->Out) {
        return STATUS_BUFFER_OVERFLOW;
    }
    in->Ring[in->In] = *rec;
    in->In = next;
    return STATUS_SUCCESS;
}

static NTSTATUS ntcon_init_screen_buffer(
    NTCON_SCREEN_BUFFER *sb,
    BYTE consoleIndex,
    WORD cols,
    WORD rows
) {
    SHORT y;
    if (cols == 0 || rows == 0 || cols > NTCON_MAX_COLS || rows > NTCON_MAX_ROWS) {
        return STATUS_INVALID_PARAMETER;
    }
    ntcon_zero(sb, sizeof(*sb));
    sb->InUse = TRUE;
    sb->ConsoleIndex = consoleIndex;
    sb->Attributes = DEFAULT_ATTRIBUTES;
    sb->PopupAttributes = DEFAULT_POPUP_ATTRIBUTES;
    sb->Flags = CONSOLE_TEXTMODE_BUFFER;
    sb->OutputMode = ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT;
    sb->RefCount = 1u;
    sb->ScreenBufferSize.X = (SHORT)cols;
    sb->ScreenBufferSize.Y = (SHORT)rows;
    sb->Window.Left = 0;
    sb->Window.Top = 0;
    sb->Window.Right = (SHORT)(cols - 1);
    sb->Window.Bottom = (SHORT)(rows - 1);
    sb->MaxWindowSize.X = (SHORT)cols;
    sb->MaxWindowSize.Y = (SHORT)rows;
    sb->FirstRow = 0;
    sb->CursorMoved = FALSE;
    sb->CursorVisible = TRUE;
    sb->CursorOn = TRUE;
    sb->DoubleCursor = FALSE;
    sb->CursorPosition.X = 0;
    sb->CursorPosition.Y = 0;
    sb->CursorSize = CURSOR_SMALL_SIZE;
    sb->FontY = (WORD)DEFAULT_FONT_Y;
    sb->CursorYSize = (WORD)CURSOR_SIZE_IN_PIXELS(DEFAULT_FONT_Y, CURSOR_SMALL_SIZE);
    sb->UpdatingScreen = 0;

    for (y = 0; y < (SHORT)rows; y++) {
        ntcon_clear_row(sb, y, UNICODE_SPACE, DEFAULT_ATTRIBUTES);
    }
    return STATUS_SUCCESS;
}

/* ---- Exported lifecycle & scratch API ---- */

WASM_EXPORT void NtConResetAll(void) {
    ntcon_zero(g_Consoles, sizeof(g_Consoles));
    ntcon_zero(g_Screens, sizeof(g_Screens));
    ntcon_zero(g_Scratch, sizeof(g_Scratch));
    g_Initialized = TRUE;
}

WASM_EXPORT BYTE *NtConGetScratchPtr(void) {
    ntcon_ensure_init();
    return g_Scratch;
}

WASM_EXPORT DWORD NtConGetScratchSize(void) {
    return NTCON_SCRATCH_BYTES;
}

WASM_EXPORT DWORD NtConGetMaxCols(void) {
    return NTCON_MAX_COLS;
}

WASM_EXPORT DWORD NtConGetMaxRows(void) {
    return NTCON_MAX_ROWS;
}

WASM_EXPORT DWORD NtConGetMaxEvents(void) {
    return NTCON_MAX_EVENTS;
}

WASM_EXPORT DWORD NtConAllocConsole(WORD cols, WORD rows) {
    DWORD ci, si, i;
    NTCON_CONSOLE *con;
    NTCON_SCREEN_BUFFER *sb;

    ntcon_ensure_init();
    if (cols == 0) cols = (WORD)NTCON_DEFAULT_COLS;
    if (rows == 0) rows = (WORD)NTCON_DEFAULT_ROWS;
    if (cols > NTCON_MAX_COLS || rows > NTCON_MAX_ROWS) {
        return 0;
    }

    ci = NTCON_MAX_CONSOLES;
    for (i = 0; i < NTCON_MAX_CONSOLES; i++) {
        if (!g_Consoles[i].InUse) {
            ci = i;
            break;
        }
    }
    if (ci == NTCON_MAX_CONSOLES) {
        return 0;
    }

    si = NTCON_MAX_SCREEN_BUFFERS;
    for (i = 0; i < NTCON_MAX_SCREEN_BUFFERS; i++) {
        if (!g_Screens[i].InUse) {
            si = i;
            break;
        }
    }
    if (si == NTCON_MAX_SCREEN_BUFFERS) {
        return 0;
    }

    con = &g_Consoles[ci];
    sb = &g_Screens[si];
    ntcon_zero(con, sizeof(*con));
    con->InUse = TRUE;
    con->InsertMode = FALSE;
    con->ActiveScreenIndex = (BYTE)si;
    con->RefCount = 1u;
    con->Flags = 0;
    con->BellCount = 0;
    con->CP = DEFAULT_CODE_PAGE;
    con->OutputCP = DEFAULT_CODE_PAGE;
    for (i = 0; i < 16u; i++) {
        con->ColorTable[i] = g_DefaultColorTable[i];
    }
    ntcon_init_input(&con->Input, DEFAULT_NUMBER_OF_EVENTS);

    if (ntcon_init_screen_buffer(sb, (BYTE)ci, cols, rows) != STATUS_SUCCESS) {
        ntcon_zero(con, sizeof(*con));
        return 0;
    }

    return ci + 1u;
}

WASM_EXPORT NTSTATUS NtConFreeConsole(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    BYTE ci;
    DWORD i;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    ci = (BYTE)(conHandle - 1u);
    for (i = 0; i < NTCON_MAX_SCREEN_BUFFERS; i++) {
        if (g_Screens[i].InUse && g_Screens[i].ConsoleIndex == ci) {
            ntcon_zero(&g_Screens[i], sizeof(g_Screens[i]));
        }
    }
    ntcon_zero(con, sizeof(*con));
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConCreateScreenBuffer(DWORD conHandle, WORD cols, WORD rows) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD si;
    if (con == NULL) {
        return 0;
    }
    if (cols == 0) cols = (WORD)NTCON_DEFAULT_COLS;
    if (rows == 0) rows = (WORD)NTCON_DEFAULT_ROWS;
    if (cols > NTCON_MAX_COLS || rows > NTCON_MAX_ROWS) {
        return 0;
    }
    for (si = 0; si < NTCON_MAX_SCREEN_BUFFERS; si++) {
        if (!g_Screens[si].InUse) {
            if (ntcon_init_screen_buffer(&g_Screens[si], (BYTE)(conHandle - 1u), cols, rows) != STATUS_SUCCESS) {
                return 0;
            }
            return si + 1u;
        }
    }
    return 0;
}

WASM_EXPORT NTSTATUS NtConCloseScreenBuffer(DWORD conHandle, DWORD sbHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD si;
    if (con == NULL || sb == NULL || sb->ConsoleIndex != (BYTE)(conHandle - 1u)) {
        return STATUS_INVALID_HANDLE;
    }
    si = sbHandle - 1u;
    ntcon_zero(sb, sizeof(*sb));
    if (con->ActiveScreenIndex == (BYTE)si) {
        DWORD i;
        con->ActiveScreenIndex = 0xFFu;
        for (i = 0; i < NTCON_MAX_SCREEN_BUFFERS; i++) {
            if (g_Screens[i].InUse && g_Screens[i].ConsoleIndex == (BYTE)(conHandle - 1u)) {
                con->ActiveScreenIndex = (BYTE)i;
                break;
            }
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConSetActiveScreenBuffer(DWORD conHandle, DWORD sbHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (con == NULL || sb == NULL || sb->ConsoleIndex != (BYTE)(conHandle - 1u)) {
        return STATUS_INVALID_HANDLE;
    }
    con->ActiveScreenIndex = (BYTE)(sbHandle - 1u);
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetActiveScreenBuffer(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL || con->ActiveScreenIndex == 0xFFu) {
        return 0;
    }
    return (DWORD)con->ActiveScreenIndex + 1u;
}

WASM_EXPORT DWORD NtConGetScreenBufferCount(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD i, count = 0;
    BYTE ci;
    if (con == NULL) {
        return 0;
    }
    ci = (BYTE)(conHandle - 1u);
    for (i = 0; i < NTCON_MAX_SCREEN_BUFFERS; i++) {
        if (g_Screens[i].InUse && g_Screens[i].ConsoleIndex == ci) {
            count++;
        }
    }
    return count;
}

/* ---- Mode flags (server/getset.c SrvGetConsoleMode / SrvSetConsoleMode) ---- */

WASM_EXPORT DWORD NtConGetInputMode(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD mode;
    if (con == NULL) {
        return 0xFFFFFFFFu;
    }
    mode = con->Input.InputMode;
    if (con->Flags & CONSOLE_USE_PRIVATE_FLAGS) {
        mode |= ENABLE_PRIVATE_FLAGS;
        if (con->InsertMode) {
            mode |= ENABLE_INSERT_MODE;
        }
        if (con->Flags & CONSOLE_QUICK_EDIT_MODE) {
            mode |= ENABLE_QUICK_EDIT_MODE;
        }
    }
    return mode;
}

WASM_EXPORT NTSTATUS NtConSetInputMode(DWORD conHandle, DWORD mode) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (mode & ~(INPUT_MODES | PRIVATE_MODES)) {
        return STATUS_INVALID_PARAMETER;
    }
    /* NT 5.1 rule: ENABLE_ECHO_INPUT requires ENABLE_LINE_INPUT */
    if ((mode & (ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT)) == ENABLE_ECHO_INPUT) {
        return STATUS_INVALID_PARAMETER;
    }
    if (mode & PRIVATE_MODES) {
        con->Flags |= CONSOLE_USE_PRIVATE_FLAGS;
        if (mode & ENABLE_QUICK_EDIT_MODE) {
            con->Flags |= CONSOLE_QUICK_EDIT_MODE;
        } else {
            con->Flags &= ~CONSOLE_QUICK_EDIT_MODE;
        }
        con->InsertMode = (mode & ENABLE_INSERT_MODE) ? TRUE : FALSE;
    } else {
        con->Flags &= ~CONSOLE_USE_PRIVATE_FLAGS;
    }
    con->Input.InputMode = mode & INPUT_MODES;
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetOutputMode(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return 0xFFFFFFFFu;
    }
    return sb->OutputMode;
}

WASM_EXPORT NTSTATUS NtConSetOutputMode(DWORD sbHandle, DWORD mode) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (mode & ~OUTPUT_MODES) {
        return STATUS_INVALID_PARAMETER;
    }
    sb->OutputMode = mode;
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetInsertMode(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return 0;
    }
    return con->InsertMode ? 1u : 0u;
}

/* ---- Cursor control (server/cursor.c, inc/output.h) ---- */

WASM_EXPORT DWORD NtConCursorSizeInPixels(DWORD fontY, DWORD size) {
    return CURSOR_SIZE_IN_PIXELS(fontY, size);
}

WASM_EXPORT DWORD NtConCursorYOffsetInPixels(DWORD fontY, DWORD ySize) {
    return CURSOR_Y_OFFSET_IN_PIXELS(fontY, ySize);
}

WASM_EXPORT NTSTATUS NtConSetCursorPosition(DWORD sbHandle, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (x < 0 || y < 0 || x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return STATUS_INVALID_PARAMETER;
    }
    sb->CursorPosition.X = x;
    sb->CursorPosition.Y = y;
    sb->CursorMoved = TRUE;
    return STATUS_SUCCESS;
}

WASM_EXPORT SHORT NtConGetCursorX(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->CursorPosition.X : -1;
}

WASM_EXPORT SHORT NtConGetCursorY(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->CursorPosition.Y : -1;
}

WASM_EXPORT NTSTATUS NtConSetCursorInfo(DWORD sbHandle, DWORD size, BYTE visible) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (size == 0 || size > 100u) {
        return STATUS_INVALID_PARAMETER;
    }
    sb->CursorSize = size;
    sb->CursorVisible = visible ? TRUE : FALSE;
    sb->CursorYSize = (WORD)CURSOR_SIZE_IN_PIXELS(sb->FontY, size);
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetCursorSize(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->CursorSize : 0;
}

WASM_EXPORT DWORD NtConGetCursorVisible(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return (sb && sb->CursorVisible) ? 1u : 0u;
}

WASM_EXPORT DWORD NtConGetCursorYSize(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? (DWORD)sb->CursorYSize : 0;
}

WASM_EXPORT NTSTATUS NtConSetCursorMode(DWORD sbHandle, BYTE doubleCursor) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    sb->DoubleCursor = doubleCursor ? TRUE : FALSE;
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetCursorMode(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return (sb && sb->DoubleCursor) ? 1u : 0u;
}

WASM_EXPORT NTSTATUS NtConHideCursor(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (++sb->UpdatingScreen == 1u) {
        sb->CursorOn = FALSE;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConShowCursor(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (sb->UpdatingScreen > 0) {
        if (--sb->UpdatingScreen == 0) {
            sb->CursorOn = FALSE;
        }
    }
    return STATUS_SUCCESS;
}

/* ---- Text attributes & VGA ColorTable ---- */

WASM_EXPORT NTSTATUS NtConSetTextAttribute(DWORD sbHandle, WORD attr) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (attr & ~VALID_TEXT_ATTRIBUTES) {
        return STATUS_INVALID_PARAMETER;
    }
    sb->Attributes = attr;
    return STATUS_SUCCESS;
}

WASM_EXPORT WORD NtConGetTextAttribute(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->Attributes : 0;
}

WASM_EXPORT NTSTATUS NtConSetPopupAttributes(DWORD sbHandle, WORD attr) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (attr & ~VALID_TEXT_ATTRIBUTES) {
        return STATUS_INVALID_PARAMETER;
    }
    sb->PopupAttributes = attr;
    return STATUS_SUCCESS;
}

WASM_EXPORT WORD NtConGetPopupAttributes(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->PopupAttributes : 0;
}

WASM_EXPORT COLORREF NtConGetColorTableEntry(DWORD conHandle, BYTE index) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL || index >= 16u) {
        return 0;
    }
    return con->ColorTable[index];
}

WASM_EXPORT NTSTATUS NtConSetColorTableEntry(DWORD conHandle, BYTE index, COLORREF rgb) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (index >= 16u) {
        return STATUS_INVALID_PARAMETER;
    }
    con->ColorTable[index] = rgb & 0x00FFFFFFu;
    return STATUS_SUCCESS;
}

/* ---- Window / screen buffer rect clamping & resize ---- */

WASM_EXPORT SHORT NtConGetScreenBufferWidth(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->ScreenBufferSize.X : 0;
}

WASM_EXPORT SHORT NtConGetScreenBufferHeight(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->ScreenBufferSize.Y : 0;
}

WASM_EXPORT SHORT NtConGetWindowLeft(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->Window.Left : 0;
}

WASM_EXPORT SHORT NtConGetWindowTop(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->Window.Top : 0;
}

WASM_EXPORT SHORT NtConGetWindowRight(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->Window.Right : 0;
}

WASM_EXPORT SHORT NtConGetWindowBottom(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->Window.Bottom : 0;
}

WASM_EXPORT SHORT NtConGetWindowWidth(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? WINDOW_SIZE_X(&sb->Window) : 0;
}

WASM_EXPORT SHORT NtConGetWindowHeight(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? WINDOW_SIZE_Y(&sb->Window) : 0;
}

WASM_EXPORT NTSTATUS NtConSetMaxWindowSize(DWORD sbHandle, SHORT maxCols, SHORT maxRows) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (maxCols <= 0 || maxRows <= 0 ||
        maxCols > (SHORT)NTCON_MAX_COLS || maxRows > (SHORT)NTCON_MAX_ROWS) {
        return STATUS_INVALID_PARAMETER;
    }
    sb->MaxWindowSize.X = maxCols;
    sb->MaxWindowSize.Y = maxRows;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConSetWindowInfo(
    DWORD sbHandle,
    BYTE absolute,
    SHORT left, SHORT top, SHORT right, SHORT bottom
) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    NTCON_SMALL_RECT w;
    SHORT newW, newH;

    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (absolute) {
        w.Left = left;
        w.Top = top;
        w.Right = right;
        w.Bottom = bottom;
    } else {
        w.Left = (SHORT)(sb->Window.Left + left);
        w.Top = (SHORT)(sb->Window.Top + top);
        w.Right = (SHORT)(sb->Window.Right + right);
        w.Bottom = (SHORT)(sb->Window.Bottom + bottom);
    }

    if (w.Right < w.Left || w.Bottom < w.Top) {
        return STATUS_INVALID_PARAMETER;
    }
    if (w.Left < 0 || w.Top < 0 ||
        w.Right >= sb->ScreenBufferSize.X || w.Bottom >= sb->ScreenBufferSize.Y) {
        return STATUS_INVALID_PARAMETER;
    }
    newW = WINDOW_SIZE_X(&w);
    newH = WINDOW_SIZE_Y(&w);
    if (newW > sb->MaxWindowSize.X || newH > sb->MaxWindowSize.Y) {
        return STATUS_INVALID_PARAMETER;
    }

    sb->Window = w;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConSetScreenBufferSize(DWORD sbHandle, SHORT newCols, SHORT newRows) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    SHORT oldCols, oldRows;
    SHORT winW, winH;
    SHORT x, y, copyCols, copyRows;
    static NTCON_CHAR_INFO tmpCells[NTCON_MAX_ROWS * NTCON_MAX_COLS];

    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (newCols <= 0 || newRows <= 0 ||
        newCols > (SHORT)NTCON_MAX_COLS || newRows > (SHORT)NTCON_MAX_ROWS) {
        return STATUS_INVALID_PARAMETER;
    }

    winW = WINDOW_SIZE_X(&sb->Window);
    winH = WINDOW_SIZE_Y(&sb->Window);
    if (newCols < winW || newRows < winH) {
        return STATUS_INVALID_PARAMETER;
    }

    oldCols = sb->ScreenBufferSize.X;
    oldRows = sb->ScreenBufferSize.Y;
    if (newCols == oldCols && newRows == oldRows) {
        return STATUS_SUCCESS;
    }

    copyCols = (oldCols < newCols) ? oldCols : newCols;
    copyRows = (oldRows < newRows) ? oldRows : newRows;

    for (y = 0; y < newRows; y++) {
        for (x = 0; x < newCols; x++) {
            NTCON_CHAR_INFO *dst = &tmpCells[(DWORD)y * (DWORD)newCols + (DWORD)x];
            if (y < copyRows && x < copyCols) {
                *dst = *ntcon_cell_cptr(sb, x, y);
            } else {
                dst->UnicodeChar = UNICODE_SPACE;
                dst->Attributes = sb->Attributes;
            }
        }
    }

    ntcon_copy_bytes(sb->Cells, tmpCells, (size_t)newCols * (size_t)newRows * sizeof(NTCON_CHAR_INFO));
    sb->ScreenBufferSize.X = newCols;
    sb->ScreenBufferSize.Y = newRows;
    sb->FirstRow = 0;
    for (y = 0; y < newRows; y++) {
        ntcon_reset_row_meta(sb, y);
    }

    /* Clamp cursor inside new buffer bounds */
    sb->CursorPosition.X = ntcon_clamp_short(sb->CursorPosition.X, 0, (SHORT)(newCols - 1));
    sb->CursorPosition.Y = ntcon_clamp_short(sb->CursorPosition.Y, 0, (SHORT)(newRows - 1));
    sb->CursorMoved = TRUE;

    /* Clamp window inside new buffer bounds */
    if (sb->Window.Right >= newCols) {
        sb->Window.Right = (SHORT)(newCols - 1);
        sb->Window.Left = (SHORT)(sb->Window.Right - winW + 1);
    }
    if (sb->Window.Bottom >= newRows) {
        sb->Window.Bottom = (SHORT)(newRows - 1);
        sb->Window.Top = (SHORT)(sb->Window.Bottom - winH + 1);
    }
    if (newCols > sb->MaxWindowSize.X) sb->MaxWindowSize.X = newCols;
    if (newRows > sb->MaxWindowSize.Y) sb->MaxWindowSize.Y = newRows;

    return STATUS_SUCCESS;
}

/* ---- Direct CHAR_INFO grid cell read/write/fill/scroll ---- */

WASM_EXPORT DWORD NtConReadCell(DWORD sbHandle, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    const NTCON_CHAR_INFO *c;
    if (sb == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0xFFFFFFFFu;
    }
    c = ntcon_cell_cptr(sb, x, y);
    return ((DWORD)c->Attributes << 16) | (DWORD)c->UnicodeChar;
}

WASM_EXPORT NTSTATUS NtConWriteCell(DWORD sbHandle, SHORT x, SHORT y, WCHAR ch, WORD attr) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    NTCON_CHAR_INFO *c;
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (x < 0 || y < 0 || x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return STATUS_INVALID_PARAMETER;
    }
    if (attr & ~VALID_TEXT_ATTRIBUTES) {
        return STATUS_INVALID_PARAMETER;
    }
    c = ntcon_cell_ptr(sb, x, y);
    c->UnicodeChar = ch;
    c->Attributes = attr;
    ntcon_mark_row_dirty(sb, y, x, (SHORT)(x + 1));
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConFillOutputCharacterW(DWORD sbHandle, WCHAR ch, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD written = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    while (written < length && cy < sb->ScreenBufferSize.Y) {
        ntcon_cell_ptr(sb, cx, cy)->UnicodeChar = ch;
        ntcon_mark_row_dirty(sb, cy, cx, (SHORT)(cx + 1));
        written++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return written;
}

WASM_EXPORT DWORD NtConFillOutputCharacterA(DWORD sbHandle, BYTE ch, DWORD length, SHORT x, SHORT y) {
    return NtConFillOutputCharacterW(sbHandle, (WCHAR)ch, length, x, y);
}

WASM_EXPORT DWORD NtConFillOutputAttribute(DWORD sbHandle, WORD attr, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD written = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    if (attr & ~VALID_TEXT_ATTRIBUTES) {
        return 0;
    }
    while (written < length && cy < sb->ScreenBufferSize.Y) {
        ntcon_cell_ptr(sb, cx, cy)->Attributes = attr;
        ntcon_mark_row_dirty(sb, cy, cx, (SHORT)(cx + 1));
        written++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return written;
}

WASM_EXPORT DWORD NtConWriteOutputCharacterW(DWORD sbHandle, const WCHAR *src, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD written = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || src == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    while (written < length && cy < sb->ScreenBufferSize.Y) {
        ntcon_cell_ptr(sb, cx, cy)->UnicodeChar = src[written];
        ntcon_mark_row_dirty(sb, cy, cx, (SHORT)(cx + 1));
        written++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return written;
}

WASM_EXPORT DWORD NtConWriteOutputCharacterA(DWORD sbHandle, const BYTE *src, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD written = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || src == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    while (written < length && cy < sb->ScreenBufferSize.Y) {
        ntcon_cell_ptr(sb, cx, cy)->UnicodeChar = (WCHAR)src[written];
        ntcon_mark_row_dirty(sb, cy, cx, (SHORT)(cx + 1));
        written++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return written;
}

WASM_EXPORT DWORD NtConReadOutputCharacterW(DWORD sbHandle, WCHAR *dst, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD read = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || dst == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    while (read < length && cy < sb->ScreenBufferSize.Y) {
        dst[read] = ntcon_cell_cptr(sb, cx, cy)->UnicodeChar;
        read++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return read;
}

WASM_EXPORT DWORD NtConReadOutputAttribute(DWORD sbHandle, WORD *dst, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD read = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || dst == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    while (read < length && cy < sb->ScreenBufferSize.Y) {
        dst[read] = ntcon_cell_cptr(sb, cx, cy)->Attributes;
        read++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return read;
}

WASM_EXPORT DWORD NtConWriteOutputAttribute(DWORD sbHandle, const WORD *src, DWORD length, SHORT x, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD written = 0;
    SHORT cx = x, cy = y;
    if (sb == NULL || src == NULL || x < 0 || y < 0 ||
        x >= sb->ScreenBufferSize.X || y >= sb->ScreenBufferSize.Y) {
        return 0;
    }
    while (written < length && cy < sb->ScreenBufferSize.Y) {
        ntcon_cell_ptr(sb, cx, cy)->Attributes = (WORD)(src[written] & VALID_TEXT_ATTRIBUTES);
        ntcon_mark_row_dirty(sb, cy, cx, (SHORT)(cx + 1));
        written++;
        cx++;
        if (cx >= sb->ScreenBufferSize.X) {
            cx = 0;
            cy++;
        }
    }
    return written;
}

WASM_EXPORT NTSTATUS NtConReadOutputRect(
    DWORD sbHandle,
    NTCON_CHAR_INFO *outBuf,
    SHORT bufCols, SHORT bufRows,
    SHORT left, SHORT top, SHORT right, SHORT bottom
) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    SHORT r, c, w, h;
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (outBuf == NULL || bufCols <= 0 || bufRows <= 0 || right < left || bottom < top) {
        return STATUS_INVALID_PARAMETER;
    }
    if (left < 0) left = 0;
    if (top < 0) top = 0;
    if (right >= sb->ScreenBufferSize.X) right = (SHORT)(sb->ScreenBufferSize.X - 1);
    if (bottom >= sb->ScreenBufferSize.Y) bottom = (SHORT)(sb->ScreenBufferSize.Y - 1);
    if (right < left || bottom < top) {
        return STATUS_INVALID_PARAMETER;
    }
    w = (SHORT)(right - left + 1);
    h = (SHORT)(bottom - top + 1);
    if (w > bufCols) w = bufCols;
    if (h > bufRows) h = bufRows;

    for (r = 0; r < h; r++) {
        for (c = 0; c < w; c++) {
            outBuf[(DWORD)r * (DWORD)bufCols + (DWORD)c] =
                *ntcon_cell_cptr(sb, (SHORT)(left + c), (SHORT)(top + r));
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConWriteOutputRect(
    DWORD sbHandle,
    const NTCON_CHAR_INFO *srcBuf,
    SHORT bufCols, SHORT bufRows,
    SHORT left, SHORT top, SHORT right, SHORT bottom
) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    SHORT r, c, w, h;
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (srcBuf == NULL || bufCols <= 0 || bufRows <= 0 || right < left || bottom < top) {
        return STATUS_INVALID_PARAMETER;
    }
    if (left < 0) left = 0;
    if (top < 0) top = 0;
    if (right >= sb->ScreenBufferSize.X) right = (SHORT)(sb->ScreenBufferSize.X - 1);
    if (bottom >= sb->ScreenBufferSize.Y) bottom = (SHORT)(sb->ScreenBufferSize.Y - 1);
    if (right < left || bottom < top) {
        return STATUS_INVALID_PARAMETER;
    }
    w = (SHORT)(right - left + 1);
    h = (SHORT)(bottom - top + 1);
    if (w > bufCols) w = bufCols;
    if (h > bufRows) h = bufRows;

    for (r = 0; r < h; r++) {
        for (c = 0; c < w; c++) {
            NTCON_CHAR_INFO cell = srcBuf[(DWORD)r * (DWORD)bufCols + (DWORD)c];
            cell.Attributes = (WORD)(cell.Attributes & VALID_TEXT_ATTRIBUTES);
            *ntcon_cell_ptr(sb, (SHORT)(left + c), (SHORT)(top + r)) = cell;
        }
        ntcon_mark_row_dirty(sb, (SHORT)(top + r), left, (SHORT)(left + w));
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConScrollScreenBuffer(
    DWORD sbHandle,
    SHORT srcLeft, SHORT srcTop, SHORT srcRight, SHORT srcBottom,
    BYTE hasClip,
    SHORT clipLeft, SHORT clipTop, SHORT clipRight, SHORT clipBottom,
    SHORT destX, SHORT destY,
    WCHAR fillChar, WORD fillAttr
) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (fillAttr & ~VALID_TEXT_ATTRIBUTES) {
        return STATUS_INVALID_PARAMETER;
    }
    return ntcon_scroll_region(
        sb,
        srcLeft, srcTop, srcRight, srcBottom,
        hasClip ? TRUE : FALSE,
        clipLeft, clipTop, clipRight, clipBottom,
        destX, destY,
        fillChar, fillAttr
    );
}

WASM_EXPORT SHORT NtConGetFirstRow(DWORD sbHandle) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    return sb ? sb->FirstRow : -1;
}

WASM_EXPORT SHORT NtConGetRowDirtyLeft(DWORD sbHandle, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL || y < 0 || y >= sb->ScreenBufferSize.Y) {
        return -1;
    }
    return sb->RowMeta[ntcon_phys_row(sb, y)].Left;
}

WASM_EXPORT SHORT NtConGetRowDirtyRight(DWORD sbHandle, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL || y < 0 || y >= sb->ScreenBufferSize.Y) {
        return -1;
    }
    return sb->RowMeta[ntcon_phys_row(sb, y)].Right;
}

WASM_EXPORT NTSTATUS NtConResetRowDirty(DWORD sbHandle, SHORT y) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    if (sb == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (y < 0 || y >= sb->ScreenBufferSize.Y) {
        return STATUS_INVALID_PARAMETER;
    }
    ntcon_reset_row_meta(sb, ntcon_phys_row(sb, y));
    return STATUS_SUCCESS;
}

/* ---- Stream output (server/stream.c WriteChars) ---- */

static void ntcon_write_single_stream_char(NTCON_SCREEN_BUFFER *sb, WCHAR ch) {
    if (sb->OutputMode & ENABLE_PROCESSED_OUTPUT) {
        if (ch == UNICODE_CARRIAGERETURN) {
            sb->CursorPosition.X = 0;
            sb->CursorMoved = TRUE;
            return;
        }
        if (ch == UNICODE_LINEFEED) {
            ntcon_advance_line(sb);
            return;
        }
        if (ch == UNICODE_BACKSPACE) {
            if (sb->CursorPosition.X > 0) {
                sb->CursorPosition.X = (SHORT)(sb->CursorPosition.X - 1);
            } else if (sb->CursorPosition.Y > 0) {
                sb->CursorPosition.Y = (SHORT)(sb->CursorPosition.Y - 1);
                sb->CursorPosition.X = (SHORT)(sb->ScreenBufferSize.X - 1);
            }
            sb->CursorMoved = TRUE;
            return;
        }
        if (ch == UNICODE_TAB) {
            SHORT spaces = (SHORT)NUMBER_OF_SPACES_IN_TAB(sb->CursorPosition.X);
            SHORT i;
            for (i = 0; i < spaces; i++) {
                ntcon_put_char_cell(sb, UNICODE_SPACE);
            }
            return;
        }
        if (ch == UNICODE_BELL) {
            g_Consoles[sb->ConsoleIndex].BellCount++;
            return;
        }
    }
    ntcon_put_char_cell(sb, ch);
}

WASM_EXPORT DWORD NtConWriteCharsW(DWORD sbHandle, const WCHAR *src, DWORD length) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD i;
    if (sb == NULL || src == NULL) {
        return 0;
    }
    for (i = 0; i < length; i++) {
        ntcon_write_single_stream_char(sb, src[i]);
    }
    return length;
}

WASM_EXPORT DWORD NtConWriteCharsA(DWORD sbHandle, const BYTE *src, DWORD length) {
    NTCON_SCREEN_BUFFER *sb = ntcon_get_screen(sbHandle);
    DWORD i;
    if (sb == NULL || src == NULL) {
        return 0;
    }
    for (i = 0; i < length; i++) {
        ntcon_write_single_stream_char(sb, (WCHAR)src[i]);
    }
    return length;
}

WASM_EXPORT DWORD NtConGetBellCount(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    return con ? con->BellCount : 0;
}

/* ---- Input event circular buffer (inc/input.h, server/input.c) ---- */

WASM_EXPORT DWORD NtConGetNumberOfInputEvents(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return 0;
    }
    return ntcon_input_ready_count(&con->Input);
}

WASM_EXPORT DWORD NtConGetInputBufferCapacity(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    return con ? con->Input.Capacity : 0;
}

WASM_EXPORT NTSTATUS NtConSetInputBufferCapacity(DWORD conHandle, DWORD capacity) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (capacity == 0 || capacity > NTCON_MAX_EVENTS) {
        return STATUS_INVALID_PARAMETER;
    }
    ntcon_init_input(&con->Input, capacity);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConFlushInputBuffer(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    con->Input.In = 0;
    con->Input.Out = 0;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConFlushAllButKeys(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_INFO *in;
    DWORD count, i;
    DWORD writeIdx;
    static NTCON_INPUT_RECORD keep[NTCON_MAX_EVENTS];

    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    in = &con->Input;
    count = ntcon_input_ready_count(in);
    writeIdx = 0;
    for (i = 0; i < count; i++) {
        DWORD idx = (in->Out + i) % in->RingLen;
        if (in->Ring[idx].EventType == KEY_EVENT) {
            keep[writeIdx++] = in->Ring[idx];
        }
    }
    in->Out = 0;
    in->In = 0;
    for (i = 0; i < writeIdx; i++) {
        in->Ring[in->In] = keep[i];
        in->In = (in->In + 1u) % in->RingLen;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS NtConWriteInputKeyEvent(
    DWORD conHandle,
    BYTE keyDown,
    WORD repeatCount,
    WORD virtualKeyCode,
    WORD virtualScanCode,
    WCHAR unicodeChar,
    DWORD controlKeyState
) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_RECORD rec;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    ntcon_zero(&rec, sizeof(rec));
    rec.EventType = KEY_EVENT;
    rec.Event.KeyEvent.bKeyDown = keyDown ? 1u : 0u;
    rec.Event.KeyEvent.wRepeatCount = repeatCount ? repeatCount : 1u;
    rec.Event.KeyEvent.wVirtualKeyCode = virtualKeyCode;
    rec.Event.KeyEvent.wVirtualScanCode = virtualScanCode;
    rec.Event.KeyEvent.UnicodeChar = unicodeChar;
    rec.Event.KeyEvent.dwControlKeyState = controlKeyState;
    return ntcon_input_push(&con->Input, &rec);
}

WASM_EXPORT NTSTATUS NtConWriteInputMouseEvent(
    DWORD conHandle,
    SHORT x,
    SHORT y,
    DWORD buttonState,
    DWORD controlKeyState,
    DWORD eventFlags
) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_RECORD rec;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    ntcon_zero(&rec, sizeof(rec));
    rec.EventType = MOUSE_EVENT;
    rec.Event.MouseEvent.dwMousePosition.X = x;
    rec.Event.MouseEvent.dwMousePosition.Y = y;
    rec.Event.MouseEvent.dwButtonState = buttonState;
    rec.Event.MouseEvent.dwControlKeyState = controlKeyState;
    rec.Event.MouseEvent.dwEventFlags = eventFlags;
    return ntcon_input_push(&con->Input, &rec);
}

WASM_EXPORT NTSTATUS NtConWriteInputWindowSizeEvent(DWORD conHandle, SHORT cols, SHORT rows) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_RECORD rec;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    ntcon_zero(&rec, sizeof(rec));
    rec.EventType = WINDOW_BUFFER_SIZE_EVENT;
    rec.Event.WindowBufferSizeEvent.dwSize.X = cols;
    rec.Event.WindowBufferSizeEvent.dwSize.Y = rows;
    return ntcon_input_push(&con->Input, &rec);
}

WASM_EXPORT NTSTATUS NtConWriteInputMenuEvent(DWORD conHandle, UINT commandId) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_RECORD rec;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    ntcon_zero(&rec, sizeof(rec));
    rec.EventType = MENU_EVENT;
    rec.Event.MenuEvent.dwCommandId = commandId;
    return ntcon_input_push(&con->Input, &rec);
}

WASM_EXPORT NTSTATUS NtConWriteInputFocusEvent(DWORD conHandle, BYTE setFocus) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_RECORD rec;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    ntcon_zero(&rec, sizeof(rec));
    rec.EventType = FOCUS_EVENT;
    rec.Event.FocusEvent.bSetFocus = setFocus ? 1u : 0u;
    return ntcon_input_push(&con->Input, &rec);
}

WASM_EXPORT DWORD NtConReadInputRecords(
    DWORD conHandle,
    NTCON_INPUT_RECORD *outBuf,
    DWORD maxRecords,
    BYTE peek
) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    NTCON_INPUT_INFO *in;
    DWORD avail, toRead, i, idx;

    if (con == NULL || outBuf == NULL || maxRecords == 0) {
        return 0;
    }
    in = &con->Input;
    avail = ntcon_input_ready_count(in);
    toRead = (avail < maxRecords) ? avail : maxRecords;
    idx = in->Out;
    for (i = 0; i < toRead; i++) {
        outBuf[i] = in->Ring[idx];
        idx = (idx + 1u) % in->RingLen;
    }
    if (!peek) {
        in->Out = idx;
    }
    return toRead;
}

/* ---- Title and CodePage state (server/getset.c) ---- */

WASM_EXPORT NTSTATUS NtConSetTitleW(DWORD conHandle, const WCHAR *title, DWORD lenChars) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD n, i;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (title == NULL && lenChars > 0) {
        return STATUS_INVALID_PARAMETER;
    }
    n = (lenChars < (NTCON_MAX_TITLE_CHARS - 1u)) ? lenChars : (NTCON_MAX_TITLE_CHARS - 1u);
    for (i = 0; i < n; i++) {
        con->Title[i] = title[i];
    }
    con->Title[n] = 0;
    con->TitleLength = (USHORT)n;
    if (con->OriginalTitleLength == 0) {
        for (i = 0; i <= n; i++) {
            con->OriginalTitle[i] = con->Title[i];
        }
        con->OriginalTitleLength = (USHORT)n;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetTitleW(DWORD conHandle, WCHAR *outBuf, DWORD maxChars) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD n, i;
    if (con == NULL || outBuf == NULL || maxChars == 0) {
        return 0;
    }
    n = con->TitleLength;
    if (n >= maxChars) {
        n = maxChars - 1u;
    }
    for (i = 0; i < n; i++) {
        outBuf[i] = con->Title[i];
    }
    outBuf[n] = 0;
    return n;
}

WASM_EXPORT NTSTATUS NtConSetTitleA(DWORD conHandle, const BYTE *title, DWORD lenBytes) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD n, i;
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (title == NULL && lenBytes > 0) {
        return STATUS_INVALID_PARAMETER;
    }
    n = (lenBytes < (NTCON_MAX_TITLE_CHARS - 1u)) ? lenBytes : (NTCON_MAX_TITLE_CHARS - 1u);
    for (i = 0; i < n; i++) {
        con->Title[i] = (WCHAR)title[i];
    }
    con->Title[n] = 0;
    con->TitleLength = (USHORT)n;
    if (con->OriginalTitleLength == 0) {
        for (i = 0; i <= n; i++) {
            con->OriginalTitle[i] = con->Title[i];
        }
        con->OriginalTitleLength = (USHORT)n;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD NtConGetTitleA(DWORD conHandle, BYTE *outBuf, DWORD maxBytes) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD n, i;
    if (con == NULL || outBuf == NULL || maxBytes == 0) {
        return 0;
    }
    n = con->TitleLength;
    if (n >= maxBytes) {
        n = maxBytes - 1u;
    }
    for (i = 0; i < n; i++) {
        outBuf[i] = (con->Title[i] <= 0xFFu) ? (BYTE)con->Title[i] : (BYTE)'?';
    }
    outBuf[n] = 0;
    return n;
}

WASM_EXPORT DWORD NtConGetOriginalTitleW(DWORD conHandle, WCHAR *outBuf, DWORD maxChars) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    DWORD n, i;
    if (con == NULL || outBuf == NULL || maxChars == 0) {
        return 0;
    }
    n = con->OriginalTitleLength;
    if (n >= maxChars) {
        n = maxChars - 1u;
    }
    for (i = 0; i < n; i++) {
        outBuf[i] = con->OriginalTitle[i];
    }
    outBuf[n] = 0;
    return n;
}

WASM_EXPORT UINT NtConGetCP(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    return con ? con->CP : 0;
}

WASM_EXPORT NTSTATUS NtConSetCP(DWORD conHandle, UINT codePage) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (codePage == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    con->CP = codePage;
    return STATUS_SUCCESS;
}

WASM_EXPORT UINT NtConGetOutputCP(DWORD conHandle) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    return con ? con->OutputCP : 0;
}

WASM_EXPORT NTSTATUS NtConSetOutputCP(DWORD conHandle, UINT codePage) {
    NTCON_CONSOLE *con = ntcon_get_console(conHandle);
    if (con == NULL) {
        return STATUS_INVALID_HANDLE;
    }
    if (codePage == 0) {
        return STATUS_INVALID_PARAMETER;
    }
    con->OutputCP = codePage;
    return STATUS_SUCCESS;
}
