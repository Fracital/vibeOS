// GTK gtk/gtklabel.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Plain labels use guest Pango; interactive markup remains parsed DOM text.
import { GtkWidget } from './widget';
import {IntegerAlignment} from './integerAlignment';
import {applyPangoLabelAttributes,type PangoAttrList} from './pangoAttributes';
export {PangoAttrList,pangoAttrForegroundNew,pangoAttrBackgroundNew,pangoAttrForegroundAlphaNew,pangoAttrBackgroundAlphaNew,pangoAttrWeightNew,pangoAttrStyleNew,pangoAttrUnderlineNew,pangoAttrStrikethroughNew,pangoAttrFamilyNew,pangoAttrSizeNew,pangoAttributeCopy,pangoAttributeEqual,PANGO_ATTR_INDEX_FROM_TEXT_BEGINNING,PANGO_ATTR_INDEX_TO_TEXT_END,PANGO_STYLE_NORMAL,PANGO_STYLE_OBLIQUE,PANGO_STYLE_ITALIC,PANGO_WEIGHT_BOLD,PANGO_UNDERLINE_NONE,PANGO_UNDERLINE_SINGLE,PANGO_UNDERLINE_DOUBLE,PANGO_UNDERLINE_LOW,PANGO_UNDERLINE_ERROR,PANGO_SCALE} from './pangoAttributes';
import type { WidgetProperties } from './widget';
import {paintPangoText,clearPangoText} from '../theme/paintText';
import {fontDescriptionStyle} from '../theme/fontDescription';
import {installRoundedLabelPaint} from '../theme/roundedLabelPaint';
import {GtkSettings} from './settings';
import {GDK_KEY_VoidSymbol,labelMnemonicDisplay,registerMnemonicLabel,widgetMnemonicActivate,widgetCanFocus,widgetHasActivate,widgetIsSensitive,isNotebook,isMenuItem,type LabelDisplay,type MnemonicLabel} from './mnemonic';
// mnemonic helpers are exported from src/vgtk/index.ts

const styles: Record<string, Partial<CSSStyleDeclaration>> = {
	b: { fontWeight: 'bold' }, big: { fontSize: 'larger' }, i: { fontStyle: 'italic' },
	s: { textDecoration: 'line-through' }, small: { fontSize: 'smaller' }, sub: { verticalAlign: 'sub', fontSize: 'smaller' },
	sup: { verticalAlign: 'super', fontSize: 'smaller' }, tt: { fontFamily: 'monospace' }, u: { textDecoration: 'underline' },
};
const attributes: Record<string, string> = {
	foreground: 'color', color: 'color', background: 'backgroundColor', weight: 'fontWeight',
	style: 'fontStyle', family: 'fontFamily', font_family: 'fontFamily', stretch: 'fontStretch',
};
export function pangoMarkup(markup: string, document: Document, activateLink?: (href: string) => void): DocumentFragment {
	const fragment = document.createDocumentFragment();
	const parsed = new DOMParser().parseFromString('<markup>' + markup + '</markup>', 'application/xml');
	if (parsed.querySelector('parsererror')) {
		fragment.append(document.createTextNode(markup));
		return fragment;
	}
	const append = (source: Node, target: Node) => {
		if (source.nodeType === Node.TEXT_NODE) {
			target.appendChild(document.createTextNode(source.textContent ?? ''));
			return;
		}
		if (source.nodeType !== Node.ELEMENT_NODE) return;
		const node = source as Element;
		const href = node.localName === 'a' ? node.getAttribute('href') : null;
		let link = false;
		if (href && activateLink) {
			// GtkLabel makes a link of any URI (Thunar's "volman-config:"); the
			// click is handled by activate-link and never navigates, but script
			// and data schemes stay plain text in the DOM
			try { link = !['javascript:', 'data:', 'vbscript:'].includes(new URL(href).protocol); } catch {}
		}
		const span = document.createElement(link ? 'a' : 'span');
		if (link && href) {
			span.setAttribute('href', href);
			span.addEventListener('click', event => { event.preventDefault(); activateLink?.(href); });
			span.addEventListener('auxclick', event => event.preventDefault());
			const title = node.getAttribute('title');
			if (title) span.title = title;
		}
		if (styles[node.localName]) Object.assign(span.style, styles[node.localName]);
		if (node.localName === 'span') {
			for (const [name, property] of Object.entries(attributes)) {
				const value = node.getAttribute(name);
				if (value !== null) (span.style as unknown as Record<string, string>)[property] = value;
			}
			const size = node.getAttribute('size');
			if (size !== null) span.style.fontSize = /^\d+$/.test(size) ? Number(size) / 1024 + 'pt' : size;
			if (node.hasAttribute('underline')) span.style.textDecoration = node.getAttribute('underline') === 'none' ? 'none' : 'underline';
			if (node.getAttribute('strikethrough') === 'true') span.style.textDecoration = 'line-through';
			const alpha=node.getAttribute('alpha')??node.getAttribute('foreground_alpha');
			if(alpha!==null&&/^\d+(?:\.\d+)?%?$/.test(alpha)){
				const percent=Math.max(0,Math.min(100,parseFloat(alpha)*(alpha.endsWith('%')?1:100/65535)));
				span.style.color=`color-mix(in srgb, ${span.style.color||'currentColor'} ${percent}%, transparent)`;
			}
		}
		for (const child of node.childNodes) append(child, span);
		target.appendChild(span);
	};
	for (const child of parsed.documentElement.childNodes) append(child, fragment);
	return fragment;
}

