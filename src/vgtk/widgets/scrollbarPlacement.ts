import type {Orientation} from './widget';

// gtkscrolledwindow.c:update_scrollbar_positions. GTK uses a corner
// for the *content* placement, so the associated scrollbar lies on
// the opposite side. A standalone range has no placement by default.
export type GtkCornerType='top-left'|'top-right'|'bottom-left'|'bottom-right';
export type ScrollbarSide='left'|'right'|'top'|'bottom';
export function scrollbarPlacementSide(orientation:Orientation,placement:GtkCornerType,rtl=false):ScrollbarSide{
	if(orientation==='horizontal')return placement.startsWith('top-')?'bottom':'top';
	return (placement.endsWith('-left')!==rtl)?'right':'left';
}
