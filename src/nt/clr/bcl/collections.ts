// System.Array, the generic and non-generic collections, comparers, KeyValuePair and a
// LINQ-to-objects subset. Collection storage lives in host state (`h.items`, `h.map`).

import type { ClrRuntime } from '../runtime';
import type { NativeImpl, NativeTypeDef, RuntimeMethod, RuntimeType } from '../types';
import { Boxed, ManagedArray, ManagedObject, Ref, StructValue } from '../values';
import { enumerate } from './text';
import { argOutOfRange, arr, bool, hashKey, host, items, managedEquals, notNull, nt, val } from './util';

// --------------------------------------------------------------- comparing

export async function compareValues(rt: ClrRuntime, a: any, b: any, comparer: any = null): Promise<number> {
	if (comparer) {
		if (comparer instanceof ManagedObject && comparer.h && comparer.h.method) return Number(await rt.invokeDelegate(comparer, [a, b]));
		if (comparer instanceof ManagedObject && comparer.h && comparer.h.stringMode !== undefined) return stringCompare(a, b, comparer.h.stringMode);
		return Number(await rt.callVirtual(comparer, 'Compare', [a, b]));
	}
	if (a === b) return 0;
	if (a === null || a === undefined) return -1;
	if (b === null || b === undefined) return 1;
	const x = a instanceof Boxed ? a.v : a;
	const y = b instanceof Boxed ? b.v : b;
	if (typeof x === 'string' && typeof y === 'string') return stringCompare(x, y, 0);
	if ((typeof x === 'number' || typeof x === 'bigint') && (typeof y === 'number' || typeof y === 'bigint')) {
		const t = a instanceof Boxed ? a.type.prim : null;
		let p = x;
		let q = y;
		if (t === 'u4') {
			p = (x as number) >>> 0;
			q = (y as number) >>> 0;
		}
		return p < q ? -1 : p > q ? 1 : 0;
	}
	const target = a instanceof StructValue ? rt.box(a, a.type) : a;
	const r = await rt.callVirtual(target, 'CompareTo', [b instanceof StructValue ? rt.box(b, b.type) : b]);
	return Number(r);
}

function stringCompare(a: string | null, b: string | null, mode: number): number {
	if (a === b) return 0;
	if (a === null) return -1;
	if (b === null) return 1;
	if (mode === 4) return a < b ? -1 : a > b ? 1 : 0;
	if (mode === 5) {
		const x = a.toUpperCase();
		const y = b.toUpperCase();
		return x < y ? -1 : x > y ? 1 : 0;
	}
	const r = a.localeCompare(b, 'en-US', { sensitivity: mode === 1 || mode === 3 ? 'accent' : 'variant' });
	return r < 0 ? -1 : r > 0 ? 1 : 0;
}

// stable async merge sort (comparisons may call managed code)
export async function asyncSort(list: any[], cmp: (a: any, b: any) => Promise<number> | number): Promise<any[]> {
	if (list.length < 2) return list;
	let src = list.slice();
	let dst = new Array(list.length);
	for (let width = 1; width < src.length; width *= 2) {
		for (let lo = 0; lo < src.length; lo += 2 * width) {
			const mid = Math.min(lo + width, src.length);
			const hi = Math.min(lo + 2 * width, src.length);
			let i = lo;
			let j = mid;
			let k = lo;
			while (i < mid && j < hi) {
				const c = await cmp(src[j], src[i]);
				dst[k++] = c < 0 ? src[j++] : src[i++];
			}
			while (i < mid) dst[k++] = src[i++];
			while (j < hi) dst[k++] = src[j++];
		}
		[src, dst] = [dst, src];
	}
	return src;
}

async function keyOf(rt: ClrRuntime, k: any, comparer: any): Promise<string | object> {
	if (comparer instanceof ManagedObject && comparer.h && comparer.h.stringMode !== undefined) {
		const m = comparer.h.stringMode;
		return typeof k === 'string' && (m === 1 || m === 3 || m === 5) ? `s:${k.toUpperCase()}` : hashKey(rt, k);
	}
	if (comparer) return `c:${Number(await rt.callVirtual(comparer, 'GetHashCode', [k]))}`;
	if (k instanceof ManagedObject) {
		const gh = rt.findVirtualByName(k.type, 'GetHashCode', 0);
		if (gh && !gh.native) return `o:${Number(await rt.invoke(gh, [k]))}`;
	}
	return hashKey(rt, k);
}

async function keysEqual(rt: ClrRuntime, a: any, b: any, comparer: any): Promise<boolean> {
	if (comparer instanceof ManagedObject && comparer.h && comparer.h.stringMode !== undefined) return true;
	if (comparer) return !!(await rt.callVirtual(comparer, 'Equals', [a, b]));
	if (a instanceof ManagedObject) return managedEquals(rt, a, b);
	return true;
}

// ----------------------------------------------------------------- storage

interface ListState {
	items: any[];
	version: number;
	elem: RuntimeType | null;
}

function list(o: ManagedObject): ListState {
	return host(o, () => ({ items: [] as any[], version: 0, elem: null as RuntimeType | null }));
}

interface MapEntry {
	k: any;
	v: any;
}

interface MapState {
	map: Map<string | object, MapEntry[]>;
	count: number;
	comparer: any;
	version: number;
	// insertion order for enumeration
	order: MapEntry[];
}

function dict(o: ManagedObject): MapState {
	return host(o, () => ({ map: new Map<string | object, MapEntry[]>(), count: 0, comparer: null, version: 0, order: [] as MapEntry[] }));
}

async function mapFind(rt: ClrRuntime, st: MapState, k: any): Promise<MapEntry | null> {
	const key = await keyOf(rt, k, st.comparer);
	const bucket = st.map.get(key);
	if (!bucket) return null;
	for (const e of bucket) if (await keysEqual(rt, e.k, k, st.comparer)) return e;
	return null;
}

async function mapSet(rt: ClrRuntime, st: MapState, k: any, v: any, throwOnDup: boolean): Promise<void> {
	if (k === null || k === undefined) throw rt.exception('System.ArgumentNullException', 'Value cannot be null.\r\nParameter name: key');
	const key = await keyOf(rt, k, st.comparer);
	let bucket = st.map.get(key);
	if (!bucket) {
		bucket = [];
		st.map.set(key, bucket);
	}
	for (const e of bucket) {
		if (await keysEqual(rt, e.k, k, st.comparer)) {
			if (throwOnDup) throw rt.exception('System.ArgumentException', 'An item with the same key has already been added.');
			e.v = v;
			st.version++;
			return;
		}
	}
	const e = { k, v };
	bucket.push(e);
	st.order.push(e);
	st.count++;
	st.version++;
}

async function mapRemove(rt: ClrRuntime, st: MapState, k: any): Promise<boolean> {
	const key = await keyOf(rt, k, st.comparer);
	const bucket = st.map.get(key);
	if (!bucket) return false;
	for (let i = 0; i < bucket.length; i++) {
		if (await keysEqual(rt, bucket[i].k, k, st.comparer)) {
			const e = bucket[i];
			bucket.splice(i, 1);
			if (bucket.length === 0) st.map.delete(key);
			st.order.splice(st.order.indexOf(e), 1);
			st.count--;
			st.version++;
			return true;
		}
	}
	return false;
}

function kvp(rt: ClrRuntime, owner: RuntimeType, e: MapEntry): StructValue {
	const t = rt.instantiate(rt.type('System.Collections.Generic.KeyValuePair`2'), [owner.typeArgs[0] ?? rt.tObject, owner.typeArgs[1] ?? rt.tObject]);
	const s = rt.newStruct(t);
	s.f[0] = e.k;
	s.f[1] = e.v;
	return s;
}

// ------------------------------------------------------------- enumerators

// enumerator over a snapshot-free live array accessor, used by every collection
function makeEnumerator(rt: ClrRuntime, typeName: string, typeArgs: RuntimeType[], getItems: () => any[], version?: () => number, valueType = false): any {
	const def = rt.type(typeName);
	const t = typeArgs.length > 0 && def.genericParamCount > 0 ? rt.instantiate(def, typeArgs) : def;
	const st = { get: getItems, i: -1, ver: version ? version() : 0, version, cloneHost() {
		return { ...this };
	} };
	if (valueType) {
		const s = rt.newStruct(t);
		s.h = st;
		return s;
	}
	const o = rt.newObject(t);
	o.h = st;
	return o;
}

function enumState(self: any): { get: () => any[]; i: number; ver: number; version?: () => number } {
	const v = self instanceof Ref ? self.get() : self;
	return (v instanceof Boxed ? v.v : v).h;
}

