// Turns a method's CIL into an array of typed instructions for the interpreter.
// A single forward pass infers the evaluation stack kinds at every instruction
// (ECMA-335 III.1.7.5 guarantees this works), which picks int32, int64 or float
// variants of arithmetic, comparisons and conversions up front and resolves every
// token in the closed generic context of the method.

import { EH_CLAUSE, TABLE, readLocalsSig, readMethodSig, tokenRid, tokenTable } from './metadata';
import type { MethodSig } from './metadata';
import { decodeIl } from './opcodes';
import type { DecodedInstr } from './opcodes';
import type { ClrRuntime, GenericContext } from './runtime';
import type { RuntimeField, RuntimeMethod, RuntimeType } from './types';
import { StructValue } from './values';

// stack kinds
export const K_I4 = 1;
export const K_I8 = 2;
export const K_F = 3;
export const K_O = 4;
export const K_REF = 5;
export const K_VT = 6;

// store coercions
export const C_NONE = 0;
export const C_I1 = 1;
export const C_U1 = 2;
export const C_I2 = 3;
export const C_U2 = 4;
export const C_I4 = 5;
export const C_R4 = 6;
export const C_VT = 7;

export const O = {
	NOP: 0,
	LDARG: 1,
	LDARGA: 2,
	STARG: 3,
	LDLOC: 4,
	LDLOCA: 5,
	STLOC: 6,
	LDNULL: 7,
	LDC: 8,
	DUP: 9,
	POP: 10,
	CALL: 11,
	CALLVIRT: 12,
	NEWOBJ: 13,
	RET: 14,
	BR: 15,
	BRFALSE: 16,
	BRTRUE: 17,
	BCMP: 18,
	SWITCH: 19,
	LDIND: 20,
	STIND: 21,
	BIN: 22,
	UN: 23,
	CONV: 24,
	CMP: 25,
	LDSTR: 26,
	LDFLD: 27,
	LDFLDA: 28,
	STFLD: 29,
	LDSFLD: 30,
	LDSFLDA: 31,
	STSFLD: 32,
	BOX: 33,
	UNBOX: 34,
	UNBOX_ANY: 35,
	CASTCLASS: 36,
	ISINST: 37,
	NEWARR: 38,
	LDLEN: 39,
	LDELEM: 40,
	LDELEMA: 41,
	STELEM: 42,
	THROW: 43,
	RETHROW: 44,
	LEAVE: 45,
	ENDFINALLY: 46,
	ENDFILTER: 47,
	LDTOKEN: 48,
	LDFTN: 49,
	LDVIRTFTN: 50,
	INITOBJ: 51,
	LDOBJ: 52,
	STOBJ: 53,
	CPOBJ: 54,
	SIZEOF: 55,
	CKFINITE: 56,
	ERROR: 57,
	CALLI: 58,
	LOCALLOC: 59,
} as const;

// binary operators
export const B = {
	ADD: 0, SUB: 1, MUL: 2, DIV: 3, DIV_UN: 4, REM: 5, REM_UN: 6, AND: 7, OR: 8, XOR: 9, SHL: 10, SHR: 11, SHR_UN: 12,
	ADD_OVF: 13, ADD_OVF_UN: 14, MUL_OVF: 15, MUL_OVF_UN: 16, SUB_OVF: 17, SUB_OVF_UN: 18,
} as const;

// comparisons (branches and cXX)
export const CMPK = { EQ: 0, GE: 1, GT: 2, LE: 3, LT: 4, NE_UN: 5, GE_UN: 6, GT_UN: 7, LE_UN: 8, LT_UN: 9 } as const;

// conversion targets
export const CV = { I1: 0, U1: 1, I2: 2, U2: 3, I4: 4, U4: 5, I8: 6, U8: 7, R4: 8, R8: 9, I: 10, U: 11, R_UN: 12 } as const;

export interface Instr {
	op: number;
	a: any;
	b: any;
	c: any;
	// call pushes a return value
	r: boolean;
	il: number;
}

export interface CClause {
	kind: number;
	tryStart: number;
	tryEnd: number;
	hStart: number;
	hEnd: number;
	filterStart: number;
	catchType: RuntimeType | null;
	idx: number;
}

export interface CompiledBody {
	ins: Instr[];
	clauses: CClause[];
	localTypes: RuntimeType[];
	localTemplate: any[];
	structLocals: number[];
	argCoerce: number[];
	hasClauses: boolean;
}

