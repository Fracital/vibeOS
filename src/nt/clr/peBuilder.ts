// Minimal managed PE writer used to hand-assemble IL test fixtures when no C# compiler is
// available on the build host. Emits a real PE32 image: one .text section with the
// mscoree.dll!_CorExeMain import, the `jmp [IAT]` entry stub, the CLI header, method
// bodies and ECMA-335 metadata (#~, #Strings, #US, #GUID, #Blob), plus a .reloc section.

import { CODED, ET, SCHEMAS, TABLE } from './metadata';
import { OPCODES_BY_NAME } from './opcodes';

export type SigType =
	| { k: 'prim'; et: number }
	| { k: 'class'; tok: number }
	| { k: 'valuetype'; tok: number }
	| { k: 'var'; n: number }
	| { k: 'mvar'; n: number }
	| { k: 'szarray'; elem: SigType }
	| { k: 'byref'; elem: SigType }
	| { k: 'ptr'; elem: SigType }
	| { k: 'ginst'; valueType: boolean; tok: number; args: SigType[] };

export const T = {
	void: { k: 'prim', et: ET.VOID } as SigType,
	bool: { k: 'prim', et: ET.BOOLEAN } as SigType,
	char: { k: 'prim', et: ET.CHAR } as SigType,
	i1: { k: 'prim', et: ET.I1 } as SigType,
	u1: { k: 'prim', et: ET.U1 } as SigType,
	i2: { k: 'prim', et: ET.I2 } as SigType,
	u2: { k: 'prim', et: ET.U2 } as SigType,
	i4: { k: 'prim', et: ET.I4 } as SigType,
	u4: { k: 'prim', et: ET.U4 } as SigType,
	i8: { k: 'prim', et: ET.I8 } as SigType,
	u8: { k: 'prim', et: ET.U8 } as SigType,
	r4: { k: 'prim', et: ET.R4 } as SigType,
	r8: { k: 'prim', et: ET.R8 } as SigType,
	string: { k: 'prim', et: ET.STRING } as SigType,
	object: { k: 'prim', et: ET.OBJECT } as SigType,
	intptr: { k: 'prim', et: ET.I } as SigType,
	uintptr: { k: 'prim', et: ET.U } as SigType,
	cls: (tok: number): SigType => ({ k: 'class', tok }),
	vt: (tok: number): SigType => ({ k: 'valuetype', tok }),
	tvar: (n: number): SigType => ({ k: 'var', n }),
	mvar: (n: number): SigType => ({ k: 'mvar', n }),
	arr: (elem: SigType): SigType => ({ k: 'szarray', elem }),
	ref: (elem: SigType): SigType => ({ k: 'byref', elem }),
	ptr: (elem: SigType): SigType => ({ k: 'ptr', elem }),
	ginst: (tok: number, args: SigType[], valueType = false): SigType => ({ k: 'ginst', valueType, tok, args }),
};

export interface MethodSigSpec {
	instance?: boolean;
	generic?: number;
	ret: SigType;
	params: SigType[];
}

export interface ClauseSpec {
	kind: 'catch' | 'finally' | 'fault' | 'filter';
	tryStart: string;
	tryEnd: string;
	handlerStart: string;
	handlerEnd: string;
	catchType?: number;
	filterStart?: string;
}

type IlItem =
	| { kind: 'op'; name: string; arg?: number | bigint | string | string[] }
	| { kind: 'label'; name: string };

export class IlEmitter {
	readonly items: IlItem[] = [];
	readonly clauses: ClauseSpec[] = [];
	private readonly owner: AssemblyBuilder;

	constructor(owner: AssemblyBuilder) {
		this.owner = owner;
	}

	label(name: string): this {
		this.items.push({ kind: 'label', name });
		return this;
	}

	op(name: string, arg?: number | bigint | string | string[]): this {
		if (!OPCODES_BY_NAME.has(name)) throw new Error(`unknown opcode ${name}`);
		this.items.push({ kind: 'op', name, arg });
		return this;
	}

	ldstr(s: string): this {
		return this.op('ldstr', (0x70000000 | this.owner.userString(s)) >>> 0);
	}

	ldc(n: number): this {
		if (n >= -1 && n <= 8) return this.op(n === -1 ? 'ldc.i4.m1' : `ldc.i4.${n}`);
		if (n >= -128 && n <= 127) return this.op('ldc.i4.s', n);
		return this.op('ldc.i4', n);
	}

	clause(c: ClauseSpec): this {
		this.clauses.push(c);
		return this;
	}