const enumeratorMethods: Record<string, NativeImpl> = {
	'MoveNext()': (rt, a) => {
		const st = enumState(a[0]);
		if (st.version && st.version() !== st.ver) throw rt.exception('System.InvalidOperationException', 'Collection was modified; enumeration operation may not execute.');
		st.i++;
		return bool(st.i < st.get().length);
	},
	'get_Current()': (_rt, a) => {
		const st = enumState(a[0]);
		return st.get()[st.i] ?? null;
	},
	'System.Collections.IEnumerator.get_Current()': (rt, a, m) => {
		const st = enumState(a[0]);
		const v = st.get()[st.i];
		const t = (val(a[0]) as any).type as RuntimeType;
		return t.typeArgs[0] ? rt.box(v, t.typeArgs[0]) : v;
	},
	'Reset()': (_rt, a) => {
		enumState(a[0]).i = -1;
	},
	'Dispose()': () => undefined,
};

function enumeratorType(ns: string, name: string, generic: number, valueType: boolean, itf = 'System.Collections.Generic.IEnumerator`1<!0>'): NativeTypeDef {
	return nt(ns, name, {
		kind: valueType ? 'valuetype' : 'class',
		generic,
		interfaces: [itf, 'System.Collections.IEnumerator', 'System.IDisposable'],
		methods: enumeratorMethods,
	});
}

// ------------------------------------------------------------------ helpers

function boxedItem(rt: ClrRuntime, owner: RuntimeType, v: any, i = 0): any {
	const t = owner.typeArgs[i];
	return t ? rt.box(v, t) : v;
}

function storeItem(v: any): any {
	return v instanceof StructValue ? v.clone() : v;
}

async function indexOfItem(rt: ClrRuntime, xs: any[], v: any, start = 0, count = xs.length - start): Promise<number> {
	for (let i = start; i < start + count && i < xs.length; i++) if (await managedEquals(rt, xs[i], v)) return i;
	return -1;
}

async function toItems(rt: ClrRuntime, e: any): Promise<any[]> {
	return enumerate(rt, e);
}

// ------------------------------------------------------------------- Array

function elemTypeOf(a: ManagedArray): RuntimeType {
	return a.elem;
}

function copyArray(rt: ClrRuntime, src: ManagedArray, si: number, dst: ManagedArray, di: number, n: number): void {
	if (n < 0 || si < 0 || di < 0 || si + n > src.data.length || di + n > dst.data.length) throw argOutOfRange(rt, 'length', 'Source array was not long enough. Check srcIndex and length, and the array\'s lower bounds.');
	const tmp = Array.from(src.data as ArrayLike<any>).slice(si, si + n);
	const typed = !Array.isArray(dst.data);
	for (let i = 0; i < n; i++) {
		let v = tmp[i];
		if (typed && dst.data instanceof BigInt64Array && typeof v !== 'bigint') v = BigInt(v);
		else if (typed && !(dst.data instanceof BigInt64Array) && typeof v === 'bigint') v = Number(v);
		else if (!typed && !Array.isArray(src.data) && dst.elem.defName === 'System.Object') v = rt.box(v, src.elem);
		(dst.data as any)[di + i] = storeItem(v);
	}
}

async function sortArray(rt: ClrRuntime, a: ManagedArray, start: number, count: number, comparer: any, keys: ManagedArray | null = null): Promise<void> {
	const xs = items(a);
	if (keys) {
		const ks = items(keys);
		const idx = Array.from({ length: count }, (_, i) => start + i);
		const sorted = await asyncSort(idx, (x, y) => compareValues(rt, ks[x], ks[y], comparer));
		const k2 = sorted.map((i) => ks[i]);
		const v2 = sorted.map((i) => xs[i]);
		for (let i = 0; i < count; i++) {
			(keys.data as any)[start + i] = k2[i];
			(a.data as any)[start + i] = v2[i];
		}
		return;
	}
	const slice = xs.slice(start, start + count);
	const elem = a.elem;
	let sorted: any[];
	if (!comparer && (elem.prim || elem.defName === 'System.String')) {
		sorted = slice.slice().sort((x, y) => {
			if (elem.prim === 'u4') return (x >>> 0) - (y >>> 0);
			if (typeof x === 'string' || x === null || y === null) return stringCompare(x, y, 0);
			return x < y ? -1 : x > y ? 1 : 0;
		});
	} else {
		sorted = await asyncSort(slice, (x, y) =>
			compareValues(rt, elem.isValueType && !elem.prim && !(x instanceof Boxed) ? x : x, y, comparer),
		);
	}
	for (let i = 0; i < count; i++) (a.data as any)[start + i] = sorted[i];
}