export function kindOf(t: RuntimeType): number {
	const p = t.prim ?? (t.kind === 'enum' ? (t.enumUnderlying?.prim ?? 'i4') : null);
	if (p) {
		if (p === 'i8' || p === 'u8') return K_I8;
		if (p === 'r4' || p === 'r8') return K_F;
		return K_I4;
	}
	if (t.kind === 'byref') return K_REF;
	if (t.kind === 'ptr') return K_I4;
	if (t.kind === 'valuetype') return K_VT;
	return K_O;
}

export function coerceCode(t: RuntimeType): number {
	const p = t.prim ?? (t.kind === 'enum' ? (t.enumUnderlying?.prim ?? 'i4') : null);
	switch (p) {
		case 'i1':
			return C_I1;
		case 'u1':
		case 'bool':
			return C_U1;
		case 'i2':
			return C_I2;
		case 'u2':
		case 'char':
			return C_U2;
		case 'i4':
		case 'u4':
		case 'i':
		case 'u':
			return C_I4;
		case 'r4':
			return C_R4;
	}
	if (t.kind === 'valuetype') return C_VT;
	return C_NONE;
}

export function coerce(c: number, v: any): any {
	switch (c) {
		case C_NONE:
			return v;
		case C_I1:
			return typeof v === 'number' ? (v << 24) >> 24 : v;
		case C_U1:
			return typeof v === 'number' ? v & 0xff : v;
		case C_I2:
			return typeof v === 'number' ? (v << 16) >> 16 : v;
		case C_U2:
			return typeof v === 'number' ? v & 0xffff : v;
		case C_I4:
			return typeof v === 'number' ? v | 0 : v;
		case C_R4:
			return typeof v === 'number' ? Math.fround(v) : v;
		case C_VT:
			return v instanceof StructValue ? v.clone() : v;
	}
	return v;
}

function combine(a: number, b: number): number {
	if (a === K_F || b === K_F) return K_F;
	if (a === K_I8 || b === K_I8) return K_I8;
	if (a === K_REF || b === K_REF) return K_REF;
	if (a === K_O || b === K_O) return K_O;
	return K_I4;
}

const BRANCH_CMP: Record<string, number> = {
	beq: CMPK.EQ, bge: CMPK.GE, bgt: CMPK.GT, ble: CMPK.LE, blt: CMPK.LT,
	'bne.un': CMPK.NE_UN, 'bge.un': CMPK.GE_UN, 'bgt.un': CMPK.GT_UN, 'ble.un': CMPK.LE_UN, 'blt.un': CMPK.LT_UN,
};

const BIN_OPS: Record<string, number> = {
	add: B.ADD, sub: B.SUB, mul: B.MUL, div: B.DIV, 'div.un': B.DIV_UN, rem: B.REM, 'rem.un': B.REM_UN,
	and: B.AND, or: B.OR, xor: B.XOR, shl: B.SHL, shr: B.SHR, 'shr.un': B.SHR_UN,
	'add.ovf': B.ADD_OVF, 'add.ovf.un': B.ADD_OVF_UN, 'mul.ovf': B.MUL_OVF, 'mul.ovf.un': B.MUL_OVF_UN,
	'sub.ovf': B.SUB_OVF, 'sub.ovf.un': B.SUB_OVF_UN,
};

const CONV_OPS: Record<string, [number, number]> = {
	// name: [target, flags (1 = overflow check, 2 = source unsigned)]
	'conv.i1': [CV.I1, 0], 'conv.u1': [CV.U1, 0], 'conv.i2': [CV.I2, 0], 'conv.u2': [CV.U2, 0],
	'conv.i4': [CV.I4, 0], 'conv.u4': [CV.U4, 0], 'conv.i8': [CV.I8, 0], 'conv.u8': [CV.U8, 0],
	'conv.r4': [CV.R4, 0], 'conv.r8': [CV.R8, 0], 'conv.i': [CV.I, 0], 'conv.u': [CV.U, 0], 'conv.r.un': [CV.R_UN, 2],
	'conv.ovf.i1': [CV.I1, 1], 'conv.ovf.u1': [CV.U1, 1], 'conv.ovf.i2': [CV.I2, 1], 'conv.ovf.u2': [CV.U2, 1],
	'conv.ovf.i4': [CV.I4, 1], 'conv.ovf.u4': [CV.U4, 1], 'conv.ovf.i8': [CV.I8, 1], 'conv.ovf.u8': [CV.U8, 1],
	'conv.ovf.i': [CV.I, 1], 'conv.ovf.u': [CV.U, 1],
	'conv.ovf.i1.un': [CV.I1, 3], 'conv.ovf.u1.un': [CV.U1, 3], 'conv.ovf.i2.un': [CV.I2, 3], 'conv.ovf.u2.un': [CV.U2, 3],
	'conv.ovf.i4.un': [CV.I4, 3], 'conv.ovf.u4.un': [CV.U4, 3], 'conv.ovf.i8.un': [CV.I8, 3], 'conv.ovf.u8.un': [CV.U8, 3],
	'conv.ovf.i.un': [CV.I, 3], 'conv.ovf.u.un': [CV.U, 3],
};

