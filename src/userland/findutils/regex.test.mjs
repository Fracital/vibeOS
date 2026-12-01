// Compares the regex port (regex.ts) with GNU findutils 4.10.0 /usr/bin/find
// in the C locale: for every regextype and pattern, the set of paths that
// -regex and -iregex select, and the compile error message and exit status
// for patterns glibc rejects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

await import('./system-node.mjs');
const { re_compile_pattern, compile_engines, regex_types, get_regex_type, regex_type_list, RE_SYNTAX } = await import('./regex.ts');

const E = { LC_ALL: 'C', PATH: '/usr/bin:/bin' };
const latin1 = s => Buffer.from(s, 'latin1');
// Node encodes argv as UTF-8, so a pattern with bytes >= 0x80 reaches GNU
// find through python3, which execs it with the raw bytes.
const EXEC_BYTES = 'import os, sys; os.execv(b"/usr/bin/find", [b"/usr/bin/find"] + [bytes.fromhex(a) for a in sys.argv[1:]])';

// File names as byte strings. They cover every operator character, case
// pairs, bytes >= 0x80 (including the Latin-1 case pairs 0xe0/0xc0 that a
// RegExp 'i' flag would fold), newlines and word/non-word boundaries.
const NAMES = [
	'a', 'b', 'c', 'A', 'B', 'ab', 'ba', 'aa', 'aaa', 'aab', 'abab', 'abb', 'abc', 'abcabc', 'AB', 'Ab', 'aB', 'ABC',
	'bab', 'aba', 'abba', 'xyzzy', 'foo', 'foo.txt', 'foo.c', 'bar.c', 'Foo.C', 'FOO', 'x.y', 'xay', 'x y', 'word word',
	'[x]', ']', '[', 'a+b', 'a?b', 'a*b', '(p)', '{2}', 'a{2}', 'a{,2}', 'p|q', '^c', 'c$', '$', '^', 'back\\slash',
	'dot.', '.hidden', 'nl\nname', 'a\nb', '\n', 'tab\tname', '_under', 'we-ird', '-', '--', 'Mixed_Case9', '123', '007',
	'0x1f', 'aa.bb', 'q\'q', 'q"q', 'q`q', 'sp ace', ' lead', 'trail ', '\xe0\xc0', '\xc0', '\xe0', 'caf\xe9', '\xe9t\xe9',
	'\xff', '\xb5', 'z\x7f', 'ctl\x01', 'a.b.c', 'a,b', 'a;b', 'a=b', 'a:b', 'a@b', 'a#b', 'a%b', 'a&b', 'a!b', 'a~b',
	'ab ab', 'ab-ab', 'abab_', 'xx', 'xxx', 'xxxx', 'xxxxx', 'aXb', 'a1b', 'AbAb', 'aAaA',
	'aaaa', 'aaaaa', 'bb', 'bbb', 'baa', 'bba', 'baab', 'aabb', 'ababa',
];
const SUB = ['sub', 'sub/ab', 'sub/AB', 'sub/x.y', 'sub/deep', 'sub/deep/f'];

let DIR, PATHS;

async function fixture() {
	DIR = await mkdtemp(join(tmpdir(), 'regex-test-'));
	for (const n of NAMES) await writeFile(latin1(join(DIR, n)), '');
	await mkdir(join(DIR, 'sub', 'deep'), { recursive: true });
	for (const n of SUB.slice(1)) if (n !== 'sub/deep') await writeFile(join(DIR, n), '');
	const r = spawnSync('/usr/bin/find', [DIR, '-print0'], { env: E });
	PATHS = r.stdout.toString('latin1').split('\0').filter(Boolean);
}

// Runs GNU find; returns the matched set or the compile error.
function gnu(type, pattern, icase) {
	const args = [DIR, '-regextype', type, icase ? '-iregex' : '-regex', pattern, '-print0'];
	const r = /[^\x00-\x7f]/.test(pattern)
		? spawnSync('python3', ['-I', '-c', EXEC_BYTES, ...args.map(a => latin1(a).toString('hex'))], { env: E })
		: spawnSync('/usr/bin/find', args, { env: E });
	const err = r.stderr.toString('latin1');
	const prefix = `/usr/bin/find: failed to compile regular expression '${pattern}': `;
	if (err) {
		assert.ok(err.startsWith(prefix) && err.endsWith('\n'), `unexpected stderr ${JSON.stringify(err)}`);
		return { error: err.slice(prefix.length, -1), status: r.status };
	}
	return { matched: r.stdout.toString('latin1').split('\0').filter(Boolean).sort(), status: r.status };
}