	assemble(): { code: Uint8Array; clauses: Array<{ flags: number; tryOffset: number; tryLength: number; handlerOffset: number; handlerLength: number; extra: number }> } {
		// two passes: sizes are fixed per opcode (no automatic short-branch relaxation)
		const labels = new Map<string, number>();
		let pos = 0;
		const sizes: number[] = [];
		for (const it of this.items) {
			if (it.kind === 'label') {
				labels.set(it.name, pos);
				sizes.push(0);
				continue;
			}
			const info = OPCODES_BY_NAME.get(it.name)!;
			let size = info.code > 0xff ? 2 : 1;
			switch (info.operand) {
				case 'i8':
				case 'u8':
				case 'u8var':
				case 'br8':
					size += 1;
					break;
				case 'u16var':
					size += 2;
					break;
				case 'i32':
				case 'tok':
				case 'r4':
				case 'br32':
					size += 4;
					break;
				case 'i64':
				case 'r8':
					size += 8;
					break;
				case 'switch':
					size += 4 + 4 * (it.arg as string[]).length;
					break;
			}
			sizes.push(size);
			pos += size;
		}
		const code = new Uint8Array(pos);
		const dv = new DataView(code.buffer);
		pos = 0;
		const target = (l: string): number => {
			const t = labels.get(l);
			if (t === undefined) throw new Error(`undefined IL label ${l}`);
			return t;
		};
		for (let i = 0; i < this.items.length; i++) {
			const it = this.items[i];
			if (it.kind === 'label') continue;
			const info = OPCODES_BY_NAME.get(it.name)!;
			const end = pos + sizes[i];
			if (info.code > 0xff) {
				code[pos++] = 0xfe;
				code[pos++] = info.code & 0xff;
			} else {
				code[pos++] = info.code;
			}
			const a = it.arg;
			switch (info.operand) {
				case 'none':
					break;
				case 'i8':
					dv.setInt8(pos, Number(a));
					break;
				case 'u8':
				case 'u8var':
					dv.setUint8(pos, Number(a));
					break;
				case 'u16var':
					dv.setUint16(pos, Number(a), true);
					break;
				case 'i32':
					dv.setInt32(pos, Number(a), true);
					break;
				case 'tok':
					dv.setUint32(pos, Number(a) >>> 0, true);
					break;
				case 'r4':
					dv.setFloat32(pos, Number(a), true);
					break;
				case 'r8':
					dv.setFloat64(pos, Number(a), true);
					break;
				case 'i64':
					dv.setBigInt64(pos, BigInt(a as bigint | number), true);
					break;
				case 'br8': {
					const d = target(a as string) - end;
					if (d < -128 || d > 127) throw new Error(`short branch to ${String(a)} out of range`);
					dv.setInt8(pos, d);
					break;
				}
				case 'br32':
					dv.setInt32(pos, target(a as string) - end, true);
					break;
				case 'switch': {
					const ls = a as string[];
					dv.setUint32(pos, ls.length, true);
					for (let k = 0; k < ls.length; k++) dv.setInt32(pos + 4 + k * 4, target(ls[k]) - end, true);
					break;
				}
			}
			pos = end;
		}
		const clauses = this.clauses.map((c) => {
			const flags = c.kind === 'catch' ? 0 : c.kind === 'filter' ? 1 : c.kind === 'finally' ? 2 : 4;
			const tryOffset = target(c.tryStart);
			const handlerOffset = target(c.handlerStart);
			return {
				flags,
				tryOffset,
				tryLength: target(c.tryEnd) - tryOffset,
				handlerOffset,
				handlerLength: target(c.handlerEnd) - handlerOffset,
				extra: c.kind === 'catch' ? (c.catchType ?? 0) : c.kind === 'filter' ? target(c.filterStart!) : 0,
			};
		});
		return { code, clauses };
	}
}

interface MethodRec {
	name: string;
	flags: number;
	implFlags: number;
	sig: MethodSigSpec;
	locals: SigType[];
	il: IlEmitter | null;
	pinvoke?: { dll: string; entry: string; flags: number };
	genericParams: string[];
	paramNames: string[];
}

interface FieldRec {
	name: string;
	flags: number;
	type: SigType;
}

export class TypeBuilder {
	readonly token: number;
	readonly methods: Array<{ rec: MethodRec; token: number }> = [];
	readonly fields: Array<{ rec: FieldRec; token: number }> = [];
	readonly interfaces: number[] = [];
	readonly genericParams: string[];
	private readonly owner: AssemblyBuilder;
	readonly ns: string;
	readonly name: string;
	readonly flags: number;
	readonly extends: number;
	enclosing = 0;

	constructor(owner: AssemblyBuilder, token: number, ns: string, name: string, flags: number, ext: number, genericParams: string[]) {
		this.owner = owner;
		this.token = token;
		this.ns = ns;
		this.name = name;
		this.flags = flags;
		this.extends = ext;
		this.genericParams = genericParams;
	}

	field(name: string, type: SigType, flags = 0x0006): number {
		const tok = this.owner.allocFieldToken();
		this.fields.push({ rec: { name, flags, type }, token: tok });
		return tok;
	}

