// Minimal JVM class assembler for the vibe-jvm differential tests (devbox has no javac).
// A method body is a list of instructions: ['iadd'], ['iconst', 5], ['ldc', 'text'],
// ['getstatic', cls, name, desc], ['label', 'L1'], ['if_icmpgt', 'L1'], ...

const OPS = `nop aconst_null iconst_m1 iconst_0 iconst_1 iconst_2 iconst_3 iconst_4 iconst_5 lconst_0 lconst_1
fconst_0 fconst_1 fconst_2 dconst_0 dconst_1 bipush sipush ldc ldc_w ldc2_w iload lload fload dload aload
iload_0 iload_1 iload_2 iload_3 lload_0 lload_1 lload_2 lload_3 fload_0 fload_1 fload_2 fload_3 dload_0 dload_1
dload_2 dload_3 aload_0 aload_1 aload_2 aload_3 iaload laload faload daload aaload baload caload saload istore
lstore fstore dstore astore istore_0 istore_1 istore_2 istore_3 lstore_0 lstore_1 lstore_2 lstore_3 fstore_0
fstore_1 fstore_2 fstore_3 dstore_0 dstore_1 dstore_2 dstore_3 astore_0 astore_1 astore_2 astore_3 iastore
lastore fastore dastore aastore bastore castore sastore pop pop2 dup dup_x1 dup_x2 dup2 dup2_x1 dup2_x2 swap
iadd ladd fadd dadd isub lsub fsub dsub imul lmul fmul dmul idiv ldiv fdiv ddiv irem lrem frem drem ineg lneg
fneg dneg ishl lshl ishr lshr iushr lushr iand land ior lor ixor lxor iinc i2l i2f i2d l2i l2f l2d f2i f2l f2d
d2i d2l d2f i2b i2c i2s lcmp fcmpl fcmpg dcmpl dcmpg ifeq ifne iflt ifge ifgt ifle if_icmpeq if_icmpne if_icmplt
if_icmpge if_icmpgt if_icmple if_acmpeq if_acmpne goto jsr ret tableswitch lookupswitch ireturn lreturn freturn
dreturn areturn return getstatic putstatic getfield putfield invokevirtual invokespecial invokestatic
invokeinterface invokedynamic new newarray anewarray arraylength athrow checkcast instanceof monitorenter
monitorexit wide multianewarray ifnull ifnonnull goto_w jsr_w`
	.split(/\s+/)
	.filter(Boolean);
export const OP = Object.fromEntries(OPS.map((n, i) => [n, i]));

const BRANCH = new Set([...OPS.slice(OP.ifeq, OP.jsr + 1), 'ifnull', 'ifnonnull']);
const ATYPE = { boolean: 4, char: 5, float: 6, double: 7, byte: 8, short: 9, int: 10, long: 11 };

