/*
 * libxfce4windowing Broadway backend: the manager connection to broadwayd.
 * See xfw-broadway-connection.h and broadway-toplevel-protocol.h.
 *
 * Copyright (c) 2026 vibeOS contributors.
 *
 * This library is free software; you can redistribute it and/or
 * modify it under the terms of the GNU Lesser General Public
 * License as published by the Free Software Foundation; either
 * version 2.1 of the License, or (at your option) any later version.
 */

#ifdef HAVE_CONFIG_H
#include "config.h"
#endif

#include <stdlib.h>
#include <string.h>

#include <gio/gio.h>
#ifdef G_OS_UNIX
#include <gio/gunixsocketaddress.h>
#endif

#include "xfw-broadway-connection.h"
#include "xfw-broadway-transport.h"

/* How long a native manager waits for broadwayd to answer WATCH_TOPLEVELS.
 * An upstream broadwayd without the vibeOS extension never answers. */
#define WATCH_TIMEOUT_US (5 * G_USEC_PER_SEC)
/* wasm32: daemon pumps without progress before giving up, as GDK does */
#define WATCH_IDLE_PUMPS 64

typedef enum {
    READ_SOME,
    READ_NONE,
    READ_FAILED,
} ReadResult;

struct _XfwBroadwayConnection {
    XfwBroadwayConnectionHandlers handlers;
    gpointer data;

    gchar *display_name;
    GIOStream *stream;
    GInputStream *in;
    GOutputStream *out;
    GSource *source;
    GByteArray *buffer;

    guint32 serial;
    guint32 watch_serial;
    gboolean watch_done;
    guint32 watch_version;
    gboolean lost;

    gint dispatch_depth;
    gboolean free_pending;
};

static void connection_really_free(XfwBroadwayConnection *connection);

/* The same display selection as GDK's _gdk_broadway_server_new () with the
 * display name GDK reads from BROADWAY_DISPLAY, plus the vibeOS ":wasm"
 * in-process display on wasm32. */
static GIOStream *
connection_open_stream(const gchar *display, GError **error) {
    GSocketAddress *address = NULL;
    GSocketClient *client;
    GSocketConnection *socket_connection;

#ifdef __EMSCRIPTEN__
    if (display == NULL || g_strcmp0(display, ":wasm") == 0) {
        return broadway_wasm_client_stream(error);
    }
#else
    if (display == NULL) {
#ifdef G_OS_UNIX
        if (g_unix_socket_address_abstract_names_supported()) {
            display = ":0";
        } else
#endif
        {
            display = ":tcp";
        }
    }
#endif

    if (g_str_has_prefix(display, ":tcp")) {
        int port = 9090 + strtol(display + strlen(":tcp"), NULL, 10);
        GInetAddress *inet = g_inet_address_new_from_string("127.0.0.1");
        address = g_inet_socket_address_new(inet, port);
        g_object_unref(inet);
    }
#ifdef G_OS_UNIX
    else if (display[0] == ':' && g_ascii_isdigit(display[1])) {
        int port = strtol(display + strlen(":"), NULL, 10);
        gchar *basename = g_strdup_printf("broadway%d.socket", port + 1);
        gchar *path = g_build_filename(g_get_user_runtime_dir(), basename, NULL);
        address = g_unix_socket_address_new_with_type(path, -1, G_UNIX_SOCKET_ADDRESS_ABSTRACT);
        g_free(basename);
        g_free(path);
    }
#endif
    else {
        g_set_error(error, G_IO_ERROR, G_IO_ERROR_NOT_SUPPORTED,
                    "Broadway display type not supported: %s", display);
        return NULL;
    }

    client = g_socket_client_new();
    socket_connection = g_socket_client_connect(client, G_SOCKET_CONNECTABLE(address), NULL, error);
    g_object_unref(address);
    g_object_unref(client);
    return socket_connection != NULL ? G_IO_STREAM(socket_connection) : NULL;
}