	method(spec: {
		name: string;
		flags?: number;
		implFlags?: number;
		sig: MethodSigSpec;
		locals?: SigType[];
		body?: (il: IlEmitter) => void;
		pinvoke?: { dll: string; entry?: string; flags?: number };
		genericParams?: string[];
		paramNames?: string[];
	}): number {
		const tok = this.owner.allocMethodToken();
		let il: IlEmitter | null = null;
		if (spec.body) {
			il = new IlEmitter(this.owner);
			spec.body(il);
		}
		const rec: MethodRec = {
			name: spec.name,
			flags: spec.flags ?? 0x0096,
			implFlags: spec.implFlags ?? 0,
			sig: spec.sig,
			locals: spec.locals ?? [],
			il,
			genericParams: spec.genericParams ?? [],
			paramNames: spec.paramNames ?? [],
		};
		if (spec.pinvoke) {
			rec.flags |= 0x2000;
			rec.implFlags |= 0x0080;
			rec.pinvoke = { dll: spec.pinvoke.dll, entry: spec.pinvoke.entry ?? spec.name, flags: spec.pinvoke.flags ?? 0x0100 };
		}
		this.methods.push({ rec, token: tok });
		return tok;
	}

	implements(ifaceTok: number): this {
		this.interfaces.push(ifaceTok);
		return this;
	}
}

class Heap {
	readonly bytes: number[] = [];
	private readonly index = new Map<string, number>();

	add(key: string, data: number[]): number {
		const hit = this.index.get(key);
		if (hit !== undefined) return hit;
		const at = this.bytes.length;
		this.bytes.push(...data);
		this.index.set(key, at);
		return at;
	}
}