function convKind(target: number): number {
	if (target === CV.I8 || target === CV.U8) return K_I8;
	if (target === CV.R4 || target === CV.R8 || target === CV.R_UN) return K_F;
	return K_I4;
}

const LDIND: Record<string, [string, number]> = {
	'ldind.i1': ['i1', K_I4], 'ldind.u1': ['u1', K_I4], 'ldind.i2': ['i2', K_I4], 'ldind.u2': ['u2', K_I4],
	'ldind.i4': ['i4', K_I4], 'ldind.u4': ['u4', K_I4], 'ldind.i8': ['i8', K_I8], 'ldind.i': ['i', K_I4],
	'ldind.r4': ['r4', K_F], 'ldind.r8': ['r8', K_F], 'ldind.ref': ['ref', K_O],
};

const STIND: Record<string, string> = {
	'stind.ref': 'ref', 'stind.i1': 'i1', 'stind.i2': 'i2', 'stind.i4': 'i4', 'stind.i8': 'i8',
	'stind.r4': 'r4', 'stind.r8': 'r8', 'stind.i': 'i',
};

const LDELEM: Record<string, number> = {
	'ldelem.i1': K_I4, 'ldelem.u1': K_I4, 'ldelem.i2': K_I4, 'ldelem.u2': K_I4, 'ldelem.i4': K_I4, 'ldelem.u4': K_I4,
	'ldelem.i8': K_I8, 'ldelem.i': K_I4, 'ldelem.r4': K_F, 'ldelem.r8': K_F, 'ldelem.ref': K_O,
};

const STELEM: Record<string, number> = {
	'stelem.i': C_I4, 'stelem.i1': C_I1, 'stelem.i2': C_I2, 'stelem.i4': C_I4, 'stelem.i8': C_NONE,
	'stelem.r4': C_R4, 'stelem.r8': C_NONE, 'stelem.ref': C_NONE,
};

export class CompileError extends Error {}

function tokenMethodSig(rt: ClrRuntime, m: RuntimeMethod, tok: number): MethodSig | null {
	const md = m.declType.assembly!.md!;
	const table = tokenTable(tok);
	const rid = tokenRid(tok);
	try {
		if (table === TABLE.MethodDef) return readMethodSig(md.blob(md.row(TABLE.MethodDef, rid).signature));
		if (table === TABLE.MemberRef) return readMethodSig(md.blob(md.row(TABLE.MemberRef, rid).signature));
		if (table === TABLE.MethodSpec) return tokenMethodSig(rt, m, md.row(TABLE.MethodSpec, rid).method);
		if (table === TABLE.StandAloneSig) return readMethodSig(md.blob(md.row(TABLE.StandAloneSig, rid).signature));
	} catch {
		return null;
	}
	return null;
}

