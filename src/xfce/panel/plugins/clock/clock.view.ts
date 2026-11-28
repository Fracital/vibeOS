// xfce4-panel e801d6e2, plugins/clock/clock.c, clock-digital.c and the
// popup window half of libxfce4panel/xfce-panel-plugin.c.
// GPL-2.0-or-later. The clock toggle button, its label and drawing
// children, the calendar window and the "Time settings" menu item.
import { GtkToggleButton, GtkBox, GtkLabel, GtkWindow, GtkCalendar, GtkMenuItem } from '../../../../vgtk/index.ts';
import { AnalogView, SegmentedClockView, graphicSize } from './clock-graphic.view.ts';
import { ClockMode, type ClockState } from './clock.ts';
import { arrowType, positionWidget, type ClockPopupHost } from './clock-popup.ts';

// the text of a tooltip markup; gtk_tooltip_set_markup shows nothing for
// markup Pango rejects
export function tooltipText(markup: string | null): string {
	if (!markup) return '';
	const parsed = new DOMParser().parseFromString('<markup>' + markup + '</markup>', 'application/xml');
	if (parsed.querySelector('parsererror')) return '';
	return parsed.documentElement.textContent ?? '';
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
	private popup?: { unmount: () => void; abort: AbortController };
	constructor(private readonly angle: number, private readonly changed: () => void,private readonly size=24,private readonly horizontal=true,
		private readonly send: (event: string, value?: boolean | string | number) => void = () => {}, private readonly host?: ClockPopupHost) {
		super({ visible: true, relief: 'none', name: 'clock-button' });
		this.addCssClass('panel-convenience-button');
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
			const window = new GtkWindow({ decorated: false, resizable: false, 'keep-above': true, visible: false });
			this.calendarWindow = window;
			window.connect('show', () => this.calendarShow());
			window.connect('hide', () => this.calendarHide());
			this.calendar = new GtkCalendar({ visible: true });
			this.setCalendarOptions();
			window.add(this.calendar);
		}
		this.setActiveProgrammatic(true);
		this.popupWindow(this.calendarWindow);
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

	// xfce_panel_plugin_popup_window: shown at the plugin, hidden by a
	// press outside it or Escape, with the panel kept from autohiding
	private popupWindow(window: GtkWindow): void {
		if (window.getProperty('visible') || !this.host) return;
		const abort = new AbortController();
		const unmount = this.host.mount(window.element);
		this.popup = { unmount, abort };
		this.host.blockAutohide(true);
		const doc = this.element.ownerDocument;
		const hidden = () => {
			window.disconnect(hideId);
			abort.abort();
			unmount();
			this.popup = undefined;
			this.host?.blockAutohide(false);
		};
		const hideId = window.connect('hide', hidden);
		doc.addEventListener('pointerdown', event => {
			if (window.element.contains(event.target as Node | null)) return;
			// the seat grab consumes this press and its release
			event.preventDefault();
			event.stopPropagation();
			const swallow = (next: Event) => { next.preventDefault(); next.stopPropagation(); };
			doc.addEventListener('click', swallow, { capture: true, once: true });
			setTimeout(() => doc.removeEventListener('click', swallow, true), 0);
			window.hide();
		}, { capture: true, signal: abort.signal });
		doc.addEventListener('keydown', event => {
			if (event.key !== 'Escape') return;
			event.preventDefault();
			event.stopPropagation();
			window.hide();
		}, { capture: true, signal: abort.signal });
		window.element.style.position = 'fixed';
		this.reposition(window);
		window.show();
		window.element.tabIndex = -1;
		window.element.focus({ preventScroll: true });
		// xfce_panel_plugin_popup_window_reposition again once laid out
		requestAnimationFrame(() => { if (window.getProperty('visible')) this.reposition(window); });
	}

	private reposition(window: GtkWindow): void {
		if (!this.host) return;
		const rect = this.element.getBoundingClientRect();
		const alloc = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
		const box = window.element.getBoundingClientRect();
		const monitor = this.host.monitor();
		const arrow = arrowType(this.host.snapPosition(), this.host.horizontal(), alloc, monitor);
		const { x, y } = positionWidget(arrow, alloc, { width: box.width, height: box.height }, monitor);
		window.element.style.left = x + 'px';
		window.element.style.top = y + 'px';
	}

	update(state: ClockState): void {
		const previous = this.state;
		this.state = state;
		// clock_plugin_set_property: a non-empty command disables toggling
		if (state.command && previous?.command !== state.command) this.calendarWindow?.hide();
		if (previous?.calendar.showWeekNumbers !== state.calendar.showWeekNumbers) this.setCalendarOptions();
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
		this.setProperty('tooltip-text', tooltipText(state.tooltip));
		this.changed();
	}

	// clock_plugin_free_data destroys the calendar window
	override destroy(): void {
		if (this.popup) {
			this.popup.abort.abort();
			this.popup.unmount();
			this.popup = undefined;
			this.host?.blockAutohide(false);
		}
		this.calendarWindow?.destroy();
		this.calendarWindow = undefined;
		super.destroy();
	}
}
