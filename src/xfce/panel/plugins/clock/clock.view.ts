// xfce4-panel e801d6e2, plugins/clock/clock.c, clock-digital.c.
// Real GTK label/box/toggle widget tree. Calendar requires GtkCalendar.
import { GtkToggleButton, GtkBox, GtkLabel } from '../../../../vgtk/index.ts';
import { AnalogView, SegmentedClockView, graphicSize } from './clock-graphic.view.ts';
import { ClockMode, type ClockState } from './clock.ts';

export class ClockView extends GtkToggleButton {
	private readonly box = new GtkBox({ visible: true, orientation: 'vertical', homogeneous: true, valign: 'center' });
	private labels: GtkLabel[] = [];
	private graphic?: AnalogView|SegmentedClockView;
	private graphicMode?:ClockMode;
	constructor(private readonly angle: number, private readonly changed: () => void,private readonly size=24,private readonly horizontal=true) {
		super({ visible: true, relief: 'none', name: 'clock-button' });
		this.addCssClass('panel-convenience-button');
		this.add(this.box);
		this.element.setAttribute('aria-label','Clock');
	}

	update(state: ClockState): void {
		if(state.graphic){
			for(const label of this.labels)label.destroy();this.labels=[];
			if(this.graphicMode!==state.mode||!this.graphic){
				this.graphic?.destroy();this.graphicMode=state.mode;
				this.graphic=state.mode===ClockMode.Analog?new AnalogView():new SegmentedClockView(state.mode);
				this.box.packStart(this.graphic,true,true);
			}
			const size=graphicSize(state.mode,state.graphic,this.size,this.horizontal);
			this.graphic.setSizeRequest(size.width,size.height);this.graphic.update(state.graphic);
		}else if(this.graphic){this.graphic.destroy();this.graphic=undefined;this.graphicMode=undefined;}
		if (this.labels.length !== state.labels.length) {
			for (const label of this.labels) label.destroy();
			this.labels = state.labels.map(() => {
				const label = new GtkLabel({ visible: true, angle: this.angle, xalign: 0.5, yalign: 0.5, justify: 'center' });
				this.box.packStart(label, false, false);
				return label;
			});
		}
		// The digital clock GtkBox is centered inside its button. GTK divides
		// the constrained content height between homogeneous rows, even when
		// their labels retain a larger natural height. Do not let CSS auto
		// minimum grid tracks push the second row below the button.
		this.box.element.style.maxHeight = state.labels.length > 1 ? '100%' : '';
		this.box.element.style.gridAutoRows = state.labels.length > 1 ? 'minmax(0,1fr)' : '1fr';
		state.labels.forEach((item, index) => {
			const label = this.labels[index];
			// clock-digital.c installs the Pango font description before
			// laying out the text. Direct CSS writes do not reach the
			// GtkLabel rasterizer's Pango description or its requisition.
			label.setProperty('font-description',item.font??'');
			if (item.text !== null) {
				if (item.markup) label.setMarkup(item.text);
				else label.setText(item.text);
			}
		});
		this.setProperty('tooltip-text', state.tooltip ?? '');
		this.changed();
	}
}