export function compileMethod(rt: ClrRuntime, m: RuntimeMethod): CompiledBody {
	const asm = m.declType.assembly;
	if (!asm || !asm.md) throw new CompileError(`${m.fullName} has no IL body`);
	const md = asm.md;
	const row = md.row(TABLE.MethodDef, m.rid);
	if (row.rva === 0) throw new CompileError(`${m.fullName} has no IL body`);
	const body = md.methodBody(row.rva);
	const ctx: GenericContext = { typeArgs: m.declType.typeArgs, methodArgs: m.methodArgs };
	const decoded = decodeIl(body.code);
	const indexOf = new Map<number, number>();
	decoded.forEach((d, i) => indexOf.set(d.offset, i));
	indexOf.set(body.code.length, decoded.length);
	const idx = (off: number): number => {
		const i = indexOf.get(off);
		if (i === undefined) throw new CompileError(`branch into the middle of an instruction at IL_${off.toString(16)} in ${m.fullName}`);
		return i;
	};

	const localTypes = body.localVarSigTok
		? readLocalsSig(md.blob(md.row(TABLE.StandAloneSig, tokenRid(body.localVarSigTok)).signature)).map((s) => rt.resolveSig(s, asm, ctx))
		: [];
	const argTypes: RuntimeType[] = [];
	if (m.hasThis) argTypes.push(m.declType.isValueType ? rt.byRefOf(m.declType) : m.declType);
	argTypes.push(...m.paramTypes);

	const clauses: CClause[] = body.clauses.map((c, i) => {
		let catchType: RuntimeType | null = null;
		if (c.flags === EH_CLAUSE.EXCEPTION && c.classToken) {
			try {
				catchType = rt.resolveTypeToken(asm, c.classToken, ctx);
			} catch {
				catchType = rt.type('System.Exception');
			}
		}
		return {
			kind: c.flags & 7,
			tryStart: idx(c.tryOffset),
			tryEnd: idx(c.tryOffset + c.tryLength),
			hStart: idx(c.handlerOffset),
			hEnd: idx(c.handlerOffset + c.handlerLength),
			filterStart: c.flags === EH_CLAUSE.FILTER ? idx(c.filterOffset) : -1,
			catchType,
			idx: i,
		};
	});

	const entryStacks = new Map<number, number[]>();
	for (const c of clauses) {
		entryStacks.set(c.hStart, c.kind === EH_CLAUSE.EXCEPTION || c.kind === EH_CLAUSE.FILTER ? [K_O] : []);
		if (c.filterStart >= 0) entryStacks.set(c.filterStart, [K_O]);
		if (!entryStacks.has(c.tryStart)) entryStacks.set(c.tryStart, []);
	}

	const ins: Instr[] = new Array(decoded.length);
	let stack: number[] | null = [];
	let constrained: RuntimeType | null = null;

	const record = (target: number, st: number[]) => {
		if (!entryStacks.has(target)) entryStacks.set(target, st.slice());
	};

	for (let i = 0; i < decoded.length; i++) {
		const d = decoded[i];
		const st: number[] = stack ?? entryStacks.get(i)?.slice() ?? [];
		if (entryStacks.has(i) && stack === null) {
			// fall-in after an unconditional transfer: the recorded state wins
		}
		stack = st;
		const out: Instr = { op: O.NOP, a: null, b: null, c: null, r: false, il: d.offset };
		ins[i] = out;
		try {
			compileOne(rt, m, asm, ctx, d, i, out, st, argTypes, localTypes, clauses, idx, record);
		} catch (e) {
			// unresolvable tokens become runtime errors so unreached code never blocks a method
			const sig = d.info.operand === 'tok' ? tokenMethodSig(rt, m, d.operand as number) : null;
			out.op = O.ERROR;
			out.a = e;
			fixupErrorStack(d, sig, st);
		}
		if (d.info.name === 'constrained.') {
			try {
				constrained = rt.resolveTypeToken(asm, d.operand as number, ctx);
			} catch {
				constrained = null;
			}
		} else if (d.info.name !== 'volatile.' && d.info.name !== 'unaligned.' && d.info.name !== 'tail.' && d.info.name !== 'readonly.' && d.info.name !== 'no.') {
			if (out.op === O.CALLVIRT && constrained) out.c = constrained;
			constrained = null;
		}
		const name = d.info.name;
		if (
			name === 'br' || name === 'br.s' || name === 'ret' || name === 'throw' || name === 'rethrow' ||
			name === 'leave' || name === 'leave.s' || name === 'endfinally' || name === 'endfilter' || name === 'jmp'
		) {
			stack = null;
		}
	}

	const localTemplate = localTypes.map((t) => (t.kind === 'valuetype' && !t.prim ? null : rt.defaultValue(t)));
	const structLocals: number[] = [];
	localTypes.forEach((t, i) => {
		if (t.kind === 'valuetype' && !t.prim) structLocals.push(i);
	});
	return {
		ins,
		clauses,
		localTypes,
		localTemplate,
		structLocals,
		argCoerce: argTypes.map(coerceCode),
		hasClauses: clauses.length > 0,
	};
}

