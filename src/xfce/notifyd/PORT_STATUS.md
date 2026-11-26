# Notifyd placement oracle status

See STATUS.md for the full port and settings parity matrix.

Frozen ref-aefc3ef cold startup is a failed geometry observation: C1/C2/F1
settle at (-62,16), 46x147 CSS pixels, right edge -16 and zero visible width.
The Broadway display initializer creates its monitor before the size event;
its workarea falls back to monitor geometry. The daemon caches that geometry
at startup. The observed right edge is consistent with a zero-width cached
workarea and the 16px upstream spacing. Native notifications must not be
hidden to match that startup defect (coordinator decision 2026-11-26).
The approved separate oracle is the same frozen site with only notifyd
restarted after monitor negotiation. No frozen assets are changed.
