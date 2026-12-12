// Test programs for the vibe-clr differential (tooling/clr-diff.mjs). Each entry builds one
// managed .exe with src/nt/clr/peBuilder.ts; output goes through System.Console so the TS
// and Rust CLRs can be compared line by line. Methods called before they are defined (or
// across types) go through MemberRefs whose parent is the TypeDef, which both CLRs bind by
// name and signature.

const { AssemblyBuilder, T, TA, MA, FA } = await import('../src/nt/clr/peBuilder.ts');

const PUB_STATIC = MA.Public | MA.Static | MA.HideBySig;
const PUB_INST = MA.Public | MA.HideBySig;
const CTOR = MA.Public | MA.HideBySig | MA.SpecialName | MA.RTSpecialName;
const VIRT_NEW = MA.Public | MA.HideBySig | MA.Virtual | MA.NewSlot;
const VIRT_OVR = MA.Public | MA.HideBySig | MA.Virtual;
const IFACE_IMPL = MA.Public | MA.HideBySig | MA.Virtual | MA.NewSlot | 0x20;
const ABSTRACT = MA.Public | MA.HideBySig | MA.Virtual | MA.NewSlot | MA.Abstract;

// common member references of one assembly
function refs(ab) {
	const con = ab.ref('System.Console');
	const obj = ab.ref('System.Object');
	const str = ab.ref('System.String');
	const wl = (t) => ab.memberRef(con, 'WriteLine', { ret: T.void, params: [t] });
	return {
		ab,
		obj,
		str,
		con,
		wlS: wl(T.string),
		wlI: wl(T.i4),
		wlL: wl(T.i8),
		wlD: wl(T.r8),
		wlF: wl(T.r4),
		wlB: wl(T.bool),
		wlC: wl(T.char),
		wlO: wl(T.object),
		wlU: wl(T.u4),
		wlUL: wl(T.u8),
		wlFmt1: ab.memberRef(con, 'WriteLine', { ret: T.void, params: [T.string, T.object] }),
		wlFmt2: ab.memberRef(con, 'WriteLine', { ret: T.void, params: [T.string, T.object, T.object] }),
		write: ab.memberRef(con, 'Write', { ret: T.void, params: [T.string] }),
		objCtor: ab.memberRef(obj, '.ctor', { instance: true, ret: T.void, params: [] }),
		concat2: ab.memberRef(str, 'Concat', { ret: T.string, params: [T.string, T.string] }),
		concat3: ab.memberRef(str, 'Concat', { ret: T.string, params: [T.string, T.string, T.string] }),
		concatO2: ab.memberRef(str, 'Concat', { ret: T.string, params: [T.object, T.object] }),
		getMessage: ab.memberRef(ab.ref('System.Exception'), 'get_Message', { instance: true, ret: T.string, params: [] }),
		toStr: ab.memberRef(obj, 'ToString', { instance: true, ret: T.string, params: [] }),
	};
}

// TypeSpec from raw signature bytes (peBuilder's SigType has no general ARRAY form)
function rawTypeSpec(ab, bytes) {
	ab.typeSpecs.push(bytes);
	return ((0x1b << 24) | ab.typeSpecs.length) >>> 0;
}

function program(name, fill) {
	const ab = new AssemblyBuilder(name);
	const r = refs(ab);
	const prog = ab.typeDef({ name: 'Program', extends: r.obj });
	const main = fill(ab, r, prog);
	ab.setEntryPoint(main);
	return ab.build();
}

// print "label=" + value where `emit` leaves a value of signature type `t` on the stack
function show(il, r, label, emit, t, boxTok) {
	il.ldstr(`${label}=`);
	emit(il);
	if (t === T.string) il.op('call', r.concat2);
	else {
		il.op('box', boxTok);
		il.op('call', r.concatO2);
	}
	il.op('call', r.wlS);
}

function arith() {
	return program('Arith', (ab, r, prog) => {
		const i4 = ab.ref('System.Int32');
		const i8 = ab.ref('System.Int64');
		const r8 = ab.ref('System.Double');
		const u4 = ab.ref('System.UInt32');
		const math = ab.ref('System.Math');
		const sqrt = ab.memberRef(math, 'Sqrt', { ret: T.r8, params: [T.r8] });
		const pow = ab.memberRef(math, 'Pow', { ret: T.r8, params: [T.r8, T.r8] });
		const round = ab.memberRef(math, 'Round', { ret: T.r8, params: [T.r8] });
		const floor = ab.memberRef(math, 'Floor', { ret: T.r8, params: [T.r8] });
		const abs = ab.memberRef(math, 'Abs', { ret: T.i4, params: [T.i4] });
		const maxD = ab.memberRef(math, 'Max', { ret: T.r8, params: [T.r8, T.r8] });
		const i4ToS = ab.memberRef(i4, 'ToString', { instance: true, ret: T.string, params: [T.string] });
		const r8ToS = ab.memberRef(r8, 'ToString', { instance: true, ret: T.string, params: [T.string] });
		const parse = ab.memberRef(i4, 'Parse', { ret: T.i4, params: [T.string] });
		const tryParse = ab.memberRef(i4, 'TryParse', { ret: T.bool, params: [T.string, T.ref(T.i4)] });
		const dparse = ab.memberRef(r8, 'Parse', { ret: T.r8, params: [T.string] });
		return prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.i4, T.r8, T.i8],
			body: (il) => {
				const I = (label, f) => show(il, r, label, f, T.i4, i4);
				const L = (label, f) => show(il, r, label, f, T.i8, i8);
				const D = (label, f) => show(il, r, label, f, T.r8, r8);
				I('add_wrap', (x) => x.ldc(2147483647).ldc(1).op('add'));
				I('div', (x) => x.ldc(-7).ldc(2).op('div'));
				I('rem', (x) => x.ldc(-7).ldc(2).op('rem'));
				I('div_un', (x) => x.ldc(-7).ldc(2).op('div.un'));
				I('rem_un', (x) => x.ldc(-7).ldc(3).op('rem.un'));
				I('shl', (x) => x.ldc(1).ldc(33).op('shl'));
				I('shr', (x) => x.ldc(-16).ldc(2).op('shr'));
				I('shr_un', (x) => x.ldc(-16).ldc(28).op('shr.un'));
				I('mul', (x) => x.ldc(123456789).ldc(987654321).op('mul'));
				I('neg', (x) => x.ldc(-2147483648).op('neg'));
				I('not', (x) => x.ldc(5).op('not'));
				I('xor', (x) => x.ldc(0x5a5a).ldc(0x0ff0).op('xor'));
				L('lmul', (x) => x.op('ldc.i8', 123456789123n).op('ldc.i8', 987654321987n).op('mul'));
				L('ldiv', (x) => x.op('ldc.i8', -9000000000000000000n).op('ldc.i8', 7n).op('div'));
				L('lrem', (x) => x.op('ldc.i8', -9000000000000000000n).op('ldc.i8', 7n).op('rem'));
				L('lshl', (x) => x.op('ldc.i8', 1n).ldc(65).op('shl'));
				L('lshr_un', (x) => x.op('ldc.i8', -1n).ldc(60).op('shr.un'));
				L('conv_i8', (x) => x.ldc(-5).op('conv.i8'));
				L('conv_u8', (x) => x.ldc(-5).op('conv.u8'));
				I('conv_l_i4', (x) => x.op('ldc.i8', 0x1234567890n).op('conv.i4'));
				I('conv_r_i4', (x) => x.op('ldc.r8', -3.9).op('conv.i4'));
				I('conv_big_i4', (x) => x.op('ldc.r8', 1e20).op('conv.i4'));
				I('conv_nan_i4', (x) => x.op('ldc.r8', NaN).op('conv.i4'));
				I('conv_u1', (x) => x.ldc(300).op('conv.u1'));
				I('conv_i2', (x) => x.ldc(70000).op('conv.i2'));
				L('conv_r_i8', (x) => x.op('ldc.r8', -1e30).op('conv.i8'));
				D('d_third', (x) => x.op('ldc.r8', 1).op('ldc.r8', 3).op('div'));
				D('d_sum', (x) => x.op('ldc.r8', 0.1).op('ldc.r8', 0.2).op('add'));
				D('d_rem', (x) => x.op('ldc.r8', 10.5).op('ldc.r8', 3).op('rem'));
				D('d_big', (x) => x.op('ldc.r8', 1e21).op('ldc.r8', 3).op('mul'));
				D('d_small', (x) => x.op('ldc.r8', 1).op('ldc.r8', 3e7).op('div'));
				D('d_r4', (x) => x.op('ldc.r8', 0.1).op('conv.r4').op('conv.r8'));
				D('d_un', (x) => x.ldc(-1).op('conv.r.un'));
				D('sqrt2', (x) => x.op('ldc.r8', 2).op('call', sqrt));
				D('pow', (x) => x.op('ldc.r8', 2).op('ldc.r8', 0.5).op('call', pow));
				D('round25', (x) => x.op('ldc.r8', 2.5).op('call', round));
				D('round35', (x) => x.op('ldc.r8', 3.5).op('call', round));
				D('floor', (x) => x.op('ldc.r8', -1.5).op('call', floor));
				D('max_nan', (x) => x.op('ldc.r8', 1).op('ldc.r8', NaN).op('call', maxD));
				I('abs', (x) => x.ldc(-17).op('call', abs));
				I('nan_eq', (x) => x.op('ldc.r8', NaN).op('ldc.r8', NaN).op('ceq'));
				I('nan_cgt_un', (x) => x.op('ldc.r8', NaN).op('ldc.r8', 1).op('cgt.un'));
				I('clt_un', (x) => x.ldc(-1).ldc(1).op('clt.un'));
				il.op('ldc.r8', 1.5).op('call', r.wlD);
				il.op('ldc.r8', 123456789012345.67).op('call', r.wlD);
				il.op('ldc.r8', -0.000012345).op('call', r.wlD);
				il.op('ldc.r4', 3.14159274).op('call', r.wlF);
				il.ldc(-1).op('call', r.wlU);
				il.op('ldc.i8', -1n).op('call', r.wlUL);
				il.ldc(1).op('call', r.wlB);
				il.ldc(65).op('call', r.wlC);
				// formatted ToString on a local
				const fmtI = (v, f) => il.ldc(v).op('stloc.0').op('ldloca.s', 0).ldstr(f).op('call', i4ToS).op('call', r.wlS);
				const fmtD = (v, f) => il.op('ldc.r8', v).op('stloc.1').op('ldloca.s', 1).ldstr(f).op('call', r8ToS).op('call', r.wlS);
				fmtI(255, 'X8');
				fmtI(-1, 'x');
				fmtI(1234567, 'N0');
				fmtI(42, 'D5');
				fmtI(1234567, '#,##0');
				fmtI(-5, 'C');
				fmtD(3.14159, 'F2');
				fmtD(2.5, 'F0');
				fmtD(1234.5678, 'N2');
				fmtD(0.1234, 'P1');
				fmtD(12345.678, 'E3');
				fmtD(0.5, '0.00');
				fmtD(-0.004, '0.00');
				fmtD(1.0 / 3, 'R');
				fmtD(123.456, 'G4');
				I('parse', (x) => x.ldstr('  -42 ').op('call', parse));
				I('tryparse', (x) => x.ldstr('12x').op('ldloca.s', 0).op('call', tryParse));
				D('dparse', (x) => x.ldstr('1.5e3').op('call', dparse));
				// overflow and divide by zero
				const tryCatch = (label, emit) => {
					const t0 = `${label}_t0`;
					const t1 = `${label}_t1`;
					const h1 = `${label}_h1`;
					const end = `${label}_end`;
					il.label(t0);
					emit(il);
					il.op('pop').ldstr(`${label}: no exception`).op('call', r.wlS).op('leave', end);
					il.label(t1);
					il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', end);
					il.label(h1);
					il.label(end);
					il.clause({ kind: 'catch', tryStart: t0, tryEnd: t1, handlerStart: t1, handlerEnd: h1, catchType: ab.ref('System.Exception') });
				};
				tryCatch('mulovf', (x) => x.ldc(65536).ldc(65536).op('mul.ovf'));
				tryCatch('addovfun', (x) => x.ldc(-1).ldc(1).op('add.ovf.un'));
				tryCatch('div0', (x) => x.ldc(1).ldc(0).op('div'));
				tryCatch('minDiv', (x) => x.ldc(-2147483648).ldc(-1).op('div'));
				tryCatch('convovf', (x) => x.op('ldc.r8', 3e9).op('conv.ovf.i4'));
				tryCatch('convovfu', (x) => x.ldc(-1).op('conv.ovf.u4'));
				tryCatch('ckfinite', (x) => x.op('ldc.r8', Infinity).op('ckfinite').op('conv.i4'));
				tryCatch('parsebad', (x) => x.ldstr('abc').op('call', parse));
				tryCatch('parseovf', (x) => x.ldstr('99999999999').op('call', parse));
				il.op('ret');
			},
		});
	});
}

