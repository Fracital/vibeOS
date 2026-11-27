// Thunar 4.21.7 c5787ce8, thunar-window.c:1110-1124,3532-3540.
// GPL-2.0-or-later; see THUNAR.LICENSE.
import type { GtkPaned } from '../../vgtk/widgets/paned';
import type { GtkBox } from '../../vgtk/widgets/box';
import type { GtkWidget } from '../../vgtk/widgets/widget';

// The sidepane itself has an explicit zero width request, not a forced
// allocation. Its containing box is the non-resizing, non-shrinking pane.
export function packThunarSidepane(paned:GtkPaned,sidepaneBox:GtkBox,sidepane:GtkWidget):void{
	sidepane.setSizeRequest(0,-1);
	sidepaneBox.packStart(sidepane,true,true,0);
	paned.pack1(sidepaneBox,false,false);
}
