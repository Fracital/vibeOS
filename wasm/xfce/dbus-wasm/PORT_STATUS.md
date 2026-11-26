# GDBusDaemon port status

Source: GLib 2.86.0 gio/gdbusdaemon.c,
SHA256 60a1595054c6c672dc25e3d88b1bd9d2a6c1194e9dc4b4ee97b0d47855dc4490.
The comparison target includes patch-glib-dbus-wasm.py's fixes, not the
unpatched upstream ListNames and ListQueuedOwners bugs.

This is a session-bus port, not a port of GLib's general socket server or
GObject ABI. Keep the WASM daemon default until the real-session gates
pass; ?bus=js selects the JS daemon.

## Upstream functions (source order)

| Upstream | JS implementation / status |
|---|---|
| name_owner_new | nameOwnerNew |
| name_owner_free | GC after owner/queue removal |
| name_new | handleRequestName creates name record |
| name_ref | JS references; no explicit counter |
| name_unref | nameReplaceOwner deletes unowned empty name |
| name_ensure | handleRequestName finds or creates name |
| name_lookup | NameTable.get |
| is_key | parseKey exact key comparisons |
| parse_key | parseKey; malformed/overflow argument indexes need further differential coverage |
| parse_value | parseValue |
| match_new | matchNew |
| match_free | GC after match removal |
| match_equal | matchEqual |
| message_get_argN | messageArg; safely returns null on missing arguments |
| match_matches | matchMatches |
| broadcast_message | broadcastMessage; copy before transfer, ordered name table |
| send_name_owner_changed | sendNameOwnerChanged |
| name_unqueue_owner | nameUnqueueOwner |
| name_replace_owner | nameReplaceOwner |
| name_release_owner | nameReleaseOwner |
| name_queue_owner | nameQueueOwner |
| client_new | clientNew after SASL BEGIN |
| client_free | clientFree |
| idle_timeout_cb | idleTimer callback, 3000 ms; desktop remains alive |
| connection_closed | disconnect/clientFree |
| handle_add_match | handleAddMatch |
| handle_get_connection_selinux_security_context | dispatch returns same error once; upstream double-completion trap not reproduced |
| handle_get_connection_unix_process_id | dispatch |
| handle_get_connection_unix_user | dispatch |
| handle_get_id | dispatch, GLib GUID layout |
| handle_get_name_owner | handleGetNameOwner |
| handle_hello | handleHello |
| handle_list_activatable_names | dispatch (empty without activation extension) |
| handle_list_names | dispatch, GLib bucket order |
| handle_list_queued_owners | dispatch, patched owner+queue behavior |
| handle_name_has_owner | dispatch |
| handle_release_name | handleReleaseName |
| handle_reload_config | dispatch |
| handle_update_activation_environment | dispatch |
| handle_remove_match | handleRemoveMatch |
| handle_request_name | handleRequestName |
| handle_start_service_by_name | handleStartServiceByName |
| return_error | returnError/reply |
| route_message | routeMessage |
| copy_if_locked | rewriteHeaders / explicit buffer copies |
| filter_function | filterFunction/send |
| on_new_connection | accept/clientNew; MessagePorts replace sockets |
| g_dbus_daemon_finalize | close |
| g_dbus_daemon_init | constructor |
| initable_init | Worker registers session router, no native listening socket |
| g_dbus_daemon_set_property | construction only; socket address property not exported in JS |
| g_dbus_daemon_get_property | not exposed as a GObject property |
| g_dbus_daemon_class_init | class definition / idle callback |
| g_dbus_daemon_iface_init | dispatch table |
| initable_iface_init | Worker initialization |
| _g_dbus_daemon_new | new GDBusDaemon |
| _g_dbus_daemon_get_address | Worker bus registration/banner (no GObject address API) |

The patched _g_dbus_daemon_wasm_add_stream is represented by accept(port);
the patched mutex is replaced by the single Worker event loop. Native
GDBus server/socket and GObject property machinery do not run in the wasm
session path. The separately specified activation extension is gated by
the service table and native port metadata.

## Evidence and open parity

- smoke-dbus-bytes.mjs compares complete per-peer bidirectional byte
  streams against the real WASM daemon, including authentication. It uses
  the reference GUID as the JS constructor input; no output bytes are
  rewritten. This is controlled-input evidence, not a claim that two
  independently booted sessions have the same GUID or scheduling.