function objects() {
	return program('Objects', (ab, r, prog) => {
		const animalTok = 0x02000003;
		const dogTok = 0x02000004;
		const pointTok = 0x02000005;
		const shapeTok = 0x02000006;
		const sqTok = 0x02000007;
		const speak = ab.memberRef(animalTok, 'Speak', { instance: true, ret: T.string, params: [] });
		const getName = ab.memberRef(animalTok, 'get_Name', { instance: true, ret: T.string, params: [] });
		const animalCtor = ab.memberRef(animalTok, '.ctor', { instance: true, ret: T.void, params: [T.string] });
		const dogCtor = ab.memberRef(dogTok, '.ctor', { instance: true, ret: T.void, params: [T.string] });
		const count = ab.fieldRef(animalTok, 'Count', T.i4);
		const pointCtor = ab.memberRef(pointTok, '.ctor', { instance: true, ret: T.void, params: [T.i4, T.i4] });
		const px = ab.fieldRef(pointTok, 'X', T.i4);
		const area = ab.memberRef(shapeTok, 'Area', { instance: true, ret: T.i4, params: [] });
		const sqCtor = ab.memberRef(sqTok, '.ctor', { instance: true, ret: T.void, params: [T.i4] });
		const hash = ab.memberRef(r.obj, 'GetHashCode', { instance: true, ret: T.i4, params: [] });
		const getType = ab.memberRef(r.obj, 'GetType', { instance: true, ret: T.cls(ab.ref('System.Type')), params: [] });
		const typeName = ab.memberRef(ab.ref('System.Type'), 'get_FullName', { instance: true, ret: T.string, params: [] });
		const main = prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.cls(animalTok), T.vt(pointTok), T.vt(pointTok), T.object],
			body: (il) => {
				il.ldstr('generic').op('newobj', animalCtor).op('stloc.0');
				il.op('ldloc.0').op('callvirt', speak).op('call', r.wlS);
				il.ldstr('Rex').op('newobj', dogCtor).op('stloc.0');
				il.op('ldloc.0').op('callvirt', speak).op('call', r.wlS);
				il.op('ldloc.0').op('callvirt', getName).op('call', r.wlS);
				il.op('ldloc.0').op('call', r.wlO);
				il.op('ldloc.0').op('callvirt', getType).op('callvirt', typeName).op('call', r.wlS);
				il.op('ldsfld', count).op('call', r.wlI);
				il.op('ldloc.0').op('isinst', dogTok).op('ldnull').op('cgt.un').op('call', r.wlB);
				il.op('ldloc.0').op('isinst', shapeTok).op('ldnull').op('cgt.un').op('call', r.wlB);
				// struct copy semantics
				il.op('ldloca.s', 1).ldc(3).ldc(4).op('call', pointCtor);
				il.op('ldloc.1').op('stloc.2');
				il.op('ldloca.s', 2).ldc(99).op('stfld', px);
				il.op('ldloc.1').op('box', pointTok).op('call', r.wlO);
				il.op('ldloc.2').op('box', pointTok).op('call', r.wlO);
				// boxing then mutating the local leaves the box alone
				il.op('ldloc.1').op('box', pointTok).op('stloc.3');
				il.op('ldloca.s', 1).ldc(7).op('stfld', px);
				il.op('ldloc.3').op('call', r.wlO);
				il.op('ldloc.3').op('unbox.any', pointTok).op('stloc.2');
				il.op('ldloca.s', 2).op('ldfld', px).op('call', r.wlI);
				// interface dispatch
				il.ldc(5).op('newobj', sqCtor).op('callvirt', area).op('call', r.wlI);
				il.ldc(7).op('box', ab.ref('System.Int32')).op('callvirt', r.toStr).op('call', r.wlS);
				il.ldstr('abc').op('callvirt', hash).op('call', r.wlI);
				il.op('ret');
			},
		});
		// Animal (TypeDef 3)
		const animal = ab.typeDef({ name: 'Animal', extends: r.obj });
		animal.field('name', T.string, FA.Private);
		animal.field('Count', T.i4, FA.Public | FA.Static);
		animal.method({
			name: '.ctor',
			flags: CTOR,
			sig: { instance: true, ret: T.void, params: [T.string] },
			body: (il) => il.op('ldarg.0').op('call', r.objCtor).op('ldarg.0').op('ldarg.1').op('stfld', ab.fieldRef(animalTok, 'name', T.string)).op('ldsfld', count).ldc(1).op('add').op('stsfld', count).op('ret'),
		});
		animal.method({ name: 'Speak', flags: VIRT_NEW, sig: { instance: true, ret: T.string, params: [] }, body: (il) => il.ldstr('...').op('ret') });
		animal.method({ name: 'get_Name', flags: PUB_INST | MA.SpecialName, sig: { instance: true, ret: T.string, params: [] }, body: (il) => il.op('ldarg.0').op('ldfld', ab.fieldRef(animalTok, 'name', T.string)).op('ret') });
		animal.method({ name: 'ToString', flags: VIRT_OVR, sig: { instance: true, ret: T.string, params: [] }, body: (il) => il.ldstr('Animal:').op('ldarg.0').op('call', getName).op('call', r.concat2).op('ret') });
		// Dog : Animal (TypeDef 4)
		const dog = ab.typeDef({ name: 'Dog', extends: animalTok });
		dog.method({ name: '.ctor', flags: CTOR, sig: { instance: true, ret: T.void, params: [T.string] }, body: (il) => il.op('ldarg.0').op('ldarg.1').op('call', animalCtor).op('ret') });
		dog.method({ name: 'Speak', flags: VIRT_OVR, sig: { instance: true, ret: T.string, params: [] }, body: (il) => il.ldstr('Woof from ').op('ldarg.0').op('call', getName).op('call', r.concat2).op('ret') });
		// Point struct (TypeDef 5)
		const point = ab.typeDef({ name: 'Point', flags: 0x00100109, extends: ab.ref('System.ValueType') });
		point.field('X', T.i4, FA.Public);
		point.field('Y', T.i4, FA.Public);
		const py = ab.fieldRef(pointTok, 'Y', T.i4);
		point.method({ name: '.ctor', flags: CTOR, sig: { instance: true, ret: T.void, params: [T.i4, T.i4] }, body: (il) => il.op('ldarg.0').op('ldarg.1').op('stfld', px).op('ldarg.0').op('ldarg.2').op('stfld', py).op('ret') });
		point.method({
			name: 'ToString',
			flags: VIRT_OVR,
			sig: { instance: true, ret: T.string, params: [] },
			body: (il) => il.ldstr('({0}, {1})').op('ldarg.0').op('ldfld', px).op('box', ab.ref('System.Int32')).op('ldarg.0').op('ldfld', py).op('box', ab.ref('System.Int32')).op('call', ab.memberRef(r.str, 'Format', { ret: T.string, params: [T.string, T.object, T.object] })).op('ret'),
		});
		// IShape (TypeDef 6)
		const shape = ab.typeDef({ name: 'IShape', flags: TA.Interface | TA.Abstract | TA.Public });
		shape.method({ name: 'Area', flags: ABSTRACT, sig: { instance: true, ret: T.i4, params: [] } });
		// Square : IShape (TypeDef 7)
		const sq = ab.typeDef({ name: 'Square', extends: r.obj });
		sq.implements(shapeTok);
		sq.field('side', T.i4, FA.Private);
		const side = ab.fieldRef(sqTok, 'side', T.i4);
		sq.method({ name: '.ctor', flags: CTOR, sig: { instance: true, ret: T.void, params: [T.i4] }, body: (il) => il.op('ldarg.0').op('call', r.objCtor).op('ldarg.0').op('ldarg.1').op('stfld', side).op('ret') });
		sq.method({ name: 'Area', flags: IFACE_IMPL, sig: { instance: true, ret: T.i4, params: [] }, body: (il) => il.op('ldarg.0').op('ldfld', side).op('dup').op('mul').op('ret') });
		return main;
	});
}

