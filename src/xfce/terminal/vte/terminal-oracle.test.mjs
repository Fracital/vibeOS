// Differential tests of the JS VTE model against the real VteTerminal of the
// wasm build (libvte-2.91.a 0.76.6 linked by build-terminal-oracle.sh).
// Build the oracle once, then run either:
//   node --test src/xfce/terminal/vte/terminal-oracle.test.mjs   (tsc output from the build script)
//   node --experimental-transform-types --test src/xfce/terminal/vte/terminal-oracle.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Script, compare, fuzz } from './terminal-oracle.mjs';

const ESC = '\x1b', CSI = '\x1b[', OSC = '\x1b]', ST = '\x1b\\', BEL = '\x07';
const run = (s) => compare(assert, s.ops);
// one script per item; every item ends with a dump
function corpus(name, columns, rows, scrollback, items) {
	test(name, () => {
		const s = new Script(columns, rows, scrollback);
		for (const item of items) {
			if (typeof item === 'function') item(s);
			else s.feedDump(item);
		}
		run(s);
	});
}

corpus('graphic text, CR LF, autowrap and pending wrap', 10, 4, 20, [
	'hello\r\nworld', 'abcdefghij', 'k', '\r\n0123456789\x1b[K', '\x1b[?7lABCDEFGHIJKLMN\x1b[?7h',
	'\x08\x08xy\tz\x0b\x0c!', '\r\n\r\n\r\n\r\nscroll', 'x'.repeat(57),
]);
corpus('UTF-8 wide, combining, emoji, invalid bytes', 12, 3, 10, [
	'中文字́x', 'é̂ a‍', Uint8Array.of(0xe2, 0x82, 0x41, 0xff, 0xc3), Uint8Array.of(0xa9, 0x42),
	'\u{1f600}\u{1f468}‍\u{1f469}', '\r\ǹstart', 'ab中中中中中', '\x1b[1;11H中x',
]);
corpus('colored ls output and SGR attributes', 40, 6, 20, [
	'\x1b[0m\x1b[01;34mbin\x1b[0m  \x1b[01;32mrun.sh\x1b[0m  \x1b[01;36mlink\x1b[0m\r\n',
	'\x1b[1;2;3;4;5;7;8;9;53mA\x1b[22;23;24;25;27;28;29;55mB\x1b[21mC\x1b[4:0mD\x1b[4:3mE\x1b[4:5mF\x1b[4:6mG\x1b[0m',
	'\x1b[31;42mR\x1b[91;102mS\x1b[39;49mT\x1b[38;5;196mU\x1b[48;5;21mV\x1b[38;2;10;20;30mW\x1b[38:2::1:2:3mX\x1b[38:2:4:5:6mY\x1b[58:2::200:100:50mZ\x1b[59m\x1b[m',
	'\x1b[38;5;300mbad\x1b[38;2;256;0;0mbad\x1b[38:5mq\x1b[38;9mq\x1b[;1m\x1b[mok',
	'\x1b[44m\x1b[K\x1b[2J\x1b[Hbg\x1b[0K\x1b[1K\x1b[m', '\x1b[45m\r\n\x1b[2K\x1b[3X\x1b[m',
]);
corpus('cursor movement, origin mode and margins', 20, 8, 20, [
	'\x1b[5;10H*\x1b[A*\x1b[3B*\x1b[2C*\x1b[4D*', '\x1b[99;99H*\x1b[0;0H*\x1b[G\x1b[10G*\x1b[d\x1b[4d*',
	'\x1b[3E*\x1b[2F*\x1b[`\x1b[7`*\x1b[2a*\x1b[e*', '\x1b[3;6r\x1b[?6h\x1b[H@\x1b[20B@\x1b[?6l@',
	'\x1b[?69h\x1b[5;15s\x1b[?6h\x1b[H#\x1b[30C#\x1b[r\x1b[?69l\x1b[?6l', '\x1b7\x1b[8;1Hsaved\x1b8!\x1b[s\x1b[3;3H\x1b[u?',
	'\x1b[3;5H\x1b[6n\x1b[?6n\x1b[5n\x1b[3;6r\x1b[?6h\x1b[2;2H\x1b[6n\x1b[?6n\x1b[?6l\x1b[r',
]);
corpus('erase, insert and delete with margins and colors', 16, 6, 10, [
	'0123456789abcdef'.repeat(6).slice(0, 95), '\x1b[2;5H\x1b[3@\x1b[2P\x1b[4X', '\x1b[3;1H\x1b[2L\x1b[1M',
	'\x1b[41m\x1b[4;8H\x1b[J\x1b[2;3H\x1b[1J\x1b[m', '\x1b[?69h\x1b[3;10s\x1b[2;5r\x1b[3;4H\x1b[2@\x1b[P\x1b[2L\x1b[M\x1b[2\'}\x1b[\'~',
	'\x1b[S\x1b[2T\x1b[3 @\x1b[2 A\x1b[r\x1b[?69l', '\x1b[3J\x1b[2J', 'x\x1b[4h\x1b[1;1HINS\x1b[4l\x1b[20b',
]);
corpus('scrolling regions, IND, RI, NEL, DECBI and DECFI', 10, 6, 30, [
	'a\r\nb\r\nc\r\nd\r\ne\r\nf', '\x1b[2;4r\x1b[4;1H\n\n\x1bD\x1bM\x1bM\x1bM\x1bM\x1bE', '\x1b[r\x1b[6;1H\n\n\n',
	'\x1b[?69h\x1b[3;7s\x1b[2;5r\x1b[3;3H\x1b6\x1b6\x1b6\x1b[3;7H\x1b9\x1b9', '\x1b[r\x1b[?69l\x1b[1;1H\x1bM\x1bM',
]);
corpus('tabs: HT, CHT, CBT, TBC, HTS, DECST8C, CTC, smart tab cells', 30, 3, 10, [
	'a\tb\tc', '\r\x1b[3I*\x1b[2Z*\x1b[Z*', '\x1b[1;5H\x1bH\x1b[1;3H\x1b[W\r\t#\t#', '\x1b[g\x1b[3g\r\t!',
	'\x1b[?5W\r\t\t@', '\x1b[2;1H\x1b[45mx\tq\x1b[m', '\x1b[3;1H\x1b[0W\x1b[2W\x1b[5W\t%\x1b[1;7$w',
]);
corpus('REP, DECALN, SUB, charsets and shifts', 12, 4, 10, [
	'ab\x1b[3b\x1b[b', '\x1b[2b', '\x1b#8', '\x1b[2J\x1b[H\x1b(0lqqk\x1b(B\x1b)0\x0elqk\x0f\x1b)B', 'x\x1a\x1b[5b',
	'\x1b(0~}|{zyxwvutsrqponmlkjihgfedcba`_\x1b(B', '\x1b*0\x1bn\x1bo\x1bN\x1bOx',
]);
corpus('DECSCUSR, DECSTR, RIS and DECSR', 10, 3, 10, [
	'\x1b[3 q', '\x1b[7 q', '\x1b[6 q\x1b[?25l\x1b[4h\x1b[?1h\x1b(0\x1b[3;4r\x1b[1mX', '\x1b[!p', 'abc\x1b]2;t\x07\x1b[22;0t',
	'\x1bc', 'q\x1b[5*p', '\x1b[ q',
]);
corpus('device reports: DA, DSR, XTVERSION, DECRQM, DECRQSS and friends', 20, 5, 10, [
	'\x1b[c\x1b[0c\x1b[1c\x1b[>c\x1b[>0c\x1b[=c', '\x1b[5n\x1b[6n\x1b[?15n\x1b[?25n\x1b[?26n\x1b[?53n\x1b[?55n\x1b[?56n\x1b[?62n\x1b[?63;7n\x1b[?75n\x1b[?85n\x1b[?99n',
	'\x1b[>q\x1b[>0q\x1b[>1q', '\x1b[x\x1b[1x\x1b[2x', '\x1b[2$w\x1b[1$w\x1b[2$u\x1b[1$u',
	'\x1b[1;1;1;1;1;1*y\x1b[*y', '\x1b[?2S\x1b[?1;1S',
	'\x1bP$q q\x1b\\\x1bP$qr\x1b\\\x1bP$qs\x1b\\\x1bP$qm\x1b\\\x1bP$q"p\x1b\\\x1bP$q\x7fq\x1b\\\x1bP$q1r\x1b\\\x1bP$q\x1b\\',
	'\x1b[2;4r\x1b[4 q\x1bP$qr\x1b\\\x1bP$q q\x1b\\\x1b[?69h\x1b[3;9s\x1bP$qs\x1b\\\x1b[?69l\x1b[r',
]);
const decModes = [1, 2, 3, 5, 6, 7, 8, 9, 12, 25, 40, 41, 42, 44, 45, 66, 67, 69, 80, 95, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1010, 1011, 1015, 1016, 1034, 1035, 1036, 1037, 1039, 1040, 1041, 1042, 1043, 1046, 1047, 1048, 1049, 1050, 1051, 1052, 1053, 1060, 1061, 2001, 2002, 2003, 2004, 2005, 2006, 2026, 2027, 2028, 2029, 2030, 2031, 8452, 9999];
corpus('DECRQM, set, reset, save and restore of every private and ECMA mode', 10, 3, 10, [
	decModes.map(m => `\x1b[?${m}$p`).join(''), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 99].map(m => `\x1b[${m}$p`).join(''),
	decModes.filter(m => ![3, 47, 1047, 1048, 1049].includes(m)).map(m => `\x1b[?${m}h`).join(''), decModes.map(m => `\x1b[?${m}$p`).join(''),
	'\x1b[?1;7;25;1000s\x1b[?1;7;25;1000l\x1b[?1;7;25;1000$p\x1b[?1;7;25;1000r\x1b[?1;7;25;1000$p',
	'\x1b[4;12;20h\x1b[4;12;20$p\x1b[4;12;20l\x1b[2;3;8h\x1b[2$p\x1b[3h\x1b[3$p',
	'\x1b[?40h\x1b[?3h\x1b[?3l\x1b[?40l\x1b[?3h', '\x1b[?2004h\x1b[?2004$p\x1b[?2004l\x1b[?1004h',
]);
corpus('alternate screens 47, 1047, 1049 with saved cursor (vim style)', 20, 6, 40, [
	'shell$ ls\r\nfile1 file2\r\nshell$ vim', '\x1b[?1049h\x1b[22;0;0t\x1b[1;5r\x1b[?1h\x1b=\x1b[H\x1b[2J\x1b[?25l~\r\n~\r\n~\x1b[6;1H"f" 3L',
	'\x1b[1;1Hline one\x1b[2;1H\x1b[L\x1b[7mreverse\x1b[m\x1b[5;1H\n\n\x1b[?25h', '\x1b[r\x1b[?1l\x1b>\x1b[?1049l\x1b[23;0;0t',
	'\x1b[?47hALT47\x1b[?47l', '\x1b[?1047hALT1047\x1b[2J\x1b[?1047l', '\x1b[?1048h\x1b[3;3H\x1b[?1048l*', '\x1b[?1049h\x1b[?1049h\x1b[?1049l',
]);
corpus('htop style full-screen redraw with background erase', 30, 8, 10, [
	'\x1b[?1049h\x1b[22;0;0t\x1b[1;8r\x1b(B\x1b[m\x1b[4l\x1b[?7h\x1b[?1h\x1b=\x1b[?25l\x1b[39;49m\x1b[?1000h\x1b[39;49m\x1b[H\x1b[2J',
	'\x1b[2d\x1b[1G  \x1b[36m1\x1b[39m\x1b[1m[\x1b[32m||||\x1b[31m|\x1b[30m\x1b[m\x1b[1m   7.3%]\x1b[m\x1b[3;1H\x1b[30;46mPID USER  PRI\x1b[K\x1b[4;1H\x1b[m\x1b[39;49m  101 xfce   20\x1b[K',
	'\x1b[8;1H\x1b[30;46mF1\x1b[39;49mHelp\x1b[30;46mF10\x1b[39;49mQuit\x1b[K\x1b[m\x1b[4;3H\x1b[7m 101\x1b[m',
	'\x1b[?1000l\x1b[?25h\x1b[?1l\x1b>\x1b[39;49m\x1b[8;1H\x1b[?1049l\x1b[23;0;0t',
]);
corpus('OSC titles, title stack and icon title', 10, 3, 10, [
	'\x1b]0;zero\x07', '\x1b]2;two\x1b\\', '\x1b]1;icon\x07', '\x1b];empty-number\x07', '\x1b]2;two\x07', '\x1b]2\x07',
	'\x1b]0;a;b;c\x07\x1b[22t\x1b]2;pushed\x07\x1b[22;2t\x1b[22;1t\x1b]2;third\x07\x1b[23t', '\x1b[23;0t\x1b[23;1t\x1b[23t\x1b[23t',
	'\x1b]2;' + 'x'.repeat(1023) + '\x07', '\x1b]2;' + 'y'.repeat(1024) + '\x07', '\x1b]2;é中\x07',
	'\x1b]2;' + Array.from({ length: 10 }, (_, i) => `t${i}\x07\x1b[22t\x1b]2;`).join('') + 'last\x07', '\x1b]99999;x\x07\x1b]2a;x\x07\x1b]777;notify;a;b\x07',
]);
corpus('OSC 7 and 6 current directory and file URIs', 10, 3, 10, [
	'\x1b]7;file:///home/xfce\x07', '\x1b]7;file://host/tmp/a%20b\x1b\\', '\x1b]7;file://host/tmp/a%20b\x07', '\x1b]7;http://x/y\x07',
	'\x1b]7;file:relative\x07', '\x1b]7;file:///a%2Fb\x07', '\x1b]7;file:///a%zz\x07', '\x1b]7;file:///a#frag\x07', '\x1b]7;file://bad_host!/x\x07',
	'\x1b]7;\x07', '\x1b]7\x07', '\x1b]7;file:///é\x07', '\x1b]6;file:///etc/passwd\x07', '\x1b]6;nope\x07', '\x1b]7;file://-bad/x\x07\x1b]7;file://ok-host.example./x\x07',
]);
corpus('OSC colors 4, 5, 10-19, 104-119 queries and resets', 10, 3, 10, [
	'\x1b]4;1;?\x07\x1b]4;1;?\x1b\\\x1b]4;1;#123456;2;rgb:ff/00/80\x07\x1b]4;1;?;2;?\x07', '\x1b]4;256;?\x07\x1b]4;257;?\x07\x1b]4;259;?\x07\x1b]4;300;?\x07\x1b]4;x;?\x07\x1b]4;;?\x07\x1b]4;3\x07',
	'\x1b]5;0;?\x07\x1b]5;0;red\x07\x1b]5;0;?\x07\x1b]5;1;?\x07\x1b]5;4;?\x07\x1b]5;5;?\x07',
	'\x1b]10;?\x07\x1b]11;?\x1b\\\x1b]12;?\x07\x1b]17;?\x07\x1b]19;?\x07\x1b]10;#abc\x07\x1b]11;#abcdef123456\x07\x1b]12;navy\x07\x1b]17;Light Goldenrod Yellow\x07\x1b]19;#fff\x07',
	'\x1b]10;?\x07\x1b]11;?\x07\x1b]12;?\x07\x1b]17;?\x07\x1b]19;?\x07\x1b]10\x07\x1b]10;bogus\x07',
	'\x1b]104;1\x07\x1b]104;2;x;3\x07\x1b]104;256\x07\x1b]105;0\x07\x1b]110\x07\x1b]111\x07\x1b]112\x07\x1b]117\x07\x1b]119\x07', '\x1b]4;5;red\x07\x1b]5;0;blue\x07\x1b]104\x07', '\x1b]4;5;red\x07\x1b]105\x07\x1b]104;\x07',
]);
corpus('OSC 133 shell integration and OSC 8 hyperlinks (disabled)', 12, 4, 10, [
	'\x1b]133;A\x07$ \x1b]133;B\x07ls\x1b]133;C\x07\r\nout\x1b]133;D;0\x07', 'tail\x1b]133;L\x07X', '\x1b]8;;http://example.com\x07link\x1b]8;;\x07',
	(s) => s.op('h 1'), '\x1b]8;id=a;http://example.com/a\x07AA\x1b]8;;\x07 \x1b]8;;file:///b\x07B\x1b]8;;\x07\x1b]8;id=' + 'z'.repeat(251) + ';u\x07C\x1b]8\x07\x1b]8;x\x07',
	'\x1b]8;;' + 'u'.repeat(2084) + '\x07D\x1b]8;;\x07', (s) => s.op('h 0'), 'E',
]);
corpus('window operations with cell metrics and allocation', 20, 5, 10, [
	(s) => s.op('c 9 17').op('a 186 91'), '\x1b[11t\x1b[2t\x1b[11t\x1b[1t\x1b[11t\x1b[13t\x1b[14t\x1b[18t\x1b[19t\x1b[20t\x1b[21t',
	'\x1b[8;30;100t\x1b[8;;100t\x1b[8;1000;10t\x1b[8;1;1t\x1b[4;170;450t\x1b[4;0;0t\x1b[3;5;5t\x1b[5t\x1b[6t\x1b[7t\x1b[9;1t\x1b[10t',
	'\x1b[30t\x1b[36t\x1b[48t\x1b[0t\x1b[t', '\x1b[?40h\x1b[?3h\x1b[?3l',
]);
corpus('bell rate limit, BEL in text and focus reporting', 10, 3, 10, [
	'\x07\x07a\x07', (s) => s.op('F 1'), '\x1b[?1004h', (s) => s.op('F 0').op('F 1'), '\x1b[?1004l', (s) => s.op('F 0'),
]);
corpus('scrollback overflow, ED 3 and scroll position', 8, 3, 5, [
	Array.from({ length: 12 }, (_, i) => `line${i}`).join('\r\n'), (s) => s.op('v 2'), 'more\r\n', (s) => s.op('v 0').op('o 1'), 'x\r\ny\r\n', '\x1b[3J', '\x1b[2J\x1b[3J',
]);
corpus('resize, rewrap, scrollback lines and unlimited history', 10, 4, 6, [
	'0123456789abcdefghij\r\nshort\r\nwrapped-long-line-here', (s) => s.op('z 6 4'), (s) => s.op('z 15 3'), (s) => s.op('w 0').op('z 7 5'),
	(s) => s.op('k 2'), (s) => s.op('k -1'), Array.from({ length: 30 }, (_, i) => `r${i}`).join('\r\n'), (s) => s.op('k 0'), (s) => s.op('z 1 1'),
	'\x1b[?1049hALT\x1b[?1049l', (s) => s.op('z 12 6'),
]);
corpus('reset from the API with and without clearing tabs and history', 10, 4, 10, [
	'one\r\ntwo\r\nthree\r\nfour\r\nfive\x1b[1;31m\x1b[3g\x1b]2;t\x07\x1b[22t\x1b[?1049h', (s) => s.op('R 0 0'), 'x', (s) => s.op('R 1 1'), 'y',
	(s) => s.op('I 0').op('R 1 1'), (s) => s.op('I 1'),
]);
corpus('feed_child, input-enabled and replies while input is disabled', 10, 3, 10, [
	(s) => s.op('K 616263'), (s) => s.op('I 0'), '\x1b[6n\x1b[c', (s) => s.op('I 1'), '\x1b[6n',
]);
corpus('mouse protocol modes and bracketed paste', 10, 3, 10, [
	'\x1b[?9h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1005h\x1b[?1015h\x1b[?1001h', '\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?9l\x1b[?1006l', '\x1b[?2004h',
]);
corpus('BiDi modes and SPD, SCP', 10, 3, 10, [
	'\x1b[8l\x1b[?2500h\x1b[?2501h\x1b[3 Sx\r\nab\x1b[1 k', '\x1b[0 S\x1b[2 k\x1b[8h\x1b[?2500l\x1b[?2501l\r\nq',
]);