XfwBroadwayConnection *
_xfw_broadway_connection_new(const XfwBroadwayConnectionHandlers *handlers, gpointer data, GError **error) {
    const gchar *display = g_getenv("BROADWAY_DISPLAY");
    GIOStream *stream;
    XfwBroadwayConnection *connection;

    g_return_val_if_fail(handlers != NULL, NULL);

    stream = connection_open_stream(display, error);
    if (stream == NULL) {
        return NULL;
    }

    connection = g_new0(XfwBroadwayConnection, 1);
    connection->handlers = *handlers;
    connection->data = data;
    connection->display_name = g_strdup(display != NULL ? display : "default");
    connection->stream = stream;
    connection->in = g_io_stream_get_input_stream(stream);
    connection->out = g_io_stream_get_output_stream(stream);
    connection->buffer = g_byte_array_sized_new(4096);
    return connection;
}

const gchar *
_xfw_broadway_connection_get_display_name(XfwBroadwayConnection *connection) {
    return connection->display_name;
}

static gboolean
connection_send(XfwBroadwayConnection *connection, BroadwayRequestBase *msg, gsize size, guint32 type, GError **error) {
    if (connection->lost) {
        g_set_error(error, G_IO_ERROR, G_IO_ERROR_CLOSED,
                    "The connection to broadwayd (%s) was lost", connection->display_name);
        return FALSE;
    }

    msg->size = size;
    msg->serial = ++connection->serial;
    msg->type = type;
    return g_output_stream_write_all(connection->out, msg, size, NULL, NULL, error);
}

static ReadResult
connection_read(XfwBroadwayConnection *connection, gboolean blocking, GError **error) {
    guint8 chunk[16384];
    GError *local_error = NULL;
    gssize res;

    if (blocking) {
        res = g_input_stream_read(connection->in, chunk, sizeof(chunk), NULL, &local_error);
    } else {
        res = g_pollable_input_stream_read_nonblocking(G_POLLABLE_INPUT_STREAM(connection->in),
                                                       chunk, sizeof(chunk), NULL, &local_error);
    }

    if (res > 0) {
        g_byte_array_append(connection->buffer, chunk, res);
        return READ_SOME;
    } else if (res == 0) {
        g_set_error(error, G_IO_ERROR, G_IO_ERROR_CONNECTION_CLOSED,
                    "broadwayd (%s) closed the connection", connection->display_name);
        return READ_FAILED;
    } else if (g_error_matches(local_error, G_IO_ERROR, G_IO_ERROR_WOULD_BLOCK)) {
        g_error_free(local_error);
        return READ_NONE;
    } else {
        g_propagate_error(error, local_error);
        return READ_FAILED;
    }
}

static gchar *
reply_string(const char *data, guint32 length) {
    return g_utf8_make_valid(data, length);
}

static gboolean
handle_toplevel(XfwBroadwayConnection *connection, const BroadwayReplyToplevel *msg, gsize size) {
    gsize offset = G_STRUCT_OFFSET(BroadwayReplyToplevel, data);
    guint64 text = (guint64)msg->title_length + msg->app_id_length + msg->class_length + 3;
    XfwBroadwayToplevelInfo info;
    gchar *title, *app_id, *class_name;

    if (size < offset || text > size - offset) {
        return FALSE;
    }

    title = reply_string(msg->data, msg->title_length);
    app_id = reply_string(msg->data + msg->title_length + 1, msg->app_id_length);
    class_name = reply_string(msg->data + msg->title_length + 1 + msg->app_id_length + 1, msg->class_length);

    info.id = msg->id;
    info.client_id = msg->client_id;
    info.pid = msg->pid;
    info.state = msg->state;
    info.type_hint = msg->type_hint;
    info.transient_for = msg->transient_for;
    info.geometry.x = msg->x;
    info.geometry.y = msg->y;
    info.geometry.width = msg->width;
    info.geometry.height = msg->height;
    info.title = title;
    info.app_id = app_id;
    info.class_name = class_name;
    if (connection->handlers.toplevel != NULL) {
        connection->handlers.toplevel(connection->data, &info);
    }

    g_free(title);
    g_free(app_id);
    g_free(class_name);
    return TRUE;
}

