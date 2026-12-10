import type { DesktopAPI, DesktopWindow } from './types';
import { createMouseLockIconSvg } from './pointerLockCursor';
import './welcome.css';

const storageKey = 'vibeos.welcome.showOnBoot.v1';
let showOnBoot = true;
let openWindow: DesktopWindow | null = null;

try {
	showOnBoot = localStorage.getItem(storageKey) !== 'false';
} catch { /* the welcome window still works when storage is unavailable */ }

export const readWelcomeOnBoot = (): boolean => showOnBoot;

export const saveWelcomeOnBoot = (enabled: boolean): void => {
	showOnBoot = enabled;
	try { localStorage.setItem(storageKey, String(enabled)); } catch { /* storage unavailable */ }
	window.dispatchEvent(new CustomEvent('vibeos:welcome-changed', {detail: enabled}));
};

const element = <K extends keyof HTMLElementTagNameMap>(
	tag: K, className = '', text = '',
): HTMLElementTagNameMap[K] => {
	const node = document.createElement(tag);
	if(className)node.className = className;
	if(text)node.textContent = text;
	return node;
};

type BuildCommit = {hash: string; author: string; time: number; subject: string};
declare const __VIBEOS_COMMITS__: readonly BuildCommit[] | undefined;
const commits = typeof __VIBEOS_COMMITS__ === 'undefined' ? [] : __VIBEOS_COMMITS__;