// Seeded random streams over the sequences above: every fragment is drawn
// with random parameters, so handler interactions (margins with wide
// characters, wraps inside regions, saved cursors across screens) get
// compared too.
for (const [seed, columns, rows] of [[1, 12, 5], [2, 20, 8], [3, 7, 3], [4, 30, 10], [5, 16, 6], [6, 9, 9], [7, 40, 4], [8, 11, 7]])
	test(`seeded random stream ${seed} (${columns}x${rows})`, () => run(fuzz(seed * 2654435761, columns, rows, 400)));

// vte.cc get_text, attributes_to_html, select_all, search and regex matches
import { XFCE_PATTERNS } from './terminal-regex-patterns.mjs';
import { hex } from './terminal-oracle.mjs';
const PCRE2_CASELESS = 0x8, PCRE2_MULTILINE = 0x400, PCRE2_UTF = 0x80000, PCRE2_NO_UTF_CHECK = 0x40000000, PCRE2_ALT_BSUX = 0x2;
const styled = '\x1b[1mbold\x1b[0m \x1b[3;4mit-u\x1b[0m \x1b[4:3;58:2::255:0:0mcurl\x1b[0m \x1b[31;43mred\x1b[0m \x1b[7mrev\x1b[0m \x1b[9;53;5mso\x1b[0m <&>"\'\r\n' +
	'\x1b[38;2;1;2;3m中文\x1b[48;5;200m\tq\x1b[0m é\r\n\x1b[44mbg\x1b[K\x1b[0m\r\n' + 'wrapped line that is longer than the width'.repeat(1);
