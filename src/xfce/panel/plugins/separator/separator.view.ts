// xfce4-panel e801d6e2, plugins/separator/separator.c.
import { GtkWidget, type Allocation } from '../../../../vgtk/index.ts';
import { SeparatorPlugin } from './separator.ts';

export class SeparatorView extends GtkWidget {
	constructor(readonly model: SeparatorPlugin, readonly horizontal: boolean, size: number) {
		super({ visible: true }, 'widget');
		this.addCssClass('separator');
		const request = model.sizeChanged(size, horizontal);
		this.setSizeRequest(request.width, request.height);
	}
	override sizeAllocate(rect: Allocation): void {
		super.sizeAllocate(rect);
		this.element.replaceChildren();
		for (const mark of this.model.draw(rect.width, rect.height, this.horizontal)) {
			const node = document.createElement('span');
			Object.assign(node.style, {
				position: 'absolute', pointerEvents: 'none', background: 'currentColor',
				opacity: '0.5', borderRadius: mark.round ? '50%' : '0',
				left: mark.x + 'px', top: mark.y + 'px', width: mark.width + 'px', height: mark.height + 'px',
			});
			this.element.append(node);
		}
	}
}
