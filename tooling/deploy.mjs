// Deploy the full production build to the vibeos Cloudflare Worker
// (https://vibeos.fracit.al). docs/DEPLOY.md describes every step.
//
//   node tooling/deploy.mjs [--dry-run] [--skip-build] [--allow-dirty] [--url <site>]
//
// 1. refuses a working tree with uncommitted changes to tracked files, so the
//    deploy is exactly a commit (--allow-dirty to override)
// 2. npm run build (estrogen protection and the leak gate included) unless
//    --skip-build
// 3. copies dist/ to a temporary folder without _redirects (Workers rejects
//    its Pages catch-all rule; tooling/wrangler.deploy.jsonc has the single
//    page fallback instead) and checks the copy: same file count as dist/
//    minus that file, index.html and _headers present, every file under
//    25 MiB, fewer than 20,000 files. Nothing is deployed when a check fails.
// 4. wrangler deploy with tooling/wrangler.deploy.jsonc pointed at the copy
//    (wrangler runs through npx at a pinned version; it is not a dependency)
// 5. checks the live site: the page, a deep link, the isolation headers and
//    the native session manifest
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { comparePrevious, manifestName, verifyManifest } from './immutable-assets.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = 'wrangler@4.167.0';
const maxFileBytes = 25 * 1024 * 1024;
const maxFiles = 20000;
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
	const index = argv.indexOf(name);
	return index !== -1 && argv[index + 1] != null ? argv[index + 1] : fallback;
};
const dryRun = flag('--dry-run');
const site = option('--url', 'https://vibeos.fracit.al').replace(/\/+$/, '');

const fail = (message) => {
	console.error(`deploy: ${message}`);
	process.exit(1);
};

const run = (command, args, options = {}) => {
	const result = spawnSync(command, args, {cwd: root, stdio: 'inherit', ...options});
	if(result.status !== 0)fail(`${command} ${args.join(' ')} exited ${result.status ?? result.signal}`);
	return result;
};

const git = (...args) => spawnSync('git', args, {cwd: root, encoding: 'utf8'}).stdout.trim();

const listFiles = (dir) => {
	const out = [];
	const visit = (path) => {
		for(const entry of readdirSync(path, {withFileTypes: true})){
			const full = join(path, entry.name);
			if(entry.isDirectory())visit(full);
			else if(entry.isFile())out.push(full);
		}
	};
	visit(dir);
	return out;
};