test('get_text_range_format text and HTML over styles, wide cells, tabs and wraps', () => {
	const s = new Script(20, 8, 20).feed(styled).op('B 1');
	for (const [a, b, c, d] of [[0, 0, 0, 20], [0, 0, 7, 20], [1, 0, 1, 20], [0, 5, 1, 3], [2, 0, 3, 0], [3, 0, 5, 20], [-3, 0, 9, 0], [0, 0, 0, 0], [1, 1, 1, 2]])
		s.op(`T ${a} ${b} ${c} ${d}`);
	s.feed('\x1b]4;1;#102030\x07\x1b]10;#aabbcc\x07\x1b]258;?\x07\x1b]5;0;#ff0000\x07').op('T 0 0 7 20').feed('\x1b[?5h').op('T 0 0 1 20');
	run(s);
});
test('select_all and unselect_all with history, alternate screen and empty terminal', () => {
	const s = new Script(10, 3, 5).op('A').op('U').feed(Array.from({ length: 9 }, (_, i) => `row ${i}`).join('\r\n') + '\x1b[41m\x1b[K').op('A').op('S');
	s.feed('changed').op('S').op('A').feed('\x1b[?1049hALT').op('A').op('U').op('U').dump();
	run(s);
});
test('search_find_next and previous with wrap-around, case, literal and whole-word patterns', () => {
	const s = new Script(16, 4, 40).feed('alpha beta Gamma\r\nbetamax beta\r\n' + 'x'.repeat(20) + 'beta\r\nfoo.bar foo-bar\r\nlast BETA line\r\n');
	const flags = PCRE2_UTF | PCRE2_NO_UTF_CHECK | PCRE2_MULTILINE;
	s.op(`g ${hex('beta')} ${flags}`).op('N').op('N').op('N').op('N').op('N').op('P').op('P').op('W 1').op('N').op('N').op('N').op('N').op('N').op('P').op('P').op('P');
	s.op(`g ${hex('\\bbeta\\b')} ${flags | PCRE2_CASELESS}`).op('U').op('P').op('P').op('P').op('P').op('N').op('W 0').op('N').op('N');
	s.op(`g ${hex('foo\\.bar')} ${flags}`).op('U').op('N').op(`g ${hex('f[aeiou]+\\W\\w{3}$')} ${flags | PCRE2_ALT_BSUX}`).op('N').op('N');
	s.op(`g ${hex('x+b')} ${flags}`).op('U').op('N').op(`g ${hex('(un')} ${flags}`).op(`g ${hex('\\u0041|a')} ${flags | PCRE2_ALT_BSUX | PCRE2_CASELESS}`).op('N').op('N').op('g - 0').op('N');
	run(s);
});
test('match_check with the xfce4-terminal URL, e-mail and man regexes', () => {
	const lines = ['see http://example.com/path/to/x?y=1 here', 'www.gnome.org and ftp.x.org:21/a', 'mail me@example.com or mailto:a.b@c.de',
		'file:///home/xfce/a%20b.txt end', 'http://' + 'a'.repeat(60) + '.com/' + 'b/'.repeat(30), 'https://[::1]:8080/(x(y)z)/w [http://w.org/a]',
		'man:ls(1) news:comp.lang magnet:?xt=urn', "'http://quoted.org/it's' \"http://dq.org/x\"", 'http://192.168.1.1/x HTTP://CAPS.ORG',
		'sftp://user:pw@host.net:22/~/f, webcal://cal.example.org.', 'h323:alice@10.0.0.1 sips:bob@[2001:db8::1]', 'ftp.example.com/foo_(bar)'];
	const s = new Script(120, lines.length + 1, 20).op('c 8 16').op(`a 960 ${16 * (lines.length + 1)}`).feed(lines.join('\r\n'));
	for (const p of XFCE_PATTERNS) s.op(`r ${hex(p)} ${PCRE2_CASELESS | PCRE2_UTF | PCRE2_NO_UTF_CHECK | PCRE2_MULTILINE}`);
	for (let r = 0; r < lines.length; r++) for (let c = 0; c < lines[r].length; c += 2) s.op(`m ${c} ${r}`);
	s.op('X 0').op('m 6 0').op('m 0 4').op('m 200 1').op('m 0 30');
	run(s);
});
test('match_check limits: long host names and nested parentheses near the PCRE2 depth limit', () => {
	const lines = [];
	for (const n of [20, 28, 30, 31, 32, 33, 34, 40, 60]) lines.push('http://' + 'a'.repeat(n) + '.com/x');
	for (const n of [10, 30, 60, 90]) lines.push('http://h.com/' + 'b/'.repeat(n));
	for (const n of [20, 30, 31, 32, 40]) lines.push('www.' + 'a'.repeat(n) + '.org');
	for (const n of [5, 10, 20, 30]) lines.push('http://h.com/' + '(x'.repeat(n) + ')'.repeat(n));
	for (const n of [10, 25, 30, 40]) lines.push('http://' + 'ab.'.repeat(n) + 'com/');
	const s = new Script(200, lines.length + 1, 20).op('c 8 16').op(`a 1600 ${16 * (lines.length + 1)}`).feed(lines.join('\r\n'));
	for (const p of XFCE_PATTERNS) s.op(`r ${hex(p)} ${PCRE2_CASELESS | PCRE2_UTF | PCRE2_NO_UTF_CHECK | PCRE2_MULTILINE}`);
	for (let r = 0; r < lines.length; r++) for (const c of [0, 5, 12]) s.op(`m ${c} ${r}`);
	run(s);
});
test('set_encoding accepts only UTF-8, as the no-ICU wasm build', () => {
	const s = new Script(10, 3, 10);
	for (const e of ['UTF-8', 'utf-8', 'ISO-8859-1', 'GBK', '']) s.op(`e ${hex(e)}`);
	run(s);
});

