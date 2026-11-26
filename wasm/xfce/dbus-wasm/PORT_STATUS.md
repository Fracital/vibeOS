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
