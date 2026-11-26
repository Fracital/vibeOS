# XFWM parity on 9388e75

## First-map placement

Default-off test flag: ?xfwm-frozen-placement=1.
The default upstream XFWM placement remains unchanged. The opt-in global
policy follows aefc3ef: 8px smart scan for small frames, center/mouse for
large frames; display-root preferred position followed by workarea fit.
Upstream xfwm4 4.20 placement.c:638-935 uses the inverse ratio test and
workarea coordinates. At ratio 20, a 400x630 frame on a 1280x800 screen
with 27px top strut smart-places at (0,27) upstream, centers in workarea
at (440,98), and frozen placement gives (440,85). This discrepancy is
intentional for the frozen-reference gate, not a per-app adjustment.

DesktopWindow.setSize optional {initial:true} re-evaluates first-map
placement only when the flag is enabled. The vgtk initial requisition
caller already exists at this baseline. Normal resize preserves position.

Held patch 52de0af0 adapted onto 9388e75. Strict TS and diff-check pass.
Real staged GTK full desktop, Chromium and headed Firefox 1x/2x:
- flag absent: Appfinder and Mousepad both (0,27), all eight checks pass.
- flag enabled: Appfinder (350,174,580,452), Mousepad (320,145,640,510),
  all eight checks pass. 2x backing 1160x844 and 1280x960.
- generic first requisition (400x630 and 640x510 frames) 8/8 correct
  geometry; subsequent ordinary resize leaves x/y unchanged.
Evidence .parity/rebased-placement/{off,fixed}-{chromium,firefox}.json,
logs and screenshots. This certifies placement, not full-screen RGBA.
No push or default enablement.