- smoke-dbus-differential.mjs compares ordered replies and signal batches;
  it still substitutes a GUID in the semantic comparison only.
- Native activation policy and Worker ownership tests pass. Actual native
  service integration needs the corresponding production ports.
- smoke-dbus-order.mjs runs two independent GLib WASM/JS session pairs
  in separate Node processes, with three mixed-endian peers per session.
  The observer subscribes before the other peers' Hello; queue replacement,
  restore, broadcasts, unicast, pipelined method return/error, disconnect
  and removal of matches are checked at causal barriers. All 178 received
  frames and 42,758 bidirectional bytes (including SASL) match without
  rewriting; the reference GUID is a constructor input. Use
  DBUS_ORDER_EVIDENCE=<private directory> to retain every raw stream.
- The optional --native run exercises the installed freedesktop dbus-daemon
  1.16.2 on a private Unix socket. Behavioral assertions pass but the raw
  first Hello reply differs: its header field order and length are not
  GLib's. This deliberately reports a failed exact comparison; it is not
  the production GLib GDBusDaemon oracle.
- Full raw traffic across independently booted desktops still does not
  match: independent GUIDs and unrelated concurrent traffic are not
  controlled inputs. Causal per-peer stream ordering is the testable
  invariant, not the host's global order of arrivals on unrelated ports.
  Exact pixel and full-session smoke gates remain separate from the
  controlled-input wire tests.
- Uncommon standard-interface errors, malformed wire frames, and the
  upstream SELinux double-completion fault need further review.


## System bus and client FD transport (2026-11-26)

The system bus is an independent page-owned GDBusDaemon, with
wasm:bus=system, its own GUID, unique/well-known names, match rules and
activation queue. The policy permits ordinary authenticated peers to
call the bus and UDisks2; only the private service identity may own
org.freedesktop.UDisks2. No eavesdropping, arbitrary peer-to-peer calls,
or guest service impersonation. This is a deliberately scoped system
bus, not a complete freedesktop system-policy implementation.

createSystemBus requires the kernel's existing BlockRegistry. It starts
the unmodified ef908f9 udisks2-service.mjs on first call or explicit
activation and shares concurrent activation requests. It neither
creates a second registry nor forwards traffic to a host system bus.
The session bootstrap only publishes DBUS_SYSTEM_BUS_ADDRESS if
nativeHost.systemBusContext() supplies the registry/providers. The
production native host and process-worker FD seam are awaiting
native-port-plan. Session WASM default, JS opt-in, and direct Worker
transport remain unchanged.

An FD-bearing call has one complete wire message and an out-of-band
array of one-use opaque grants. A trusted connection identity must
claim each grant; the UNIX_FDS count and LoopSetup's h index are checked
against that list. The daemon overwrites sender headers, restricts
delivery to the private UDisks service, and does not broadcast FD
messages. The broker releases unclaimed grants on denial, error/reply,
timeout, disconnect and activation failure. A successful LoopSetup
provider takes ownership of fdLease until detach; it must use
fdLease.backing, not reopen a pathname or interpret the handle index
as a descriptor. Unsupported FD-bearing methods and FD returns to
WASM clients are not implemented.

dbus-fd-grants.mjs is the proposed kernel-side adapter. ADOPT checks
the authenticated sender's existing guest open description; hold uses
a separate non-process holder, positional READ/WRITE preserve the
description, and releaseAll drops the service holder. The caller must
keep its local FD open until mint returns, map local descriptors to
their actual kernel handles and synchronize cached data/offsets.
No new kernel operation. Read-only and O_APPEND backings are treated
as read-only; the latter cannot provide positional writes safely.

### GLib 2.86.0 client-side patch review

All upstream input and patched-output SHA-256 pins are checked by
patch-glib-dbus-wasm.py and patch-glib-system-fds.py. The existing
address patch has four client-side hunks; the FD extension adds
exactly two GLib hunks. All six transport changes are guarded by
__EMSCRIPTEN__; no native GLib behavior is changed.

