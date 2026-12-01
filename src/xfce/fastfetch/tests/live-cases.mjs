// Case batches for the live wasm/JS differential (compare-behavior.mjs).
// oracle: the cases of oracle-page.mjs (default, flags, module formats).
// cli, colors, units: the CLI surface of fastfetch 2.71.0 from its
// doc/help.json, after tools/gen-cli-cases.mjs of the line by line rewrite
// (worktree-agent-a07587eb4f1eb4290, f5ca9e29). modules: every module of
// src/modules/ alone, as text, JSON and with --show-errors.
import { readFileSync } from 'node:fs';

const c = (id, args, extra = {}) => ({ id, args, tty: false, ...extra });

const oracleDefault = [
	c('default-pipe', []), c('default-tty', [], { tty: true }), c('logo-none', ['--logo', 'none'], { tty: true }),
	c('pipe-flag', ['--pipe'], { tty: true }), c('json', ['--format', 'json']),
	c('config', ['-c', '/usr/share/fastfetch/presets/neofetch.jsonc']), c('version', ['--version']),
	c('structure', ['--list-structure']), c('print-structure', ['--print-structure']),
	c('subset', ['-s', 'OS:Kernel:Memory:Disk']), c('extra-modules', ['-s', 'Loadavg:Users', '--format', 'json']),
	c('errors', ['-s', 'GPU:LocalIp:Battery:PowerAdapter:Loadavg:Users', '--show-errors', '--logo', 'none'], { tty: true }),
	c('no-logo-pipe', ['--logo', 'none']), c('pipe-false', ['--pipe', 'false', '--logo', 'none']),
	c('gpu-positive', ['-s', 'GPU', '--format', 'json'], { gpu: true }), c('gpu-text', ['-s', 'GPU', '--logo', 'none'], { tty: true, gpu: true }),
	c('terminal-font-positive', ['-s', 'Shell:Terminal:TerminalFont', '--format', 'json'], { terminalParent: true }),
	c('help', ['--help', 'logo']), c('list-modules', ['--list-modules']),
	c('logo-padding', ['-s', 'OS', '--logo-padding-right', '1']),
	c('key-format', ['-s', 'Kernel', '--logo', 'none', '--kernel-format', '{name} {release} {?release}yes{?}']),
	c('no-color', [], { tty: true, env: { NO_COLOR: '1' } }),
];
const oracleFlags = [
	c('color', ['--logo', 'none', '--color', 'red', '--color-output', 'green', '--color-separator', 'yellow', '-s', 'Title:OS:Memory'], { tty: true }),
	c('keyless', ['--logo', 'none', '--key-type', 'none', '-s', 'OS:Kernel'], { tty: true }),
	c('key-padding', ['--logo', 'none', '--key-padding-left', '2', '--key-width', '20', '-s', 'OS:Kernel'], { tty: true }),
	c('bright-off', ['--bright-color', 'false', '-s', 'Title:OS'], { tty: true }),
	c('cursor-wrap', ['--logo-type', 'none', '--hide-cursor', 'true', '--disable-linewrap', 'false', '-s', 'OS'], { tty: true }),
	c('size', ['--logo', 'none', '--size-binary-prefix', 'si', '--size-ndigits', '1', '--size-space-before-unit', 'never', '-s', 'Memory:Disk']),
	c('size-max', ['--logo', 'none', '--size-max-prefix', 'MB', '--size-ndigits', '0', '-s', 'Memory']),
	c('duration', ['--logo', 'none', '--duration-abbreviation', 'true', '--duration-space-before-unit', 'never', '-s', 'Uptime']),
	c('percent-num', ['--logo', 'none', '--percent-type', '1', '--percent-ndigits', '2', '--percent-space-before-unit', 'always', '-s', 'Memory'], { tty: true }),
	c('percent-bar', ['--logo', 'none', '--percent-type', '3', '--bar-width', '6', '-s', 'Memory'], { tty: true }),
	c('percent-hide', ['--logo', 'none', '--percent-type', '5', '-s', 'Memory']),
	c('percent-off', ['--logo', 'none', '--percent-type', '0', '-s', 'Memory']),
	c('logo-linux', ['--logo', 'linux', '-s', 'Title:OS'], { tty: true }), c('logo-small', ['--logo', 'small', '-s', 'Title:OS'], { tty: true }),
	c('logo-debian', ['--logo', 'debian', '-s', 'Title:OS']),
	c('logo-pad', ['--logo-padding-left', '2', '--logo-padding-top', '1', '--logo-padding-right', '3', '--logo-print-remaining', 'false', '-s', 'OS'], { tty: true }),
	c('logo-top', ['--logo-position', 'top', '-s', 'OS']), c('logo-right', ['--logo-position', 'right', '-s', 'OS'], { tty: true }),
	c('logo-custom', ['--data', '$1red $$\n$2blue', '--logo-color-1', 'red', '--logo-color-2', 'blue', '-s', 'OS:Kernel'], { tty: true }),
	c('logo-file', ['--file', '/home/user/ff-oracle-logo.txt', '-s', 'OS:Kernel']),
	c('config-format', ['-c', '/home/user/ff-oracle-config.jsonc'], { tty: true }),
	c('json-alias', ['-j', '-s', 'OS:Kernel']), c('disabled', ['-s', 'OS:Kernel:Memory', '--structure-disabled', 'Kernel']),
];
const moduleConfig = [
	{ type: 'title', format: '{user-name}|{host-name}|{home-dir}|{exe-path}|{user-shell}|{full-user-name}|{user-id}|{pid}|{cwd}' },
	{ type: 'os', format: '{sysname}|{name}|{pretty-name}|{id}|{id-like}|{variant}|{variant-id}|{version}|{version-id}|{codename}|{build-id}|{arch}|{kernel-release}' },
	{ type: 'host', format: '{family}|{name}|{version}|{sku}|{vendor}|{serial}|{uuid}' },
	{ type: 'shell', format: '{process-name}|{exe}|{exe-name}|{version}|{pid}|{pretty-name}|{exe-path}|{tty}' },
	{ type: 'display', format: '{width}|{height}|{refresh-rate}|{scaled-width}|{scaled-height}|{name}|{type}|{rotation}|{is-primary}|{physical-width}|{physical-height}|{inch}|{ppi}|{bit-depth}|{hdr-enabled}|{manufacture-year}|{manufacture-week}|{serial}|{platform-api}|{hdr-compatible}|{scale-factor}|{preferred-width}|{preferred-height}|{preferred-refresh-rate}|{dpi}' },
	{ type: 'de', format: '{process-name}|{pretty-name}|{version}' },
	{ type: 'wm', format: '{process-name}|{pretty-name}|{protocol-name}|{plugin-name}|{version}' },
	{ type: 'theme', format: '{theme1}|{theme2}' }, { type: 'icons', format: '{icons1}|{icons2}' },
	{ type: 'font', format: '{font1}|{font2}|{font3}|{font4}|{combined}' },
	{ type: 'terminal', format: '{process-name}|{exe}|{exe-name}|{pid}|{pretty-name}|{version}|{exe-path}|{tty}' },
	{ type: 'terminalfont', format: '{combined}|{name}|{size}|{styles}' },
	{ type: 'cpu', format: '{name}|{vendor}|{cores-physical}|{cores-logical}|{cores-online}|{freq-base}|{freq-max}|{temperature}|{core-types}|{packages}|{march}|{numa-nodes}' },
	{ type: 'gpu', format: '{vendor}|{name}|{driver}|{temperature}|{core-count}|{type}|{dedicated-total}|{dedicated-used}|{shared-total}|{shared-used}|{platform-api}|{frequency}|{index}|{dedicated-percentage-num}|{dedicated-percentage-bar}|{shared-percentage-num}|{shared-percentage-bar}|{core-usage-num}|{core-usage-bar}|{memory-type}|{pcie-max-speed}|{pcie-curr-speed}' },
	{ type: 'memory', format: '{used}|{total}|{percentage}|{percentage-bar}', percent: { type: 3 } },
	{ type: 'swap', format: '{used}|{total}|{percentage}|{percentage-bar}|{name}' },
	{ type: 'disk', format: '{size-used}|{size-total}|{size-percentage}|{files-used}|{files-total}|{files-percentage}|{is-external}|{is-hidden}|{filesystem}|{name}|{is-readonly}|{create-time}|{size-percentage-bar}|{files-percentage-bar}|{days}|{hours}|{minutes}|{seconds}|{milliseconds}|{mountpoint}|{mount-from}|{years}|{days-of-year}|{years-fraction}|{size-free}|{bytes-used}|{bytes-total}' },
	{ type: 'locale', format: '{result}' },
	{ type: 'uptime', format: '{days}|{hours}|{minutes}|{seconds}|{milliseconds}|{boot-time}|{years}|{days-of-year}|{years-fraction}|{formatted}' },
];
const oracleModules = [
	c('module-formats', ['-c', '/home/user/ff-oracle-modules.jsonc'], { gpu: true, terminalParent: true }),
	c('module-formats-tty', ['-c', '/home/user/ff-oracle-modules.jsonc'], { tty: true, gpu: true, terminalParent: true }),
];