static gboolean
handle_message(XfwBroadwayConnection *connection, gconstpointer data, gsize size) {
    const BroadwayReplyBase *base = (const BroadwayReplyBase *)data;

    switch (base->type) {
        case BROADWAY_REPLY_TOPLEVEL:
            return handle_toplevel(connection, (const BroadwayReplyToplevel *)data, size);

        case BROADWAY_REPLY_TOPLEVEL_ICON: {
            const BroadwayReplyToplevelIcon *msg = (const BroadwayReplyToplevelIcon *)data;
            gsize offset = G_STRUCT_OFFSET(BroadwayReplyToplevelIcon, data);

            if (size < offset
                || msg->width > BROADWAY_TOPLEVEL_ICON_MAX || msg->height > BROADWAY_TOPLEVEL_ICON_MAX
                || (gsize)msg->width * msg->height * 4 > size - offset)
            {
                return FALSE;
            }
            if (connection->handlers.icon != NULL) {
                gboolean empty = msg->width == 0 || msg->height == 0;
                connection->handlers.icon(connection->data, msg->id,
                                          empty ? 0 : msg->width, empty ? 0 : msg->height,
                                          empty ? NULL : msg->data);
            }
            return TRUE;
        }

        case BROADWAY_REPLY_TOPLEVEL_REMOVED: {
            const BroadwayReplyToplevelRemoved *msg = (const BroadwayReplyToplevelRemoved *)data;

            if (size < sizeof(*msg)) {
                return FALSE;
            }
            if (connection->handlers.removed != NULL) {
                connection->handlers.removed(connection->data, msg->id);
            }
            return TRUE;
        }

        case BROADWAY_REPLY_TOPLEVEL_STACKING: {
            const BroadwayReplyToplevelStacking *msg = (const BroadwayReplyToplevelStacking *)data;
            gsize offset = G_STRUCT_OFFSET(BroadwayReplyToplevelStacking, ids);

            if (size < offset || (guint64)msg->n_ids * sizeof(guint32) > size - offset) {
                return FALSE;
            }
            if (connection->handlers.stacking != NULL) {
                connection->handlers.stacking(connection->data, msg->active_id,
                                              msg->screen_width, msg->screen_height,
                                              msg->n_ids, msg->ids);
            }
            return TRUE;
        }

        case BROADWAY_REPLY_TOPLEVELS_DONE: {
            const BroadwayReplyToplevelsDone *msg = (const BroadwayReplyToplevelsDone *)data;

            if (size < sizeof(*msg)) {
                return FALSE;
            }
            if (base->in_reply_to == connection->watch_serial) {
                connection->watch_done = TRUE;
                connection->watch_version = msg->version;
            }
            return TRUE;
        }

        default:
            /* broadwayd sends input events to every client, managers
             * included; they are meant for GDK clients */
            return TRUE;
    }
}

