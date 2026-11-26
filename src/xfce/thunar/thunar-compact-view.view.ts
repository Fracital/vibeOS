// Thunar 4.21.7 c5787ce8, thunar/thunar-compact-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// init: horizontal orientation, margin 3, column-major layout,
// optional middle ellipsis. Actual column-major/ellipsis needs vgtk.
import { ThunarAbstractIconView } from './thunar-abstract-icon-view.view';
import { compactViewLayout } from './thunar-compact-view';
import type { IconViewLayout } from './thunar-abstract-icon-view.view';
import type { StandardViewState } from './thunar-standard-view';
export class ThunarCompactView extends ThunarAbstractIconView{
	protected getLayout(state:StandardViewState):IconViewLayout{return compactViewLayout(state.compactMaxChars)}
}
