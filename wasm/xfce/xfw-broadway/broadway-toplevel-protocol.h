/*
 * vibeOS extension of the GTK 3 Broadway client protocol: a toplevel
 * registry shared by all clients of one broadwayd.
 *
 * Upstream GTK 3.24 Broadway (gdk/broadway/broadway-protocol.h) lets each
 * client create, show, move and focus only its own surfaces, and GDK never
 * tells broadwayd a window title. This header adds, on the same byte stream
 * and with the same framing (every message starts with a guint32 size):
 *
 *  - GDK client requests that publish a toplevel's title, application id,
 *    icon and state to broadwayd;
 *  - a manager request (WATCH_TOPLEVELS) after which broadwayd sends a
 *    snapshot of every toplevel of every client, then change notifications;
 *  - a manager request (TOPLEVEL_ACTION) that activates, closes, minimizes,
 *    maximizes, fullscreens, moves or resizes another client's toplevel;
 *  - one new event, WM_REQUEST, that broadwayd forwards to the owning GDK
 *    client for the actions only that client can perform (GDK owns window
 *    geometry and state on Broadway);
 *  - one new event, SCREEN_SCALE, that gives every GDK client the browser's
 *    device pixel scale (see below).
 *
 * Compatibility: request and reply type values start at 0x7600, far above
 * upstream's BroadwayRequestType (0 to 14) and BroadwayReplyType (0 to 5).
 * An unpatched broadwayd logs "Unknown request of type N" and ignores the
 * requests; an unpatched GDK client drops WM_REQUEST with "Unknown input
 * command"; old clients that never publish metadata are still listed by
 * broadwayd from their visible surfaces. No upstream struct changes size.
 *
 * Copyright (c) 2026 vibeOS contributors. LGPL-2.1-or-later, like
 * libxfce4windowing and GTK's Broadway backend which use it.
 */
#ifndef BROADWAY_TOPLEVEL_PROTOCOL_H
#define BROADWAY_TOPLEVEL_PROTOCOL_H

#include "broadway-protocol.h"

#define BROADWAY_TOPLEVEL_PROTOCOL_VERSION 1

/* Largest icon a GDK client publishes (pixels per side). */
#define BROADWAY_TOPLEVEL_ICON_MAX 64
/* Largest title or id published, in bytes. Longer UTF-8 is truncated at a
 * character boundary. */
#define BROADWAY_TOPLEVEL_TEXT_MAX 1024

/* Round a variable message size up to the 4-byte framing. */
#define BROADWAY_TOPLEVEL_PAD4(n) (((n) + 3u) & ~3u)

typedef enum {
  /* GDK client to broadwayd, about the sender's own toplevels */
  BROADWAY_REQUEST_SET_TITLE = 0x7600,
  BROADWAY_REQUEST_SET_APP_ID,
  BROADWAY_REQUEST_SET_ICON,
  BROADWAY_REQUEST_SET_TOPLEVEL_STATE,
  /* manager to broadwayd, about every client's toplevels */
  BROADWAY_REQUEST_WATCH_TOPLEVELS,
  BROADWAY_REQUEST_TOPLEVEL_ACTION
} BroadwayToplevelRequestType;

typedef enum {
  BROADWAY_REPLY_TOPLEVEL = 0x7600,     /* a toplevel appeared or changed */
  BROADWAY_REPLY_TOPLEVEL_ICON,         /* a toplevel's icon changed */
  BROADWAY_REPLY_TOPLEVEL_REMOVED,      /* destroyed or withdrawn */
  BROADWAY_REPLY_TOPLEVEL_STACKING,     /* stacking order, focus, screen size */
  BROADWAY_REPLY_TOPLEVELS_DONE         /* end of the WATCH_TOPLEVELS snapshot */
} BroadwayToplevelReplyType;

/* Toplevel state bits. The low 16 bits are published by the owning GDK
 * client; the high bits are computed by broadwayd. */
