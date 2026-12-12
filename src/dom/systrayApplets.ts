// Status Tray (systray) built-in XFCE applets:
// 1. Network Manager (Wisp relay + eth0 / holyWisp vlan0 status and controls)
// 2. PulseAudio Volume (master gain slider, mute toggle, wheel & middle-click)
// 3. Notifications / Do Not Disturb (xfce4-notifyd history and DND switch)
import { iconUrl } from './types';
import {
	adjustVolume,
	getAudioMixerState,
	installAudioMixerSync,
	onAudioMixerChange,
	setMuted,
	setVolume,
	toggleMute,
	volumeIconFor,
} from './audioMixer';
import {
	activeVlan,
	getNetworkState,
	onNetworkState,
	requestVlan,
	type NetworkSnapshot,
} from './networkState';
import { getRelayUrl, onRelayChange, probeRelay } from './relayEndpoints';
import {
	clearNotifications,
	getNotificationCenterState,
	installNotificationBridge,
	notifyDesktop,
	markAllNotificationsRead,
	onNotificationCenterChange,
	removeNotification,
	setDoNotDisturb,
	setNotificationIconResolver,
	toggleDoNotDisturb,
} from './notificationCenter';
import './systrayApplets.css';

const create = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text) node.textContent = text;
	return node;
};

export const formatBytesCompact = (bytes: number): string => {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
};

export const formatIpv4HostOrder = (ip: number): string => {
	if (!ip) return '0.0.0.0';
	return `${(ip >>> 24) & 255}.${(ip >>> 16) & 255}.${(ip >>> 8) & 255}.${ip & 255}`;
};

const formatRelativeTime = (timestamp: number): string => {
	const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
	if (seconds < 10) return 'just now';
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	return new Date(timestamp).toLocaleDateString();
};

const placePopover = (popover: HTMLElement, anchor: HTMLElement): void => {
	const rect = anchor.getBoundingClientRect();
	const box = popover.getBoundingClientRect();
	const margin = 4;
	let left = rect.right - box.width;
	left = Math.max(margin, Math.min(left, Math.max(margin, window.innerWidth - box.width - margin)));
	const fitsBelow = rect.bottom + margin + box.height <= window.innerHeight - margin;
	let top = fitsBelow ? rect.bottom + margin : rect.top - box.height - margin;
	top = Math.max(margin, Math.min(top, Math.max(margin, window.innerHeight - box.height - margin)));
	popover.style.left = `${Math.round(left)}px`;
	popover.style.top = `${Math.round(top)}px`;
};

interface PopoverHandle {
	isOpen(): boolean;
	open(render: (body: HTMLElement) => void): void;
	close(): void;
}

const createTrayPopover = (anchor: HTMLElement, ariaLabel: string, extraClass = ''): PopoverHandle => {
	let popup: HTMLElement | null = null;

	const close = (): void => {
		if (!popup) return;
		popup.remove();
		popup = null;
		anchor.setAttribute('aria-expanded', 'false');
		anchor.classList.remove('vo-tray-open');
		document.removeEventListener('pointerdown', onOutside, true);
		window.removeEventListener('keydown', onKey, true);
		window.removeEventListener('resize', close);
		window.removeEventListener('blur', close);
		window.removeEventListener('vibeos:dismiss-context-menus', onDismiss);
	};

	const onOutside = (event: PointerEvent): void => {
		const target = event.target as Node | null;
		if (target && (popup?.contains(target) || anchor.contains(target))) return;
		close();
	};

	const onKey = (event: KeyboardEvent): void => {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			close();
			anchor.focus({ preventScroll: true });
		}
	};

	const onDismiss = (event: Event): void => {
		const source = (event as CustomEvent<{ source?: unknown } | undefined>).detail?.source;
		if (source && source === popup) return;
		close();
	};

	return {
		isOpen: () => popup !== null,
		close,
		open(render) {
			close();
			const el = create('div', `vo-tray-popover vgtk-theme ${extraClass}`.trim());
			el.setAttribute('role', 'dialog');
			el.setAttribute('aria-label', ariaLabel);
			render(el);
			popup = el;
			document.body.append(el);
			window.dispatchEvent(new CustomEvent('vibeos:dismiss-context-menus', { detail: { source: el } }));
			placePopover(el, anchor);
			anchor.setAttribute('aria-expanded', 'true');
			anchor.classList.add('vo-tray-open');
			document.addEventListener('pointerdown', onOutside, true);
			window.addEventListener('keydown', onKey, true);
			window.addEventListener('resize', close);
			window.addEventListener('blur', close);
			window.addEventListener('vibeos:dismiss-context-menus', onDismiss);
		},
	};
};

