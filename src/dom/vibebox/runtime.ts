// vibeBox VM Runtime Window: QMainWindow + GtkMenuBar + BIOS Boot Splash + F12 Boot Menu + v86 viewport + 10-LED QStatusBar.
import './vibebox.css';
import type { DesktopAPI, DesktopWindow } from '../types';
import { createGtkMenubar } from '../gtkMenubar';
import type { GtkMenuRow } from '../gtkMenubar';
import { QMainWindow, QStatusBar } from '../../vqt/widgets';
import { vibeBoxStore, vboxIcon } from './model';
import type { VmConfig, VmState } from './model';
import { V86Session } from './v86Bridge';

export interface VmRuntimeCallbacks {
	openSettings?: (vmId: string, category?: string, parent?: DesktopWindow) => void;
}

interface RuntimeEntry {
	vmId: string;
	win: DesktopWindow;
	session: V86Session;
}

const runtimeWindows = new Map<string, RuntimeEntry>();

export function getRunningRuntimeWindow(vmId: string): DesktopWindow | undefined {
	return runtimeWindows.get(vmId)?.win;
}

export function focusVmRuntime(vmId: string): boolean {
	const entry = runtimeWindows.get(vmId);
	if (!entry) return false;
	entry.win.focus();
	return true;
}

function stateTitleTag(state: VmState): string {
	switch (state) {
		case 'running':
			return 'Running';
		case 'paused':
			return 'Paused';
		case 'saved':
			return 'Saved';
		case 'aborted':
			return 'Aborted';
		default:
			return 'Powered Off';
	}
}

function attachmentLabel(attachment: string): string {
	switch (attachment) {
		case 'wisp-nat':
			return 'Wisp NAT';
		case 'wisp-nat-network':
			return 'Wisp NAT Network';
		case 'internal':
			return 'Internal Network';
		default:
			return 'Not attached';
	}
}

function hostKeyLabel(hostKey: 'ControlRight' | 'AltRight' | undefined): string {
	return hostKey === 'AltRight' ? 'Right Alt' : 'Right Ctrl';
}

function createSplashLogoSvg(): string {
	return (
		'<svg xmlns="http://www.w3.org/2000/svg" width="52" height="52" viewBox="0 0 48 48" fill="none">' +
		'<rect x="4" y="6" width="40" height="30" rx="4" fill="#0d2b4e" stroke="#4da3ff" stroke-width="2.2"/>' +
		'<polyline points="12,17 19,22 12,27" stroke="#64d2ff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>' +
		'<line x1="22" y1="27" x2="34" y2="27" stroke="#64d2ff" stroke-width="2.6" stroke-linecap="round"/>' +
		'<path d="M16 42h16M24 36v6" stroke="#4da3ff" stroke-width="2.2" stroke-linecap="round"/>' +
		'</svg>'
	);
}