// regex.ts against pcre2_compile/pcre2_match of the same wasm build, with
// VTE's compile flags and match context (match limit 65536, depth limit 64)
const pcreCases = [
	['abc', ['xabcx', 'ab', 'ABC']], ['a.c', ['abc', 'a\nc', 'a中c']], ['^b', ['ab\nb', 'b']], ['b$', ['ab\nb', 'ab\n', 'b\nx']],
	['(?m)^b$', ['a\nb\nc', 'b\n']], ['(?s)a.c', ['a\nc']], ['\\bfoo\\b', ['a foo b', 'foobar', 'é foo', '_foo']], ['\\Bo\\B', ['foo', 'o']],
	['\\d+\\s\\w+', ['x 12 ab_9', '١٢ x', '12 ab']], ['\\D\\S\\W', ['a b!', '...']], ['[[:alpha:]]+', ['abcéde', '123']], ['[[:^digit:]]+', ['12ab34']],
	['[^a-c]+', ['abcdefabc']], ['[\\]a-]+', ['x]-a]y']], ['[a\\Q-]\\E]+', ['--]]a']], ['\\Qa.b\\E+', ['a.bbb', 'axb']], ['(?i)straße', ['STRASSE', 'Straße', 'STRAßE']],
	['(?i)k', ['K', 'K', 'k']], ['(?i)[a-z]+', ['HeLLo', 'ſ']], ['(a|ab)(c|bcd)(d*)', ['abcd']], ['(a+)+b', ['aaab', 'aaaa']],
	['(?:a|b)*?c', ['ababc']], ['a{2,3}', ['aaaa', 'a']], ['a{,2}b', ['aaab', 'b']], ['a{2}', ['a{2}', 'aa']], ['x{a}', ['x{a}']], ['a++b', ['aaab']], ['(?>a+)b', ['aab']],
	['(?=a)ab', ['ab']], ['a(?!b)', ['ab ac']], ['(?<=a)b', ['ab cb']], ['(?<!a)b', ['ab cb']], ['(?<=ab|c)d', ['abd cd xd']], ['(?<=a{1,3})x', ['aax']],
	['(a)\\1', ['aa ab']], ['(?i)(a)\\1', ['aA']], ['(?<n>x)\\k<n>', ['xx']], ['(?P<n>y)(?P=n)', ['yy']], ['(a)|\\1b', ['b']],
	['(?(DEFINE)(?<d>[0-9]))(?&d)+', ['x123']], ['\\((?:[^()]|(?R))*\\)', ['((a)(b(c)))x', '(()']], ['(a(?1)?b)', ['aaabbb']], ['(?<q>\')?x(?(q)\'|y)', ["'x'", 'xy', "'xy"]],
	['(?(1)a|b)', ['b']], ['(?x) a b # comment\n c', ['abc']], ['(?x)[ a]+', ['a  a']], ['(?ix: A | b )+', ['aBab']], ['(?i:a)A', ['aA', 'AA', 'Aa']], ['(?-i)a', ['A']],
	['\\x41\\x{42}\\101\\o{103}', ['ABCC']], ['\\u0041', ['A', 'u0041']], ['\\t\\n\\e', ['\t\n\x1b']], ['\\p{Lu}\\p{Ll}+', ['Hello']], ['\\p{Han}+', ['ab中文']], ['\\P{L}+', ['ab12!']],
	['\\h+\\v', ['a \t \n']], ['a\\Kb', ['ab']], ['\\Aa\\z', ['a', 'a\n']], ['a\\Z', ['a\n']], ['(*F)|b', ['b']], ['a\\R?b', ['a\r\nb', 'ab', 'a\nb']],
	['x*', ['', 'xx']], ['(|a)+', ['aa']], ['(a?)*', ['aa']], ['(?:(a)|b)+', ['ab', 'ba']], ['^(?:(\\d)|x)*$', ['1x2']],
	['(a+)*$', ['aaaaaaaaaaaaaaaaaaaaaaaaaaaaab']], ['(?:a|aa)+$', ['a'.repeat(30) + 'b']], ['(x+x+)+y', ['x'.repeat(25)]], ['(?:(?:a)+)+b', ['a'.repeat(70) + 'b', 'a'.repeat(40) + 'b']],
	['(?:ab)+c', ['ab'.repeat(40) + 'c', 'ab'.repeat(20) + 'c']], ['(a|b)+c', ['ab'.repeat(40) + 'c']], ['((a))+b', ['a'.repeat(30) + 'b']], ['\\w+@\\w+', ['me@x', '@x']],
	['(', ['x']], ['a)', ['x']], ['[a', ['x']], ['\\y', ['x']], ['a{3,2}', ['x']], ['(?<=a+)b', ['ab']], ['\\k<zz>', ['x']], ['*a', ['x']], ['(?P<1a>x)', ['x']], ['[z-a]', ['x']],
];
test('PCRE2 compile and match differential over syntax, captures, recursion, conditions and limits', () => {
	const s = new Script(10, 3, 10);
	const flagsets = [0x80000 | 0x40000000 | 0x400, 0x80000 | 0x40000000 | 0x400 | 0x8, 0x80000 | 0x40000000 | 0x2];
	for (const [pattern, subjects] of pcreCases)
		for (const flags of flagsets)
			for (const subject of subjects)
				// VTE treats PCRE2_ERROR_PARTIAL as no match, so partial results are
				// left out; NOTEMPTY is what vte.cc passes
				for (const [start, opts] of [[0, 0], [0, 0x4], [1, 0x4]])
					s.op(`p ${hex(pattern)} ${flags} ${hex(subject)} ${start} ${opts}`);
	run(s);
});