export const modules = ['Battery', 'BIOS', 'Bluetooth', 'BluetoothRadio', 'Board', 'Bootmgr', 'Break', 'Brightness', 'Btrfs', 'Camera', 'Chassis', 'Codec', 'Colors', 'Command', 'CPU', 'CPUCache', 'CPUUsage', 'Cursor', 'Custom', 'DateTime', 'DE', 'Disk', 'DiskIO', 'Display', 'DNS', 'Editor', 'Font', 'Gamepad', 'GPU', 'Host', 'Icons', 'InitSystem', 'Kernel', 'Keyboard', 'LM', 'Loadavg', 'Locale', 'LocalIp', 'Logo', 'Media', 'Memory', 'Monitor', 'Mouse', 'NetIO', 'OpenCL', 'OpenGL', 'OS', 'Packages', 'PhysicalDisk', 'PhysicalMemory', 'Player', 'PowerAdapter', 'Processes', 'PublicIp', 'Separator', 'Shell', 'Sound', 'Swap', 'Terminal', 'TerminalFont', 'TerminalSize', 'TerminalTheme', 'Theme', 'Title', 'Top', 'TPM', 'Uptime', 'Users', 'Version', 'Vulkan', 'Wallpaper', 'Weather', 'WiFi', 'WM', 'WMTheme', 'Zpool'];