function arrays() {
	return program('Arrays', (ab, r, prog) => {
		const arr = ab.ref('System.Array');
		const i4 = ab.ref('System.Int32');
		const sortI = ab.memberRef(arr, 'Sort', { ret: T.void, params: [T.cls(arr)] });
		const reverse = ab.memberRef(arr, 'Reverse', { ret: T.void, params: [T.cls(arr)] });
		const indexOf = ab.methodSpec(ab.memberRef(arr, 'IndexOf', { generic: 1, ret: T.i4, params: [T.arr(T.mvar(0)), T.mvar(0)] }), [T.i4]);
		const join = ab.memberRef(r.str, 'Join', { ret: T.string, params: [T.string, T.arr(T.string)] });
		const copy = ab.memberRef(arr, 'Copy', { ret: T.void, params: [T.cls(arr), T.cls(arr), T.i4] });
		return prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.arr(T.i4), T.i4, T.arr(T.string), T.object, T.i4, T.arr(T.r8)],
			body: (il) => {
				il.ldc(8).op('newarr', i4).op('stloc.0');
				// a[i] = (i * 7919) % 31
				il.ldc(0).op('stloc.1').label('fill');
				il.op('ldloc.0').op('ldloc.1').op('ldloc.1').ldc(7919).op('mul').ldc(31).op('rem').op('stelem.i4');
				il.op('ldloc.1').ldc(1).op('add').op('dup').op('stloc.1').ldc(8).op('blt', 'fill');
				il.op('ldloc.0').op('call', sortI);
				il.ldc(0).op('stloc.1').label('pr');
				il.op('ldloc.0').op('ldloc.1').op('ldelem.i4').op('call', r.wlI);
				il.op('ldloc.1').ldc(1).op('add').op('dup').op('stloc.1').op('ldloc.0').op('ldlen').op('conv.i4').op('blt', 'pr');
				il.op('ldloc.0').ldc(23).op('call', indexOf).op('call', r.wlI);
				il.op('ldloc.0').op('call', reverse);
				il.op('ldloc.0').ldc(0).op('ldelem.i4').op('call', r.wlI);
				// ldelema
				il.op('ldloc.0').ldc(2).op('ldelema', i4).op('dup').op('ldind.i4').ldc(1000).op('add').op('stind.i4');
				il.op('ldloc.0').ldc(2).op('ldelem.i4').op('call', r.wlI);
				// strings
				il.ldc(3).op('newarr', r.str).op('stloc.2');
				il.op('ldloc.2').ldc(0).ldstr('pear').op('stelem.ref');
				il.op('ldloc.2').ldc(1).ldstr('Apple').op('stelem.ref');
				il.op('ldloc.2').ldc(2).ldstr('banana').op('stelem.ref');
				il.op('ldloc.2').op('call', sortI);
				il.ldstr(', ').op('ldloc.2').op('call', join).op('call', r.wlS);
				// array covariance check: storing an object into string[] throws
				il.label('t0');
				il.op('ldloc.2').op('stloc.3');
				il.op('ldloc.3').op('castclass', ab.typeSpec(T.arr(T.object))).ldc(0).ldc(5).op('box', i4).op('stelem.ref');
				il.op('leave', 'after');
				il.label('t1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'after');
				il.label('t2');
				il.label('after');
				il.clause({ kind: 'catch', tryStart: 't0', tryEnd: 't1', handlerStart: 't1', handlerEnd: 't2', catchType: ab.ref('System.ArrayTypeMismatchException') });
				// out of range
				il.label('u0');
				il.op('ldloc.0').ldc(8).op('ldelem.i4').op('pop').op('leave', 'after2');
				il.label('u1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'after2');
				il.label('u2');
				il.label('after2');
				il.clause({ kind: 'catch', tryStart: 'u0', tryEnd: 'u1', handlerStart: 'u1', handlerEnd: 'u2', catchType: ab.ref('System.IndexOutOfRangeException') });
				// doubles and Array.Copy
				il.ldc(3).op('newarr', ab.ref('System.Double')).op('stloc.s', 5);
				il.op('ldloc.s', 5).ldc(1).op('ldc.r8', 2.75).op('stelem.r8');
				il.op('ldloc.s', 5).ldc(1).op('ldelem.r8').op('call', r.wlD);
				il.ldc(4).op('newarr', i4).op('dup').op('stloc.s', 3).op('pop');
				il.op('ldloc.0').op('ldloc.s', 3).op('castclass', arr).ldc(3).op('call', copy);
				il.op('ldloc.s', 3).op('castclass', ab.typeSpec(T.arr(T.i4))).ldc(1).op('ldelem.i4').op('call', r.wlI);
				il.op('ret');
			},
		});
	});
}