// Return the next instant at which the displayed text changes.
export function relativeCommitTime(time: number, now = Date.now()): {text: string; next: number} {
	const age = Math.max(0, now - time * 1000);
	const seconds = Math.floor(age / 1000);
	const boundary = (unit: number) => Math.max(1, time * 1000 + (Math.floor(age / unit) + 1) * unit - now);
	if(seconds < 60) return {text: seconds === 0 ? 'just now' : seconds === 1 ? 'a second ago' : `${seconds} seconds ago`, next: boundary(1000)};
	const minutes = Math.floor(seconds / 60);
	if(minutes < 60) return {text: minutes === 1 ? 'a minute ago' : `${minutes} minutes ago`, next: boundary(60000)};
	const hours = Math.floor(minutes / 60);
	if(hours < 24) return {text: hours === 1 ? 'an hour ago' : `${hours} hours ago`, next: boundary(3600000)};
	const days = Math.floor(hours / 24);
	if(days < 30) return {text: days === 1 ? 'yesterday' : `${days} days ago`, next: boundary(86400000)};
	return {text: new Date(time * 1000).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric'}), next: Infinity};
}

function mountCommits(panel: HTMLElement, api: DesktopAPI): () => void {
	if(!commits.length)return () => {};
	const section = element('div', 'vo-welcome-commits');
	section.append(element('h3', '', 'Last commits:'));
	const list = element('ul');
	const entries = commits.map(commit => {
		const item = element('li');
		item.title = new Date(commit.time * 1000).toLocaleString();
		const link = element('a', '', commit.hash.slice(0, 7));
		link.href = `https://github.com/Fracital/vibeOS/commit/${commit.hash}`;
		link.addEventListener('click', event => {
			event.preventDefault();
			api.openBrowser(link.href);
		});
		const time = element('time');
		time.dateTime = new Date(commit.time * 1000).toISOString();
		item.append(link, document.createTextNode(`: ${commit.subject} (${commit.author}, `), time, document.createTextNode(')'));
		list.append(item);
		return {commit, time};
	});
	section.append(list);
	panel.append(section);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const update = () => {
		const now = Date.now();
		let next = Infinity;
		for(const {commit, time} of entries){
			const relative = relativeCommitTime(commit.time, now);
			if(time.textContent !== relative.text)time.textContent = relative.text;
			next = Math.min(next, relative.next);
		}
		if(Number.isFinite(next))timer = setTimeout(update, Math.min(next, 2147483647));
	};
	update();
	return () => clearTimeout(timer);
}

type WelcomeSection = 'start' | 'browse' | 'apps' | 'personalize';

export const openWelcome = (api: DesktopAPI): void => {
	if(openWindow?.element.isConnected){
		openWindow.focus();
		return;
	}

	const win = api.openWindow({
		// the boot opens it without vibeos-open: this names its application
		appId: 'welcome',
		title: 'Getting Started with vibeOS',
		icon: 'categories/24/applications-system.png',
		width: 560,
		height: 348,
		minWidth: 320,
		minHeight: 250,
		position: 'center',
		resizable: false,
		render(window) {
			const root = element('div', 'vo-welcome');
			const masthead = element('header', 'vo-welcome-masthead');
			const emblem = element('span', 'vo-welcome-emblem');
			emblem.setAttribute('aria-hidden', 'true');
			for(const color of ['blue', 'orange', 'green', 'cyan']){
				emblem.append(element('i', 'vo-welcome-tile-' + color));
			}
			const brand = element('div', 'vo-welcome-brand');
			brand.append(element('strong', '', 'vibeOS'), element('span', '', 'Getting Started'));
			masthead.append(emblem, brand);
			const body = element('div', 'vo-welcome-body');
			const navigation = element('nav', 'vo-welcome-nav');
			navigation.setAttribute('aria-label', 'Getting started topics');
			const panel = element('section', 'vo-welcome-panel');
			panel.setAttribute('aria-live', 'polite');
			body.append(navigation, panel);
			const footer = element('footer', 'vo-welcome-footer');
			const startupLabel = element('label', 'vo-welcome-startup');
			const startup = element('input');
			startup.type = 'checkbox';
			startup.checked = readWelcomeOnBoot();
			startup.addEventListener('change', () => saveWelcomeOnBoot(startup.checked));
			startupLabel.append(startup, element('span', '', 'Show this screen at startup'));
			const actions = element('div', 'vo-welcome-actions');
			const never = element('button', 'vo-welcome-button', 'Never show again');
			never.type = 'button';
			never.addEventListener('click', () => {
				saveWelcomeOnBoot(false);
				window.close();
			});
			const close = element('button', 'vo-welcome-button vo-welcome-primary', 'Close');
			close.type = 'button';
			close.addEventListener('click', () => window.close());
			actions.append(never, close);
			footer.append(startupLabel, actions);
			root.append(masthead, body, footer);
			window.content.classList.add('vo-welcome-window');
			window.content.append(root);

			const topics: Array<{id: WelcomeSection; label: string; heading: string; intro: string; tip: string; action?: {label: string; run: () => void}}> = [
				{id: 'start', label: 'Getting Started', heading: 'Welcome to vibeOS',
					intro: 'Your desktop is ready. Choose Applications at the top left to find tools, games, and settings.',
					tip: 'Move windows by their title bars, resize them from their edges, and use the orange close button when you are finished.'},
				{id: 'browse', label: 'Explore the Internet', heading: 'Browse the Web',
					intro: 'vibeBrowser opens websites through the built-in STomp web proxy.',
					tip: 'Enter a website address or search in the address bar. Use Ctrl+T to open a new browser tab.',
					action: {label: 'Open vibeBrowser', run: () => api.openBrowser()}},
				{id: 'apps', label: 'Find Your Apps', heading: 'Applications and Games',
					intro: 'The Applications menu includes a text editor, emulator, classic games, and an App Manager.',
					tip: 'Try Games for 2048 and Tetris, or Installed Apps to manage website launchers.',
					action: {label: 'Open App Manager', run: () => api.openAppManager()}},
				{id: 'personalize', label: 'Customize vibeOS', heading: 'Make It Yours',
					intro: 'Change the wallpaper, mouse cursor, and other settings from the Applications menu.',
					tip: 'You can show this welcome screen again at any time from Settings, even after choosing Never show again.'},
			];
			const buttons = new Map<WelcomeSection, HTMLButtonElement>();
			let selected: WelcomeSection = 'start';
			let stopCommits = () => {};
			const renderTopic = () => {
				stopCommits();
				const topic = topics.find(item => item.id === selected) ?? topics[0];
				for(const [key, button] of buttons){
					button.classList.toggle('vo-welcome-selected', key === selected);
					button.setAttribute('aria-current', key === selected ? 'page' : 'false');
				}
				panel.replaceChildren(
					element('h2', '', topic.heading),
					element('p', '', topic.intro),
					element('p', 'vo-welcome-tip', topic.tip),
				);
				if(topic.id === 'start'){
					const mouseTip = element('p', 'vo-welcome-tip vo-welcome-mouse-tip');
					const badge = element('span', 'vo-welcome-icon-badge');
					badge.append(createMouseLockIconSvg(14));
					mouseTip.append(
						document.createTextNode('Click the '),
						badge,
						document.createTextNode(' button in the top right of the taskbar (next to the workspace switcher) to lock or unlock your mouse.'),
					);
					panel.append(mouseTip);
					stopCommits = mountCommits(panel, api);
				}
				if(topic.action){
					const action = element('button', 'vo-welcome-link', topic.action.label);
					action.type = 'button';
					action.addEventListener('click', topic.action.run);
					panel.append(action);
				}
			};
			for(const topic of topics){
				const button = element('button', 'vo-welcome-nav-item', topic.label);
				button.type = 'button';
				button.addEventListener('click', () => {
					selected = topic.id;
					renderTopic();
				});
				navigation.append(button);
				buttons.set(topic.id, button);
			}
			renderTopic();
			const onSettingChange = () => { startup.checked = readWelcomeOnBoot(); };
			const onKeyDown = (event: KeyboardEvent) => {
				if(event.key !== 'Escape' || event.defaultPrevented)return;
				if(!window.element.classList.contains('vo-active'))return;
				event.preventDefault();
				event.stopPropagation();
				window.close();
			};
			globalThis.window.addEventListener('vibeos:welcome-changed', onSettingChange);
			document.addEventListener('keydown', onKeyDown, {capture: true});
			return () => {
				stopCommits();
				globalThis.window.removeEventListener('vibeos:welcome-changed', onSettingChange);
				document.removeEventListener('keydown', onKeyDown, {capture: true});
				if(openWindow === window)openWindow = null;
			};
		},
	});
	openWindow = win;
};

export const bootWelcome = (api: DesktopAPI): void => {
	if(readWelcomeOnBoot())openWelcome(api);
};
