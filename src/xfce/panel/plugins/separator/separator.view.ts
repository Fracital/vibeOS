// xfce4-panel e801d6e2, plugins/separator/separator.c, GTK gtkrender.c.
import { GtkDrawingArea, type Allocation } from '../../../../vgtk/index.ts';
import { SeparatorPlugin } from './separator.ts';

export class SeparatorView extends GtkDrawingArea {
	private readonly themeChanged = () => this.queueDraw();
	constructor(readonly model: SeparatorPlugin, readonly horizontal: boolean, private readonly size: number) {
		super({ visible: true });
		this.addCssClass('separator');
		const request = model.sizeChanged(size, horizontal);
		this.setSizeRequest(request.width, request.height);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed', this.themeChanged);
		this.connect('draw', (_, ctx: CanvasRenderingContext2D, width: number, height: number) => {
			ctx.clearRect(0, 0, width, height);
			ctx.fillStyle = getComputedStyle(this.element).color;
			for (const mark of this.model.draw(width, height, this.horizontal)) {
				ctx.globalAlpha = mark.alpha ?? 0.5;
				if (mark.round) {
					ctx.beginPath();
					ctx.arc(mark.x + mark.width / 2, mark.y + mark.height / 2, mark.width / 2, 0, 2 * 3.14);
					ctx.fill();
				} else ctx.fillRect(mark.x, mark.y, mark.width, mark.height);
			}
			ctx.globalAlpha = 1;
		});
	}
	// GtkDrawingArea backing pixels must not become the widget requisition.
	override getPreferredWidth() { const width = this.model.sizeChanged(this.size, this.horizontal).width; return { minimum: width, natural: width }; }
	override getPreferredHeight() { const height = this.model.sizeChanged(this.size, this.horizontal).height; return { minimum: height, natural: height }; }
	private lastAllocatedW = -1;
	private lastAllocatedH = -1;
	override sizeAllocate(rect: Allocation): void {
		super.sizeAllocate(rect);
		if (rect.width === this.lastAllocatedW && rect.height === this.lastAllocatedH) return;
		this.lastAllocatedW = rect.width;
		this.lastAllocatedH = rect.height;
		this.queueDraw();
	}
	override dispose(): void {
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed', this.themeChanged);
		super.dispose();
	}
}