// multi-dimensional arrays: newobj on the array type's .ctor, Get / Set / Address
function mdarray() {
	return program('MdArray', (ab, r, prog) => {
		const arr = ab.ref('System.Array');
		const md = rawTypeSpec(ab, [0x14, 0x08, 2, 0, 0]);
		const mdCtor = ab.memberRef(md, '.ctor', { instance: true, ret: T.void, params: [T.i4, T.i4] });
		const mdSet = ab.memberRef(md, 'Set', { instance: true, ret: T.void, params: [T.i4, T.i4, T.i4] });
		const mdGet = ab.memberRef(md, 'Get', { instance: true, ret: T.i4, params: [T.i4, T.i4] });
		const mdAddr = ab.memberRef(md, 'Address', { instance: true, ret: T.ref(T.i4), params: [T.i4, T.i4] });
		const getLen = ab.memberRef(arr, 'GetLength', { instance: true, ret: T.i4, params: [T.i4] });
		return prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.object],
			body: (il) => {
				il.ldc(3).ldc(4).op('newobj', mdCtor).op('stloc.0');
				il.op('ldloc.0').op('castclass', md).ldc(2).ldc(3).ldc(23).op('call', mdSet);
				il.op('ldloc.0').op('castclass', md).ldc(2).ldc(3).op('call', mdAddr).op('dup').op('ldind.i4').ldc(100).op('add').op('stind.i4');
				il.op('ldloc.0').op('castclass', md).ldc(2).ldc(3).op('call', mdGet).op('call', r.wlI);
				il.op('ldloc.0').op('castclass', md).ldc(1).op('callvirt', getLen).op('call', r.wlI);
				il.op('ldloc.0').op('castclass', arr).op('ldlen').op('conv.i4').op('call', r.wlI);
				il.op('ldloc.0').op('call', r.wlO);
				il.op('ret');
			},
		});
	});
}

// static constructors, P/Invoke without a host, structs behind interfaces, typeof, Nullable,
// instance delegates, switch, byref parameters, stackalloc, interned literals, Environment.Exit
function misc() {
	return program('Misc', (ab, r, prog) => {
		const cfgTok = 0x02000003;
		const valTok = 0x02000004;
		const ifTok = 0x02000005;
		const i4 = ab.ref('System.Int32');
		const typeT = ab.ref('System.Type');
		const getTFH = ab.memberRef(typeT, 'GetTypeFromHandle', { ret: T.cls(typeT), params: [T.vt(ab.ref('System.RuntimeTypeHandle'))] });
		const tFull = ab.memberRef(typeT, 'get_FullName', { instance: true, ret: T.string, params: [] });
		const tName = ab.memberRef(typeT, 'get_Name', { instance: true, ret: T.string, params: [] });
		const tIsVT = ab.memberRef(typeT, 'get_IsValueType', { instance: true, ret: T.bool, params: [] });
		const nul = ab.ref('System.Nullable`1');
		const nulI = ab.typeSpec(T.ginst(nul, [T.i4], true));
		const nulCtor = ab.memberRef(nulI, '.ctor', { instance: true, ret: T.void, params: [T.tvar(0)] });
		const nulHas = ab.memberRef(nulI, 'get_HasValue', { instance: true, ret: T.bool, params: [] });
		const nulVal = ab.memberRef(nulI, 'GetValueOrDefault', { instance: true, ret: T.tvar(0), params: [] });
		const cfgValue = ab.fieldRef(cfgTok, 'Value', T.i4);
		const beep = ab.memberRef(0x02000002, 'Beep', { ret: T.i4, params: [T.i4] });
		const bump = ab.memberRef(0x02000002, 'Bump', { ret: T.void, params: [T.ref(T.i4)] });
		const describe = ab.memberRef(ifTok, 'Describe', { instance: true, ret: T.string, params: [] });
		const valCtor = ab.memberRef(valTok, '.ctor', { instance: true, ret: T.void, params: [T.i4] });
		const funcS = ab.typeSpec(T.ginst(ab.ref('System.Func`1'), [T.string]));
		const funcCtor = ab.memberRef(funcS, '.ctor', { instance: true, ret: T.void, params: [T.object, T.intptr] });
		const funcInv = ab.memberRef(funcS, 'Invoke', { instance: true, ret: T.tvar(0), params: [] });
		const exit = ab.memberRef(ab.ref('System.Environment'), 'Exit', { ret: T.void, params: [T.i4] });
		const cmdArgs = ab.memberRef(ab.ref('System.Environment'), 'GetCommandLineArgs', { ret: T.arr(T.string), params: [] });
		const main = prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.i4, T.ginst(nul, [T.i4], true), T.vt(valTok), T.object],
			body: (il) => {
				il.ldstr('before cctor').op('call', r.wlS);
				il.op('ldsfld', cfgValue).op('call', r.wlI);
				il.op('ldsfld', cfgValue).op('call', r.wlI);
				// P/Invoke with no Win32 host
				il.label('p0');
				il.ldc(750).op('call', beep).op('call', r.wlI).op('leave', 'p3');
				il.label('p1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'p3');
				il.label('p2');
				il.label('p3');
				il.clause({ kind: 'catch', tryStart: 'p0', tryEnd: 'p1', handlerStart: 'p1', handlerEnd: 'p2', catchType: ab.ref('System.Exception') });
				// typeof
				il.op('ldtoken', valTok).op('call', getTFH).op('dup').op('callvirt', tFull).op('call', r.wlS).op('dup').op('callvirt', tName).op('call', r.wlS).op('callvirt', tIsVT).op('call', r.wlB);
				il.op('ldtoken', ab.typeSpec(T.arr(T.string))).op('call', getTFH).op('callvirt', tName).op('call', r.wlS);
				// Nullable<int>
				il.op('ldloca.s', 1).op('call', nulHas).op('call', r.wlB);
				il.op('ldloca.s', 1).ldc(5).op('call', nulCtor);
				il.op('ldloca.s', 1).op('call', nulHas).op('call', r.wlB);
				il.op('ldloca.s', 1).op('call', nulVal).op('call', r.wlI);
				il.op('ldloc.1').op('box', nulI).op('call', r.wlO);
				// struct behind an interface: box, then dispatch
				il.op('ldloca.s', 2).ldc(9).op('call', valCtor);
				il.op('ldloc.2').op('box', valTok).op('dup').op('stloc.3').op('callvirt', describe).op('call', r.wlS);
				il.op('ldloc.3').op('isinst', ifTok).op('ldnull').op('cgt.un').op('call', r.wlB);
				// instance delegate over a boxed struct
				il.op('ldloc.3').op('dup').op('ldvirtftn', describe).op('newobj', funcCtor).op('callvirt', funcInv).op('call', r.wlS);
				// switch
				for (const v of [0, 2, 5]) {
					il.ldc(v).op('switch', [`sw${v}_a`, `sw${v}_b`, `sw${v}_c`]);
					il.ldstr(`switch ${v}: default`).op('br', `sw${v}_e`);
					il.label(`sw${v}_a`).ldstr(`switch ${v}: zero`).op('br', `sw${v}_e`);
					il.label(`sw${v}_b`).ldstr(`switch ${v}: one`).op('br', `sw${v}_e`);
					il.label(`sw${v}_c`).ldstr(`switch ${v}: two`);
					il.label(`sw${v}_e`).op('call', r.wlS);
				}
				// byref parameter
				il.ldc(40).op('stloc.0').op('ldloca.s', 0).op('call', bump).op('ldloca.s', 0).op('call', bump).op('ldloc.0').op('call', r.wlI);
				// stackalloc
				il.label('l0');
				il.ldc(16).op('localloc').op('pop').op('leave', 'l3');
				il.label('l1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'l3');
				il.label('l2');
				il.label('l3');
				il.clause({ kind: 'catch', tryStart: 'l0', tryEnd: 'l1', handlerStart: 'l1', handlerEnd: 'l2', catchType: ab.ref('System.NotSupportedException') });
				// interned literals are the same object
				il.ldstr('lit').ldstr('lit').op('ceq').op('call', r.wlB);
				il.op('call', cmdArgs).op('ldlen').op('conv.i4').op('call', r.wlI);
				il.ldc(5).op('call', exit);
				il.ldstr('not reached').op('call', r.wlS).op('ret');
			},
		});
		prog.method({ name: 'Beep', sig: { ret: T.i4, params: [T.i4] }, pinvoke: { dll: 'kernel32.dll', entry: 'Beep' } });
		prog.method({ name: 'Bump', sig: { ret: T.void, params: [T.ref(T.i4)] }, body: (il) => il.op('ldarg.0').op('dup').op('ldind.i4').ldc(1).op('add').op('stind.i4').op('ret') });
		// Config with a static constructor (TypeDef 3)
		const cfg = ab.typeDef({ name: 'Config', flags: TA.Public, extends: r.obj });
		cfg.field('Value', T.i4, FA.Public | FA.Static);
		cfg.method({ name: '.cctor', flags: MA.Private | MA.Static | MA.HideBySig | MA.SpecialName | MA.RTSpecialName, sig: { ret: T.void, params: [] }, body: (il) => il.ldstr('cctor runs once').op('call', r.wlS).ldc(1234).op('stsfld', cfgValue).op('ret') });
		// Val struct implementing IDescribe (TypeDef 4)
		const val = ab.typeDef({ name: 'Val', flags: 0x00100109, extends: ab.ref('System.ValueType') });
		val.implements(ifTok);
		val.field('n', T.i4, FA.Private);
		const nF = ab.fieldRef(valTok, 'n', T.i4);
		val.method({ name: '.ctor', flags: CTOR, sig: { instance: true, ret: T.void, params: [T.i4] }, body: (il) => il.op('ldarg.0').op('ldarg.1').op('stfld', nF).op('ret') });
		val.method({ name: 'Describe', flags: IFACE_IMPL, sig: { instance: true, ret: T.string, params: [] }, body: (il) => il.ldstr('Val#').op('ldarg.0').op('ldfld', nF).op('box', i4).op('call', r.concatO2).op('ret') });
		// IDescribe (TypeDef 5)
		const idesc = ab.typeDef({ name: 'IDescribe', flags: TA.Interface | TA.Abstract | TA.Public });
		idesc.method({ name: 'Describe', flags: ABSTRACT, sig: { instance: true, ret: T.string, params: [] } });
		return main;
	});
}

