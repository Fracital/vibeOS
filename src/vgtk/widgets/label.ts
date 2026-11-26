// GTK gtk/gtklabel.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Plain labels use guest Pango; interactive markup remains parsed DOM text.
import { GtkWidget } from './widget';
import {IntegerAlignment} from './integerAlignment';
import type { WidgetProperties } from './widget';
import {paintPangoText,clearPangoText} from '../theme/paintText';
import {fontDescriptionStyle} from '../theme/fontDescription';
import {installRoundedLabelPaint} from '../theme/roundedLabelPaint';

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
			try { link = ['http:', 'https:', 'mailto:', 'ftp:'].includes(new URL(href).protocol); } catch {}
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

export class GtkLabel extends GtkWidget {
	private readonly content: HTMLSpanElement;
	private readonly integerAlignment:IntegerAlignment;

	constructor(properties: WidgetProperties = {}) {
		super({ label: '', 'use-markup': false, wrap: false, ellipsize: 'none', xalign: 0.5, yalign: 0.5, angle: 0, ...properties }, 'label', 'span');
		this.element.style.display = 'inline-flex';
		if (this.getProperty<number>('width-request') < 0) this.element.style.minWidth = '0';
		this.content = document.createElement('span');
		installRoundedLabelPaint(this.element.ownerDocument);
		this.element.append(this.content);
		this.integerAlignment=new IntegerAlignment(this.element);
		this.render();
	}
	private render(): void {
		clearPangoText(this.content);
		const text = this.getProperty<string>('label') ?? '';
		const font=this.getProperty<string>('font-description');
		Object.assign(this.element.style,font?fontDescriptionStyle(font):{fontFamily:'',fontSize:'',fontWeight:'',fontStyle:'',fontStretch:'',lineHeight:''});
		if (this.getProperty<boolean>('use-markup')) this.content.replaceChildren(pangoMarkup(text, this.element.ownerDocument, href => { this.emit('activate-link', href); }));
		else this.content.textContent = text;
		this.updateEmptyAllocation();
		const wrap = this.getProperty<boolean>('wrap');
		const ellipsize = this.getProperty<string>('ellipsize');
		this.content.style.whiteSpace = wrap ? 'pre-wrap' : 'pre';
		this.content.style.overflow = ellipsize === 'none' ? '' : 'hidden';
		this.content.style.textOverflow = ellipsize === 'none' ? '' : 'ellipsis';
		this.content.style.minWidth = '0';
		const maxChars=this.getProperty<number>('max-width-chars')??-1;
		const chars=this.getProperty<number>('width-chars')??-1;
		this.content.style.maxWidth=maxChars>=0?maxChars+'ch':'';
		this.content.style.minWidth=chars>=0?chars+'ch':'0';
		const justify=this.getProperty<string>('justify')??'left';
		this.content.style.textAlign=justify==='fill'?'justify':justify;
		this.content.style.userSelect=this.getProperty('selectable')?'text':'';
		this.content.style.overflowWrap=wrap?'break-word':'';

		this.content.style.transform = this.getProperty<number>('angle') ? 'rotate(' + -this.getProperty<number>('angle') + 'deg)' : '';
		const align = (value: number) => value <= 0 ? 'flex-start' : value >= 1 ? 'flex-end' : 'center';
		this.element.style.justifyContent = align(this.getProperty<number>('xalign'));
		this.element.style.alignItems = align(this.getProperty<number>('yalign'));
		this.integerAlignment.set(this.content,this.getProperty<number>('xalign')===0.5,this.getProperty<number>('yalign')===0.5);
		const markup=this.getProperty<boolean>('use-markup');
		if(!this.content.querySelector('a')&&!this.getProperty('selectable')&&!this.getProperty('angle')&&chars<0&&maxChars<0){
			const modes:Record<string,number>={none:0,start:1,middle:2,end:3};
			paintPangoText(this.content,{description:font,markup,markupText:markup?text:undefined,singleParagraph:!wrap&&!this.content.textContent?.includes('\n'),ellipsize:modes[ellipsize]??0,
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
		if (['label', 'use-markup', 'wrap', 'ellipsize', 'xalign', 'yalign', 'angle','font-description','max-width-chars','width-chars','justify','selectable'].includes(name)) this.render();
	}
	override dispose():void{this.integerAlignment.dispose();super.dispose();}
	setText(text: string): void {
		this.freezeNotify();
		this.setProperty('use-markup', false);
		this.setProperty('label', text);
		this.thawNotify();
	}
	setMarkup(markup: string): void {
		this.freezeNotify();
		this.setProperty('use-markup', true);
		this.setProperty('label', markup);
		this.thawNotify();
	}
}
