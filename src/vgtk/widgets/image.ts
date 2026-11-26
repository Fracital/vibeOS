// GTK gtk/gtkimage.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Icon lookup is done in the shell Worker; the view receives a resolved URL.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';
export class GtkImage extends GtkWidget {
	readonly image: HTMLImageElement;
	constructor(properties: WidgetProperties = {}) {
		super({ 'icon-name': '', 'pixel-size': -1, src: '', ...properties }, 'image', 'img');
		this.image = this.element as HTMLImageElement;
		this.image.alt = '';
		this.image.draggable = false;
		this.image.style.objectFit='contain';
		this.image.style.alignSelf='center';
		this.image.style.flexShrink='0';
		this.update();
	}
	private update(): void {
		const size = this.getProperty<number>('pixel-size');
		const source = this.getProperty<string>('src');
		if (source) this.image.src = source;
		else this.image.removeAttribute('src');
		this.image.style.width = size > 0 ? size + 'px' : '';
		this.image.style.height = size > 0 ? size + 'px' : '';
		this.image.style.objectFit = size > 0 ? 'contain' : 'scale-down';
		this.image.dataset.iconName = this.getProperty<string>('icon-name');
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['icon-name', 'pixel-size', 'src'].includes(name)) this.update();
	}
	setFromIconName(name: string, size?: number): void {
		this.freezeNotify();
		this.setProperty('icon-name', name);
		if (size !== undefined) this.setProperty('pixel-size', size);
		this.thawNotify();
	}
	setFromFile(url: string): void { this.setProperty('src', url); }
}