function fixupErrorStack(d: DecodedInstr, sig: MethodSig | null, st: number[]): void {
	const name = d.info.name;
	if (sig && (name === 'call' || name === 'callvirt' || name === 'newobj')) {
		const pop = sig.params.length + (sig.hasThis && name !== 'newobj' ? 1 : 0);
		st.length = Math.max(0, st.length - pop);
		if (name === 'newobj' || !(sig.ret.k === 'prim' && sig.ret.et === 1)) st.push(K_O);
		return;
	}
	const pops: Record<string, number> = {
		ldfld: 1, ldflda: 1, stfld: 2, stsfld: 1, box: 1, unbox: 1, 'unbox.any': 1, castclass: 1, isinst: 1,
		newarr: 1, ldelema: 2, ldelem: 2, stelem: 3, initobj: 1, ldobj: 1, stobj: 2, cpobj: 2, ldvirtftn: 1, mkrefany: 1, refanyval: 1,
	};
	const pushes: Record<string, number> = {
		ldfld: 1, ldflda: 1, ldsfld: 1, ldsflda: 1, box: 1, unbox: 1, 'unbox.any': 1, castclass: 1, isinst: 1,
		newarr: 1, ldelema: 1, ldelem: 1, ldtoken: 1, ldftn: 1, ldvirtftn: 1, ldobj: 1, sizeof: 1, ldstr: 1, mkrefany: 1, refanyval: 1,
	};
	st.length = Math.max(0, st.length - (pops[name] ?? 0));
	for (let k = 0; k < (pushes[name] ?? 0); k++) st.push(K_O);
}

