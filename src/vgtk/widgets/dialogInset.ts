// gtk_window_get_preferred_{width,height} and _gtk_window_set_allocation:
// undecorated windows include GtkContainer border-width, not the window
// CSS gadget's border, in the child allocation. CSS still paints it.
export function syncDialogInset(dialog:HTMLElement):void{
	if(!dialog.matches('.g-dialog[data-vgtk]'))return;
	const layout=dialog.firstElementChild as HTMLElement|null;
	if(!layout?.classList.contains('g-box'))return;
	if(dialog.classList.contains('csd')){
		if(layout.hasAttribute('data-vgtk-dialog-inset')){
			layout.style.margin='';layout.style.height='100%';layout.removeAttribute('data-vgtk-dialog-inset');
		}
		return;
	}
	const css=getComputedStyle(dialog);
	if(!layout.hasAttribute('data-vgtk-dialog-inset'))layout.setAttribute('data-vgtk-dialog-inset','');
	const [top,right,bottom,left]=[css.borderTopWidth,css.borderRightWidth,css.borderBottomWidth,css.borderLeftWidth].map(v=>parseFloat(v)||0);
	const margin=[top,right,bottom,left].map(v=>-v+'px').join(' ');
	if(layout.style.margin!==margin&&[layout.style.marginTop,layout.style.marginRight,layout.style.marginBottom,layout.style.marginLeft].join(' ')!==margin)layout.style.margin=margin;
	const height=top+bottom?'calc(100% + '+(top+bottom)+'px)':'100%';
	if(layout.style.height!==height)layout.style.height=height;
}
export function syncDialogInsets(root:HTMLElement):void{
	for(const dialog of [root,...root.querySelectorAll<HTMLElement>('.g-dialog[data-vgtk]')])syncDialogInset(dialog);
}
