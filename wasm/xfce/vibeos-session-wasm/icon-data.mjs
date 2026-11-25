// Installs the icons the session's programs ask for and the programs' own
// builds do not stage, into the session's root file system (stage 2 of
// build-vibeos-session-wasm.sh).
//
//   node icon-data.mjs ROOT XFCE_DEMO DEPS_SRC XFWM4_SRC
//
// The wasm gdk-pixbuf has no SVG loader, so GTK skips every .svg in an icon
// theme (gtkicontheme.c checks for an image/svg+xml pixbuf format). Each SVG
// is therefore rendered here into the PNG sizes GTK asks for, and each
// symbolic SVG into a .symbolic.png with the build host's
// gtk-encode-symbolic-svg (libgtk-3-bin), the encoding GTK's own builtin
// icons use and gtkicontheme.c recolors at load time.
//
// 1. hicolor: the application icons each Xfce component installs where its
//    meson.build puts them (hicolor/NxN/apps). xfce4-about's component list
//    (libxfce4ui xfce4-about/main.c) names org.xfce.xfwm4, org.xfce.thunar,
//    org.xfce.volman, org.xfce.garcon and org.xfce.tumbler; Default
//    Applications names org.xfce.webbrowser and the other helper icons of
//    xfce4-settings. The sources are the upstream checkouts and tarballs the
//    programs are built from; thunar-volman and tumbler are not built, so
//    their icons come from the build host's Debian packages, as Tango does.
//    A size a program's own tree already installed (xfwm4's 16, 48 and 128 px
//    from build-xfwm4-settings-wasm.sh) is kept; only the missing sizes are
//    added.
// 2. Adwaita: GTK 3 looks up every icon in the selected theme, then in
//    Adwaita, gnome and hicolor (insert_theme () in gtkicontheme.c), and on a
//    stock system the symbolic icons of Thunar's toolbar and location bar,
//    the panel and the dialogs come from Adwaita. Debian's
//    adwaita-icon-theme ships them as SVG only, so they are rendered at 16,
//    24, 32 and 48 px (symbolic) and 16 to 64 px (full color), with an
//    index.theme that lists those fixed size directories instead of the
//    scalable ones. Adwaita stays Hidden=true, so Appearance does not list
//    it, as upstream.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const [root, demo, depsSrc, xfwm4Src] = process.argv.slice(2);
if (!root || !demo || !depsSrc || !xfwm4Src) {
	console.error('usage: node icon-data.mjs ROOT XFCE_DEMO DEPS_SRC XFWM4_SRC');
	process.exit(2);
}
const repo = join(dirname(new URL(import.meta.url).pathname), '../../..');
let sharp;
try {
	sharp = createRequire(join(repo, 'package.json'))('sharp');
} catch (error) {
	console.error(`FAIL sharp is not installed (npm install in ${repo}): ${error.message}`);
	process.exit(1);
}
const fail = (message) => {
	console.error('FAIL ' + message);
	process.exit(1);
};
const icons = join(root, 'usr/share/icons');
const appSizes = [16, 24, 32, 48, 64, 96, 128];
const symbolicSizes = [16, 24, 32, 48];
let rendered = 0;
let encoded = 0;
let copied = 0;

const renderPng = async (svg, size, out) => {
	mkdirSync(dirname(out), { recursive: true });
	// twice the pixels, then averaged down, as tango-sizes.mjs does; the
	// document's own width decides the density librsvg needs
	const meta = await sharp(svg).metadata();
	const density = Math.max(1, Math.min(2400, (size / (meta.width || size)) * 72 * 2));
	await sharp(svg, { density })
		.resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
		.png({ compressionLevel: 9 })
		.toFile(out);
	rendered++;
};
const encodeSymbolic = (svg, size, outDir) => {
	mkdirSync(outDir, { recursive: true });
	execFileSync('gtk-encode-symbolic-svg', ['-o', outDir, svg, `${size}x${size}`], { stdio: ['ignore', 'ignore', 'inherit'] });
	const out = join(outDir, basename(svg, '.svg') + '.symbolic.png');
	if (!existsSync(out)) fail(`gtk-encode-symbolic-svg wrote no ${out}`);
	encoded++;
};
const copy = (from, to) => {
	mkdirSync(dirname(to), { recursive: true });
	copyFileSync(from, to);
	copied++;
};

