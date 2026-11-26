// GTK gtk/gtkswitch.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// The slider state follows active unless a state-set handler consumes it.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';

export class GtkSwitch extends GtkWidget {
	readonly slider: HTMLElement;
	constructor(properties: WidgetProperties = {}) {
		super({ active: false, state: properties.active ?? false, ...properties }, 'switch', 'button');
		(this.element as HTMLButtonElement).type = 'button';
		this.element.setAttribute('role', 'switch');
		// gtk_switch_get_content_size: both halves request the maximum
		// of slider/on/off requisitions. Equal fr tracks have that max-
		// content size, but CSS min-content otherwise sums unequal minima.
		if(this.getProperty<number>('width-request')<0)this.element.style.minWidth='max-content';
		Object.assign(this.element.style,{display:'inline-grid',gridTemplateColumns:'repeat(2,1fr)',gridTemplateRows:'auto',appearance:'none',padding:'0'});
		for(const [i,name] of ['on','off'].entries()){const icon=document.createElement('span');icon.className='g-image '+name;icon.setAttribute('aria-hidden','true');Object.assign(icon.style,{gridColumn:String(i+1),gridRow:'1',minWidth:'16px',minHeight:'16px',pointerEvents:'none'});this.element.append(icon);}
		this.slider = document.createElement('span');
		this.slider.className = 'g-slider';
		Object.assign(this.slider.style,{gridRow:'1',display:'block',boxSizing:'content-box',pointerEvents:'none'});
		this.element.append(this.slider);
		this.listen('click', () => this.setActive(!this.getActive()));
		this.update();
	}
	private update(): void {
		this.element.classList.toggle('checked', this.getProperty<boolean>('state'));
		this.element.setAttribute('aria-checked', String(this.getActive()));
		this.slider.style.gridColumn=this.getActive()?'2':'1';
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if(name==='width-request'&&Number(value)<0)this.element.style.minWidth='max-content';
		if (name === 'active') {
			if (this.emit('state-set', value) !== true) super.setProperty('state', value);
			this.update();
		}
		if (name === 'state') this.update();
	}
	setActive(active: boolean): void { this.setProperty('active', active); }
	getActive(): boolean { return this.getProperty<boolean>('active'); }
}