/* Dispatches every complete message in the buffer. */
static gboolean
connection_dispatch(XfwBroadwayConnection *connection, GError **error) {
    gboolean ok = TRUE;

    connection->dispatch_depth++;
    while (connection->buffer->len >= sizeof(BroadwayReplyBase) && !connection->free_pending) {
        guint32 size;
        gpointer message;

        memcpy(&size, connection->buffer->data, sizeof(size));
        if (size < sizeof(BroadwayReplyBase)) {
            g_set_error(error, G_IO_ERROR, G_IO_ERROR_INVALID_DATA,
                        "broadwayd (%s) sent a message of %u bytes", connection->display_name, size);
            ok = FALSE;
            break;
        }
        if (connection->buffer->len < size) {
            break;
        }

        /* handlers may write to the connection, never read it, so the
         * buffer only grows at its end; still, work on a private copy */
        message = g_memdup2(connection->buffer->data, size);  /* malloc alignment */
        g_byte_array_remove_range(connection->buffer, 0, size);
        if (!handle_message(connection, message, size)) {
            g_set_error(error, G_IO_ERROR, G_IO_ERROR_INVALID_DATA,
                        "broadwayd (%s) sent a malformed toplevel message of type 0x%x",
                        connection->display_name, ((const BroadwayReplyBase *)message)->type);
            ok = FALSE;
        }
        g_free(message);
        if (!ok) {
            break;
        }
    }
    connection->dispatch_depth--;
    return ok;
}

static void
connection_lost(XfwBroadwayConnection *connection, const GError *error) {
    if (connection->lost) {
        return;
    }
    connection->lost = TRUE;
    if (connection->handlers.lost != NULL) {
        connection->handlers.lost(connection->data, error);
    }
}

static gboolean
connection_input_available(GObject *stream, gpointer user_data) {
    XfwBroadwayConnection *connection = user_data;
    GError *error = NULL;
    gboolean keep = G_SOURCE_CONTINUE;

    connection->dispatch_depth++;
    for (;;) {
        ReadResult res = connection_read(connection, FALSE, &error);
        if (res == READ_NONE) {
            break;
        }
        if (res == READ_FAILED || !connection_dispatch(connection, &error)) {
            connection_lost(connection, error);
            g_clear_error(&error);
            connection->source = NULL;
            keep = G_SOURCE_REMOVE;
            break;
        }
        if (connection->free_pending) {
            break;
        }
    }
    connection->dispatch_depth--;

    if (connection->free_pending && connection->dispatch_depth == 0) {
        if (keep == G_SOURCE_CONTINUE) {
            connection->source = NULL;
            keep = G_SOURCE_REMOVE;
        }
        connection_really_free(connection);
    }
    return keep;
}

#ifndef __EMSCRIPTEN__
static gboolean
connection_wait_readable(XfwBroadwayConnection *connection, gint64 deadline, GError **error) {
    if (G_IS_SOCKET_CONNECTION(connection->stream)) {
        GSocket *socket = g_socket_connection_get_socket(G_SOCKET_CONNECTION(connection->stream));
        gint64 remaining = deadline - g_get_monotonic_time();

        if (remaining <= 0
            || !g_socket_condition_timed_wait(socket, G_IO_IN | G_IO_HUP | G_IO_ERR, remaining, NULL, NULL))
        {
            g_set_error(error, G_IO_ERROR, G_IO_ERROR_TIMED_OUT,
                        "broadwayd (%s) did not answer WATCH_TOPLEVELS within %d s; "
                        "it lacks the vibeOS toplevel protocol (broadway-toplevel-protocol.h)",
                        connection->display_name, (int)(WATCH_TIMEOUT_US / G_USEC_PER_SEC));
            return FALSE;
        }
    }
    return TRUE;
}
#endif

/* Asks broadwayd for every toplevel and dispatches the snapshot before
 * returning, like the Wayland backend's initial roundtrips, then listens
 * for changes on the thread-default main context. */
