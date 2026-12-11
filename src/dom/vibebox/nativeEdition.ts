// the vibeBox edition of the manager: the Rust engine (vibe-cpu, vibe-dev, vibe-jit) behind the
// vibebox CLI in rust/crates/vibe-box. Everything the TypeScript vibeDOS engine runs today lives in
// the vibeBox (Legacy) edition; docs/VIBENATIVE_ROADMAP.md describes the split.

import { vbIconEl, vbIconUrl } from './wizard';

export type VibeBoxEdition = 'native' | 'legacy';

export const VIBEBOX_EDITION_LABELS: Record<VibeBoxEdition, string> = {
	native: 'vibeBox',
	legacy: 'vibeBox (Legacy)',
};

// flipped to true by the change that ships the wasm32 build of vibe-dev and vibe-cpu and its runner;
// until then the page has no Rust engine to call and says so
export const VIBEBOX_NATIVE_WASM_READY = false;

interface NativeFeature {
	name: string;
	crate: string;
	state: string;
}

// what the Rust crates do as of 2026-12-11, from their tests and examples
const NATIVE_FEATURES: NativeFeature[] = [
	{ name: 'x86 interpreter (16, 32 and 64-bit modes)', crate: 'vibe-cpu', state: 'Native hosts, checked against the host CPU by vibe-cpu-diff' },
	{ name: 'VDS1 snapshot resume (states saved in vibeBox (Legacy))', crate: 'vibe-dev', state: 'Native hosts, MS-DOS resumes to a prompt' },
	{ name: 'PIC, PIT, 8042, CMOS, FDC, VGA, Bochs SVGA, PCI, HLE BIOS', crate: 'vibe-dev', state: 'Native hosts' },
	{ name: 'Cranelift block JIT with lazy flags and block linking', crate: 'vibe-jit', state: 'x86_64 hosts only' },
	{ name: 'Running in the browser (wasm32 build)', crate: 'vibe-box', state: VIBEBOX_NATIVE_WASM_READY ? 'Ready' : 'Coming soon' },
];

export function renderNativeEditionPane(host: HTMLElement, openLegacy: () => void): void {
	const pane = document.createElement('div');
	pane.className = 'vibebox-scroll-pane vibebox-native-pane';

	const panel = document.createElement('div');
	panel.className = 'vibebox-welcome-panel';
	const logo = document.createElement('img');
	logo.className = 'vibebox-welcome-logo';
	logo.src = vbIconUrl('VirtualBox_64px.png');
	logo.alt = 'vibeBox';
	const headerText = document.createElement('div');
	const title = document.createElement('div');
	title.className = 'vibebox-welcome-title';
	title.textContent = VIBEBOX_NATIVE_WASM_READY ? 'vibeBox' : 'vibeBox: coming soon';
	const sub = document.createElement('div');
	sub.className = 'vibebox-welcome-sub';
	sub.textContent = VIBEBOX_NATIVE_WASM_READY
		? 'vibeBox runs virtual machines on the Rust engine.'
		: 'vibeBox runs virtual machines on the Rust engine (vibe-cpu, vibe-dev, vibe-jit). Its browser build is not ready yet, so on this page it cannot start a machine. Today it runs on Linux through the vibebox command. Every preset, saved state and setting you have is in vibeBox (Legacy).';
	headerText.append(title, sub);
	panel.append(logo, headerText);

	const tableCard = document.createElement('div');
	tableCard.className = 'vibebox-table-card';
	const table = document.createElement('table');
	table.className = 'vqt-table';
	table.innerHTML = '<thead><tr><th>Engine part</th><th>Crate</th><th>State</th></tr></thead>';
	const tbody = document.createElement('tbody');
	NATIVE_FEATURES.forEach((e) => {
		const tr = document.createElement('tr');
		[e.name, e.crate, e.state].forEach((ee) => {
			const td = document.createElement('td');
			td.textContent = ee;
			tr.appendChild(td);
		});
		tbody.appendChild(tr);
	});
	table.appendChild(tbody);
	tableCard.appendChild(table);

	const cli = document.createElement('pre');
	cli.className = 'vibebox-native-cli';
	cli.textContent = [
		'vibebox list                       # presets and their saved states',
		'vibebox run msdos --png msdos.png  # resume a preset on the Rust engine',
		'vibebox run --legacy msdos         # the same machine on the TypeScript engine',
	].join('\n');

	const legacyBtn = document.createElement('button');
	legacyBtn.type = 'button';
	legacyBtn.className = 'vibebox-mode-tab';
	legacyBtn.append(vbIconEl('VirtualBox_16px.png', 14), document.createTextNode(`Open ${VIBEBOX_EDITION_LABELS.legacy}`));
	legacyBtn.addEventListener('click', openLegacy);

	pane.append(panel, tableCard, cli, legacyBtn);
	host.replaceChildren(pane);
}
