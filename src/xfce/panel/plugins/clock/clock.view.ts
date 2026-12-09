// xfce4-panel e801d6e2, plugins/clock/clock.c and clock-digital.c.
// GPL-2.0-or-later. The clock toggle button, its label and drawing
// children, the calendar window and the "Time settings" menu item.
import { GtkToggleButton, GtkBox, GtkLabel, GtkWindow, GtkCalendar, GtkMenuItem, type GtkWidget } from '../../../../vgtk/index.ts';
import { AnalogView, SegmentedClockView, graphicSize } from './clock-graphic.view.ts';
import { ClockMode, type ClockState } from './clock.ts';

// xfce_panel_plugin_popup_window of the clock's XfcePanelPlugin
// (vgtk-panel/xfce-panel-plugin.ts), which places the window, hides it on
// Escape and outside presses and blocks the panel autohide while it is shown
export interface ClockPopupHost {
	popupWindow(window: GtkWindow, widget: GtkWidget | null): void;
}

// the tooltip markup clock_plugin_tooltip sets; gtk_tooltip_set_markup
// shows nothing for markup Pango rejects, so that is no tooltip
export function tooltipMarkup(markup: string | null): string | null {
	if (!markup) return null;
	const parsed = new DOMParser().parseFromString('<markup>' + markup + '</markup>', 'application/xml');
	return parsed.querySelector('parsererror') ? null : markup;
}

export class ClockView extends GtkToggleButton {
	private readonly box = new GtkBox({ visible: true, orientation: 'vertical', homogeneous: true, valign: 'center' });
	private labels: GtkLabel[] = [];
	private graphic?: AnalogView|SegmentedClockView;
	private graphicMode?:ClockMode;
	private state?: ClockState;
	private programmatic = false;
	calendarWindow?: GtkWindow;
	calendar?: GtkCalendar;
	constructor(private readonly angle: number, private readonly changed: () => void,private readonly size=24,private readonly horizontal=true,
		private readonly send: (event: string, value?: boolean | string | number) => void = () => {}, private readonly host?: ClockPopupHost) {
		super({ visible: true, relief: 'none', name: 'clock-button' });
		this.addCssClass('panel-convenience-button');
		this.addCssClass('panel-clock-button');
		this.add(this.box);
		this.element.setAttribute('aria-label','Clock');
		// all events are handled on the button, or GtkToggleButton's default
		// handlers block them (clock_plugin_init)
		this.connect('button-press-event', (_, event: PointerEvent) => this.buttonPressEvent(event.button + 1, event.detail > 1 ? '2press' : 'press'));
		this.connect('enter-notify-event', () => this.enterNotifyEvent());
		this.connect('leave-notify-event', () => this.leaveNotifyEvent());
	}

	// only clock_plugin_popup_calendar and the calendar hide handler move
	// the toggle state; a pointer click never reaches GtkToggleButton
	protected override toggle(): void {
		if (this.programmatic) super.toggle();
	}

	private setActiveProgrammatic(active: boolean): void {
		this.programmatic = true;
		try {
			this.setActive(active);
		} finally {
			this.programmatic = false;
		}
	}

	// clock_plugin_enter_notify_event and leave_notify_event run the tooltip
	// timeout in the worker
	private enterNotifyEvent(): boolean {
		this.send('enter');
		return false;
	}

	private leaveNotifyEvent(): boolean {
		this.send('leave');
		return false;
	}

	// clock_plugin_button_press_event: the calendar opens locally, a
	// command runs in the worker
	buttonPressEvent(button: number, type: 'press' | '2press'): boolean {
		if (button === 1 || button === 2) {
			const command = this.state?.command ?? '';
			if (type === 'press' && !command) {
				// toggle calendar window visibility
				if (!this.calendarWindow || !this.calendarWindow.getProperty('visible')) this.popupCalendar();
				// reached when the grab failed to catch the press
				else this.calendarWindow.hide();
				return true;
			}
			if (type === 'press' && command) {
				this.send('button-press', button);
				return true;
			}
			return true;
		}
		// the plugin's own handler opens the menu from contextmenu
		return false;
	}

	// the item clock_plugin_init inserts into the plugin menu
	menuItems(): GtkMenuItem[] {
		const item = new GtkMenuItem({ label: 'Time settings', visible: true, sensitive: this.state?.timeConfig.sensitive ?? false });
		item.setProperty('tooltip-text', this.state?.timeConfig.tooltip ?? '');
		item.connect('activate', () => this.send('time-settings'));
		return [item];
	}

	// clock_plugin_calendar_hide
	private calendarHide(): void {
		this.setActiveProgrammatic(false);
	}

