/* vibeOS wasm32 D-Bus transport.
 *
 * GLib's GDBus (patched gio/gdbusaddress.c) resolves `wasm:bus=NAME`
 * addresses through _g_dbus_wasm_transport_connect (). The returned stream
 * is a pair of POSIX pipes wrapped as GUnixInputStream/GUnixOutputStream.
 * When the named bus runs in the same wasm module the other pipe ends go
 * straight to its GDBusDaemon; otherwise they are bridged through the JS
 * host (Module.dbusWasm, see dbus-wasm-host.mjs) to a MessagePort that ends
 * in the module running the bus. */
#ifndef GDBUS_WASM_TRANSPORT_H
#define GDBUS_WASM_TRANSPORT_H

#include <gio/gio.h>

G_BEGIN_DECLS

/* Called by patched GLib for `wasm:bus=NAME` addresses. */
GIOStream *_g_dbus_wasm_transport_connect (const gchar   *bus,
                                           GCancellable  *cancellable,
                                           GError       **error);

/* Wrap a read fd and a write fd (both owned by the stream afterwards). */
GIOStream *gdbus_wasm_stream_new (int read_fd,
                                  int write_fd);

/* Forward everything readable on out_fd to the JS host as bridge id. */
void gdbus_wasm_pump_add (int id,
                          int out_fd);

/* A bus in this module registers itself so that local clients connect to
 * it without a JS round trip. The callback takes ownership of both fds:
 * read_fd carries client to bus bytes, write_fd bus to client bytes. */
typedef void (*GDBusWasmLocalAccept) (int read_fd,
                                      int write_fd);
void gdbus_wasm_register_local_bus (const gchar          *bus,
                                    GDBusWasmLocalAccept  accept);

G_END_DECLS

#endif