function ours(type, pattern, icase) {
	const syntax = get_regex_type(type) | (icase ? RE_SYNTAX.RE_ICASE : 0);
	const r = re_compile_pattern(pattern, syntax);
	if ('error' in r) return { error: r.error, status: 1 };
	return { matched: PATHS.filter(p => r.re.matchWhole(p)).sort(), status: 0 };
}

// Patterns run under every regextype, so each one checks a construct where
// it is an operator and where it is a literal or an error. ".*/" skips the
// fixture directory prefix.
const P = [
	// Literals, dot, star.
	'.*/a', '.*/ab', '.*/a.', '.*/x.y', '.*/x\\.y', '.*', '.*/.*\\.c', '.*/foo\\..*', '.*/[^/]*', '.*/a*', '.*/a*b*',
	'.*/\\a\\b', '.*/A.*', '.*/a\\*b', '.*/*', '*', '*a', '.*/**', 'a**',
	// Plus and question mark, both spellings.
	'.*/a+b', '.*/a\\+b', '.*/a?b', '.*/a\\?b', '.*/ab+', '.*/ab\\+', '.*/x?y', '.*/+', '.*/?', '+a', '\\+a', '.*/a\\?',
	// Groups and alternation, both spellings.
	'.*/(p)', '.*/\\(p\\)', '.*/(a|b)*', '.*/\\(a\\|b\\)*', '.*/a|.*/b', '.*/a\\|.*/b', '.*/(ab)*c?', '.*/\\(ab\\)*c\\?',
	'.*/(a|ab)(c|bab)?', '.*/\\(a\\|ab\\)\\(c\\|bab\\)\\?', '.*/p|q', '.*/(', '.*/\\(', '.*/)', '.*/\\)', '(', ')', '\\(', '\\)',
	'.*/()a', '.*/\\(\\)a', '.*/(|a)b', '.*/\\(\\|a\\)b', '.*/a|', '.*/a\\|', '|.*/a', '\\|.*/a', '.*/(a|)b', '(.*/a)|((.*/b))',
	'.*/((a))', '.*/a(', '.*/a)', '.*/x)y', ')a',
	// Back references.
	'.*/\\(a*\\)b\\1', '.*/(a*)b\\1', '.*/\\(ab\\)\\1', '.*/(ab)\\1', '.*/\\(a\\)*b\\1', '.*/(a)?b\\1', '.*/\\(a\\|b\\)*\\1',
	'.*/\\(\\(a\\)\\|b\\)*\\2', '.*/\\(a\\)\\{0\\}b\\1', '.*/(a){0}b\\1', '.*/\\(.\\)\\(.\\)\\2\\1', '.*/(.)(.)\\2\\1',
	'.*/\\1', '.*/\\(a\\1\\)', '.*/\\(a\\)\\|\\1', '\\(.*/\\)\\(x*\\)\\2\\2', '.*/\\([ab]\\)\\1*', '.*/(a)|b\\1',
	'.*/\\(a*\\)*\\1', '.*/\\(a\\|ab\\)\\(c\\|bcd\\)\\(d*\\)\\3', '.*/\\(x\\)\\(x\\)\\(x\\)\\(x\\)\\(x\\)\\4',
	// Back references to groups inside a repetition (the tree matcher).
	'.*/\\(a*\\)\\?b\\1', '.*/(a*)?b\\1', '.*/\\(a\\|b\\)*\\1', '.*/\\(\\(a*\\)b\\)*\\2', '.*/\\(a*\\)*b\\1', '.*/(a*)*b\\1',
	'.*/\\(a\\|ab\\)*\\1', '.*/\\(\\(a\\)\\|\\(b\\)\\)*\\2\\3', '.*/((a)|(b))*\\2\\3', '.*/\\(a\\)\\{0,1\\}\\1', '.*/\\(b*\\)*\\1a',
	'.*/\\(a\\)\\{2\\}\\1', '.*/\\(a\\|b\\)\\{2\\}\\1', '.*/\\(ab*\\)\\{2\\}\\1', '.*/\\(a\\)\\+\\1', '.*/(a)+\\1', '.*/\\(a\\|b\\)\\+\\1',
	'.*/\\(\\(a\\)\\|b\\)\\+\\2', '.*/\\(a\\|ab\\)\\+\\1', '.*/\\(a\\)\\{0,\\}\\1', '.*/\\(a\\)\\{1,\\}\\1', '.*/\\(a\\)\\{2,\\}\\1',
	'.*/\\(a\\)\\(b*\\)\\2\\1', '.*/\\(\\(a\\)*\\)\\2', '.*/\\(a\\(b\\)*\\)*\\2', '.*/\\(.\\)*\\1', '.*/(.)*\\1', '.*/\\(a\\)\\?\\(b\\)\\?\\1\\2',
	'.*/\\(\\(a\\)\\(b\\)\\)*\\3\\2', '.*/\\(\\(a\\)\\|b\\)*\\2$', '.*/\\(\\<a\\|b\\)*\\1\\>', '.*/\\([[:alpha:]]\\)*\\1', '.*\\(/\\|a\\)*\\1.*',
	// Intervals.
	'.*/x{2}', '.*/x\\{2\\}', '.*/x{2,}', '.*/x\\{2,\\}', '.*/x{,3}', '.*/x\\{,3\\}', '.*/x{2,3}', '.*/x\\{2,3\\}',
	'.*/a{2}', '.*/a\\{2\\}', '.*/x{3,2}', '.*/x\\{3,2\\}', '.*/x{', '.*/x\\{', '.*/x{1', '.*/x\\{1', '.*/x{1,',
	'.*/x{a}', '.*/x\\{a\\}', '.*/x{}', '.*/x\\{\\}', '.*/x{32767}', '.*/x{32768}', '.*/x\\{32768\\}', '.*/x{1,99999}',
	'.*/x{0}', '.*/x\\{0\\}', '{2}', '.*/{2}', '.*/\\{2\\}', '.*/a{,2}', '.*/a{2}*', '.*/a\\{2\\}*', '.*/x{2}{2}', '.*/x{1}}',
	'.*/a{1,2', '.*/x{2\\}', '.*/x{0,0}y*',
	// Brackets.
	'.*/[ab]*', '.*/[^ab]*', '.*/[]]', '.*/[^]]*', '.*/[]a]*', '.*/[a-c]*', '.*/[c-a]', '.*/[a-]*', '.*/[-a]*',
	'.*/[a---]', '.*/[--/]*', '.*/[!--]*', '.*/[[]', '.*/[x]', '.*/\\[x\\]', '.*/[\\]*', '.*/[\\]]', '.*/[\\n]*', '.*/[a\\-z]*',
	'.*/[[:alpha:]]*', '.*/[[:digit:]]*', '.*/[[:alnum:]_]*', '.*/[[:upper:]]*', '.*/[[:lower:]]*', '.*/[[:space:]]*.*',
	'.*/[[:punct:]]*', '.*/[[:xdigit:]]*', '.*/[[:cntrl:]].*', '.*/.*[[:blank:]].*', '.*/[[:print:]]*', '.*/[[:graph:]]*',
	'.*/[[:foo:]]', '.*/[[:ALPHA:]]', '.*/[[:alpha:]', '.*/[[:alpha', '.*/[[:', '.*/[[=a=]b]*', '.*/[[=ab=]]', '.*/[[.a.]b]*',
	'.*/[[.space.]]', '.*/[[.-.]]*', '.*/[[.a.]-c]*', '.*/[a-[.c.]]*', '.*/[[=a=]-c]', '.*/[a-[:alpha:]]', '.*/[[:alpha:]-z]',
	'.*/[', '[', '[^', '[a', '[]', '[^]', '.*/[^a-z]*', '.*/[\xe0]*', '.*/[^\xe0]*', '.*/[\xc0-\xff]*', '.*/[a-\xff]*',
	'.*/[Z-a]', '.*/[_-a]*', '.*/[0-a]*', '.*/[^/]*\n[^/]*', '.*/[^x]*', '.*/[.]', '.*/[*]', '.*/[[:alpha:][:digit:]]*',
	'.*/[a-a]', '.*/[[.].]]', '.*/[[.[.]]', '.*/[[=]=]]', '.*/[[:]',
	// Anchors.
	'^.*/a$', '.*/^a', '.*/a$', '.*/\\^c', '.*/^c', '.*/c$', '.*/c\\$', '.*/c$$', '.*/$', '.*/^', '.*^name', '.*nl$.*',
	'.*/a$\\|.*/b', '.*/\\(a$\\)', '.*/(a$)', '\\(^.*/a\\)', '.*/a\\|^.*/b', '.*\n^b', '.*/a\nb', '.*/a$\n.*/b', '^*.*/a',
	'.*/a^', '.*/x\\(^a\\)', '.*/$c', '.*/c$a', '.*/\\(^\\)', '.*/(^|x)a', 'x*^.*/a', '.*/a$|x', '.*/ab$*',
	// GNU operators.
	'.*/\\w*', '.*/\\W*', '.*/\\w+\\W\\w+', '.*/\\s.*', '.*/\\S*', '.*/word\\b.*', '.*\\bword', '.*/\\<word\\>.*',
	'.*/ab\\B.*', '.*\\B/ab', '\\`.*/a', '.*/a\\\'', '.*/\\`a', '.*/a\\\'x', '.*\\<_under', '.*[^\\w]a', '.*/\\Ww*',
	'.*\\>/a', '.*/a\\b', '.*/a\\B', '.*/\\b', '.*nl\\\'.*',
	// Escapes, trailing backslash, case.
	'.*/back\\\\slash', '.*/\\', '\\', '.*/a\\', '.*/\\x', '.*/\\.hidden', '.*/\\Foo.*', '.*/\\foo', '.*/\\A\\b',
	'.*/FOO', '.*/foo', '.*/[A-Z]*', '.*/[a-z]*', '.*/caf\xe9', '.*/CAF\xc9', '.*/\xe0\xc0', '.*/\xc0\xc0', '.*/\xc0',
	'.*/[[:upper:]][[:lower:]]', '.*/\\(ab\\)\\1', '.*/\\(Ab\\)\\1', '.*/\\(.\\)\\1.*',
	// Newlines in the pattern (an alternation operator under RE_NEWLINE_ALT).
	'.*/a\n.*/b', '\n.*/a', '.*/a\n', '.*/a\n\n.*/b', '.*/x\n*',
	// Mixed.
	'.*/[a-c]\\{2,\\}', '.*/[a-c]{2,}', '.*/\\(ab\\|ba\\)\\{2\\}', '.*/(ab|ba){2}', '.*/.\\{3\\}', '.*/.{3}',
	'.*/\\(x\\)\\{2\\}\\1', '.*/(x){2}\\1', '.*/a.*a', '.*/\\(a.\\)\\1', '.*/[^.]*\\.[ch]', '.*/[^.]*\\.[^.]*',
];

