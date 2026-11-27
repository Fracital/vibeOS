// GTK gtk/gtkcheckbutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// The check indicator is a CSS node, not a browser-native checkbox.
import { GtkToggleButton } from './toggleButton';
import type { GtkWidget, WidgetProperties } from './widget';

export class GtkCheckButton extends GtkToggleButton {
	protected readonly indicator: HTMLElement;
	constructor(properties: WidgetProperties = {}, node = 'checkbutton', indicator = 'check') {
		super(properties, node);
		this.indicator = document.createElement('span');
		this.indicator.classList.add('g-' + indicator);
		this.indicator.style.boxSizing='content-box';
		this.getChild()?.setCssGadgetChildMargin(true);
		this.element.prepend(this.indicator);
		this.element.setAttribute('role', 'checkbox');
		this.element.style.display = 'inline-flex';
		this.updateActive();
	}
	override add(child:GtkWidget):void{super.add(child);child.setCssGadgetChildMargin(true);}
	override remove(child:GtkWidget):void{child.setCssGadgetChildMargin(false);super.remove(child);}
	protected override propertyChanged(name:string,value:unknown):void{super.propertyChanged(name,value);if(name==='label')this.getChild()?.setCssGadgetChildMargin(true);}
	protected override updateActive(): void {
		super.updateActive();
		this.element.removeAttribute('aria-pressed');
		this.element.setAttribute('aria-checked', String(this.getActive()));
		this.indicator?.classList.toggle('checked', this.getActive());
	}
}