test('vtegtk.cc setters and getters: clamps, cursor and blink modes, erase bindings, word char exceptions, sixel', () => {
	const s = new Script(10, 3, 10).op('G');
	for (const [name, values] of [['font_scale', [0.1, 1.5, 9]], ['cell_width_scale', [0.5, 1.25, 3]], ['cell_height_scale', [1.5, 2.5]], ['cursor_shape', [1, 2, 0]],
		['cursor_blink_mode', [1, 2, 0]], ['text_blink_mode', [0, 1, 2, 3]], ['backspace_binding', [1, 2, 3, 4, 0]], ['delete_binding', [4, 3, 2, 1, 0]],
		['allow_bold', [0, 1]], ['mouse_autohide', [1]], ['scroll_on_keystroke', [0]], ['enable_sixel', [1]]])
		for (const v of values) s.op(`Z ${name} ${v}`).op('G');
	for (const cs of [0, 1, 2, 3, 4, 5, 6]) s.feed(`\x1b[${cs} q`).op('G');
	s.op('Z cursor_blink_mode 1').feed('\x1b[2 q').op('G').feed('\x1b[0 q').op('G');
	for (const w of ['-#%&+,./=?@\\_~\u00b7', ':/', 'a-b', '-ab:', '::', '\u00e9\u2014!', '', ' \t']) s.op(`x ${hex(w)}`).op('G');
	s.op('Z word_char_exceptions_null 0').op('G').op('B 1').op('q 0').op('o 1').op('w 0').op('I 0').op('Y 2').op('k -1').op('G').op('Y 3').op('G');
	run(s);
});

test('OSC 8 hyperlink hover and hyperlink_check with allow-hyperlink', () => {
	const s = new Script(20, 4, 10).op('c 8 16').op('a 160 64').op('h 1')
		.feed('\x1b]8;id=x;http://a.example/\x07link\x1b]8;;\x07 \x1b]8;;file:///etc\x07etc\x1b]8;;\x07\r\nplain').dump();
	for (const [x, y] of [[4, 4], [12, 8], [30, 8], [44, 4], [50, 8], [4, 20], [-1, 4], [500, 4], [44, 4]]) s.op(`H ${x} ${y}`).dump();
	for (const [c, r] of [[0, 0], [3, 0], [4, 0], [6, 0], [0, 1], [30, 0]]) s.op(`L ${c} ${r}`);
	s.op('h 0').dump().op('L 0 0').op('H 4 4');
	run(s);
});
