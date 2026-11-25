// Protect a fresh production build in place with estrogen, then run the leak
// gate (tooling/leak-gate.mjs). The last step of `npm run build` (dist/) and
// `npm run build:lite` (dist-lite/); docs/BUILD_VARIANTS.md describes both.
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
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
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
		const run = spawnSync(estrogenBinary(), [...args, '--report', reportPath, dir], {stdio: ['ignore', 'inherit', 'inherit']});
		let report = null;
		try {
			report = JSON.parse(readFileSync(reportPath, 'utf8'));
		} catch {}
		return {status: run.status ?? run.signal, report};
	} finally {
		rmSync(reportDir, {recursive: true, force: true});
	}
};

// what estrogen says it did: a VM chunk for every script, the literal pool for
// the listed ones and for no other reason
const reportFailures = (dir, report, exempt) => {
	const listed = new Set(exempt);
	const failures = [];
	for(const file of report.files){
		if(file.kind !== 'js')continue;
		const path = relative(dir, resolve(file.path)).split(sep).join('/');
		const how = file.protection == null ? `${file.status}${file.skip ? ': ' + file.skip : ''}` : `${file.protection}${file.fallback ? ': ' + file.fallback : ''}`;
		if(listed.has(path)){
			if(!(file.protection === 'literals' && file.fallback === 'no_vm_globs'))failures.push(`${path}: in no_vm_globs, but estrogen reports ${how}`);
		}else if(file.protection == null){
			// a fresh build has nothing estrogen already protected
			if(file.status === 'skipped' && file.skip === 'already obfuscated')failures.push(`${path}: ${how}, not a VM chunk of this run`);
		}else if(!file.protection.startsWith('vm'))failures.push(`${path}: ${how}, not a VM chunk`);
	}
	return failures;
};

const check = async (dir, report, exempt, verbatim = []) => [...reportFailures(dir, report, exempt), ...(await vmInventory(dir, exempt, verbatim)).failures];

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
		writeFileSync(join(build, 'session/hot.js'), 'export const twice = (a) => a * 2; console.log(twice(2), "hot");\n');
		mkdirSync(join(build, 'native/session'), {recursive: true});
		writeFileSync(join(build, 'native/session/warm.js'), 'export const thrice = (a) => a * 3; console.log(thrice(2), "warm");\n');
		const config = join(dir, 'estrogen.toml');
		writeFileSync(config, "[proxy]\nnames = ['__vibeos_no_proxy_substitution_3c9e']\nvendor = []\n\n[options]\ninline_vm = true\nno_vm_globs = ['session/hot.js', 'native/session/warm.js']\nrequire_vm = false\n");
		const exempt = await vmExemptions(config);
		const run = protect(build, ['--quiet', '-c', config]);
		if(run.status !== 0 || !run.report)return [`estrogen exited ${run.status} on the scratch build`];
		// the versioned copy tooling/version-native.mjs makes after protection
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
		await expectFailure('a no_vm_globs entry missing from its served directory', () => {}, () => {}, [...exempt, 'session/typo.js']);
		await expectFailure('a versioned copy with other bytes than its original', () => writeFileSync(copy, Buffer.concat([warm, Buffer.from('\n')])), () => writeFileSync(copy, warm));
		await expectFailure('a VM chunk listed in no_vm_globs', () => {}, () => {}, [...exempt, 'main.js']);
		writeFileSync(config, "[options]\nno_vm_globs = ['session/*.js']\n");
		try {
			await vmExemptions(config);
			problems.push('a glob in no_vm_globs is accepted');
		} catch {}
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
const run = protect(dir, ['-c', config, '--canary', join(root, 'estrogen.canaries.json')]);
if(run.status !== 0 || !run.report){
	console.error(`protect-build: estrogen ${version.text} exited ${run.status} on ${relative(root, dir)}; the build is not protected`);
	process.exit(1);
}
// estrogen protected the verbatim files like any other; their loaders need the
// original text (leak-gate.mjs verbatimFiles), so the source goes back
const verbatim = await verbatimFiles(join(root, 'estrogen.canaries.json'));
for(const item of verbatim){
	const target = join(dir, item.file);
	if(existsSync(target))copyFileSync(item.sourcePath, target);
}
const failures = await check(dir, run.report, exempt, verbatim);
if(failures.length){
	console.error(`protect-build: ${relative(root, dir)} breaks the VM rule:`);
	for(const line of [...new Set(failures)])console.error(`  ${line}`);
	process.exit(4);
}
const literal = run.report.files.filter((file) => file.kind === 'js' && file.fallback === 'no_vm_globs').length;
console.log(`protect-build: estrogen ${version.text} protected ${relative(root, dir)} in ${((Date.now() - started) / 1000).toFixed(1)} s; ${literal ? `${literal} script(s) in the literal pool by no_vm_globs, every other script in the VM` : 'every script in the VM'}`);
const result = await runGate(dir);
process.exit(result.failures.length ? 1 : 0);