const arrayMethods: Record<string, NativeImpl> = {
	'get_Length()': (rt, a) => arr(rt, a[0]).data.length,
	'get_LongLength()': (rt, a) => BigInt(arr(rt, a[0]).data.length),
	'get_Rank()': (rt, a) => arr(rt, a[0]).rank,
	'GetLength(int)': (rt, a) => arr(rt, a[0]).lengths[a[1]],
	'GetUpperBound(int)': (rt, a) => arr(rt, a[0]).lengths[a[1]] + arr(rt, a[0]).lowerBounds[a[1]] - 1,
	'GetLowerBound(int)': (rt, a) => arr(rt, a[0]).lowerBounds[a[1]],
	'GetValue(int)': (rt, a) => rt.box(arr(rt, a[0]).data[a[1]], arr(rt, a[0]).elem),
	'SetValue(object,int)': (rt, a) => {
		const x = arr(rt, a[0]);
		(x.data as any)[a[2]] = x.elem.isValueType ? rt.unboxValue(a[1], x.elem) : a[1];
	},
	'virtual Clone()': (rt, a) => {
		const x = arr(rt, a[0]);
		const c = new ManagedArray(x.type, x.elem, Array.isArray(x.data) ? x.data.map(storeItem) : (x.data as any).slice(), x.rank, x.lengths.slice(), x.lowerBounds.slice());
		return c;
	},
	'CopyTo(System.Array,int)': (rt, a) => copyArray(rt, arr(rt, a[0]), 0, arr(rt, a[1]), a[2], arr(rt, a[0]).data.length),
	'virtual GetEnumerator()': (rt, a) => {
		const x = arr(rt, a[0]);
		return makeEnumerator(rt, 'System.SZArrayEnumerator`1', [x.elem], () => x.data as any);
	},
	'get_Count()': (rt, a) => arr(rt, a[0]).data.length,
	'get_IsReadOnly()': () => 0,
	'get_IsFixedSize()': () => 1,
	'get_SyncRoot()': (_rt, a) => a[0],
	'get_Item(int)': (rt, a) => {
		const x = arr(rt, a[0]);
		if (a[1] < 0 || a[1] >= x.data.length) throw argOutOfRange(rt, 'index');
		return x.data[a[1]];
	},
	'set_Item(int,!0)': (rt, a) => {
		const x = arr(rt, a[0]);
		(x.data as any)[a[1]] = storeItem(a[2]);
	},
	'Contains(!0)': async (rt, a) => bool((await indexOfItem(rt, items(arr(rt, a[0])), a[1])) >= 0),
	'IndexOf(!0)': (rt, a) => indexOfItem(rt, items(arr(rt, a[0])), a[1]),
	'Add(!0)': (rt) => {
		throw rt.exception('System.NotSupportedException', 'Collection was of a fixed size.');
	},
	'Initialize()': () => undefined,
	'static Copy(System.Array,System.Array,int)': (rt, a) => copyArray(rt, arr(rt, a[0], 'sourceArray'), 0, arr(rt, a[1], 'destinationArray'), 0, a[2]),
	'static Copy(System.Array,int,System.Array,int,int)': (rt, a) => copyArray(rt, arr(rt, a[0], 'sourceArray'), a[1], arr(rt, a[2], 'destinationArray'), a[3], a[4]),
	'static Copy(System.Array,System.Array,long)': (rt, a) => copyArray(rt, arr(rt, a[0]), 0, arr(rt, a[1]), 0, Number(a[2])),
	'static ConstrainedCopy(System.Array,int,System.Array,int,int)': (rt, a) => copyArray(rt, arr(rt, a[0]), a[1], arr(rt, a[2]), a[3], a[4]),
	'static Clear(System.Array,int,int)': (rt, a) => {
		const x = arr(rt, a[0]);
		for (let i = a[1]; i < a[1] + a[2]; i++) (x.data as any)[i] = rt.defaultValue(x.elem);
	},
	'static Sort(System.Array)': (rt, a) => sortArray(rt, arr(rt, a[0]), 0, arr(rt, a[0]).data.length, null),
	'static Sort(System.Array,System.Collections.IComparer)': (rt, a) => sortArray(rt, arr(rt, a[0]), 0, arr(rt, a[0]).data.length, a[1]),
	'static Sort(System.Array,System.Array)': (rt, a) => sortArray(rt, arr(rt, a[1]), 0, arr(rt, a[0]).data.length, null, arr(rt, a[0])),
	'static Sort(System.Array,int,int)': (rt, a) => sortArray(rt, arr(rt, a[0]), a[1], a[2], null),
	'static Sort<1>(!!0[])': (rt, a) => sortArray(rt, arr(rt, a[0]), 0, arr(rt, a[0]).data.length, null),
	'static Sort<1>(!!0[],System.Comparison`1<!!0>)': (rt, a) => sortArray(rt, arr(rt, a[0]), 0, arr(rt, a[0]).data.length, notNull(rt, a[1], 'comparison')),
	'static Sort<1>(!!0[],System.Collections.Generic.IComparer`1<!!0>)': (rt, a) => sortArray(rt, arr(rt, a[0]), 0, arr(rt, a[0]).data.length, a[1]),
	'static Sort<1>(!!0[],int,int)': (rt, a) => sortArray(rt, arr(rt, a[0]), a[1], a[2], null),
	'static Sort<2>(!!0[],!!1[])': (rt, a) => sortArray(rt, arr(rt, a[1]), 0, arr(rt, a[0]).data.length, null, arr(rt, a[0])),
	'static Reverse(System.Array)': (rt, a) => {
		const x = arr(rt, a[0]);
		(x.data as any).reverse();
	},
	'static Reverse(System.Array,int,int)': (rt, a) => {
		const x = arr(rt, a[0]);
		const part = items(x).slice(a[1], a[1] + a[2]).reverse();
		for (let i = 0; i < part.length; i++) (x.data as any)[a[1] + i] = part[i];
	},
	'static IndexOf(System.Array,object)': async (rt, a) => {
		const x = arr(rt, a[0]);
		const xs = items(x).map((v) => rt.box(v, x.elem));
		return indexOfItem(rt, xs, a[1]);
	},
	'static IndexOf<1>(!!0[],!!0)': (rt, a) => indexOfItem(rt, items(arr(rt, a[0])), a[1]),
	'static IndexOf<1>(!!0[],!!0,int)': (rt, a) => indexOfItem(rt, items(arr(rt, a[0])), a[1], a[2]),
	'static LastIndexOf<1>(!!0[],!!0)': async (rt, a) => {
		const xs = items(arr(rt, a[0]));
		for (let i = xs.length - 1; i >= 0; i--) if (await managedEquals(rt, xs[i], a[1])) return i;
		return -1;
	},
	'static BinarySearch<1>(!!0[],!!0)': async (rt, a) => {
		const xs = items(arr(rt, a[0]));
		let lo = 0;
		let hi = xs.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			const c = await compareValues(rt, xs[mid], a[1]);
			if (c === 0) return mid;
			if (c < 0) lo = mid + 1;
			else hi = mid - 1;
		}
		return ~lo;
	},
	'static Resize<1>(!!0[]&,int)': (rt, a, m) => {
		const ref = a[0] as Ref;
		const old = ref.get() as ManagedArray | null;
		const elem = m.methodArgs[0] ?? old?.elem ?? rt.tObject;
		const n = rt.newArray(elem, a[1]);
		if (old) copyArray(rt, old, 0, n, 0, Math.min(old.data.length, a[1]));
		ref.set(n);
	},
	'static Empty<1>()': (rt, _a, m) => rt.newArray(m.methodArgs[0] ?? rt.tObject, 0),
	'static Exists<1>(!!0[],System.Predicate`1<!!0>)': async (rt, a) => {
		for (const v of items(arr(rt, a[0]))) if (await rt.invokeDelegate(a[1], [v])) return 1;
		return 0;
	},
	'static Find<1>(!!0[],System.Predicate`1<!!0>)': async (rt, a, m) => {
		for (const v of items(arr(rt, a[0]))) if (await rt.invokeDelegate(a[1], [v])) return v;
		return rt.defaultValue(m.methodArgs[0]);
	},
	'static FindIndex<1>(!!0[],System.Predicate`1<!!0>)': async (rt, a) => {
		const xs = items(arr(rt, a[0]));
		for (let i = 0; i < xs.length; i++) if (await rt.invokeDelegate(a[1], [xs[i]])) return i;
		return -1;
	},
	'static FindAll<1>(!!0[],System.Predicate`1<!!0>)': async (rt, a, m) => {
		const out: any[] = [];
		for (const v of items(arr(rt, a[0]))) if (await rt.invokeDelegate(a[1], [v])) out.push(v);
		return rt.arrayFrom(m.methodArgs[0], out);
	},
	'static ForEach<1>(!!0[],System.Action`1<!!0>)': async (rt, a) => {
		for (const v of items(arr(rt, a[0]))) await rt.invokeDelegate(a[1], [v]);
	},
	'static TrueForAll<1>(!!0[],System.Predicate`1<!!0>)': async (rt, a) => {
		for (const v of items(arr(rt, a[0]))) if (!(await rt.invokeDelegate(a[1], [v]))) return 0;
		return 1;
	},
	'static ConvertAll<2>(!!0[],System.Converter`2<!!0,!!1>)': async (rt, a, m) => {
		const out: any[] = [];
		for (const v of items(arr(rt, a[0]))) out.push(await rt.invokeDelegate(a[1], [v]));
		return rt.arrayFrom(m.methodArgs[1], out);
	},
	'static CreateInstance(System.Type,int)': (rt, a) => rt.newArray(a[0].h.type, a[1]),
	'static CreateInstance(System.Type,int,int)': (rt, a) => rt.newMultiArray(a[0].h.type, [a[1], a[2]]),
	'static AsReadOnly<1>(!!0[])': (rt, a, m) => {
		const l = rt.newObject(rt.instantiate(rt.type('System.Collections.Generic.List`1'), [m.methodArgs[0]]));
		list(l).items = items(arr(rt, a[0]));
		return l;
	},
	// multi-dimensional accessors bound by name from array type member references
	'Get(...)': (rt, a) => mdAccess(rt, a, 'get'),
	'Set(...)': (rt, a) => mdAccess(rt, a, 'set'),
	'Address(...)': (rt, a) => mdAccess(rt, a, 'addr'),
};

function mdAccess(rt: ClrRuntime, a: any[], mode: 'get' | 'set' | 'addr'): any {
	const x = arr(rt, a[0]);
	const n = x.rank;
	let idx = 0;
	for (let d = 0; d < n; d++) {
		const i = Number(a[1 + d]) - x.lowerBounds[d];
		if (i < 0 || i >= x.lengths[d]) throw rt.exception('System.IndexOutOfRangeException', 'Index was outside the bounds of the array.');
		idx = idx * x.lengths[d] + i;
	}
	if (mode === 'get') return x.data[idx];
	if (mode === 'set') {
		(x.data as any)[idx] = storeItem(a[1 + n]);
		return undefined;
	}
	return new (class extends Ref {
		get() {
			return x.data[idx];
		}
		set(v: any) {
			(x.data as any)[idx] = v;
		}
	})();
}

// ---------------------------------------------------------------- List<T>