// ---- 1. hicolor ----

const hicolor = join(icons, 'hicolor');
if (!existsSync(join(hicolor, 'index.theme'))) fail(`no hicolor theme in ${hicolor}`);
// a program tree that copied its icons without the context directory
// (hicolor/NxN/NAME.png, which no index.theme lists) loses them here; the
// table below installs them where upstream does
for (const dir of readdirSync(hicolor)) {
	const full = join(hicolor, dir);
	if (!/^\d+x\d+$/.test(dir) || !statSync(full).isDirectory()) continue;
	for (const file of readdirSync(full)) if (file.endsWith('.png')) rmSync(join(full, file));
}

// [component, icons directory, context, names]: PNGs from ICONS/NxN/NAME.png,
// and every size of APP_SIZES the component has no PNG for rendered from
// ICONS/scalable/NAME.svg (or its largest NxN/NAME.svg)
const upstream = [
	['thunar', `${demo}/upstream/thunar/icons`, 'apps', ['org.xfce.thunar']],
	['thunar', `${demo}/upstream/thunar/icons`, 'stock/navigation', ['stock_folder-copy', 'stock_folder-move']],
	['xfwm4', `${xfwm4Src}/icons`, 'apps', ['org.xfce.xfwm4', 'org.xfce.workspaces', 'org.xfce.xfwm4-tweaks']],
	['xfce4-notifyd', `${demo}/upstream/xfce4-notifyd/icons`, 'apps', ['org.xfce.notification']],
	['garcon', `${depsSrc}/garcon-4.21.0/icons`, 'apps', ['org.xfce.garcon']],
	[
		'xfce4-settings',
		`${demo}/upstream/xfce4-settings/icons`,
		'apps',
		readdirSync(`${demo}/upstream/xfce4-settings/icons/scalable`)
			.filter((f) => f.endsWith('.svg'))
			.map((f) => basename(f, '.svg')),
	],
];
for (const [component, dir, context, names] of upstream) {
	if (!existsSync(dir)) fail(`${component}: no icons directory ${dir}`);
	const sizeDirs = readdirSync(dir).filter((d) => /^\d+x\d+$/.test(d));
	for (const name of names) {
		const have = new Set();
		let svg = existsSync(join(dir, 'scalable', name + '.svg')) ? join(dir, 'scalable', name + '.svg') : null;
		let svgSize = svg ? Infinity : 0;
		for (const sizeDir of sizeDirs) {
			const size = Number(sizeDir.split('x')[0]);
			const png = join(dir, sizeDir, name + '.png');
			if (existsSync(join(hicolor, sizeDir, context, name + '.png'))) {
				have.add(size);
			} else if (existsSync(png)) {
				copy(png, join(hicolor, sizeDir, context, name + '.png'));
				have.add(size);
			}
			const own = join(dir, sizeDir, name + '.svg');
			if (existsSync(own) && size > svgSize) {
				svg = own;
				svgSize = size;
			}
		}
		if (have.size === 0 && !svg) fail(`${component}: no icon ${name} in ${dir}`);
		if (!svg || context !== 'apps') continue;
		for (const size of appSizes) {
			if (!have.has(size)) await renderPng(svg, size, join(hicolor, `${size}x${size}`, context, name + '.png'));
		}
	}
}
// xfce4-notifyd's status icons (icons/meson.build: hicolor/scalable/status)
for (const name of ['notification-symbolic', 'notification-disabled-symbolic', 'org.xfce.notification.unread-emblem-symbolic']) {
	const svg = `${demo}/upstream/xfce4-notifyd/icons/symbolic/${name}.svg`;
	if (!existsSync(svg)) fail(`xfce4-notifyd: no ${svg}`);
	for (const size of symbolicSizes) encodeSymbolic(svg, size, join(hicolor, `${size}x${size}`, 'status'));
}
// thunar-volman and tumbler: not built here, so the build host's Debian
// packages (the About dialog lists both as Xfce components)
const hostHicolor = '/usr/share/icons/hicolor';
for (const name of ['org.xfce.volman', 'org.xfce.tumbler']) {
	let found = 0;
	for (const sizeDir of readdirSync(hostHicolor)) {
		const png = join(hostHicolor, sizeDir, 'apps', name + '.png');
		if (!/^\d+x\d+$/.test(sizeDir) || !existsSync(png)) continue;
		copy(png, join(hicolor, sizeDir, 'apps', name + '.png'));
		found++;
	}
	if (found === 0) fail(`no ${name} PNG in ${hostHicolor} (install thunar-volman and tumbler-common on the build host)`);
}