function compressed(n: number): number[] {
	if (n < 0x80) return [n];
	if (n < 0x4000) return [0x80 | (n >> 8), n & 0xff];
	return [0xc0 | ((n >>> 24) & 0x1f), (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function encodeTypeDefOrRef(tok: number): number {
	const table = tok >>> 24;
	const rid = tok & 0xffffff;
	const tag = table === TABLE.TypeDef ? 0 : table === TABLE.TypeRef ? 1 : 2;
	return (rid << 2) | tag;
}

function encodeSigType(t: SigType, out: number[]): void {
	switch (t.k) {
		case 'prim':
			out.push(t.et);
			return;
		case 'class':
			out.push(ET.CLASS, ...compressed(encodeTypeDefOrRef(t.tok)));
			return;
		case 'valuetype':
			out.push(ET.VALUETYPE, ...compressed(encodeTypeDefOrRef(t.tok)));
			return;
		case 'var':
			out.push(ET.VAR, ...compressed(t.n));
			return;
		case 'mvar':
			out.push(ET.MVAR, ...compressed(t.n));
			return;
		case 'szarray':
			out.push(ET.SZARRAY);
			encodeSigType(t.elem, out);
			return;
		case 'byref':
			out.push(ET.BYREF);
			encodeSigType(t.elem, out);
			return;
		case 'ptr':
			out.push(ET.PTR);
			encodeSigType(t.elem, out);
			return;
		case 'ginst':
			out.push(ET.GENERICINST, t.valueType ? ET.VALUETYPE : ET.CLASS, ...compressed(encodeTypeDefOrRef(t.tok)), ...compressed(t.args.length));
			for (const a of t.args) encodeSigType(a, out);
			return;
	}
}

export function encodeMethodSig(s: MethodSigSpec): number[] {
	const out: number[] = [];
	let conv = 0;
	if (s.instance) conv |= 0x20;
	if (s.generic) conv |= 0x10;
	out.push(conv);
	if (s.generic) out.push(...compressed(s.generic));
	out.push(...compressed(s.params.length));
	encodeSigType(s.ret, out);
	for (const p of s.params) encodeSigType(p, out);
	return out;
}

export class AssemblyBuilder {
	readonly name: string;
	private readonly strings = new Heap();
	private readonly blobs = new Heap();
	private readonly us = new Heap();
	private readonly typeRefs: Array<{ scope: number; ns: string; name: string }> = [];
	private readonly assemblyRefs: Array<{ name: string; version: number[]; token: number[] }> = [];
	private readonly moduleRefs: string[] = [];
	private readonly memberRefs: Array<{ parent: number; name: string; sig: number[] }> = [];
	private readonly typeSpecs: number[][] = [];
	private readonly methodSpecs: Array<{ method: number; inst: number[] }> = [];
	private readonly standAloneSigs: number[][] = [];
	readonly types: TypeBuilder[] = [];
	private nextField = 1;
	private nextMethod = 1;
	private entryPoint = 0;
	private readonly typeRefCache = new Map<string, number>();
	private readonly memberRefCache = new Map<string, number>();

	constructor(name: string) {
		this.name = name;
		this.strings.bytes.push(0);
		this.blobs.bytes.push(0);
		this.us.bytes.push(0);
		// TypeDef 1 is always <Module>
		this.types.push(new TypeBuilder(this, (TABLE.TypeDef << 24) | 1, '', '<Module>', 0, 0, []));
	}

	str(s: string): number {
		if (s === '') return 0;
		return this.strings.add(s, [...new TextEncoder().encode(s), 0]);
	}

	blob(data: number[]): number {
		if (data.length === 0) return 0;
		return this.blobs.add(data.join(','), [...compressed(data.length), ...data]);
	}

	userString(s: string): number {
		const bytes: number[] = [];
		let special = 0;
		for (let i = 0; i < s.length; i++) {
			const c = s.charCodeAt(i);
			bytes.push(c & 0xff, c >> 8);
			if (c > 0x7e || (c >= 0x01 && c <= 0x08) || (c >= 0x0e && c <= 0x1f) || c === 0x27 || c === 0x2d) special = 1;
		}
		bytes.push(special);
		return this.us.add(`u:${s}`, [...compressed(bytes.length), ...bytes]);
	}

	assemblyRef(name: string, version = [4, 0, 0, 0], token = [0xb7, 0x7a, 0x5c, 0x56, 0x19, 0x34, 0xe0, 0x89]): number {
		const existing = this.assemblyRefs.findIndex((a) => a.name === name);
		if (existing >= 0) return ((TABLE.AssemblyRef << 24) | (existing + 1)) >>> 0;
		this.assemblyRefs.push({ name, version, token });
		return ((TABLE.AssemblyRef << 24) | this.assemblyRefs.length) >>> 0;
	}

	get mscorlib(): number {
		return this.assemblyRef('mscorlib');
	}

	typeRef(scope: number, ns: string, name: string): number {
		const key = `${scope}|${ns}|${name}`;
		const hit = this.typeRefCache.get(key);
		if (hit !== undefined) return hit;
		this.typeRefs.push({ scope, ns, name });
		const tok = ((TABLE.TypeRef << 24) | this.typeRefs.length) >>> 0;
		this.typeRefCache.set(key, tok);
		return tok;
	}

	// shorthand for a type in mscorlib ("System.Console") or another reference ("[System.Windows.Forms]System.Windows.Forms.Form")
	ref(fullName: string): number {
		let scope = this.mscorlib;
		let name = fullName;
		const m = /^\[([^\]]+)\](.*)$/.exec(fullName);
		if (m) {
			scope = this.assemblyRef(m[1]);
			name = m[2];
		}
		const dot = name.lastIndexOf('.');
		return this.typeRef(scope, dot >= 0 ? name.slice(0, dot) : '', dot >= 0 ? name.slice(dot + 1) : name);
	}

	moduleRef(name: string): number {
		let i = this.moduleRefs.indexOf(name);
		if (i < 0) {
			this.moduleRefs.push(name);
			i = this.moduleRefs.length - 1;
		}
		return ((TABLE.ModuleRef << 24) | (i + 1)) >>> 0;
	}

	memberRef(parent: number, name: string, sig: MethodSigSpec): number {
		const enc = encodeMethodSig(sig);
		const key = `${parent}|${name}|${enc.join(',')}`;
		const hit = this.memberRefCache.get(key);
		if (hit !== undefined) return hit;
		this.memberRefs.push({ parent, name, sig: enc });
		const tok = ((TABLE.MemberRef << 24) | this.memberRefs.length) >>> 0;
		this.memberRefCache.set(key, tok);
		return tok;
	}

	fieldRef(parent: number, name: string, type: SigType): number {
		const out = [0x06];
		encodeSigType(type, out);
		this.memberRefs.push({ parent, name, sig: out });
		return ((TABLE.MemberRef << 24) | this.memberRefs.length) >>> 0;
	}

	typeSpec(t: SigType): number {
		const out: number[] = [];
		encodeSigType(t, out);
		this.typeSpecs.push(out);
		return ((TABLE.TypeSpec << 24) | this.typeSpecs.length) >>> 0;
	}

	methodSpec(method: number, args: SigType[]): number {
		const out = [0x0a, ...compressed(args.length)];
		for (const a of args) encodeSigType(a, out);
		this.methodSpecs.push({ method, inst: out });
		return ((TABLE.MethodSpec << 24) | this.methodSpecs.length) >>> 0;
	}

	typeDef(spec: { ns?: string; name: string; flags?: number; extends?: number; genericParams?: string[]; enclosing?: TypeBuilder }): TypeBuilder {
		const tok = ((TABLE.TypeDef << 24) | (this.types.length + 1)) >>> 0;
		const tb = new TypeBuilder(this, tok, spec.ns ?? '', spec.name, spec.flags ?? 0x00100001, spec.extends ?? 0, spec.genericParams ?? []);
		if (spec.enclosing) tb.enclosing = spec.enclosing.token;
		this.types.push(tb);
		return tb;
	}

	allocFieldToken(): number {
		// field and method rows are numbered in type order at build time; tokens are
		// handed out up front, so types must be filled in creation order
		return ((TABLE.Field << 24) | this.nextField++) >>> 0;
	}

	allocMethodToken(): number {
		return ((TABLE.MethodDef << 24) | this.nextMethod++) >>> 0;
	}

	setEntryPoint(tok: number): void {
		this.entryPoint = tok;
	}

	build(opts: { subsystem?: number; dll?: boolean; imageBase?: number } = {}): Uint8Array {
		const subsystem = opts.subsystem ?? 3;
		const imageBase = opts.imageBase ?? 0x0040_0000;
		const TEXT_RVA = 0x2000;

		// order fields and methods by owning type, checking the tokens handed out match
		const fieldRows: Array<{ rec: FieldRec; token: number }> = [];
		const methodRows: Array<{ rec: MethodRec; token: number }> = [];
		const typeFieldStart: number[] = [];
		const typeMethodStart: number[] = [];
		for (const t of this.types) {
			typeFieldStart.push(fieldRows.length + 1);
			typeMethodStart.push(methodRows.length + 1);
			fieldRows.push(...t.fields);
			methodRows.push(...t.methods);
		}
		fieldRows.forEach((f, i) => {
			if ((f.token & 0xffffff) !== i + 1) throw new Error('fields must be declared type by type in creation order');
		});
		methodRows.forEach((m, i) => {
			if ((m.token & 0xffffff) !== i + 1) throw new Error('methods must be declared type by type in creation order');
		});

		// .text layout: IAT, CLI header, method bodies, metadata, import data, entry stub
		const text: number[] = [];
		const pad4 = () => {
			while (text.length % 4 !== 0) text.push(0);
		};
		const put32 = (at: number, v: number) => {
			text[at] = v & 0xff;
			text[at + 1] = (v >>> 8) & 0xff;
			text[at + 2] = (v >>> 16) & 0xff;
			text[at + 3] = (v >>> 24) & 0xff;
		};
		const push32 = (v: number) => {
			text.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
		};
		const push16 = (v: number) => {
			text.push(v & 0xff, (v >>> 8) & 0xff);
		};
		const iatOff = 0;
		push32(0);
		push32(0);
		const cliOff = text.length;
		for (let i = 0; i < 72; i++) text.push(0);

		const methodRvas: number[] = [];
		for (const m of methodRows) {
			if (!m.rec.il) {
				methodRvas.push(0);
				continue;
			}
			const { code, clauses } = m.rec.il.assemble();
			let localTok = 0;
			if (m.rec.locals.length > 0) {
				const sig = [0x07, ...compressed(m.rec.locals.length)];
				for (const l of m.rec.locals) encodeSigType(l, sig);
				this.standAloneSigs.push(sig);
				localTok = ((TABLE.StandAloneSig << 24) | this.standAloneSigs.length) >>> 0;
			}
			const tiny = code.length < 64 && localTok === 0 && clauses.length === 0;
			if (tiny) {
				methodRvas.push(TEXT_RVA + text.length);
				text.push((code.length << 2) | 2);
				text.push(...code);
				continue;
			}
			pad4();
			methodRvas.push(TEXT_RVA + text.length);
			const flags = 0x3 | 0x10 | (clauses.length > 0 ? 0x8 : 0);
			push16(flags | (3 << 12));
			push16(16);
			push32(code.length);
			push32(localTok);
			text.push(...code);
			if (clauses.length > 0) {
				pad4();
				const size = 4 + clauses.length * 24;
				text.push(0x41, size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff);
				for (const c of clauses) {
					push32(c.flags);
					push32(c.tryOffset);
					push32(c.tryLength);
					push32(c.handlerOffset);
					push32(c.handlerLength);
					push32(c.extra);
				}
			}
		}
		pad4();

		const metadata = this.buildMetadata(fieldRows, methodRows, typeFieldStart, typeMethodStart, methodRvas);
		const mdOff = text.length;
		text.push(...metadata);
		pad4();

		// import directory for mscoree.dll
		const importOff = text.length;
		for (let i = 0; i < 40; i++) text.push(0);
		const iltOff = text.length;
		push32(0);
		push32(0);
		const hintOff = text.length;
		push16(0);
		for (const c of opts.dll ? '_CorDllMain' : '_CorExeMain') text.push(c.charCodeAt(0));
		text.push(0);
		pad4();
		const dllNameOff = text.length;
		for (const c of 'mscoree.dll') text.push(c.charCodeAt(0));
		text.push(0);
		pad4();
		put32(importOff + 0, TEXT_RVA + iltOff);
		put32(importOff + 12, TEXT_RVA + dllNameOff);
		put32(importOff + 16, TEXT_RVA + iatOff);
		put32(iltOff, TEXT_RVA + hintOff);
		put32(iatOff, TEXT_RVA + hintOff);
		text.push(0, 0);
		const stubOff = text.length;
		text.push(0xff, 0x25);
		push32(imageBase + TEXT_RVA + iatOff);
		const stubFixupRva = TEXT_RVA + stubOff + 2;

		// CLI header
		put32(cliOff + 0, 72);
		text[cliOff + 4] = 2;
		text[cliOff + 6] = 5;
		put32(cliOff + 8, TEXT_RVA + mdOff);
		put32(cliOff + 12, metadata.length);
		put32(cliOff + 16, 1); // ILONLY
		put32(cliOff + 20, this.entryPoint);

		// .reloc: one HIGHLOW fixup for the stub operand
		const relocRva = (TEXT_RVA + text.length + 0xfff) & ~0xfff;
		const page = stubFixupRva & ~0xfff;
		const reloc = [0, 0, 0, 0, 12, 0, 0, 0];
		reloc[0] = page & 0xff;
		reloc[1] = (page >> 8) & 0xff;
		reloc[2] = (page >> 16) & 0xff;
		reloc[3] = (page >> 24) & 0xff;
		const entry = (3 << 12) | (stubFixupRva & 0xfff);
		reloc.push(entry & 0xff, entry >> 8, 0, 0);

		const fileAlign = 0x200;
		const alignUp = (n: number, a: number) => (n + a - 1) & ~(a - 1);
		const headersSize = 0x200;
		const textRaw = alignUp(text.length, fileAlign);
		const relocRaw = alignUp(reloc.length, fileAlign);
		const sizeOfImage = alignUp(relocRva + reloc.length, 0x1000);
		const file = new Uint8Array(headersSize + textRaw + relocRaw);
		const dv = new DataView(file.buffer);
		dv.setUint16(0, 0x5a4d, true);
		dv.setUint32(0x3c, 0x80, true);
		dv.setUint32(0x80, 0x4550, true);
		dv.setUint16(0x84, 0x014c, true);
		dv.setUint16(0x86, 2, true);
		dv.setUint16(0x94, 0xe0, true);
		dv.setUint16(0x96, 0x0102 | (opts.dll ? 0x2000 : 0), true);
		const opt = 0x98;
		dv.setUint16(opt, 0x10b, true);
		dv.setUint8(opt + 2, 8);
		dv.setUint32(opt + 4, textRaw, true);
		dv.setUint32(opt + 16, TEXT_RVA + stubOff, true);
		dv.setUint32(opt + 20, TEXT_RVA, true);
		dv.setUint32(opt + 28, imageBase, true);
		dv.setUint32(opt + 32, 0x1000, true);
		dv.setUint32(opt + 36, fileAlign, true);
		dv.setUint16(opt + 40, 4, true);
		dv.setUint16(opt + 48, 4, true);
		dv.setUint32(opt + 56, sizeOfImage, true);
		dv.setUint32(opt + 60, headersSize, true);
		dv.setUint16(opt + 68, subsystem, true);
		dv.setUint16(opt + 70, 0x8540, true);
		dv.setUint32(opt + 72, 0x100000, true);
		dv.setUint32(opt + 76, 0x1000, true);
		dv.setUint32(opt + 80, 0x100000, true);
		dv.setUint32(opt + 84, 0x1000, true);
		dv.setUint32(opt + 92, 16, true);
		const dd = (i: number, rva: number, size: number) => {
			dv.setUint32(opt + 96 + i * 8, rva, true);
			dv.setUint32(opt + 100 + i * 8, size, true);
		};
		dd(1, TEXT_RVA + importOff, 40);
		dd(5, relocRva, reloc.length);
		dd(12, TEXT_RVA + iatOff, 8);
		dd(14, TEXT_RVA + cliOff, 72);
		const sec = opt + 0xe0;
		const section = (i: number, name: string, vsize: number, va: number, raw: number, ptr: number, chars: number) => {
			const s = sec + i * 40;
			for (let c = 0; c < name.length; c++) file[s + c] = name.charCodeAt(c);
			dv.setUint32(s + 8, vsize, true);
			dv.setUint32(s + 12, va, true);
			dv.setUint32(s + 16, raw, true);
			dv.setUint32(s + 20, ptr, true);
			dv.setUint32(s + 36, chars >>> 0, true);
		};
		section(0, '.text', text.length, TEXT_RVA, textRaw, headersSize, 0x60000020);
		section(1, '.reloc', reloc.length, relocRva, relocRaw, headersSize + textRaw, 0x42000040);
		file.set(text, headersSize);
		file.set(reloc, headersSize + textRaw);
		return file;
	}

	private buildMetadata(
		fieldRows: Array<{ rec: FieldRec; token: number }>,
		methodRows: Array<{ rec: MethodRec; token: number }>,
		typeFieldStart: number[],
		typeMethodStart: number[],
		methodRvas: number[],
	): number[] {
		const rows: Record<number, Array<Record<string, number>>> = {};
		const add = (t: number, r: Record<string, number>) => {
			(rows[t] ??= []).push(r);
		};
		add(TABLE.Module, { generation: 0, name: this.str(`${this.name}.exe`), mvid: 1, encId: 0, encBaseId: 0 });
		for (const tr of this.typeRefs) add(TABLE.TypeRef, { scope: tr.scope, name: this.str(tr.name), namespace: this.str(tr.ns) });
		const genericParams: Array<{ number: number; flags: number; owner: number; name: number }> = [];
		const interfaceImpls: Array<{ class: number; interface: number }> = [];
		const nested: Array<{ nested: number; enclosing: number }> = [];
		this.types.forEach((t, i) => {
			add(TABLE.TypeDef, {
				flags: t.flags,
				name: this.str(t.name),
				namespace: this.str(t.ns),
				extends: t.extends,
				fieldList: typeFieldStart[i],
				methodList: typeMethodStart[i],
			});
			t.genericParams.forEach((g, n) => genericParams.push({ number: n, flags: 0, owner: t.token, name: this.str(g) }));
			for (const itf of t.interfaces) interfaceImpls.push({ class: i + 1, interface: itf });
			if (t.enclosing) nested.push({ nested: i + 1, enclosing: t.enclosing & 0xffffff });
		});
		for (const f of fieldRows) {
			const sig = [0x06];
			encodeSigType(f.rec.type, sig);
			add(TABLE.Field, { flags: f.rec.flags, name: this.str(f.rec.name), signature: this.blob(sig) });
		}
		const implMaps: Array<{ flags: number; member: number; importName: number; scope: number }> = [];
		const params: Array<{ flags: number; sequence: number; name: number }> = [];
		methodRows.forEach((m, i) => {
			const paramStart = params.length + 1;
			m.rec.paramNames.forEach((p, n) => params.push({ flags: 0, sequence: n + 1, name: this.str(p) }));
			add(TABLE.MethodDef, {
				rva: methodRvas[i],
				implFlags: m.rec.implFlags,
				flags: m.rec.flags,
				name: this.str(m.rec.name),
				signature: this.blob(encodeMethodSig({ ...m.rec.sig, generic: m.rec.genericParams.length || m.rec.sig.generic })),
				paramList: paramStart,
			});
			m.rec.genericParams.forEach((g, n) => genericParams.push({ number: n, flags: 0, owner: m.token, name: this.str(g) }));
			if (m.rec.pinvoke) {
				implMaps.push({
					flags: m.rec.pinvoke.flags,
					member: m.token,
					importName: this.str(m.rec.pinvoke.entry),
					scope: this.moduleRef(m.rec.pinvoke.dll) & 0xffffff,
				});
			}
		});
		for (const p of params) add(TABLE.Param, p);
		interfaceImpls.sort((a, b) => a.class - b.class).forEach((r) => add(TABLE.InterfaceImpl, r));
		for (const mr of this.memberRefs) add(TABLE.MemberRef, { parent: mr.parent, name: this.str(mr.name), signature: this.blob(mr.sig) });
		for (const s of this.standAloneSigs) add(TABLE.StandAloneSig, { signature: this.blob(s) });
		for (const m of this.moduleRefs) add(TABLE.ModuleRef, { name: this.str(m) });
		for (const s of this.typeSpecs) add(TABLE.TypeSpec, { signature: this.blob(s) });
		implMaps
			.sort((a, b) => (a.member & 0xffffff) - (b.member & 0xffffff))
			.forEach((r) => add(TABLE.ImplMap, r));
		add(TABLE.Assembly, {
			hashAlgId: 0x8004,
			major: 1,
			minor: 0,
			build: 0,
			revision: 0,
			flags: 0,
			publicKey: 0,
			name: this.str(this.name),
			culture: 0,
		});
		for (const a of this.assemblyRefs) {
			add(TABLE.AssemblyRef, {
				major: a.version[0],
				minor: a.version[1],
				build: a.version[2],
				revision: a.version[3],
				flags: 0,
				publicKeyOrToken: this.blob(a.token),
				name: this.str(a.name),
				culture: 0,
				hashValue: 0,
			});
		}
		nested.forEach((r) => add(TABLE.NestedClass, r));
		// GenericParam is sorted by owner (TypeOrMethodDef coded index)
		const ownerKey = (tok: number) => ((tok & 0xffffff) << 1) | (tok >>> 24 === TABLE.MethodDef ? 1 : 0);
		genericParams
			.sort((a, b) => ownerKey(a.owner) - ownerKey(b.owner) || a.number - b.number)
			.forEach((r) => add(TABLE.GenericParam, r));
		for (const ms of this.methodSpecs) add(TABLE.MethodSpec, { method: ms.method, instantiation: this.blob(ms.inst) });

		// heaps must be final before computing index widths
		const strBytes = this.strings.bytes.slice();
		while (strBytes.length % 4 !== 0) strBytes.push(0);
		const blobBytes = this.blobs.bytes.slice();
		while (blobBytes.length % 4 !== 0) blobBytes.push(0);
		const usBytes = this.us.bytes.slice();
		while (usBytes.length % 4 !== 0) usBytes.push(0);
		const guidBytes: number[] = [];
		for (let i = 0; i < 16; i++) guidBytes.push((i * 37 + 11) & 0xff);

		const rowCounts = new Array(64).fill(0);
		for (const [t, list] of Object.entries(rows)) rowCounts[Number(t)] = list.length;
		const heapSizes = (strBytes.length >= 0x10000 ? 1 : 0) | (blobBytes.length >= 0x10000 ? 4 : 0);
		const strSize = heapSizes & 1 ? 4 : 2;
		const blobSize = heapSizes & 4 ? 4 : 2;
		const codedTag = (name: string, tok: number): number => {
			const def = CODED[name];
			if (tok === 0) return 0;
			const tag = def.tables.indexOf(tok >>> 24);
			if (tag < 0) throw new Error(`token 0x${tok.toString(16)} not valid for ${name}`);
			return ((tok & 0xffffff) << def.bits) | tag;
		};
		const codedSize = (name: string): number => {
			const def = CODED[name];
			let max = 0;
			for (const tid of def.tables) if (tid >= 0) max = Math.max(max, rowCounts[tid]);
			return max < 1 << (16 - def.bits) ? 2 : 4;
		};

		const tbl: number[] = [];
		const p32 = (v: number) => tbl.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
		const p16 = (v: number) => tbl.push(v & 0xff, (v >>> 8) & 0xff);
		p32(0);
		tbl.push(2, 0, heapSizes, 1);
		let valid = 0n;
		for (let i = 0; i < 64; i++) if (rowCounts[i] > 0) valid |= 1n << BigInt(i);
		const sorted = 0x16003301fa00n;
		for (const v of [valid, sorted]) {
			p32(Number(v & 0xffffffffn));
			p32(Number(v >> 32n));
		}
		for (let i = 0; i < 64; i++) if (rowCounts[i] > 0) p32(rowCounts[i]);
		for (let t = 0; t < 64; t++) {
			const list = rows[t];
			if (!list || list.length === 0) continue;
			const schema = SCHEMAS[t];
			for (const r of list) {
				for (const [col, kind] of schema) {
					const v = r[col] ?? 0;
					let size: number;
					let enc = v;
					if (kind === 'u16') size = 2;
					else if (kind === 'u32') size = 4;
					else if (kind === 'str') size = strSize;
					else if (kind === 'guid') size = 2;
					else if (kind === 'blob') size = blobSize;
					else if (typeof kind === 'number') size = rowCounts[kind] < 0x10000 ? 2 : 4;
					else {
						size = codedSize(kind);
						enc = codedTag(kind, v);
					}
					if (size === 2) p16(enc);
					else p32(enc);
				}
			}
		}
		while (tbl.length % 4 !== 0) tbl.push(0);

		const version = 'v4.0.30319';
		const verBytes = [...version].map((c) => c.charCodeAt(0));
		while (verBytes.length % 4 !== 0 || verBytes.length === version.length) verBytes.push(0);
		const streams: Array<[string, number[]]> = [
			['#~', tbl],
			['#Strings', strBytes],
			['#US', usBytes],
			['#GUID', guidBytes],
			['#Blob', blobBytes],
		];
		let headerLen = 16 + verBytes.length + 4;
		for (const [name] of streams) headerLen += 8 + ((name.length + 4) & ~3);
		const out: number[] = [];
		const o32 = (v: number) => out.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
		o32(0x424a5342);
		out.push(1, 0, 1, 0);
		o32(0);
		o32(verBytes.length);
		out.push(...verBytes);
		out.push(0, 0);
		out.push(streams.length & 0xff, 0);
		let off = headerLen;
		for (const [name, data] of streams) {
			o32(off);
			o32(data.length);
			const nb = [...name].map((c) => c.charCodeAt(0));
			nb.push(0);
			while (nb.length % 4 !== 0) nb.push(0);
			out.push(...nb);
			off += data.length;
		}
		for (const [, data] of streams) out.push(...data);
		return out;
	}
}

// TypeAttributes and MethodAttributes used by fixtures
export const TA = {
	Public: 0x1,
	NestedPublic: 0x2,
	Interface: 0xa0,
	Abstract: 0x80,
	Sealed: 0x100,
	BeforeFieldInit: 0x100000,
};

export const MA = {
	Public: 0x6,
	Private: 0x1,
	Static: 0x10,
	Virtual: 0x40,
	HideBySig: 0x80,
	NewSlot: 0x100,
	Abstract: 0x400,
	SpecialName: 0x800,
	RTSpecialName: 0x1000,
	PinvokeImpl: 0x2000,
};

export const FA = {
	Private: 0x1,
	Public: 0x6,
	Static: 0x10,
	InitOnly: 0x20,
	Literal: 0x40,
};
