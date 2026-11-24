import type { DesktopAPI } from './types';
import { assetUrl } from './types';
import './mouse.css';

export type MouseTheme = 'kittydog' | 'tango' | 'system';

export interface MouseSettings {
	theme: MouseTheme;
	speed: number;
	size: number;
}

const storageKey = 'vibeos.mouse.settings';
const themes: Array<{id: MouseTheme; name: string; note: string; preview: string}> = [
	{id: 'kittydog', name: 'Kittydog Crystal', note: 'Colorful crystal pointer', preview: '/cursors/kittydog/left_ptr.png'},
	{id: 'tango', name: 'Tango Classic', note: 'Original vibeOS cursors', preview: '/cursors/tango/pointer.png'},
	{id: 'system', name: 'System Default', note: 'Use your browser pointer', preview: '/tango/devices/32/input-mouse.png'},
];

export const readMouseSettings = (): MouseSettings => {
	const defaults: MouseSettings = {theme: 'kittydog', speed: 1, size: 32};
	try {
		const value: unknown = JSON.parse(localStorage.getItem(storageKey) || 'null');
		if(value === null || typeof value !== 'object')return defaults;
		const record = value as Record<string, unknown>;
		const theme = themes.some((item) => item.id === record.theme) ? record.theme as MouseTheme : defaults.theme;
		const storedSpeed = typeof record.speed === 'number' ? record.speed : record.sensitivity;
		const speed = typeof storedSpeed === 'number' && Number.isFinite(storedSpeed)
			? Math.min(2, Math.max(0.5, storedSpeed)) : defaults.speed;
		const size = typeof record.size === 'number' && Number.isFinite(record.size)
			? Math.min(64, Math.max(16, Math.round(record.size))) : defaults.size;
		return {theme, speed, size};
	} catch {
		return defaults;
	}
};

export const saveMouseSettings = (settings: MouseSettings): void => {
	try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* storage unavailable */ }
	window.dispatchEvent(new CustomEvent<MouseSettings>('vibeos:mouse-changed', {detail: settings}));
};

const cursorFiles: Record<Exclude<MouseTheme, 'system'>, Record<string, string>> = {
	kittydog: {
		default: 'left_ptr', pointer: 'hand2', text: 'text', grab: 'grab', grabbing: 'grabbing',
		help: 'help', ew: 'ew-resize', ns: 'ns-resize', nesw: 'nesw-resize', nwse: 'nwse-resize',
	},
	tango: {
		default: 'pointer', pointer: 'link', text: 'text', grab: 'move', grabbing: 'move',
		help: 'help', ew: 'horz', ns: 'vert', nesw: 'dgn2', nwse: 'dgn1',
	},
};
// Each cursor's hotspot in its 32x32 image, as the theme defines it: Kittydog's
// from public/cursors/kittydog/hotspots.json (read from its Xcursor files),
// Tango's from the ICONDIRENTRY hotspot of tango/cursor/<name>.cur. A hotspot
// that is off by a few pixels makes every click land beside the tip.
const hotSpots: Record<Exclude<MouseTheme, 'system'>, Record<string, [number, number]>> = {
	kittydog: {
		default: [0, 0], pointer: [0, 0], text: [15, 15], grab: [0, 0], grabbing: [15, 15],
		help: [0, 0], ew: [14, 15], ns: [15, 17], nesw: [16, 14], nwse: [16, 14],
	},
	tango: {
		default: [3, 4], pointer: [6, 2], text: [11, 12], grab: [11, 11], grabbing: [11, 11],
		help: [3, 4], ew: [11, 11], ns: [11, 11], nesw: [11, 11], nwse: [11, 11],
	},
};
const cachedCursors = new Map<string, string>();
let cursorUpdate = 0;
const scaleCursor = (theme: Exclude<MouseTheme, 'system'>, file: string, size: number, hotSpot: [number, number]): Promise<string> => {
	const key = [theme, file, size].join(':');
	const cached = cachedCursors.get(key);
	if(cached)return Promise.resolve(cached);
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => {
			const canvas = document.createElement('canvas');
			canvas.width = size;
			canvas.height = size;
			const context = canvas.getContext('2d');
			if(!context){reject(Error('Unable to draw cursor'));return;}
			context.drawImage(image, 0, 0, size, size);
			const [x, y] = hotSpot;
			const hx = Math.min(size - 1, Math.round(x * size / 32));
			const hy = Math.min(size - 1, Math.round(y * size / 32));
			const value = 'url("' + canvas.toDataURL('image/png') + '") ' + hx + ' ' + hy + ', auto';
			cachedCursors.set(key, value);
			resolve(value);
		};
		image.onerror = () => reject(Error('Cannot load cursor'));
		image.src = assetUrl('/cursors/' + theme + '/' + file + '.png');
	});
};

// the desktop root, and the page's root element for the popups and overlays
// attached to the body (window menus, the docklike preview): they are outside
// the desktop root but use the same themed cursors
const cursorTargets = (root: HTMLElement): HTMLElement[] =>
	root === document.documentElement ? [root] : [root, document.documentElement];

