// Thunar 4.21.7 c5787ce8, thunar/thunar-icon-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// init, set_property, consistent horizontal spacing and zoom_level_changed.
// GTK name renderer wrapping/alignment and accessible role need vgtk support.
import type { IconViewLayout } from './thunar-abstract-icon-view.view';
import { zoomLevelToViewMargin } from './thunar-enum-types';
export function iconViewWrapWidth(zoom:string):number{
	switch(zoom){
		case 'THUNAR_ZOOM_LEVEL_25_PERCENT':return 48;
		case 'THUNAR_ZOOM_LEVEL_38_PERCENT':return 64;
		case 'THUNAR_ZOOM_LEVEL_50_PERCENT':return 72;
		case 'THUNAR_ZOOM_LEVEL_75_PERCENT':return 112;
		default:return 128;
	}
}
export function iconViewLayout(zoom:string,textBeside:boolean,xpad=2,columnSpacing=6):IconViewLayout{
	const width=textBeside?128:iconViewWrapWidth(zoom);
	return {orientation:textBeside?'horizontal':'vertical',width:textBeside?-1:width+Math.max(0,xpad*2-columnSpacing),margin:zoomLevelToViewMargin(zoom),layout:'rows',wrapWidth:width,maxChars:0,iconPadding:1,rowSpacing:6,columnSpacing,textXalign:textBeside?0:0.5,textYalign:textBeside?0.5:0,textAlignment:textBeside?'left':'center',textEllipsize:'none',textWrapMode:'word-char'};
}