function strings() {
	return program('Strings', (ab, r, prog) => {
		const s = r.str;
		const m = (name, ret, params, instance = true) => ab.memberRef(s, name, { instance, ret, params });
		const sb = ab.ref('System.Text.StringBuilder');
		const sbCtor = ab.memberRef(sb, '.ctor', { instance: true, ret: T.void, params: [] });
		const sbAppS = ab.memberRef(sb, 'Append', { instance: true, ret: T.cls(sb), params: [T.string] });
		const sbAppI = ab.memberRef(sb, 'Append', { instance: true, ret: T.cls(sb), params: [T.i4] });
		const sbAppC = ab.memberRef(sb, 'Append', { instance: true, ret: T.cls(sb), params: [T.char] });
		const sbInsert = ab.memberRef(sb, 'Insert', { instance: true, ret: T.cls(sb), params: [T.i4, T.string] });
		const sbLen = ab.memberRef(sb, 'get_Length', { instance: true, ret: T.i4, params: [] });
		const fmt3 = ab.memberRef(s, 'Format', { ret: T.string, params: [T.string, T.object, T.object, T.object] });
		const i4 = ab.ref('System.Int32');
		const r8 = ab.ref('System.Double');
		return prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.string, T.arr(T.string), T.i4, T.cls(sb), T.arr(T.char)],
			body: (il) => {
				il.ldstr('  Hello, World!  ').op('stloc.0');
				il.op('ldloc.0').op('callvirt', m('Trim', T.string, [])).op('stloc.0');
				il.op('ldloc.0').op('call', r.wlS);
				il.op('ldloc.0').op('callvirt', m('get_Length', T.i4, [])).op('call', r.wlI);
				il.op('ldloc.0').op('callvirt', m('ToUpper', T.string, [])).op('call', r.wlS);
				il.op('ldloc.0').op('callvirt', m('ToLower', T.string, [])).op('call', r.wlS);
				il.op('ldloc.0').ldc(7).ldc(5).op('callvirt', m('Substring', T.string, [T.i4, T.i4])).op('call', r.wlS);
				il.op('ldloc.0').ldstr('World').op('callvirt', m('IndexOf', T.i4, [T.string])).op('call', r.wlI);
				il.op('ldloc.0').ldc(111).op('callvirt', m('LastIndexOf', T.i4, [T.char])).op('call', r.wlI);
				il.op('ldloc.0').ldstr('l').ldstr('L').op('callvirt', m('Replace', T.string, [T.string, T.string])).op('call', r.wlS);
				il.op('ldloc.0').ldstr('Hello').op('callvirt', m('StartsWith', T.bool, [T.string])).op('call', r.wlB);
				il.op('ldloc.0').ldstr('xyz').op('callvirt', m('Contains', T.bool, [T.string])).op('call', r.wlB);
				il.op('ldloc.0').ldc(20).ldc(42).op('callvirt', m('PadLeft', T.string, [T.i4, T.char])).op('call', r.wlS);
				il.op('ldloc.0').ldc(16).op('callvirt', m('PadRight', T.string, [T.i4])).ldstr('|').op('call', r.concat2).op('call', r.wlS);
				il.op('ldloc.0').ldc(5).ldstr(' there').op('callvirt', m('Insert', T.string, [T.i4, T.string])).op('call', r.wlS);
				il.op('ldloc.0').ldc(5).op('callvirt', m('Remove', T.string, [T.i4])).op('call', r.wlS);
				il.op('ldloc.0').ldc(4).op('callvirt', m('get_Chars', T.char, [T.i4])).op('call', r.wlC);
				// split and join
				il.ldstr('a,b,,c').ldc(1).op('newarr', ab.ref('System.Char')).op('dup').ldc(0).ldc(44).op('stelem.i2').op('callvirt', m('Split', T.arr(T.string), [T.arr(T.char)])).op('stloc.1');
				il.op('ldloc.1').op('ldlen').op('conv.i4').op('call', r.wlI);
				il.ldstr('|').op('ldloc.1').op('call', m('Join', T.string, [T.string, T.arr(T.string)], false)).op('call', r.wlS);
				il.ldstr('one two  three').op('ldnull').ldc(1).op('callvirt', m('Split', T.arr(T.string), [T.arr(T.char), T.vt(ab.ref('System.StringSplitOptions'))])).op('ldlen').op('conv.i4').op('call', r.wlI);
				// comparisons
				il.ldstr('apple').ldstr('Banana').op('call', m('Compare', T.i4, [T.string, T.string], false)).op('call', r.wlI);
				il.ldstr('apple').ldstr('Apple').op('call', m('Compare', T.i4, [T.string, T.string], false)).op('call', r.wlI);
				il.ldstr('apple').ldstr('Banana').op('call', m('CompareOrdinal', T.i4, [T.string, T.string], false)).op('call', r.wlI);
				il.ldstr('abc').ldstr('ABC').ldc(5).op('call', m('Equals', T.bool, [T.string, T.string, T.vt(ab.ref('System.StringComparison'))], false)).op('call', r.wlB);
				il.ldstr('abc').ldstr('ab').ldstr('c').op('call', r.concat2).op('call', m('op_Equality', T.bool, [T.string, T.string], false)).op('call', r.wlB);
				il.op('ldnull').op('call', m('IsNullOrEmpty', T.bool, [T.string], false)).op('call', r.wlB);
				// format
				il.ldstr('{0,5}|{1,-6}|{2:F3}').ldc(42).op('box', i4).ldstr('ab').op('ldc.r8', Math.PI).op('box', r8).op('call', fmt3).op('call', r.wlS);
				il.ldstr('{{literal}} {0:X4}').ldc(48879).op('box', i4).op('call', r.wlFmt1);
				il.ldstr('x={0} y={1}').ldc(1).op('box', i4).ldstr('two').op('call', r.wlFmt2);
				// StringBuilder
				il.op('newobj', sbCtor).op('stloc.3');
				il.ldc(0).op('stloc.2').label('loop');
				il.op('ldloc.3').op('ldloc.2').op('callvirt', sbAppI).ldc(59).op('callvirt', sbAppC).op('pop');
				il.op('ldloc.2').ldc(1).op('add').op('dup').op('stloc.2').ldc(10).op('blt', 'loop');
				il.op('ldloc.3').ldc(0).ldstr('>').op('callvirt', sbInsert).ldstr('<').op('callvirt', sbAppS).op('callvirt', r.toStr).op('call', r.wlS);
				il.op('ldloc.3').op('callvirt', sbLen).op('call', r.wlI);
				// char array round trip
				il.ldstr('stressed').op('callvirt', m('ToCharArray', T.arr(T.char), [])).op('dup').op('call', ab.memberRef(ab.ref('System.Array'), 'Reverse', { ret: T.void, params: [T.cls(ab.ref('System.Array'))] })).op('newobj', m('.ctor', T.void, [T.arr(T.char)])).op('call', r.wlS);
				il.ldc(61).ldc(10).op('newobj', m('.ctor', T.void, [T.char, T.i4])).op('call', r.wlS);
				il.ldstr('hash').op('callvirt', ab.memberRef(r.obj, 'GetHashCode', { instance: true, ret: T.i4, params: [] })).op('call', r.wlI);
				il.op('ret');
			},
		});
	});
}