typedef enum {
  BROADWAY_TOPLEVEL_STATE_MAPPED = 1 << 0,       /* shown with gdk_window_show */
  BROADWAY_TOPLEVEL_STATE_MINIMIZED = 1 << 1,
  BROADWAY_TOPLEVEL_STATE_MAXIMIZED = 1 << 2,
  BROADWAY_TOPLEVEL_STATE_FULLSCREEN = 1 << 3,
  BROADWAY_TOPLEVEL_STATE_SKIP_TASKBAR = 1 << 4,
  BROADWAY_TOPLEVEL_STATE_SKIP_PAGER = 1 << 5,
  BROADWAY_TOPLEVEL_STATE_URGENT = 1 << 6,
  /* the program made the window undecorated (gtk_window_set_decorated
   * (FALSE)): vibeOS draws no frame. Published by
   * wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c, not by GDK. */
  BROADWAY_TOPLEVEL_STATE_UNDECORATED = 1 << 7,
  /* the window draws its own title bar and buttons (a GtkHeaderBar set with
   * gtk_window_set_titlebar): vibeOS manages it without a titlebar of its
   * own. Published by vibeos-gtk-frame.c as well. */
  BROADWAY_TOPLEVEL_STATE_CLIENT_DECORATED = 1 << 8,
  /* a panel that reserves the screen edge it touches: xfce4-panel's
   * enable-struts ("Reserve space on borders") with autohide off, the rule
   * of panel_window_screen_struts_edge (). Its geometry is the strut; the
   * work area of libxfce4windowing's monitors and of vibeOS leaves it out.
   * Published by vibeos-gtk-frame.c. */
  BROADWAY_TOPLEVEL_STATE_STRUTS = 1 << 9,
  BROADWAY_TOPLEVEL_STATE_ACTIVE = 1 << 16,      /* broadwayd keyboard focus */
  BROADWAY_TOPLEVEL_STATE_VISIBLE = 1 << 17,     /* surface shown in the browser */
  BROADWAY_TOPLEVEL_STATE_MODAL = 1 << 18        /* upstream SET_MODAL_HINT */
} BroadwayToplevelState;

#define BROADWAY_TOPLEVEL_CLIENT_STATE_MASK 0xffffu

typedef enum {
  BROADWAY_TOPLEVEL_ACTION_ACTIVATE = 1,   /* broadwayd: unminimize, raise, focus */
  BROADWAY_TOPLEVEL_ACTION_CLOSE,          /* broadwayd: DELETE_NOTIFY to the owner */
  BROADWAY_TOPLEVEL_ACTION_MINIMIZE,       /* owner: gdk_window_iconify */
  BROADWAY_TOPLEVEL_ACTION_UNMINIMIZE,     /* owner: gdk_window_deiconify */
  BROADWAY_TOPLEVEL_ACTION_MAXIMIZE,       /* owner: gdk_window_maximize */
  BROADWAY_TOPLEVEL_ACTION_UNMAXIMIZE,     /* owner: gdk_window_unmaximize */
  BROADWAY_TOPLEVEL_ACTION_FULLSCREEN,     /* owner: gdk_window_fullscreen */
  BROADWAY_TOPLEVEL_ACTION_UNFULLSCREEN,   /* owner: gdk_window_unfullscreen */
  BROADWAY_TOPLEVEL_ACTION_MOVE_RESIZE,    /* owner: gdk_window_move_resize */
  BROADWAY_TOPLEVEL_ACTION_SET_SKIP_TASKBAR, /* owner, x = 0 or 1 */
  BROADWAY_TOPLEVEL_ACTION_SET_SKIP_PAGER, /* owner, x = 0 or 1 */
  BROADWAY_TOPLEVEL_ACTION_CLEAR_FOCUS     /* broadwayd: focus out of the named window */
} BroadwayToplevelAction;

/* Requests. Variable parts follow the fixed fields; the request size is
 * BROADWAY_TOPLEVEL_PAD4 (G_STRUCT_OFFSET (type, data) + data bytes). */

typedef struct {
  BroadwayRequestBase base;
  guint32 id;
  guint32 length;          /* title bytes, without the NUL */
  char data[4];            /* NUL-terminated UTF-8 */
} BroadwayRequestSetTitle;

typedef struct {
  BroadwayRequestBase base;
  guint32 id;
  guint32 pid;
  guint32 app_id_length;   /* g_get_prgname () */
  guint32 class_length;    /* gdk_get_program_class () */
  char data[4];            /* app id NUL class NUL */
} BroadwayRequestSetAppId;

typedef struct {
  BroadwayRequestBase base;
  guint32 id;
  guint32 width;           /* 0 removes the icon */
  guint32 height;
  guint8 data[4];          /* width * height * 4 bytes, RGBA, not premultiplied */
} BroadwayRequestSetIcon;

typedef struct {
  BroadwayRequestBase base;
  guint32 id;
  guint32 state;           /* BROADWAY_TOPLEVEL_CLIENT_STATE_MASK bits */
  guint32 type_hint;       /* GdkWindowTypeHint */
} BroadwayRequestSetToplevelState;

typedef struct {
  BroadwayRequestBase base;
  guint32 version;         /* BROADWAY_TOPLEVEL_PROTOCOL_VERSION */
} BroadwayRequestWatchToplevels;

typedef struct {
  BroadwayRequestBase base;
  guint32 id;
  guint32 action;          /* BroadwayToplevelAction */
  gint32 x;
  gint32 y;
  gint32 width;
  gint32 height;
} BroadwayRequestToplevelAction;

/* Replies, broadwayd to a manager. in_reply_to is 0 except for DONE. */

typedef struct {
  BroadwayReplyBase base;
  guint32 id;
  guint32 client_id;       /* broadwayd client connection that owns it */
  guint32 pid;
  guint32 state;           /* BroadwayToplevelState */
  guint32 type_hint;       /* GdkWindowTypeHint */
  guint32 transient_for;   /* toplevel id, 0 for none */
  gint32 x;
  gint32 y;
  gint32 width;
  gint32 height;
  guint32 workspace;       /* broadwayd has one workspace: always 0 */
  guint32 title_length;
  guint32 app_id_length;
  guint32 class_length;
  char data[4];            /* title NUL app id NUL class NUL */
} BroadwayReplyToplevel;

