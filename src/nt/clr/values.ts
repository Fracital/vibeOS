// Managed value representations for the vibeOS CLR interpreter.
//
// Stack and storage encoding (32-bit process):
//   int8..int32, uint8..uint32, bool, char, native int, unmanaged pointers: JS number holding
//     the signed 32-bit pattern (uint32 stays signed on the stack, unsigned ops reinterpret it)
//   int64 / uint64: bigint holding the signed 64-bit pattern
//   float32 / float64: JS number (float32 values are rounded with Math.fround on store)
//   System.String: JS string
//   other reference types: ManagedObject, ManagedArray, Boxed, or null
//   value types (non-primitive): StructValue, copied on every store
//   managed pointers (&): Ref

import type { RuntimeMethod, RuntimeType } from './types';

export class ManagedObject {
	type: RuntimeType;
	f: any[];
	// host state for BCL types implemented in TypeScript
	h: any;

	constructor(type: RuntimeType, f: any[]) {
		this.type = type;
		this.f = f;
		this.h = null;
	}
}

export class StructValue {
	type: RuntimeType;
	f: any[];
	h: any;

	constructor(type: RuntimeType, f: any[], h: any = null) {
		this.type = type;
		this.f = f;
		this.h = h;
	}

	clone(): StructValue {
		const f = this.f.slice();
		for (let i = 0; i < f.length; i++) {
			const v = f[i];
			if (v instanceof StructValue) f[i] = v.clone();
		}
		return new StructValue(this.type, f, this.h && typeof this.h === 'object' && this.h.cloneHost ? this.h.cloneHost() : this.h);
	}
}

export class Boxed {
	type: RuntimeType;
	v: any;

	constructor(type: RuntimeType, v: any) {
		this.type = type;
		this.v = v;
	}
}

export type ArrayStore = any[] | Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Float32Array | Float64Array | BigInt64Array;

export class ManagedArray {
	type: RuntimeType;
	elem: RuntimeType;
	data: ArrayStore;
	rank: number;
	lengths: number[];
	lowerBounds: number[];

	constructor(type: RuntimeType, elem: RuntimeType, data: ArrayStore, rank = 1, lengths?: number[], lowerBounds?: number[]) {
		this.type = type;
		this.elem = elem;
		this.data = data;
		this.rank = rank;
		this.lengths = lengths ?? [data.length];
		this.lowerBounds = lowerBounds ?? new Array(rank).fill(0);
	}

	get length(): number {
		return this.data.length;
	}
}

// managed pointer
export abstract class Ref {
	abstract get(): any;
	abstract set(v: any): void;
}

export class SlotRef extends Ref {
	a: any[] | ArrayStore;
	i: number;

	constructor(a: any[] | ArrayStore, i: number) {
		super();
		this.a = a;
		this.i = i;
	}

	get(): any {
		return this.a[this.i];
	}

	set(v: any): void {
		(this.a as any[])[this.i] = v;
	}
}

export class BoxRef extends Ref {
	b: { v: any };

	constructor(b: { v: any }) {
		super();
		this.b = b;
	}

	get(): any {
		return this.b.v;
	}

	set(v: any): void {
		this.b.v = v;
	}
}

// pointer into guest memory produced by unsafe code or Marshal helpers
export class FnPtr {
	m: RuntimeMethod;

	constructor(m: RuntimeMethod) {
		this.m = m;
	}
}

export interface DelegateState {
	target: any;
	method: RuntimeMethod;
	list: Array<{ target: any; method: RuntimeMethod }> | null;
}

export class ManagedException extends Error {
	obj: ManagedObject;

	constructor(obj: ManagedObject, message: string) {
		super(message);
		this.obj = obj;
	}
}

// returned by a native method that cannot finish yet (waiting for a window message,
// console input, a sleeping thread or a lock); the call is re-issued later
export const PENDING = Symbol('clr.pending');

export function isRef(v: any): v is Ref {
	return v instanceof Ref;
}
