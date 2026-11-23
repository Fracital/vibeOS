// Browser implementation of XFWM4's window menu, with functional actions only.
import './windowContextMenu.css';

export interface WindowContextMenuOptions {
	window: HTMLElement;
	titlebar: HTMLElement;
	focus(): void;
	minimize(): void;
	close(): void;
	toggleMaximize(): void;
	isMaximized(): boolean;
	isAlwaysOnTop(): boolean;
	toggleAlwaysOnTop(): void;
}

export const createWindowContextMenu = (options: WindowContextMenuOptions): (() => void) => {
	const popup = document.createElement('nav');
	popup.className = 'vo-window-popup';
	popup.hidden = true;
	popup.setAttribute('role', 'menu');
	popup.setAttribute('aria-label', 'Window menu');
	document.body.append(popup);
	const dismiss = (): void => {
		popup.hidden = true;
		popup.replaceChildren();
	};
	const append = (title: string, execute: () => void): void => {
		const item = document.createElement('button');
		item.type = 'button';
		item.className = 'vo-window-popup-action';
		item.setAttribute('role', 'menuitem');
		item.textContent = title;
		item.addEventListener('click', (event) => {
			event.stopPropagation();
			dismiss();
			execute();
		});
		popup.append(item);
	};
	const open = (x: number, y: number): void => {
		if (!options.window.isConnected) return;
		dismiss();
		append(options.isMaximized() ? 'Restore' : 'Maximize', options.toggleMaximize);
		append('Minimize', options.minimize);
		append(options.isAlwaysOnTop() ? 'Always on Top ✓' : 'Always on Top', options.toggleAlwaysOnTop);
		const separator = document.createElement('div');
		separator.className = 'vo-window-popup-divider';
		separator.setAttribute('role', 'separator');
		popup.append(separator);
		append('Close', options.close);
		popup.hidden = false;
		const rect = popup.getBoundingClientRect();
		popup.style.left = Math.max(0, Math.min(x, innerWidth - rect.width - 2)) + 'px';
		popup.style.top = Math.max(0, Math.min(y, innerHeight - rect.height - 2)) + 'px';
		popup.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
	};
	const context = (event: MouseEvent): void => {
		if (!(event.target instanceof Element) || event.target.closest('button, input, select, textarea, a')) return;
		event.preventDefault();
		event.stopPropagation();
		open(event.clientX, event.clientY);
	};
	const outside = (event: PointerEvent): void => {
		if (!popup.contains(event.target as Node)) dismiss();
	};
	const keydown = (event: KeyboardEvent): void => {
		if (popup.hidden) return;
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			dismiss();
			options.focus();
			return;
		}
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			const buttons = [...popup.querySelectorAll<HTMLButtonElement>('button')];
			const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
			const next = (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
			buttons[next]?.focus();
		}
	};
	options.titlebar.addEventListener('contextmenu', context);
	document.addEventListener('pointerdown', outside, true);
	document.addEventListener('keydown', keydown, true);
	return () => {
		dismiss();
		options.titlebar.removeEventListener('contextmenu', context);
		document.removeEventListener('pointerdown', outside, true);
		document.removeEventListener('keydown', keydown, true);
		popup.remove();
	};
};