export class GtkLabel extends GtkWidget implements MnemonicLabel {
	private readonly content: HTMLSpanElement;
	private readonly integerAlignment:IntegerAlignment;
	private mnemonicsVisible?:boolean;
	private settingsSignal?:number;
	private mnemonicTarget?:{widget:GtkWidget;sensitive:number;destroy:number};

	constructor(properties: WidgetProperties = {}) {
		super({ label: '', 'use-markup': false, 'use-underline': false, attributes:null, 'mnemonic-widget': undefined, 'mnemonic-keyval': GDK_KEY_VoidSymbol, wrap: false, ellipsize: 'none', xalign: 0.5, yalign: 0.5, angle: 0, ...properties }, 'label', 'span');
		this.element.style.display = 'inline-flex';
		this.content = document.createElement('span');
		installRoundedLabelPaint(this.element.ownerDocument);
		this.element.append(this.content);
		this.integerAlignment=new IntegerAlignment(this.element);
		this.watchMnemonicWidget();
		this.render();
	}
	private displayed():LabelDisplay{
		const uline=Boolean(this.getProperty('use-underline'));
		if(uline)this.watchSettings();
		const shown=labelMnemonicDisplay(this.getProperty<string>('label')??'',Boolean(this.getProperty('use-markup')),uline,uline&&this.showMnemonics());
		if(this.getProperty('mnemonic-keyval')!==shown.keyval)this.setProperty('mnemonic-keyval',shown.keyval);
		registerMnemonicLabel(this,shown.keyval);
		return applyPangoLabelAttributes(shown,this.getAttributes());
	}
	// gtk_label_set_pattern_internal and gtk_label_set_markup_internal:
	// gtk-auto-mnemonics is ignored (always TRUE), so underlines need the
	// toplevel's mnemonics-visible and a sensitive label and target.
	private showMnemonics():boolean{
		if(!GtkSettings.getDefault().getProperty('gtk-enable-mnemonics'))return false;
		if(!(this.mnemonicsVisible??this.toplevelMnemonicsVisible()))return false;
		const target=this.getMnemonicWidget();
		return widgetIsSensitive(this)&&(!target||widgetIsSensitive(target));
	}
	// connect_mnemonics_visible_notify reads the toplevel's state when the
	// label joins it; an unparented label starts hidden, as GTK labels end
	// up once their window maps (gtk_window_map).
	private toplevelMnemonicsVisible():boolean{
		for(let w=this.parent;w;w=w.parent){
			const scope=w as unknown as {getMnemonicsVisible?:()=>boolean};
			if(typeof scope.getMnemonicsVisible==='function')return scope.getMnemonicsVisible();
		}
		return false;
	}
	// label_shortcut_setting_changed re-renders on gtk-enable-mnemonics.
	private watchSettings():void{
		if(this.settingsSignal!==undefined)return;
		this.settingsSignal=GtkSettings.getDefault().connect('notify::gtk-enable-mnemonics',()=>this.render());
	}
	private watchMnemonicWidget():void{
		const widget=this.getMnemonicWidget();
		if(this.mnemonicTarget?.widget===widget)return;
		if(this.mnemonicTarget){this.mnemonicTarget.widget.disconnect(this.mnemonicTarget.sensitive);this.mnemonicTarget.widget.disconnect(this.mnemonicTarget.destroy);}
		this.mnemonicTarget=undefined;
		if(!widget)return;
		// label_mnemonic_widget_weak_notify clears the target on destroy.
		this.mnemonicTarget={widget,sensitive:widget.connect('notify::sensitive',()=>{if(this.getProperty('use-underline'))this.render();}),
			destroy:widget.connect('destroy',()=>{if(this.getMnemonicWidget()===widget)this.setProperty('mnemonic-widget',undefined);})};
	}
	private render(): void {
		clearPangoText(this.content);
		const shown=this.displayed();
		const font=this.getProperty<string>('font-description');
		Object.assign(this.element.style,font?fontDescriptionStyle(font):{fontFamily:'',fontSize:'',fontWeight:'',fontStyle:'',fontStretch:'',lineHeight:''});
		if (shown.markup) this.content.replaceChildren(pangoMarkup(shown.text, this.element.ownerDocument, href => { this.emit('activate-link', href); }));
		else this.content.textContent = shown.text;
		this.updateEmptyAllocation();
		const wrap = this.getProperty<boolean>('wrap');
		const ellipsize = this.getProperty<string>('ellipsize');
		this.content.style.whiteSpace = wrap ? 'pre-wrap' : 'pre';
		this.element.style.overflow = ellipsize === 'none' ? '' : 'hidden';
		this.content.style.overflow = ellipsize === 'none' ? '' : 'hidden';
		this.content.style.textOverflow = ellipsize === 'none' ? '' : 'ellipsis';
		const maxChars=this.getProperty<number>('max-width-chars')??-1;
		const chars=this.getProperty<number>('width-chars')??-1;
		const shrinks=wrap||ellipsize!=='none'||maxChars>=0;
		this.element.style.maxWidth='100%';
		if(this.getProperty<number>('width-request')<0)this.element.style.minWidth='0';
		this.content.style.maxWidth=maxChars>=0?maxChars+'ch':'100%';
		this.content.style.minWidth=chars>=0?chars+'ch':shrinks?'0':'';
		const justify=this.getProperty<string>('justify')??'left';
		this.content.style.textAlign=justify==='fill'?'justify':justify;
		this.content.style.userSelect=this.getProperty('selectable')?'text':'';
		this.content.style.cursor=this.getProperty('selectable')?'text':'';
		this.content.style.overflowWrap=wrap?'break-word':'';

		this.content.style.transform = this.getProperty<number>('angle') ? 'rotate(' + -this.getProperty<number>('angle') + 'deg)' : '';
		const align = (value: number) => value <= 0 ? 'flex-start' : value >= 1 ? 'flex-end' : 'center';
		this.element.style.justifyContent = align(this.getProperty<number>('xalign'));
		this.element.style.alignItems = align(this.getProperty<number>('yalign'));
		this.integerAlignment.set(this.content,this.getProperty<number>('xalign')===0.5,this.getProperty<number>('yalign')===0.5);
		const markup=shown.markup;
		if(!this.content.querySelector('a')&&!this.getProperty('selectable')&&!this.getProperty('angle')&&chars<0&&maxChars<0){
			const modes:Record<string,number>={none:0,start:1,middle:2,end:3};
			paintPangoText(this.content,{description:font,markup,markupText:markup?shown.text:undefined,singleParagraph:!wrap&&!this.content.textContent?.includes('\n'),ellipsize:modes[ellipsize]??0,
				inkOverhang:true,naturalWidth:!wrap&&ellipsize==='none',naturalHeight:!wrap&&ellipsize==='none',xalign:this.getProperty<number>('xalign'),yalign:this.getProperty<number>('yalign')});
		}
	}
	private updateEmptyAllocation():void{
		const empty=!this.content.textContent;this.element.toggleAttribute('data-vgtk-empty-label',empty);
		const h=this.getProperty<number>('height-request');this.element.style.minHeight=empty?`max(1lh, ${Math.max(0,h)}px)`:(h>=0?h+'px':'');
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if(name==='height-request')this.updateEmptyAllocation();
		if(name==='mnemonic-widget')this.watchMnemonicWidget();
		if((name==='sensitive'||name==='mnemonic-widget')&&this.getProperty('use-underline'))this.render();
		if (['label', 'use-markup', 'use-underline', 'attributes', 'wrap', 'ellipsize', 'xalign', 'yalign', 'angle','font-description','max-width-chars','width-chars','justify','selectable'].includes(name)) this.render();
	}
	override dispose():void{
		if(this.settingsSignal!==undefined)GtkSettings.getDefault().disconnect(this.settingsSignal);
		this.settingsSignal=undefined;
		if(this.mnemonicTarget){this.mnemonicTarget.widget.disconnect(this.mnemonicTarget.sensitive);this.mnemonicTarget.widget.disconnect(this.mnemonicTarget.destroy);this.mnemonicTarget=undefined;}
		registerMnemonicLabel(this,GDK_KEY_VoidSymbol);
		this.integerAlignment.dispose();super.dispose();
	}
	// gtk_label_set_text and gtk_label_set_markup clear use-underline.
	setText(text: string): void {
		this.freezeNotify();
		this.setProperty('use-markup', false);
		this.setProperty('use-underline', false);
		this.setProperty('label', text);
		this.thawNotify();
	}
	setMarkup(markup: string): void {
		this.freezeNotify();
		this.setProperty('use-markup', true);
		this.setProperty('use-underline', false);
		this.setProperty('label', markup);
		this.thawNotify();
	}
	setTextWithMnemonic(text:string):void{
		this.freezeNotify();
		this.setProperty('use-markup',false);
		this.setProperty('use-underline',true);
		this.setProperty('label',text);
		this.thawNotify();
	}
	setMarkupWithMnemonic(markup:string):void{
		this.freezeNotify();
		this.setProperty('use-markup',true);
		this.setProperty('use-underline',true);
		this.setProperty('label',markup);
		this.thawNotify();
	}
	setLabel(label:string):void{this.setProperty('label',label);}
	getLabel():string{return this.getProperty<string>('label')??'';}
	// gtk_label_get_text: the displayed text, without markup or underlines.
	getText():string{return this.content.textContent??'';}
	setUseUnderline(value:boolean):void{this.setProperty('use-underline',Boolean(value));}
	getUseUnderline():boolean{return Boolean(this.getProperty('use-underline'));}
	// GTK relayouts even when a caller mutates and reapplies the same list.
	setAttributes(attrs:PangoAttrList|null):void{
		if(this.getAttributes()===attrs){this.render();return;}
		this.setProperty('attributes',attrs);
	}
	getAttributes():PangoAttrList|null{return this.getProperty<PangoAttrList|null>('attributes')??null;}
	setMnemonicWidget(widget?:GtkWidget):void{this.setProperty('mnemonic-widget',widget);}
	getMnemonicWidget():GtkWidget|undefined{return this.getProperty<GtkWidget|undefined>('mnemonic-widget');}
	getMnemonicKeyval():number{return this.getProperty<number>('mnemonic-keyval');}
	// mnemonics_visible_apply, driven by the toplevel or menu that owns the label.
	applyMnemonicsVisible(visible:boolean):void{
		if(this.mnemonicsVisible===visible)return;
		const before=this.showMnemonics();
		this.mnemonicsVisible=visible;
		if(this.getProperty('use-underline')&&before!==this.showMnemonics())this.render();
	}
	// gtk_label_mnemonic_activate
	mnemonicActivate(groupCycling:boolean):boolean{
		const target=this.getMnemonicWidget();
		if(target)return widgetMnemonicActivate(target,groupCycling);
		let parent=this.parent;
		if(isNotebook(parent))return false;
		while(parent){
			if(widgetCanFocus(parent)||!groupCycling&&widgetHasActivate(parent)||isNotebook(parent.parent)||isMenuItem(parent))
				return widgetMnemonicActivate(parent,groupCycling);
			parent=parent.parent;
		}
		// "Couldn't find a target for a mnemonic activation."
		return false;
	}
}