function listOps(generic: boolean): Record<string, NativeImpl> {
	const T = generic ? '!0' : 'object';
	const out: Record<string, NativeImpl> = {
		'.ctor()': (_rt, a) => void list(a[0]),
		'.ctor(int)': (rt, a) => {
			if (a[1] < 0) throw argOutOfRange(rt, 'capacity', 'Non-negative number required.');
			list(a[0]);
		},
		[generic ? '.ctor(System.Collections.Generic.IEnumerable`1<!0>)' : '.ctor(System.Collections.ICollection)']: async (rt, a) => {
			list(a[0]).items = (await toItems(rt, notNull(rt, a[1], 'collection'))).map(storeItem);
		},
		'get_Count()': (_rt, a) => list(a[0]).items.length,
		'get_Capacity()': (_rt, a) => Math.max(4, list(a[0]).items.length),
		'set_Capacity(int)': () => undefined,
		'get_IsReadOnly()': () => 0,
		'get_IsFixedSize()': () => 0,
		'get_IsSynchronized()': () => 0,
		'get_SyncRoot()': (_rt, a) => a[0],
		'get_Item(int)': (rt, a) => {
			const xs = list(a[0]).items;
			if (a[1] < 0 || a[1] >= xs.length) throw argOutOfRange(rt, 'index');
			return xs[a[1]];
		},
		[`set_Item(int,${T})`]: (rt, a) => {
			const st = list(a[0]);
			if (a[1] < 0 || a[1] >= st.items.length) throw argOutOfRange(rt, 'index');
			st.items[a[1]] = storeItem(a[2]);
			st.version++;
		},
		[`Add(${T})`]: (_rt, a) => {
			const st = list(a[0]);
			st.items.push(storeItem(a[1]));
			st.version++;
			return generic ? undefined : st.items.length - 1;
		},
		[generic ? 'AddRange(System.Collections.Generic.IEnumerable`1<!0>)' : 'AddRange(System.Collections.ICollection)']: async (rt, a) => {
			const st = list(a[0]);
			st.items.push(...(await toItems(rt, notNull(rt, a[1], 'collection'))).map(storeItem));
			st.version++;
		},
		[`Insert(int,${T})`]: (rt, a) => {
			const st = list(a[0]);
			if (a[1] < 0 || a[1] > st.items.length) throw argOutOfRange(rt, 'index');
			st.items.splice(a[1], 0, storeItem(a[2]));
			st.version++;
		},
		[generic ? 'InsertRange(int,System.Collections.Generic.IEnumerable`1<!0>)' : 'InsertRange(int,System.Collections.ICollection)']: async (rt, a) => {
			const st = list(a[0]);
			st.items.splice(a[1], 0, ...(await toItems(rt, a[2])).map(storeItem));
			st.version++;
		},
		[`Remove(${T})`]: async (rt, a) => {
			const st = list(a[0]);
			const i = await indexOfItem(rt, st.items, a[1]);
			if (i < 0) return generic ? 0 : undefined;
			st.items.splice(i, 1);
			st.version++;
			return generic ? 1 : undefined;
		},
		'RemoveAt(int)': (rt, a) => {
			const st = list(a[0]);
			if (a[1] < 0 || a[1] >= st.items.length) throw argOutOfRange(rt, 'index');
			st.items.splice(a[1], 1);
			st.version++;
		},
		'RemoveRange(int,int)': (_rt, a) => {
			const st = list(a[0]);
			st.items.splice(a[1], a[2]);
			st.version++;
		},
		'Clear()': (_rt, a) => {
			const st = list(a[0]);
			st.items.length = 0;
			st.version++;
		},
		[`Contains(${T})`]: async (rt, a) => bool((await indexOfItem(rt, list(a[0]).items, a[1])) >= 0),
		[`IndexOf(${T})`]: (rt, a) => indexOfItem(rt, list(a[0]).items, a[1]),
		[`IndexOf(${T},int)`]: (rt, a) => indexOfItem(rt, list(a[0]).items, a[1], a[2]),
		[`LastIndexOf(${T})`]: async (rt, a) => {
			const xs = list(a[0]).items;
			for (let i = xs.length - 1; i >= 0; i--) if (await managedEquals(rt, xs[i], a[1])) return i;
			return -1;
		},
		'Reverse()': (_rt, a) => {
			const st = list(a[0]);
			st.items.reverse();
			st.version++;
		},
		'Reverse(int,int)': (_rt, a) => {
			const st = list(a[0]);
			const part = st.items.slice(a[1], a[1] + a[2]).reverse();
			st.items.splice(a[1], a[2], ...part);
			st.version++;
		},
		'Sort()': async (rt, a) => {
			const st = list(a[0]);
			st.items = await asyncSort(st.items, (x, y) => compareValues(rt, x, y));
			st.version++;
		},
		[generic ? 'Sort(System.Comparison`1<!0>)' : 'Sort(System.Collections.IComparer)']: async (rt, a) => {
			const st = list(a[0]);
			st.items = await asyncSort(st.items, (x, y) => compareValues(rt, x, y, a[1]));
			st.version++;
		},
		...(generic
			? {
					'Sort(System.Collections.Generic.IComparer`1<!0>)': (async (rt, a) => {
						const st = list(a[0]);
						st.items = await asyncSort(st.items, (x, y) => compareValues(rt, x, y, a[1]));
						st.version++;
					}) as NativeImpl,
				}
			: {}),
		'ToArray()': (rt, a) => rt.arrayFrom(generic ? a[0].type.typeArgs[0] : rt.tObject, list(a[0]).items.map(storeItem)),
		[generic ? 'CopyTo(!0[])' : 'CopyTo(System.Array)']: (rt, a) => {
			const xs = list(a[0]).items;
			const dst = arr(rt, a[1]);
			for (let i = 0; i < xs.length; i++) (dst.data as any)[i] = storeItem(xs[i]);
		},
		[generic ? 'CopyTo(!0[],int)' : 'CopyTo(System.Array,int)']: (rt, a) => {
			const xs = list(a[0]).items;
			const dst = arr(rt, a[1]);
			for (let i = 0; i < xs.length; i++) (dst.data as any)[a[2] + i] = storeItem(xs[i]);
		},
		'GetRange(int,int)': (rt, a) => {
			const l = rt.newObject(a[0].type);
			list(l).items = list(a[0]).items.slice(a[1], a[1] + a[2]).map(storeItem);
			return l;
		},
		'TrimExcess()': () => undefined,
		'virtual GetEnumerator()': (rt, a) => {
			const st = list(a[0]);
			return generic
				? makeEnumerator(rt, 'System.Collections.Generic.List`1+Enumerator', a[0].type.typeArgs, () => st.items, () => st.version, true)
				: makeEnumerator(rt, 'System.SZArrayEnumerator`1', [rt.tObject], () => st.items, () => st.version);
		},
		'System.Collections.Generic.IEnumerable`1.GetEnumerator()': (rt, a) => {
			const st = list(a[0]);
			return makeEnumerator(rt, 'System.SZArrayEnumerator`1', a[0].type.typeArgs.length ? a[0].type.typeArgs : [rt.tObject], () => st.items, () => st.version);
		},
	};
	if (generic) {
		Object.assign(out, {
			'Find(System.Predicate`1<!0>)': (async (rt, a) => {
				for (const v of list(a[0]).items) if (await rt.invokeDelegate(a[1], [v])) return v;
				return rt.defaultValue(a[0].type.typeArgs[0]);
			}) as NativeImpl,
			'FindLast(System.Predicate`1<!0>)': (async (rt, a) => {
				const xs = list(a[0]).items;
				for (let i = xs.length - 1; i >= 0; i--) if (await rt.invokeDelegate(a[1], [xs[i]])) return xs[i];
				return rt.defaultValue(a[0].type.typeArgs[0]);
			}) as NativeImpl,
			'FindIndex(System.Predicate`1<!0>)': (async (rt, a) => {
				const xs = list(a[0]).items;
				for (let i = 0; i < xs.length; i++) if (await rt.invokeDelegate(a[1], [xs[i]])) return i;
				return -1;
			}) as NativeImpl,
			'FindAll(System.Predicate`1<!0>)': (async (rt, a) => {
				const l = rt.newObject(a[0].type);
				const out2: any[] = [];
				for (const v of list(a[0]).items) if (await rt.invokeDelegate(a[1], [v])) out2.push(v);
				list(l).items = out2;
				return l;
			}) as NativeImpl,
			'Exists(System.Predicate`1<!0>)': (async (rt, a) => {
				for (const v of list(a[0]).items) if (await rt.invokeDelegate(a[1], [v])) return 1;
				return 0;
			}) as NativeImpl,
			'TrueForAll(System.Predicate`1<!0>)': (async (rt, a) => {
				for (const v of list(a[0]).items) if (!(await rt.invokeDelegate(a[1], [v]))) return 0;
				return 1;
			}) as NativeImpl,
			'RemoveAll(System.Predicate`1<!0>)': (async (rt, a) => {
				const st = list(a[0]);
				const keep: any[] = [];
				for (const v of st.items) if (!(await rt.invokeDelegate(a[1], [v]))) keep.push(v);
				const removed = st.items.length - keep.length;
				st.items = keep;
				st.version++;
				return removed;
			}) as NativeImpl,
			'ForEach(System.Action`1<!0>)': (async (rt, a) => {
				for (const v of list(a[0]).items.slice()) await rt.invokeDelegate(a[1], [v]);
			}) as NativeImpl,
			'ConvertAll<1>(System.Converter`2<!0,!!0>)': (async (rt, a, m) => {
				const l = rt.newObject(rt.instantiate(rt.type('System.Collections.Generic.List`1'), [m.methodArgs[0]]));
				const out2: any[] = [];
				for (const v of list(a[0]).items) out2.push(await rt.invokeDelegate(a[1], [v]));
				list(l).items = out2;
				return l;
			}) as NativeImpl,
			'AsReadOnly()': ((_rt, a) => a[0]) as NativeImpl,
			'BinarySearch(!0)': (async (rt, a) => {
				const xs = list(a[0]).items;
				let lo = 0;
				let hi = xs.length - 1;
				while (lo <= hi) {
					const mid = (lo + hi) >> 1;
					const c = await compareValues(rt, xs[mid], a[1]);
					if (c === 0) return mid;
					if (c < 0) lo = mid + 1;
					else hi = mid - 1;
				}
				return ~lo;
			}) as NativeImpl,
		});
	}
	return out;
}

// ------------------------------------------------------- Dictionary<K,V>