const bindInstantActivate = (el: HTMLElement, handler: (event: Event) => void): void => {
	let handledByPointerDown = false;
	el.addEventListener('pointerdown', (event: PointerEvent) => {
		if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
		handledByPointerDown = true;
		handler(event);
	});
	el.addEventListener('click', (event: MouseEvent) => {
		if (handledByPointerDown) {
			handledByPointerDown = false;
			if (event.detail > 0) {
				event.stopPropagation();
				return;
			}
		}
		handler(event);
	});
	el.addEventListener('pointercancel', () => {
		handledByPointerDown = false;
	});
};

const createTrayButton = (label: string, iconPath: string): { button: HTMLButtonElement; icon: HTMLImageElement } => {
	const button = create('button', 'vo-systray-item');
	button.type = 'button';
	button.setAttribute('aria-label', label);
	button.setAttribute('aria-haspopup', 'dialog');
	button.setAttribute('aria-expanded', 'false');
	const icon = create('img', 'vo-systray-icon');
	icon.src = iconUrl(iconPath);
	icon.alt = '';
	icon.draggable = false;
	button.append(icon);
	return { button, icon };
};

const networkIconFor = (online: boolean, snap: NetworkSnapshot): string => {
	if (!online) return 'status/16/network-offline.png';
	const vlan = activeVlan(snap);
	if (vlan?.state === 'refused' || vlan?.state === 'down') return 'status/16/network-error.png';
	if (vlan?.state === 'joined' || snap.eth.rxBytes > 0 || snap.eth.txBytes > 0) {
		return 'status/16/network-transmit-receive.png';
	}
	return 'status/16/network-idle.png';
};

