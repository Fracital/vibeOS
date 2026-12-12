// A GtkMenuBar for an HTML window, drawn with the GTK 3 menu nodes of windowContextMenu.css
// (Adwaita, or the colors of an Arc palette from gtkTheme.ts) and driven as GtkMenuShell drives
// one: a press on a menubar item opens its menu, the pointer then slides between items, a
// release on a menu item runs it, and while a menu is up a grab takes the pointer and the
// keyboard, so the press that dismisses it reaches nothing below (an X grab consumes it).
import './windowContextMenu.css';
import './gtkMenubar.css';

export interface GtkMenuEntry {
	// a GTK mnemonic label: '_' marks the mnemonic, as gtk_menu_item_new_with_mnemonic () reads it
	label: string;
	// optional right-aligned accelerator label (e.g. 'Ctrl+Alt+F')
	accel?: string;
	// a 16 px icon, shown where Gtk/MenuImages is on (GtkImageMenuItem), and its 32 px size,
	// which GTK loads at a scale of 2 instead of stretching the 16 px one
	icon?: string;
	icon2x?: string;
	kind?: 'check' | 'radio';
	checked?: boolean;
	sensitive?: boolean;
	activate?: () => void;
}
export type GtkMenuRow = GtkMenuEntry | 'separator';
export interface GtkMenubarMenu {
	label: string;
	// built each time the menu opens, so checks and sensitivity follow the current state
	rows: () => GtkMenuRow[];
}
export interface GtkMenubar {
	element: HTMLElement;
	close(): void;
	dispose(): void;
}

interface Item {
	element: HTMLElement;
	entry: GtkMenuEntry;
	mnemonic: string | null;
}

let serial = 0;

const labelNode = (label: string, className: string): { node: HTMLElement; mnemonic: string | null } => {
	const node = document.createElement('span');
	node.className = className;
	const index = label.indexOf('_');
	if (index < 0 || index === label.length - 1) {
		node.textContent = label;
		return { node, mnemonic: null };
	}
	const key = label[index + 1];
	const underline = document.createElement('span');
	underline.className = 'vo-gtk-mnemonic';
	underline.textContent = key;
	node.append(label.slice(0, index), underline, label.slice(index + 2));
	return { node, mnemonic: key.toLowerCase() };
};