| File, original line | Change | Reason |
| --- | --- | --- |
| gio/gdbusaddress.c:55 | Declare _g_dbus_wasm_transport_connect | Connect GLib's address parser to the guest byte-stream adapter rather than a host socket. |
| gio/gdbusaddress.c:191 | Add is_valid_wasm | Require bus, accept only bus/guid keys, reject unknown or missing address attributes. |
| gio/gdbusaddress.c:407 | Recognize wasm in the supported-address test | GDBus must accept wasm:bus=system and wasm:bus=session as valid transports. |
| gio/gdbusaddress.c:656 | Dispatch validated wasm addresses to _g_dbus_wasm_transport_connect | Select the named guest router and return the real GIOStream, preserving ordinary GDBus authentication/serialization. |
| gio/gdbusconnection.c:2827 | Include explicitly tagged vibeos-system-fd GIOStream in the UNIX_FD capability offer | A guest MessagePort is not a GUnixConnection, but the trusted system transport can export a real retained description. The normal SASL negotiation is still required. Untagged session streams never gain the capability. |
| gio/gdbusprivate.c:1014 | In write_message_continue_writing, before the socket branch, handle a tagged stream's nonempty GUnixFDList at total_written == 0 | Read the actual list using g_unix_fd_list_peek_fds, require negotiated UNIX_FD_PASSING, transfer the complete serialized blob and actual descriptor list to the trusted exporter before the list can be released. Report failure through the GTask; only mark all bytes written on success. No changes to the socket path, ordinary writes, serials, or GLib wire encoding. |

The last two are the only new upstream GLib source hunks for system FD
sending. There is no upstream receive-side patch and no fabricated
GUnixFDList. gdbus-wasm-transport.c (vibeOS glue, not upstream GLib)
adds a system-only GOutputStream which orders SASL, ordinary messages,
FD-bearing messages and EOF through the same bridge; the input remains
a pipe. The existing pipe output/pump is unchanged for session traffic.
The tagged system stream is selected only if the trusted host exposes
outputWithFds. A separate output path alongside the old pump would
allow the FD message to overtake SASL BEGIN or a previous call.

Build-system-fd-probe.sh uses the pinned GLib compile commands to
compile the three client replacement objects (gdbusaddress,
gdbusconnection, gdbusprivate) and links those plus the updated
transport before the static GIO archive. The shared GLib tree/archive
are read-only. GNOME Disks must link these same replacement objects;
the isolated probe does not alter its production binary.

### System tests and limitations

- smoke-dbus-system.mjs: 8/8, including LE/BE policy and activation,
  sender ownership and replay rejection, actual KernelFs inode
  lifetime across process exit/rename/unlink/replacement, expiration,
  partial batch rollback, activation failure, pending call rejection and
  connection close cleanup.
- Real WASM GDBus client: creates a guest regular file, appends the
  actual FD to a GUnixFDList, closes its original FD, calls LoopSetup,
  releases the list, and calls Loop.Delete. The test host retains a
  duplicate while the module is alive. The independent KernelFs test
  verifies longer-lived service backing; production process-worker
  retention is not yet wired.
- Real GLib g_dbus_message_to_blob: exact 192 bytes each in LE and BE
  for LoopSetup with UNIX_FDS=1, signature ha{sv}, index 0 and serial
  37. The encoder now inserts the FD header after the signature,
  matching GLib's hash table insertion order. No byte normalization.
- Session regression: 178 ordered frames / 42,758 bytes across
  independent mixed-endian pairs; 102 frames / 23,747 bytes in the
  existing exact stream test, including SASL. Both pass.
- DBusClient.onClose(listener: (reason: Error) => void): () => void
  fires once, supports unsubscribe, and does not replay after close.
  Relayed to port-xfconfd. Pending calls are rejected before callbacks.
- Raw probe evidence: .parity/dbus-system-fd/test-wire.log.
  BLOCK_REGISTRY_TEST_MODULE points at the private source snapshot
  of blockRegistry.ts from 42e89bd (only import extension adjusted
  for Node); DBUS_FD_PROBE points at the private probe loader.
- No new browser visual parity claim. The coordinator asked to run
  the four exact RGBA gates only after the integrated system bus seam
  lands. No default matrix rerun for this dormant path.
- Port-session's stale .parity/session-dbus fixture was relayed via
  lil xan to its owner for direct tracked-source imports. No other
  worktree was modified.
- Local commits only; no promotion or deployment until integrated gates pass.