gboolean
_xfw_broadway_connection_watch(XfwBroadwayConnection *connection, GdkDisplay *display, GError **error) {
    BroadwayRequestWatchToplevels msg;
#ifdef __EMSCRIPTEN__
    gint idle_pumps = 0;
#else
    gint64 deadline = g_get_monotonic_time() + WATCH_TIMEOUT_US;
#endif

    g_return_val_if_fail(connection->source == NULL, FALSE);

    /* GDK may still hold titles and ids of this process's own windows in
     * its output buffer; a sync makes broadwayd process them first */
    if (display != NULL) {
        gdk_display_sync(display);
    }

    memset(&msg, 0, sizeof(msg));
    msg.version = BROADWAY_TOPLEVEL_PROTOCOL_VERSION;
    if (!connection_send(connection, &msg.base, sizeof(msg), BROADWAY_REQUEST_WATCH_TOPLEVELS, error)) {
        return FALSE;
    }
    connection->watch_serial = msg.base.serial;
    connection->watch_done = FALSE;

    while (!connection->watch_done) {
        ReadResult res;

#ifdef __EMSCRIPTEN__
        res = connection_read(connection, FALSE, error);
#else
        if (!connection_wait_readable(connection, deadline, error)) {
            return FALSE;
        }
        res = connection_read(connection, !G_IS_SOCKET_CONNECTION(connection->stream), error);
#endif
        if (res == READ_FAILED) {
            return FALSE;
        }
        if (res == READ_SOME) {
            if (!connection_dispatch(connection, error)) {
                return FALSE;
            }
#ifdef __EMSCRIPTEN__
            idle_pumps = 0;
#endif
            continue;
        }
#ifdef __EMSCRIPTEN__
        if (broadway_wasm_pump_daemon()) {
            idle_pumps = 0;
        } else if (++idle_pumps > WATCH_IDLE_PUMPS) {
            g_set_error(error, G_IO_ERROR, G_IO_ERROR_TIMED_OUT,
                        "broadwayd (%s) did not answer WATCH_TOPLEVELS; "
                        "it lacks the vibeOS toplevel protocol (broadway-toplevel-protocol.h)",
                        connection->display_name);
            return FALSE;
        }
#endif
    }

    if (connection->watch_version != BROADWAY_TOPLEVEL_PROTOCOL_VERSION) {
        g_message("broadwayd (%s) speaks toplevel protocol version %u, this library %u",
                  connection->display_name, connection->watch_version, BROADWAY_TOPLEVEL_PROTOCOL_VERSION);
    }

    connection->source = g_pollable_input_stream_create_source(G_POLLABLE_INPUT_STREAM(connection->in), NULL);
    g_source_set_callback(connection->source, (GSourceFunc)(void (*)(void))connection_input_available, connection, NULL);
    g_source_attach(connection->source, g_main_context_get_thread_default());
    g_source_unref(connection->source);
    return TRUE;
}

gboolean
_xfw_broadway_connection_action(XfwBroadwayConnection *connection,
                                guint32 id,
                                BroadwayToplevelAction action,
                                gint32 x,
                                gint32 y,
                                gint32 width,
                                gint32 height,
                                GError **error) {
    BroadwayRequestToplevelAction msg;

    memset(&msg, 0, sizeof(msg));
    msg.id = id;
    msg.action = action;
    msg.x = x;
    msg.y = y;
    msg.width = width;
    msg.height = height;
    return connection_send(connection, &msg.base, sizeof(msg), BROADWAY_REQUEST_TOPLEVEL_ACTION, error);
}

static void
connection_really_free(XfwBroadwayConnection *connection) {
    if (connection->source != NULL) {
        g_source_destroy(connection->source);
    }
    g_io_stream_close(connection->stream, NULL, NULL);
    g_object_unref(connection->stream);
    g_byte_array_unref(connection->buffer);
    g_free(connection->display_name);
    g_free(connection);
}

void
_xfw_broadway_connection_free(XfwBroadwayConnection *connection) {
    if (connection == NULL) {
        return;
    }
    if (connection->dispatch_depth > 0) {
        /* called from a handler: finish once the dispatch unwinds */
        connection->free_pending = TRUE;
        connection->handlers.toplevel = NULL;
        connection->handlers.icon = NULL;
        connection->handlers.removed = NULL;
        connection->handlers.stacking = NULL;
        connection->handlers.lost = NULL;
        return;
    }
    connection_really_free(connection);
}
