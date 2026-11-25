// Rasterizes the Tango icon theme's scalable SVGs into the PNG sizes the
// session's root file system lacks.
//
//   node tango-sizes.mjs ROOT SIZE...
//
// The Debian tango-icon-theme package ships PNGs at 16, 22, 24 and 32 px and
// SVGs for everything larger, and the wasm gdk-pixbuf has no SVG loader. So a
// 44 px launcher icon in the 48 px bottom panel (xfce_panel_plugin_get_icon_size
// () with icon-size 0) and xfdesktop's 48 px desktop icons were scaled up from
// 32 px. Tango's index.theme already lists 48x48, 64x64 and the larger
// directories, so GTK picks these files once they exist; a size it does not
// list (44 and 88, the launchers at scale 1 and 2) is added to it.
//
// sharp (an optional dependency of Astro, with librsvg) renders the SVGs.
// ImageMagick's own renderer drops Tango's gradients. Each distinct SVG is
// rendered once; a symlinked name gets a copy of its target's PNG, as the
// root file system packs each distinct content once.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';

const [root, ...sizeArgs] = process.argv.slice(2);
if (!root || sizeArgs.length === 0) {
	console.error('usage: node tango-sizes.mjs ROOT SIZE...');
	process.exit(2);
}
const sizes = sizeArgs.map(Number);
const source = process.env.VIBEOS_TANGO_SCALABLE ?? '/usr/share/icons/Tango/scalable';
const repo = join(dirname(new URL(import.meta.url).pathname), '../../..');
let sharp;
try {
	sharp = createRequire(join(repo, 'package.json'))('sharp');
} catch (error) {
	console.error(`FAIL sharp is not installed (npm install in ${repo}): ${error.message}`);
	process.exit(1);
}

let rendered = 0;
let copied = 0;
for (const size of sizes) {
	const done = new Map();
	for (const context of readdirSync(source)) {
		const from = join(source, context);
		const to = join(root, 'usr/share/icons/Tango', `${size}x${size}`, context);
		mkdirSync(to, { recursive: true });
		for (const name of readdirSync(from)) {
			if (!name.endsWith('.svg')) continue;
			const out = join(to, basename(name, '.svg') + '.png');
			if (existsSync(out)) continue;
			const real = realpathSync(join(from, name));
			const first = done.get(real);
			if (first) {
				copyFileSync(first, out);
				copied++;
				continue;
			}
			// librsvg renders at 72 dpi by default; Tango's SVGs are 48 px
			// documents, so a density of size / 48 * 72 * 2 gives twice the
			// pixels and the resize to SIZE averages them down
			await sharp(real, { density: (size / 48) * 144 })
				.resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
				.png({ compressionLevel: 9 })
				.toFile(out);
			done.set(real, out);
			rendered++;
		}
	}
}
// GTK only looks in the directories index.theme lists. Debian's lists 48,
// 64, 72, 96 and 128 px but not 44 or 88, the size of a launcher in the
// 48 px bottom panel (xfce_panel_plugin_get_icon_size (): 48 - 4) at scale 1
// and 2. A Fixed directory of the size times the scale GTK asks for is an
// exact match (theme_dir_size_difference () in gtkicontheme.c), so GTK draws
// those PNGs without scaling them; without it, it scaled 48 down to 44 and
// 64 up to 88.
const index = join(root, 'usr/share/icons/Tango/index.theme');
let theme = readFileSync(index, 'utf8');
const directories = /^Directories=(.*)$/m.exec(theme);
if (!directories) {
	console.error(`FAIL no Directories= in ${index}`);
	process.exit(1);
}
const listed = new Set(directories[1].split(','));
const added = [];
const sections = [];
for (const size of sizes)
	for (const context of readdirSync(source)) {
		const dir = `${size}x${size}/${context}`;
		if (listed.has(dir)) continue;
		const scalable = new RegExp(`^\\[scalable/${context}\\]\\n([^[]*)`, 'm').exec(theme);
		const kind = scalable && /^Context=(.*)$/m.exec(scalable[1]);
		added.push(dir);
		sections.push(`[${dir}]\nSize=${size}\n${kind ? `Context=${kind[1]}\n` : ''}Type=Fixed\n`);
	}
if (added.length) {
	theme = theme.replace(directories[0], `Directories=${[...listed, ...added].join(',')}`);
	theme = theme.replace(/\n*$/, '\n\n') + sections.join('\n');
	// a new file, so a link into the build host's theme is never written through
	rmSync(index);
	writeFileSync(index, theme);
}
console.log(`PASS Tango ${sizes.map((s) => `${s}x${s}`).join(' ')}: ${rendered} SVGs rendered, ${copied} symlinked names copied, ${added.length} directories added to index.theme`);