export class ClassAsm {
	constructor(name, superName = 'java/lang/Object', interfaces = []) {
		this.cp = [null];
		this.map = new Map();
		this.name = name;
		this.thisIdx = this.cls(name);
		this.superIdx = superName ? this.cls(superName) : 0;
		this.ifaces = interfaces.map((i) => this.cls(i));
		this.fields = [];
		this.methods = [];
		this.bsms = [];
	}
	add(key, bytes, wide = false) {
		if (this.map.has(key)) return this.map.get(key);
		const i = this.cp.length;
		this.cp.push(bytes);
		if (wide) this.cp.push(null);
		this.map.set(key, i);
		return i;
	}
	utf8(s) {
		return this.add(`U${s}`, () => {
			const e = [];
			for (const ch of s) {
				const c = ch.codePointAt(0);
				if (c >= 1 && c < 0x80) e.push(c);
				else if (c < 0x800) e.push(0xc0 | (c >> 6), 0x80 | (c & 63));
				else e.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
			}
			return [1, e.length >> 8, e.length & 255, ...e];
		});
	}
	cls(n) {
		const u = this.utf8(n);
		return this.add(`C${n}`, () => [7, u >> 8, u & 255]);
	}
	str(s) {
		const u = this.utf8(s);
		return this.add(`S${s}`, () => [8, u >> 8, u & 255]);
	}
	int(v) {
		return this.add(`I${v}`, () => [3, (v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
	}
	float(v) {
		const b = new DataView(new ArrayBuffer(4));
		b.setFloat32(0, v);
		return this.add(`F${v}`, () => [4, ...new Uint8Array(b.buffer)]);
	}
	long(v) {
		const b = new DataView(new ArrayBuffer(8));
		b.setBigInt64(0, BigInt(v));
		return this.add(`J${v}`, () => [5, ...new Uint8Array(b.buffer)], true);
	}
	double(v) {
		const b = new DataView(new ArrayBuffer(8));
		b.setFloat64(0, v);
		return this.add(`D${v}`, () => [6, ...new Uint8Array(b.buffer)], true);
	}
	nat(n, d) {
		const a = this.utf8(n);
		const b = this.utf8(d);
		return this.add(`N${n}:${d}`, () => [12, a >> 8, a & 255, b >> 8, b & 255]);
	}
	ref(tag, c, n, d) {
		const ci = this.cls(c);
		const ni = this.nat(n, d);
		return this.add(`R${tag}${c}.${n}:${d}`, () => [tag, ci >> 8, ci & 255, ni >> 8, ni & 255]);
	}
	handle(kind, idx) {
		return this.add(`H${kind}:${idx}`, () => [15, kind, idx >> 8, idx & 255]);
	}
	mtype(d) {
		const u = this.utf8(d);
		return this.add(`T${d}`, () => [16, u >> 8, u & 255]);
	}
	// lambda: invokedynamic through LambdaMetafactory.metafactory to a static impl method
	lambda(samName, indyDesc, samDesc, implCls, implName, implDesc, implKind = 6) {
		const mf = this.ref(
			10,
			'java/lang/invoke/LambdaMetafactory',
			'metafactory',
			'(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodHandle;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/CallSite;'
		);
		const bsm = this.handle(6, mf);
		const impl = this.handle(implKind, this.ref(implKind === 9 ? 11 : 10, implCls, implName, implDesc));
		const st = this.mtype(samDesc);
		this.bsms.push([bsm, st, impl, st]);
		const bi = this.bsms.length - 1;
		const ni = this.nat(samName, indyDesc);
		return this.add(`Y${bi}`, () => [18, bi >> 8, bi & 255, ni >> 8, ni & 255]);
	}
	field(flags, name, desc) {
		this.fields.push([flags, this.utf8(name), this.utf8(desc)]);
	}
	method(flags, name, desc, insns, { locals = 16, stack = 32, ex = [] } = {}) {
		const code = this.assemble(insns);
		const exTable = ex.map(([s, e, h, t]) => [code.labels[s], code.labels[e], code.labels[h], t ? this.cls(t) : 0]);
		this.methods.push([flags, this.utf8(name), this.utf8(desc), code.bytes, stack, locals, exTable]);
	}
	assemble(insns) {
		const out = [];
		const labels = {};
		const fix = [];
		const u2 = (v) => out.push((v >> 8) & 255, v & 255);
		const u4 = (v) => out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
		const local = (base, idx, short) => {
			if (idx <= 3 && short !== undefined) out.push(short + idx);
			else if (idx < 256) out.push(base, idx);
			else out.push(OP.wide, base, idx >> 8, idx & 255);
		};
		for (const ins of insns) {
			const [op, ...a] = Array.isArray(ins) ? ins : [ins];
			const pc = out.length;
			if (op === 'label') {
				labels[a[0]] = pc;
				continue;
			}
			if (op === 'iconst') {
				const v = a[0];
				if (v >= -1 && v <= 5) out.push(OP.iconst_0 + v);
				else if (v >= -128 && v < 128) out.push(OP.bipush, v & 255);
				else if (v >= -32768 && v < 32768) out.push(OP.sipush, (v >> 8) & 255, v & 255);
				else {
					out.push(OP.ldc_w);
					u2(this.int(v));
				}
				continue;
			}
			if (op === 'ldc' || op === 'ldc_f' || op === 'ldc_class') {
				const i = op === 'ldc' ? this.str(a[0]) : op === 'ldc_f' ? this.float(a[0]) : this.cls(a[0]);
				if (i < 256) out.push(OP.ldc, i);
				else {
					out.push(OP.ldc_w);
					u2(i);
				}
				continue;
			}
			if (op === 'ldc_l' || op === 'ldc_d') {
				out.push(OP.ldc2_w);
				u2(op === 'ldc_l' ? this.long(a[0]) : this.double(a[0]));
				continue;
			}
			const loadStore = { iload: 0x15, lload: 0x16, fload: 0x17, dload: 0x18, aload: 0x19, istore: 0x36, lstore: 0x37, fstore: 0x38, dstore: 0x39, astore: 0x3a };
			if (op in loadStore) {
				const base = loadStore[op];
				const short = base < 0x36 ? 0x1a + (base - 0x15) * 4 : 0x3b + (base - 0x36) * 4;
				local(base, a[0], short);
				continue;
			}
			if (op === 'iinc') {
				if (a[0] < 256 && a[1] >= -128 && a[1] < 128) out.push(OP.iinc, a[0], a[1] & 255);
				else {
					out.push(OP.wide, OP.iinc);
					u2(a[0]);
					u2(a[1] & 0xffff);
				}
				continue;
			}
			if (BRANCH.has(op) || op === 'goto_w') {
				out.push(OP[op]);
				fix.push([out.length, pc, a[0], op === 'goto_w' ? 4 : 2]);
				if (op === 'goto_w') u4(0);
				else u2(0);
				continue;
			}
			if (op === 'tableswitch' || op === 'lookupswitch') {
				out.push(OP[op]);
				while (out.length % 4 !== 0) out.push(0);
				if (op === 'tableswitch') {
					const [low, high, def, targets] = a;
					fix.push([out.length, pc, def, 4]);
					u4(0);
					u4(low);
					u4(high);
					for (const t of targets) {
						fix.push([out.length, pc, t, 4]);
						u4(0);
					}
				} else {
					const [def, pairs] = a;
					fix.push([out.length, pc, def, 4]);
					u4(0);
					u4(pairs.length);
					for (const [k, t] of [...pairs].sort((x, y) => x[0] - y[0])) {
						u4(k);
						fix.push([out.length, pc, t, 4]);
						u4(0);
					}
				}
				continue;
			}
			if (['getstatic', 'putstatic', 'getfield', 'putfield'].includes(op)) {
				out.push(OP[op]);
				u2(this.ref(9, a[0], a[1], a[2]));
				continue;
			}
			if (['invokevirtual', 'invokespecial', 'invokestatic'].includes(op)) {
				out.push(OP[op]);
				u2(this.ref(a[3] ? 11 : 10, a[0], a[1], a[2]));
				continue;
			}
			if (op === 'invokeinterface') {
				out.push(OP.invokeinterface);
				u2(this.ref(11, a[0], a[1], a[2]));
				let n = 1;
				const d = a[2];
				for (let i = 1; d[i] !== ')'; i++) {
					if (d[i] === 'J' || d[i] === 'D') n += 2;
					else {
						n += 1;
						while (d[i] === '[') i++;
						if (d[i] === 'L') i = d.indexOf(';', i);
					}
				}
				out.push(n, 0);
				continue;
			}
			if (op === 'invokedynamic') {
				out.push(OP.invokedynamic);
				u2(a[0]);
				out.push(0, 0);
				continue;
			}
			if (['new', 'anewarray', 'checkcast', 'instanceof'].includes(op)) {
				out.push(OP[op]);
				u2(this.cls(a[0]));
				continue;
			}
			if (op === 'newarray') {
				out.push(OP.newarray, ATYPE[a[0]]);
				continue;
			}
			if (op === 'multianewarray') {
				out.push(OP.multianewarray);
				u2(this.cls(a[0]));
				out.push(a[1]);
				continue;
			}
			if (!(op in OP)) throw new Error(`unknown op ${op}`);
			out.push(OP[op]);
		}
		for (const [at, pc, label, size] of fix) {
			if (!(label in labels)) throw new Error(`unknown label ${label}`);
			const off = labels[label] - pc;
			if (size === 2) {
				out[at] = (off >> 8) & 255;
				out[at + 1] = off & 255;
			} else {
				out[at] = (off >>> 24) & 255;
				out[at + 1] = (off >>> 16) & 255;
				out[at + 2] = (off >>> 8) & 255;
				out[at + 3] = off & 255;
			}
		}
		return { bytes: out, labels };
	}
	build() {
		const codeIdx = this.utf8('Code');
		const bsmIdx = this.bsms.length ? this.utf8('BootstrapMethods') : 0;
		const pool = this.cp.map((e) => (typeof e === 'function' ? e() : e));
		const out = [];
		const u2 = (v) => out.push((v >> 8) & 255, v & 255);
		const u4 = (v) => out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
		u4(0xcafebabe);
		u2(0);
		u2(52);
		u2(pool.length);
		for (let i = 1; i < pool.length; i++) if (pool[i]) out.push(...pool[i]);
		u2(0x21);
		u2(this.thisIdx);
		u2(this.superIdx);
		u2(this.ifaces.length);
		this.ifaces.forEach(u2);
		u2(this.fields.length);
		for (const [f, n, d] of this.fields) {
			u2(f);
			u2(n);
			u2(d);
			u2(0);
		}
		u2(this.methods.length);
		for (const [f, n, d, code, stack, locals, ex] of this.methods) {
			u2(f);
			u2(n);
			u2(d);
			if (f & 0x0500) {
				u2(0);
				continue;
			}
			u2(1);
			u2(codeIdx);
			u4(12 + code.length + ex.length * 8);
			u2(stack);
			u2(locals);
			u4(code.length);
			out.push(...code);
			u2(ex.length);
			for (const e of ex) e.forEach(u2);
			u2(0);
		}
		if (this.bsms.length) {
			u2(1);
			u2(bsmIdx);
			let len = 2;
			for (const b of this.bsms) len += 2 + 2 + (b.length - 1) * 2;
			u4(len);
			u2(this.bsms.length);
			for (const [ref, ...args] of this.bsms) {
				u2(ref);
				u2(args.length);
				args.forEach(u2);
			}
		} else u2(0);
		return new Uint8Array(out);
	}
}
