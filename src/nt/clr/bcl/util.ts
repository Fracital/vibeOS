// Small helpers shared by the TypeScript BCL modules.

import type { ClrRuntime } from '../runtime';
import type { NativeTypeDef, RuntimeType } from '../types';
import { Boxed, ManagedArray, ManagedObject, Ref, StructValue } from '../values';

// dereferences a managed pointer or box to the underlying value (value-type `this`)
export function val(v: any): any {
	if (v instanceof Ref) v = v.get();
	if (v instanceof Boxed) return v.v;
	return v;
}

export function notNull<T>(rt: ClrRuntime, v: T | null | undefined, param = 'value'): T {
	if (v === null || v === undefined) throw rt.exception('System.ArgumentNullException', `Value cannot be null.\r\nParameter name: ${param}`);
	return v;
}

export function thisObj(rt: ClrRuntime, v: any): any {
	if (v === null || v === undefined) throw rt.exception('System.NullReferenceException', 'Object reference not set to an instance of an object.');
	return v instanceof Ref ? v.get() : v;
}

export function host<T extends object>(o: ManagedObject | StructValue, init: () => T): T {
	if (!o.h || (o.h as any).__kind !== 'host') {
		const bag = o.h && o.h.bag ? o.h.bag : undefined;
		o.h = Object.assign(init(), { __kind: 'host' });
		if (bag) (o.h as any).bag = bag;
	}
	return o.h as T;
}

export function arr(rt: ClrRuntime, a: any, param = 'array'): ManagedArray {
	if (a === null || a === undefined) throw rt.exception('System.ArgumentNullException', `Value cannot be null.\r\nParameter name: ${param}`);
	return a as ManagedArray;
}

export function items(a: ManagedArray): any[] {
	return Array.from(a.data as ArrayLike<any>);
}

export function bool(v: boolean): number {
	return v ? 1 : 0;
}

export function argOutOfRange(rt: ClrRuntime, param: string, msg = 'Index was out of range. Must be non-negative and less than the size of the collection.') {
	return rt.exception('System.ArgumentOutOfRangeException', `${msg}\r\nParameter name: ${param}`);
}

export function typeArg(m: { declType: RuntimeType }, i = 0): RuntimeType {
	return m.declType.typeArgs[i];
}

export function methodArg(m: { methodArgs: RuntimeType[] }, i = 0): RuntimeType {
	return m.methodArgs[i];
}

export function nt(ns: string, name: string, rest: Omit<NativeTypeDef, 'ns' | 'name'> = {}): NativeTypeDef {
	return { ns, name, ...rest };
}

// equality used by collections: Equals(object) for objects, value equality for primitives and structs
export async function managedEquals(rt: ClrRuntime, a: any, b: any): Promise<boolean> {
	if (a === b) return true;
	if (a === null || a === undefined || b === null || b === undefined) return false;
	if (typeof a === 'string' || typeof b === 'string') return a === b;
	if (typeof a === 'number' || typeof a === 'bigint') return a === b;
	if (a instanceof StructValue && b instanceof StructValue) return structEquals(a, b);
	if (a instanceof Boxed && b instanceof Boxed) {
		if (a.type !== b.type) return false;
		if (a.v instanceof StructValue) return structEquals(a.v, b.v);
		return a.v === b.v;
	}
	const t = rt.typeOf(a);
	if (t) {
		const m = rt.findVirtualByName(t, 'Equals', 1);
		if (m && !m.native) return !!(await rt.invoke(m, [a, b]));
	}
	return false;
}

export function structEquals(a: StructValue, b: StructValue): boolean {
	if (a.type !== b.type) return false;
	for (let i = 0; i < a.f.length; i++) {
		const x = a.f[i];
		const y = b.f[i];
		if (x instanceof StructValue && y instanceof StructValue) {
			if (!structEquals(x, y)) return false;
		} else if (x !== y) return false;
	}
	if (a.h && b.h && a.h.key !== undefined) return a.h.key === b.h.key && a.h.value === b.h.value;
	return true;
}

export function stringHash(s: string): number {
	let h1 = (5381 << 16) + 5381;
	let h2 = h1;
	for (let i = 0; i < s.length; i += 2) {
		h1 = (((h1 << 5) + h1) | 0) ^ s.charCodeAt(i);
		if (i + 1 < s.length) h2 = (((h2 << 5) + h2) | 0) ^ s.charCodeAt(i + 1);
	}
	return (h1 + Math.imul(h2, 1566083941)) | 0;
}

// synchronous key used by Dictionary / HashSet for primitives, strings, boxes and simple structs
export function hashKey(rt: ClrRuntime, v: any): string | object {
	if (v === null || v === undefined) return 'n:';
	if (typeof v === 'string') return `s:${v}`;
	if (typeof v === 'number') return `i:${v}`;
	if (typeof v === 'bigint') return `l:${v}`;
	if (v instanceof Boxed) return v.v instanceof StructValue ? `b:${v.type.id}:${structKey(v.v)}` : `b:${v.type.id}:${String(v.v)}`;
	if (v instanceof StructValue) return `v:${structKey(v)}`;
	return v;
}

function structKey(s: StructValue): string {
	return `${s.type.id}{${s.f.map((x) => (x instanceof StructValue ? structKey(x) : typeof x === 'object' && x !== null ? `#${(x as any).__id ?? ''}` : String(x))).join(',')}}`;
}
