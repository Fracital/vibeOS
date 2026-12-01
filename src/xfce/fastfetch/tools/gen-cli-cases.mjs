// Case sets for the CLI surface of fastfetch 2.71.0 (doc/help.json), each
// batch small enough for one oracle session (< 100 runs).
import { readFileSync, writeFileSync } from 'node:fs';
const [helpPath, out] = process.argv.slice(2);
const help = JSON.parse(readFileSync(helpPath, 'utf8'));
const opts = Object.values(help).flat();
const modules = ['Battery','BIOS','Bluetooth','BluetoothRadio','Board','Bootmgr','Break','Brightness','Btrfs','Camera','Chassis','Codec','Colors','CPU','CPUCache','CPUUsage','Cursor','Custom','DateTime','DE','Display','Disk','DiskIO','DNS','Editor','Font','Gamepad','GPU','Host','Icons','InitSystem','Kernel','Keyboard','LM','Loadavg','Locale','LocalIp','Logo','Media','Memory','Monitor','Mouse','NetIO','OpenCL','OpenGL','OS','Packages','PhysicalDisk','PhysicalMemory','Player','PowerAdapter','Processes','PublicIp','Separator','Shell','Sound','Swap','Terminal','TerminalFont','TerminalSize','TerminalTheme','Title','Top','Theme','TPM','Uptime','Users','Version','Vulkan','Wallpaper','Weather','WM','Wifi','WMTheme','Zpool'];
const c = (id, args, extra = {}) => ({ id, args, tty: false, ...extra });
const batches = {};
// 1: help of every option, piped and on a tty, the full help both ways
batches.help = [
	c('help-full', ['--help']), c('help-full-tty', ['--help'], { tty: true }), c('help-raw', ['--help-raw']),
	c('help-format-json', ['--help', 'format-json']), c('help-unknown', ['--help', 'no-such-option']),
	c('help-pseudo', ['--help', 'logo-color-[1-9]']), c('help-upper', ['--HELP', 'LOGO']),
	...opts.filter(o => !o.pseudo).map(o => c('help-' + o.long, ['-h', o.long])),
];
batches.help2 = [
	...opts.filter(o => !o.pseudo).slice(0, 30).map(o => c('help-tty-' + o.long, ['-h', o.long], { tty: true })),
	...modules.slice(0, 40).map(m => c('fmt-' + m, ['-h', m.toLowerCase() + '-format'])),
];
batches.help3 = [
	...modules.slice(40).map(m => c('fmt-' + m, ['-h', m.toLowerCase() + '-format'])),
	c('fmt-tty-cpu', ['-h', 'cpu-format'], { tty: true }), c('fmt-unknown', ['-h', 'nosuch-format']), c('fmt-break', ['-h', 'break-format']),
	c('version', ['--version']), c('version-v', ['-v']), c('version-raw', ['--version-raw']),
	c('list-config-paths', ['--list-config-paths']), c('list-data-paths', ['--list-data-paths']),
	c('list-logos', ['--list-logos']), c('list-logos-builtin', ['--list-logos', 'builtin']), c('list-logos-custom', ['--list-logos', 'custom']),
	c('list-logos-auto', ['--list-logos', 'autocompletion']), c('list-logos-bad', ['--list-logos', 'bad']),
	c('list-modules-auto', ['--list-modules', 'autocompletion']), c('list-presets', ['--list-presets']), c('list-presets-auto', ['--list-presets', 'autocompletion']),
	c('list-features', ['--list-features']), c('list-bad', ['--list-nothing']), c('print-structure', ['--print-structure']),
	c('print-x-structure', ['--print-xstructure']), c('print-bad', ['--print-nothing']),
];
batches.logos = [c('print-logos', ['--print-logos']), c('print-logos-tty', ['--print-logos'], { tty: true })];
// 2: values: missing, bad, boundary, for each option kind
const errs = [];
const push = (id, args, extra) => errs.push(c(id, args, extra));
push('no-dash', ['foo']); push('unknown-long', ['--nope']); push('unknown-short', ['-z']);
push('module-key', ['--cpu-format', '{1}']); push('module-key-exact', ['--cpu']); push('module-key-dash', ['--cpu-']); push('module-key-dd', ['--cpu-key--x', 'y']); push('module-key-char', ['--cpu-key_x', 'y']);
push('module-key-novalue', ['--os-key-width']); push('structure-missing', ['-s']); push('structure-empty', ['-s', '']);
push('json-false', ['-j', 'false', '-s', 'OS']); push('json-dup', ['-j', '--format', 'json']); push('format-bad', ['--format', 'xml']); push('format-missing', ['--format']);
push('watch-json', ['-w', '1', '-j']); push('dyn-bad', ['--dynamic-interval', 'x']); push('dyn-neg', ['--dynamic-interval', '-1']);
push('config-missing', ['-c']); push('config-twice', ['-c', 'none', '-c', 'none', '-s', 'OS']); push('config-none', ['-c', 'none', '-s', 'OS']); push('config-empty', ['-c', '', '-s', 'OS']);
push('config-notfound', ['-c', 'nosuch']); push('config-preset', ['-c', 'examples/2', '-s', 'OS']); push('config-stdin', ['-c', '-', '-s', 'OS']);
for (const o of opts.filter(o => o.arg && !o.pseudo)) {
	const t = o.arg.type;
	if (['help', 'config', 'gen-config', 'watch', 'dynamic-interval', 'format', 'structure', 'structure-disabled'].includes(o.long)) continue;
	if (o.arg.optional && t === 'bool') continue;
	push('missing-' + o.long, ['--' + o.long]);
	if (t === 'num') { push('bad-' + o.long, ['--' + o.long, 'abc']); push('neg-' + o.long, ['--' + o.long, '-5']); }
	if (o.arg.enum) push('enum-' + o.long, ['--' + o.long, 'nope']);
}
batches.errs1 = errs.slice(0, 95);
batches.errs2 = errs.slice(95);
// 3: colors and display values applied to a short structure
const s = ['-s', 'Title:OS:Memory:Colors', '--logo', 'none'];
const colorSpecs = ['red', 'bold_red', 'bright_green', 'dim_italic_blue', 'underline_light_cyan', 'reset_', '@123', '@256', '#abc', '#a1b2c3', '#abcd', '#1234567', '#g', '\x1b[31m', 'keys', 'title', 'output', 'separator', 'purple', '1;31', 'blink_inverse_hidden_strike_white', 'light_black', 'default'];
batches.colors = [
	...colorSpecs.map((v, i) => c('color-' + i, ['--color', v, ...s], { tty: true })),
	...colorSpecs.slice(0, 8).map((v, i) => c('color-out-' + i, ['--color-output', v, '--color-separator', v, ...s], { tty: true })),
	c('logo-color', ['--logo-color-1', 'red', '--logo-color-9', '#123', '-s', 'OS'], { tty: true }), c('logo-color-0', ['--logo-color-0', 'red']),
	c('logo-color-a', ['--logo-color-a', 'red']), c('logo-color-10', ['--logo-color-10', 'red']), c('logo-color-missing', ['--logo-color-2']),
	c('keytype-icon', ['--key-type', 'icon', ...s], { tty: true }), c('keytype-both', ['--key-type', 'both', ...s], { tty: true }), c('keytype-both4', ['--key-type', 'both-4', ...s], { tty: true }),
	c('lang-de', ['--key-language', 'de', ...s]), c('lang-zh', ['--key-language', 'zh']), c('lang-zhtw', ['--key-language', 'zh_TW', ...s]), c('lang-xx', ['--key-language', 'xx']),
	c('lang-detect', ['--key-language', '', ...s], { env: { LANG: 'fr_FR.UTF-8' } }), c('lang-c', ['--key-language', 'C', ...s]),
	c('separator', ['--separator', ' -> ', ...s]), c('separator-dash', ['--separator', '-', ...s]), c('separator-string', ['--separator-string', '-x']),
	c('stat', ['--stat', ...s]), c('stat-num', ['--stat', '5', ...s], { tty: true }), c('stat-false', ['--stat', 'false', ...s]), c('stat-junk', ['--stat', 'x', ...s]),
	c('no-buffer', ['--no-buffer', ...s]), c('bright-off', ['--bright-color', 'false', ...s], { tty: true }), c('pipe-true-tty', ['--pipe', 'true', ...s], { tty: true }),
	c('bool-yes', ['--pipe', 'yes', ...s], { tty: true }), c('bool-on', ['--pipe', 'ON', ...s], { tty: true }), c('bool-1', ['--pipe', '1', ...s], { tty: true }), c('bool-junk', ['--pipe', 'maybe', ...s], { tty: true }),
	c('binary-prefix-old', ['--binary-prefix', 'si']), c('debug', ['--debug']), c('thread', ['--thread', 'false', ...s]), c('processing-timeout', ['--processing-timeout', '10', ...s]),
	c('ds-force-drm', ['--ds-force-drm', 'sysfs-only', '-s', 'Display', '--logo', 'none']), c('ds-force-drm-true', ['--ds-force-drm', '-s', 'Display', '--logo', 'none']),
	c('detect-version', ['--detect-version', 'false', '-s', 'Shell:Terminal:DE', '--logo', 'none']), c('wmi-timeout', ['--wmi-timeout', '5']),
	c('player-name', ['--player-name', 'x', '-s', 'Player', '--show-errors', '--logo', 'none']),
	c('chafa', ['--chafa', 'x']), c('sixel', ['--sixel', '/nonexistent']), c('kitty-direct', ['--kitty-direct', '/nonexistent']), c('iterm', ['--iterm', '/nonexistent']),
	c('raw', ['--raw', '/nonexistent', '-s', 'OS']), c('logo-recache', ['--logo-recache']), c('logo-separate', ['--logo-separate']),
	c('logo-cache-regen', ['--logo-cache', 'regen', '-s', 'OS']), c('logo-spin-bad', ['--logo-spin-tilt', '100']), c('logo-spin-junk', ['--logo-spin-angle', 'x']),
];
// 4: number and unit formatting over the modules with numbers
const n = ['-s', 'Memory:Disk:Uptime:Swap:CPU', '--logo', 'none'];
batches.units = [
	...['0', '1', '3', '9', '10'].map(v => c('size-ndigits-' + v, ['--size-ndigits', v, ...n])),
	...['B', 'kB', 'MB', 'GB', 'TB'].map(v => c('size-max-' + v, ['--size-max-prefix', v, ...n])),
	...['IEC', 'SI', 'JEDEC', 'iec'].map(v => c('size-prefix-' + v, ['--size-binary-prefix', v, ...n])),
	...['default', 'always', 'never'].flatMap(v => [c('size-sbu-' + v, ['--size-space-before-unit', v, ...n]), c('dur-sbu-' + v, ['--duration-space-before-unit', v, ...n]), c('pct-sbu-' + v, ['--percent-space-before-unit', v, ...n])]),
	...['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '15', '16', '17', '31'].map(v => c('pct-type-' + v, ['--percent-type', v, ...n], { tty: true })),
	...['0', '1', '4'].map(v => c('pct-ndigits-' + v, ['--percent-ndigits', v, ...n])),
	c('pct-width', ['--percent-width', '6', ...n]), c('pct-colors', ['--percent-color-green', 'blue', '--percent-color-yellow', 'magenta', '--percent-color-red', 'cyan', '--percent-type', '9', ...n], { tty: true }),
	c('bar', ['--percent-type', '2', '--bar-char-elapsed', '#', '--bar-char-total', '.', '--bar-border-left', '<', '--bar-border-right', '>', '--bar-width', '20', ...n], { tty: true }),
	c('bar-elapsed-border', ['--percent-type', '2', '--bar-border-left-elapsed', '{', '--bar-border-right-elapsed', '}', ...n], { tty: true }),
	c('bar-colors', ['--percent-type', '2', '--bar-color-elapsed', 'red', '--bar-color-total', 'green', '--bar-color-border', 'blue', ...n], { tty: true }),
	c('bar-color-auto', ['--percent-type', '18', '--bar-color-elapsed', 'auto', ...n], { tty: true }), c('bar-color-none', ['--percent-type', '2', '--bar-color-elapsed', '--bar-color-total', '', ...n], { tty: true }),
	c('bar-width-0', ['--percent-type', '2', '--bar-width', '0', ...n]),
	...['-1', '0', '1', '5'].map(v => c('freq-ndigits-' + v, ['--freq-ndigits', v, ...n])), c('freq-sbu', ['--freq-space-before-unit', 'never', ...n]),
	...['-1', '0', '3'].map(v => c('fraction-ndigits-' + v, ['--fraction-ndigits', v, '-c', '/home/user/ff-cli-fraction.jsonc'])),
	...['default', 'always', 'never'].map(v => c('fraction-tz-' + v, ['--fraction-trailing-zeros', v, '-c', '/home/user/ff-cli-fraction.jsonc'])),
	...['D', 'C', 'F', 'K'].map(v => c('temp-unit-' + v, ['--temp-unit', v, ...n])),
	c('temp-misc', ['--temp-ndigits', '3', '--temp-color-green', 'red', '--temp-color-yellow', 'red', '--temp-color-red', 'red', '--temp-space-before-unit', 'always', ...n]),
	c('duration-abbr', ['--duration-abbreviation', ...n]),
	c('key-width-pad', ['--key-width', '25', '--key-padding-left', '3', ...n], { tty: true }), c('key-none', ['--key-type', 'none', ...n], { tty: true }),
	c('hide-cursor-wrap', ['--hide-cursor', '--disable-linewrap', 'false', ...n], { tty: true }),
];
const files = {
	'/home/user/ff-cli-fraction.jsonc': JSON.stringify({ logo: null, modules: [{ type: 'memory', format: '{percentage-num} {1}' }, { type: 'uptime', format: '{years-fraction}' }, { type: 'disk', format: '{size-percentage}|{years-fraction}' }] }),
};
for (const [k, v] of Object.entries({ ...batches })) if (v.length > 90) { batches[k] = v.slice(0, 80); batches[k + '_b'] = v.slice(80); }
writeFileSync(out, JSON.stringify({ batches, files }, null, 1));
for (const [k, v] of Object.entries(batches)) console.log(k, v.length);
