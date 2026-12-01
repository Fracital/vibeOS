// fastfetch 2.71.0 src/common/FFcache.h and src/common/impl/FFcache.c: a value
// built at most once per generation; --dynamic-interval starts a new one.
// Entries live in the invocation (ff), keyed by name.
import type { FF } from '../ff';

const CACHE = 'ffcache';
function entries(ff: FF): Map<string, Promise<unknown>> {
	let m = ff.statics.get(CACHE) as Map<string, Promise<unknown>> | undefined;
	if (!m) ff.statics.set(CACHE, m = new Map());
	return m;
}
// ffCacheGet: the value of NAME, built by INIT when stale
export function ffCacheGet<T>(ff: FF, name: string, init: () => Promise<T>): Promise<T> {
	const m = entries(ff);
	let p = m.get(name) as Promise<T> | undefined;
	if (!p) { p = init(); m.set(name, p); }
	return p;
}
// ffCacheBeginInit: true once per generation
export function ffCacheBeginInit(ff: FF, name: string): boolean {
	const m = entries(ff);
	if (m.has(name)) return false;
	m.set(name, Promise.resolve(undefined));
	return true;
}
export const ffCacheInvalidate = (ff: FF, name: string): void => { entries(ff).delete(name); };
export const ffCacheInvalidateAll = (ff: FF): void => { entries(ff).clear(); };
