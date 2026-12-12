// Desktop notification center and Do Not Disturb state (xfce4-notifyd
// counterpart for the HTML desktop shell). Shows transient Arc/XFCE toasts
// in the top-right corner when Do Not Disturb is off and keeps a bounded
// history for the systray notification indicator.

const DND_STORAGE_KEY = 'vibeos.notify.dnd.v1';
const MAX_HISTORY = 50;
const DEFAULT_TIMEOUT_MS = 5000;

export type NotificationUrgency = 'low' | 'normal' | 'critical';

export interface DesktopNotificationInput {
	summary: string;
	body?: string;
	appName?: string;
	icon?: string;
	timeoutMs?: number;
	urgency?: NotificationUrgency;
}

export interface DesktopNotificationItem {
	id: number;
	summary: string;
	body: string;
	appName: string;
	icon: string;
	timestamp: number;
	urgency: NotificationUrgency;
	read: boolean;
}

export interface NotificationCenterState {
	doNotDisturb: boolean;
	unread: number;
	items: readonly DesktopNotificationItem[];
}

type CenterListener = (state: NotificationCenterState) => void;

let nextId = 1;
let doNotDisturb = false;
let items: DesktopNotificationItem[] = [];
let installed = false;
let toastStack: HTMLElement | null = null;
let resolveIcon = (name: string): string => (name.startsWith('/') ? name : `/tango/${name}`);
const listeners = new Set<CenterListener>();

export const setNotificationIconResolver = (resolver: (name: string) => string): void => {
	resolveIcon = resolver;
};

try {
	doNotDisturb = globalThis.localStorage?.getItem(DND_STORAGE_KEY) === '1';
} catch {
	/* storage unavailable */
}

const saveDnd = (): void => {
	try {
		globalThis.localStorage?.setItem(DND_STORAGE_KEY, doNotDisturb ? '1' : '0');
	} catch {
		/* storage unavailable */
	}
};

export const unreadNotificationCount = (): number => items.reduce((sum, item) => sum + (item.read ? 0 : 1), 0);

export const getNotificationCenterState = (): NotificationCenterState => ({
	doNotDisturb,
	unread: unreadNotificationCount(),
	items,
});

const emit = (): void => {
	const snapshot = getNotificationCenterState();
	for (const listener of [...listeners]) {
		try {
			listener(snapshot);
		} catch {
			/* isolate listener failures */
		}
	}
};

const ensureToastStack = (): HTMLElement | null => {
	if (typeof document === 'undefined') return null;
	if (toastStack && toastStack.isConnected) return toastStack;
	const host = document.getElementById('vibeos-root') ?? document.body;
	if (!host) return null;
	const stack = document.createElement('div');
	stack.id = 'vibeos-notify-stack';
	stack.className = 'vo-notify-stack';
	stack.setAttribute('aria-live', 'polite');
	stack.setAttribute('aria-label', 'Desktop notifications');
	host.append(stack);
	toastStack = stack;
	return stack;
};

const showToast = (item: DesktopNotificationItem, timeoutMs: number): void => {
	const stack = ensureToastStack();
	if (!stack) return;
	const toast = document.createElement('div');
	toast.className = 'vo-notify-toast';
	toast.dataset.urgency = item.urgency;
	toast.setAttribute('role', 'status');

	const icon = document.createElement('img');
	icon.className = 'vo-notify-toast-icon';
	icon.src = resolveIcon(item.icon);
	icon.alt = '';
	icon.draggable = false;

	const body = document.createElement('div');
	body.className = 'vo-notify-toast-body';
	const header = document.createElement('div');
	header.className = 'vo-notify-toast-header';
	const title = document.createElement('strong');
	title.className = 'vo-notify-toast-summary';
	title.textContent = item.summary;
	const close = document.createElement('button');
	close.type = 'button';
	close.className = 'vo-notify-toast-close';
	close.setAttribute('aria-label', 'Dismiss notification');
	close.textContent = '×';
	header.append(title, close);
	body.append(header);

	if (item.body) {
		const text = document.createElement('p');
		text.className = 'vo-notify-toast-text';
		text.textContent = item.body;
		body.append(text);
	}
	if (item.appName) {
		const meta = document.createElement('span');
		meta.className = 'vo-notify-toast-app';
		meta.textContent = item.appName;
		body.append(meta);
	}

	toast.append(icon, body);
	stack.prepend(toast);

	let timer = 0;
	const dismiss = (): void => {
		clearTimeout(timer);
		toast.classList.add('vo-notify-toast-leaving');
		window.setTimeout(() => toast.remove(), 100);
	};
	const arm = (): void => {
		if (timeoutMs <= 0) return;
		clearTimeout(timer);
		timer = window.setTimeout(dismiss, timeoutMs);
	};
	close.addEventListener('click', (event) => {
		event.stopPropagation();
		dismiss();
	});
	toast.addEventListener('pointerenter', () => clearTimeout(timer));
	toast.addEventListener('pointerleave', arm);
	arm();
};

export const notifyDesktop = (input: DesktopNotificationInput): DesktopNotificationItem => {
	const item: DesktopNotificationItem = {
		id: nextId++,
		summary: input.summary.trim() || 'Notification',
		body: input.body?.trim() ?? '',
		appName: input.appName?.trim() ?? 'vibeOS',
		icon: input.icon?.trim() || 'status/16/dialog-information.png',
		timestamp: Date.now(),
		urgency: input.urgency ?? 'normal',
		read: false,
	};
	items = [item, ...items].slice(0, MAX_HISTORY);
	if (!doNotDisturb || item.urgency === 'critical') {
		showToast(item, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	}
	emit();
	return item;
};

export const isDoNotDisturb = (): boolean => doNotDisturb;

export const setDoNotDisturb = (next: boolean): void => {
	if (doNotDisturb === next) return;
	doNotDisturb = next;
	saveDnd();
	emit();
};

export const toggleDoNotDisturb = (): boolean => {
	setDoNotDisturb(!doNotDisturb);
	return doNotDisturb;
};

export const markAllNotificationsRead = (): void => {
	if (!items.some((item) => !item.read)) return;
	items = items.map((item) => (item.read ? item : { ...item, read: true }));
	emit();
};

export const removeNotification = (id: number): void => {
	const next = items.filter((item) => item.id !== id);
	if (next.length === items.length) return;
	items = next;
	emit();
};

export const clearNotifications = (): void => {
	if (!items.length) return;
	items = [];
	emit();
};

export const onNotificationCenterChange = (listener: CenterListener): (() => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

export const installNotificationBridge = (): void => {
	if (installed || typeof window === 'undefined') return;
	installed = true;
	window.addEventListener('vibeos:notify', (event) => {
		const detail = (event as CustomEvent<DesktopNotificationInput | undefined>).detail;
		if (!detail || typeof detail.summary !== 'string') return;
		notifyDesktop(detail);
	});
	(window as unknown as { __vibeNotify?: unknown }).__vibeNotify = {
		notify: notifyDesktop,
		isDoNotDisturb,
		setDoNotDisturb,
		toggleDoNotDisturb,
		markAllRead: markAllNotificationsRead,
		remove: removeNotification,
		clear: clearNotifications,
		getState: getNotificationCenterState,
		subscribe: onNotificationCenterChange,
	};
};