	// clock_plugin_calendar_show
	private calendarShow(): void {
		const date = this.state?.calendar;
		if (!date || !this.calendar) return;
		this.calendar.selectMonth(date.month - 1, date.year);
		this.calendar.selectDay(date.day);
	}

	// clock_plugin_popup_calendar
	popupCalendar(): void {
		if (!this.calendarWindow) {
			// gtk_window_new (GTK_WINDOW_TOPLEVEL); popup_window sets the hints
			const window = new GtkWindow({ visible: false });
			window.addCssClass('background');
			this.calendarWindow = window;
			window.connect('show', () => this.calendarShow());
			window.connect('hide', () => this.calendarHide());
			this.calendar = new GtkCalendar({ visible: true });
			this.setCalendarOptions();
			window.add(this.calendar);
		}
		this.setActiveProgrammatic(true);
		this.host?.popupWindow(this.calendarWindow, null);
	}

	// clock_plugin_set_calendar_options
	private setCalendarOptions(): void {
		if (!this.calendar) return;
		this.calendar.freezeNotify();
		this.calendar.setProperty('show-heading', true);
		this.calendar.setProperty('show-day-names', true);
		this.calendar.setProperty('show-week-numbers', this.state?.calendar.showWeekNumbers ?? true);
		this.calendar.thawNotify();
	}

	update(state: ClockState): void {
		const previous = this.state;
		this.state = state;
		let layoutChanged = !previous;
		// clock_plugin_set_property: a non-empty command disables toggling
		if (state.command && previous?.command !== state.command) this.calendarWindow?.hide();
		if (previous?.calendar.showWeekNumbers !== state.calendar.showWeekNumbers) this.setCalendarOptions();
		if(state.graphic){
			if (this.labels.length) {
				for(const label of this.labels)label.destroy();this.labels=[];
				layoutChanged = true;
			}
			if(this.graphicMode!==state.mode||!this.graphic){
				this.graphic?.destroy();this.graphicMode=state.mode;
				this.graphic=state.mode===ClockMode.Analog?new AnalogView():new SegmentedClockView(state.mode);
				this.box.packStart(this.graphic,true,true);
				layoutChanged = true;
			}
			const size=graphicSize(state.mode,state.graphic,this.size,this.horizontal);
			this.graphic.setSizeRequest(size.width,size.height);this.graphic.update(state.graphic);
		}else if(this.graphic){this.graphic.destroy();this.graphic=undefined;this.graphicMode=undefined;layoutChanged = true;}
		if (this.labels.length !== state.labels.length) {
			for (const label of this.labels) label.destroy();
			this.labels = state.labels.map(() => {
				const label = new GtkLabel({ visible: true, angle: this.angle, xalign: 0.5, yalign: 0.5, justify: 'center' });
				this.box.packStart(label, false, false);
				return label;
			});
			layoutChanged = true;
			// The digital clock GtkBox is centered inside its button. GTK divides
			// the constrained content height between homogeneous rows, even when
			// their labels retain a larger natural height. Do not let CSS auto
			// minimum grid tracks push the second row below the button.
			this.box.element.style.maxHeight = state.labels.length > 1 ? '100%' : '';
			this.box.element.style.gridAutoRows = state.labels.length > 1 ? 'minmax(0,1fr)' : '1fr';
		}
		state.labels.forEach((item, index) => {
			const label = this.labels[index];
			const prevItem = previous?.labels[index];
			// clock-digital.c installs the Pango font description before
			// laying out the text. Direct CSS writes do not reach the
			// GtkLabel rasterizer's Pango description or its requisition.
			if (!prevItem || prevItem.font !== item.font) {
				label.setProperty('font-description',item.font??'');
				label.element.style.fontVariantNumeric='tabular-nums';
				layoutChanged = true;
			}
			if (item.text !== null && (!prevItem || prevItem.text !== item.text || prevItem.markup !== item.markup)) {
				if (item.markup) label.setMarkup(item.text);
				else label.setText(item.text);
				layoutChanged = true;
			}
		});
		// gtk_widget_set_tooltip_markup on the plugin; skip DOMParser when unchanged
		if (!previous || previous.tooltip !== state.tooltip) {
			this.setTooltipMarkup(tooltipMarkup(state.tooltip));
		}
		if (layoutChanged) this.changed();
	}

	// clock_plugin_free_data destroys the calendar window; gtk_widget_destroy
	// hides a shown toplevel first, which runs popup_window_hide
	override destroy(): void {
		this.calendarWindow?.hide();
		this.calendarWindow?.destroy();
		this.calendarWindow = undefined;
		super.destroy();
	}
}
