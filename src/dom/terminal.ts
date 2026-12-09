// XFCE Terminal-style interface over independent Dusk worker processes.
// Each terminal window owns its tabs. A detached tab retains its live PTY.
import { Terminal as XTerminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import type { DesktopAPI, DesktopWindow } from './types';
import { iconUrl } from './types';
import { getKernel, KERNEL_SHELL, KERNEL_WORKSPACE } from './kernel';
import type { KernelProcess } from './kernel';
import { TerminalPtyPort, registerTerminalPort } from './terminalPty';
import { clipboardPage } from './clipboardPage';
import './terminal.css';

type TerminalKind = 'shell' | 'node' | 'ssh';
type TerminalTheme = 'dark' | 'light';
interface TerminalPreferences {
	fontSize: number;
	scrollback: number;
	theme: TerminalTheme;
	toolbar: boolean;
	menubar: boolean;
	cursorBlink: boolean;
	scrollOnOutput: boolean;
}
const preferencesKey = 'vibeos.terminal.preferences.v1';
const defaults: TerminalPreferences = {
	fontSize: 14,
	scrollback: 6000,
	theme: 'dark',
	toolbar: false,
	menubar: true,
	cursorBlink: true,
	scrollOnOutput: true,
};
const readPreferences = (): TerminalPreferences => {
	try {
		const raw = JSON.parse(localStorage.getItem(preferencesKey) || '{}') as Partial<TerminalPreferences>;
		return {
			fontSize:
				typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize)
					? Math.round(Math.max(9, Math.min(28, raw.fontSize)))
					: defaults.fontSize,
			scrollback:
				typeof raw.scrollback === 'number' && Number.isFinite(raw.scrollback)
					? Math.round(Math.max(500, Math.min(100000, raw.scrollback)))
					: defaults.scrollback,
			theme: raw.theme === 'light' ? 'light' : 'dark',
			toolbar: raw.toolbar === true,
			menubar: raw.menubar !== false,
			cursorBlink: raw.cursorBlink !== false,
			scrollOnOutput: raw.scrollOnOutput !== false,
		};
	} catch {
		return { ...defaults };
	}
};
const persistPreferences = (value: TerminalPreferences): void => {
	try {
		localStorage.setItem(preferencesKey, JSON.stringify(value));
	} catch {
		/* private storage */
	}
};
const palette = (theme: TerminalTheme) =>
	theme === 'light'
		? {
				background: '#fff',
				foreground: '#232323',
				cursor: '#111',
				selectionBackground: '#a5c6e8',
				black: '#191919',
				green: '#147a42',
				blue: '#265fa7',
				cyan: '#007f88',
			}
		: {
				background: '#151515',
				foreground: '#e7e7e7',
				cursor: '#e6e6e6',
				selectionBackground: '#4a6b85',
				black: '#181818',
				green: '#80c891',
				blue: '#82b5e5',
				cyan: '#79d1d2',
			};
const dom = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};
const label = (text: string, action: () => void, className = ''): HTMLButtonElement => {
	const button = dom('button', className, text);
	button.type = 'button';
	button.addEventListener('click', action);
	return button;
};
const serialEncoder = new TextEncoder();
const maxRecordedBytes = 400000;
let serial = 0;
interface Session {
	id: string;
	pid: number;
	name: string;
	kind: TerminalKind;
	args: string[];
	process: KernelProcess;
	output: string;
	exited: boolean;
	readOnly: boolean;
	listeners: Set<(text: string) => void>;
	write(text: string): void;
	resize(cols: number, rows: number): void;
}
const launchSession = async (kind: TerminalKind, args: string[] = [], cwd = KERNEL_WORKSPACE): Promise<Session> => {
	const kernel = await getKernel();
	const command = kind === 'node' ? '/bin/vibe-repl' : kind === 'ssh' ? 'ssh' : KERNEL_SHELL;
	const process = await kernel.spawn(command, args, {
		cwd,
		pty: kind === 'shell' ? { cols: 80, rows: 24 } : undefined,
	});
	const master = process.master;
	let transport: TerminalPtyPort | undefined;
	let releaseTransport: (() => void) | undefined;
	if (kind === 'shell' && !master) {
		process.kill();
		throw Error('No pseudo-terminal was allocated');
	}
	let editLine = '';
	const history: string[] = [];
	let historyPosition = 0;
	const writeInput = (text: string): void => {
		if (session.exited) return;
		void process.stdin.write(serialEncoder.encode(text)).catch((error) => {
			if (session.exited) return;
			record('\r\n[Input error: ' + (error instanceof Error ? error.message : String(error)) + ']\r\n');
		});
	};
	const session: Session = {
		id: crypto.randomUUID(),
		pid: process.pid,
		name: (kind === 'node' ? 'Node ' : kind === 'ssh' ? 'SSH ' : 'Shell ') + ++serial,
		kind,
		args: [...args],
		process,
		output: '',
		exited: false,
			readOnly: false,
		listeners: new Set(),
		write: (value) => {
			if (session.exited) return;
			if (master) {
				transport?.write(serialEncoder.encode(value));
				return;
			}
			if (kind === 'ssh') {
				writeInput(value);
				return;
			}
			// Only the Node REPL pipe needs page editing. Shell PTYs above
			// send every byte to the shared Dusk line discipline.
			const submit = (): void => {
				const line = editLine;
				record('\r\n');
				if (line) {
					history.push(line);
					if (history.length > 1000) history.shift();
				}
				historyPosition = history.length;
				editLine = '';
				writeInput(line + '\n');
			};
			const showHistory = (shift: number): void => {
				if (!history.length) return;
				historyPosition = Math.max(0, Math.min(history.length, historyPosition + shift));
				editLine = history[historyPosition] ?? '';
				record('\r\x1b[2K> ' + editLine);
			};
			if (value === '\x1b[A') {
				showHistory(-1);
				return;
			}
			if (value === '\x1b[B') {
				showHistory(1);
				return;
			}
			for (const character of value) {
				if (character === '\r' || character === '\n') {
					submit();
					continue;
				}
				if (character === '\u007f' || character === '\b') {
					if (!editLine) continue;
					editLine = editLine.slice(0, -1);
					record('\b \b');
					continue;
				}
				if (character === '\u0003') {
					editLine = '';
					historyPosition = history.length;
					record('^C\r\n> ');
					continue;
				}
				if (character === '\u0004') {
					record('^D\r\n');
					writeInput('.exit\n');
					continue;
				}
				if (character.codePointAt(0)! < 32 && character !== '\t') continue;
				editLine += character;
				record(character);
			}
		},
		resize: (cols, rows) => {
			if (!session.exited) transport?.resize({columns: cols, rows, pixelWidth: 0, pixelHeight: 0});
		},
	};
	const record = (text: string): void => {
		session.output = (session.output + text).slice(-maxRecordedBytes);
		for (const listener of session.listeners) listener(text);
	};
	if (master) {
		const decoder = new TextDecoder();
		transport = new TerminalPtyPort({
			write: bytes => master.masterWrite(bytes),
			resize: size => master.resize(size.columns, size.rows),
			output: bytes => record(decoder.decode(bytes, {stream: true})),
			error: error => record('\r\n[Terminal transport error: ' + String(error) + ']\r\n'),
		}, {columns: 80, rows: 24, pixelWidth: 0, pixelHeight: 0});
		releaseTransport = registerTerminalPort(process.pid, transport);
		master.onMasterData((bytes) => record(decoder.decode(bytes, { stream: true })));
	} else {
		const pump = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
			const reader = stream.getReader();
			const decoder = new TextDecoder();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) break;
					if (value?.length) record(decoder.decode(value, { stream: true }).replace(/\r?\n/g, '\r\n'));
				}
			} catch (error) {
				if (!session.exited) record('\r\n[Stream error: ' + String(error) + ']\r\n');
			}
		};
		void pump(process.stdout);
		void pump(process.stderr);
	}
	void process.exit
		.then((code) => {
			session.exited = true;
			releaseTransport?.();
			record('\r\n[Process exited with code ' + code + ']\r\n');
		})
		.catch((error) => {
			session.exited = true;
			releaseTransport?.();
			record('\r\n[Process error: ' + String(error) + ']\r\n');
		});
	return session;
};

