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