// ---- 2. Adwaita ----

const adwaitaSource = '/usr/share/icons/Adwaita';
if (!existsSync(join(adwaitaSource, 'index.theme'))) fail(`no ${adwaitaSource} (install adwaita-icon-theme on the build host)`);
const adwaita = join(icons, 'Adwaita');
rmSync(adwaita, { recursive: true, force: true });
mkdirSync(adwaita, { recursive: true });
const sourceIndex = readFileSync(join(adwaitaSource, 'index.theme'), 'utf8');
const contextOf = new Map();
for (const match of sourceIndex.matchAll(/^\[(?:symbolic|scalable|16x16)\/([a-z]+)\]\s*\nContext=(\w+)/gm)) contextOf.set(match[1], match[2]);
const dirs = new Set();
// the PNGs Adwaita ships (16x16, the legacy icons)
for (const context of readdirSync(join(adwaitaSource, '16x16'))) {
	for (const file of readdirSync(join(adwaitaSource, '16x16', context))) {
		if (!file.endsWith('.png')) continue;
		copy(join(adwaitaSource, '16x16', context, file), join(adwaita, '16x16', context, file));
		dirs.add(`16x16/${context}`);
	}
}
for (const context of readdirSync(join(adwaitaSource, 'scalable'))) {
	for (const file of readdirSync(join(adwaitaSource, 'scalable', context))) {
		if (!file.endsWith('.svg')) continue;
		for (const size of [16, 24, 32, 48, 64]) {
			const out = join(adwaita, `${size}x${size}`, context, basename(file, '.svg') + '.png');
			dirs.add(`${size}x${size}/${context}`);
			if (existsSync(out)) continue;
			await renderPng(join(adwaitaSource, 'scalable', context, file), size, out);
		}
	}
}
for (const context of readdirSync(join(adwaitaSource, 'symbolic'))) {
	for (const file of readdirSync(join(adwaitaSource, 'symbolic', context))) {
		if (!file.endsWith('-symbolic.svg')) continue;
		for (const size of symbolicSizes) {
			encodeSymbolic(join(adwaitaSource, 'symbolic', context, file), size, join(adwaita, `${size}x${size}`, context));
			dirs.add(`${size}x${size}/${context}`);
		}
	}
}
const sorted = [...dirs].sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
const header = sourceIndex.slice(0, sourceIndex.indexOf('# Directory list')).trimEnd();
let index = `${header}\n\n# vibeOS (wasm/xfce/vibeos-session-wasm/icon-data.mjs): the scalable and\n# symbolic SVGs of Debian's adwaita-icon-theme rendered into fixed sizes,\n# as the wasm gdk-pixbuf has no SVG loader\nDirectories=${sorted.join(',')}\n`;
for (const dir of sorted) {
	const [size, context] = dir.split('/');
	const n = parseInt(size);
	index += `\n[${dir}]\nContext=${contextOf.get(context) ?? 'Applications'}\nSize=${n}\nType=Fixed\n`;
}
writeFileSync(join(adwaita, 'index.theme'), index);
const version = (() => {
	try {
		return execFileSync('dpkg-query', ['-W', '-f=${Version}', 'adwaita-icon-theme'], { encoding: 'utf8' });
	} catch {
		return 'unknown';
	}
})();
console.log(`PASS icon data: hicolor application and status icons of thunar, xfwm4, xfce4-notifyd, garcon, xfce4-settings, thunar-volman and tumbler; Adwaita ${version} in ${sorted.length} fixed directories; ${copied} PNGs copied, ${rendered} SVGs rendered, ${encoded} symbolic PNGs encoded`);