export const mountSystrayApplets = (container: HTMLElement): (() => void) => {
	installAudioMixerSync();
	setNotificationIconResolver(iconUrl);
	installNotificationBridge();

	const cleanups: Array<() => void> = [];

	// --- 1. Network Manager / Wisp Relay Applet ---
	const net = createTrayButton('Network Status', 'status/16/network-idle.png');
	net.button.dataset.trayApplet = 'network';
	const netPopover = createTrayPopover(net.button, 'Network status', 'vo-tray-network');
	let probeResult = '';
	let probing = false;
	let vlanBusy = false;

	const updateNetButton = (): void => {
		const online = typeof navigator === 'undefined' ? true : navigator.onLine;
		const snap = getNetworkState();
		const relay = getRelayUrl();
		const vlan = activeVlan(snap);
		net.icon.src = iconUrl(networkIconFor(online, snap));
		const vlanText = vlan ? `vLAN: ${vlan.state}${vlan.room ? ` (${vlan.room})` : ''}` : 'vLAN: off';
		net.button.title = `Network: ${online ? 'Online' : 'Offline'}\nRelay: ${relay}\n${vlanText}`;
	};

	const renderNetPopover = (panel: HTMLElement): void => {
		const online = typeof navigator === 'undefined' ? true : navigator.onLine;
		const snap = getNetworkState();
		const relay = getRelayUrl();
		const vlan = activeVlan(snap);

		const titleRow = create('div', 'vo-tray-header');
		titleRow.append(
			create('strong', '', 'Network Connections'),
			create('span', `vo-tray-pill ${online ? 'vo-tray-pill-ok' : 'vo-tray-pill-err'}`, online ? 'Online' : 'Offline')
		);

		const relaySection = create('div', 'vo-tray-section');
		const relayHead = create('div', 'vo-tray-section-title', 'Wisp Relay');
		const relayRow = create('div', 'vo-tray-kv');
		relayRow.append(create('span', 'vo-tray-k', 'Endpoint'), create('code', 'vo-tray-v vo-tray-mono', relay));
		const probeRow = create('div', 'vo-tray-actions');
		const probeBtn = create('button', 'vo-tray-btn', probing ? 'Probing...' : 'Probe Relay');
		probeBtn.type = 'button';
		probeBtn.disabled = probing;
		probeBtn.addEventListener('click', async () => {
			probing = true;
			probeResult = 'Checking...';
			if (netPopover.isOpen()) netPopover.open(renderNetPopover);
			const started = performance.now();
			const ok = await probeRelay(getRelayUrl());
			const ms = Math.max(1, Math.round(performance.now() - started));
			probing = false;
			probeResult = ok ? `Reachable (${ms} ms)` : 'Unreachable';
			if (netPopover.isOpen()) netPopover.open(renderNetPopover);
		});
		probeRow.append(probeBtn);
		if (probeResult) probeRow.append(create('span', 'vo-tray-muted', probeResult));
		relaySection.append(relayHead, relayRow, probeRow);

		const ethSection = create('div', 'vo-tray-section');
		ethSection.append(create('div', 'vo-tray-section-title', 'Virtual Ethernet (eth0)'));
		const ethIp = create('div', 'vo-tray-kv');
		ethIp.append(create('span', 'vo-tray-k', 'Address'), create('span', 'vo-tray-v vo-tray-mono', `${snap.eth.ip} / ${snap.eth.gateway}`));
		const ethTraffic = create('div', 'vo-tray-kv');
		ethTraffic.append(
			create('span', 'vo-tray-k', 'Traffic'),
			create('span', 'vo-tray-v vo-tray-mono', `RX ${formatBytesCompact(snap.eth.rxBytes)} / TX ${formatBytesCompact(snap.eth.txBytes)}`)
		);
		ethSection.append(ethIp, ethTraffic);

		const vlanSection = create('div', 'vo-tray-section');
		const vlanState = vlan?.state ?? 'off';
		const vlanHead = create('div', 'vo-tray-section-head');
		vlanHead.append(
			create('span', 'vo-tray-section-title', 'holyWisp vLAN (vlan0)'),
			create('span', `vo-tray-pill ${vlanState === 'joined' ? 'vo-tray-pill-ok' : vlanState === 'refused' || vlanState === 'down' ? 'vo-tray-pill-err' : ''}`, vlanState)
		);
		vlanSection.append(vlanHead);
		if (vlan && vlan.vip) {
			const vipRow = create('div', 'vo-tray-kv');
			vipRow.append(
				create('span', 'vo-tray-k', 'Virtual IP'),
				create('span', 'vo-tray-v vo-tray-mono', `${formatIpv4HostOrder(vlan.vip)}/${vlan.prefixLen || 24}`)
			);
			vlanSection.append(vipRow);
		}
		if (vlan?.room) {
			const roomRow = create('div', 'vo-tray-kv');
			roomRow.append(
				create('span', 'vo-tray-k', 'Room'),
				create('span', 'vo-tray-v', `${vlan.room} (${vlan.members.length} ${vlan.members.length === 1 ? 'peer' : 'peers'})`)
			);
			vlanSection.append(roomRow);
		}
		if (vlan?.lastError) {
			vlanSection.append(create('div', 'vo-tray-error', vlan.lastError));
		}
		const vlanActions = create('div', 'vo-tray-actions');
		const runVlanOp = async (op: 'ensure' | 'renew' | 'release'): Promise<void> => {
			vlanBusy = true;
			if (netPopover.isOpen()) netPopover.open(renderNetPopover);
			try {
				await requestVlan(op, 2500);
			} finally {
				vlanBusy = false;
				updateNetButton();
				if (netPopover.isOpen()) netPopover.open(renderNetPopover);
			}
		};
		if (vlanState === 'joined') {
			const renewBtn = create('button', 'vo-tray-btn', 'Renew');
			renewBtn.type = 'button';
			renewBtn.disabled = vlanBusy;
			renewBtn.addEventListener('click', () => void runVlanOp('renew'));
			const leaveBtn = create('button', 'vo-tray-btn', 'Disconnect');
			leaveBtn.type = 'button';
			leaveBtn.disabled = vlanBusy;
			leaveBtn.addEventListener('click', () => void runVlanOp('release'));
			vlanActions.append(renewBtn, leaveBtn);
		} else {
			const joinBtn = create('button', 'vo-tray-btn', vlanBusy ? 'Working...' : 'Connect vLAN');
			joinBtn.type = 'button';
			joinBtn.disabled = vlanBusy;
			joinBtn.addEventListener('click', () => void runVlanOp('ensure'));
			vlanActions.append(joinBtn);
		}
		vlanSection.append(vlanActions);

		panel.replaceChildren(titleRow, relaySection, ethSection, vlanSection);
	};

	bindInstantActivate(net.button, (event) => {
		event.stopPropagation();
		if (netPopover.isOpen()) netPopover.close();
		else netPopover.open(renderNetPopover);
	});

	const onOnlineOffline = (): void => {
		updateNetButton();
		if (netPopover.isOpen()) netPopover.open(renderNetPopover);
	};
	window.addEventListener('online', onOnlineOffline);
	window.addEventListener('offline', onOnlineOffline);
	cleanups.push(() => {
		window.removeEventListener('online', onOnlineOffline);
		window.removeEventListener('offline', onOnlineOffline);
		netPopover.close();
	});
	cleanups.push(
		onNetworkState(() => {
			updateNetButton();
			if (netPopover.isOpen()) netPopover.open(renderNetPopover);
		})
	);
	cleanups.push(
		onRelayChange(() => {
			updateNetButton();
			if (netPopover.isOpen()) netPopover.open(renderNetPopover);
		})
	);

	// --- 2. PulseAudio Volume Applet ---
	const vol = createTrayButton('Audio Volume', volumeIconFor(getAudioMixerState().volume, getAudioMixerState().muted));
	vol.button.dataset.trayApplet = 'volume';
	const volPopover = createTrayPopover(vol.button, 'Audio volume', 'vo-tray-volume');
	let volSliderEl: HTMLInputElement | null = null;
	let volValueEl: HTMLElement | null = null;
	let volMuteBtnEl: HTMLButtonElement | null = null;
	let volStreamsEl: HTMLElement | null = null;

	const syncVolumeUi = (): void => {
		const state = getAudioMixerState();
		vol.icon.src = iconUrl(volumeIconFor(state.volume, state.muted));
		vol.button.title = state.muted
			? `Audio: Muted (${state.volume}%)\nMiddle-click to unmute, scroll to adjust`
			: `Audio Volume: ${state.volume}%\nMiddle-click to mute, scroll to adjust`;
		if (volSliderEl) volSliderEl.value = String(state.volume);
		if (volValueEl) volValueEl.textContent = state.muted ? 'Muted' : `${state.volume}%`;
		if (volMuteBtnEl) {
			volMuteBtnEl.setAttribute('aria-pressed', String(state.muted));
			volMuteBtnEl.textContent = state.muted ? 'Unmute' : 'Mute';
		}
		if (volStreamsEl) {
			volStreamsEl.textContent = state.streams === 0
				? 'No active audio streams'
				: `${state.streams} active audio ${state.streams === 1 ? 'stream' : 'streams'}`;
		}
	};

	const renderVolumePopover = (panel: HTMLElement): void => {
		const state = getAudioMixerState();
		const header = create('div', 'vo-tray-header');
		const valueLabel = create('span', 'vo-tray-mono', state.muted ? 'Muted' : `${state.volume}%`);
		header.append(create('strong', '', 'Audio Output'), valueLabel);

		const sliderRow = create('div', 'vo-tray-slider-row');
		const muteBtn = create('button', 'vo-tray-btn', state.muted ? 'Unmute' : 'Mute');
		muteBtn.type = 'button';
		muteBtn.setAttribute('aria-pressed', String(state.muted));
		muteBtn.addEventListener('click', () => toggleMute());

		const slider = create('input', 'vo-tray-slider');
		slider.type = 'range';
		slider.min = '0';
		slider.max = '100';
		slider.step = '1';
		slider.value = String(state.volume);
		slider.setAttribute('aria-label', 'Master volume');
		slider.addEventListener('input', () => setVolume(Number(slider.value)));
		sliderRow.append(muteBtn, slider);

		const presets = create('div', 'vo-tray-actions');
		for (const level of [0, 25, 50, 75, 100]) {
			const preset = create('button', 'vo-tray-chip', `${level}%`);
			preset.type = 'button';
			preset.addEventListener('click', () => {
				if (level === 0) setMuted(true);
				else {
					setMuted(false);
					setVolume(level);
				}
			});
			presets.append(preset);
		}

		const streams = create(
			'div',
			'vo-tray-muted vo-tray-streams',
			state.streams === 0 ? 'No active audio streams' : `${state.streams} active audio ${state.streams === 1 ? 'stream' : 'streams'}`
		);

		volSliderEl = slider;
		volValueEl = valueLabel;
		volMuteBtnEl = muteBtn;
		volStreamsEl = streams;
		panel.replaceChildren(header, sliderRow, presets, streams);
	};

	bindInstantActivate(vol.button, (event) => {
		event.stopPropagation();
		if (volPopover.isOpen()) {
			volPopover.close();
			volSliderEl = null;
			volValueEl = null;
			volMuteBtnEl = null;
			volStreamsEl = null;
		} else {
			volPopover.open(renderVolumePopover);
		}
	});
	vol.button.addEventListener('auxclick', (event) => {
		if (event.button !== 1) return;
		event.preventDefault();
		event.stopPropagation();
		toggleMute();
	});
	vol.button.addEventListener(
		'wheel',
		(event) => {
			event.preventDefault();
			adjustVolume(event.deltaY < 0 ? 5 : -5);
		},
		{ passive: false }
	);
	cleanups.push(onAudioMixerChange(syncVolumeUi));
	cleanups.push(() => volPopover.close());

	// --- 3. Notifications / Do Not Disturb Applet ---
	const notif = createTrayButton('Notifications', 'status/16/xfce4-notifyd.png');
	notif.button.dataset.trayApplet = 'notifications';
	const notifBadge = create('span', 'vo-systray-badge');
	notifBadge.hidden = true;
	notif.button.append(notifBadge);
	const notifPopover = createTrayPopover(notif.button, 'Notifications', 'vo-tray-notifications');

	const updateNotifButton = (): void => {
		const state = getNotificationCenterState();
		notif.button.classList.toggle('vo-systray-dnd', state.doNotDisturb);
		notifBadge.hidden = state.unread === 0;
		notifBadge.textContent = state.unread > 9 ? '9+' : String(state.unread);
		notif.button.title = state.doNotDisturb
			? `Notifications: Do Not Disturb (${state.items.length} logged)\nMiddle-click to resume`
			: state.unread > 0
				? `Notifications: ${state.unread} unread\nMiddle-click for Do Not Disturb`
				: 'Notifications\nMiddle-click for Do Not Disturb';
	};

	const renderNotifPopover = (panel: HTMLElement): void => {
		const state = getNotificationCenterState();
		const header = create('div', 'vo-tray-header');
		const dndLabel = create('label', 'vo-tray-toggle');
		const dndCheck = create('input');
		dndCheck.type = 'checkbox';
		dndCheck.checked = state.doNotDisturb;
		dndCheck.addEventListener('change', () => setDoNotDisturb(dndCheck.checked));
		dndLabel.append(dndCheck, create('span', '', 'Do Not Disturb'));
		header.append(create('strong', '', 'Notifications'), dndLabel);

		const list = create('div', 'vo-tray-notif-list');
		if (state.items.length === 0) {
			list.append(create('div', 'vo-tray-empty', 'No notifications'));
		} else {
			for (const item of state.items) {
				const row = create('div', 'vo-tray-notif-item');
				const img = create('img', 'vo-tray-notif-icon');
				img.src = iconUrl(item.icon);
				img.alt = '';
				img.draggable = false;
				const content = create('div', 'vo-tray-notif-content');
				const top = create('div', 'vo-tray-notif-top');
				top.append(
					create('strong', 'vo-tray-notif-summary', item.summary),
					create('span', 'vo-tray-notif-time', formatRelativeTime(item.timestamp))
				);
				content.append(top);
				if (item.body) content.append(create('div', 'vo-tray-notif-body', item.body));
				const dismiss = create('button', 'vo-tray-notif-dismiss', '×');
				dismiss.type = 'button';
				dismiss.setAttribute('aria-label', 'Remove notification');
				dismiss.addEventListener('click', () => removeNotification(item.id));
				row.append(img, content, dismiss);
				list.append(row);
			}
		}

		const footer = create('div', 'vo-tray-actions vo-tray-notif-footer');
		const testBtn = create('button', 'vo-tray-btn', 'Test Notification');
		testBtn.type = 'button';
		testBtn.addEventListener('click', () => {
			notifyDesktop({
				summary: 'vibeOS Notifications',
				body: state.doNotDisturb
					? 'Do Not Disturb is enabled, so this notification was logged silently.'
					: 'Desktop notifications are active.',
				appName: 'Notification Daemon',
				icon: 'status/16/xfce4-notifyd.png',
			});
		});
		const clearBtn = create('button', 'vo-tray-btn', 'Clear All');
		clearBtn.type = 'button';
		clearBtn.disabled = state.items.length === 0;
		clearBtn.addEventListener('click', () => clearNotifications());
		footer.append(testBtn, clearBtn);

		panel.replaceChildren(header, list, footer);
	};

	bindInstantActivate(notif.button, (event) => {
		event.stopPropagation();
		if (notifPopover.isOpen()) {
			notifPopover.close();
		} else {
			markAllNotificationsRead();
			notifPopover.open(renderNotifPopover);
		}
	});
	notif.button.addEventListener('auxclick', (event) => {
		if (event.button !== 1) return;
		event.preventDefault();
		event.stopPropagation();
		toggleDoNotDisturb();
	});
	cleanups.push(
		onNotificationCenterChange(() => {
			updateNotifButton();
			if (notifPopover.isOpen()) notifPopover.open(renderNotifPopover);
		})
	);
	cleanups.push(() => notifPopover.close());

	updateNetButton();
	syncVolumeUi();
	updateNotifButton();

	container.replaceChildren(net.button, vol.button, notif.button);

	return () => {
		for (const cleanup of cleanups) cleanup();
		container.replaceChildren();
	};
};