export const createGtkMenubar = (menus: GtkMenubarMenu[], options: { label: string; popupClass?: string; onClose?: () => void }): GtkMenubar => {
	const bar = document.createElement('nav');
	bar.className = 'vo-gtk-menubar';
	bar.setAttribute('role', 'menubar');
	bar.setAttribute('aria-label', options.label);
	const heads = menus.map((menu) => {
		const head = document.createElement('div');
		head.className = 'vo-gtk-menubar-item';
		head.setAttribute('role', 'menuitem');
		head.setAttribute('aria-haspopup', 'menu');
		head.setAttribute('aria-expanded', 'false');
		const { node, mnemonic } = labelNode(menu.label, 'vo-gtk-menubar-label');
		head.append(node);
		bar.append(head);
		return { head, menu, mnemonic };
	});

	let open: {
		index: number;
		popup: HTMLElement;
		items: Item[];
		selected: Item | null;
		shield: HTMLElement;
		// the press that opened the menu: its release is ignored until the pointer moves
		press: { x: number; y: number } | null;
		mnemonics: boolean;
		// where the focus was before the menu took the keyboard: it goes back there on close
		focus: Element | null;
	} | null = null;

	const headAt = (x: number, y: number): number =>
		heads.findIndex(({ head }) => {
			const box = head.getBoundingClientRect();
			return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
		});
	const select = (item: Item | null): void => {
		if (!open || open.selected === item) return;
		open.selected?.element.classList.remove('vo-selected');
		open.selected = item;
		item?.element.classList.add('vo-selected');
		if (item) open.popup.setAttribute('aria-activedescendant', item.element.id);
		else open.popup.removeAttribute('aria-activedescendant');
	};
	const sensitive = (item: Item): boolean => item.entry.sensitive !== false;
	const step = (direction: 1 | -1, fromEdge = false): void => {
		if (!open) return;
		const items = open.items.filter(sensitive);
		if (!items.length) return;
		const index = fromEdge || !open.selected ? -1 : items.indexOf(open.selected);
		const next = index < 0 ? (direction > 0 ? items[0] : items[items.length - 1]) : items[(index + direction + items.length) % items.length];
		select(next);
	};

	const keydown = (event: KeyboardEvent): void => {
		if (!open) return;
		// an open GTK menu grabs the keyboard: no key reaches the window or the guest below it
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Alt') {
			open.mnemonics = true;
			open.popup.classList.add('vo-mnemonics');
			bar.classList.add('vo-mnemonics');
			return;
		}
		if (event.key === 'Escape') return close();
		if (event.key === 'ArrowDown') return step(1);
		if (event.key === 'ArrowUp') return step(-1);
		if (event.key === 'Home') return step(1, true);
		if (event.key === 'End') return step(-1, true);
		// Left and Right move along the menubar and select the first item, as GtkMenuShell does
		if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
			const next = (open.index + (event.key === 'ArrowRight' ? 1 : -1) + heads.length) % heads.length;
			show(next, null, true);
			return;
		}
		if (event.key === 'Enter' || event.key === ' ') {
			if (open.selected) activate(open.selected);
			return;
		}
		if (event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
		const key = event.key.toLowerCase();
		const matches = open.items.filter((item) => item.mnemonic === key && sensitive(item));
		// one item with the mnemonic runs; several share the key and the key cycles through them
		if (matches.length === 1) activate(matches[0]);
		else if (matches.length > 1) {
			const index = open.selected ? matches.indexOf(open.selected) : -1;
			select(matches[(index + 1) % matches.length]);
		}
	};

	const close = (): void => {
		if (!open) return;
		const { popup, shield, index, focus } = open;
		open = null;
		popup.remove();
		heads[index].head.classList.remove('vo-selected');
		heads[index].head.setAttribute('aria-expanded', 'false');
		bar.classList.remove('vo-mnemonics', 'vo-active');
		window.removeEventListener('keydown', keydown, true);
		window.removeEventListener('blur', close);
		window.removeEventListener('resize', close);
		// the shield stays until the dismissing press is released and its click dispatched, so
		// the release and the click land on the shield and not on what lies below it
		if (shield.dataset.pressed === 'true') shield.addEventListener('pointerup', () => setTimeout(() => shield.remove()), { once: true });
		else shield.remove();
		if (focus instanceof HTMLElement && focus.isConnected) focus.focus({ preventScroll: true });
		options.onClose?.();
	};

	const activate = (item: Item): void => {
		if (!sensitive(item)) return;
		close();
		item.entry.activate?.();
	};

	const build = (rows: GtkMenuRow[], mnemonics: boolean): { popup: HTMLElement; items: Item[] } => {
		const popup = document.createElement('div');
		popup.className = `vo-window-popup vo-gtk-menu vo-gtk-menubar-menu vgtk-theme ${options.popupClass ?? ''}`.trim();
		popup.classList.toggle('vo-mnemonics', mnemonics);
		popup.setAttribute('role', 'menu');
		popup.tabIndex = -1;
		const items: Item[] = [];
		// GtkMenu reserve-toggle-size: once one item has a check, radio or image, every label lines
		// up after that column
		const toggles = rows.some((row) => row !== 'separator' && row.kind);
		const images = rows.some((row) => row !== 'separator' && row.icon);
		for (const row of rows) {
			if (row === 'separator') {
				const separator = document.createElement('div');
				separator.className = 'vo-gtk-menu-separator';
				separator.setAttribute('role', 'separator');
				popup.append(separator);
				continue;
			}
			const node = document.createElement('div');
			node.className = 'vo-gtk-menuitem';
			node.id = `vo-gtk-menubar-item-${++serial}`;
			node.setAttribute('role', row.kind === 'check' ? 'menuitemcheckbox' : row.kind === 'radio' ? 'menuitemradio' : 'menuitem');
			if (row.kind) node.setAttribute('aria-checked', String(!!row.checked));
			if (row.sensitive === false) node.setAttribute('aria-disabled', 'true');
			if (toggles) {
				const toggle = document.createElement('span');
				toggle.className = 'vo-gtk-toggle';
				if (row.kind) {
					toggle.dataset.kind = row.kind;
					toggle.dataset.checked = String(!!row.checked);
				}
				node.append(toggle);
			} else if (images) {
				const image = document.createElement('img');
				image.className = 'vo-gtk-menu-image';
				image.alt = '';
				image.draggable = false;
				if (row.icon) image.src = row.icon;
				if (row.icon && row.icon2x) image.srcset = `${row.icon} 1x, ${row.icon2x} 2x`;
				else image.style.visibility = 'hidden';
				node.append(image);
			}
			const { node: label, mnemonic } = labelNode(row.label, 'vo-gtk-menu-label');
			node.append(label);
			if (row.accel) {
				const accel = document.createElement('span');
				accel.className = 'vo-gtk-menu-accel';
				accel.textContent = row.accel;
				node.append(accel);
			}
			const item: Item = { element: node, entry: row, mnemonic };
			items.push(item);
			popup.append(node);
			node.addEventListener('pointermove', (event) => {
				if (!open) return;
				if (open.press && Math.hypot(event.clientX - open.press.x, event.clientY - open.press.y) > 3) open.press = null;
				select(sensitive(item) ? item : null);
			});
			node.addEventListener('pointerup', (event) => {
				if (!open) return;
				if (open.press) {
					open.press = null;
					return;
				}
				event.preventDefault();
				activate(item);
			});
		}
		popup.addEventListener('pointerleave', () => select(null));
		popup.addEventListener('pointerdown', (event) => {
			// a press inside the menu neither focuses nor reaches what is below it
			event.preventDefault();
			event.stopPropagation();
			if (open) open.press = null;
		});
		popup.addEventListener('contextmenu', (event) => event.preventDefault());
		return { popup, items };
	};

	// the grab: a transparent layer over the page under the menu. A press on it outside the
	// menubar closes the menu and is consumed; over the menubar it switches menus or closes
	const makeShield = (): HTMLElement => {
		const shield = document.createElement('div');
		shield.className = 'vo-window-popup vo-gtk-menubar-grab';
		shield.addEventListener('pointermove', (event) => {
			if (!open) return;
			const index = headAt(event.clientX, event.clientY);
			if (index >= 0 && index !== open.index) show(index, null, false);
		});
		shield.addEventListener('pointerdown', (event) => {
			event.preventDefault();
			event.stopPropagation();
			if (!open) return;
			const index = headAt(event.clientX, event.clientY);
			if (index >= 0 && index !== open.index) return show(index, { x: event.clientX, y: event.clientY }, false);
			shield.dataset.pressed = 'true';
			shield.setPointerCapture?.(event.pointerId);
			close();
		});
		for (const type of ['pointerup', 'click', 'auxclick', 'contextmenu', 'wheel'] as const) {
			shield.addEventListener(type, (event) => {
				if (type === 'pointerup' && open) open.press = null;
				event.preventDefault();
				event.stopPropagation();
			});
		}
		return shield;
	};

	const show = (index: number, press: { x: number; y: number } | null, keyboard: boolean): void => {
		const previous = open;
		const mnemonics = keyboard || !!previous?.mnemonics;
		if (previous) {
			previous.popup.remove();
			heads[previous.index].head.classList.remove('vo-selected');
			heads[previous.index].head.setAttribute('aria-expanded', 'false');
		}
		const { head, menu } = heads[index];
		const { popup, items } = build(menu.rows(), mnemonics);
		const shield = previous?.shield ?? makeShield();
		const mountHost = document.fullscreenElement ?? document.body;
		if (!previous || shield.parentElement !== mountHost) mountHost.append(shield);
		mountHost.append(popup);
		const focus = previous ? previous.focus : document.activeElement;
		open = { index, popup, items, selected: null, shield, press: press ?? previous?.press ?? null, mnemonics, focus };
		head.classList.add('vo-selected');
		head.setAttribute('aria-expanded', 'true');
		bar.classList.add('vo-active');
		bar.classList.toggle('vo-mnemonics', mnemonics);
		// under its menubar item; flipped or moved back onto the screen when it would leave it
		const anchor = head.getBoundingClientRect();
		const { width, height } = popup.getBoundingClientRect();
		const left = Math.max(0, Math.min(anchor.left, Math.max(0, innerWidth - width)));
		const fitsBelow = anchor.bottom + height <= innerHeight;
		const fitsAbove = anchor.top - height >= 0;
		const moreRoomAbove = anchor.top > innerHeight - anchor.bottom;
		const top = fitsBelow
			? Math.max(0, anchor.bottom)
			: fitsAbove || moreRoomAbove
				? Math.max(0, anchor.top - height)
				: Math.max(0, Math.min(anchor.bottom, innerHeight - height));
		popup.style.left = `${Math.round(left)}px`;
		popup.style.top = `${Math.round(top)}px`;
		popup.focus({ preventScroll: true });
		if (keyboard) step(1, true);
		if (!previous) {
			window.addEventListener('keydown', keydown, true);
			window.addEventListener('blur', close);
			window.addEventListener('resize', close);
		}
	};

	bar.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) return;
		const index = heads.findIndex(({ head }) => head.contains(event.target as Node));
		if (index < 0) return;
		// the press opens the menu and keeps the focus where it was, as GTK menubars take no focus
		event.preventDefault();
		event.stopPropagation();
		if (open?.index === index) close();
		else show(index, { x: event.clientX, y: event.clientY }, false);
	});
	bar.addEventListener('contextmenu', (event) => event.preventDefault());

	return {
		element: bar,
		close,
		dispose() {
			close();
		},
	};
};