function compileOne(
	rt: ClrRuntime,
	m: RuntimeMethod,
	asm: NonNullable<RuntimeMethod['declType']['assembly']>,
	ctx: GenericContext,
	d: DecodedInstr,
	i: number,
	out: Instr,
	st: number[],
	argTypes: RuntimeType[],
	localTypes: RuntimeType[],
	clauses: CClause[],
	idx: (off: number) => number,
	record: (target: number, st: number[]) => void,
): void {
	const name = d.info.name;
	const pop = (): number => st.pop() ?? K_O;
	const push = (k: number) => st.push(k);
	const operand = d.operand;

	const argOp = (n: number, op: number) => {
		const t = argTypes[n];
		if (!t) throw new CompileError(`argument ${n} out of range in ${m.fullName}`);
		out.op = op;
		out.a = n;
		if (op === O.LDARG) push(kindOf(t));
		else if (op === O.LDARGA) push(K_REF);
		else {
			pop();
			out.b = coerceCode(t);
		}
	};
	const locOp = (n: number, op: number) => {
		const t = localTypes[n];
		if (!t) throw new CompileError(`local ${n} out of range in ${m.fullName}`);
		out.op = op;
		out.a = n;
		if (op === O.LDLOC) push(kindOf(t));
		else if (op === O.LDLOCA) push(K_REF);
		else {
			pop();
			out.b = coerceCode(t);
		}
	};

	const shortForm = /^(ldarg|ldarga|starg|ldloc|ldloca|stloc)\.(\d|s)$/.exec(name);
	if (shortForm || /^(ldarg|ldarga|starg|ldloc|ldloca|stloc)$/.test(name)) {
		const base = shortForm ? shortForm[1] : name;
		const n = shortForm && shortForm[2] !== 's' ? Number(shortForm[2]) : (operand as number);
		switch (base) {
			case 'ldarg':
				return argOp(n, O.LDARG);
			case 'ldarga':
				return argOp(n, O.LDARGA);
			case 'starg':
				return argOp(n, O.STARG);
			case 'ldloc':
				return locOp(n, O.LDLOC);
			case 'ldloca':
				return locOp(n, O.LDLOCA);
			case 'stloc':
				return locOp(n, O.STLOC);
		}
	}
	if (name.startsWith('ldc.i4')) {
		out.op = O.LDC;
		if (name === 'ldc.i4.m1') out.a = -1;
		else if (name === 'ldc.i4' || name === 'ldc.i4.s') out.a = operand as number;
		else out.a = Number(name.slice(7));
		push(K_I4);
		return;
	}
	if (name in BRANCH_CMP || name.slice(0, -2) in BRANCH_CMP) {
		const key = name.endsWith('.s') ? name.slice(0, -2) : name;
		const b = pop();
		const a = pop();
		out.op = O.BCMP;
		out.a = idx(operand as number);
		out.b = BRANCH_CMP[key];
		out.c = combine(a, b);
		record(out.a, st);
		return;
	}
	if (name in BIN_OPS) {
		const b = pop();
		const a = pop();
		const op = BIN_OPS[name];
		out.op = O.BIN;
		out.a = op;
		out.b = op === B.SHL || op === B.SHR || op === B.SHR_UN ? a : combine(a, b);
		push(out.b === K_O ? K_I4 : out.b);
		return;
	}
	if (name in CONV_OPS) {
		const [target, flags] = CONV_OPS[name];
		const src = pop();
		out.op = O.CONV;
		out.a = target;
		out.b = src;
		out.c = flags;
		push(src === K_REF && (target === CV.I || target === CV.U) ? K_REF : convKind(target));
		return;
	}
	if (name in LDIND) {
		pop();
		out.op = O.LDIND;
		out.a = LDIND[name][0];
		push(LDIND[name][1]);
		return;
	}
	if (name in STIND) {
		pop();
		pop();
		out.op = O.STIND;
		out.a = STIND[name];
		return;
	}
	if (name in LDELEM) {
		pop();
		pop();
		out.op = O.LDELEM;
		out.a = name;
		push(LDELEM[name]);
		return;
	}
	if (name in STELEM) {
		pop();
		pop();
		pop();
		out.op = O.STELEM;
		out.a = STELEM[name];
		return;
	}
	switch (name) {
		case 'nop':
		case 'break':
		case 'volatile.':
		case 'unaligned.':
		case 'tail.':
		case 'readonly.':
		case 'no.':
		case 'constrained.':
			return;
		case 'ldnull':
			out.op = O.LDNULL;
			push(K_O);
			return;
		case 'ldc.i8':
			out.op = O.LDC;
			out.a = operand as bigint;
			push(K_I8);
			return;
		case 'ldc.r4':
		case 'ldc.r8':
			out.op = O.LDC;
			out.a = operand as number;
			push(K_F);
			return;
		case 'dup': {
			const k = pop();
			push(k);
			push(k);
			out.op = O.DUP;
			return;
		}
		case 'pop':
			pop();
			out.op = O.POP;
			return;
		case 'call':
		case 'callvirt':
		case 'newobj': {
			const target = rt.resolveMethodToken(asm, operand as number, ctx);
			const isNew = name === 'newobj';
			const sig = tokenMethodSig(rt, m, operand as number);
			const nParams = sig ? sig.params.length : target.paramCount;
			const hasThis = sig ? sig.hasThis : target.hasThis;
			const nargs = nParams + (hasThis && !isNew ? 1 : 0);
			for (let k = 0; k < nargs; k++) pop();
			out.op = isNew ? O.NEWOBJ : name === 'call' ? O.CALL : O.CALLVIRT;
			out.a = target;
			out.b = nargs;
			if (isNew) {
				push(kindOf(target.declType));
				return;
			}
			const ret = sig ? rt.resolveSig(sig.ret, asm, ctx) : target.retType;
			out.c = null;
			out.r = ret.defName !== 'System.Void';
			if (out.r) push(kindOf(ret));
			return;
		}
		case 'calli': {
			const sig = tokenMethodSig(rt, m, operand as number);
			if (!sig) throw new CompileError('bad calli signature');
			pop();
			const nargs = sig.params.length + (sig.hasThis ? 1 : 0);
			for (let k = 0; k < nargs; k++) pop();
			out.op = O.CALLI;
			out.a = nargs;
			const ret = rt.resolveSig(sig.ret, asm, ctx);
			out.b = ret.defName !== 'System.Void';
			if (out.b) push(kindOf(ret));
			return;
		}
		case 'ret': {
			const rt0 = m.retType;
			out.op = O.RET;
			out.a = rt0.defName !== 'System.Void';
			if (out.a) {
				pop();
				out.b = coerceCode(rt0);
			}
			return;
		}
		case 'br':
		case 'br.s':
			out.op = O.BR;
			out.a = idx(operand as number);
			record(out.a, st);
			return;
		case 'brfalse':
		case 'brfalse.s':
		case 'brtrue':
		case 'brtrue.s':
			pop();
			out.op = name.startsWith('brfalse') ? O.BRFALSE : O.BRTRUE;
			out.a = idx(operand as number);
			record(out.a, st);
			return;
		case 'switch':
			pop();
			out.op = O.SWITCH;
			out.a = (operand as number[]).map(idx);
			for (const t of out.a) record(t, st);
			return;
		case 'neg':
		case 'not': {
			const k = pop();
			out.op = O.UN;
			out.a = name === 'neg' ? 0 : 1;
			out.b = k;
			push(k);
			return;
		}
		case 'ceq':
		case 'cgt':
		case 'cgt.un':
		case 'clt':
		case 'clt.un': {
			const b = pop();
			const a = pop();
			out.op = O.CMP;
			out.a = { ceq: CMPK.EQ, cgt: CMPK.GT, 'cgt.un': CMPK.GT_UN, clt: CMPK.LT, 'clt.un': CMPK.LT_UN }[name];
			out.b = combine(a, b);
			push(K_I4);
			return;
		}
		case 'ldstr':
			out.op = O.LDSTR;
			out.a = asm.md!.userString((operand as number) & 0xffffff);
			push(K_O);
			return;
		case 'ldfld':
		case 'ldflda':
		case 'stfld':
		case 'ldsfld':
		case 'ldsflda':
		case 'stsfld': {
			const f: RuntimeField = rt.resolveFieldToken(asm, operand as number, ctx);
			out.a = f;
			const ft = f.type;
			if (name === 'ldfld') {
				pop();
				out.op = f.isStatic ? O.LDSFLD : O.LDFLD;
				if (f.isStatic) out.c = 1;
				push(kindOf(ft));
			} else if (name === 'ldflda') {
				pop();
				out.op = f.isStatic ? O.LDSFLDA : O.LDFLDA;
				if (f.isStatic) out.c = 1;
				push(K_REF);
			} else if (name === 'stfld') {
				pop();
				pop();
				out.op = f.isStatic ? O.STSFLD : O.STFLD;
				if (f.isStatic) out.c = 1;
				out.b = coerceCode(ft);
			} else if (name === 'ldsfld') {
				out.op = O.LDSFLD;
				push(kindOf(ft));
			} else if (name === 'ldsflda') {
				out.op = O.LDSFLDA;
				push(K_REF);
			} else {
				pop();
				out.op = O.STSFLD;
				out.b = coerceCode(ft);
			}
			return;
		}
		case 'box':
		case 'unbox':
		case 'unbox.any':
		case 'castclass':
		case 'isinst':
		case 'newarr':
		case 'initobj':
		case 'ldobj':
		case 'stobj':
		case 'cpobj':
		case 'sizeof':
		case 'ldelema':
		case 'ldelem':
		case 'stelem': {
			const t = rt.resolveTypeToken(asm, operand as number, ctx);
			out.a = t;
			switch (name) {
				case 'box':
					pop();
					out.op = O.BOX;
					push(K_O);
					return;
				case 'unbox':
					pop();
					out.op = O.UNBOX;
					push(K_REF);
					return;
				case 'unbox.any':
					pop();
					out.op = O.UNBOX_ANY;
					push(kindOf(t));
					return;
				case 'castclass':
					pop();
					out.op = O.CASTCLASS;
					push(K_O);
					return;
				case 'isinst':
					pop();
					out.op = O.ISINST;
					push(K_O);
					return;
				case 'newarr':
					pop();
					out.op = O.NEWARR;
					push(K_O);
					return;
				case 'initobj':
					pop();
					out.op = O.INITOBJ;
					return;
				case 'ldobj':
					pop();
					out.op = O.LDOBJ;
					push(kindOf(t));
					return;
				case 'stobj':
					pop();
					pop();
					out.op = O.STOBJ;
					out.b = coerceCode(t);
					return;
				case 'cpobj':
					pop();
					pop();
					out.op = O.CPOBJ;
					return;
				case 'sizeof':
					out.op = O.SIZEOF;
					out.a = sizeOfType(rt, t);
					push(K_I4);
					return;
				case 'ldelema':
					pop();
					pop();
					out.op = O.LDELEMA;
					push(K_REF);
					return;
				case 'ldelem':
					pop();
					pop();
					out.op = O.LDELEM;
					out.a = 'tok';
					push(kindOf(t));
					return;
				case 'stelem':
					pop();
					pop();
					pop();
					out.op = O.STELEM;
					out.a = coerceCode(t);
					return;
			}
			return;
		}
		case 'ldlen':
			pop();
			out.op = O.LDLEN;
			push(K_I4);
			return;
		case 'throw':
			pop();
			out.op = O.THROW;
			return;
		case 'rethrow': {
			out.op = O.RETHROW;
			let best: CClause | null = null;
			for (const c of clauses) {
				if ((c.kind === EH_CLAUSE.EXCEPTION || c.kind === EH_CLAUSE.FILTER) && i >= c.hStart && i < c.hEnd) {
					if (!best || c.hEnd - c.hStart < best.hEnd - best.hStart) best = c;
				}
			}
			out.a = best ? best.idx : -1;
			return;
		}
		case 'leave':
		case 'leave.s': {
			st.length = 0;
			const target = idx(operand as number);
			out.op = O.LEAVE;
			out.a = target;
			out.b = clauses.filter(
				(c) => c.kind === EH_CLAUSE.FINALLY && i >= c.tryStart && i < c.tryEnd && !(target >= c.tryStart && target < c.tryEnd),
			);
			record(target, []);
			return;
		}
		case 'endfinally':
			st.length = 0;
			out.op = O.ENDFINALLY;
			return;
		case 'endfilter':
			pop();
			out.op = O.ENDFILTER;
			return;
		case 'ldtoken': {
			const tok = operand as number;
			const table = tokenTable(tok);
			out.op = O.LDTOKEN;
			if (table === TABLE.Field || (table === TABLE.MemberRef && isFieldRef(asm, tok))) {
				const f = rt.resolveFieldToken(asm, tok, ctx);
				const h = rt.newStruct(rt.type('System.RuntimeFieldHandle'));
				h.h = { field: f };
				out.a = h;
			} else if (table === TABLE.MethodDef || table === TABLE.MemberRef || table === TABLE.MethodSpec) {
				const mm = rt.resolveMethodToken(asm, tok, ctx);
				const h = rt.newStruct(rt.type('System.RuntimeMethodHandle'));
				h.h = { method: mm };
				out.a = h;
			} else {
				const t = rt.resolveTypeToken(asm, tok, ctx);
				const h = rt.newStruct(rt.type('System.RuntimeTypeHandle'));
				h.h = { type: t };
				out.a = h;
			}
			push(K_VT);
			return;
		}
		case 'ldftn':
			out.op = O.LDFTN;
			out.a = rt.resolveMethodToken(asm, operand as number, ctx);
			push(K_I4);
			return;
		case 'ldvirtftn':
			pop();
			out.op = O.LDVIRTFTN;
			out.a = rt.resolveMethodToken(asm, operand as number, ctx);
			push(K_I4);
			return;
		case 'ckfinite':
			out.op = O.CKFINITE;
			return;
		case 'localloc':
			pop();
			out.op = O.LOCALLOC;
			push(K_REF);
			return;
		case 'cpblk':
		case 'initblk':
			pop();
			pop();
			pop();
			out.op = O.ERROR;
			out.a = new CompileError(`${name} is not supported`);
			return;
		case 'arglist':
		case 'mkrefany':
		case 'refanyval':
		case 'refanytype':
		case 'jmp':
			if (name === 'mkrefany' || name === 'refanyval' || name === 'refanytype') pop();
			if (name !== 'jmp') push(K_O);
			out.op = O.ERROR;
			out.a = new CompileError(`${name} is not supported`);
			return;
	}
	throw new CompileError(`unhandled opcode ${name}`);
}