interface SessionView {
	session: Session;
	container: HTMLElement;
	terminal: XTerminal;
	search: SearchAddon;
	fit: FitAddon;
	removeListener: () => void;
	resizeObserver: ResizeObserver;
	dispose(): void;
}

interface MenuOption {
	text: string;
	run: () => void;
	shortcut?: string;
	disabled?: boolean;
	checked?: boolean;
	separator?: boolean;
}
type MenuName = 'File' | 'Edit' | 'View' | 'Terminal' | 'Tabs' | 'Help';

const createTerminalWindow = (
	api: DesktopAPI,
	preferred: TerminalKind,
	transferred?: Session,
	initialCwd = KERNEL_WORKSPACE
): DesktopWindow => {
	const prefs = readPreferences();
	const title = preferred === 'node' ? 'JS Terminal' : 'Terminal';
	let disposed = false;
	let spawning = 0;
	let activeId: string | null = transferred?.id ?? null;
	let previousId: string | null = null;
	let tabDragId: string | null = null;
	const order: SessionView[] = [];
	const closedTabs: Array<{ kind: TerminalKind; name: string; args: string[] }> = [];
	const pending = new Set<Promise<void>>();
	let popup: HTMLElement | null = null;
	let openMenu: MenuName | null = null;
	let currentWindow: DesktopWindow;
	let terminalRoot: HTMLElement;
	let terminalArea: HTMLElement;
	let tabStrip: HTMLElement;
	let menubar: HTMLElement;
	let toolbar: HTMLElement;
	let searchBar: HTMLElement;
	let searchInput: HTMLInputElement;
	let errorBox: HTMLElement;
	let statusText = '';
	let copyInputToAll = false;
	let fullscreen = false;
	let lastBounds: { width: number; height: number } | null = null;

	const current = (): SessionView | undefined => order.find((view) => view.session.id === activeId);
	const activeTerminal = (): XTerminal | undefined => current()?.terminal;
	const persist = (): void => {
		persistPreferences(prefs);
		if (terminalRoot) terminalRoot.dataset.theme = prefs.theme;
		for (const item of order) {
			item.terminal.options.fontSize = prefs.fontSize;
			item.terminal.options.scrollback = prefs.scrollback;
			item.terminal.options.cursorBlink = prefs.cursorBlink;
			item.terminal.options.theme = palette(prefs.theme);
		}
		menubar.hidden = !prefs.menubar;
		toolbar.hidden = !prefs.toolbar;
		requestAnimationFrame(fitCurrent);
	};
	const fitCurrent = (): void => {
		const view = current();
		if (!view || disposed || !view.container.isConnected || view.container.hidden) return;
		try {
			view.fit.fit();
			view.session.resize(view.terminal.cols, view.terminal.rows);
		} catch {
			/* viewport or window is being destroyed */
		}
	};
	const hideMenu = (): void => {
		popup?.remove();
		popup = null;
		openMenu = null;
		for (const button of menubar.querySelectorAll<HTMLButtonElement>('button'))
			button.setAttribute('aria-expanded', 'false');
	};
	const message = (text: string): void => {
		statusText = text;
		errorBox.textContent = text;
		errorBox.hidden = !text;
	};
	const viewFor = (session: Session): SessionView => {
		const container = dom('div', 'vo-terminal-pane');
		container.hidden = true;
		terminalArea.append(container);
		const terminal = new XTerminal({
			fontFamily: "'Inconsolata', 'Liberation Mono', monospace",
			fontSize: prefs.fontSize,
			lineHeight: 1.12,
			cursorBlink: prefs.cursorBlink,
			scrollback: prefs.scrollback,
			allowProposedApi: false,
			theme: palette(prefs.theme),
		});
		const fit = new FitAddon();
		const search = new SearchAddon();
		terminal.loadAddon(fit);
		terminal.loadAddon(search);
		terminal.loadAddon(new WebLinksAddon());
		terminal.open(container);
		// Subscribe before replaying the buffer. Both happen in one JS turn, so
		// output arriving from a worker cannot be lost between these operations.
		const feed = (data: string): void => {
			terminal.write(data);
			if (prefs.scrollOnOutput && !container.hidden) terminal.scrollToBottom();
			if (session.exited && !disposed)
				requestAnimationFrame(() => {
					if (!disposed) drawTabs();
				});
		};
		session.listeners.add(feed);
		terminal.write(session.output);
		const dataSubscription = terminal.onData((value) => {
			if (session.readOnly) return;
			if (copyInputToAll) {
				for (const item of order) if (!item.session.exited && !item.session.readOnly) item.session.write(value);
			} else session.write(value);
		});
		const resizeSubscription = terminal.onResize(({ cols, rows }) => session.resize(cols, rows));
		const observer = new ResizeObserver(() => {
			if (!container.hidden) fitCurrent();
		});
		observer.observe(container);
		const view: SessionView = {
			session,
			container,
			terminal,
			fit,
			search,
			resizeObserver: observer,
			removeListener: () => session.listeners.delete(feed),
			dispose: () => {
				observer.disconnect();
				dataSubscription.dispose();
				resizeSubscription.dispose();
				session.listeners.delete(feed);
				terminal.dispose();
				container.remove();
			},
		};
		return view;
	};
	const focusTab = (id: string): void => {
		if (disposed) return;
		const found = order.find((view) => view.session.id === id);
		if (!found) return;
		if (activeId !== id) previousId = activeId;
		activeId = id;
		for (const view of order) view.container.hidden = view.session.id !== id;
		drawTabs();
		requestAnimationFrame(() => {
			fitCurrent();
			found.terminal.focus();
		});
	};
	const addView = (session: Session, index = order.length): void => {
		const view = viewFor(session);
		order.splice(Math.max(0, Math.min(index, order.length)), 0, view);
		focusTab(session.id);
	};
	const terminateSession = (session: Session): void => {
		if (!session.exited) session.process.kill();
		session.listeners.clear();
	};
	const releaseView = (view: SessionView, terminate = true): void => {
		const index = order.indexOf(view);
		if (index < 0) return;
		order.splice(index, 1);
		view.dispose();
		if (terminate) terminateSession(view.session);
		if (activeId === view.session.id) {
			const next = order[Math.min(index, order.length - 1)];
			activeId = null;
			if (next) focusTab(next.session.id);
		}
		if (!disposed) {
			drawTabs();
			if (!order.length && spawning === 0) currentWindow.close();
		}
	};
	const closeTab = (view = current()): void => {
		if (!view) return;
		closedTabs.unshift({ kind: view.session.kind, name: view.session.name, args: [...view.session.args] });
		if (closedTabs.length > 20) closedTabs.length = 20;
		releaseView(view);
	};
	const newTab = (
		kind: TerminalKind = current()?.session.kind === 'node' ? 'node' : preferred === 'node' ? 'node' : 'shell',
		oldName?: string,
		args: string[] = []
	): void => {
		if (disposed) return;
		spawning++;
		message('');
		const task = launchSession(kind, args, initialCwd)
			.then((session) => {
				if (disposed) {
					terminateSession(session);
					return;
				}
				if (oldName) session.name = oldName;
				addView(session);
			})
			.catch((error) => {
				if (!disposed)
					message('Cannot start terminal: ' + (error instanceof Error ? error.message : String(error)));
			})
			.finally(() => {
				spawning--;
				pending.delete(task);
				if (!disposed && !order.length && spawning === 0 && !statusText) currentWindow.close();
			});
		pending.add(task);
	};
	const undoClose = (): void => {
		const closed = closedTabs.shift();
		if (closed) newTab(closed.kind, closed.name, closed.args);
	};
	const connectSSH = (): void => {
		const target = prompt('SSH host (user@hostname)', '');
		if (!target) return;
		const host = target.trim();
		if (host.length > 255 || !/^(?:[\w.-]+@)?(?:[\w.-]+|\[[\da-fA-F:]+\])$/.test(host)) {
			message('Invalid SSH destination. Enter a hostname or user@hostname.');
			return;
		}
		const rawPort = prompt('SSH port', '22');
		if (rawPort === null) return;
		const port = Number(rawPort);
		if (!Number.isInteger(port) || port < 1 || port > 65535) {
			message('SSH port must be between 1 and 65535.');
			return;
		}
		newTab('ssh', 'SSH ' + host, ['-p', String(port), host]);
	};
	const switchBy = (direction: number): void => {
		if (!order.length) return;
		const index = Math.max(
			0,
			order.findIndex((view) => view.session.id === activeId)
		);
		focusTab(order[(index + direction + order.length) % order.length].session.id);
	};
	const reorder = (from: number, to: number): void => {
		if (from === to || from < 0 || to < 0 || from >= order.length || to >= order.length) return;
		const [item] = order.splice(from, 1);
		order.splice(to, 0, item);
		drawTabs();
	};
	const setTitle = (): void => {
		const view = current();
		if (!view) return;
		const title = prompt('Set terminal tab title', view.session.name);
		if (title === null) return;
		view.session.name = title.trim().slice(0, 90) || view.session.name;
		drawTabs();
	};
	const detach = (): void => {
		const view = current();
		if (!view) return;
		const session = view.session;
		// Removing the view does not terminate the worker, allowing the new
		// window to take ownership of the existing PTY and output history.
		releaseView(view, false);
		createTerminalWindow(api, session.kind, session);
	};
	const downloadContents = (): void => {
		const view = current();
		if (!view) return;
		const file = new Blob([view.session.output], { type: 'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(file);
		const anchor = dom('a');
		anchor.download = view.session.name.replace(/[^\w.-]+/g, '_') + '.txt';
		anchor.href = url;
		anchor.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	};
	const copy = (): void => {
		const terminal = activeTerminal();
		if (terminal?.hasSelection()) void clipboardPage.copyText(terminal.getSelection());
	};
	const paste = (): void => {
		const view = current();
		if (!view || view.session.readOnly) return;
		void clipboardPage.pasteText().then((value) => {
			if (value !== null) view.session.write(value);
		});
	};
	const showSearch = (): void => {
		searchBar.hidden = false;
		searchInput.focus();
		searchInput.select();
	};
	const find = (reverse = false): void => {
		const value = searchInput.value.trim();
		const search = current()?.search;
		if (!value || !search) return;
		if (reverse) search.findPrevious(value, { incremental: false });
		else search.findNext(value, { incremental: false });
	};
	const fullscreenWindow = (): void => {
		fullscreen = !fullscreen;
		if (currentWindow.isMaximized() !== fullscreen) currentWindow.toggleMaximize();
	};
	const openPreferences = (): void => {
		hideMenu();
		const existing = terminalRoot.querySelector('.vo-terminal-preferences');
		if (existing) {
			existing.remove();
			return;
		}
		const sheet = dom('section', 'vo-terminal-preferences');
		sheet.setAttribute('role', 'dialog');
		sheet.setAttribute('aria-label', 'Terminal Preferences');
		const header = dom('header', '', 'Terminal Preferences');
		const form = dom('div', 'vo-terminal-prefs-body');
		const row = (name: string, child: HTMLElement): HTMLElement => {
			const wrapper = dom('label', 'vo-terminal-pref-row');
			wrapper.append(dom('span', '', name), child);
			return wrapper;
		};
		const font = dom('input');
		font.type = 'range';
		font.min = '9';
		font.max = '28';
		font.value = String(prefs.fontSize);
		const fontOutput = dom('output', '', String(prefs.fontSize) + ' px');
		font.addEventListener('input', () => {
			prefs.fontSize = Number(font.value);
			fontOutput.textContent = prefs.fontSize + ' px';
			persist();
		});
		const fontRow = row('Font size', font);
		fontRow.append(fontOutput);
		const scrollback = dom('input');
		scrollback.type = 'number';
		scrollback.min = '500';
		scrollback.max = '100000';
		scrollback.step = '500';
		scrollback.value = String(prefs.scrollback);
		scrollback.addEventListener('change', () => {
			prefs.scrollback = Math.max(500, Math.min(100000, Number(scrollback.value) || defaults.scrollback));
			persist();
		});
		const theme = dom('select');
		for (const key of ['dark', 'light'] as TerminalTheme[]) {
			const option = dom('option', '', key === 'dark' ? 'Dark' : 'Light');
			option.value = key;
			option.selected = prefs.theme === key;
			theme.append(option);
		}
		theme.addEventListener('change', () => {
			prefs.theme = theme.value as TerminalTheme;
			persist();
		});
		const check = (name: string, key: 'toolbar' | 'menubar' | 'cursorBlink' | 'scrollOnOutput'): HTMLElement => {
			const input = dom('input');
			input.type = 'checkbox';
			input.checked = prefs[key];
			input.addEventListener('change', () => {
				prefs[key] = input.checked;
				persist();
			});
			const wrapper = dom('label', 'vo-terminal-pref-check');
			wrapper.append(input, dom('span', '', name));
			return wrapper;
		};
		form.append(
			fontRow,
			row('Scrollback lines', scrollback),
			row('Color scheme', theme),
			check('Show menu bar', 'menubar'),
			check('Show toolbar', 'toolbar'),
			check('Blinking cursor', 'cursorBlink'),
			check('Scroll on output', 'scrollOnOutput')
		);
		sheet.append(
			header,
			form,
			label('Close', () => sheet.remove(), 'vo-terminal-pref-close')
		);
		terminalRoot.append(sheet);
	};
	const help = (): void => {
		const lines = [
			'vibeOS Terminal',
			'Ctrl+Shift+T    Open tab',
			'Ctrl+Shift+N    New window',
			'Ctrl+Shift+W    Close tab',
			'Ctrl+Shift+D    Undo close tab',
			'Ctrl+PageUp/Down    Switch tabs',
			'Ctrl+Shift+PageUp/Down    Move tab',
			'Alt+1..9    Go to tab',
			'Ctrl+Shift+C / V    Copy / Paste',
			'Ctrl+Shift+F    Find',
			'Ctrl+Shift+S    Set title',
			'Ctrl++ / Ctrl+- / Ctrl+0    Zoom',
			'F10    Toggle menu bar',
			'F11    Maximize / Restore',
			'Node REPL supports node:fs/promises, node:util, and more.',
		];
		alert(lines.join('\n'));
	};
	const entries = (name: MenuName): MenuOption[] => {
		const view = current();
		const there = !!view;
		const divider = (): MenuOption => ({ text: '', run: () => {}, separator: true });
		switch (name) {
			case 'File':
				return [
					{ text: 'Open Tab', shortcut: 'Ctrl+Shift+T', run: () => newTab() },
					{
						text: 'Open Terminal Window',
						shortcut: 'Ctrl+Shift+N',
						run: () => createTerminalWindow(api, view?.session.kind ?? preferred),
					},
					divider(),
					{ text: 'Undo Close Tab', shortcut: 'Ctrl+Shift+D', run: undoClose, disabled: !closedTabs.length },
					{ text: 'Detach Tab', run: detach, disabled: !there },
					{ text: 'Close Tab', shortcut: 'Ctrl+Shift+W', run: () => closeTab(), disabled: !there },
					{
						text: 'Close Other Tabs',
						run: () => {
							if (!view) return;
							for (const other of [...order]) if (other !== view) closeTab(other);
						},
						disabled: order.length < 2,
					},
					divider(),
					{ text: 'Close Window', shortcut: 'Ctrl+Shift+Q', run: () => currentWindow.close() },
				];
			case 'Edit':
				return [
					{ text: 'Copy', shortcut: 'Ctrl+Shift+C', run: copy, disabled: !there },
						{ text: 'Paste', shortcut: 'Ctrl+Shift+V', run: paste, disabled: !there || !!view?.session.readOnly },
					{
						text: 'Select All',
						shortcut: 'Ctrl+Shift+A',
						run: () => activeTerminal()?.selectAll(),
						disabled: !there,
					},
					divider(),
					{
						text: 'Copy Input to All Tabs',
						checked: copyInputToAll,
						run: () => {
							copyInputToAll = !copyInputToAll;
						},
					},
					{ text: 'Preferences', run: openPreferences },
				];
			case 'View':
				return [
					{
						text: 'Show Menubar',
						shortcut: 'F10',
						checked: prefs.menubar,
						run: () => {
							prefs.menubar = !prefs.menubar;
							persist();
						},
					},
					{
						text: 'Show Toolbar',
						checked: prefs.toolbar,
						run: () => {
							prefs.toolbar = !prefs.toolbar;
							persist();
						},
					},
					{ text: 'Fullscreen', shortcut: 'F11', checked: fullscreen, run: fullscreenWindow },
					divider(),
					{
						text: 'Zoom In',
						shortcut: 'Ctrl++',
						run: () => {
							prefs.fontSize = Math.min(28, prefs.fontSize + 1);
							persist();
						},
					},
					{
						text: 'Zoom Out',
						shortcut: 'Ctrl+-',
						run: () => {
							prefs.fontSize = Math.max(9, prefs.fontSize - 1);
							persist();
						},
					},
					{
						text: 'Normal Size',
						shortcut: 'Ctrl+0',
						run: () => {
							prefs.fontSize = defaults.fontSize;
							persist();
						},
					},
				];
			case 'Terminal':
				return [
					{ text: 'Connect over SSH...', run: connectSSH },
					divider(),
					{ text: 'Set Title', shortcut: 'Ctrl+Shift+S', run: setTitle, disabled: !there },
					{ text: 'Find', shortcut: 'Ctrl+Shift+F', run: showSearch, disabled: !there },
					{ text: 'Find Next', shortcut: 'Ctrl+G', run: () => find(), disabled: !there },
					{ text: 'Find Previous', shortcut: 'Ctrl+Shift+G', run: () => find(true), disabled: !there },
					divider(),
					{
						text: 'Read Only',
							checked: !!view?.session.readOnly,
						run: () => {
								if (view) view.session.readOnly = !view.session.readOnly;
						},
					},
					{
						text: 'Scroll on Output',
						checked: prefs.scrollOnOutput,
						run: () => {
							prefs.scrollOnOutput = !prefs.scrollOnOutput;
							persist();
						},
					},
					divider(),
					{ text: 'Save Contents', run: downloadContents, disabled: !there },
					{ text: 'Reset Terminal', run: () => activeTerminal()?.reset(), disabled: !there },
					{ text: 'Clear Scrollback', run: () => activeTerminal()?.clear(), disabled: !there },
				];
			case 'Tabs':
				return [
					{
						text: 'Previous Tab',
						shortcut: 'Ctrl+PageUp',
						run: () => switchBy(-1),
						disabled: order.length < 2,
					},
					{ text: 'Next Tab', shortcut: 'Ctrl+PageDown', run: () => switchBy(1), disabled: order.length < 2 },
					{
						text: 'Last Active Tab',
						run: () => {
							if (previousId) focusTab(previousId);
						},
						disabled: !previousId,
					},
					{
						text: 'Move Tab Left',
						shortcut: 'Ctrl+Shift+PageUp',
						run: () =>
							reorder(
								order.findIndex((v) => v.session.id === activeId),
								Math.max(0, order.findIndex((v) => v.session.id === activeId) - 1)
							),
						disabled: order.length < 2,
					},
					{
						text: 'Move Tab Right',
						shortcut: 'Ctrl+Shift+PageDown',
						run: () =>
							reorder(
								order.findIndex((v) => v.session.id === activeId),
								Math.min(order.length - 1, order.findIndex((v) => v.session.id === activeId) + 1)
							),
						disabled: order.length < 2,
					},
					divider(),
					...order.map((item, index) => ({
						text: index + 1 + '. ' + item.session.name,
						run: () => focusTab(item.session.id),
						checked: item.session.id === activeId,
					})),
				];
			case 'Help':
				return [
					{ text: 'Keyboard Shortcuts', shortcut: 'F1', run: help },
					{
						text: 'About',
						run: () => alert('vibeOS Terminal\nPowered by Dusk workers and xterm.js'),
					},
				];
		}
	};
	const showMenu = (name: MenuName, trigger: HTMLElement): void => {
		if (openMenu === name && popup) {
			hideMenu();
			return;
		}
		hideMenu();
		openMenu = name;
		const menu = dom('div', 'vo-terminal-menu-popup vgtk-theme');
		window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: menu } }));
		menu.dataset.menu = name;
		menu.setAttribute('role', 'menu');
		for (const entry of entries(name)) {
			if (entry.separator) {
				menu.append(dom('div', 'vo-terminal-menu-divider'));
				continue;
			}
			const button = dom('button', 'vo-terminal-menu-item');
			button.type = 'button';
			button.disabled = !!entry.disabled;
			button.setAttribute('role', 'menuitem');
			button.dataset.action = entry.text;
			if (entry.checked !== undefined) button.setAttribute('aria-checked', String(entry.checked));
			if (entry.checked) button.classList.add('vo-checked');
			button.append(
				dom('span', 'vo-terminal-menu-check', entry.checked ? '✓' : ''),
				dom('span', 'vo-terminal-menu-label', entry.text),
				dom('span', 'vo-terminal-menu-shortcut', entry.shortcut ?? '')
			);
			button.addEventListener('click', () => {
				hideMenu();
				entry.run();
			});
			menu.append(button);
		}
		terminalRoot.append(menu);
		const parentRect = terminalRoot.getBoundingClientRect();
		const triggerRect = trigger.getBoundingClientRect();
		const menuWidth = menu.getBoundingClientRect().width;
		menu.style.left =
			Math.max(0, Math.min(parentRect.width - menuWidth, triggerRect.left - parentRect.left)) + 'px';
		menu.style.top = Math.max(0, triggerRect.bottom - parentRect.top) + 'px';
		popup = menu;
		menubar.querySelector<HTMLButtonElement>('[data-menu="' + name + '"]')?.setAttribute('aria-expanded', 'true');
	};
	const contextMenu = (event: MouseEvent, view?: SessionView): void => {
		event.preventDefault();
		event.stopPropagation();
			// xfce selects the clicked notebook page before opening its tab menu.
			if (view && activeId !== view.session.id) focusTab(view.session.id);
		hideMenu();
		const menu = dom('div', 'vo-terminal-menu-popup vo-terminal-context-menu vgtk-theme');
		window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: menu } }));
		menu.setAttribute('role', 'menu');
			const action = (name: MenuName, text: string): MenuOption => {
				const found = entries(name).find((item) => item.text === text);
				if (!found) throw new Error('Missing terminal action: ' + text);
				return found;
			};
		const actions: MenuOption[] = view
			? [
						{ text: 'Open Tab', run: () => newTab(view.session.kind) },
						{ text: 'Move Tab Left', run: () => reorder(order.indexOf(view), Math.max(0, order.indexOf(view) - 1)), disabled: order.indexOf(view) === 0 },
						{ text: 'Move Tab Right', run: () => reorder(order.indexOf(view), Math.min(order.length - 1, order.indexOf(view) + 1)), disabled: order.indexOf(view) === order.length - 1 },
					{
						text: 'Set Title',
						run: () => {
							focusTab(view.session.id);
							setTitle();
						},
					},
					{
						text: 'Detach Tab',
						run: () => {
							focusTab(view.session.id);
							detach();
						},
					},
						{ text: 'Close Tab', run: () => closeTab(view) },
					{
						text: 'Close Other Tabs',
						run: () => {
							for (const item of [...order]) if (item !== view) closeTab(item);
						},
							disabled: order.length < 2,
					},
				]
			: [
						action('File', 'Open Tab'),
						action('File', 'Open Terminal Window'),
					{ ...action('Edit', 'Copy'), disabled: !activeTerminal()?.hasSelection() },
						action('Edit', 'Paste'),
						action('Edit', 'Select All'),
						action('View', 'Show Menubar'),
						action('View', 'Fullscreen'),
						action('Terminal', 'Read Only'),
						action('Terminal', 'Save Contents'),
						action('Edit', 'Preferences'),
				];
		for (const item of actions) {
			const button = dom('button', 'vo-terminal-menu-item', item.text);
			button.type = 'button';
			button.setAttribute('aria-label', item.text);
			button.disabled = !!item.disabled;
			button.dataset.action = item.text;
			button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
			if (item.checked !== undefined) {
				button.setAttribute('aria-checked', String(item.checked));
				button.classList.toggle('vo-checked', item.checked);
				button.prepend(dom('span', 'vo-terminal-menu-check', item.checked ? '✓' : ''));
			}
			button.addEventListener('click', () => {
				hideMenu();
				item.run();
			});
			menu.append(button);
		}
		terminalRoot.append(menu);
		const bounds = terminalRoot.getBoundingClientRect();
		menu.style.maxHeight = Math.max(100, bounds.height - 8) + 'px';
		const size = menu.getBoundingClientRect();
		const relX = event.clientX - bounds.left;
		const relY = event.clientY - bounds.top;
		const left = relX + size.width > bounds.width - 4 ? relX - size.width : relX;
		const top = relY + size.height > bounds.height - 4 ? relY - size.height : relY;
		menu.style.left = Math.round(Math.max(4, Math.min(left, Math.max(4, bounds.width - size.width - 4)))) + 'px';
		menu.style.top = Math.round(Math.max(4, Math.min(top, Math.max(4, bounds.height - size.height - 4)))) + 'px';
		popup = menu;
	};
	const drawTabs = (): void => {
		if (!tabStrip) return;
		tabStrip.replaceChildren();
		for (const view of order) {
			const tab = dom('div', 'vo-terminal-tab');
			tab.dataset.sessionId = view.session.id;
			tab.setAttribute('role', 'tab');
			tab.setAttribute('aria-selected', String(activeId === view.session.id));
			tab.title = view.session.name;
			if (activeId === view.session.id) tab.classList.add('vo-current');
			if (view.session.exited) tab.classList.add('vo-exited');
			tab.draggable = true;
			const activate = label(view.session.name, () => focusTab(view.session.id), 'vo-terminal-tab-label');
			activate.setAttribute('aria-label', 'Switch to ' + view.session.name);
			const close = label('×', () => closeTab(view), 'vo-terminal-tab-close');
			close.setAttribute('aria-label', 'Close ' + view.session.name);
			tab.append(activate, close);
			tab.addEventListener('auxclick', (event) => {
				if (event.button === 1) {
					event.preventDefault();
					closeTab(view);
				}
			});
			tab.addEventListener('contextmenu', (event) => contextMenu(event, view));
			tab.addEventListener('dragstart', (event) => {
				tabDragId = view.session.id;
				event.dataTransfer?.setData('text/x-vibeos-terminal-tab', view.session.id);
				if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
			});
			tab.addEventListener('dragover', (event) => {
				if (!tabDragId || tabDragId === view.session.id) return;
				event.preventDefault();
				tab.classList.add('vo-drag-over');
			});
			tab.addEventListener('dragleave', () => tab.classList.remove('vo-drag-over'));
			tab.addEventListener('drop', (event) => {
				event.preventDefault();
				const from = order.findIndex((item) => item.session.id === tabDragId);
				const to = order.indexOf(view);
				tabDragId = null;
				reorder(from, to);
			});
			tab.addEventListener('dragend', () => {
				tabDragId = null;
				for (const item of tabStrip.querySelectorAll('.vo-drag-over')) item.classList.remove('vo-drag-over');
			});
			tabStrip.append(tab);
		}
		tabStrip.querySelector<HTMLElement>('.vo-current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	};
	const handleShortcut = (event: KeyboardEvent): boolean => {
		if (disposed || (event.target instanceof Element && event.target.closest('.vo-terminal-preferences')))
			return false;
		// Readline owns these chords when the shell itself has focus. Keep
		// the window's search controls and tab shortcuts outside the PTY.
		const shellInput = current()?.session.kind === 'shell' &&
			event.target instanceof Element && event.target.closest('.xterm') !== null;
		if (event.key === 'Escape') {
			if (popup) {
				hideMenu();
				return true;
			}
			if (!searchBar.hidden) {
				searchBar.hidden = true;
				activeTerminal()?.focus();
				return true;
			}
			return false;
		}
			if (
				(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) &&
				!event.ctrlKey && !event.altKey && !event.metaKey
			) {
				const targetTab = event.target instanceof Element ? event.target.closest<HTMLElement>('.vo-terminal-tab') : null;
				const view = targetTab ? order.find((item) => item.session.id === targetTab.dataset.sessionId) : undefined;
				const target = targetTab ?? current()?.container ?? terminalArea;
				const bounds = target.getBoundingClientRect();
				contextMenu(
					new MouseEvent('contextmenu', {
						bubbles: true,
						cancelable: true,
						clientX: bounds.left + bounds.width / 2,
						clientY: bounds.top + bounds.height / 2,
						view: window,
					}),
					view
				);
				return true;
			}
		if (event.key === 'F10') {
			prefs.menubar = !prefs.menubar;
			persist();
			return true;
		}
		if (event.key === 'F11') {
			fullscreenWindow();
			return true;
		}
		if (event.key === 'F1') {
			help();
			return true;
		}
		if (event.altKey && !event.ctrlKey && /^[1-9]$/.test(event.key)) {
			if (shellInput) return false;
			const view = order[Number(event.key) - 1];
			if (view) focusTab(view.session.id);
			return !!view;
		}
		if (!event.ctrlKey || event.altKey || event.metaKey) return false;
		const lower = event.key.toLowerCase();
		if (event.shiftKey) {
			if (lower === 't') {
				newTab();
				return true;
			}
			if (lower === 'n') {
				createTerminalWindow(api, current()?.session.kind ?? preferred);
				return true;
			}
			if (lower === 'w') {
				closeTab();
				return true;
			}
			if (lower === 'q') {
				currentWindow.close();
				return true;
			}
			if (lower === 'd') {
				undoClose();
				return true;
			}
			if (lower === 's') {
				setTitle();
				return true;
			}
			if (lower === 'f') {
				showSearch();
				return true;
			}
			if (lower === 'c') {
				copy();
				return true;
			}
			if (lower === 'v') {
				paste();
				return true;
			}
			if (lower === 'a') {
				activeTerminal()?.selectAll();
				return true;
			}
			if (event.key === 'PageUp') {
				const index = order.findIndex((item) => item.session.id === activeId);
				reorder(index, Math.max(0, index - 1));
				return true;
			}
			if (event.key === 'PageDown') {
				const index = order.findIndex((item) => item.session.id === activeId);
				reorder(index, Math.min(order.length - 1, index + 1));
				return true;
			}
			if (lower === 'g') {
				find(true);
				return true;
			}
		} else {
			if (event.key === 'PageUp') {
				switchBy(-1);
				return true;
			}
			if (event.key === 'PageDown') {
				switchBy(1);
				return true;
			}
			if (lower === 'g') {
				if (shellInput) return false;
				find();
				return true;
			}
			if (lower === '0') {
				prefs.fontSize = defaults.fontSize;
				persist();
				return true;
			}
			if (lower === '+' || lower === '=' || lower === 'add') {
				prefs.fontSize = Math.min(28, prefs.fontSize + 1);
				persist();
				return true;
			}
			if (lower === '-' || lower === 'subtract') {
				prefs.fontSize = Math.max(9, prefs.fontSize - 1);
				persist();
				return true;
			}
		}
		return false;
	};
	const keydown = (event: KeyboardEvent): void => {
		const isFirefox = typeof navigator !== 'undefined' && navigator.userAgent.includes('Firefox');
		if (
			isFirefox &&
			event.ctrlKey &&
			event.shiftKey &&
			!event.altKey &&
			!event.metaKey &&
			event.key.toLowerCase() === 'v' &&
			!(event.target instanceof Element && event.target.closest('.vo-terminal-preferences'))
		) {
			const view = current();
			if (view && !view.session.readOnly) {
				const target = event.target as HTMLElement | null;
				const inSearchOrInput = target instanceof HTMLInputElement || (target instanceof HTMLTextAreaElement && !target.classList.contains('xterm-helper-textarea'));
				if (!inSearchOrInput) {
					if (!(target instanceof HTMLTextAreaElement)) view.terminal.focus();
					awaitingNativePaste = true;
					if (pasteFallbackTimer !== undefined) clearTimeout(pasteFallbackTimer);
					pasteFallbackTimer = window.setTimeout(() => {
						pasteFallbackTimer = undefined;
						if (!awaitingNativePaste) return;
						awaitingNativePaste = false;
						paste();
					}, 50);
					// Stop propagation so xterm.js does not emit ^V, but do not call
					// preventDefault() so Firefox fires its native paste event.
					event.stopPropagation();
					return;
				}
			}
		}
		if (handleShortcut(event)) {
			event.preventDefault();
			event.stopPropagation();
		}
	};
	let awaitingNativePaste = false;
	let pasteFallbackTimer: number | undefined;
	const onPaste = (event: ClipboardEvent): void => {
		if (pasteFallbackTimer !== undefined) {
			clearTimeout(pasteFallbackTimer);
			pasteFallbackTimer = undefined;
		}
		awaitingNativePaste = false;
		const target = event.target as HTMLElement | null;
		if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target?.isContentEditable) return;
		const view = current();
		if (!view || view.session.readOnly) return;
		const text = event.clipboardData?.getData('text/plain');
		if (text !== undefined) {
			event.preventDefault();
			view.terminal.paste(text);
		}
	};
	const dismissMenu = (event: Event): void => {
		if (popup && event.target instanceof Node && !popup.contains(event.target) && !menubar.contains(event.target))
			hideMenu();
	};
	const dismissOnEscape = (event: KeyboardEvent): void => {
		if (popup && event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			hideMenu();
		}
	};
	const onGlobalDismiss = (event: Event): void => {
		const source = (event as CustomEvent<{ source?: unknown }>).detail?.source;
		if (popup && source !== popup) hideMenu();
	};
	const win = api.openWindow({
		title,
		appId: preferred === 'node' ? 'terminal' : 'shell',
		icon: iconUrl('apps/24/bash.png'),
		width: 820,
		height: 540,
		minWidth: 410,
		minHeight: 260,
		position: 'center',
		render(window: DesktopWindow) {
			currentWindow = window;
			terminalRoot = dom('section', 'vo-terminal');
			terminalRoot.dataset.theme = prefs.theme;
			menubar = dom('nav', 'vo-terminal-menubar');
			menubar.setAttribute('role', 'menubar');
			for (const name of ['File', 'Edit', 'View', 'Terminal', 'Tabs', 'Help'] as MenuName[]) {
				const button = label(name, () => showMenu(name, button), 'vo-terminal-menu-trigger');
				button.dataset.menu = name;
				button.setAttribute('role', 'menuitem');
				button.setAttribute('aria-haspopup', 'menu');
				button.setAttribute('aria-expanded', 'false');
				button.addEventListener('pointerenter', () => {
					if (openMenu && openMenu !== name) showMenu(name, button);
				});
				menubar.append(button);
			}
			toolbar = dom('div', 'vo-terminal-toolbar');
			for (const [name, callback] of [
				['New Tab', () => newTab()],
				['New Window', () => createTerminalWindow(api, current()?.session.kind ?? preferred)],
				['Copy', copy],
				['Paste', paste],
				['Find', showSearch],
				['Previous Tab', () => switchBy(-1)],
				['Next Tab', () => switchBy(1)],
				['Preferences', openPreferences],
			] as const) {
				toolbar.append(label(name, callback, 'vo-terminal-tool'));
			}
			const stripWrapper = dom('div', 'vo-terminal-tabstrip');
			tabStrip = dom('div', 'vo-terminal-tabs');
			tabStrip.setAttribute('role', 'tablist');
			tabStrip.setAttribute('aria-label', 'Terminal tabs');
			const newTabButton = label('+', () => newTab(), 'vo-terminal-tab-add');
			newTabButton.title = 'Open Tab (Ctrl+Shift+T)';
			stripWrapper.append(tabStrip, newTabButton);
			searchBar = dom('div', 'vo-terminal-search');
			searchBar.hidden = true;
			searchInput = dom('input', 'vo-terminal-search-input');
			searchInput.type = 'search';
			searchInput.placeholder = 'Find in terminal';
			searchInput.setAttribute('aria-label', 'Find in terminal');
			searchInput.addEventListener('input', () => {
				if (searchInput.value) current()?.search.findNext(searchInput.value, { incremental: true });
			});
			searchInput.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					event.preventDefault();
					find(event.shiftKey);
				}
			});
			searchBar.append(
				dom('span', '', 'Find:'),
				searchInput,
				label('Previous', () => find(true), 'vo-terminal-search-button'),
				label('Next', () => find(), 'vo-terminal-search-button'),
				label(
					'×',
					() => {
						searchBar.hidden = true;
						activeTerminal()?.focus();
					},
					'vo-terminal-search-close'
				)
			);
			terminalArea = dom('div', 'vo-terminal-screen');
			terminalArea.addEventListener('contextmenu', (event) => contextMenu(event));
			errorBox = dom('div', 'vo-terminal-error');
			errorBox.hidden = true;
			terminalRoot.append(menubar, toolbar, stripWrapper, searchBar, terminalArea, errorBox);
			window.content.append(terminalRoot);
			window.content.classList.add('vo-terminal-window-content');
			persist();
			terminalRoot.addEventListener('keydown', keydown, true);
			terminalRoot.addEventListener('paste', onPaste, true);
			document.addEventListener('pointerdown', dismissMenu, true);
			document.addEventListener('mousedown', dismissMenu, true);
			document.addEventListener('contextmenu', dismissMenu, true);
			globalThis.addEventListener('keydown', dismissOnEscape, true);
			globalThis.addEventListener('blur', hideMenu);
			globalThis.addEventListener('resize', hideMenu);
			globalThis.addEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
			if (transferred) addView(transferred);
			else newTab(preferred);
			return () => {
				disposed = true;
				hideMenu();
				for (const view of [...order]) {
					view.dispose();
					terminateSession(view.session);
				}
				order.length = 0;
				if (pasteFallbackTimer !== undefined) {
					clearTimeout(pasteFallbackTimer);
					pasteFallbackTimer = undefined;
				}
				terminalRoot.removeEventListener('keydown', keydown, true);
				terminalRoot.removeEventListener('paste', onPaste, true);
				document.removeEventListener('pointerdown', dismissMenu, true);
				document.removeEventListener('mousedown', dismissMenu, true);
				document.removeEventListener('contextmenu', dismissMenu, true);
				globalThis.removeEventListener('keydown', dismissOnEscape, true);
				globalThis.removeEventListener('blur', hideMenu);
				globalThis.removeEventListener('resize', hideMenu);
				globalThis.removeEventListener('vibeos:dismiss-context-menus', onGlobalDismiss);
				void Promise.allSettled([...pending]);
			};
		},
	});
	return win;
};

export const openShellTerminal = (api: DesktopAPI, cwd = KERNEL_WORKSPACE): void => {
	createTerminalWindow(api, 'shell', undefined, cwd);
};
export const openNodeTerminal = (api: DesktopAPI): void => {
	createTerminalWindow(api, 'node');
};