function exceptions() {
	return program('Exceptions', (ab, r, prog) => {
		const myExTok = 0x02000003;
		const exRef = ab.ref('System.Exception');
		const myExCtor = ab.memberRef(myExTok, '.ctor', { instance: true, ret: T.void, params: [T.string, T.i4] });
		const codeF = ab.fieldRef(myExTok, 'Code', T.i4);
		const ioe = ab.ref('System.InvalidOperationException');
		const ioeCtor = ab.memberRef(ioe, '.ctor', { instance: true, ret: T.void, params: [T.string] });
		const argNull = ab.memberRef(ab.ref('System.ArgumentNullException'), '.ctor', { instance: true, ret: T.void, params: [T.string] });
		const thrower = ab.memberRef(0x02000002, 'Thrower', { ret: T.i4, params: [T.i4] });
		const withFinally = ab.memberRef(0x02000002, 'WithFinally', { ret: T.i4, params: [] });
		const filterTest = ab.memberRef(0x02000002, 'FilterTest', { ret: T.void, params: [T.i4] });
		const exToString = ab.memberRef(exRef, 'ToString', { instance: true, ret: T.string, params: [] });
		const inner = ab.memberRef(exRef, 'get_InnerException', { instance: true, ret: T.cls(exRef), params: [] });
		const exCtor2 = ab.memberRef(exRef, '.ctor', { instance: true, ret: T.void, params: [T.string, T.cls(exRef)] });
		const main = prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.cls(exRef), T.i4],
			body: (il) => {
				// nested try/catch/finally with rethrow
				il.label('a0');
				il.label('b0');
				il.ldstr('first').op('newobj', ioeCtor).op('throw');
				il.label('b1');
				il.op('stloc.0').ldstr('inner catch: ').op('ldloc.0').op('callvirt', r.getMessage).op('call', r.concat2).op('call', r.wlS).op('rethrow');
				il.label('b2');
				il.ldstr('inner finally').op('call', r.wlS).op('endfinally');
				il.label('b3');
				il.label('a1');
				il.op('stloc.0').ldstr('outer catch: ').op('ldloc.0').op('callvirt', r.getMessage).op('call', r.concat2).op('call', r.wlS).op('leave', 'a3');
				il.label('a2');
				il.label('a3');
				il.clause({ kind: 'catch', tryStart: 'b0', tryEnd: 'b1', handlerStart: 'b1', handlerEnd: 'b2', catchType: ioe });
				il.clause({ kind: 'finally', tryStart: 'b0', tryEnd: 'b2', handlerStart: 'b2', handlerEnd: 'b3' });
				il.clause({ kind: 'catch', tryStart: 'a0', tryEnd: 'a1', handlerStart: 'a1', handlerEnd: 'a2', catchType: exRef });
				// custom exception across a call, caught by base type
				il.label('c0');
				il.ldc(5).op('call', thrower).op('call', r.wlI);
				il.ldc(-1).op('call', thrower).op('call', r.wlI);
				il.op('leave', 'c3');
				il.label('c1');
				il.op('dup').op('callvirt', r.getMessage).op('call', r.wlS).op('ldfld', codeF).op('call', r.wlI).op('leave', 'c3');
				il.label('c2');
				il.label('c3');
				il.clause({ kind: 'catch', tryStart: 'c0', tryEnd: 'c1', handlerStart: 'c1', handlerEnd: 'c2', catchType: myExTok });
				il.op('call', withFinally).op('call', r.wlI);
				il.ldc(1).op('call', filterTest);
				il.ldc(2).op('call', filterTest);
				// null reference from a call on null
				il.label('d0');
				il.op('ldnull').op('callvirt', r.toStr).op('call', r.wlS).op('leave', 'd3');
				il.label('d1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'd3');
				il.label('d2');
				il.label('d3');
				il.clause({ kind: 'catch', tryStart: 'd0', tryEnd: 'd1', handlerStart: 'd1', handlerEnd: 'd2', catchType: ab.ref('System.NullReferenceException') });
				// argument exceptions and inner exceptions
				il.label('e0');
				il.ldstr('value').op('newobj', argNull).op('throw');
				il.label('e1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'e3');
				il.label('e2');
				il.label('e3');
				il.clause({ kind: 'catch', tryStart: 'e0', tryEnd: 'e1', handlerStart: 'e1', handlerEnd: 'e2', catchType: exRef });
				il.ldstr('outer').ldstr('inner').op('newobj', ioeCtor).op('newobj', exCtor2).op('dup').op('callvirt', inner).op('callvirt', r.getMessage).op('call', r.wlS).op('callvirt', r.getMessage).op('call', r.wlS);
				// unhandled exception ends the process
				il.ldstr('fatal').op('newobj', ioeCtor).op('throw');
			},
		});
		prog.method({
			name: 'Thrower',
			sig: { ret: T.i4, params: [T.i4] },
			body: (il) => il.op('ldarg.0').ldc(0).op('bge', 'ok').ldstr('negative input').op('ldarg.0').op('newobj', myExCtor).op('throw').label('ok').op('ldarg.0').ldc(10).op('mul').op('ret'),
		});
		prog.method({
			name: 'WithFinally',
			sig: { ret: T.i4, params: [] },
			locals: [T.i4],
			body: (il) => {
				il.label('t0');
				il.ldc(1).op('stloc.0').op('leave', 'out');
				il.label('t1');
				il.ldstr('finally runs on leave').op('call', r.wlS).op('ldloc.0').ldc(41).op('add').op('stloc.0').op('endfinally');
				il.label('t2');
				il.label('out');
				il.op('ldloc.0').op('ret');
				il.clause({ kind: 'finally', tryStart: 't0', tryEnd: 't1', handlerStart: 't1', handlerEnd: 't2' });
			},
		});
		prog.method({
			name: 'FilterTest',
			sig: { ret: T.void, params: [T.i4] },
			body: (il) => {
				il.label('o0');
				il.label('t0');
				il.ldstr('filtered').op('ldarg.0').op('newobj', myExCtor).op('throw');
				il.label('f0');
				il.op('castclass', myExTok).op('ldfld', codeF).ldc(1).op('ceq').op('endfilter');
				il.label('h0');
				il.op('pop').ldstr('filter accepted').op('call', r.wlS).op('leave', 'end');
				il.label('h1');
				il.label('o1');
				il.op('pop').ldstr('outer handler after filter refused').op('call', r.wlS).op('leave', 'end');
				il.label('o2');
				il.label('end');
				il.op('ret');
				il.clause({ kind: 'filter', tryStart: 't0', tryEnd: 'f0', handlerStart: 'h0', handlerEnd: 'h1', filterStart: 'f0' });
				il.clause({ kind: 'catch', tryStart: 'o0', tryEnd: 'o1', handlerStart: 'o1', handlerEnd: 'o2', catchType: exRef });
			},
		});
		const myEx = ab.typeDef({ name: 'MyException', extends: exRef });
		myEx.field('Code', T.i4, FA.Public);
		myEx.method({
			name: '.ctor',
			flags: CTOR,
			sig: { instance: true, ret: T.void, params: [T.string, T.i4] },
			body: (il) => il.op('ldarg.0').op('ldarg.1').op('call', ab.memberRef(exRef, '.ctor', { instance: true, ret: T.void, params: [T.string] })).op('ldarg.0').op('ldarg.2').op('stfld', codeF).op('ret'),
		});
		void exToString;
		return main;
	});
}

