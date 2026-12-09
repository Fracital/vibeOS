// GTK gtk/gtkspinbutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// gtk_spin_button_real_spin, gtk_spin_button_update and adjustment notification.
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkAdjustment } from './adjustment';
import {measurePangoText,measurePangoFontWidths} from '../theme/paintText';
import {pangoEntryCharPixels} from '../theme/fontMetrics';

export type SpinDirection = 'step-forward' | 'step-backward' | 'page-forward' | 'page-backward' | 'home' | 'end' | 'user-defined';
const epsilon = 1e-10;
export function spinTextRequest(lower:number,upper:number,digits:number,widthChars:number,maxWidthChars:number,charPixels:number|undefined,measure:(text:string)=>number|undefined):{minimum:number;natural:number}|undefined{
	const format=(v:number)=>{const text=Math.max(-1e7,Math.min(1e7,v)).toFixed(digits);return Number(text)===0?text.replace(/^-/,''):text;};
	const bounds=[lower,upper].map(format);
	const measured=bounds.map(measure);
	const minimum=widthChars>=0&&charPixels!==undefined?widthChars*charPixels:measured.every(v=>v!==undefined)?Math.max(30,...measured as number[]):undefined;
	if(minimum===undefined)return;
	return {minimum,natural:Math.max(minimum,maxWidthChars>=0&&charPixels!==undefined?maxWidthChars*charPixels:minimum)};
}
export class GtkSpinButton extends GtkWidget {
	readonly input: HTMLInputElement;
	private readonly down: HTMLButtonElement;
	private readonly up: HTMLButtonElement;
	private adjustment: GtkAdjustment;
	private handlers: number[] = [];
	private readonly requestObserver:ResizeObserver;
	private readonly requestThemeChanged=()=>this.refreshTextRequest();
	constructor(properties: WidgetProperties = {}) {
		super({ value: 0, lower: 0, upper: 100, step: 1, digits: 0, numeric: false, wrap: false,
			'update-policy': 'always', 'snap-to-ticks': false, 'climb-rate': 0, 'width-chars':-1, 'max-width-chars':-1, ...properties }, 'spinbutton');
		this.element.style.display = 'inline-flex';
		this.element.classList.add('horizontal');
		this.input = document.createElement('input');
		this.input.className = 'g-entry';
		this.input.style.flex = '1 1 auto';
		this.input.style.appearance='none';
		this.input.style.minWidth = '30px';
		this.input.setAttribute('role', 'spinbutton');
		this.input.inputMode = 'decimal';
		this.down = this.makeButton('decrease', '-', 'step-backward');
		this.up = this.makeButton('increase', '+', 'step-forward');
		this.element.append(this.input, this.down, this.up);
		this.adjustment = properties.adjustment instanceof GtkAdjustment ? properties.adjustment :
			new GtkAdjustment({lower: this.getProperty('lower'), upper: this.getProperty('upper'),
				value: this.getProperty('value'), 'step-increment': this.getProperty('step'),
				'page-increment': this.getProperty<number>('step') * 10});
		this.bindAdjustment();
		this.requestObserver=new ResizeObserver(this.requestThemeChanged);this.requestObserver.observe(this.element);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed',this.requestThemeChanged);
		this.listen('change', () => this.update(), this.input);
		this.listen('blur', () => this.update(), this.input);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			const directions: Record<string, SpinDirection> = {ArrowUp:'step-forward', ArrowDown:'step-backward',
				PageUp:'page-forward', PageDown:'page-backward'};
			if (directions[key.key]) { key.preventDefault(); this.update(); this.spin(directions[key.key]); }
			else if (key.key === 'Enter') { this.update(); this.emit('activate'); }
		}, this.input);
		this.listen('beforeinput', event => {
			const input = event as InputEvent;
			if (!this.getProperty('numeric') || !input.data) return;
			const start = this.input.selectionStart ?? 0, end = this.input.selectionEnd ?? start;
			const text = this.input.value.slice(0,start) + input.data + this.input.value.slice(end);
			if (!/^[+-]?\d*(?:\.\d*)?$/.test(text)) input.preventDefault();
		}, this.input);
		this.sync();
	}
	private makeButton(label: string, text: string, direction: SpinDirection): HTMLButtonElement {
		const button = document.createElement('button');
		button.type = 'button'; button.className = 'g-button ' + (label === 'decrease' ? 'down' : 'up');
		button.style.appearance = 'none';
		button.style.backgroundColor = 'transparent';
		button.style.flex = '0 0 auto'; button.style.display = 'inline-flex';
		button.style.alignItems = 'center'; button.style.justifyContent = 'center';
		button.setAttribute('aria-label', label);
		const icon = document.createElement('span');
		icon.className = 'vgtk-spin-symbol'; icon.textContent = text;
		icon.setAttribute('aria-hidden','true');
		Object.assign(icon.style,{display:'inline-flex',alignItems:'center',justifyContent:'center',width:'16px',height:'16px',lineHeight:'1'});
		button.append(icon);
		this.listen('click', () => { this.update(); this.spin(direction); }, button);
		return button;
	}
	private bindAdjustment(): void {
		this.handlers = [
			this.adjustment.connect('value-changed', () => {
				super.setProperty('value', this.adjustment.getValue());
				this.sync(); this.emit('value-changed');
			}),
			this.adjustment.connect('changed', () => this.sync()),
		];
		super.setProperty('value', this.adjustment.getValue());
	}
	private sync(): void {
		const digits = Math.max(0, Math.min(20, Math.trunc(this.getProperty<number>('digits'))));
		const value = this.adjustment.getValue();
		const lower = this.adjustment.getProperty<number>('lower'), upper = this.adjustment.getProperty<number>('upper');
		this.input.value = value.toFixed(digits);
		this.refreshTextRequest();
		this.input.setAttribute('aria-valuenow', String(value));
		this.input.setAttribute('aria-valuemin', String(lower));
		this.input.setAttribute('aria-valuemax', String(upper));
		this.down.disabled = !this.getProperty('sensitive') || (!this.getProperty('wrap') && value <= lower);
		this.up.disabled = !this.getProperty('sensitive') || (!this.getProperty('wrap') && value >= upper);
		this.input.disabled = !this.getProperty('sensitive');
	}
	// gtk_entry_measure dispatches to gtk_spin_button_get_text_width for
	// unset width-chars. The latter measures both formatted bounds with
	// Pango, clamped to +/-1e7, and has a minimum of 30 logical pixels.
	private refreshTextRequest():void{
		const digits=Math.max(0,Math.min(20,Math.trunc(this.getProperty<number>('digits'))));
		const lower=this.adjustment.getProperty<number>('lower'),upper=this.adjustment.getProperty<number>('upper');
		const chars=this.getProperty<number>('width-chars'),maxChars=this.getProperty<number>('max-width-chars');
		const metrics=chars>=0||maxChars>=0?measurePangoFontWidths(this.input):undefined;
		const req=spinTextRequest(lower,upper,digits,chars,maxChars,metrics?pangoEntryCharPixels(metrics):undefined,text=>measurePangoText(text,{singleParagraph:true,width:-1},this.input)?.logical.width);
		// Preserve usable controls on the standalone DOM path without a
		// guest Pango service; this path is not claimed pixel-identical.
		const fallback='max(30px,'+Math.max(String(Math.max(-1e7,Math.min(1e7,lower)).toFixed(digits)).length,String(Math.max(-1e7,Math.min(1e7,upper)).toFixed(digits)).length)+'ch)';
		const min=req?req.minimum+'px':chars>=0?chars+'ch':fallback;
		const natural=req?req.natural+'px':maxChars>=0&&chars>=0?Math.max(chars,maxChars)+'ch':min;
		if(this.input.style.minWidth!==min)this.input.style.minWidth=min;
		if(this.input.style.width!==natural)this.input.style.width=natural;
	}
	override getPreferredWidth(){this.refreshTextRequest();return super.getPreferredWidth();}
	override setProperty(name: string, value: unknown): void {
		if (name === 'value') { this.setValue(Number(value)); return; }
		if (name === 'adjustment') {
			if (!(value instanceof GtkAdjustment)) throw Error('GtkSpinButton requires GtkAdjustment');
			for (const id of this.handlers) this.adjustment.disconnect(id);
			this.adjustment = value; this.bindAdjustment(); this.sync();
		}
		super.setProperty(name, value);
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['lower','upper','step'].includes(name)) this.adjustment?.setProperty(name === 'step' ? 'step-increment' : name, value);
		if (['digits','wrap','sensitive'].includes(name)) this.sync();
		if(name==='width-chars'||name==='max-width-chars'){this.refreshTextRequest();this.queueResize();}
	}
	getAdjustment(): GtkAdjustment { return this.adjustment; }
	getValue(): number { return this.adjustment.getValue(); }
	getValueAsInt(): number { return Math.floor(this.getValue() + 0.5); }
	setValue(value: number): void {
		if (Number.isFinite(value) && Math.abs(value - this.getValue()) > epsilon) this.adjustment.setValue(value);
		this.sync();
	}
	update(): void {
		const text = this.input.value.trim();
		let value = Number.parseFloat(text);
		const valid = text !== '' && Number.isFinite(Number(text));
		const lower = this.adjustment.getProperty<number>('lower'), upper = this.adjustment.getProperty<number>('upper');
		if (this.getProperty('update-policy') === 'if-valid' && (!valid || value < lower || value > upper)) { this.sync(); return; }
		if (!Number.isFinite(value)) value = 0;
		value = Math.min(upper, Math.max(lower,value));
		const step = this.adjustment.getProperty<number>('step-increment');
		if (this.getProperty('snap-to-ticks') && step > 0) value = lower + Math.round((value-lower)/step)*step;
		this.setValue(value);
	}
	spin(direction: SpinDirection, increment = 0): void {
		const value = this.getValue(), lower = this.adjustment.getProperty<number>('lower'), upper = this.adjustment.getProperty<number>('upper');
		const step = this.adjustment.getProperty<number>('step-increment'), page = this.adjustment.getProperty<number>('page-increment');
		const amounts: Record<SpinDirection,number> = {
			'step-forward':increment || step, 'step-backward':-Math.abs(increment || step),
			'page-forward':page, 'page-backward':-page, home:lower-value, end:upper-value, 'user-defined':increment,
		};
		const delta = amounts[direction];
		let next = value + delta, wrapped = false;
		if (delta > 0 && this.getProperty('wrap') && Math.abs(value-upper)<epsilon) { next=lower; wrapped=true; }
		else if (delta < 0 && this.getProperty('wrap') && Math.abs(value-lower)<epsilon) { next=upper; wrapped=true; }
		this.setValue(Math.min(upper,Math.max(lower,next)));
		if (wrapped) this.emit('wrapped');
	}
	override grabFocus(): void { this.input.focus({preventScroll:true}); }
	override dispose(): void { this.requestObserver.disconnect();this.element.ownerDocument.removeEventListener('vgtk:theme-changed',this.requestThemeChanged);for (const id of this.handlers) this.adjustment.disconnect(id); super.dispose(); }
}
