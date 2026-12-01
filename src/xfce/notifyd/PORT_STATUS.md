# Notifyd placement oracle status

See STATUS.md for the full port and settings parity matrix.

Frozen ref-aefc3ef cold startup is a failed geometry observation: All four browser/scale cells
settle at (-62,16), 46x147 CSS pixels, right edge -16 and zero visible width.
The Broadway display initializer creates its monitor before the size event;
its workarea falls back to monitor geometry. The daemon caches that geometry
at startup. The observed right edge is consistent with a zero-width cached
workarea and the 16px upstream spacing. Native notifications must not be
hidden to match that startup defect (coordinator decision 2026-11-26).
The approved separate oracle is the same frozen site with only notifyd
restarted after monitor negotiation. No frozen assets are changed.

## Measured placement

Private baseline: 5a8389e, site f7722941a01f2ab3. Frozen assets unchanged.
Every desktop screenshot has the required logical viewport and backing size.

| Cell | Cold reference x,y,w,h | Native candidate x,y,w,h |
| --- | --- | --- |
| C1 | -62,16,46,147 | 812,43,195.125,67 |
| C2 | -62,16,46,147 | 812,43,195.125,67 |
| F1 | -62,16,46,147 | 812,43,195.100006,67 |
| F2 | -62,16,46,147 | 812,43,195.100006,67 |

Cold captures: integration .parity/notifyd-58cdc75-popup-placement/.
The reference has zero visible width in every cell. No popup RGBA crop
is possible; this is a failed geometry gate, not a pass.

Restart-only C1: old daemon PID 3 exited, replacement PID 18 started,
notify-send PID 19 exited 0. The popup still settled at (-62,16,46,147).
Evidence: .parity/notifyd-58cdc75-warm-reference/.

Approved fallback: installed native upstream xfce4-notifyd 0.9.7-2,
isolated Xvfb 1024x768 with xfwm4 and private D-Bus, no panel. Workarea
(0,0,1024,768). Native popup (851,16,157,62), exactly 16px from top
and right. The host notify-send executable failed a libnotify symbol
lookup, so the successful fallback used the equivalent D-Bus Notify
method directly. Evidence: .parity/notifyd-native-upstream-anchor-gdbus/.

The browser candidate has a 27px reserved top panel; its y=43 is 16px
below the workarea top. Its right clearance is 16.875px (Chromium) or
16.899994px (Firefox); integer placement rounds against fractional
rendered width. The upstream workarea-relative spacing is preserved.
Different popup extents and the subpixel right clearance still prevent
exact geometry/RGBA parity. Do not remove panel reservation or hide
notifications to match a defective frozen reference. No local allocation
patch. The X11 fallback is an anchor diagnostic, not a replacement
frozen screenshot oracle.

## Settings residual follow-ups (2026-11-26)

Owner-only branch claude/port-notifyd-button-api from 1404a698:
- d95e61bcf8c24d1d7e2c77a68a8be0cac1255c17: decorateButton uses
  setLabel/setImage; integrate after cf98053d.
- 3b614d54a2df0f8994ece8b7428884e86af2b514: Glade log_max_size
  width-chars=5 and opacity value-pos=right; integrate after b518261b
  (includes 78a293fb). np2 to merge this exact branch tip.

Both builds used detached, uncommitted true merges of the specified
shared commits, aborted after testing. No shared source or frozen
reference edits. Both strict TS and 42/42 Node tests pass. All fresh
reference/candidate captures completed using the read-only 4a2e1cca
focus helper, no focus or capture failures.

Button API scratch (cf98053d, site fb0d27f6e46c6d95):

| Page | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| General | 40009 | 145171 | 19622 | 75010 |
| Appearance | 87009 | 327657 | 73874 | 289253 |
| Applications | 17602 | 63064 | 9119 | 33210 |
| Log | 23969 | 82063 | 14809 | 51546 |