export const applyMouseSettings = (root: HTMLElement, settings: MouseSettings): void => {
	root.dataset.cursorTheme = settings.theme;
	root.style.setProperty('--vo-cursor-speed', String(settings.speed));
	root.style.setProperty('--vo-cursor-size', String(settings.size));
	const generation = ++cursorUpdate;
	if(settings.theme === 'system'){
		// every themed rule falls back to the browser's own cursor
		for(const kind of Object.keys(hotSpots.kittydog))
			for(const target of cursorTargets(root))target.style.removeProperty('--vo-cursor-' + kind);
		return;
	}
	for(const [kind, file] of Object.entries(cursorFiles[settings.theme])){
		void scaleCursor(settings.theme, file, settings.size, hotSpots[settings.theme][kind]).then(value => {
			if(generation === cursorUpdate && root.dataset.cursorTheme === settings.theme)
				for(const target of cursorTargets(root))target.style.setProperty('--vo-cursor-' + kind, value);
		}).catch(() => {});
	}
};

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if(className)node.className = className;
	if(text)node.textContent = text;
	return node;
};

export function openMouseSettings(api: DesktopAPI): void {
	api.openWindow({
		title: 'Mouse and Touchpad',
		icon: 'devices/24/input-mouse.png',
		width: 490,
		height: 390,
		minWidth: 380,
		minHeight: 320,
		render(win) {
			const settings = readMouseSettings();
			const root = create('div', 'vo-mouse-settings');
			const heading = create('h2', '', 'Pointer theme');
			const cards = create('div', 'vo-mouse-theme-list');
			const selected: HTMLInputElement[] = [];
			const previews: HTMLImageElement[] = [];
			for(const item of themes) {
				const card = create('label', 'vo-mouse-theme-card');
				const input = create('input');
				input.type = 'radio';
				input.name = 'vibeos-mouse-theme-' + win.element.dataset.windowId;
				input.value = item.id;
				input.checked = settings.theme === item.id;
				const preview = create('img', 'vo-mouse-theme-icon');
				preview.src = assetUrl(item.preview);
				preview.alt = `${item.name} mouse pointer`;
				const name = create('span', 'vo-mouse-theme-label', item.name);
				name.append(create('small', '', item.note));
				card.append(input, preview, name);
				input.addEventListener('change', () => {
					if(!input.checked)return;
					settings.theme = item.id;
					saveMouseSettings(settings);
					updatePreview();
				});
				cards.append(card);
				selected.push(input);
				previews.push(preview);
			}
			const previewArea = create('div', 'vo-mouse-preview');
			previewArea.setAttribute('tabindex', '0');
			previewArea.setAttribute('aria-label', 'Test the selected mouse pointer here');
			const previewIcon = create('img', 'vo-mouse-preview-icon');
			const previewText = create('div', '', 'Move your pointer over this area to preview the selected theme');
			previewArea.append(previewIcon, previewText);
			const speedRow = create('div', 'vo-mouse-speed');
			const speedLabel = create('label', 'vo-mouse-speed-label', 'Cursor speed');
			const speedRange = create('input');
			speedRange.type = 'range';
			speedRange.min = '50';
			speedRange.max = '200';
			speedRange.step = '5';
			speedRange.value = String(Math.round(settings.speed * 100));
			speedRange.id = `vo-mouse-speed-${win.element.dataset.windowId}`;
			speedLabel.htmlFor = speedRange.id;
			const speedValue = create('output', 'vo-mouse-speed-value');
			const updateSpeed = () => {
				settings.speed = Number(speedRange.value) / 100;
				speedValue.textContent = `${settings.speed.toFixed(2)}×`;
				saveMouseSettings(settings);
			};
			speedRange.addEventListener('input', updateSpeed);
			speedValue.textContent = `${settings.speed.toFixed(2)}×`;
			speedRow.append(speedLabel, speedRange, speedValue);
			const sizeRow = create('div', 'vo-mouse-speed');
			const sizeLabel = create('label', 'vo-mouse-speed-label', 'Cursor size');
			const sizeRange = create('input');
			sizeRange.type = 'range';
			sizeRange.min = '16';
			sizeRange.max = '64';
			sizeRange.step = '4';
			sizeRange.value = String(settings.size);
			sizeRange.id = `vo-mouse-size-${win.element.dataset.windowId}`;
			sizeLabel.htmlFor = sizeRange.id;
			const sizeValue = create('output', 'vo-mouse-speed-value', `${settings.size}px`);
			sizeRange.addEventListener('input', () => {
				settings.size = Number(sizeRange.value);
				sizeValue.textContent = `${settings.size}px`;
				saveMouseSettings(settings);
				updatePreview();
			});
			sizeRow.append(sizeLabel, sizeRange, sizeValue);
			const note = create('p', 'vo-mouse-limitation', 'Size changes the vibeOS cursor. Speed changes desktop window movement; browser security prevents sites from changing physical mouse speed.');
			const reset = create('button', 'vo-mouse-reset', 'Restore defaults');
			reset.type = 'button';
			reset.addEventListener('click', () => {
				settings.theme = 'kittydog';
				settings.speed = 1;
				settings.size = 32;
				speedRange.value = '100';
				speedValue.textContent = '1.00×';
				sizeRange.value = '32';
				sizeValue.textContent = '32px';
				saveMouseSettings(settings);
				updatePreview();
			});
			const updatePreview = () => {
				for(const input of selected)input.checked = input.value === settings.theme;
				previewArea.dataset.cursorTheme = settings.theme;
				previewArea.style.setProperty('--vo-preview-size', `${settings.size}px`);
				previewIcon.style.width = `${settings.size}px`;
				previewIcon.style.height = `${settings.size}px`;
				previewIcon.src = assetUrl(themes.find((item) => item.id === settings.theme)?.preview ?? themes[0].preview);
			};
			root.append(heading, cards, create('h2', '', 'Preview'), previewArea, speedRow, sizeRow, note, reset);
			win.content.append(root);
			updatePreview();
		},
	});
}
