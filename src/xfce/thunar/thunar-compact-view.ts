// Thunar 4.21.7 c5787ce8, thunar/thunar-compact-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// init: horizontal orientation, margin 3, column-major layout,
// optional middle ellipsis. Actual column-major/ellipsis needs vgtk.
import type { IconViewLayout } from './thunar-abstract-icon-view.view';
export function compactViewLayout(maxChars:number):IconViewLayout{
	// Upstream reads the int preference into gboolean (a signed int), not JS bool.
	return {orientation:'horizontal',width:-1,margin:3,layout:'columns',wrapWidth:-1,maxChars:maxChars>0?maxChars:0,iconPadding:2,rowSpacing:0,columnSpacing:6,textXalign:0,textYalign:0.5,textAlignment:'center',textEllipsize:maxChars>0?'middle':'none',textWrapMode:'none'};
}