export function liveCases(helpPath) {
	const help = JSON.parse(readFileSync(helpPath, 'utf8'));
	const opts = Object.values(help).flat();
	const batches = { oracle: [...oracleDefault, ...oracleFlags, ...oracleModules] };
	batches.modules = modules.flatMap(m => [
		c('mod-' + m, ['-s', m, '--logo', 'none']),
		c('mod-json-' + m, ['-s', m, '-j']),
		c('mod-err-' + m, ['-s', m, '--logo', 'none', '--show-errors'], { tty: true }),
	]);
	batches.help = [
		c('help-full', ['--help']), c('help-full-tty', ['--help'], { tty: true }), c('help-raw', ['--help-raw']),
		c('help-format-json', ['--help', 'format-json']), c('help-unknown', ['--help', 'no-such-option']),
		c('help-pseudo', ['--help', 'logo-color-[1-9]']), c('help-upper', ['--HELP', 'LOGO']),
		...opts.filter(o => !o.pseudo).map(o => c('help-' + o.long, ['-h', o.long])),
		...modules.map(m => c('fmt-' + m, ['-h', m.toLowerCase() + '-format'])),
		c('fmt-tty-cpu', ['-h', 'cpu-format'], { tty: true }), c('fmt-unknown', ['-h', 'nosuch-format']),
		c('version-v', ['-v']), c('version-raw', ['--version-raw']),
		c('list-config-paths', ['--list-config-paths']), c('list-data-paths', ['--list-data-paths']),
		c('list-logos', ['--list-logos']), c('list-logos-builtin', ['--list-logos', 'builtin']), c('list-logos-custom', ['--list-logos', 'custom']),
		c('list-logos-auto', ['--list-logos', 'autocompletion']), c('list-logos-bad', ['--list-logos', 'bad']),
		c('list-modules-auto', ['--list-modules', 'autocompletion']), c('list-presets', ['--list-presets']), c('list-presets-auto', ['--list-presets', 'autocompletion']),
		c('list-features', ['--list-features']), c('list-bad', ['--list-nothing']),
		c('print-x-structure', ['--print-xstructure']), c('print-bad', ['--print-nothing']),
		c('print-logos', ['--print-logos']), c('print-logos-tty', ['--print-logos'], { tty: true }),
	];
	const errs = [];
	const push = (id, args, extra) => errs.push(c(id, args, extra));
	push('no-dash', ['foo']); push('unknown-long', ['--nope']); push('unknown-short', ['-z']);
	push('module-key', ['--cpu-format', '{1}']); push('module-key-exact', ['--cpu']); push('module-key-dash', ['--cpu-']); push('module-key-dd', ['--cpu-key--x', 'y']); push('module-key-char', ['--cpu-key_x', 'y']);
	push('module-key-novalue', ['--os-key-width']); push('structure-missing', ['-s']); push('structure-empty', ['-s', '']);
	push('json-false', ['-j', 'false', '-s', 'OS']); push('json-dup', ['-j', '--format', 'json']); push('format-bad', ['--format', 'xml']); push('format-missing', ['--format']);
	push('dyn-bad', ['--dynamic-interval', 'x']); push('dyn-neg', ['--dynamic-interval', '-1']);
	push('config-missing', ['-c']); push('config-twice', ['-c', 'none', '-c', 'none', '-s', 'OS']); push('config-none', ['-c', 'none', '-s', 'OS']); push('config-empty', ['-c', '', '-s', 'OS']);
	push('config-notfound', ['-c', 'nosuch']); push('config-preset', ['-c', 'examples/2', '-s', 'OS']);
	for (const p of ['all', 'archey', 'ci', 'neofetch', 'paleofetch', 'screenfetch']) push('preset-' + p, ['-c', p]);
	// probe of the wasm reference: a negative --processing-timeout is poll (-1),
	// a large one a long finite poll, around the same child (xfce4-session --version)
	push('de-timeout-neg', ['--processing-timeout', '-1', '-s', 'DE', '--logo', 'none']); push('de-timeout-long', ['--processing-timeout', '100000', '-s', 'DE', '--logo', 'none']);
	for (const o of opts.filter(o => o.arg && !o.pseudo)) {
		const t = o.arg.type;
		if (['help', 'config', 'gen-config', 'watch', 'dynamic-interval', 'format', 'structure', 'structure-disabled'].includes(o.long)) continue;
		if (o.arg.optional && t === 'bool') continue;
		push('missing-' + o.long, ['--' + o.long]);
		if (t === 'num') { push('bad-' + o.long, ['--' + o.long, 'abc']); push('neg-' + o.long, ['--' + o.long, '-5']); }
		if (o.arg.enum) push('enum-' + o.long, ['--' + o.long, 'nope']);
	}
	batches.cli = errs;
	const s = ['-s', 'Title:OS:Memory:Colors', '--logo', 'none'];
	const colorSpecs = ['red', 'bold_red', 'bright_green', 'dim_italic_blue', 'underline_light_cyan', 'reset_', '@123', '@256', '#abc', '#a1b2c3', '#abcd', '#1234567', '#g', '\x1b[31m', 'keys', 'title', 'output', 'separator', 'purple', '1;31', 'blink_inverse_hidden_strike_white', 'light_black', 'default'];
	batches.colors = [
		...colorSpecs.map((v, i) => c('color-' + i, ['--color', v, ...s], { tty: true })),
		...colorSpecs.slice(0, 8).map((v, i) => c('color-out-' + i, ['--color-output', v, '--color-separator', v, ...s], { tty: true })),
		c('logo-color', ['--logo-color-1', 'red', '--logo-color-9', '#123', '-s', 'OS'], { tty: true }), c('logo-color-0', ['--logo-color-0', 'red']),
		c('logo-color-a', ['--logo-color-a', 'red']), c('logo-color-10', ['--logo-color-10', 'red']), c('logo-color-missing', ['--logo-color-2']),
		c('keytype-icon', ['--key-type', 'icon', ...s], { tty: true }), c('keytype-both', ['--key-type', 'both', ...s], { tty: true }), c('keytype-both4', ['--key-type', 'both-4', ...s], { tty: true }),
		c('separator', ['--separator', ' -> ', ...s]), c('separator-dash', ['--separator', '-', ...s]),
		c('stat', ['--stat', ...s]), c('stat-false', ['--stat', 'false', ...s]), c('stat-junk', ['--stat', 'x', ...s]),
		c('no-buffer', ['--no-buffer', ...s]), c('pipe-true-tty', ['--pipe', 'true', ...s], { tty: true }),
		c('bool-yes', ['--pipe', 'yes', ...s], { tty: true }), c('bool-on', ['--pipe', 'ON', ...s], { tty: true }), c('bool-1', ['--pipe', '1', ...s], { tty: true }), c('bool-junk', ['--pipe', 'maybe', ...s], { tty: true }),
		c('thread', ['--thread', 'false', ...s]), c('processing-timeout', ['--processing-timeout', '10', ...s]),
		c('ds-force-drm', ['--ds-force-drm', 'sysfs-only', '-s', 'Display', '--logo', 'none']), c('ds-force-drm-true', ['--ds-force-drm', '-s', 'Display', '--logo', 'none']),
		c('detect-version', ['--detect-version', 'false', '-s', 'Shell:Terminal:DE', '--logo', 'none']),
		c('chafa', ['--chafa', 'x']), c('sixel', ['--sixel', '/nonexistent']), c('kitty-direct', ['--kitty-direct', '/nonexistent']), c('iterm', ['--iterm', '/nonexistent']),
		c('raw', ['--raw', '/nonexistent', '-s', 'OS']), c('logo-separate', ['--logo-separate']),
		c('logo-type-small', ['--logo-type', 'small', '-s', 'OS'], { tty: true }), c('logo-width', ['--logo-width', '10', '--logo-height', '3', '-s', 'OS']),
	];
	const n = ['-s', 'Memory:Disk:Swap:CPU', '--logo', 'none'];
	batches.units = [
		...['0', '1', '3', '9', '10'].map(v => c('size-ndigits-' + v, ['--size-ndigits', v, ...n])),
		...['B', 'kB', 'MB', 'GB', 'TB'].map(v => c('size-max-' + v, ['--size-max-prefix', v, ...n])),
		...['IEC', 'SI', 'JEDEC', 'iec'].map(v => c('size-prefix-' + v, ['--size-binary-prefix', v, ...n])),
		...['default', 'always', 'never'].flatMap(v => [c('size-sbu-' + v, ['--size-space-before-unit', v, ...n]), c('pct-sbu-' + v, ['--percent-space-before-unit', v, ...n])]),
		...['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '15', '16', '17', '31'].map(v => c('pct-type-' + v, ['--percent-type', v, ...n], { tty: true })),
		...['0', '1', '4'].map(v => c('pct-ndigits-' + v, ['--percent-ndigits', v, ...n])),
		c('pct-width', ['--percent-width', '6', ...n]), c('pct-colors', ['--percent-color-green', 'blue', '--percent-color-yellow', 'magenta', '--percent-color-red', 'cyan', '--percent-type', '9', ...n], { tty: true }),
		c('bar', ['--percent-type', '2', '--bar-char-elapsed', '#', '--bar-char-total', '.', '--bar-border-left', '<', '--bar-border-right', '>', '--bar-width', '20', ...n], { tty: true }),
		c('bar-elapsed-border', ['--percent-type', '2', '--bar-border-left-elapsed', '{', '--bar-border-right-elapsed', '}', ...n], { tty: true }),
		c('bar-colors', ['--percent-type', '2', '--bar-color-elapsed', 'red', '--bar-color-total', 'green', '--bar-color-border', 'blue', ...n], { tty: true }),
		c('bar-color-auto', ['--percent-type', '18', '--bar-color-elapsed', 'auto', ...n], { tty: true }),
		c('bar-width-0', ['--percent-type', '2', '--bar-width', '0', ...n]),
		...['-1', '0', '1', '5'].map(v => c('freq-ndigits-' + v, ['--freq-ndigits', v, ...n])), c('freq-sbu', ['--freq-space-before-unit', 'never', ...n]),
		...['-1', '0', '3'].map(v => c('fraction-ndigits-' + v, ['--fraction-ndigits', v, '-c', '/home/user/ff-cli-fraction.jsonc'])),
		...['default', 'always', 'never'].map(v => c('fraction-tz-' + v, ['--fraction-trailing-zeros', v, '-c', '/home/user/ff-cli-fraction.jsonc'])),
		...['D', 'C', 'F', 'K'].map(v => c('temp-unit-' + v, ['--temp-unit', v, ...n])),
		c('key-width-pad', ['--key-width', '25', '--key-padding-left', '3', ...n], { tty: true }),
		c('hide-cursor-wrap', ['--hide-cursor', '--disable-linewrap', 'false', ...n], { tty: true }),
	];
	const files = {
		'/home/user/ff-oracle-logo.txt': '$1Alpha\n$2Beta\n',
		'/home/user/ff-oracle-config.jsonc': JSON.stringify({ logo: { type: 'none' }, display: { constants: ['ok'], color: { keys: 'blue' } }, modules: [{ type: 'kernel', key: 'K {module-name}', format: '{sysname} {release} {?arch}({arch}){?} {$1}' }, { type: 'memory', format: '{used} of {total} {percentage}' }, { type: 'terminal', key: ' ' }] }),
		'/home/user/ff-oracle-modules.jsonc': JSON.stringify({ logo: { type: 'none' }, modules: moduleConfig }),
		'/home/user/ff-cli-fraction.jsonc': JSON.stringify({ logo: null, modules: [{ type: 'memory', format: '{percentage-num} {1}' }, { type: 'disk', format: '{size-percentage}' }] }),
	};
	return { batches, files };
}
