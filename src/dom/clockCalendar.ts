// Interactive GtkCalendar popup for the xfce4-panel clock plugin
// (plugins/clock/clock.c). Clicking the panel clock or pressing Enter/Space
// toggles a month calendar with ISO week numbers, month/year navigation,
// today highlight, and a live local-time footer.
import './clockCalendar.css';

export interface CalendarCell {
	year: number;
	month: number;
	day: number;
	outside: boolean;
}

export interface CalendarWeekRow {
	weekNumber: number;
	days: CalendarCell[];
}

const MONTH_NAMES = [
	'January', 'February', 'March', 'April', 'May', 'June',
	'July', 'August', 'September', 'October', 'November', 'December',
] as const;

const WEEKDAY_LABELS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

export const isoWeekNumber = (year: number, month: number, day: number): number => {
	const target = new Date(Date.UTC(year, month, day));
	const dayNum = target.getUTCDay() || 7;
	target.setUTCDate(target.getUTCDate() + 4 - dayNum);
	const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
	return Math.ceil(((target.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
};

export const buildCalendarMonth = (year: number, month: number): CalendarWeekRow[] => {
	const firstWeekday = new Date(year, month, 1).getDay();
	const daysInMonth = new Date(year, month + 1, 0).getDate();
	const prevYear = month === 0 ? year - 1 : year;
	const prevMonth = month === 0 ? 11 : month - 1;
	const daysInPrev = new Date(prevYear, prevMonth + 1, 0).getDate();
	const nextYear = month === 11 ? year + 1 : year;
	const nextMonth = month === 11 ? 0 : month + 1;

	const cells: CalendarCell[] = [];
	for (let i = firstWeekday - 1; i >= 0; i--) {
		cells.push({ year: prevYear, month: prevMonth, day: daysInPrev - i, outside: true });
	}
	for (let d = 1; d <= daysInMonth; d++) {
		cells.push({ year, month, day: d, outside: false });
	}
	let trailing = 1;
	while (cells.length < 42) {
		cells.push({ year: nextYear, month: nextMonth, day: trailing++, outside: true });
	}

	const rows: CalendarWeekRow[] = [];
	for (let r = 0; r < 6; r++) {
		const days = cells.slice(r * 7, r * 7 + 7);
		// Use Thursday of the row (index 4) for ISO week numbering when rows start Sunday.
		const ref = days[4];
		rows.push({
			weekNumber: isoWeekNumber(ref.year, ref.month, ref.day),
			days,
		});
	}
	return rows;
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

export const attachClockCalendar = (clock: HTMLElement): (() => void) => {
	if (clock.dataset.calendarAttached === 'true') return () => {};
	clock.dataset.calendarAttached = 'true';
	clock.setAttribute('aria-haspopup', 'dialog');
	clock.setAttribute('aria-expanded', 'false');

	let popup: HTMLElement | null = null;
	let tickTimer = 0;
	let viewYear = new Date().getFullYear();
	let viewMonth = new Date().getMonth();
	let selected = { year: viewYear, month: viewMonth, day: new Date().getDate() };

	const place = (panel: HTMLElement): void => {
		const anchor = clock.getBoundingClientRect();
		const box = panel.getBoundingClientRect();
		const margin = 4;
		let left = anchor.right - box.width;
		left = Math.max(margin, Math.min(left, Math.max(margin, window.innerWidth - box.width - margin)));
		const fitsBelow = anchor.bottom + margin + box.height <= window.innerHeight - margin;
		let top = fitsBelow ? anchor.bottom + margin : anchor.top - box.height - margin;
		top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - box.height - margin)));
		panel.style.left = `${Math.round(left)}px`;
		panel.style.top = `${Math.round(top)}px`;
	};

	const close = (): void => {
		if (!popup) return;
		clearInterval(tickTimer);
		tickTimer = 0;
		popup.remove();
		popup = null;
		clock.setAttribute('aria-expanded', 'false');
		clock.classList.remove('vo-clock-open');
		document.removeEventListener('pointerdown', onOutsidePointer, true);
		window.removeEventListener('keydown', onKeydown, true);
		window.removeEventListener('resize', close);
		window.removeEventListener('blur', close);
		window.removeEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
	};

	const onOutsidePointer = (event: PointerEvent): void => {
		const target = event.target as Node | null;
		if (target && (popup?.contains(target) || clock.contains(target))) return;
		close();
	};

	const onKeydown = (event: KeyboardEvent): void => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			close();
			clock.focus({ preventScroll: true });
		}
	};

	const onGlobalDismiss = (event: Event): void => {
		const source = (event as CustomEvent<{ source?: unknown } | undefined>).detail?.source;
		if (source && source === popup) return;
		close();
	};

	const open = (): void => {
		const now = new Date();
		viewYear = now.getFullYear();
		viewMonth = now.getMonth();
		selected = { year: viewYear, month: viewMonth, day: now.getDate() };

		const el = create('div', 'vo-clock-calendar vgtk-theme');
		el.setAttribute('role', 'dialog');
		el.setAttribute('aria-label', 'Calendar');

		const header = create('div', 'vo-cal-header');
		const prevYearBtn = create('button', 'vo-cal-nav', '«');
		prevYearBtn.type = 'button';
		prevYearBtn.title = 'Previous year';
		prevYearBtn.setAttribute('aria-label', 'Previous year');
		const prevMonthBtn = create('button', 'vo-cal-nav', '‹');
		prevMonthBtn.type = 'button';
		prevMonthBtn.title = 'Previous month';
		prevMonthBtn.setAttribute('aria-label', 'Previous month');
		const heading = create('span', 'vo-cal-title');
		const nextMonthBtn = create('button', 'vo-cal-nav', '›');
		nextMonthBtn.type = 'button';
		nextMonthBtn.title = 'Next month';
		nextMonthBtn.setAttribute('aria-label', 'Next month');
		const nextYearBtn = create('button', 'vo-cal-nav', '»');
		nextYearBtn.type = 'button';
		nextYearBtn.title = 'Next year';
		nextYearBtn.setAttribute('aria-label', 'Next year');
		header.append(prevYearBtn, prevMonthBtn, heading, nextMonthBtn, nextYearBtn);

		const grid = create('div', 'vo-cal-grid');
		grid.setAttribute('role', 'grid');

		const footer = create('div', 'vo-cal-footer');
		const liveReadout = create('div', 'vo-cal-live');
		const liveTime = create('span', 'vo-cal-live-time');
		const liveDate = create('span', 'vo-cal-live-date');
		liveReadout.append(liveTime, liveDate);
		const todayBtn = create('button', 'vo-cal-today-btn', 'Today');
		todayBtn.type = 'button';
		footer.append(liveReadout, todayBtn);

		el.append(header, grid, footer);

		const updateLiveTime = (): void => {
			const current = new Date();
			liveTime.textContent = `${pad2(current.getHours())}:${pad2(current.getMinutes())}:${pad2(current.getSeconds())}`;
			liveDate.textContent = current.toLocaleDateString(undefined, {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				year: 'numeric',
			});
		};

		const renderGrid = (): void => {
			heading.textContent = `${MONTH_NAMES[viewMonth]} ${viewYear}`;
			const today = new Date();
			const todayY = today.getFullYear();
			const todayM = today.getMonth();
			const todayD = today.getDate();

			const nodes: HTMLElement[] = [];
			nodes.push(create('span', 'vo-cal-wk-head', 'Wk'));
			for (const wd of WEEKDAY_LABELS) nodes.push(create('span', 'vo-cal-weekday', wd));

			for (const row of buildCalendarMonth(viewYear, viewMonth)) {
				nodes.push(create('span', 'vo-cal-wk', String(row.weekNumber)));
				for (const cell of row.days) {
					const btn = create('button', 'vo-cal-day', String(cell.day));
					btn.type = 'button';
					if (cell.outside) btn.classList.add('vo-cal-outside');
					if (cell.year === todayY && cell.month === todayM && cell.day === todayD) {
						btn.classList.add('vo-cal-today');
						btn.setAttribute('aria-current', 'date');
					}
					if (cell.year === selected.year && cell.month === selected.month && cell.day === selected.day) {
						btn.classList.add('vo-cal-selected');
					}
					btn.addEventListener('click', () => {
						selected = { year: cell.year, month: cell.month, day: cell.day };
						viewYear = cell.year;
						viewMonth = cell.month;
						renderGrid();
					});
					nodes.push(btn);
				}
			}
			grid.replaceChildren(...nodes);
		};

		const shiftMonth = (delta: number): void => {
			const d = new Date(viewYear, viewMonth + delta, 1);
			viewYear = d.getFullYear();
			viewMonth = d.getMonth();
			renderGrid();
		};

		prevYearBtn.addEventListener('click', () => shiftMonth(-12));
		prevMonthBtn.addEventListener('click', () => shiftMonth(-1));
		nextMonthBtn.addEventListener('click', () => shiftMonth(1));
		nextYearBtn.addEventListener('click', () => shiftMonth(12));
		todayBtn.addEventListener('click', () => {
			const current = new Date();
			viewYear = current.getFullYear();
			viewMonth = current.getMonth();
			selected = { year: viewYear, month: viewMonth, day: current.getDate() };
			renderGrid();
		});

		renderGrid();
		updateLiveTime();
		tickTimer = window.setInterval(() => {
			if (!document.hidden) updateLiveTime();
		}, 1000);

		popup = el;
		document.body.append(el);
		window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: el } }));
		place(el);
		clock.setAttribute('aria-expanded', 'true');
		clock.classList.add('vo-clock-open');

		document.addEventListener('pointerdown', onOutsidePointer, true);
		window.addEventListener('keydown', onKeydown, true);
		window.addEventListener('resize', close);
		window.addEventListener('blur', close);
		window.addEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
	};

	const toggle = (event: Event): void => {
		event.stopPropagation();
		if (popup) close();
		else open();
	};

	const onClockKey = (event: KeyboardEvent): void => {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			toggle(event);
		}
	};

	let handledByPointerDown = false;
	const onClockPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		handledByPointerDown = true;
		toggle(event);
	};
	const onClockClick = (event: MouseEvent): void => {
		if (handledByPointerDown) {
			handledByPointerDown = false;
			if (event.detail > 0) {
				event.stopPropagation();
				return;
			}
		}
		toggle(event);
	};
	const onClockPointerCancel = (): void => {
		handledByPointerDown = false;
	};

	clock.addEventListener('pointerdown', onClockPointerDown);
	clock.addEventListener('click', onClockClick);
	clock.addEventListener('pointercancel', onClockPointerCancel);
	clock.addEventListener('keydown', onClockKey);

	return () => {
		close();
		clock.removeEventListener('pointerdown', onClockPointerDown);
		clock.removeEventListener('click', onClockClick);
		clock.removeEventListener('pointercancel', onClockPointerCancel);
		clock.removeEventListener('keydown', onClockKey);
		delete clock.dataset.calendarAttached;
	};
};
