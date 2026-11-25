// Thunar 4.21.7 c5787ce8, thunar/thunar-icon-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// init, set_property, consistent horizontal spacing and zoom_level_changed.
// GTK name renderer wrapping/alignment and accessible role need vgtk support.
import { ThunarAbstractIconView } from './thunar-abstract-icon-view.view';
import { iconViewLayout } from './thunar-icon-view';
import type { IconViewLayout } from './thunar-abstract-icon-view.view';
import type { StandardViewState } from './thunar-standard-view';
export class ThunarIconView extends ThunarAbstractIconView{
	protected getLayout(state:StandardViewState):IconViewLayout{return iconViewLayout(state.zoomLevel,state.textBesideIcons)}
}
