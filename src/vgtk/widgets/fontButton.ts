// GTK gtk/gtkfontbutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Font chooser is supplied by the guest service, not browser font enumeration.
import { GtkButton } from './button';
import type { WidgetProperties } from './widget';

export class GtkFontButton extends GtkButton {
	constructor(properties: WidgetProperties = {}) {
		super({'font-name':'Sans 12', title:'Pick a Font', 'use-font':false, 'use-size':false,
			'show-style':true, 'show-size':true, ...properties});
		this.element.classList.add('g-fontbutton');
		this.connect('clicked', () => this.emit('choose-font', this.getFontName()));
		this.updateFont();
	}
	private updateFont(): void {
		const font = this.getFontName();
		const match = /^(.*?)(?:\s+(\d+(?:\.\d+)?))?$/.exec(font);
		const face = match?.[1] ?? font;
		const size = match?.[2] ?? '';
		const family = face.replace(/\s+(?:Regular|Normal|Bold|Italic|Oblique|Medium|Light|Semi-Bold|Semibold)(?:\s+(?:Bold|Italic|Oblique))?$/i,'');
		this.setLabel((this.getProperty('show-style') ? face : family) + (this.getProperty('show-size') && size ? ' ' + size : ''));
		const child = this.getChild()?.element;
		if (child) {
			child.style.fontFamily = this.getProperty('use-font') ? family : '';
			child.style.fontWeight = this.getProperty('use-font') && /\bBold\b/i.test(face) ? 'bold' : '';
			child.style.fontStyle = this.getProperty('use-font') && /\b(Italic|Oblique)\b/i.test(face) ? 'italic' : '';
			child.style.fontSize = this.getProperty('use-size') && size ? size + 'pt' : '';
		}
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name,value);
		if (['font-name','use-font','use-size','show-style','show-size'].includes(name)) this.updateFont();
	}
	getFontName(): string { return this.getProperty('font-name'); }
	setFontName(name: string): boolean { if (!name.trim()) return false; this.setProperty('font-name',name); return true; }
	chooseFont(name: string): void { if (this.setFontName(name)) this.emit('font-set'); }
}
