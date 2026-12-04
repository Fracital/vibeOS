# xfconfd 4.21.2 port status

Scope: the daemon (xfconfd/*.c) and the parts of common/ it links: GValue
and GVariant conversion, the error domain and the 16-bit types. The client
library and xfconf-query are separate ports.

Done means a translated implementation exists and the differentials in
tests/ exercise it against the unchanged wasm xfconfd. Each row names the
TypeScript file that holds it. C-only memory and GObject operations are
listed with their JS equivalent.

## xfconfd/main.c (xfconfd-main.ts)

| Upstream function | Status |
| --- | --- |
| `sighandler` | Done: the handler passed to `XfconfdProcess.onSignal`; SIGUSR1 (SIGNAL_RESTART) does nothing, as upstream's FIXME |
| `signal_pipe_io` | Done: the self-pipe becomes a direct callback that quits the main loop; both run from the main loop, never inside the signal |
| `xfconf_dbus_name_lost` | Done: `connection.onNameLost` logs "Name %s lost on the message dbus, exiting." and quits |
| `main` | Done: `startXfconfd`, GOption parsing of -V, -b and --daemon, help and error text, test-mode bus name, `--daemon` fork failure, teardown order |

## xfconfd/xfconf-backend-factory.c (xfconf-backend-factory.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_backend_factory_ensure_backends` | Done |
| `xfconf_backend_factory_get_backend` | Done |
| `xfconf_backend_factory_cleanup` | Done |

## xfconfd/xfconf-backend-perchannel-xml.c (xfconf-backend-perchannel-xml.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_backend_perchannel_xml_class_init`, `_init`, `_finalize`, `_backend_init` | Done (constructor, `flush` at daemon dispose) |
| `xfconf_backend_perchannel_xml_initialize` | Done |
| `xfconf_backend_perchannel_xml_set` | Done |
| `xfconf_backend_perchannel_xml_get` | Done (`getValue`) |
| `xfconf_proptree_node_to_hash_table` | Done (`getAllInto` with `GHashOrder`, ghash-order.ts) |
| `xfconf_backend_perchannel_xml_get_all` | Done |
| `xfconf_backend_perchannel_xml_exists` | Done |
| `nodes_do_prop_reset`, `nodes_clean_up`, `do_reset_channel` | Done (`reset`, `prune`, `resetSingle`) |
| `xfconf_backend_perchannel_xml_reset` | Done |
| `xfconf_backend_perchannel_xml_list_channels` | Done (`listChannels`) |
| `xfconf_backend_perchannel_xml_is_property_locked` | Done |
| `xfconf_backend_perchannel_xml_flush_get_dirty`, `_flush` | Done (`flush`) |
| `xfconf_backend_perchannel_xml_register_property_changed_func` | Done |
| `xfconf_proptree_lookup_node`, `_lookup`, `_add_property`, `_reset`, `proptree_free_node_data`, `_destroy`, `_build_propname` | Done (`lookupNode`, `addProperty`, garbage collection) |
| `xfconf_channel_destroy`, `xfconf_property_free` | Done (garbage collection) |
| `xfconf_backend_perchannel_xml_save_timeout`, `_schedule_save` | Done (`scheduleSave`, 5000 ms) |
| `xfconf_backend_perchannel_xml_create_channel` | Done |
| `xfconf_xml_handle_channel`, `_handle_property`, `_handle_value`, `_start_elem`, `_end_elem`, `check_is_whitespace`, `_text_elem` | Done (`mergeFile`: a GMarkup tokenizer with the upstream callback state) |
| `xfconf_backend_perchannel_xml_merge_file` | Done (`mergeFile`) |
| `xfconf_backend_perchannel_xml_load_channel` | Done (`loadChannel`) |
| `xfconf_format_xml_tag` | Done (`formatXmlTag`) |
| `xfconf_backend_perchannel_xml_write_node` | Done (`writeNode`) |
| `xfconf_backend_perchannel_xml_flush_channel` | Done (`flushChannel`: write `.new`, fsync, rename) |

## xfconfd/xfconf-backend.c (xfconf-backend.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_backend_get_type`, `xfconf_backend_base_init` | Done (the class) |
| `xfconf_property_is_valid`, `xfconf_channel_is_valid` | Done |
| `xfconf_backend_initialize` through `xfconf_backend_register_property_changed_func` (11 wrappers) | Done |

## xfconfd/xfconf-daemon.c (xfconf-daemon.ts, xfconf-dbus.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_daemon_class_init`, `_init`, `_finalize` | Done (`dispose`: drop idle emissions, detach and flush each backend) |
| `xfconf_daemon_emit_property_changed_idled`, `xfconf_daemon_backend_property_changed` | Done |
| `xfconf_set_property` through `xfconf_is_property_locked` (7 handlers) | Done |
| `xfconf_daemon_handle_dbus_disconnect` | Done |
| `xfconf_daemon_start` | Done (`exportXfconfDaemon`, GDBus skeleton introspection and standard interfaces) |
| `xfconf_daemon_load_config` | Done (`loadConfig`) |
| `xfconf_daemon_new_unique` | Done (in `startXfconfd`: bus connection, then backends, then the XFCONF_DAEMON_CONNECT use count) |

## xfconfd/xfconf-lifecycle-manager.c (xfconf-lifecycle-manager.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_lifecycle_manager_class_init`, `_init`, `_finalize` | Done (the class; no GMutex, JS runs one callback at a time) |
| `xfconf_lifecycle_manager_timeout` | Done (300 s, rescheduled while in use) |
| `xfconf_lifecycle_manager_new`, `_start`, `_keep_alive`, `_increment_use_count`, `_decrement_use_count` | Done |

## xfconfd/xfconf-locking-utils.c (xfconf-locking-utils.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_ensure_group_cache`, `xfconf_user_is_in_group`, `xfconf_user_is_in_list` | Done |

## common/ (xfconf-gvaluefuncs.ts, xfconf-backend.ts)

| Upstream function | Status |
| --- | --- |
| `xfconf_get_error_quark`, `xfconf_error_get_type` | Done (`XfconfError` names) |
| `_xfconf_gtype_from_string`, `_xfconf_string_from_gtype`, `_xfconf_gvalue_from_string` | Done (`fromString`, `defaultValue`) |
| `_xfconf_gvalue_is_equal`, `_xfconf_gvalue_free` | Done (`valuesEqual`, garbage collection) |
| `xfconf_basic_gvalue_to_gvariant`, `xfconf_gvalue_to_gvariant`, `xfconf_hash_to_gvariant` | Done (`toVariant`) |
| `xfconf_basic_gvariant_to_gvalue`, `xfconf_gvariant_to_gvalue`, `xfonf_free_array_elem_val`, `xfconf_dup_value_array` | Done (`fromVariant`, `appendValue`) |
| common/xfconf-types.c (int16 and uint16 GTypes and transforms) | Done as the `int16` and `uint16` stored types |
| `_xfconf_error_from_dbus_error_name`, `_xfconf_string_from_gvalue`, `xfconf_gvariant_to_hash` | Not used by xfconfd (client library and xfconf-query only) |

## Integration in vibeOS

- port.ts starts `startXfconfd` as the session's boot xfconfd on a
  registered kernel process (`bootProcessPorts`): its stdout and stderr go
  to the kernel log, SIGPIPE is ignored and INT, HUP, TERM, QUIT and USR1
  are caught (proc-kernel.mjs catch disposition for page processes), so
  `kill -TERM` quits the main loop, flushes and exits 0 like the wasm
  daemon. A guest `xfconfd` command runs main () as a native CLI.
- The shell reaches the boot daemon directly (`DirectXfconfTransport`) and
  falls back to the bus once it has exited.

## Verification

- Node, against the unchanged wasm xfconfd from dbus-wasm, on the JS bus
  and on the wasm bus: wasm-differential 114/114 edge operations plus
  identical XML; values-differential 638/638; main-differential 57/57
  (options, signals, name loss, --daemon, backend lists);
  failure-differential 1103/1103 (byte cuts, malformed UTF-8, EACCES,
  EROFS, ENOSPC, rename failure, 17 reset errno strings, restarts);
  disconnect-differential (flush before the 5 s timer); group-differential
  288/288. xfconfd.test.cjs 9/9.
- Browser: tests/compare-browser.mjs, results below.
