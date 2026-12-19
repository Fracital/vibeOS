// Browser-env TDZ import smoke check.
// Runs under `node --experimental-transform-types` with minimal window/location/document stubs
// so top-level temporal-dead-zone or browser-global initialization crashes fail in CI/npm test.

import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const origWindow = globalThis.window;
const origLocation = globalThis.location;
const origDocument = globalThis.document;

if (!globalThis.location) {
	globalThis.location = new URL('https://vibeos.local/');
}
if (!globalThis.window) {
	globalThis.window = {
		location: globalThis.location,
		innerWidth: 1280,
		innerHeight: 720,
		devicePixelRatio: 1,
		addEventListener() {},
		removeEventListener() {},
		dispatchEvent() { return true; },
	};
}
if (!globalThis.document) {
	globalThis.document = {
		hidden: false,
		body: { classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } }, append() {} },
		documentElement: { style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } } },
		createElement() {
			return {
				style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } },
				classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
				dataset: {},
				setAttribute() {},
				addEventListener() {},
				removeEventListener() {},
				append() {},
				remove() {},
			};
		},
		addEventListener() {},
		removeEventListener() {},
		querySelector() { return null; },
		querySelectorAll() { return []; },
	};
}

const modules = [
	'../src/dom/vmDiskMount.ts',
	'../src/dom/vibebox/core/guestCursorState.ts',
	'../src/dos/guestCursorState.ts',
	'../src/dom/windowMoveResize.ts',
];

let failed = 0;
try {
	for (const mod of modules) {
		try {
			await import(mod);
			console.log(`ok  ${mod}`);
		} catch (err) {
			failed++;
			console.error(`ERR ${mod}:`, err);
		}
	}
} finally {
	if (origWindow === undefined) delete globalThis.window;
	else globalThis.window = origWindow;
	if (origLocation === undefined) delete globalThis.location;
	else globalThis.location = origLocation;
	if (origDocument === undefined) delete globalThis.document;
	else globalThis.document = origDocument;
}

if (failed > 0) {
	process.exit(1);
}
console.log(`smoke-browser-imports: ${modules.length}/${modules.length} ok`);
