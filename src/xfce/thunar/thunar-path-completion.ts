// GTK 3 gtkentrycompletion.c:2222-2500, cursor movement with no action rows.
// Thunar uses popup-single-match=FALSE and inline-selection=FALSE.
export type CompletionMove='ArrowUp'|'ArrowDown'|'PageUp'|'PageDown';
export function completionSelection(current:number,count:number,key:CompletionMove):number{
	if(count<=0)return -1;
	if(key==='ArrowUp')return current<0?count-1:current-1;
	if(key==='ArrowDown')return current<count-1?current+1:-1;
	if(key==='PageUp')return current<0?count-1:current===0?-1:Math.max(0,current-14);
	return current<0?0:current===count-1?-1:Math.min(count-1,current+14);
}
