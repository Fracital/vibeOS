// xfce4-panel e801d6e2, libxfce4panel/xfce-arrow-button.c.
// Copyright (C) 2006-2010 Nick Schermer <nick@xfce.org>.
// LGPL-2.1-or-later. XfceArrowButton on vgtk GtkToggleButton. The arrow is a
// themed g-arrow node placed with the geometry of xfce_arrow_button_draw;
// gtk_render_arrow pixels are not verified against the wasm panel.
// gtk_widget_get_ancestor (button, XFCE_TYPE_PANEL_PLUGIN) has no vgtk
// equivalent, so the owning plugin is passed in.
import { GtkToggleButton, type WidgetProperties } from '../../../vgtk/index.ts';
import { GtkArrowType } from './libxfce4panel-enums.ts';
import { ARROW_WIDTH, ArrowButtonBlink, arrowButtonArrow, arrowButtonPreferredHeight, arrowButtonPreferredWidth, type Border } from './xfce-arrow-button.ts';

const arrowClass: Record<GtkArrowType, string> = {
	[GtkArrowType.Up]: 'up', [GtkArrowType.Down]: 'down', [GtkArrowType.Left]: 'left', [GtkArrowType.Right]: 'right', [GtkArrowType.None]: 'none',
};

function cssBorder(style: CSSStyleDeclaration, kind: 'padding' | 'border'): Border {
	const value = (side: string) => parseFloat(style.getPropertyValue(kind === 'padding' ? 'padding-' + side : 'border-' + side + '-width')) || 0;
	return { top: value('top'), right: value('right'), bottom: value('bottom'), left: value('left') };
}

export class XfceArrowButton extends GtkToggleButton {
	private readonly arrow: HTMLElement;
	private readonly blink: ArrowButtonBlink;
	private readonly resize: ResizeObserver;

	// xfce_arrow_button_new and xfce_arrow_button_init
	constructor(arrowType: GtkArrowType = GtkArrowType.Up, plugin?: { blockAutohide(blocked: boolean): void }, properties: WidgetProperties = {}) {
		super({ ...properties, 'arrow-type': GtkArrowType.Up });
		this.blink = new ArrowButtonBlink({
			hasClass: name => this.element.classList.contains(name),
			addClass: name => this.addCssClass(name),
			removeClass: name => this.removeCssClass(name),
			getRelief: () => this.getProperty<string>('relief'),
			setRelief: relief => this.setProperty('relief', relief),
			plugin,
		});

		// set some widget properties: no window, no default, no focus
		this.element.tabIndex = -1;
		this.listen('mousedown', event => event.preventDefault());

		// themes like Adwaita set excessive padding; the panel CSS for
		// panel-arrow-button is ".xfce4-panel button { padding: 0; }"
		this.addCssClass('panel-arrow-button');

		this.arrow = this.element.ownerDocument.createElement('span');
		this.arrow.className = 'g-arrow';
		Object.assign(this.arrow.style, { position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box' });
		this.element.style.position = 'relative';
		this.element.append(this.arrow);
		this.resize = new ResizeObserver(() => this.draw());
		this.resize.observe(this.element);
		this.setArrowType(arrowType);
	}

	private styleBorders(): { padding: Border; border: Border } {
		const style = getComputedStyle(this.element);
		return { padding: cssBorder(style, 'padding'), border: cssBorder(style, 'border') };
	}

	private childVisible(): boolean {
		const child = this.getChild();
		return child !== undefined && child.getProperty<boolean>('visible');
	}

	// xfce_arrow_button_draw: place the arrow after the button draws itself
	private draw(): void {
		const arrowType = this.getArrowType();
		const { padding, border } = this.styleBorders();
		const rect = this.element.getBoundingClientRect();
		const geometry = arrowButtonArrow(arrowType, { width: rect.width, height: rect.height }, padding, border, this.childVisible());
		this.arrow.className = 'g-arrow ' + arrowClass[arrowType];
		if (!geometry) {
			this.arrow.style.display = 'none';
			return;
		}
		Object.assign(this.arrow.style, {
			display: 'block', left: geometry.x + 'px', top: geometry.y + 'px',
			width: geometry.width + 'px', height: geometry.width + 'px',
			transform: 'rotate(' + geometry.angle + 'rad)', minWidth: '0', minHeight: '0',
		});

		// xfce_arrow_button_size_allocate: the child gives up ARROW_WIDTH
		// at the start of the arrow axis
		const child = this.getChild();
		if (child) {
			const vertical = arrowType === GtkArrowType.Left || arrowType === GtkArrowType.Right;
			child.element.style.marginLeft = !vertical && arrowType !== GtkArrowType.None && this.childVisible() ? ARROW_WIDTH + 'px' : '';
			child.element.style.marginTop = vertical && this.childVisible() ? ARROW_WIDTH + 'px' : '';
		}
	}

	// xfce_arrow_button_get_preferred_width
	override getPreferredWidth(): { minimum: number; natural: number } {
		const { padding, border } = this.styleBorders();
		const child = this.childVisible() ? super.getPreferredWidth() : undefined;
		return arrowButtonPreferredWidth(this.getArrowType(), child, padding, border);
	}

	// xfce_arrow_button_get_preferred_height
	override getPreferredHeight(): { minimum: number; natural: number } {
		const { padding, border } = this.styleBorders();
		const child = this.childVisible() ? super.getPreferredHeight() : undefined;
		return arrowButtonPreferredHeight(this.getArrowType(), child, padding, border);
	}

	// xfce_arrow_button_set_property / get_property: arrow-type
	override setProperty(name: string, value: unknown): void {
		if (name === 'arrow-type' && this.blink) this.setArrowType(Number(value));
		else super.setProperty(name, value);
	}

	// xfce_arrow_button_get_arrow_type
	getArrowType(): GtkArrowType {
		return super.getProperty<GtkArrowType>('arrow-type');
	}

	// xfce_arrow_button_set_arrow_type
	setArrowType(arrowType: GtkArrowType): void {
		if (this.getArrowType() !== arrowType) {
			// store the new arrow type, emit the signal and notify
			this.freezeNotify();
			super.setProperty('arrow-type', arrowType);
			this.emit('arrow-type-changed', arrowType);
			this.thawNotify();

			// redraw the arrow button
			this.queueResize();
		}
		this.draw();
	}

	// xfce_arrow_button_get_blinking
	getBlinking(): boolean {
		return this.blink.getBlinking();
	}

	// xfce_arrow_button_set_blinking
	setBlinking(blinking: boolean): void {
		this.blink.setBlinking(blinking);
	}

	// xfce_arrow_button_dispose
	override dispose(): void {
		this.blink?.dispose();
		this.resize?.disconnect();
		super.dispose();
	}
}
