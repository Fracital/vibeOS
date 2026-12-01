# xfconf-query port status

Upstream xfconf 4.21.2 `xfconf-query/main.c` and
`common/xfconf-gvaluefuncs.c`, translated in `main.ts` and
`xfconf-gvaluefuncs.ts`; `port.ts` runs it as a kernel CLI process with
per-invocation, uncached xfconf channels
(`XfconfClient.openQueryChannel`).

Default on since this release (`src/vgtk/platform/nativeDefaults.ts`).
`native-xfconf-query=0` or `native-all=0` runs the wasm program again.
The desktop itself runs xfconf-query for the xfwm4 bridge, xsettings and
the icon theme, so this port is on the default desktop's boot path.

## Feature table

Checked by `tests/compare-behavior.mjs`: one build, the wasm program at
`?native-xfconf-query=0` against the JS port at the default URL, the same
argv in order on an empty test channel, comparing stdout and stderr bytes
and the raw wait status, in the page kernel (default) and the Worker
kernel (`kernel=worker`). "case" names are its cases. `tests/main.test.mjs`
covers the same functions without a session.

### Options and parsing

| Feature | Upstream | Cases | Result |
|---|---|---|---|
| `-V`, `--version` (wins over every other option) | main.c:244 | version, version long, version with others | equal |
| `-h`, `-?`, `--help`, `--help-all`; `--help-<group>` unknown | goption.c | help, help short, help question, help all, help group, help after version | equal |
| Unknown long option, unknown short, unknown letter in a group | goption.c:2038 | unknown long, unknown short, unknown in group | equal |
| Missing argument for `-c`, `-p`, `-s`, `-t` | goption.c:1417 | missing channel/property/set/type arg | equal |
| `--opt=value`, a short group whose letter takes the next argument | goption.c:1488, 1400 | channel equals, grouped short with arg | equal |
| `--` ends options, `-` and positional arguments are ignored | goption.c:1878 | double dash stops, dash only, positional ignored | equal |
| No property and no `-l`/`-m`: error | main.c:256 | empty argv, no property | equal |
| `-n` with `-r`; `-n` or `-r` with `-l` | main.c:261-268 | create and reset, list with create, list with reset | equal |

### Channels and properties

| Feature | Upstream | Cases | Result |
|---|---|---|---|
| No `-c`: "Channels:" list, sorted with g_strcmp0 | main.c:278 | channels | equal |
| `-l`: property names sorted with g_utf8_collate (C locale) | main.c:505 | list | equal |
| `-lv`: name padded to the longest plus two, value, arrays as `[a,b]` | main.c:110 | list verbose | equal |
| `-l -p PREFIX`, `-lv -p PREFIX`, missing prefix | main.c:506 | list prefix, list prefix verbose, list missing prefix | equal |
| Channel with no properties | main.c:522 | empty channel list, empty channel verbose | equal |
| Read scalar; read array ("Value is an array with N items:") | main.c:318-365 | read string/int/uint/int64/uint64/double/float/uchar/char/int16/uint16, read array | equal |
| Missing property | main.c:322 | missing property, toggle missing | equal |
| Set existing (keeps its type), conversion errors | main.c:396-436 | int overflow/hex/octal/garbage, uint negative, double exp/inf/garbage, bool garbage, uchar overflow | equal |
| Set missing without `-n`; create without `-t`; unknown type | main.c:372-384, 408 | set missing without create, create without type, unknown type | equal |
| Create each type: string (UTF-8, empty), int, uint, int64, uint64, double, float, bool, uchar, char, int16, uint16 | xfconf-gvaluefuncs.c | create string ... create uint16 | equal |
| `-t` changes an existing property's type | main.c:404 | change type, read changed type | equal |
| Arrays: typed create, count mismatch, keep element types, convert error, array to single error | main.c:437-500 | create array, array count mismatch, array keep types, array convert error, array to single | equal |
| `-a` single element array | main.c:396 | force array, read forced | equal |
| `-T` toggle, non-boolean error | main.c:329 | toggle, read toggled, toggle non bool | equal |
| `-r`, `-r -R`, reset missing, shallow reset of a parent | main.c:315 | reset, reset missing, reset tree not recursive, recursive reset | equal |
| Property names without a leading slash (daemon validation) | xfconfd | property without slash, create without slash | equal |
| `-m` with `-v` and `-p` prefix: set/reset lines; ends on SIGINT, SIGTERM, SIGHUP with that wait status | main.c:69, 301 | monitor verbose prefix, monitor plain, monitor verbose hup | equal |

## Results

Release candidate 494e5316 on master 59e0d6f3, 2026-12-01, 105 cases:

| Cell | Wasm reference | Result |
|---|---|---|
| Firefox, page kernel | same browser | 105/105 |
| Firefox, Worker kernel | same browser | 105/105 |
| Chromium, page kernel | Firefox wasm, page kernel | 105/105 |
| Chromium, Worker kernel | Firefox wasm, Worker kernel | 105/105 |

The first run on this candidate found five real differences, fixed in
8fc0f762: int16 and uint16 sets now store 0 after the GLib-GObject CRITICAL
as upstream does; the float warning; slashless names; and the silent list
under a missing prefix.

Comparison rules: GLib log lines are compared with the pid and the wall
clock time masked; `-l` runs 6 s after the last change, past xfconfd's
5 s channel file write.

Wasm reference defects, not port differences:

- Chromium: the wasm xfconf-query blocks the page main thread partway
  through the suite (past a 90 s CDP evaluate), page and Worker kernel. The
  case where it stops moves when one is skipped. Chromium's JS port is
  therefore compared against the Firefox wasm output for the same kernel.
- Firefox, Worker kernel: two of three runs lost one `/tree/*` create on
  the wasm side (`/tree/b`, then `/tree/a`) while the JS side kept both;
  the third run matched 105/105.
