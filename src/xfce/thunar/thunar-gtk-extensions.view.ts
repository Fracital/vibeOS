// Thunar 4.21.7 c5787ce8, thunar-gtk-extensions.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Browser accessibility relation is the inverse of ATK_RELATION_LABEL_FOR.
import type { GtkEntry } from '../../vgtk/widgets/entry';
import type { GtkLabel } from '../../vgtk/widgets/label';

let relationId=0;
// thunar_gtk_label_set_a11y_relation: the widget's focusable node (an entry
// or spin input, a combo button) is labelled by the label
export function labelSetA11yRelation(label:GtkLabel,widget:{element:HTMLElement;input?:HTMLElement}):void{
	const target=widget.input??widget.element.querySelector<HTMLElement>('input,button,select,textarea')??widget.element;
	const node=label.element;
	if(!node.id){
		do{node.id='thunar-label-'+(++relationId)}while(node.ownerDocument.getElementById(node.id)!==null&&node.ownerDocument.getElementById(node.id)!==node);
	}
	const ids=new Set((target.getAttribute('aria-labelledby')??'').split(/\s+/).filter(Boolean));
	ids.add(node.id);
	target.setAttribute('aria-labelledby',[...ids].join(' '));
}

// thunar_gtk_editable_can_cut/copy/paste: selection and editable state only.
// The clipboard provider determines whether a paste has suitable contents.
export function editableCanCopy(entry:GtkEntry):boolean{
	const {selectionStart,selectionEnd}=entry.input;
	return selectionStart!==null&&selectionEnd!==null&&selectionStart!==selectionEnd;
}
export function editableCanCut(entry:GtkEntry):boolean{return entry.getProperty<boolean>('editable')&&editableCanCopy(entry)}
export function editableCanPaste(entry:GtkEntry):boolean{return entry.getProperty<boolean>('editable')}
export function orientableCenterPos(orientation:'horizontal'|'vertical',width:number,height:number):number{
	return Math.trunc((orientation==='horizontal'?width:height)/2);
}