export function launchVmRuntime(
	api: DesktopAPI,
	vmId: string,
	callbacks?: VmRuntimeCallbacks
): DesktopWindow | null {
	const existing = runtimeWindows.get(vmId);
	if (existing) {
		existing.win.focus();
		return existing.win;
	}

	const initialVm = vibeBoxStore.getVm(vmId);
	if (!initialVm) return null;

	let vm: VmConfig = initialVm;
	let session = new V86Session(vm);

	const win = api.openWindow({
		title: `${vm.name} [Running] - vibeBox`,
		appId: 'vibebox-runtime',
		icon: 'apps/24/bash.png',
		width: 780,
		height: 560,
		minWidth: 420,
		minHeight: 320,
		resizable: true,
		render: (windowHandle) => {
			let closed = false;
			let preserveSavedState = false;
			let scaledMode = true;
			let scalePercent = vm.scalePercent || 100;
			let keybarOpen = false;
			let splashVisible = true;
			let bootMenuOpen = false;
			let mouseIntegrated = false;
			let activeModal: HTMLElement | null = null;
			let swallowHostKeyUp = false;
			const ledTimers = new Map<string, number>();

			runtimeWindows.set(vmId, { vmId, win: windowHandle, session });

			const mainWin = new QMainWindow();
			mainWin.element.classList.add('vibebox-runtime');

			const statusBar = new QStatusBar();
			statusBar.element.classList.add('vibebox-statusbar');

			const updateWindowTitle = (): void => {
				const st = vibeBoxStore.getState(vmId);
				windowHandle.setTitle(`${vm.name} [${stateTitleTag(st)}] - vibeBox`);
			};

			const showStatus = (text: string): void => {
				statusBar.showMessage(text);
			};

			// Central viewport area
			const centralWrap = document.createElement('div');
			centralWrap.className = 'vibebox-runtime-central';

			const viewport = document.createElement('div');
			viewport.className = 'vibebox-viewport vibebox-scaled';

			const screenEl = document.createElement('div');
			screenEl.className = 'vibebox-screen';
			screenEl.tabIndex = 0;

			const textScreen = document.createElement('div');
			textScreen.className = 'vibebox-text-screen';
			const canvasScreen = document.createElement('canvas');
			canvasScreen.className = 'vibebox-canvas';
			screenEl.append(textScreen, canvasScreen);

			// BIOS / Boot Splash Overlay
			const splashEl = document.createElement('div');
			splashEl.className = 'vibebox-splash';

			const splashCard = document.createElement('div');
			splashCard.className = 'vibebox-splash-card';

			const splashBrand = document.createElement('div');
			splashBrand.className = 'vibebox-splash-brand';
			const splashGlyph = document.createElement('div');
			splashGlyph.className = 'vibebox-splash-glyph';
			splashGlyph.innerHTML = createSplashLogoSvg();
			const splashTitles = document.createElement('div');
			splashTitles.className = 'vibebox-splash-titles';
			const splashWordmark = document.createElement('div');
			splashWordmark.className = 'vibebox-splash-wordmark';
			splashWordmark.textContent = 'vibeBox';
			const splashSub = document.createElement('div');
			splashSub.className = 'vibebox-splash-sub';
			splashSub.textContent = `${vm.name} (${vm.memoryMb} MB RAM)`;
			splashTitles.append(splashWordmark, splashSub);
			splashBrand.append(splashGlyph, splashTitles);

			const splashProgress = document.createElement('div');
			splashProgress.className = 'vibebox-splash-progress';
			const splashBar = document.createElement('div');
			splashBar.className = 'vibebox-splash-bar';
			splashBar.style.width = '18%';
			splashProgress.appendChild(splashBar);

			const splashStatus = document.createElement('div');
			splashStatus.className = 'vibebox-splash-status';
			splashStatus.textContent = `Initializing ${vm.name}...`;

			const splashFooter = document.createElement('div');
			splashFooter.className = 'vibebox-splash-footer';
			splashFooter.textContent = 'Press F12 to select boot device';

			// Interactive F12 Boot Menu
			const bootMenuEl = document.createElement('div');
			bootMenuEl.className = 'vibebox-bootmenu';
			bootMenuEl.hidden = true;

			const bootMenuTitle = document.createElement('div');
			bootMenuTitle.className = 'vibebox-bootmenu-title';
			bootMenuTitle.textContent = 'vibeBox BIOS Boot Menu';

			const bootMenuList = document.createElement('div');
			bootMenuList.className = 'vibebox-bootmenu-list';

			const bootDevices: Array<{ key: string; label: string; dev?: 'fda' | 'hda' | 'cdrom' }> = [
				{ key: '1', label: '1. Floppy', dev: 'fda' },
				{ key: '2', label: '2. Hard Disk', dev: 'hda' },
				{ key: '3', label: '3. CD-ROM', dev: 'cdrom' },
				{ key: 'c', label: 'c. Continue' },
			];

			const selectBootChoice = (choice: { key: string; dev?: 'fda' | 'hda' | 'cdrom' }): void => {
				bootMenuOpen = false;
				bootMenuEl.hidden = true;
				splashCard.hidden = false;
				if (!choice.dev) {
					if (session.isRunning()) hideSplash();
					screenEl.focus({ preventScroll: true });
					return;
				}
				const rest = vm.bootOrder.filter((d) => d !== choice.dev);
				const nextOrder: ('fda' | 'cdrom' | 'hda')[] = [choice.dev, ...rest];
				vm = { ...vm, bootOrder: nextOrder };
				vibeBoxStore.upsertVm(vm);
				splashStatus.textContent = `Booting from ${choice.dev.toUpperCase()}...`;
				showStatus(`Boot order updated: ${nextOrder.join(' > ')}`);
				void restartWithCurrentConfig(true);
			};

			for (const opt of bootDevices) {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibebox-bootmenu-item';
				btn.textContent = opt.label;
				btn.addEventListener('click', () => selectBootChoice(opt));
				bootMenuList.appendChild(btn);
			}

			const bootMenuHint = document.createElement('div');
			bootMenuHint.className = 'vibebox-bootmenu-hint';
			bootMenuHint.textContent = 'Press 1, 2, 3 to boot device or c to continue';
			bootMenuEl.append(bootMenuTitle, bootMenuList, bootMenuHint);

			splashCard.append(splashBrand, splashProgress, splashStatus, splashFooter);
			splashEl.append(splashCard, bootMenuEl);
			viewport.append(screenEl, splashEl);

			const openBootMenu = (): void => {
				if (!splashVisible) {
					splashVisible = true;
					splashEl.classList.remove('vibebox-splash-hidden');
					splashEl.hidden = false;
				}
				bootMenuOpen = true;
				splashCard.hidden = true;
				bootMenuEl.hidden = false;
			};

			const hideSplash = (): void => {
				if (!splashVisible || bootMenuOpen) return;
				splashVisible = false;
				splashEl.classList.add('vibebox-splash-hidden');
				window.setTimeout(() => {
					if (!splashVisible && !bootMenuOpen) splashEl.hidden = true;
				}, 260);
			};

			const showSplash = (message: string, fraction = 0.12): void => {
				splashVisible = true;
				bootMenuOpen = false;
				bootMenuEl.hidden = true;
				splashCard.hidden = false;
				splashEl.hidden = false;
				splashEl.classList.remove('vibebox-splash-hidden');
				splashStatus.textContent = message;
				splashBar.style.width = `${Math.max(8, Math.min(100, Math.round(fraction * 100)))}%`;
			};

			// Keyboard Input Bar
			const keybarEl = document.createElement('div');
			keybarEl.className = 'vibebox-keybar';
			keybarEl.hidden = true;

			const keyInput = document.createElement('input');
			keyInput.type = 'text';
			keyInput.className = 'vqt-lineedit vibebox-keybar-input';
			keyInput.placeholder = 'Type text to send to guest...';

			const keySendBtn = document.createElement('button');
			keySendBtn.type = 'button';
			keySendBtn.className = 'vqt-pushbutton';
			keySendBtn.textContent = 'Send';

			const keyCadBtn = document.createElement('button');
			keyCadBtn.type = 'button';
			keyCadBtn.className = 'vqt-pushbutton';
			keyCadBtn.textContent = 'Ctrl+Alt+Del';

			const keyCloseBtn = document.createElement('button');
			keyCloseBtn.type = 'button';
			keyCloseBtn.className = 'vqt-pushbutton';
			keyCloseBtn.textContent = 'Hide';

			const sendKeybarText = async (): Promise<void> => {
				const text = keyInput.value;
				if (!text) return;
				keyInput.value = '';
				try {
					await session.sendText(text);
					showStatus('Sent text to guest');
				} catch (error) {
					showStatus(`Keyboard input failed: ${String(error)}`);
				}
			};

			keyInput.addEventListener('keydown', (ev) => {
				ev.stopPropagation();
				if (ev.key === 'Enter') {
					ev.preventDefault();
					void sendKeybarText();
				}
			});
			keySendBtn.addEventListener('click', () => void sendKeybarText());
			keyCadBtn.addEventListener('click', () => {
				void session.sendCtrlAltDel();
				showStatus('Sent Ctrl+Alt+Del');
			});
			keyCloseBtn.addEventListener('click', () => {
				keybarOpen = false;
				keybarEl.hidden = true;
			});
			keybarEl.append(keyInput, keySendBtn, keyCadBtn, keyCloseBtn);

			centralWrap.append(viewport, keybarEl);

			// Scale / Viewport sizing
			const applyDisplayScale = (): void => {
				viewport.classList.toggle('vibebox-scaled', scaledMode);
				if (scaledMode) {
					screenEl.style.transform = '';
					screenEl.style.width = '100%';
					screenEl.style.height = '100%';
				} else {
					const factor = Math.max(0.5, scalePercent / 100);
					screenEl.style.width = '';
					screenEl.style.height = '';
					screenEl.style.transform = factor === 1 ? '' : `scale(${factor})`;
				}
			};
			applyDisplayScale();

			// Status Bar: 10 Live LED Indicators
			interface LedItem {
				el: HTMLButtonElement;
				dot: HTMLSpanElement;
				labelEl?: HTMLSpanElement;
			}

			const leds = new Map<string, LedItem>();
			const makeLed = (
				id: string,
				iconName: string,
				options?: { clickable?: boolean; text?: string; onClick?: () => void }
			): LedItem => {
				const btn = document.createElement('button');
				btn.type = 'button';
				btn.className = 'vibebox-led';
				if (options?.clickable) btn.classList.add('vibebox-led-clickable');
				btn.dataset.led = id;

				const iconSpan = document.createElement('span');
				iconSpan.className = 'vibebox-led-icon';
				iconSpan.innerHTML = vboxIcon(iconName, 14);

				const dot = document.createElement('span');
				dot.className = 'vibebox-led-dot';

				btn.append(iconSpan, dot);

				let labelEl: HTMLSpanElement | undefined;
				if (options?.text !== undefined) {
					labelEl = document.createElement('span');
					labelEl.className = 'vibebox-led-text';
					labelEl.textContent = options.text;
					btn.appendChild(labelEl);
				}

				if (options?.onClick) {
					btn.addEventListener('click', options.onClick);
				}

				statusBar.addPermanentWidget(btn);
				const item: LedItem = { el: btn, dot, labelEl };
				leds.set(id, item);
				return item;
			};

			const pulseLed = (id: string, kind: 'read' | 'write'): void => {
				const item = leds.get(id);
				if (!item) return;
				const cls = kind === 'read' ? 'vibebox-led-read' : 'vibebox-led-write';
				item.el.classList.remove('vibebox-led-read', 'vibebox-led-write');
				item.el.classList.add(cls);
				const prevTimer = ledTimers.get(id);
				if (prevTimer !== undefined) window.clearTimeout(prevTimer);
				const timer = window.setTimeout(() => {
					item.el.classList.remove('vibebox-led-read', 'vibebox-led-write');
					ledTimers.delete(id);
				}, 180);
				ledTimers.set(id, timer);
			};

			const toggleAudioMute = (): void => {
				const nextMuted = !session.isAudioMuted();
				session.setAudioMuted(nextMuted);
				syncLeds();
				showStatus(nextMuted ? 'Audio output muted' : 'Audio output enabled');
			};

			const toggleNetworkCable = (): void => {
				const adapter = vm.adapters[0];
				if (!adapter || !adapter.enabled || adapter.attachment === 'none') {
					showStatus('Network Adapter 1 is disabled');
					return;
				}
				const nextConnected = !session.isCableConnected();
				session.setCableConnected(nextConnected);
				const updatedAdapters = vm.adapters.map((a, idx) =>
					idx === 0 ? { ...a, cableConnected: nextConnected } : a
				);
				vm = { ...vm, adapters: updatedAdapters };
				vibeBoxStore.upsertVm(vm);
				syncLeds();
				showStatus(nextConnected ? 'Network cable connected' : 'Network cable disconnected');
			};

			const takeScreenshot = (): void => {
				const dataUrl = session.captureScreenshot();
				if (!dataUrl) {
					showStatus('Screenshot unavailable (display not ready)');
					return;
				}
				vibeBoxStore.setPreview(vmId, dataUrl);
				const a = document.createElement('a');
				a.href = dataUrl;
				a.download = `${vm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-screenshot.png`;
				a.click();
				showStatus('Screenshot saved');
			};

			// 1. Hard Disk
			makeLed('hd', 'hd');
			// 2. Optical Drive
			makeLed('cd', 'cd');
			// 3. Floppy Drive
			makeLed('fd', 'fd');
			// 4. Audio (click toggles mute)
			makeLed('audio', 'audio', { clickable: true, onClick: toggleAudioMute });
			// 5. Network (click toggles cableConnected)
			makeLed('nw', 'nw', { clickable: true, onClick: toggleNetworkCable });
			// 6. USB
			makeLed('usb', 'usb');
			// 7. Shared Folders
			makeLed('sf', 'sf');
			// 8. Video Capture
			makeLed('video', 'video', { clickable: true, onClick: takeScreenshot });
			// 9. Mouse Integration
			makeLed('mouse', 'mouse', {
				clickable: true,
				onClick: () => {
					if (session.isRunning()) session.lockMouse();
				},
			});
			// 10. Host Key
			const hostKeyLed = makeLed('hostkey', 'hostkey', { text: hostKeyLabel(vm.hostKey) });

			const isPointerLocked = (): boolean => {
				const lockEl = document.pointerLockElement;
				return Boolean(lockEl && screenEl.contains(lockEl));
			};

			const syncLeds = (): void => {
				const stats = session.getStats();

				const hd = leds.get('hd');
				if (hd) {
					const present = Boolean(vm.storage.hda && vm.storage.hda.source !== 'none');
					hd.el.classList.toggle('vibebox-led-active', present);
					hd.el.classList.toggle('vibebox-led-inactive', !present);
					hd.el.title = present
						? `Hard Disk: ${vm.storage.hda?.label || 'Attached'} (Reads: ${stats.diskReads}, Writes: ${stats.diskWrites})`
						: 'Hard Disk: Not attached';
				}

				const cd = leds.get('cd');
				if (cd) {
					const present = Boolean(vm.storage.cdrom && vm.storage.cdrom.source !== 'none');
					cd.el.classList.toggle('vibebox-led-active', present);
					cd.el.classList.toggle('vibebox-led-inactive', !present);
					cd.el.title = present
						? `Optical Drive: ${vm.storage.cdrom?.label || 'Attached'}`
						: 'Optical Drive: Empty';
				}

				const fd = leds.get('fd');
				if (fd) {
					const present = Boolean(vm.storage.fda && vm.storage.fda.source !== 'none');
					fd.el.classList.toggle('vibebox-led-active', present);
					fd.el.classList.toggle('vibebox-led-inactive', !present);
					fd.el.title = present
						? `Floppy Drive: ${vm.storage.fda?.label || 'Attached'}`
						: 'Floppy Drive: Empty';
				}

				const audio = leds.get('audio');
				if (audio) {
					const active = vm.audioEnabled && !session.isAudioMuted();
					audio.el.classList.toggle('vibebox-led-active', active);
					audio.el.classList.toggle('vibebox-led-inactive', !active);
					audio.el.title = `Audio (${vm.audioController.toUpperCase()}): ${active ? 'Enabled' : 'Muted'} (click to toggle)`;
				}

				const nw = leds.get('nw');
				if (nw) {
					const adapter = vm.adapters[0];
					const enabled = Boolean(adapter?.enabled && adapter.attachment !== 'none');
					const connected = enabled && session.isCableConnected();
					nw.el.classList.toggle('vibebox-led-active', connected);
					nw.el.classList.toggle('vibebox-led-inactive', !connected);
					const modeStr = adapter ? attachmentLabel(adapter.attachment) : 'Not attached';
					const lanStr = adapter?.networkName ? ` (${adapter.networkName})` : '';
					const macStr = adapter?.mac ?? '00:00:00:00:00:00';
					nw.el.title =
						`Network Adapter 1: ${modeStr}${lanStr}\n` +
						`MAC: ${macStr}\n` +
						`Cable: ${connected ? 'Connected' : 'Disconnected'}\n` +
						`TX: ${stats.net.txPackets} pkts | RX: ${stats.net.rxPackets} pkts\n` +
						`(Click to ${connected ? 'disconnect' : 'connect'} cable)`;
				}

				const usb = leds.get('usb');
				if (usb) {
					usb.el.classList.toggle('vibebox-led-active', vm.usbEnabled);
					usb.el.classList.toggle('vibebox-led-inactive', !vm.usbEnabled);
					usb.el.title = vm.usbEnabled ? 'USB Controller: Enabled' : 'USB Controller: Disabled';
				}

				const sf = leds.get('sf');
				if (sf) {
					const count = vm.sharedFolders.length;
					sf.el.classList.toggle('vibebox-led-active', count > 0);
					sf.el.classList.toggle('vibebox-led-inactive', count === 0);
					sf.el.title = count > 0 ? `Shared Folders: ${count} configured` : 'Shared Folders: None';
				}

				const video = leds.get('video');
				if (video) {
					video.el.classList.add('vibebox-led-active');
					video.el.title = 'Display / Screenshot (click to capture PNG)';
				}

				const mouse = leds.get('mouse');
				if (mouse) {
					const locked = isPointerLocked();
					const active = locked || mouseIntegrated;
					mouse.el.classList.toggle('vibebox-led-active', active);
					mouse.el.classList.toggle('vibebox-led-inactive', !active);
					mouse.el.title = locked
						? `Mouse Captured (press ${hostKeyLabel(vm.hostKey)} to release)`
						: mouseIntegrated
							? 'Mouse Integration: Active'
							: 'Mouse Integration: Click screen to capture pointer';
				}

				if (hostKeyLed.labelEl) {
					hostKeyLed.labelEl.textContent = hostKeyLabel(vm.hostKey);
				}
				hostKeyLed.el.classList.add('vibebox-led-active');
				hostKeyLed.el.title = `Host Key: ${hostKeyLabel(vm.hostKey)} (releases captured mouse)`;
			};

			// Modal helpers (Close VM, Take Snapshot, About vibeBox)
			const closeActiveModal = (): void => {
				if (activeModal) {
					activeModal.remove();
					activeModal = null;
				}
			};

			const showModal = (title: string, bodyEl: HTMLElement, footerButtons: HTMLElement[]): void => {
				closeActiveModal();
				const backdrop = document.createElement('div');
				backdrop.className = 'vibebox-modal-backdrop';

				const dialog = document.createElement('div');
				dialog.className = 'vibebox-modal';
				dialog.setAttribute('role', 'dialog');
				dialog.setAttribute('aria-modal', 'true');

				const header = document.createElement('div');
				header.className = 'vibebox-modal-header';
				header.textContent = title;

				const body = document.createElement('div');
				body.className = 'vibebox-modal-body';
				body.appendChild(bodyEl);

				const footer = document.createElement('div');
				footer.className = 'vqt-dialog-footer';
				for (const btn of footerButtons) footer.appendChild(btn);

				dialog.append(header, body, footer);
				backdrop.appendChild(dialog);
				backdrop.addEventListener('click', (ev) => {
					if (ev.target === backdrop) closeActiveModal();
				});
				mainWin.element.appendChild(backdrop);
				activeModal = backdrop;
			};

			const openCloseVmDialog = (): void => {
				const content = document.createElement('div');
				content.className = 'vibebox-close-dialog';

				const lead = document.createElement('p');
				lead.className = 'vibebox-modal-lead';
				lead.textContent = `You want to close the virtual machine "${vm.name}":`;
				content.appendChild(lead);

				const options: Array<{ value: 'save' | 'acpi' | 'poweroff'; label: string; desc: string }> = [
					{
						value: 'save',
						label: 'Save the machine state',
						desc: 'Captures current memory and CPU state as a snapshot so you can resume later.',
					},
					{
						value: 'acpi',
						label: 'Send the shutdown signal (ACPI)',
						desc: 'Signals the guest OS to shut down cleanly.',
					},
					{
						value: 'poweroff',
						label: 'Power off the machine',
						desc: 'Immediately powers off the virtual machine without saving state.',
					},
				];

				let selected: 'save' | 'acpi' | 'poweroff' = 'poweroff';
				const radioName = `vibebox-close-mode-${vmId}`;

				for (const opt of options) {
					const row = document.createElement('label');
					row.className = 'vibebox-radio-row';
					const radio = document.createElement('input');
					radio.type = 'radio';
					radio.name = radioName;
					radio.value = opt.value;
					radio.checked = opt.value === selected;
					radio.addEventListener('change', () => {
						if (radio.checked) selected = opt.value;
					});
					const textWrap = document.createElement('div');
					textWrap.className = 'vibebox-radio-text';
					const strong = document.createElement('div');
					strong.className = 'vibebox-radio-label';
					strong.textContent = opt.label;
					const small = document.createElement('div');
					small.className = 'vibebox-radio-desc';
					small.textContent = opt.desc;
					textWrap.append(strong, small);
					row.append(radio, textWrap);
					content.appendChild(row);
				}

				const cancelBtn = document.createElement('button');
				cancelBtn.type = 'button';
				cancelBtn.className = 'vqt-pushbutton';
				cancelBtn.textContent = 'Cancel';
				cancelBtn.addEventListener('click', closeActiveModal);

				const okBtn = document.createElement('button');
				okBtn.type = 'button';
				okBtn.className = 'vqt-pushbutton vqt-default';
				okBtn.textContent = 'OK';
				okBtn.addEventListener('click', () => {
					okBtn.disabled = true;
					void (async () => {
						if (selected === 'save') {
							showStatus('Saving machine state...');
							try {
								const [stateBytes, previewDataUrl] = await Promise.all([
									session.saveState(),
									Promise.resolve(session.captureScreenshot() ?? undefined),
								]);
								const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
								vibeBoxStore.addSnapshot(vmId, {
									id: `snap-${Date.now().toString(36)}`,
									name: `Saved State (${stamp})`,
									description: 'Machine state saved on close.',
									createdAt: Date.now(),
									stateBytes,
									previewDataUrl,
								});
								preserveSavedState = true;
							} catch (error) {
								showStatus(`Failed to save state: ${String(error)}`);
								okBtn.disabled = false;
								return;
							}
							closeActiveModal();
							windowHandle.close();
							return;
						}

						if (selected === 'acpi') {
							closeActiveModal();
							triggerAcpiShutdown(true);
							return;
						}

						closeActiveModal();
						windowHandle.close();
					})();
				});

				showModal('Close Virtual Machine', content, [cancelBtn, okBtn]);
			};

			const openTakeSnapshotDialog = (): void => {
				const content = document.createElement('div');
				content.className = 'vqt-form-grid';

				const existingSnaps = vibeBoxStore.getSnapshots(vmId);
				const nameLabel = document.createElement('label');
				nameLabel.textContent = 'Snapshot Name:';
				const nameInput = document.createElement('input');
				nameInput.type = 'text';
				nameInput.className = 'vqt-lineedit';
				nameInput.value = `Snapshot ${existingSnaps.length + 1}`;

				const descLabel = document.createElement('label');
				descLabel.textContent = 'Description:';
				const descInput = document.createElement('textarea');
				descInput.className = 'vqt-textedit';
				descInput.rows = 3;
				descInput.placeholder = 'Optional notes about this machine state';

				content.append(nameLabel, nameInput, descLabel, descInput);

				const cancelBtn = document.createElement('button');
				cancelBtn.type = 'button';
				cancelBtn.className = 'vqt-pushbutton';
				cancelBtn.textContent = 'Cancel';
				cancelBtn.addEventListener('click', closeActiveModal);

				const okBtn = document.createElement('button');
				okBtn.type = 'button';
				okBtn.className = 'vqt-pushbutton vqt-default';
				okBtn.textContent = 'OK';
				okBtn.addEventListener('click', () => {
					const snapName = nameInput.value.trim() || `Snapshot ${existingSnaps.length + 1}`;
					okBtn.disabled = true;
					showStatus(`Taking snapshot "${snapName}"...`);
					void (async () => {
						try {
							const stateBytes = await session.saveState();
							const previewDataUrl = session.captureScreenshot() ?? undefined;
							vibeBoxStore.addSnapshot(vmId, {
								id: `snap-${Date.now().toString(36)}`,
								name: snapName,
								description: descInput.value.trim(),
								createdAt: Date.now(),
								stateBytes,
								previewDataUrl,
							});
							closeActiveModal();
							showStatus(`Snapshot "${snapName}" saved (${Math.round(stateBytes.byteLength / 1024)} KB)`);
						} catch (error) {
							okBtn.disabled = false;
							showStatus(`Snapshot failed: ${String(error)}`);
						}
					})();
				});

				showModal('Take Snapshot of Virtual Machine', content, [cancelBtn, okBtn]);
				nameInput.focus();
				nameInput.select();
			};

			const openAboutDialog = (): void => {
				const content = document.createElement('div');
				content.className = 'vibebox-about-dialog';
				content.innerHTML =
					`<div class="vibebox-about-head">${createSplashLogoSvg()}<div>` +
					`<div class="vibebox-about-title">vibeBox Virtual Machine</div>` +
					`<div class="vibebox-about-sub">v86 x86 Virtualizer on vibeOS (vqt)</div>` +
					`</div></div>` +
					`<p class="vibebox-about-text">Running <strong>${vm.name}</strong> with ${vm.memoryMb} MB RAM, ` +
					`${vm.vgaMemoryMb} MB VGA memory, and live virtual networking.</p>`;

				const okBtn = document.createElement('button');
				okBtn.type = 'button';
				okBtn.className = 'vqt-pushbutton vqt-default';
				okBtn.textContent = 'Close';
				okBtn.addEventListener('click', closeActiveModal);

				showModal('About vibeBox', content, [okBtn]);
			};

			const triggerAcpiShutdown = (closeAfter = false): void => {
				const inst = session.getInstance();
				showStatus('Sending ACPI shutdown signal...');
				try {
					inst?.bus?.send('acpi-power-button');
				} catch {
					// guest may not support ACPI power button
				}
				if (closeAfter) {
					window.setTimeout(() => {
						if (!closed) windowHandle.close();
					}, 900);
				}
			};

			// Menubar (File, Machine, View, Input, Devices, Help)
			const menubar = createGtkMenubar(
				[
					{
						label: '_File',
						rows: (): GtkMenuRow[] => [
							{ label: '_Close...', activate: openCloseVmDialog },
						],
					},
					{
						label: '_Machine',
						rows: (): GtkMenuRow[] => [
							{
								label: '_Settings...',
								sensitive: Boolean(callbacks?.openSettings),
								activate: () => callbacks?.openSettings?.(vmId, undefined, windowHandle),
							},
							{
								label: 'Take _Snapshot...',
								sensitive: Boolean(session.getInstance()),
								activate: openTakeSnapshotDialog,
							},
							'separator',
							{
								label: '_Pause',
								kind: 'check',
								checked: session.isPaused(),
								sensitive: Boolean(session.getInstance()),
								activate: () => {
									if (session.isPaused()) {
										session.resume();
										showStatus('Resumed');
									} else {
										void session.pause();
										showStatus('Paused');
									}
									updateWindowTitle();
								},
							},
							{
								label: '_Reset',
								sensitive: Boolean(session.getInstance()),
								activate: () => {
									session.reset();
									showStatus('Machine reset');
									updateWindowTitle();
								},
							},
							'separator',
							{
								label: '_ACPI Shutdown',
								sensitive: Boolean(session.getInstance()),
								activate: () => triggerAcpiShutdown(false),
							},
							{
								label: 'Power _Off',
								activate: () => windowHandle.close(),
							},
						],
					},
					{
						label: '_View',
						rows: (): GtkMenuRow[] => [
							{
								label: '_Full-screen Mode',
								kind: 'check',
								checked: windowHandle.isMaximized(),
								activate: () => windowHandle.toggleMaximize(),
							},
							{
								label: '_Scaled Mode',
								kind: 'check',
								checked: scaledMode,
								activate: () => {
									scaledMode = !scaledMode;
									applyDisplayScale();
									showStatus(scaledMode ? 'Scaled mode enabled' : `Fixed scale: ${scalePercent}%`);
								},
							},
							'separator',
							...([100, 125, 150, 200] as const).map((pct): GtkMenuRow => ({
								label: `${pct}%`,
								kind: 'radio',
								checked: !scaledMode && scalePercent === pct,
								activate: () => {
									scaledMode = false;
									scalePercent = pct;
									applyDisplayScale();
									showStatus(`Display scale set to ${pct}%`);
								},
							})),
							'separator',
							{
								label: 'Take _Screenshot...',
								activate: takeScreenshot,
							},
							{
								label: '_Keyboard Input Bar',
								kind: 'check',
								checked: keybarOpen,
								activate: () => {
									keybarOpen = !keybarOpen;
									keybarEl.hidden = !keybarOpen;
									if (keybarOpen) keyInput.focus();
								},
							},
						],
					},
					{
						label: '_Input',
						rows: (): GtkMenuRow[] => [
							{
								label: 'Insert _Ctrl-Alt-Del',
								sensitive: Boolean(session.getInstance()),
								activate: () => {
									void session.sendCtrlAltDel();
									showStatus('Sent Ctrl+Alt+Del');
								},
							},
							{
								label: 'Insert Ctrl-Alt-_Backspace',
								sensitive: Boolean(session.getInstance()),
								activate: () => {
									void session.sendCtrlAltBackspace();
									showStatus('Sent Ctrl+Alt+Backspace');
								},
							},
							{
								label: 'Insert _F12 (Boot Menu)',
								activate: () => {
									if (splashVisible) {
										openBootMenu();
									} else {
										void session.sendScancodes([0x58, 0xd8]);
										showStatus('Sent F12');
									}
								},
							},
							'separator',
							{
								label: '_Mouse Capture',
								sensitive: session.isRunning(),
								activate: () => session.lockMouse(),
							},
						],
					},
					{
						label: '_Devices',
						rows: (): GtkMenuRow[] => [
							{
								label: '_Audio Output',
								kind: 'check',
								checked: !session.isAudioMuted(),
								activate: toggleAudioMute,
							},
							{
								label: 'Connect _Network Adapter',
								kind: 'check',
								checked: session.isCableConnected(),
								sensitive: Boolean(vm.adapters[0]?.enabled && vm.adapters[0].attachment !== 'none'),
								activate: toggleNetworkCable,
							},
							'separator',
							{
								label: 'Network _Settings...',
								sensitive: Boolean(callbacks?.openSettings),
								activate: () => callbacks?.openSettings?.(vmId, 'network', windowHandle),
							},
						],
					},
					{
						label: '_Help',
						rows: (): GtkMenuRow[] => [
							{ label: '_About vibeBox...', activate: openAboutDialog },
						],
					},
				],
				{
					label: `${vm.name} menu`,
					onClose: () => {
						if (!closed && !activeModal) screenEl.focus({ preventScroll: true });
					},
				}
			);

			mainWin.setMenuBar(menubar.element);
			menubar.element.hidden = !vm.showMenubar;
			mainWin.setCentralWidget(centralWrap);
			mainWin.setStatusBar(statusBar);
			statusBar.element.hidden = !vm.showStatusbar;
			windowHandle.content.appendChild(mainWin.element);

			// Pointer Lock + Host Key + Boot Splash F12 Keyboard Handling
			const releasePointerLock = (): void => {
				if (isPointerLocked()) document.exitPointerLock?.();
			};

			const isHostKeyCode = (code: string): boolean => code === 'ControlRight' || code === 'AltRight';

			const onWindowKeyDown = (event: KeyboardEvent): void => {
				if (closed) return;

				// F12 during splash opens interactive Boot Menu
				if (splashVisible && event.key === 'F12') {
					const activeEl = document.activeElement;
					if (windowHandle.element.contains(activeEl) || windowHandle.element.classList.contains('vo-active')) {
						event.preventDefault();
						event.stopPropagation();
						openBootMenu();
						return;
					}
				}

				// Boot Menu keyboard shortcuts (1, 2, 3, c, Escape)
				if (bootMenuOpen) {
					const key = event.key.toLowerCase();
					if (key === '1' || key === '2' || key === '3' || key === 'c' || key === 'escape') {
						event.preventDefault();
						event.stopPropagation();
						const match = bootDevices.find((d) => d.key === (key === 'escape' ? 'c' : key));
						if (match) selectBootChoice(match);
						return;
					}
				}

				if (isHostKeyCode(event.code) && (isPointerLocked() || swallowHostKeyUp)) {
					swallowHostKeyUp = true;
					event.preventDefault();
					event.stopPropagation();
					event.stopImmediatePropagation();
					releasePointerLock();
				}
			};

			const onWindowKeyUp = (event: KeyboardEvent): void => {
				if (closed) return;
				if (isHostKeyCode(event.code) && swallowHostKeyUp) {
					swallowHostKeyUp = false;
					event.preventDefault();
					event.stopPropagation();
					event.stopImmediatePropagation();
				}
			};

			const onPointerLockChange = (): void => {
				if (closed) return;
				syncLeds();
				if (isPointerLocked()) {
					showStatus(`Mouse captured. Press ${hostKeyLabel(vm.hostKey)} to release.`);
				} else {
					showStatus('Running');
				}
			};

			document.addEventListener('pointerlockchange', onPointerLockChange);
			window.addEventListener('keydown', onWindowKeyDown, true);
			window.addEventListener('keyup', onWindowKeyUp, true);

			screenEl.addEventListener('pointerdown', () => {
				screenEl.focus({ preventScroll: true });
				session.setKeyboardEnabled(true);
			});

			screenEl.addEventListener('click', () => {
				if (closed || !session.isRunning() || isPointerLocked() || splashVisible || activeModal) return;
				session.lockMouse();
			});

			screenEl.addEventListener('focus', () => {
				session.setKeyboardEnabled(true);
			});

			screenEl.addEventListener('blur', () => {
				swallowHostKeyUp = false;
				session.setKeyboardEnabled(false);
			});

			// Watch store updates (e.g. if user changes VM Settings while runtime is open)
			const unsubStore = vibeBoxStore.subscribe(() => {
				if (closed) return;
				const latest = vibeBoxStore.getVm(vmId);
				if (latest) {
					vm = latest;
					menubar.element.hidden = !vm.showMenubar;
					statusBar.element.hidden = !vm.showStatusbar;
				}
				updateWindowTitle();
				syncLeds();
			});

			// Periodic 1fps preview thumbnail + live network stats refresh
			const previewInterval = window.setInterval(() => {
				if (closed) return;
				if (session.isRunning() && !session.isPaused()) {
					session.captureScreenshot();
					// Auto-hide splash if VGA canvas or text screen already has output
					if (splashVisible && !bootMenuOpen) {
						const hasCanvas = canvasScreen.width > 0 && canvasScreen.height > 0;
						const hasText = Boolean(textScreen.textContent && textScreen.textContent.trim().length > 0);
						if (hasCanvas || hasText) hideSplash();
					}
				}
				syncLeds();
			}, 1000);

			// Session lifecycle
			const startSession = async (cold = false): Promise<void> => {
				showSplash(`Starting ${vm.name}...`, 0.14);
				await session.start(
					screenEl,
					{
						onProgress: (label, fraction) => {
							if (closed) return;
							const pct = Math.round(fraction * 100);
							splashBar.style.width = `${Math.max(10, Math.min(100, pct))}%`;
							splashStatus.textContent = pct > 0 ? `${label} (${pct}%)` : label;
							showStatus(splashStatus.textContent);
						},
						onReady: () => {
							if (closed) return;
							splashBar.style.width = '100%';
							splashStatus.textContent = `${vm.name} ready`;
							showStatus('Running');
							updateWindowTitle();
							syncLeds();
							window.setTimeout(() => {
								if (!closed) hideSplash();
							}, 220);
							screenEl.focus({ preventScroll: true });
						},
						onError: (msg) => {
							if (closed) return;
							splashStatus.textContent = `Boot error: ${msg}`;
							showStatus(`Error: ${msg}`);
							updateWindowTitle();
						},
						onDiskActivity: (drive, kind) => {
							if (closed) return;
							pulseLed(drive, kind);
						},
						onNetActivity: (dir) => {
							if (closed) return;
							pulseLed('nw', dir === 'rx' ? 'read' : 'write');
						},
						onMouseIntegration: (enabled) => {
							if (closed) return;
							mouseIntegrated = enabled;
							syncLeds();
						},
						onStopped: () => {
							if (closed) return;
							updateWindowTitle();
							syncLeds();
						},
					},
					{ cold }
				);
			};

			const restartWithCurrentConfig = async (cold = true): Promise<void> => {
				const prev = session;
				await prev.destroy();
				if (closed) return;
				session = new V86Session(vm);
				runtimeWindows.set(vmId, { vmId, win: windowHandle, session });
				await startSession(cold);
			};

			syncLeds();
			updateWindowTitle();
			void startSession(false);

			return () => {
				closed = true;
				swallowHostKeyUp = false;
				releasePointerLock();
				document.removeEventListener('pointerlockchange', onPointerLockChange);
				window.removeEventListener('keydown', onWindowKeyDown, true);
				window.removeEventListener('keyup', onWindowKeyUp, true);
				window.clearInterval(previewInterval);
				for (const timer of ledTimers.values()) window.clearTimeout(timer);
				ledTimers.clear();
				unsubStore();
				closeActiveModal();
				menubar.dispose();

				const currentEntry = runtimeWindows.get(vmId);
				if (currentEntry && currentEntry.win === windowHandle) {
					runtimeWindows.delete(vmId);
				}

				const finalState: VmState = preserveSavedState ? 'saved' : 'powered-off';
				void session.destroy().finally(() => {
					vibeBoxStore.setState(vmId, finalState);
				});
			};
		},
	});

	return win;
}