function dictOps(generic: boolean): Record<string, NativeImpl> {
	const K = generic ? '!0' : 'object';
	const V = generic ? '!1' : 'object';
	const getItem: NativeImpl = async (rt, a) => {
		const e = await mapFind(rt, dict(a[0]), notNull(rt, a[1], 'key'));
		if (!e) {
			if (!generic) return null;
			throw rt.exception('System.Collections.Generic.KeyNotFoundException', 'The given key was not present in the dictionary.');
		}
		return e.v;
	};
	return {
		'.ctor()': (_rt, a) => void dict(a[0]),
		'.ctor(int)': (_rt, a) => void dict(a[0]),
		[generic ? '.ctor(System.Collections.Generic.IEqualityComparer`1<!0>)' : '.ctor(System.Collections.IEqualityComparer)']: (_rt, a) => {
			dict(a[0]).comparer = a[1];
		},
		[generic ? '.ctor(int,System.Collections.Generic.IEqualityComparer`1<!0>)' : '.ctor(int,System.Collections.IEqualityComparer)']: (_rt, a) => {
			dict(a[0]).comparer = a[2];
		},
		[generic ? '.ctor(System.Collections.Generic.IDictionary`2<!0,!1>)' : '.ctor(System.Collections.IDictionary)']: async (rt, a) => {
			const src = dict(a[1]);
			const st = dict(a[0]);
			for (const e of src.order) await mapSet(rt, st, e.k, e.v, true);
		},
		'get_Count()': (_rt, a) => dict(a[0]).count,
		[`get_Item(${K})`]: getItem,
		[`set_Item(${K},${V})`]: (rt, a) => mapSet(rt, dict(a[0]), a[1], storeItem(a[2]), false),
		[`Add(${K},${V})`]: (rt, a) => mapSet(rt, dict(a[0]), a[1], storeItem(a[2]), true),
		[`${generic ? 'ContainsKey' : 'ContainsKey'}(${K})`]: async (rt, a) => bool((await mapFind(rt, dict(a[0]), notNull(rt, a[1], 'key'))) !== null),
		...(generic ? {} : { 'Contains(object)': (async (rt, a) => bool((await mapFind(rt, dict(a[0]), a[1])) !== null)) as NativeImpl }),
		[`ContainsValue(${V})`]: async (rt, a) => {
			for (const e of dict(a[0]).order) if (await managedEquals(rt, e.v, a[1])) return 1;
			return 0;
		},
		[`Remove(${K})`]: async (rt, a) => {
			const r = await mapRemove(rt, dict(a[0]), notNull(rt, a[1], 'key'));
			return generic ? bool(r) : undefined;
		},
		[`TryGetValue(${K},${V}&)`]: async (rt, a) => {
			const e = await mapFind(rt, dict(a[0]), notNull(rt, a[1], 'key'));
			(a[2] as Ref).set(e ? e.v : rt.defaultValue(a[0].type.typeArgs[1] ?? rt.tObject));
			return bool(e !== null);
		},
		'Clear()': (_rt, a) => {
			const st = dict(a[0]);
			st.map.clear();
			st.order.length = 0;
			st.count = 0;
			st.version++;
		},
		'get_Keys()': (rt, a) => keyValueCollection(rt, a[0], 'keys'),
		'get_Values()': (rt, a) => keyValueCollection(rt, a[0], 'values'),
		'get_Comparer()': (_rt, a) => dict(a[0]).comparer,
		'get_IsReadOnly()': () => 0,
		'get_IsFixedSize()': () => 0,
		'get_IsSynchronized()': () => 0,
		'get_SyncRoot()': (_rt, a) => a[0],
		'virtual GetEnumerator()': (rt, a) => {
			const st = dict(a[0]);
			const owner = a[0].type as RuntimeType;
			if (!generic) {
				const e = makeEnumerator(rt, 'System.Collections.HashtableEnumerator', [], () => st.order.map((x) => dictEntry(rt, x)), () => st.version);
				return e;
			}
			return makeEnumerator(rt, 'System.Collections.Generic.Dictionary`2+Enumerator', owner.typeArgs, () => st.order.map((x) => kvp(rt, owner, x)), () => st.version, true);
		},
	};
}

function dictEntry(rt: ClrRuntime, e: MapEntry): StructValue {
	const s = rt.newStruct(rt.type('System.Collections.DictionaryEntry'));
	s.f[0] = e.k;
	s.f[1] = e.v;
	return s;
}

function keyValueCollection(rt: ClrRuntime, owner: ManagedObject, which: 'keys' | 'values'): ManagedObject {
	const st = dict(owner);
	const generic = owner.type.typeArgs.length === 2;
	const typeName = generic
		? which === 'keys'
			? 'System.Collections.Generic.Dictionary`2+KeyCollection'
			: 'System.Collections.Generic.Dictionary`2+ValueCollection'
		: 'System.Collections.Generic.List`1';
	const t = generic ? rt.instantiate(rt.type(typeName), owner.type.typeArgs) : rt.instantiate(rt.type(typeName), [rt.tObject]);
	const o = rt.newObject(t);
	o.h = {
		__kind: 'host',
		get items() {
			return st.order.map((e) => (which === 'keys' ? e.k : e.v));
		},
		version: 0,
		elem: null,
		fastEnum: true,
	};
	return o;
}

const kvCollectionMethods = (which: 'keys' | 'values'): Record<string, NativeImpl> => ({
	'get_Count()': (_rt, a) => a[0].h.items.length,
	'virtual GetEnumerator()': (rt, a) => {
		const elem = a[0].type.typeArgs[which === 'keys' ? 0 : 1];
		return makeEnumerator(rt, 'System.SZArrayEnumerator`1', [elem], () => a[0].h.items);
	},
	[`CopyTo(!${which === 'keys' ? 0 : 1}[],int)`]: (rt, a) => {
		const xs = a[0].h.items as any[];
		const dst = arr(rt, a[1]);
		for (let i = 0; i < xs.length; i++) (dst.data as any)[a[2] + i] = xs[i];
	},
	'Contains(...)': async (rt, a) => bool((await indexOfItem(rt, a[0].h.items, a[1])) >= 0),
});

// ------------------------------------------------- HashSet / Queue / Stack

const hashSetOps: Record<string, NativeImpl> = {
	'.ctor()': (_rt, a) => void dict(a[0]),
	'.ctor(System.Collections.Generic.IEnumerable`1<!0>)': async (rt, a) => {
		const st = dict(a[0]);
		for (const v of await toItems(rt, a[1])) await mapSet(rt, st, v, v, false);
	},
	'.ctor(System.Collections.Generic.IEqualityComparer`1<!0>)': (_rt, a) => {
		dict(a[0]).comparer = a[1];
	},
	'Add(!0)': async (rt, a) => {
		const st = dict(a[0]);
		if (await mapFind(rt, st, a[1])) return 0;
		await mapSet(rt, st, a[1] === null ? '\u0000null' : a[1], a[1], false);
		return 1;
	},
	'Contains(!0)': async (rt, a) => bool((await mapFind(rt, dict(a[0]), a[1] === null ? '\u0000null' : a[1])) !== null),
	'Remove(!0)': async (rt, a) => bool(await mapRemove(rt, dict(a[0]), a[1] === null ? '\u0000null' : a[1])),
	'get_Count()': (_rt, a) => dict(a[0]).count,
	'Clear()': (_rt, a) => {
		const st = dict(a[0]);
		st.map.clear();
		st.order.length = 0;
		st.count = 0;
	},
	'UnionWith(System.Collections.Generic.IEnumerable`1<!0>)': async (rt, a) => {
		const st = dict(a[0]);
		for (const v of await toItems(rt, a[1])) if (!(await mapFind(rt, st, v))) await mapSet(rt, st, v, v, false);
	},
	'IntersectWith(System.Collections.Generic.IEnumerable`1<!0>)': async (rt, a) => {
		const st = dict(a[0]);
		const other = await toItems(rt, a[1]);
		for (const e of st.order.slice()) if ((await indexOfItem(rt, other, e.v)) < 0) await mapRemove(rt, st, e.k);
	},
	'ExceptWith(System.Collections.Generic.IEnumerable`1<!0>)': async (rt, a) => {
		const st = dict(a[0]);
		for (const v of await toItems(rt, a[1])) await mapRemove(rt, st, v);
	},
	'virtual GetEnumerator()': (rt, a) => {
		const st = dict(a[0]);
		return makeEnumerator(rt, 'System.Collections.Generic.HashSet`1+Enumerator', a[0].type.typeArgs, () => st.order.map((e) => e.v), () => st.version, true);
	},
	'CopyTo(!0[])': (rt, a) => {
		const dst = arr(rt, a[1]);
		dict(a[0]).order.forEach((e, i) => ((dst.data as any)[i] = e.v));
	},
};