function generics() {
	return program('Generics', (ab, r, prog) => {
		const boxTok = 0x02000003;
		const list = ab.ref('System.Collections.Generic.List`1');
		const dict = ab.ref('System.Collections.Generic.Dictionary`2');
		const ienum = ab.ref('System.Collections.Generic.IEnumerable`1');
		const func = ab.ref('System.Func`2');
		const action = ab.ref('System.Action`1');
		const enumerable = ab.ref('System.Linq.Enumerable');
		const listI = ab.typeSpec(T.ginst(list, [T.i4]));
		const listCtor = ab.memberRef(listI, '.ctor', { instance: true, ret: T.void, params: [] });
		const listAdd = ab.memberRef(listI, 'Add', { instance: true, ret: T.void, params: [T.tvar(0)] });
		const listCount = ab.memberRef(listI, 'get_Count', { instance: true, ret: T.i4, params: [] });
		const listItem = ab.memberRef(listI, 'get_Item', { instance: true, ret: T.tvar(0), params: [T.i4] });
		const listSort = ab.memberRef(listI, 'Sort', { instance: true, ret: T.void, params: [] });
		const listContains = ab.memberRef(listI, 'Contains', { instance: true, ret: T.bool, params: [T.tvar(0)] });
		const listRemove = ab.memberRef(listI, 'RemoveAt', { instance: true, ret: T.void, params: [T.i4] });
		const dictSI = ab.typeSpec(T.ginst(dict, [T.string, T.i4]));
		const dCtor = ab.memberRef(dictSI, '.ctor', { instance: true, ret: T.void, params: [] });
		const dAdd = ab.memberRef(dictSI, 'Add', { instance: true, ret: T.void, params: [T.tvar(0), T.tvar(1)] });
		const dSet = ab.memberRef(dictSI, 'set_Item', { instance: true, ret: T.void, params: [T.tvar(0), T.tvar(1)] });
		const dGet = ab.memberRef(dictSI, 'get_Item', { instance: true, ret: T.tvar(1), params: [T.tvar(0)] });
		const dTry = ab.memberRef(dictSI, 'TryGetValue', { instance: true, ret: T.bool, params: [T.tvar(0), T.ref(T.tvar(1))] });
		const dCount = ab.memberRef(dictSI, 'get_Count', { instance: true, ret: T.i4, params: [] });
		const dRemove = ab.memberRef(dictSI, 'Remove', { instance: true, ret: T.bool, params: [T.tvar(0)] });
		const dKeys = ab.memberRef(dictSI, 'get_Keys', { instance: true, ret: T.object, params: [] });
		const joinE = ab.methodSpec(ab.memberRef(r.str, 'Join', { generic: 1, ret: T.string, params: [T.string, T.ginst(ienum, [T.mvar(0)])] }), [T.object]);
		const joinS = ab.memberRef(r.str, 'Join', { ret: T.string, params: [T.string, T.ginst(ienum, [T.string])] });
		const boxI = ab.typeSpec(T.ginst(boxTok, [T.i4]));
		const boxS = ab.typeSpec(T.ginst(boxTok, [T.string]));
		const boxICtor = ab.memberRef(boxI, '.ctor', { instance: true, ret: T.void, params: [T.tvar(0)] });
		const boxSCtor = ab.memberRef(boxS, '.ctor', { instance: true, ret: T.void, params: [T.tvar(0)] });
		const boxIGet = ab.memberRef(boxI, 'Get', { instance: true, ret: T.tvar(0), params: [] });
		const boxSDesc = ab.memberRef(boxS, 'Describe', { instance: true, ret: T.string, params: [] });
		const boxIDesc = ab.memberRef(boxI, 'Describe', { instance: true, ret: T.string, params: [] });
		const idGen = ab.memberRef(0x02000002, 'Id', { generic: 1, ret: T.mvar(0), params: [T.mvar(0)] });
		const idS = ab.methodSpec(idGen, [T.string]);
		const idI = ab.methodSpec(idGen, [T.i4]);
		const funcII = ab.typeSpec(T.ginst(func, [T.i4, T.i4]));
		const funcIB = ab.typeSpec(T.ginst(func, [T.i4, T.bool]));
		const funcCtor = ab.memberRef(funcII, '.ctor', { instance: true, ret: T.void, params: [T.object, T.intptr] });
		const funcBCtor = ab.memberRef(funcIB, '.ctor', { instance: true, ret: T.void, params: [T.object, T.intptr] });
		const funcInvoke = ab.memberRef(funcII, 'Invoke', { instance: true, ret: T.tvar(1), params: [T.tvar(0)] });
		const actS = ab.typeSpec(T.ginst(action, [T.string]));
		const actCtor = ab.memberRef(actS, '.ctor', { instance: true, ret: T.void, params: [T.object, T.intptr] });
		const actInvoke = ab.memberRef(actS, 'Invoke', { instance: true, ret: T.void, params: [T.tvar(0)] });
		const combine = ab.memberRef(ab.ref('System.Delegate'), 'Combine', { ret: T.cls(ab.ref('System.Delegate')), params: [T.cls(ab.ref('System.Delegate')), T.cls(ab.ref('System.Delegate'))] });
		const square = ab.memberRef(0x02000002, 'Square', { ret: T.i4, params: [T.i4] });
		const isEven = ab.memberRef(0x02000002, 'IsEven', { ret: T.bool, params: [T.i4] });
		const hello = ab.memberRef(0x02000002, 'Hello', { ret: T.void, params: [T.string] });
		const bye = ab.memberRef(0x02000002, 'Bye', { ret: T.void, params: [T.string] });
		const ieI = T.ginst(ienum, [T.i4]);
		const where = ab.methodSpec(ab.memberRef(enumerable, 'Where', { generic: 1, ret: T.ginst(ienum, [T.mvar(0)]), params: [T.ginst(ienum, [T.mvar(0)]), T.ginst(func, [T.mvar(0), T.bool])] }), [T.i4]);
		const select = ab.methodSpec(ab.memberRef(enumerable, 'Select', { generic: 2, ret: T.ginst(ienum, [T.mvar(1)]), params: [T.ginst(ienum, [T.mvar(0)]), T.ginst(func, [T.mvar(0), T.mvar(1)])] }), [T.i4, T.i4]);
		const sum = ab.memberRef(enumerable, 'Sum', { ret: T.i4, params: [ieI] });
		const count = ab.methodSpec(ab.memberRef(enumerable, 'Count', { generic: 1, ret: T.i4, params: [T.ginst(ienum, [T.mvar(0)])] }), [T.i4]);
		const toList = ab.methodSpec(ab.memberRef(enumerable, 'ToList', { generic: 1, ret: T.ginst(list, [T.mvar(0)]), params: [T.ginst(ienum, [T.mvar(0)])] }), [T.i4]);
		const main = prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.ginst(list, [T.i4]), T.i4, T.ginst(dict, [T.string, T.i4]), T.i4, T.ginst(func, [T.i4, T.i4]), T.ginst(action, [T.string])],
			body: (il) => {
				il.op('newobj', listCtor).op('stloc.0');
				for (const v of [5, 3, 9, 1, 7]) il.op('ldloc.0').ldc(v).op('callvirt', listAdd);
				il.op('ldloc.0').op('callvirt', listSort);
				il.op('ldloc.0').ldc(0).op('callvirt', listRemove);
				il.ldc(0).op('stloc.1').label('lp');
				il.op('ldloc.0').op('ldloc.1').op('callvirt', listItem).op('call', r.wlI);
				il.op('ldloc.1').ldc(1).op('add').op('dup').op('stloc.1').op('ldloc.0').op('callvirt', listCount).op('blt', 'lp');
				il.op('ldloc.0').ldc(9).op('callvirt', listContains).op('call', r.wlB);
				// dictionary
				il.op('newobj', dCtor).op('stloc.2');
				il.op('ldloc.2').ldstr('one').ldc(1).op('callvirt', dAdd);
				il.op('ldloc.2').ldstr('two').ldc(2).op('callvirt', dAdd);
				il.op('ldloc.2').ldstr('three').ldc(3).op('callvirt', dAdd);
				il.op('ldloc.2').ldstr('two').ldc(22).op('callvirt', dSet);
				il.op('ldloc.2').ldstr('two').op('callvirt', dGet).op('call', r.wlI);
				il.op('ldloc.2').ldstr('four').op('ldloca.s', 3).op('callvirt', dTry).op('call', r.wlB);
				il.op('ldloc.2').ldstr('three').op('ldloca.s', 3).op('callvirt', dTry).op('pop').op('ldloc.3').op('call', r.wlI);
				il.op('ldloc.2').ldstr('one').op('callvirt', dRemove).op('call', r.wlB);
				il.op('ldloc.2').op('callvirt', dCount).op('call', r.wlI);
				il.ldstr(',').op('ldloc.2').op('callvirt', dKeys).op('call', joinS).op('call', r.wlS);
				il.label('k0');
				il.op('ldloc.2').ldstr('zzz').op('callvirt', dGet).op('pop').op('leave', 'k3');
				il.label('k1');
				il.op('callvirt', r.getMessage).op('call', r.wlS).op('leave', 'k3');
				il.label('k2');
				il.label('k3');
				il.clause({ kind: 'catch', tryStart: 'k0', tryEnd: 'k1', handlerStart: 'k1', handlerEnd: 'k2', catchType: ab.ref('System.Collections.Generic.KeyNotFoundException') });
				// generic class and method
				il.ldc(41).op('newobj', boxICtor).op('dup').op('callvirt', boxIGet).ldc(1).op('add').op('call', r.wlI).op('callvirt', boxIDesc).op('call', r.wlS);
				il.ldstr('text').op('newobj', boxSCtor).op('callvirt', boxSDesc).op('call', r.wlS);
				il.ldstr('id').op('call', idS).op('call', r.wlS);
				il.ldc(77).op('call', idI).op('call', r.wlI);
				// delegates
				il.op('ldnull').op('ldftn', square).op('newobj', funcCtor).op('stloc.s', 4);
				il.op('ldloc.s', 4).ldc(12).op('callvirt', funcInvoke).op('call', r.wlI);
				il.op('ldnull').op('ldftn', hello).op('newobj', actCtor);
				il.op('ldnull').op('ldftn', bye).op('newobj', actCtor);
				il.op('call', combine).op('castclass', actS).op('stloc.s', 5);
				il.op('ldloc.s', 5).ldstr('vibe').op('callvirt', actInvoke);
				// LINQ over the list
				il.op('ldloc.0').op('ldnull').op('ldftn', isEven).op('newobj', funcBCtor).op('call', where).op('call', count).op('call', r.wlI);
				il.op('ldloc.0').op('ldloc.s', 4).op('call', select).op('call', sum).op('call', r.wlI);
				il.op('ldloc.0').op('ldloc.s', 4).op('call', select).op('call', toList).op('stloc.0');
				il.ldstr(' ').op('ldloc.0').op('call', joinE).op('call', r.wlS);
				il.op('ret');
			},
		});
		prog.method({ name: 'Id', genericParams: ['T'], sig: { ret: T.mvar(0), params: [T.mvar(0)] }, body: (il) => il.op('ldarg.0').op('ret') });
		prog.method({ name: 'Square', sig: { ret: T.i4, params: [T.i4] }, body: (il) => il.op('ldarg.0').op('dup').op('mul').op('ret') });
		prog.method({ name: 'IsEven', sig: { ret: T.bool, params: [T.i4] }, body: (il) => il.op('ldarg.0').ldc(2).op('rem').ldc(0).op('ceq').op('ret') });
		prog.method({ name: 'Hello', sig: { ret: T.void, params: [T.string] }, body: (il) => il.ldstr('hello ').op('ldarg.0').op('call', r.concat2).op('call', r.wlS).op('ret') });
		prog.method({ name: 'Bye', sig: { ret: T.void, params: [T.string] }, body: (il) => il.ldstr('bye ').op('ldarg.0').op('call', r.concat2).op('call', r.wlS).op('ret') });
		const box = ab.typeDef({ name: 'Box`1', extends: r.obj, genericParams: ['T'] });
		box.field('value', T.tvar(0), FA.Private);
		const selfSpec = ab.typeSpec(T.ginst(boxTok, [T.tvar(0)]));
		const valueF = ab.fieldRef(selfSpec, 'value', T.tvar(0));
		box.method({ name: '.ctor', flags: CTOR, sig: { instance: true, ret: T.void, params: [T.tvar(0)] }, body: (il) => il.op('ldarg.0').op('call', r.objCtor).op('ldarg.0').op('ldarg.1').op('stfld', valueF).op('ret') });
		box.method({ name: 'Get', flags: PUB_INST, sig: { instance: true, ret: T.tvar(0), params: [] }, body: (il) => il.op('ldarg.0').op('ldfld', valueF).op('ret') });
		box.method({
			name: 'Describe',
			flags: PUB_INST,
			sig: { instance: true, ret: T.string, params: [] },
			body: (il) => il.ldstr('Box[').op('ldarg.0').op('ldfld', valueF).op('box', ab.typeSpec(T.tvar(0))).op('callvirt', r.toStr).ldstr(']').op('call', r.concat3).op('ret'),
		});
		return main;
	});
}

