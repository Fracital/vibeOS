// Protect a fresh production build in place with estrogen, then run the leak
// gate (tooling/leak-gate.mjs). Runs before native versioning and the final
// build check in full and lite; docs/BUILD_VARIANTS.md describes both.
//
//   node tooling/protect-build.mjs <dir>
//
// estrogen (npm @sysce/estrogen, or ESTROGEN_BINARY) compiles every served script
// to its bytecode VM, minifies HTML, CSS and SVG, and fails closed on any
// canary from estrogen.canaries.json. It must run on fresh Astro output: a
// second run skips files that carry its header.
//
// estrogen.toml's `no_vm_globs` lists the exact scripts that take estrogen's
// literal pool instead of the VM. estrogen's own `require_vm` fails on those
// too (it has no exemption, 0.5.6 to 0.5.8), so the config turns it off and
// this script keeps the guarantee: after estrogen, every served script and
// every inline HTML script must be a VM chunk, except the listed files, which
// must carry the literal pool. It reads estrogen's --report and the built
// files (leak-gate.mjs vmInventory), and a self-test on a scratch build proves
// the check still fails an unprotected script, an unprotected inline script
// and a list entry missing from its served directory before it protects
// anything.
//
//   node tooling/protect-build.mjs --self-test   (the self-test alone)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dependencyOrder, finalName, listFiles, rewriteReferences, treeHash } from './immutable-assets.mjs';
import { estrogenBinary, estrogenVersion, runGate, verbatimFiles, vmExemptions, vmInventory } from './leak-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dirArg = process.argv[2];
if(!dirArg || process.argv.length > 3){
	console.error('usage: node tooling/protect-build.mjs <dir> | --self-test');
	process.exit(2);
}

// estrogen over dir, returning its exit status and JSON report
const protect = (dir, args) => {
	const reportDir = mkdtempSync(join(tmpdir(), 'vibeos-protect-'));
	const reportPath = join(reportDir, 'report.json');
	try {
		const run = spawnSync(estrogenBinary(), [...args, '--seed', treeHash(dir), '--report', reportPath, dir], {stdio: ['ignore', 'inherit', 'inherit']});
		let report = null;
		try {
			report = JSON.parse(readFileSync(reportPath, 'utf8'));
		} catch {}
		return {status: run.status ?? run.signal, report};
	} finally {
		rmSync(reportDir, {recursive: true, force: true});
	}
};

// what estrogen says it did: literal-pool + name obfuscation for every script, no bytecode VM
const reportFailures = (dir, report) => {
	const failures = [];
	for(const file of report.files){
		if(file.kind !== 'js')continue;
		const path = relative(dir, resolve(file.path)).split(sep).join('/');
		const how = file.protection == null ? `${file.status}${file.skip ? ': ' + file.skip : ''}` : `${file.protection}${file.fallback ? ': ' + file.fallback : ''}`;
		if(file.protection == null){
			// dist/vibestudio-runtime/ is built separately by tooling/vibestudio/build-runtime.mjs
			// and is not wiped by astro build, so a second verify.sh build sees it already obfuscated;
			// vmInventory and runGate still verify every script inside it.
			if(file.status === 'skipped' && file.skip === 'already obfuscated' && !path.startsWith('vibestudio-runtime/'))failures.push(`${path}: ${how}, not obfuscated by this run`);
		}else if(file.protection.startsWith('vm')){
			failures.push(`${path}: ${how}, bytecode VM is disabled`);
		}
	}
	return failures;
};

const check = async (dir, report, exempt, verbatim = []) => [...reportFailures(dir, report), ...(await vmInventory(dir, exempt, verbatim)).failures];