All 16 improved relative to 1404a698; 0/16 exact. All 16 geometry
assertions pass: client (147,99) 730x600, Help (2,564) 85x34,
Close (643,564) 85x34, stack switcher (122,32) 485x34 with tab
widths 121/121/121/122, General and Appearance combos 339x34.
Titlebar region exact in all four cells. Evidence:
.parity/notifyd-button-api-settings/{summary,regions,geometry}.json
and composition.txt.

Scale/spin scratch (b518261b, site 2a9b3d77c9dce92d):

| Page | C1 | C2 | F1 | F2 |
| --- | ---: | ---: | ---: | ---: |
| General | 40009 | 145171 | 19619 | 75010 |
| Appearance | 57010 | 211774 | 32348 | 127719 |
| Applications | 17602 | 63064 | 9116 | 33210 |
| Log | 23497 | 80277 | 14333 | 49699 |

All 16 captures valid, 0/16 exact. Client/titlebar/button/stack geometry
unchanged and exact. Appearance row offsets 78/118/158/198/238/278/310/
342/388, opacity 339x34, trough (383,213) 278x4, slider (622,205) 20x20,
value (673,206) 37x17, Log spin (520,158) 128x34, all four cells.
Appearance scale region 609/2256/459/1627; spin region
3366/12376/3042/12296. The regional counts include neighboring paint
and displacement. Evidence .parity/notifyd-scale-spin-settings/
{summary,regions,geometry}.json and composition.txt.

Both owner commits accepted and relayed to np2, residuals to vgtk-render.
HOLD per lil xan: ClientPaintGroup gradient/shadow paint in next
composition; no other assigned item unblocked. Generated stages
removed, slots released. No push or deployment.

## 2026-11-29 resume on 2f70b119

Rebased b051876c onto 2f70b119; inherited WIP tip ebe99a3b.
Notifyd-only follow-up wires the upstream Glade mnemonic properties and
history context-menu mnemonics to the landed toolkit, and bounds history
D-Bus calls at 1500 ms. Timeout ignores late replies; the Bus API cannot
cancel the underlying transport call. No shared toolkit edits.

Strict TS check and registry fixture rebuild pass. Combined Node suite
96/96. Settings browser functional fixture 41/41 in each C1/C2/F1/F2;
includes Alt+F, Alt+H, context-menu R and preview mnemonic registration.
Upstream duplicate Alt+P assignments are retained. These are synthetic
functional fixture events, not a full desktop or exact RGBA gate.
Evidence: .parity/notifyd-browser/config-results.json and
.parity/notifyd-resume-2026-11-29-unit.log.

Remaining feature-table gaps include shared expander/list keyboard and
symbolic icon support, theme priority/order, typed xfconf values, icon
natural-width handling, log persistence edge cases and locale formatting.
Full post-rebase release gates remain outstanding. No release build,
master landing, or deployment was performed.

## 2026-11-30 notifyd-owned follow-up

- Icon-only update latches four times the scaled natural pixbuf width, not
  192 px unconditionally. Metadata stays paired with the resolved icon URL
  while replacement is pending. Popup fixture now runs both DPRs per engine
  through the slotted Chromium/headed-Firefox driver: 35/35 in each cell.
- History timestamp formatter follows GLib directives, padding, ISO weeks,
  signed epoch seconds and second-resolution fixed offsets. Actual pinned
  WASM GLib probe (tests/date-oracle.c) gives 16/16 byte-exact rows (custom and
  ISO formats) across C, C.UTF-8, de_DE and fr_FR with UTC and fixed offsets.
  Emscripten musl falls back to C LC_TIME, not browser-localized dates.
  Named-zone abbreviation %Z still relies on browser Intl.
- Unread symbolic icon metadata survives blob URLs; shared palette painter
  produces the error_color pixel. Config fixture: 45/45 in every cell.
- Existing read-only SQLite file/directory is opened query-only; writes fail
  before signals, reads and persisted bytes stay unchanged. Persistence checks
  explicit read-only mode before atomic replacement. Dynamic permission/quota
  failures after open still need a synchronous guest SQLite VFS to match signal
  and transaction ordering fully.