// loops for timing: sieve, recursion, nested arithmetic, string building, virtual calls
function bench() {
	return program('Bench', (ab, r, prog) => {
		const fib = ab.memberRef(0x02000002, 'Fib', { ret: T.i4, params: [T.i4] });
		const sb = ab.ref('System.Text.StringBuilder');
		const sbCtor = ab.memberRef(sb, '.ctor', { instance: true, ret: T.void, params: [] });
		const sbAppI = ab.memberRef(sb, 'Append', { instance: true, ret: T.cls(sb), params: [T.i4] });
		const sbLen = ab.memberRef(sb, 'get_Length', { instance: true, ret: T.i4, params: [] });
		const main = prog.method({
			name: 'Main',
			sig: { ret: T.void, params: [] },
			locals: [T.arr(T.bool), T.i4, T.i4, T.i4, T.i8, T.r8, T.cls(sb)],
			body: (il) => {
				const N = 200000;
				// sieve of Eratosthenes
				il.ldc(N + 1).op('newarr', ab.ref('System.Boolean')).op('stloc.0');
				il.ldc(2).op('stloc.1').label('s_outer');
				il.op('ldloc.0').op('ldloc.1').op('ldelem.u1').op('brtrue', 's_next');
				il.op('ldloc.3').ldc(1).op('add').op('stloc.3');
				il.op('ldloc.1').ldc(447).op('bgt', 's_next');
				il.op('ldloc.1').op('ldloc.1').op('mul').op('stloc.2');
				il.op('br', 's_inner_test');
				il.label('s_inner');
				il.op('ldloc.0').op('ldloc.2').ldc(1).op('stelem.i1');
				il.op('ldloc.2').op('ldloc.1').op('add').op('stloc.2');
				il.label('s_inner_test');
				il.op('ldloc.2').ldc(N).op('ble', 's_inner');
				il.label('s_next');
				il.op('ldloc.1').ldc(1).op('add').op('dup').op('stloc.1').op('conv.i8').op('dup').op('mul').ldc(0).op('conv.i8').op('pop').op('pop');
				il.op('ldloc.1').ldc(N).op('ble', 's_outer');
				il.ldstr('primes ').op('ldloc.3').op('box', ab.ref('System.Int32')).op('call', r.concatO2).op('call', r.wlS);
				// recursion
				il.ldc(24).op('call', fib).op('call', r.wlI);
				// nested loops with long and double accumulators
				il.ldc(0).op('stloc.1').label('n_outer');
				il.ldc(0).op('stloc.2').label('n_inner');
				il.op('ldloc.s', 4).op('ldloc.1').op('ldloc.2').op('mul').op('conv.i8').op('add').op('stloc.s', 4);
				il.op('ldloc.s', 5).op('ldloc.2').op('conv.r8').op('ldc.r8', 0.5).op('mul').op('add').op('stloc.s', 5);
				il.op('ldloc.2').ldc(1).op('add').op('dup').op('stloc.2').ldc(600).op('blt', 'n_inner');
				il.op('ldloc.1').ldc(1).op('add').op('dup').op('stloc.1').ldc(600).op('blt', 'n_outer');
				il.op('ldloc.s', 4).op('call', r.wlL);
				il.op('ldloc.s', 5).op('call', r.wlD);
				// string building
				il.op('newobj', sbCtor).op('stloc.s', 6);
				il.ldc(0).op('stloc.1').label('b_loop');
				il.op('ldloc.s', 6).op('ldloc.1').op('callvirt', sbAppI).op('pop');
				il.op('ldloc.1').ldc(1).op('add').op('dup').op('stloc.1').ldc(20000).op('blt', 'b_loop');
				il.op('ldloc.s', 6).op('callvirt', sbLen).op('call', r.wlI);
				il.op('ret');
			},
		});
		prog.method({
			name: 'Fib',
			sig: { ret: T.i4, params: [T.i4] },
			body: (il) => il.op('ldarg.0').ldc(2).op('bge', 'rec').op('ldarg.0').op('ret').label('rec').op('ldarg.0').ldc(1).op('sub').op('call', fib).op('ldarg.0').ldc(2).op('sub').op('call', fib).op('add').op('ret'),
		});
		return main;
	});
}

function hello() {
	return program('Hello', (ab, r, prog) =>
		prog.method({
			name: 'Main',
			sig: { ret: T.i4, params: [T.arr(T.string)] },
			body: (il) => il.ldstr('Hello, .NET').op('call', r.wlS).ldc(6).ldc(7).op('mul').op('call', r.wlI).op('ldarg.0').op('ldlen').op('conv.i4').op('call', r.wlI).ldc(3).op('ret'),
		}),
	);
}

export const PROGRAMS = { hello, arith, objects, arrays, mdarray, misc, strings, exceptions, generics, bench };