// The check against a scratch build: clean, it passes; each planted problem
// must fail it. Returns the problems with the check itself.
const selfTest = async () => {
	const dir = mkdtempSync(join(tmpdir(), 'vibeos-protect-selftest-'));
	const problems = [];
	try {
		const build = join(dir, 'build');
		mkdirSync(join(build, 'session'), {recursive: true});
		writeFileSync(join(build, 'index.html'), '<!doctype html><title>t</title><script>var greeting = "hello"; console.log(greeting);</script><script type="module" src="main.js"></script>');
		writeFileSync(join(build, 'main.js'), 'export const add = (a, b) => a + b; console.log(add(1, 2), "main");\n');
		mkdirSync(join(build, 'native/session'), {recursive: true});
		writeFileSync(join(build, 'native/session/warm.js'), 'export const thrice = (a) => a * 3; console.log(thrice(2), "warm");\n');
		const config = join(dir, 'estrogen.toml');
		writeFileSync(config, "[proxy]\nnames = ['__vibeos_no_proxy_substitution_3c9e']\nvendor = []\n\n[options]\ninline_vm = false\nno_vm_globs = []\nrequire_vm = false\n");
		const exempt = await vmExemptions(config);
		const run = protect(build, ['--no-vm', '--quiet', '-c', config]);
		if(run.status !== 0 || !run.report)return [`estrogen exited ${run.status} on the scratch build`];
		const copy = join(build, 'native/v/0123456789abcdef/warm.js');
		mkdirSync(dirname(copy), {recursive: true});
		const warm = readFileSync(join(build, 'native/session/warm.js'));
		writeFileSync(copy, warm);
		const clean = await check(build, run.report, exempt);
		if(clean.length)problems.push(`the clean scratch build fails: ${clean.join('; ')}`);
		const expectFailure = async (what, mutate, undo, list = exempt) => {
			mutate();
			const failures = await check(build, run.report, list);
			undo();
			if(!failures.length)problems.push(`${what} passes the check`);
		};
		await expectFailure('an unprotected script', () => writeFileSync(join(build, 'plain.js'), 'console.log("plain");\n'), () => rmSync(join(build, 'plain.js')));
		const html = readFileSync(join(build, 'index.html'), 'utf8');
		await expectFailure('an unprotected inline script', () => writeFileSync(join(build, 'index.html'), html + '<script>console.log("plain")</script>'), () => writeFileSync(join(build, 'index.html'), html));
		await expectFailure('a versioned copy with other bytes than its original', () => writeFileSync(copy, Buffer.concat([warm, Buffer.from('\n')])), () => writeFileSync(copy, warm));
	} finally {
		rmSync(dir, {recursive: true, force: true});
	}
	return problems;
};

const version = estrogenVersion();
const tested = await selfTest();
if(tested.length){
	for(const line of tested)console.error(`protect-build: self-test: ${line}`);
	console.error('protect-build: the VM check does not hold with this estrogen build; nothing was protected');
	process.exit(1);
}
console.log(`protect-build: self-test passed with estrogen ${version.text}`);
if(dirArg === '--self-test')process.exit(0);

const dir = resolve(dirArg);
const config = join(root, 'estrogen.toml');
const exempt = await vmExemptions(config);
const started = Date.now();
const args = ['--no-vm', '-c', config, '--canary', join(root, 'estrogen.canaries.json')];
// Work around estrogen 0.5.9 --no-vm renaming `export const name = (...) => ...` without an alias.
const normalizeArrowExports = (filePath) => {
	if(!existsSync(filePath))return;
	const src = readFileSync(filePath, 'utf8');
	const fixed = src.replace(/^export const (\w+) = (\([^)]*\)\s*=>[^;\n]+;)/gm, 'const $1 = $2 export { $1 };');
	if(fixed !== src)writeFileSync(filePath, fixed);
};
// Protect independent groups separately. An unrelated desktop code change
// must not alter the native session's seed. For an Astro asset, the seed is
// derived from its own input with its already-final dependency URLs.
// Unchanged single-file Astro assets and native/ trees reuse a 500 MB capped
// content-hash disk cache so repeated builds skip redundant estrogen invocations.
const CACHE_MAX_BYTES = 500 * 1024 * 1024;
const cacheEnabled = process.env.VIBEOS_ESTROGEN_NO_CACHE !== '1';
const cacheRoot = process.env.VIBEOS_ESTROGEN_CACHE || join(homedir(), '.cache', 'vibeos-estrogen-cache');
const configBytes = readFileSync(config);
const canaryBytes = readFileSync(join(root, 'estrogen.canaries.json'));
const cachePrefix = createHash('sha256')
	.update(version.text)
	.update('\0')
	.update(configBytes)
	.update('\0')
	.update(canaryBytes)
	.digest('hex')
	.slice(0, 16);

const sha256Hex = (data) => createHash('sha256').update(data).digest('hex');