test('regex_type_list and get_regex_type match regextype.c', () => {
	const r = spawnSync('/usr/bin/find', ['/', '-maxdepth', '0', '-regextype', 'bogus'], { env: E });
	assert.equal(r.status, 1);
	assert.equal(r.stderr.toString('latin1'),
		`/usr/bin/find: Unknown regular expression type 'bogus'; valid types are ${regex_type_list()}.\n`);
	assert.equal(get_regex_type('bogus'), null);
	assert.equal(get_regex_type('findutils-default'), RE_SYNTAX.RE_DOT_NEWLINE);
	assert.equal(regex_types.length, 13);
});

test('glibc syntax values', () => {
	assert.equal(RE_SYNTAX.RE_ICASE, 1 << 22);
	assert.equal(RE_SYNTAX.RE_NO_SUB, 1 << 25);
	assert.equal(RE_SYNTAX.RE_SYNTAX_POSIX_EXTENDED, 0x3b2fc);
	assert.equal(RE_SYNTAX.RE_SYNTAX_POSIX_BASIC, 0x10102c6);
	assert.equal(RE_SYNTAX.RE_SYNTAX_GNU_AWK, 0x23b24d);
	assert.equal(RE_SYNTAX.RE_DUP_MAX, 0x7fff);
});

test('every regextype and pattern agrees with GNU find', async () => {
	await fixture();
	try {
		let compared = 0, errors = 0, engineChecks = 0;
		const failures = [];
		for (const { name } of regex_types) {
			for (const p of P) {
				for (const icase of [false, true]) {
					const want = gnu(name, p, icase);
					const got = ours(name, p, icase);
					compared++;
					if (want.error) errors++;
					const label = `${name} ${icase ? '-iregex' : '-regex'} ${JSON.stringify(p)}`;
					try {
						assert.deepEqual(got, want);
					} catch {
						failures.push(`${label}: want ${JSON.stringify(want)} got ${JSON.stringify(got)}`);
					}
					// The engine re_compile_pattern did not pick must agree too.
					if (want.error) continue;
					const engines = compile_engines(p, get_regex_type(name) | (icase ? RE_SYNTAX.RE_ICASE : 0));
					for (const [engine, match] of Object.entries(engines)) {
						if (!match) continue;
						const set = PATHS.filter(path => match(path)).sort();
						engineChecks++;
						if (JSON.stringify(set) !== JSON.stringify(want.matched)) failures.push(`${label} [${engine}]: want ${JSON.stringify(want.matched)} got ${JSON.stringify(set)}`);
					}
				}
			}
		}
		console.log(`# ${compared} comparisons (${errors} compile errors) over ${PATHS.length} paths, ${engineChecks} per-engine checks, ${failures.length} failures`);
		assert.deepEqual(failures, []);
	} finally {
		await rm(DIR, { recursive: true, force: true });
	}
});