function isFieldRef(asm: NonNullable<RuntimeMethod['declType']['assembly']>, tok: number): boolean {
	const md = asm.md!;
	const blob = md.blob(md.row(TABLE.MemberRef, tokenRid(tok)).signature);
	return blob.length > 0 && (blob[0] & 0x0f) === 0x06;
}

export function sizeOfType(rt: ClrRuntime, t: RuntimeType): number {
	const p = t.prim ?? (t.kind === 'enum' ? t.enumUnderlying?.prim : null);
	switch (p) {
		case 'bool':
		case 'i1':
		case 'u1':
			return 1;
		case 'char':
		case 'i2':
		case 'u2':
			return 2;
		case 'i8':
		case 'u8':
		case 'r8':
			return 8;
		case 'i4':
		case 'u4':
		case 'r4':
		case 'i':
		case 'u':
			return 4;
	}
	if (t.kind !== 'valuetype') return 4;
	t.ensureLoaded();
	let size = 0;
	let align = 1;
	for (const f of t.fields) {
		if (f.isStatic) continue;
		const s = sizeOfType(rt, f.type);
		const a = Math.min(4, s >= 8 ? 4 : s);
		size = Math.ceil(size / a) * a + s;
		align = Math.max(align, a);
	}
	return Math.max(1, Math.ceil(size / align) * align);
}