const touchFile = (filePath) => {
	try {
		const now = new Date();
		utimesSync(filePath, now, now);
	} catch {}
};

const pruneCache = (dirPath, maxBytes) => {
	if (!existsSync(dirPath)) return;
	const entries = [];
	let total = 0;
	const walk = (cur) => {
		for (const item of readdirSync(cur, { withFileTypes: true })) {
			const full = join(cur, item.name);
			if (item.isDirectory()) walk(full);
			else if (item.isFile()) {
				try {
					const st = statSync(full);
					total += st.size;
					entries.push({ full, size: st.size, mtimeMs: st.mtimeMs });
				} catch {}
			}
		}
	};
	walk(dirPath);
	if (total <= maxBytes) return;
	entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
	for (const entry of entries) {
		if (total <= maxBytes) break;
		try {
			rmSync(entry.full, { force: true });
			total -= entry.size;
		} catch {}
	}
};

const groupTreeDigest = (groupDir) => {
	const h = createHash('sha256');
	const rels = listFiles(groupDir).sort();
	for (const rel of rels) {
		h.update(rel);
		h.update('\0');
		h.update(readFileSync(join(groupDir, rel)));
		h.update('\0');
	}
	return h.digest('hex');
};

let cacheHits = 0;
let cacheMisses = 0;
const scratch = mkdtempSync(join(dirname(dir), '.protect-'));
const reports = [];
const runGroup = (group) => {
	const run = protect(group, args);
	if(run.status !== 0 || !run.report)throw Error(`estrogen exited ${run.status} on ${group}`);
	const failures = reportFailures(group, run.report, exempt);
	if(failures.length)throw Error(failures.join('\n'));
	reports.push(run.report);
};
const runCachedSingleAstro = (name, inputBytes, singleDir) => {
	const inputPath = join(singleDir, '_astro', name);
	if (!cacheEnabled) {
		mkdirSync(dirname(inputPath), { recursive: true });
		writeFileSync(inputPath, inputBytes);
		runGroup(singleDir);
		return readFileSync(inputPath);
	}
	const key = `${cachePrefix}-${sha256Hex(Buffer.concat([Buffer.from(`astro:${name}\0`), inputBytes])).slice(0, 32)}`;
	const entryDir = join(cacheRoot, 'astro', key.slice(0, 2));
	const dataFile = join(entryDir, `${key}.bin`);
	const metaFile = join(entryDir, `${key}.json`);
	if (existsSync(dataFile) && existsSync(metaFile)) {
		try {
			const cachedReport = JSON.parse(readFileSync(metaFile, 'utf8'));
			const outBytes = readFileSync(dataFile);
			touchFile(dataFile);
			touchFile(metaFile);
			reports.push(cachedReport);
			cacheHits++;
			return outBytes;
		} catch {}
	}
	mkdirSync(dirname(inputPath), { recursive: true });
	writeFileSync(inputPath, inputBytes);
	const before = reports.length;
	runGroup(singleDir);
	const outBytes = readFileSync(inputPath);
	cacheMisses++;
	try {
		mkdirSync(entryDir, { recursive: true });
		writeFileSync(dataFile, outBytes);
		const report = reports[before] ?? { files: [] };
		const normalized = {
			...report,
			files: (report.files || []).map((f) => ({ ...f, path: join('_astro', name) })),
		};
		writeFileSync(metaFile, JSON.stringify(normalized));
	} catch {}
	return outBytes;
};
const runCachedNativeGroup = (nativeGroupDir) => {
	if (!cacheEnabled) {
		runGroup(nativeGroupDir);
		return;
	}
	const key = `${cachePrefix}-${groupTreeDigest(nativeGroupDir).slice(0, 32)}`;
	const entryDir = join(cacheRoot, 'native', key);
	const outTree = join(entryDir, 'files');
	const metaFile = join(entryDir, 'report.json');
	if (existsSync(outTree) && existsSync(metaFile)) {
		try {
			const expectedCount = listFiles(nativeGroupDir).length;
			const cachedFiles = listFiles(outTree);
			if (cachedFiles.length === expectedCount) {
				const cachedReport = JSON.parse(readFileSync(metaFile, 'utf8'));
				rmSync(nativeGroupDir, { recursive: true, force: true });
				mkdirSync(nativeGroupDir, { recursive: true });
				for (const rel of cachedFiles) {
					const dst = join(nativeGroupDir, rel);
					mkdirSync(dirname(dst), { recursive: true });
					copyFileSync(join(outTree, rel), dst);
				}
				touchFile(metaFile);
				reports.push(cachedReport);
				cacheHits++;
				return;
			}
			rmSync(entryDir, { recursive: true, force: true });
		} catch {}
	}
	const before = reports.length;
	runGroup(nativeGroupDir);
	cacheMisses++;
	try {
		rmSync(entryDir, { recursive: true, force: true });
		mkdirSync(outTree, { recursive: true });
		for (const rel of listFiles(nativeGroupDir)) {
			const dst = join(outTree, rel);
			mkdirSync(dirname(dst), { recursive: true });
			copyFileSync(join(nativeGroupDir, rel), dst);
		}
		const report = reports[before] ?? { files: [] };
		const normalized = {
			...report,
			files: (report.files || []).map((f) => ({
				...f,
				path: relative(nativeGroupDir, resolve(f.path)).split(sep).join('/'),
			})),
		};
		writeFileSync(metaFile, JSON.stringify(normalized));
	} catch {}
};
try {
	const astro = join(dir, '_astro');
	const assets = new Map(listFiles(astro).map(name => [name, readFileSync(join(astro, name))]));
	if([...assets.keys()].some(name => name.includes('/')))throw Error('Expected flat Vite asset directory');
	const renamed = new Map();
	const finished = join(scratch, 'finished');
	const single = join(scratch, 'single');
	mkdirSync(finished);
	for(const name of dependencyOrder(assets)){
		const rewritten = rewriteReferences(name, assets.get(name), renamed);
		const bytes = runCachedSingleAstro(name, rewritten, single);
		const output = finalName(name, bytes);
		if(existsSync(join(finished, output)))throw Error('Duplicate final Astro name: ' + output);
		writeFileSync(join(finished, output), bytes);
		renamed.set(name, output);
		rmSync(single, {recursive: true, force: true});
	}
	rmSync(astro, {recursive: true});
	// Rewrite all remaining references while they are still plain text,
	// including HTML, CSS, import maps and manifest JSON.
	for(const path of listFiles(dir)){
		const full = join(dir, path);
		const bytes = readFileSync(full);
		const updated = rewriteReferences(path, bytes, renamed);
		if(updated !== bytes)writeFileSync(full, updated);
	}
	const native = join(dir, 'native');
	const nativeGroup = join(scratch, 'native-group');
	if(existsSync(native)){
		mkdirSync(nativeGroup);
		renameSync(native, join(nativeGroup, 'native'));
		normalizeArrowExports(join(nativeGroup, 'native/session/dbus-wire.mjs'));
		runCachedNativeGroup(nativeGroup);
	}
	runGroup(dir);
	if(existsSync(nativeGroup))renameSync(join(nativeGroup, 'native'), native);
	renameSync(finished, astro);
} finally {
	rmSync(scratch, {recursive: true, force: true});
	if (cacheEnabled) pruneCache(cacheRoot, CACHE_MAX_BYTES);
}
// estrogen protected the verbatim files like any other; their loaders need the
// original text (leak-gate.mjs verbatimFiles), so the source goes back
const verbatim = await verbatimFiles(join(root, 'estrogen.canaries.json'));
for(const item of verbatim){
	const target = join(dir, item.file);
	if(existsSync(target))copyFileSync(item.sourcePath, target);
}
const failures = (await vmInventory(dir, exempt, verbatim)).failures;
if(failures.length){
	console.error(`protect-build: ${relative(root, dir)} breaks the VM rule:`);
	for(const line of [...new Set(failures)])console.error(`  ${line}`);
	process.exit(4);
}
const totalJs = reports.flatMap(report => report.files).filter(file => file.kind === 'js').length;
const cacheNote = cacheEnabled ? `, cache ${cacheHits} hit / ${cacheMisses} miss` : ', cache disabled';
console.log(`protect-build: estrogen ${version.text} protected ${relative(root, dir)} in ${((Date.now() - started) / 1000).toFixed(1)} s (${totalJs} script(s) in literal-pool mode, bytecode VM off${cacheNote})`);
const result = await runGate(dir);
process.exit(result.failures.length ? 1 : 0);
