// Shared content addressing for the production build and its release check.
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join, relative, sep} from 'node:path';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const listFiles = (root) => {
	const files = [];
	const walk = (dir) => {
		for(const entry of readdirSync(dir, {withFileTypes: true})){
			const path = join(dir, entry.name);
			if(entry.isDirectory())walk(path);
			else if(entry.isFile())files.push(relative(root, path).split(sep).join('/'));
			else throw Error('Unexpected non-file: ' + path);
		}
	};
	walk(root);
	return files.sort();
};
export const treeHash = (root) => {
	const hash = createHash('sha256');
	for(const path of listFiles(root))hash.update(path + '\0' + sha256(readFileSync(join(root, path))) + '\n');
	return hash.digest('hex');
};

// Retain the logical asset name (useful in diagnostics), never Vite's
// pre-protection hash. All emitted files, including CSS and wasm, are named
// by the full digest of the exact bytes that will be served.
export const finalName = (name, bytes) => {
	// The fixed-name literal-pool chunks (astro.config.mjs) carry no Vite hash.
	if(
		name === 'vgtk-pixops.js' ||
		name === 'vgtk-text.js' ||
		name === 'xfce-notifyd.js' ||
		name === 'xfce-panel.js' ||
		name === 'xfce-session.js' ||
		name === 'xfce-xfdesktop.js'
	)return name.slice(0, -3) + '.' + sha256(bytes) + '.js';
	const parts = /^(.*)[.-][A-Za-z0-9_-]{8}(\.[^.]+)$/.exec(name);
	if(!parts)throw Error('Unexpected Vite asset name: ' + name);
	return parts[1] + '.' + sha256(bytes) + parts[2];
};

const textFile = /\.(?:[cm]?js|css|html?|json|svg|xml|txt|map|webmanifest|md)$/i;
export const references = (bytes, names) => names.filter(name => bytes.includes(name));

// Work from the leaves towards the entry. A dependency must have its final
// name before an importer goes through estrogen: its URL can be encrypted
// and cannot be patched afterwards. Fail on cycles instead of emitting an
// invalid content address, and on a binary that would need a URL rewrite.
export const rewriteReferences = (path, bytes, renamed) => {
	const found = references(bytes, [...renamed.keys()]);
	if(!found.length)return bytes;
	if(!textFile.test(path))throw Error('Cannot rewrite asset URL in binary ' + path);
	const text = bytes.toString('utf8');
	if(!Buffer.from(text).equals(bytes))throw Error('Invalid UTF-8 in ' + path);
	let result = text;
	for(const old of found)result = result.replaceAll(old, renamed.get(old));
	return Buffer.from(result);
};
export const dependencyOrder = (files) => {
	const ordered = [], visiting = new Set(), done = new Set();
	const names = [...files.keys()];
	const visit = (name) => {
		if(done.has(name))return;
		if(visiting.has(name))throw Error('Cyclic _astro asset references: ' + [...visiting, name].join(' -> '));
		visiting.add(name);
		for(const dep of references(files.get(name), names))visit(dep);
		visiting.delete(name);
		done.add(name);
		ordered.push(name);
	};
	for(const name of names.sort())visit(name);
	return ordered;
};

export const manifestName = 'immutable-manifest.json';
export const inventory = (dist) => {
	const result = {};
	for(const path of listFiles(dist)){
		if(!path.startsWith('_astro/'))continue;
		const digest = sha256(readFileSync(join(dist, path)));
		if(!path.endsWith('.' + digest + '.' + path.split('.').at(-1)))throw Error('Final bytes do not match /' + path);
		result[path] = digest;
	}
	if(!Object.keys(result).some(path => path.startsWith('_astro/')))throw Error('No _astro assets');
	const session = join(dist, 'native/session');
	if(existsSync(session)){
		const digest = treeHash(session);
		const version = digest.slice(0, 16);
		const pointer = JSON.parse(readFileSync(join(dist, 'native/session.json'), 'utf8'));
		if(pointer.base !== '/native/v/' + version + '/')throw Error('Native pointer does not match final bytes');
		const copies = join(dist, 'native/v', version);
		if(treeHash(copies) !== digest)throw Error('Versioned native copy differs from native/session');
		if(readdirSync(join(dist, 'native/v')).join() !== version)throw Error('Unexpected native version directories');
		// A single full digest covers every URL below this immutable prefix.
		// There is no need to list individual native license or loader paths.
		result['native/v/' + version + '/'] = digest;
		const manifest = JSON.parse(readFileSync(join(session, 'manifest.json'), 'utf8'));
		const listed = new Set();
		for(const item of manifest.files){
			if(typeof item.path !== 'string' || item.path.split('/').some(part => !part || part === '..' || part === '.'))throw Error('Invalid native manifest path');
			const bytes = readFileSync(join(session, item.path));
			if(item.bytes !== bytes.length || item.sha256 !== sha256(bytes))throw Error('Native manifest differs from final bytes: ' + item.path);
			if(listed.has(item.path))throw Error('Duplicate native manifest entry: ' + item.path);
			listed.add(item.path);
		}
		for(const path of listFiles(session))if(path !== 'manifest.json' && !listed.has(path))throw Error('Unlisted native file: ' + path);
	}else if(existsSync(join(dist, 'native/v')) || existsSync(join(dist, 'native/session.json')))throw Error('Versioned native files without session');
	return {version: 1, files: result};
};
export const writeManifest = (dist) => writeFileSync(join(dist, manifestName), JSON.stringify(inventory(dist), null, '\t') + '\n');
export const comparePrevious = (current, previous) => {
	if(previous?.version !== 1 || !previous.files || Array.isArray(previous.files) || typeof previous.files !== 'object')throw Error('Invalid previous immutable manifest');
	for(const [path, digest] of Object.entries(previous.files)){
		if(!/^(?:_astro\/|native\/v\/)/.test(path) || !/^[0-9a-f]{64}$/.test(digest))throw Error('Invalid previous immutable entry: ' + path);
		if(Object.hasOwn(current.files, path) && current.files[path] !== digest)throw Error('Immutable URL reused with different bytes: /' + path);
	}
};
export const verifyManifest = (dist, previous) => {
	const actual = inventory(dist);
	const declared = JSON.parse(readFileSync(join(dist, manifestName), 'utf8'));
	if(JSON.stringify(actual) !== JSON.stringify(declared))throw Error('Immutable manifest differs from final output');
	if(previous)comparePrevious(actual, previous);
	return actual;
};
