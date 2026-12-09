import type { DesktopAPI } from './types';
import { assetUrl } from './types';
import { xfconf, acceptedCursorThemeNames } from './xfconf';
import type { CursorThemeName } from './xfconf';
import {
	applyCursorTheme,
	cursorThemeCatalog,
	getCursorThemeIconUrl,
	getCursorThemePreviewItems,
	normalizeCursorThemeId,
} from './cursorTheme';
import type { CursorThemeId } from './cursorTheme';
import './mouse.css';

export type MouseTheme = CursorThemeName;

export interface MouseSettings {
	theme: MouseTheme;
	speed: number;
	size: number;
}

const storageKey = 'vibeos.mouse.settings';

export const readMouseSettings = (): MouseSettings => {
	const defaults: MouseSettings = {
		theme: xfconf.getProperty('xsettings', '/Gtk/CursorThemeName'),
		speed: xfconf.getProperty('xsettings', '/Mouse/Speed'),
		size: xfconf.getProperty('xsettings', '/Gtk/CursorThemeSize'),
	};
	try {
		const value: unknown = JSON.parse(localStorage.getItem(storageKey) || 'null');
		if (value === null || typeof value !== 'object') return defaults;
		const record = value as Record<string, unknown>;
		const rawTheme = typeof record.theme === 'string' ? record.theme : defaults.theme;
		const theme = (acceptedCursorThemeNames as readonly string[]).includes(rawTheme)
			? (rawTheme as MouseTheme)
			: defaults.theme;
		const storedSpeed = typeof record.speed === 'number' ? record.speed : record.sensitivity;
		const speed =
			typeof storedSpeed === 'number' && Number.isFinite(storedSpeed)
				? Math.min(2, Math.max(0.5, storedSpeed))
				: defaults.speed;
		const size =
			typeof record.size === 'number' && Number.isFinite(record.size)
				? Math.min(64, Math.max(16, Math.round(record.size)))
				: defaults.size;
		return { theme, speed, size };
	} catch {
		return defaults;
	}
};

export const saveMouseSettings = (settings: MouseSettings): void => {
	try {
		localStorage.setItem(storageKey, JSON.stringify(settings));
	} catch {
		/* storage unavailable */
	}
	window.dispatchEvent(new CustomEvent<MouseSettings>('vibeos:mouse-changed', { detail: settings }));
};

export const applyMouseSettings = (root: HTMLElement, settings: MouseSettings): void => {
	root.style.setProperty('--vo-cursor-speed', String(settings.speed));
	void applyCursorTheme(settings.theme, settings.size);
};

const create = <K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className?: string,
	text?: string,
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
};

interface SpinButtonHandle {
	root: HTMLDivElement;
	input: HTMLInputElement;
	setValue(value: number): void;
	setDisabled(disabled: boolean): void;
}

const createSpinButton = (opts: {
	id: string;
	min: number;
	max: number;
	step: number;
	value: number;
	onChange: (value: number) => void;
}): SpinButtonHandle => {
	const root = create('div', 'vo-mouse-spin');
	const input = create('input', 'vo-mouse-spin-input');
	input.type = 'number';
	input.id = opts.id;
	input.min = String(opts.min);
	input.max = String(opts.max);
	input.step = String(opts.step);
	input.value = String(opts.value);

	const dec = create('button', 'vo-mouse-spin-btn', '-');
	dec.type = 'button';
	dec.setAttribute('aria-label', 'Decrease');

	const inc = create('button', 'vo-mouse-spin-btn', '+');
	inc.type = 'button';
	inc.setAttribute('aria-label', 'Increase');

	const clamp = (raw: number): number => {
		const finite = Number.isFinite(raw) ? raw : opts.min;
		return Math.min(opts.max, Math.max(opts.min, Math.round(finite)));
	};

	const commit = (next: number): void => {
		const clamped = clamp(next);
		input.value = String(clamped);
		opts.onChange(clamped);
	};

	dec.addEventListener('click', () => commit(Number(input.value) - opts.step));
	inc.addEventListener('click', () => commit(Number(input.value) + opts.step));
	input.addEventListener('change', () => commit(Number(input.value)));
	input.addEventListener('input', () => {
		const parsed = Number(input.value);
		if (Number.isFinite(parsed) && parsed >= opts.min && parsed <= opts.max) {
			opts.onChange(Math.round(parsed));
		}
	});

	root.append(input, dec, inc);
	return {
		root,
		input,
		setValue(value: number) {
			input.value = String(clamp(value));
		},
		setDisabled(disabled: boolean) {
			input.disabled = disabled;
			dec.disabled = disabled;
			inc.disabled = disabled;
		},
	};
};