function queueOps(generic: boolean, stack: boolean): Record<string, NativeImpl> {
	const T = generic ? '!0' : 'object';
	const name = stack ? 'Stack' : 'Queue';
	const enumName = generic ? `System.Collections.Generic.${name}\`1+Enumerator` : 'System.SZArrayEnumerator`1';
	const empty = (rt: ClrRuntime) => rt.exception('System.InvalidOperationException', stack ? 'Stack empty.' : 'Queue empty.');
	return {
		'.ctor()': (_rt, a) => void list(a[0]),
		'.ctor(int)': (_rt, a) => void list(a[0]),
		[generic ? '.ctor(System.Collections.Generic.IEnumerable`1<!0>)' : '.ctor(System.Collections.ICollection)']: async (rt, a) => {
			list(a[0]).items = await toItems(rt, a[1]);
		},
		'get_Count()': (_rt, a) => list(a[0]).items.length,
		[stack ? `Push(${T})` : `Enqueue(${T})`]: (_rt, a) => {
			const st = list(a[0]);
			st.items.push(storeItem(a[1]));
			st.version++;
		},
		[stack ? 'Pop()' : 'Dequeue()']: (rt, a) => {
			const st = list(a[0]);
			if (st.items.length === 0) throw empty(rt);
			st.version++;
			return stack ? st.items.pop() : st.items.shift();
		},
		'Peek()': (rt, a) => {
			const st = list(a[0]);
			if (st.items.length === 0) throw empty(rt);
			return stack ? st.items[st.items.length - 1] : st.items[0];
		},
		'Clear()': (_rt, a) => {
			list(a[0]).items.length = 0;
		},
		[`Contains(${T})`]: async (rt, a) => bool((await indexOfItem(rt, list(a[0]).items, a[1])) >= 0),
		'ToArray()': (rt, a) => {
			const xs = list(a[0]).items.slice();
			if (stack) xs.reverse();
			return rt.arrayFrom(generic ? a[0].type.typeArgs[0] : rt.tObject, xs);
		},
		'virtual GetEnumerator()': (rt, a) => {
			const st = list(a[0]);
			return makeEnumerator(rt, enumName, generic ? a[0].type.typeArgs : [rt.tObject], () => (stack ? st.items.slice().reverse() : st.items), () => st.version, generic);
		},
	};
}

// --------------------------------------------------------------- comparers

function comparerObject(rt: ClrRuntime, typeName: string, typeArgs: RuntimeType[], h: any): ManagedObject {
	const def = rt.type(typeName);
	const o = rt.newObject(typeArgs.length ? rt.instantiate(def, typeArgs) : def);
	o.h = h;
	return o;
}

const comparerMethods: Record<string, NativeImpl> = {
	'virtual Compare(!0,!0)': (rt, a) => compareValues(rt, a[1], a[2], a[0].h?.stringMode !== undefined ? a[0] : null),
	'virtual Compare(object,object)': (rt, a) => compareValues(rt, a[1], a[2], a[0].h?.stringMode !== undefined ? a[0] : null),
	'virtual Equals(!0,!0)': async (rt, a) => {
		if (a[0].h?.stringMode !== undefined) return bool(stringCompare(a[1], a[2], a[0].h.stringMode) === 0);
		return bool(await managedEquals(rt, a[1], a[2]));
	},
	'virtual GetHashCode(!0)': async (rt, a) => {
		const v = a[1];
		if (typeof v === 'string' && a[0].h?.stringMode !== undefined && [1, 3, 5].includes(a[0].h.stringMode)) return Number(await rt.callVirtual(v.toUpperCase(), 'GetHashCode'));
		if (v === null) return 0;
		return Number(await rt.callVirtual(v instanceof StructValue ? rt.box(v, v.type) : typeof v === 'number' ? rt.box(v, rt.tInt32) : v, 'GetHashCode'));
	},
};

// ------------------------------------------------------------------- LINQ

function enumerableOf(rt: ClrRuntime, elem: RuntimeType, xs: any[]): ManagedObject {
	const l = rt.newObject(rt.instantiate(rt.type('System.Linq.Enumerable+Buffer`1'), [elem ?? rt.tObject]));
	list(l).items = xs;
	return l;
}

const linq = (): Record<string, NativeImpl> => {
	const src = (rt: ClrRuntime, v: any) => toItems(rt, notNull(rt, v, 'source'));
	const call = (rt: ClrRuntime, d: any, args: any[]) => rt.invokeDelegate(d, args);
	const noElements = (rt: ClrRuntime) => rt.exception('System.InvalidOperationException', 'Sequence contains no elements');
	const T0 = (m: RuntimeMethod) => m.methodArgs[0];
	const T1 = (m: RuntimeMethod) => m.methodArgs[1] ?? m.methodArgs[0];
	const out: Record<string, NativeImpl> = {
		'static Where<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,bool>)': async (rt, a, m) => {
			const r: any[] = [];
			for (const v of await src(rt, a[0])) if (await call(rt, a[1], [v])) r.push(v);
			return enumerableOf(rt, T0(m), r);
		},
		'static Select<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': async (rt, a, m) => {
			const r: any[] = [];
			for (const v of await src(rt, a[0])) r.push(await call(rt, a[1], [v]));
			return enumerableOf(rt, T1(m), r);
		},
		'static Select<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`3<!!0,int,!!1>)': async (rt, a, m) => {
			const r: any[] = [];
			let i = 0;
			for (const v of await src(rt, a[0])) r.push(await call(rt, a[1], [v, i++]));
			return enumerableOf(rt, T1(m), r);
		},
		'static SelectMany<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,System.Collections.Generic.IEnumerable`1<!!1>>)': async (rt, a, m) => {
			const r: any[] = [];
			for (const v of await src(rt, a[0])) r.push(...(await toItems(rt, await call(rt, a[1], [v]))));
			return enumerableOf(rt, T1(m), r);
		},
		'static ToList<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) => {
			const l = rt.newObject(rt.instantiate(rt.type('System.Collections.Generic.List`1'), [T0(m)]));
			list(l).items = (await src(rt, a[0])).map(storeItem);
			return l;
		},
		'static ToArray<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) => rt.arrayFrom(T0(m), (await src(rt, a[0])).map(storeItem)),
		'static Count<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => (await src(rt, a[0])).length,
		'static Count<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,bool>)': async (rt, a) => {
			let n = 0;
			for (const v of await src(rt, a[0])) if (await call(rt, a[1], [v])) n++;
			return n;
		},
		'static Any<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => bool((await src(rt, a[0])).length > 0),
		'static Any<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,bool>)': async (rt, a) => {
			for (const v of await src(rt, a[0])) if (await call(rt, a[1], [v])) return 1;
			return 0;
		},
		'static All<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,bool>)': async (rt, a) => {
			for (const v of await src(rt, a[0])) if (!(await call(rt, a[1], [v]))) return 0;
			return 1;
		},
		'static First<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			return xs[0];
		},
		'static First<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,bool>)': async (rt, a) => {
			for (const v of await src(rt, a[0])) if (await call(rt, a[1], [v])) return v;
			throw rt.exception('System.InvalidOperationException', 'Sequence contains no matching element');
		},
		'static FirstOrDefault<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) => {
			const xs = await src(rt, a[0]);
			return xs.length > 0 ? xs[0] : rt.defaultValue(T0(m));
		},
		'static FirstOrDefault<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,bool>)': async (rt, a, m) => {
			for (const v of await src(rt, a[0])) if (await call(rt, a[1], [v])) return v;
			return rt.defaultValue(T0(m));
		},
		'static Last<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			return xs[xs.length - 1];
		},
		'static LastOrDefault<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) => {
			const xs = await src(rt, a[0]);
			return xs.length > 0 ? xs[xs.length - 1] : rt.defaultValue(T0(m));
		},
		'static Single<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length !== 1) throw rt.exception('System.InvalidOperationException', xs.length === 0 ? 'Sequence contains no elements' : 'Sequence contains more than one element');
			return xs[0];
		},
		'static ElementAt<1>(System.Collections.Generic.IEnumerable`1<!!0>,int)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (a[1] < 0 || a[1] >= xs.length) throw argOutOfRange(rt, 'index');
			return xs[a[1]];
		},
		'static Contains<1>(System.Collections.Generic.IEnumerable`1<!!0>,!!0)': async (rt, a) => bool((await indexOfItem(rt, await src(rt, a[0]), a[1])) >= 0),
		'static Distinct<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) => {
			const r: any[] = [];
			for (const v of await src(rt, a[0])) if ((await indexOfItem(rt, r, v)) < 0) r.push(v);
			return enumerableOf(rt, T0(m), r);
		},
		'static Reverse<1>(System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) => enumerableOf(rt, T0(m), (await src(rt, a[0])).reverse()),
		'static Skip<1>(System.Collections.Generic.IEnumerable`1<!!0>,int)': async (rt, a, m) => enumerableOf(rt, T0(m), (await src(rt, a[0])).slice(Math.max(0, a[1]))),
		'static Take<1>(System.Collections.Generic.IEnumerable`1<!!0>,int)': async (rt, a, m) => enumerableOf(rt, T0(m), (await src(rt, a[0])).slice(0, Math.max(0, a[1]))),
		'static Concat<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a, m) =>
			enumerableOf(rt, T0(m), [...(await src(rt, a[0])), ...(await src(rt, a[1]))]),
		'static OrderBy<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': (rt, a, m) => orderBy(rt, a[0], a[1], false, T0(m)),
		'static OrderByDescending<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': (rt, a, m) => orderBy(rt, a[0], a[1], true, T0(m)),
		'static ThenBy<2>(System.Linq.IOrderedEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': (rt, a, m) => orderBy(rt, a[0], a[1], false, T0(m), true),
		'static ThenByDescending<2>(System.Linq.IOrderedEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': (rt, a, m) => orderBy(rt, a[0], a[1], true, T0(m), true),
		'static Sum(System.Collections.Generic.IEnumerable`1<int>)': async (rt, a) => (await src(rt, a[0])).reduce((s, v) => (s + v) | 0, 0),
		'static Sum(System.Collections.Generic.IEnumerable`1<double>)': async (rt, a) => (await src(rt, a[0])).reduce((s, v) => s + v, 0),
		'static Sum(System.Collections.Generic.IEnumerable`1<long>)': async (rt, a) => (await src(rt, a[0])).reduce((s, v) => s + v, 0n),
		'static Sum<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,int>)': async (rt, a) => {
			let s = 0;
			for (const v of await src(rt, a[0])) s = (s + Number(await call(rt, a[1], [v]))) | 0;
			return s;
		},
		'static Sum<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,double>)': async (rt, a) => {
			let s = 0;
			for (const v of await src(rt, a[0])) s += Number(await call(rt, a[1], [v]));
			return s;
		},
		'static Max(System.Collections.Generic.IEnumerable`1<int>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			return Math.max(...xs);
		},
		'static Min(System.Collections.Generic.IEnumerable`1<int>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			return Math.min(...xs);
		},
		'static Max(System.Collections.Generic.IEnumerable`1<double>)': async (rt, a) => Math.max(...(await src(rt, a[0]))),
		'static Min(System.Collections.Generic.IEnumerable`1<double>)': async (rt, a) => Math.min(...(await src(rt, a[0]))),
		'static Average(System.Collections.Generic.IEnumerable`1<int>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			return xs.reduce((s, v) => s + v, 0) / xs.length;
		},
		'static Average(System.Collections.Generic.IEnumerable`1<double>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			return xs.reduce((s, v) => s + v, 0) / xs.length;
		},
		'static Range(int,int)': (rt, a) => enumerableOf(rt, rt.tInt32, Array.from({ length: Math.max(0, a[1]) }, (_, i) => a[0] + i)),
		'static Repeat<1>(!!0,int)': (rt, a, m) => enumerableOf(rt, T0(m), Array.from({ length: Math.max(0, a[1]) }, () => a[0])),
		'static Empty<1>()': (rt, _a, m) => enumerableOf(rt, T0(m), []),
		'static Cast<1>(System.Collections.IEnumerable)': async (rt, a, m) => enumerableOf(rt, T0(m), (await src(rt, a[0])).map((v) => (T0(m).isValueType ? rt.unboxValue(v, T0(m)) : v))),
		'static OfType<1>(System.Collections.IEnumerable)': async (rt, a, m) =>
			enumerableOf(rt, T0(m), (await src(rt, a[0])).filter((v) => rt.isInstance(v, T0(m))).map((v) => (T0(m).isValueType ? rt.unboxValue(v, T0(m)) : v))),
		'static Aggregate<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`3<!!0,!!0,!!0>)': async (rt, a) => {
			const xs = await src(rt, a[0]);
			if (xs.length === 0) throw noElements(rt);
			let acc = xs[0];
			for (let i = 1; i < xs.length; i++) acc = await call(rt, a[1], [acc, xs[i]]);
			return acc;
		},
		'static Aggregate<2>(System.Collections.Generic.IEnumerable`1<!!0>,!!1,System.Func`3<!!1,!!0,!!1>)': async (rt, a) => {
			let acc = a[1];
			for (const v of await src(rt, a[0])) acc = await call(rt, a[2], [acc, v]);
			return acc;
		},
		'static SequenceEqual<1>(System.Collections.Generic.IEnumerable`1<!!0>,System.Collections.Generic.IEnumerable`1<!!0>)': async (rt, a) => {
			const x = await src(rt, a[0]);
			const y = await src(rt, a[1]);
			if (x.length !== y.length) return 0;
			for (let i = 0; i < x.length; i++) if (!(await managedEquals(rt, x[i], y[i]))) return 0;
			return 1;
		},
		'static ToDictionary<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': async (rt, a, m) => {
			const d = rt.newObject(rt.instantiate(rt.type('System.Collections.Generic.Dictionary`2'), [m.methodArgs[1], m.methodArgs[0]]));
			for (const v of await src(rt, a[0])) await mapSet(rt, dict(d), await call(rt, a[1], [v]), v, true);
			return d;
		},
		'static GroupBy<2>(System.Collections.Generic.IEnumerable`1<!!0>,System.Func`2<!!0,!!1>)': async (rt, a, m) => {
			const groups: Array<{ key: any; items: any[] }> = [];
			for (const v of await src(rt, a[0])) {
				const k = await call(rt, a[1], [v]);
				let g: { key: any; items: any[] } | undefined;
				for (const x of groups) if (await managedEquals(rt, x.key, k)) g = x;
				if (!g) {
					g = { key: k, items: [] };
					groups.push(g);
				}
				g.items.push(v);
			}
			const gt = rt.instantiate(rt.type('System.Linq.Grouping`2'), [m.methodArgs[1], m.methodArgs[0]]);
			return enumerableOf(
				rt,
				gt,
				groups.map((g) => {
					const o = rt.newObject(gt);
					list(o).items = g.items;
					(o.h as any).key = g.key;
					return o;
				}),
			);
		},
	};
	return out;
};