// 1. the deploy is a commit
const commit = git('rev-parse', '--short', 'HEAD');
const branch = git('rev-parse', '--abbrev-ref', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no');
if(dirty && !flag('--allow-dirty'))fail(`uncommitted changes to tracked files; commit them or pass --allow-dirty:\n${dirty}`);
console.log(`deploy: ${branch} at ${commit}${dirty ? ' with uncommitted changes' : ''}`);

// 2. build
if(!flag('--skip-build'))run('npm', ['run', 'build']);
const dist = join(root, 'dist');
if(!existsSync(join(dist, 'index.html')))fail('dist/index.html is missing; run npm run build');
// The first release of this pipeline has no previous manifest (the SPA
// fallback serves HTML). Later releases must never reuse an immutable URL
// for different bytes. This also checks --skip-build output before upload.
try {
	const current = verifyManifest(dist);
	if(!Object.keys(current.files).some(path => path.startsWith('native/v/')))throw Error('Full deploy has no versioned native session');
	if(!dryRun){
		const response = await fetch(`${site}/${manifestName}`, {cache: 'no-store', signal: AbortSignal.timeout(30000)});
		const type = response.headers.get('content-type') ?? '';
		if(response.ok && type.includes('json')){
			comparePrevious(current, await response.json());
			console.log('deploy: immutable URLs checked against the previous release');
		}else if(response.status === 404 || (response.ok && type.includes('text/html'))){
			console.log('deploy: no previous immutable manifest (first versioned release)');
		}else throw Error(`previous immutable manifest: HTTP ${response.status}, ${type}`);
	}
} catch(error){fail(error.message);}


const isDeadEdgeSidecar = (filePath) => /\.(wasm|js|mjs|css)\.(br|zst)$/i.test(filePath);

// 3. the checked copy
const work = mkdtempSync(join(tmpdir(), 'vibeos-deploy-'));
const assets = join(work, 'site');
// fail () exits without unwinding, so the copy also goes on exit
process.on('exit', () => rmSync(work, {recursive: true, force: true}));
try{
	const source = listFiles(dist);
	const skippedSidecars = source.filter(isDeadEdgeSidecar);
	const skippedSidecarBytes = skippedSidecars.reduce((sum, file) => sum + statSync(file).size, 0);
	cpSync(dist, assets, {
		recursive: true,
		filter: (src) => {
			if(src === join(dist, '_redirects'))return false;
			if(isDeadEdgeSidecar(src))return false;
			return true;
		},
	});
	const copied = listFiles(assets);
	const expected = source.length - (existsSync(join(dist, '_redirects')) ? 1 : 0) - skippedSidecars.length;
	if(copied.length !== expected)fail(`the copy has ${copied.length} files, dist/ has ${expected} to deploy`);
	if(copied.length === 0 || copied.length >= maxFiles)fail(`${copied.length} files is outside 1 to ${maxFiles - 1}`);
	for(const required of ['index.html', '_headers'])if(!existsSync(join(assets, required)))fail(`the copy has no ${required}`);
	const large = copied.filter((file) => statSync(file).size >= maxFileBytes);
	if(large.length)fail(`files of 25 MiB or more: ${large.map((file) => relative(assets, file)).join(', ')}`);
	const savedMib = (skippedSidecarBytes / (1024 * 1024)).toFixed(2);
	console.log(`deploy: ${copied.length} files checked in ${assets} (excluded ${skippedSidecars.length} edge .br/.zst sidecars, ${savedMib} MiB)`);
	run('node', [join(root, 'tooling', 'check-cf-limits.mjs'), assets]);

	// 4. wrangler
	const template = readFileSync(join(root, 'tooling', 'wrangler.deploy.jsonc'), 'utf8');
	const config = template.replace('"directory": ""', `"directory": ${JSON.stringify(assets)}`);
	if(config === template)fail('tooling/wrangler.deploy.jsonc has no empty "directory" to fill in');
	const configPath = join(work, 'wrangler.jsonc');
	writeFileSync(configPath, config);
	run('npx', ['-y', wrangler, 'deploy', '--config', configPath, '--message', `vibeOS ${branch} ${commit}${dirty ? ' (dirty)' : ''}`, ...(dryRun ? ['--dry-run'] : [])], {cwd: work});
}finally{
	rmSync(work, {recursive: true, force: true});
}
if(dryRun){
	console.log('deploy: dry run, nothing was deployed');
	process.exit(0);
}

// 5. the live site
const nonce = Date.now().toString(36);
const probe = async (path) => {
	const response = await fetch(`${site}${path}${path.includes('?') ? '&' : '?'}deploy=${nonce}`, {redirect: 'follow'});
	return {status: response.status, type: response.headers.get('content-type') ?? '', coop: response.headers.get('cross-origin-opener-policy'), coep: response.headers.get('cross-origin-embedder-policy'), text: await response.text()};
};
const checks = [];
const page = await probe('/');
checks.push(['page', page.status === 200 && page.text.includes('<title>vibeOS</title>'), `${page.status} ${page.type}`]);
checks.push(['isolation headers', page.coop === 'same-origin' && page.coep === 'credentialless', `COOP ${page.coop}, COEP ${page.coep}`]);
const deep = await probe('/vibeos/deploy/check');
checks.push(['deep link', deep.status === 200 && deep.text.includes('<title>vibeOS</title>'), `${deep.status}`]);
const manifest = await probe('/native/session/manifest.json');
checks.push(['native session manifest', manifest.status === 200 && manifest.type.includes('json'), `${manifest.status} ${manifest.type}`]);
for(const [name, ok, detail] of checks)console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
if(checks.some(([, ok]) => !ok))fail(`the live site at ${site} failed a check; roll back with npx ${wrangler} rollback --name vibeos if needed (docs/DEPLOY.md)`);
console.log(`deploy: ${commit} is live at ${site}`);