typedef struct {
  BroadwayReplyBase base;
  guint32 id;
  guint32 width;           /* 0 when the client removed its icon */
  guint32 height;
  guint8 data[4];          /* RGBA, not premultiplied */
} BroadwayReplyToplevelIcon;

typedef struct {
  BroadwayReplyBase base;
  guint32 id;
} BroadwayReplyToplevelRemoved;

typedef struct {
  BroadwayReplyBase base;
  guint32 active_id;       /* 0 when no listed toplevel has focus */
  guint32 screen_width;
  guint32 screen_height;
  guint32 n_ids;
  guint32 ids[1];          /* listed toplevels, bottom-most first */
} BroadwayReplyToplevelStacking;

typedef struct {
  BroadwayReplyBase base;
  guint32 version;
  guint32 n_toplevels;
} BroadwayReplyToplevelsDone;

/* Event, broadwayd to the owning GDK client (inside BROADWAY_REPLY_EVENT).
 * 'a' is unused by upstream BroadwayEventType. */
#define BROADWAY_EVENT_WM_REQUEST 'a'

typedef struct {
  BroadwayInputBaseMsg base;
  guint32 id;
  guint32 action;          /* BroadwayToplevelAction */
  gint32 x;
  gint32 y;
  gint32 width;
  gint32 height;
} BroadwayInputWmRequest;

G_STATIC_ASSERT (sizeof (BroadwayInputWmRequest) <= sizeof (BroadwayInputMsg));

/* Screen scale. The browser appends its device pixel scale to the
 * SCREEN_SIZE_CHANGED input ('d', width, height, scale); an upstream
 * broadway.js sends no third value and the scale stays 1. broadwayd sends
 * this event to every GDK client when the scale changes, and to a new client
 * after its initial SCREEN_SIZE_CHANGED when the scale is not 1. GDK then
 * renders each surface at width * scale by height * scale pixels; window
 * geometry and input coordinates stay in logical pixels. 'c' is unused by
 * upstream BroadwayEventType. */
#define BROADWAY_EVENT_SCREEN_SCALE 'c'
#define BROADWAY_SCREEN_SCALE_MAX 2

typedef struct {
  BroadwayInputBaseMsg base;
  guint32 scale;
} BroadwayInputScreenScale;

G_STATIC_ASSERT (sizeof (BroadwayInputScreenScale) <= sizeof (BroadwayInputMsg));

#ifdef BROADWAY_TOPLEVELS_DAEMON
/* broadwayd internals: broadway-server.c reports changes to broadwayd.c */
#define BROADWAY_TOPLEVELS_CHANGED_GEOMETRY (1u << 0)
#define BROADWAY_TOPLEVELS_CHANGED_FOCUS    (1u << 1)
#define BROADWAY_TOPLEVELS_CHANGED_STACKING (1u << 2)
#define BROADWAY_TOPLEVELS_CHANGED_SCREEN   (1u << 3)
#define BROADWAY_TOPLEVELS_CHANGED_SCALE    (1u << 4)

/* patched broadwayd.c */
void      broadway_toplevels_server_notify   (gint32 id, guint32 changes);
gboolean  broadway_toplevels_server_takes_click_focus (gint32 id);
/* patched broadway-server.c */
gboolean  broadway_server_toplevel_query     (BroadwayServer *server,
                                              gint32          id,
                                              BroadwayRect   *geometry,
                                              gboolean       *visible,
                                              gint32         *transient_for,
                                              gboolean       *modal_hint);
guint32  *broadway_server_toplevel_stacking  (BroadwayServer *server,
                                              guint32        *n_ids);
gint32    broadway_server_toplevel_focused   (BroadwayServer *server);
guint32   broadway_server_get_screen_scale   (BroadwayServer *server);
#endif

#ifdef GDK_COMPILATION
#include "gdkbroadway-server.h"
/* patched gdkbroadway-server.c */
void _gdk_broadway_server_window_set_title (GdkBroadwayServer *server,
                                            gint               id,
                                            const char        *title);
void _gdk_broadway_server_window_set_app_id (GdkBroadwayServer *server,
                                             gint               id,
                                             const char        *app_id,
                                             const char        *class_name,
                                             guint32            pid);
void _gdk_broadway_server_window_set_icon (GdkBroadwayServer *server,
                                           gint               id,
                                           guint32            width,
                                           guint32            height,
                                           const guint8      *rgba);
void _gdk_broadway_server_window_set_toplevel_state (GdkBroadwayServer *server,
                                                     gint               id,
                                                     guint32            state,
                                                     guint32            type_hint);
#endif

#endif /* BROADWAY_TOPLEVEL_PROTOCOL_H */