Strict TypeScript and rebuilt registry fixture pass; combined Node suite
102/102. Evidence: .parity/notifyd-browser/{popup-results,config-results}.json,
.parity/notifyd-date-oracle/wasm.tsv, .parity/notifyd-resume-2026-11-30-unit.log.
The browser checks are functional fixtures, not full-session RGBA parity.
No shared toolkit edits, full release build, native-current update or master land.

## 2026-11-30 evening follow-up

Guest TZif data now drives config timestamps (not browser CLDR short names).
The pinned GLib WASM GTimeZone probe (tests/zone-oracle.c, linked against
xfce-demo/build/prefix/lib/libglib-2.0.a and libpcre2-8.a, Node NODERAWFS)
read files extracted from the tracked IANA 2026f guest archive. All 598
identifiers x 40 timestamps (years 1, 1850, 1900, 1970, 2026, 2038, 2050,
2998, 2999, 9999; Jan/Apr/Jul/Nov 15 at noon UTC): 23,920/23,920 offset,
abbreviation, DST triples match. Explicit transitions are used until the
first generated footer transition after the last TZif record. GLib's
zero-DST-offset parsing quirk and 2999 generation cutoff are preserved.
Evidence .parity/notifyd-date-oracle/all-zones.tsv. This is sampled coverage,
not every possible instant. POSIX Julian-day rule identifiers, unusual invalid files and out-of-range
GDateTime fallback are not claimed exact.

Follow-up: both log migration and stored-zone validation now consume the
same guest TZif parser. GLib local-time interval adjustment clamps skipped
clock times and resolves repeated times using DST status. Standalone POSIX
month/week/weekday rules and fixed names are accepted without a zone file.
Pinned GLib WASM local-date differential 72/72 across New York, Dublin,
Lord Howe, Apia and two POSIX identifiers, including explicit offsets,
ordinal/week dates and fractional seconds. Evidence:
.parity/notifyd-date-oracle/local-differential.log. The 23,920 UTC sample
comparisons remain exact after materializing footer transitions.

History pagination retains last_entry_id through RowAdded/RowDeleted/
Truncated/Cleared. Explicit bottom wheel gestures can retry short or empty
pages, while passive scroll uses exhausted and duplicate model requests are
collapsed. Relative timestamp difference follows upstream gint narrowing.
Config browser fixture 46/46 each C1/C2/F1/F2. Evidence
.parity/notifyd-2026-11-30-evening-config.log. No shared vGTK edits or release.

## 2026-12-01 default-on flip (Claude notifyd stream)

Rebased on master 20306465. notifyd and notifyd-config join
defaultNativePorts in src/vgtk/platform/nativeDefaults.ts (24f60546);
native-notifyd=0, native-notifyd-config=0 and native-all=0 keep the wasm
programs. The port needs no kernel feature of its own.

Behavior differential (tests/differential.mjs) now also covers notify-send
(plain, -p, -r, -e, -t, -h int and string hints, bad hint, bad urgency, no
summary, bad option, -w, -A), expiry with and without
/expire-timeout-allow-override, /notify-location placement (screen region),
/notification-display-fields, typed /min-width, denied critical in DnD,
excluded-from-log, /log-level and /log-level-apps, and the settings dialog
driven by the same clicks in both arms, gated on the xfce4-notifyd channel
as xfconfd holds it (D-Bus type and value).

Port bug found by it and fixed: the daemon took a setting of any xfconf
type (an int /min-width 420 widened popups; upstream uses only a uint and
otherwise the default 150). Settings and the setting migrations now compare
the variant's D-Bus signature (d1b2a728, a918977e). Chromium DPR1 run on
candidate 5e93410b: 122/125, the three remaining rows harness races fixed
in be43190d (Quit reply racing the wasm process exit, info bar reflow
under the dialog clicks, 1 s popup expiry against DnD close).