async function orderBy(rt: ClrRuntime, source: any, keySel: any, desc: boolean, elem: RuntimeType, thenBy = false): Promise<ManagedObject> {
	const xs = await toItems(rt, source);
	const prior = thenBy && source instanceof ManagedObject && source.h?.sortKeys ? (source.h.sortKeys as Array<{ keys: any[]; desc: boolean }>) : [];
	const keys: any[] = [];
	for (const v of xs) keys.push(await rt.invokeDelegate(keySel, [v]));
	const levels = [...prior, { keys, desc }];
	const idx = xs.map((_, i) => i);
	const sorted = await asyncSort(idx, async (i, j) => {
		for (const lv of levels) {
			const c = await compareValues(rt, lv.keys[i], lv.keys[j]);
			if (c !== 0) return lv.desc ? -c : c;
		}
		return 0;
	});
	const r = enumerableOf(rt, elem, sorted.map((i) => xs[i]));
	(r.h as any).sortKeys = levels.map((lv) => ({ keys: sorted.map((i) => lv.keys[i]), desc: lv.desc }));
	return r;
}

export function collectionTypes(): NativeTypeDef[] {
	const IEnumT = 'System.Collections.Generic.IEnumerable`1<!0>';
	return [
		nt('System', 'Array', {
			abstract: true,
			interfaces: ['System.ICloneable', 'System.Collections.IList', 'System.Collections.ICollection', 'System.Collections.IEnumerable'],
			methods: arrayMethods,
		}),
		enumeratorType('System', 'SZArrayEnumerator`1', 1, false),
		nt('System.Collections', 'IEnumerable', { kind: 'interface', methods: { 'virtual GetEnumerator()': () => null } }),
		nt('System.Collections', 'IEnumerator', { kind: 'interface', methods: { 'virtual MoveNext()': () => 0, 'virtual get_Current()': () => null, 'virtual Reset()': () => undefined } }),
		nt('System.Collections', 'ICollection', { kind: 'interface', interfaces: ['System.Collections.IEnumerable'] }),
		nt('System.Collections', 'IList', { kind: 'interface', interfaces: ['System.Collections.ICollection'] }),
		nt('System.Collections', 'IDictionary', { kind: 'interface', interfaces: ['System.Collections.ICollection'] }),
		nt('System.Collections', 'IComparer', { kind: 'interface' }),
		nt('System.Collections', 'IEqualityComparer', { kind: 'interface' }),
		nt('System.Collections', 'IDictionaryEnumerator', { kind: 'interface', interfaces: ['System.Collections.IEnumerator'] }),
		nt('System.Collections.Generic', 'IEnumerable`1', { kind: 'interface', generic: 1, interfaces: ['System.Collections.IEnumerable'], methods: { 'virtual GetEnumerator()': () => null } }),
		nt('System.Collections.Generic', 'IEnumerator`1', {
			kind: 'interface',
			generic: 1,
			interfaces: ['System.Collections.IEnumerator', 'System.IDisposable'],
			methods: { 'virtual get_Current()': () => null },
		}),
		nt('System.Collections.Generic', 'ICollection`1', { kind: 'interface', generic: 1, interfaces: [IEnumT] }),
		nt('System.Collections.Generic', 'IList`1', { kind: 'interface', generic: 1, interfaces: ['System.Collections.Generic.ICollection`1<!0>'] }),
		nt('System.Collections.Generic', 'IReadOnlyCollection`1', { kind: 'interface', generic: 1, interfaces: [IEnumT] }),
		nt('System.Collections.Generic', 'IReadOnlyList`1', { kind: 'interface', generic: 1, interfaces: ['System.Collections.Generic.IReadOnlyCollection`1<!0>'] }),
		nt('System.Collections.Generic', 'IDictionary`2', { kind: 'interface', generic: 2, interfaces: ['System.Collections.Generic.ICollection`1<System.Collections.Generic.KeyValuePair`2<!0,!1>>'] }),
		nt('System.Collections.Generic', 'IReadOnlyDictionary`2', { kind: 'interface', generic: 2 }),
		nt('System.Collections.Generic', 'ISet`1', { kind: 'interface', generic: 1, interfaces: ['System.Collections.Generic.ICollection`1<!0>'] }),
		nt('System.Collections.Generic', 'IComparer`1', { kind: 'interface', generic: 1 }),
		nt('System.Collections.Generic', 'IEqualityComparer`1', { kind: 'interface', generic: 1 }),
		nt('System.Linq', 'IOrderedEnumerable`1', { kind: 'interface', generic: 1, interfaces: [IEnumT] }),
		nt('System.Linq', 'IGrouping`2', { kind: 'interface', generic: 2, interfaces: ['System.Collections.Generic.IEnumerable`1<!1>'] }),
		nt('System.Collections.Generic', 'List`1', {
			generic: 1,
			interfaces: ['System.Collections.Generic.IList`1<!0>', 'System.Collections.Generic.IReadOnlyList`1<!0>', 'System.Collections.IList'],
			methods: listOps(true),
		}),
		enumeratorType('System.Collections.Generic', 'List`1+Enumerator', 1, true),
		nt('System.Collections.ObjectModel', 'Collection`1', { generic: 1, base: 'System.Collections.Generic.List`1<!0>', interfaces: ['System.Collections.Generic.IList`1<!0>'] }),
		nt('System.Collections.ObjectModel', 'ReadOnlyCollection`1', { generic: 1, base: 'System.Collections.Generic.List`1<!0>', interfaces: ['System.Collections.Generic.IList`1<!0>'] }),
		nt('System.Collections.Generic', 'Dictionary`2', {
			generic: 2,
			interfaces: ['System.Collections.Generic.IDictionary`2<!0,!1>', 'System.Collections.IDictionary', 'System.Collections.Generic.IEnumerable`1<System.Collections.Generic.KeyValuePair`2<!0,!1>>'],
			methods: dictOps(true),
		}),
		enumeratorType('System.Collections.Generic', 'Dictionary`2+Enumerator', 2, true, 'System.Collections.Generic.IEnumerator`1<System.Collections.Generic.KeyValuePair`2<!0,!1>>'),
		nt('System.Collections.Generic', 'Dictionary`2+KeyCollection', { generic: 2, interfaces: ['System.Collections.Generic.ICollection`1<!0>'], methods: kvCollectionMethods('keys') }),
		nt('System.Collections.Generic', 'Dictionary`2+ValueCollection', { generic: 2, interfaces: ['System.Collections.Generic.ICollection`1<!1>'], methods: kvCollectionMethods('values') }),
		nt('System.Collections.Generic', 'SortedDictionary`2', { generic: 2, base: 'System.Collections.Generic.Dictionary`2<!0,!1>' }),
		nt('System.Collections.Generic', 'KeyValuePair`2', {
			kind: 'valuetype',
			generic: 2,
			fields: [
				['key', '!0'],
				['value', '!1'],
			],
			methods: {
				'.ctor(!0,!1)': (_rt, a) => {
					const s = val(a[0]) as StructValue;
					s.f[0] = a[1];
					s.f[1] = a[2];
				},
				'get_Key()': (_rt, a) => (val(a[0]) as StructValue).f[0],
				'get_Value()': (_rt, a) => (val(a[0]) as StructValue).f[1],
				'virtual ToString()': async (rt, a) => {
					const s = val(a[0]) as StructValue;
					return `[${await rt.toStr(s.f[0], s.type.typeArgs[0])}, ${await rt.toStr(s.f[1], s.type.typeArgs[1])}]`;
				},
			},
		}),
		nt('System.Collections.Generic', 'HashSet`1', { generic: 1, interfaces: ['System.Collections.Generic.ISet`1<!0>'], methods: hashSetOps }),
		enumeratorType('System.Collections.Generic', 'HashSet`1+Enumerator', 1, true),
		nt('System.Collections.Generic', 'Queue`1', { generic: 1, interfaces: [IEnumT, 'System.Collections.ICollection'], methods: queueOps(true, false) }),
		enumeratorType('System.Collections.Generic', 'Queue`1+Enumerator', 1, true),
		nt('System.Collections.Generic', 'Stack`1', { generic: 1, interfaces: [IEnumT, 'System.Collections.ICollection'], methods: queueOps(true, true) }),
		enumeratorType('System.Collections.Generic', 'Stack`1+Enumerator', 1, true),
		nt('System.Collections.Generic', 'LinkedList`1', { generic: 1, base: 'System.Collections.Generic.List`1<!0>', lenient: true }),
		nt('System.Collections', 'ArrayList', { interfaces: ['System.Collections.IList', 'System.ICloneable'], methods: listOps(false) }),
		nt('System.Collections', 'Queue', { interfaces: ['System.Collections.ICollection'], methods: queueOps(false, false) }),
		nt('System.Collections', 'Stack', { interfaces: ['System.Collections.ICollection'], methods: queueOps(false, true) }),
		nt('System.Collections', 'Hashtable', { interfaces: ['System.Collections.IDictionary', 'System.ICloneable'], methods: dictOps(false) }),
		enumeratorType('System.Collections', 'HashtableEnumerator', 0, false, 'System.Collections.IDictionaryEnumerator'),
		nt('System.Collections', 'DictionaryEntry', {
			kind: 'valuetype',
			fields: [
				['_key', 'object'],
				['_value', 'object'],
			],
			methods: {
				'.ctor(object,object)': (_rt, a) => {
					const s = val(a[0]) as StructValue;
					s.f[0] = a[1];
					s.f[1] = a[2];
				},
				'get_Key()': (_rt, a) => (val(a[0]) as StructValue).f[0],
				'get_Value()': (_rt, a) => (val(a[0]) as StructValue).f[1],
			},
		}),
		nt('System.Collections.Generic', 'Comparer`1', {
			generic: 1,
			interfaces: ['System.Collections.Generic.IComparer`1<!0>', 'System.Collections.IComparer'],
			methods: {
				...comparerMethods,
				'.ctor()': () => undefined,
				'static get_Default()': (rt, _a, m) => comparerObject(rt, 'System.Collections.Generic.Comparer`1', m.declType.typeArgs, null),
			},
		}),
		nt('System.Collections.Generic', 'EqualityComparer`1', {
			generic: 1,
			interfaces: ['System.Collections.Generic.IEqualityComparer`1<!0>', 'System.Collections.IEqualityComparer'],
			methods: {
				...comparerMethods,
				'.ctor()': () => undefined,
				'static get_Default()': (rt, _a, m) => comparerObject(rt, 'System.Collections.Generic.EqualityComparer`1', m.declType.typeArgs, null),
			},
		}),
		nt('System', 'StringComparer', {
			interfaces: ['System.Collections.Generic.IComparer`1<string>', 'System.Collections.Generic.IEqualityComparer`1<string>', 'System.Collections.IComparer', 'System.Collections.IEqualityComparer'],
			methods: {
				...comparerMethods,
				'virtual Compare(string,string)': (_rt, a) => stringCompare(a[1], a[2], a[0].h.stringMode),
				'virtual Equals(string,string)': (_rt, a) => bool(stringCompare(a[1], a[2], a[0].h.stringMode) === 0),
				'static get_Ordinal()': (rt) => comparerObject(rt, 'System.StringComparer', [], { stringMode: 4 }),
				'static get_OrdinalIgnoreCase()': (rt) => comparerObject(rt, 'System.StringComparer', [], { stringMode: 5 }),
				'static get_CurrentCulture()': (rt) => comparerObject(rt, 'System.StringComparer', [], { stringMode: 0 }),
				'static get_CurrentCultureIgnoreCase()': (rt) => comparerObject(rt, 'System.StringComparer', [], { stringMode: 1 }),
				'static get_InvariantCulture()': (rt) => comparerObject(rt, 'System.StringComparer', [], { stringMode: 2 }),
				'static get_InvariantCultureIgnoreCase()': (rt) => comparerObject(rt, 'System.StringComparer', [], { stringMode: 3 }),
			},
		}),
		nt('System.Linq', 'Enumerable', { methods: linq() }),
		nt('System.Linq', 'Enumerable+Buffer`1', {
			generic: 1,
			base: 'System.Collections.Generic.List`1<!0>',
			interfaces: ['System.Linq.IOrderedEnumerable`1<!0>'],
		}),
		nt('System.Linq', 'Grouping`2', {
			generic: 2,
			base: 'System.Collections.Generic.List`1<!1>',
			interfaces: ['System.Linq.IGrouping`2<!0,!1>'],
			methods: { 'get_Key()': (_rt, a) => a[0].h.key },
		}),
	];
}

export { dict, list, mapSet, mapFind, makeEnumerator };