type DeviceKey = 'Virtual_core_pointer' | 'Touchpad';

const deviceOptions: ReadonlyArray<{ key: DeviceKey; label: string }> = [
	{ key: 'Virtual_core_pointer', label: 'Virtual core pointer' },
	{ key: 'Touchpad', label: 'Touchpad' },
];

export function openMouseSettings(api: DesktopAPI): void {
	api.openWindow({
		title: 'Mouse and Touchpad',
		icon: 'devices/24/input-mouse.png',
		width: 500,
		height: 440,
		minWidth: 420,
		minHeight: 380,
		render(win) {
			const uid = win.element.dataset.windowId ?? String(Date.now());
			const dialog = create('div', 'vo-mouse-settings vo-mouse-dialog');
			const notebook = create('div', 'vo-mouse-notebook');
			const tabBar = create('div', 'vo-mouse-tabs');
			tabBar.setAttribute('role', 'tablist');
			const pageHost = create('div', 'vo-mouse-pages');

			// --- Tab 1: Devices ---
			const devicesPage = create('div', 'vo-mouse-page vo-mouse-devices-page');
			devicesPage.setAttribute('role', 'tabpanel');

			let activeDevice: DeviceKey = 'Virtual_core_pointer';

			const deviceHeader = create('div', 'vo-mouse-device-header');
			const deviceLabel = create('label', 'vo-mouse-field-label', 'Device:');
			const deviceSelect = create('select', 'vo-mouse-select');
			deviceSelect.id = `vo-mouse-device-${uid}`;
			deviceLabel.htmlFor = deviceSelect.id;
			for (const opt of deviceOptions) {
				const option = create('option', '', opt.label);
				option.value = opt.key;
				deviceSelect.append(option);
			}

			const enableWrap = create('label', 'vo-mouse-switch-wrap');
			enableWrap.title = 'Enable this device';
			const enableInput = create('input', 'vo-mouse-switch-input');
			enableInput.type = 'checkbox';
			enableInput.setAttribute('role', 'switch');
			enableInput.setAttribute('aria-label', 'Enable this device');
			const enableTrack = create('span', 'vo-mouse-switch-track');
			const enableText = create('span', 'vo-mouse-switch-label', 'Enable this device');
			enableWrap.append(enableInput, enableTrack, enableText);

			deviceHeader.append(deviceLabel, deviceSelect, enableWrap);

			// Buttons section
			const buttonsSection = create('section', 'vo-mouse-section');
			buttonsSection.append(create('h3', 'vo-mouse-section-title', 'Buttons'));
			const buttonsBody = create('div', 'vo-mouse-section-body');

			const handedRow = create('div', 'vo-mouse-radio-row');
			const rightLabel = create('label', 'vo-mouse-check');
			const rightRadio = create('input');
			rightRadio.type = 'radio';
			rightRadio.name = `vo-mouse-handed-${uid}`;
			rightRadio.value = 'right';
			rightLabel.append(rightRadio, create('span', '', 'Right-handed'));

			const leftLabel = create('label', 'vo-mouse-check');
			const leftRadio = create('input');
			leftRadio.type = 'radio';
			leftRadio.name = `vo-mouse-handed-${uid}`;
			leftRadio.value = 'left';
			leftLabel.append(leftRadio, create('span', '', 'Left-handed'));
			handedRow.append(rightLabel, leftLabel);

			const reverseLabel = create('label', 'vo-mouse-check');
			reverseLabel.title = 'When selected, the scroll wheel will work in the opposite direction';
			const reverseCheck = create('input');
			reverseCheck.type = 'checkbox';
			reverseLabel.append(reverseCheck, create('span', '', 'Reverse scroll direction'));

			buttonsBody.append(handedRow, reverseLabel);
			buttonsSection.append(buttonsBody);

			// Pointer Speed section
			const speedSection = create('section', 'vo-mouse-section');
			speedSection.append(create('h3', 'vo-mouse-section-title', 'Pointer Speed'));
			const speedBody = create('div', 'vo-mouse-section-body vo-mouse-speed-grid');

			const accelLabel = create('label', 'vo-mouse-field-label', 'Acceleration:');
			accelLabel.title = "The factor at which the pointer's speed will increase as the mouse is moved";
			const accelControl = create('div', 'vo-mouse-scale-wrap');
			const accelRange = create('input', 'vo-mouse-range');
			accelRange.type = 'range';
			accelRange.min = '0';
			accelRange.max = '10';
			accelRange.step = '0.1';
			accelRange.id = `vo-mouse-accel-${uid}`;
			accelLabel.htmlFor = accelRange.id;
			const accelTicks = create('div', 'vo-mouse-ticks');
			for (const tick of ['0', '2', '4', '6', '8', '10']) accelTicks.append(create('span', '', tick));
			accelControl.append(accelRange, accelTicks);
			const accelValue = create('output', 'vo-mouse-scale-value');

			const sensLabel = create('label', 'vo-mouse-field-label', 'Sensitivity:');
			sensLabel.title = 'The number of pixels the pointer must move in a short time before it starts accelerating';
			const sensControl = create('div', 'vo-mouse-scale-wrap');
			const sensRange = create('input', 'vo-mouse-range');
			sensRange.type = 'range';
			sensRange.min = '1';
			sensRange.max = '30';
			sensRange.step = '1';
			sensRange.id = `vo-mouse-sens-${uid}`;
			sensLabel.htmlFor = sensRange.id;
			const sensTicks = create('div', 'vo-mouse-ticks');
			for (const tick of ['1', '10', '20', '30']) sensTicks.append(create('span', '', tick));
			sensControl.append(sensRange, sensTicks);
			const sensValue = create('output', 'vo-mouse-scale-value');

			const resetRow = create('div', 'vo-mouse-reset-row');
			const resetBtn = create('button', 'vo-mouse-btn vo-mouse-reset', 'Reset to Defaults');
			resetBtn.type = 'button';
			resetBtn.title = 'Set the acceleration and sensitivity for the selected device to the default values';
			resetRow.append(resetBtn);

			speedBody.append(accelLabel, accelControl, accelValue, sensLabel, sensControl, sensValue);
			speedSection.append(speedBody, resetRow);

			devicesPage.append(deviceHeader, buttonsSection, speedSection);

			const syncDeviceUi = (): void => {
				const enabled = xfconf.getProperty('pointers', `/${activeDevice}/Enabled`);
				const rightHanded = xfconf.getProperty('pointers', `/${activeDevice}/RightHanded`);
				const reverseScroll = xfconf.getProperty('pointers', `/${activeDevice}/ReverseScrolling`);
				const accel = xfconf.getProperty('pointers', `/${activeDevice}/Acceleration`);
				const threshold = xfconf.getProperty('pointers', `/${activeDevice}/Threshold`);

				enableInput.checked = enabled;
				rightRadio.checked = rightHanded;
				leftRadio.checked = !rightHanded;
				reverseCheck.checked = reverseScroll;
				accelRange.value = String(accel);
				accelValue.textContent = accel.toFixed(1);
				sensRange.value = String(threshold);
				sensValue.textContent = `${threshold} px`;

				const disabled = !enabled;
				rightRadio.disabled = disabled;
				leftRadio.disabled = disabled;
				reverseCheck.disabled = disabled;
				accelRange.disabled = disabled;
				sensRange.disabled = disabled;
				resetBtn.disabled = disabled;
				buttonsSection.classList.toggle('is-disabled', disabled);
				speedSection.classList.toggle('is-disabled', disabled);
			};

			deviceSelect.addEventListener('change', () => {
				activeDevice = deviceSelect.value as DeviceKey;
				syncDeviceUi();
			});
			enableInput.addEventListener('change', () => {
				xfconf.setProperty('pointers', `/${activeDevice}/Enabled`, enableInput.checked);
				syncDeviceUi();
			});
			rightRadio.addEventListener('change', () => {
				if (rightRadio.checked) xfconf.setProperty('pointers', `/${activeDevice}/RightHanded`, true);
			});
			leftRadio.addEventListener('change', () => {
				if (leftRadio.checked) xfconf.setProperty('pointers', `/${activeDevice}/RightHanded`, false);
			});
			reverseCheck.addEventListener('change', () => {
				xfconf.setProperty('pointers', `/${activeDevice}/ReverseScrolling`, reverseCheck.checked);
			});
			accelRange.addEventListener('input', () => {
				const value = Number(accelRange.value);
				accelValue.textContent = value.toFixed(1);
				xfconf.setProperty('pointers', `/${activeDevice}/Acceleration`, value);
				// Keep vibeOS desktop drag speed synced with pointer acceleration.
				const mappedSpeed = Math.min(2, Math.max(0.5, Number((0.5 + (value / 10) * 1.5).toFixed(2))));
				xfconf.setProperty('xsettings', '/Mouse/Speed', mappedSpeed);
			});
			sensRange.addEventListener('input', () => {
				const value = Math.round(Number(sensRange.value));
				sensValue.textContent = `${value} px`;
				xfconf.setProperty('pointers', `/${activeDevice}/Threshold`, value);
			});
			resetBtn.addEventListener('click', () => {
				xfconf.setProperty('pointers', `/${activeDevice}/Acceleration`, 2);
				xfconf.setProperty('pointers', `/${activeDevice}/Threshold`, 4);
				xfconf.setProperty('xsettings', '/Mouse/Speed', 1);
				syncDeviceUi();
			});

			// --- Tab 2: Behavior ---
			const behaviorPage = create('div', 'vo-mouse-page vo-mouse-behavior-page');
			behaviorPage.setAttribute('role', 'tabpanel');

			const dndSection = create('section', 'vo-mouse-section');
			dndSection.append(create('h3', 'vo-mouse-section-title', 'Drag and Drop'));
			const dndBody = create('div', 'vo-mouse-section-body');
			const dndRow = create('div', 'vo-mouse-spin-row');
			const dndLabel = create('label', 'vo-mouse-field-label', 'Threshold:');
			dndLabel.htmlFor = `vo-mouse-dnd-${uid}`;
			const dndSpin = createSpinButton({
				id: `vo-mouse-dnd-${uid}`,
				min: 1,
				max: 100,
				step: 1,
				value: xfconf.getProperty('xsettings', '/Net/DndDragThreshold'),
				onChange(value) {
					xfconf.setProperty('xsettings', '/Net/DndDragThreshold', value);
				},
			});
			dndRow.append(dndLabel, dndSpin.root, create('span', 'vo-mouse-unit', 'px'));
			const dndDesc = create(
				'p',
				'vo-mouse-desc',
				'The number of pixels the pointer must move before a drag operation will start',
			);
			dndBody.append(dndRow, dndDesc);
			dndSection.append(dndBody);

			const dclickSection = create('section', 'vo-mouse-section');
			dclickSection.append(create('h3', 'vo-mouse-section-title', 'Double Click'));
			const dclickBody = create('div', 'vo-mouse-section-body');

			const timeRow = create('div', 'vo-mouse-spin-row');
			const timeLabel = create('label', 'vo-mouse-field-label', 'Time:');
			timeLabel.htmlFor = `vo-mouse-dclick-time-${uid}`;
			const timeSpin = createSpinButton({
				id: `vo-mouse-dclick-time-${uid}`,
				min: 100,
				max: 2000,
				step: 10,
				value: xfconf.getProperty('xsettings', '/Net/DoubleClickTime'),
				onChange(value) {
					xfconf.setProperty('xsettings', '/Net/DoubleClickTime', value);
				},
			});
			timeRow.append(timeLabel, timeSpin.root, create('span', 'vo-mouse-unit', 'ms'));
			const timeDesc = create(
				'p',
				'vo-mouse-desc',
				'Two mouse clicks in less than this length of time (in milliseconds) will be considered a double click',
			);

			const distRow = create('div', 'vo-mouse-spin-row');
			const distLabel = create('label', 'vo-mouse-field-label', 'Distance:');
			distLabel.htmlFor = `vo-mouse-dclick-dist-${uid}`;
			const distSpin = createSpinButton({
				id: `vo-mouse-dclick-dist-${uid}`,
				min: 1,
				max: 100,
				step: 1,
				value: xfconf.getProperty('xsettings', '/Net/DoubleClickDistance'),
				onChange(value) {
					xfconf.setProperty('xsettings', '/Net/DoubleClickDistance', value);
				},
			});
			distRow.append(distLabel, distSpin.root, create('span', 'vo-mouse-unit', 'px'));
			const distDesc = create(
				'p',
				'vo-mouse-desc',
				'The mouse pointer cannot move farther than this distance between two clicks for them to be considered a double click',
			);

			dclickBody.append(timeRow, timeDesc, distRow, distDesc);
			dclickSection.append(dclickBody);
			behaviorPage.append(dndSection, dclickSection);

			// --- Tab 3: Theme (1:1 XFCE layout) ---
			const themePage = create('div', 'vo-mouse-page vo-mouse-theme-page');
			themePage.setAttribute('role', 'tabpanel');

			const themeSplit = create('div', 'vo-mouse-theme-split');

			// Left side: bordered scrollable list of all 6 cursor themes
			const themeListBox = create('div', 'vo-mouse-theme-listbox');
			themeListBox.setAttribute('role', 'listbox');
			themeListBox.setAttribute('aria-label', 'Cursor themes');
			themeListBox.tabIndex = 0;

			const themeRows = new Map<CursorThemeId, HTMLButtonElement>();
			let selectedTheme: CursorThemeId = normalizeCursorThemeId(
				xfconf.getProperty('xsettings', '/Gtk/CursorThemeName'),
			);
			let selectedSize = Math.min(48, Math.max(16, xfconf.getProperty('xsettings', '/Gtk/CursorThemeSize')));

			const selectTheme = (themeId: CursorThemeId): void => {
				selectedTheme = themeId;
				xfconf.setProperty('xsettings', '/Gtk/CursorThemeName', themeId);
				syncThemeSelection();
				void renderPreviewGrid();
			};

			for (const entry of cursorThemeCatalog) {
				const row = create('button', 'vo-mouse-theme-row');
				row.type = 'button';
				row.setAttribute('role', 'option');
				row.dataset.themeId = entry.id;

				const iconSlot = create('span', 'vo-mouse-theme-row-icon');
				if (entry.id !== 'Default') {
					const img = create('img');
					img.alt = '';
					img.draggable = false;
					iconSlot.append(img);
					void getCursorThemeIconUrl(entry.id).then((url) => {
						if (url) img.src = url;
					});
				}
				const label = create('span', 'vo-mouse-theme-row-name', entry.name);
				row.append(iconSlot, label);
				row.addEventListener('click', () => selectTheme(entry.id));
				themeListBox.append(row);
				themeRows.set(entry.id, row);
			}

			themeListBox.addEventListener('keydown', (event) => {
				if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
				event.preventDefault();
				const ids = cursorThemeCatalog.map((item) => item.id);
				const idx = ids.indexOf(selectedTheme);
				const nextIdx =
					event.key === 'ArrowDown' ? Math.min(ids.length - 1, idx + 1) : Math.max(0, idx - 1);
				if (nextIdx !== idx) selectTheme(ids[nextIdx]);
			});

			// Right side: Size + Preview
			const themeRight = create('div', 'vo-mouse-theme-right');

			const sizeSection = create('section', 'vo-mouse-section');
			sizeSection.append(create('h3', 'vo-mouse-section-title', 'Size'));
			const sizeBody = create('div', 'vo-mouse-section-body vo-mouse-size-row');
			const sizeLabel = create('label', 'vo-mouse-field-label', 'Cursor size:');
			sizeLabel.htmlFor = `vo-mouse-cursor-size-${uid}`;
			const sizeSpin = createSpinButton({
				id: `vo-mouse-cursor-size-${uid}`,
				min: 16,
				max: 48,
				step: 1,
				value: selectedSize,
				onChange(value) {
					selectedSize = value;
					xfconf.setProperty('xsettings', '/Gtk/CursorThemeSize', value);
					updatePreviewIconSize();
				},
			});
			sizeBody.append(sizeLabel, sizeSpin.root);
			sizeSection.append(sizeBody);

			const previewSection = create('section', 'vo-mouse-section vo-mouse-preview-section');
			previewSection.append(create('h3', 'vo-mouse-section-title', 'Preview'));
			const previewGrid = create('div', 'vo-mouse-preview-grid');
			previewGrid.setAttribute('aria-label', 'Cursor theme preview');
			previewSection.append(previewGrid);

			themeRight.append(sizeSection, previewSection);
			themeSplit.append(themeListBox, themeRight);
			themePage.append(themeSplit);

			const syncThemeSelection = (): void => {
				for (const [id, row] of themeRows) {
					const active = id === selectedTheme;
					row.classList.toggle('is-selected', active);
					row.setAttribute('aria-selected', String(active));
				}
			};

			const updatePreviewIconSize = (): void => {
				const displayPx = Math.min(36, Math.max(16, selectedSize));
				previewGrid.style.setProperty('--vo-preview-cursor-size', `${displayPx}px`);
			};

			let previewGeneration = 0;
			const renderPreviewGrid = async (): Promise<void> => {
				const gen = ++previewGeneration;
				updatePreviewIconSize();
				if (selectedTheme === 'Default') {
					previewGrid.textContent = '';
					previewGrid.classList.add('is-empty');
					previewGrid.append(create('span', 'vo-mouse-preview-empty', 'Using system default pointer'));
					return;
				}
				const items = await getCursorThemePreviewItems(selectedTheme);
				if (gen !== previewGeneration) return;
				previewGrid.classList.remove('is-empty');
				previewGrid.textContent = '';
				for (const item of items) {
					const cell = create('span', 'vo-mouse-preview-cell');
					cell.title = item.name;
					const img = create('img', 'vo-mouse-preview-cursor');
					img.src = item.url;
					img.alt = item.name;
					img.draggable = false;
					cell.append(img);
					previewGrid.append(cell);
				}
			};

			// --- Tabs wiring ---
			const tabDefs = [
				{ id: 'devices', label: 'Devices', page: devicesPage },
				{ id: 'behavior', label: 'Behavior', page: behaviorPage },
				{ id: 'theme', label: 'Theme', page: themePage },
			] as const;

			const tabButtons = new Map<string, HTMLButtonElement>();
			const activateTab = (tabId: string): void => {
				for (const tab of tabDefs) {
					const active = tab.id === tabId;
					tabButtons.get(tab.id)?.classList.toggle('is-active', active);
					tabButtons.get(tab.id)?.setAttribute('aria-selected', String(active));
					tab.page.hidden = !active;
				}
			};

			for (const tab of tabDefs) {
				const btn = create('button', 'vo-mouse-tab', tab.label);
				btn.type = 'button';
				btn.setAttribute('role', 'tab');
				btn.addEventListener('click', () => activateTab(tab.id));
				tabBar.append(btn);
				tabButtons.set(tab.id, btn);
				pageHost.append(tab.page);
			}

			notebook.append(tabBar, pageHost);

			// --- Bottom action bar: Help (left), Close (right) ---
			const actionBar = create('div', 'vo-mouse-actions');
			const helpBtn = create('button', 'vo-mouse-btn vo-mouse-action-btn');
			helpBtn.type = 'button';
			const helpIcon = create('img', 'vo-mouse-action-icon');
			helpIcon.src = assetUrl('/tango/apps/16/help-browser.png');
			helpIcon.alt = '';
			helpBtn.append(helpIcon, create('span', '', 'Help'));
			helpBtn.addEventListener('click', () => {
				window.open('https://docs.xfce.org/xfce/xfce4-settings/mouse', '_blank', 'noopener');
			});

			const closeBtn = create('button', 'vo-mouse-btn vo-mouse-action-btn');
			closeBtn.type = 'button';
			closeBtn.append(create('span', 'vo-mouse-close-glyph', '×'), create('span', '', 'Close'));
			closeBtn.addEventListener('click', () => win.close());

			actionBar.append(helpBtn, closeBtn);

			dialog.append(notebook, actionBar);
			win.content.append(dialog);

			// Subscribe to external xfconf updates while window is open.
			const unsubscribe = xfconf.subscribe((change) => {
				if (change.channel === 'pointers') {
					syncDeviceUi();
				} else if (change.channel === 'xsettings') {
					if (change.path === '/Gtk/CursorThemeName') {
						const next = normalizeCursorThemeId(xfconf.getProperty('xsettings', '/Gtk/CursorThemeName'));
						if (next !== selectedTheme) {
							selectedTheme = next;
							syncThemeSelection();
							void renderPreviewGrid();
						}
					} else if (change.path === '/Gtk/CursorThemeSize') {
						const next = Math.min(48, Math.max(16, xfconf.getProperty('xsettings', '/Gtk/CursorThemeSize')));
						if (next !== selectedSize) {
							selectedSize = next;
							sizeSpin.setValue(next);
							updatePreviewIconSize();
						}
					} else if (change.path === '/Net/DndDragThreshold') {
						dndSpin.setValue(xfconf.getProperty('xsettings', '/Net/DndDragThreshold'));
					} else if (change.path === '/Net/DoubleClickTime') {
						timeSpin.setValue(xfconf.getProperty('xsettings', '/Net/DoubleClickTime'));
					} else if (change.path === '/Net/DoubleClickDistance') {
						distSpin.setValue(xfconf.getProperty('xsettings', '/Net/DoubleClickDistance'));
					}
				}
			});
			syncDeviceUi();
			syncThemeSelection();
			void renderPreviewGrid();
			activateTab('devices');
			return unsubscribe;
		},
	});
}
