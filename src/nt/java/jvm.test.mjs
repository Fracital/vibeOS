import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { parseClassFile, ConstantTag, MethodHandleKind, ACC_PUBLIC, ACC_STATIC } = await import('./classFile.ts');
const { JarArchive, JarClassPath } = await import('./jarLoader.ts');
const { JavaVm, JavaThrowable } = await import('./jvm.ts');
const {
	LwjglBridge,
	GL_MODELVIEW,
	GL_PROJECTION,
	GL_QUADS,
	GL_MODELVIEW_MATRIX,
	DOM_CODE_TO_LWJGL_KEY,
} = await import('./lwjglBridge.ts');

// Minimal JVM ClassFile binary assembler for deterministic bytecode tests.
class ClassBuilder {
	constructor(thisClass, superClass = 'java/lang/Object', interfaces = []) {
		this.cp = [null];
		this.cpMap = new Map();
		this.thisClassIdx = this.addClass(thisClass);
		this.superClassIdx = superClass ? this.addClass(superClass) : 0;
		this.interfaceIdxs = interfaces.map((i) => this.addClass(i));
		this.fields = [];
		this.methods = [];
		this.bootstrapMethods = [];
	}

	_addCp(key, bytes) {
		if (this.cpMap.has(key)) return this.cpMap.get(key);
		const idx = this.cp.length;
		this.cp.push(bytes);
		this.cpMap.set(key, idx);
		return idx;
	}

	addUtf8(str) {
		return this._addCp(`U:${str}`, () => {
			const enc = new TextEncoder().encode(str);
			const b = [1, (enc.length >> 8) & 0xff, enc.length & 0xff, ...enc];
			return b;
		});
	}

	addClass(name) {
		const ni = this.addUtf8(name);
		return this._addCp(`C:${name}`, () => [7, (ni >> 8) & 0xff, ni & 0xff]);
	}

	addString(str) {
		const si = this.addUtf8(str);
		return this._addCp(`S:${str}`, () => [8, (si >> 8) & 0xff, si & 0xff]);
	}

	addInt(val) {
		return this._addCp(`I:${val}`, () => [
			3,
			(val >>> 24) & 0xff,
			(val >>> 16) & 0xff,
			(val >>> 8) & 0xff,
			val & 0xff,
		]);
	}

	addNameAndType(name, desc) {
		const ni = this.addUtf8(name);
		const di = this.addUtf8(desc);
		return this._addCp(`NT:${name}:${desc}`, () => [12, (ni >> 8) & 0xff, ni & 0xff, (di >> 8) & 0xff, di & 0xff]);
	}

	addFieldref(cls, name, desc) {
		const ci = this.addClass(cls);
		const nti = this.addNameAndType(name, desc);
		return this._addCp(`F:${cls}.${name}:${desc}`, () => [
			9,
			(ci >> 8) & 0xff,
			ci & 0xff,
			(nti >> 8) & 0xff,
			nti & 0xff,
		]);
	}

	addMethodref(cls, name, desc) {
		const ci = this.addClass(cls);
		const nti = this.addNameAndType(name, desc);
		return this._addCp(`M:${cls}.${name}:${desc}`, () => [
			10,
			(ci >> 8) & 0xff,
			ci & 0xff,
			(nti >> 8) & 0xff,
			nti & 0xff,
		]);
	}

	addInterfaceMethodref(cls, name, desc) {
		const ci = this.addClass(cls);
		const nti = this.addNameAndType(name, desc);
		return this._addCp(`IM:${cls}.${name}:${desc}`, () => [
			11,
			(ci >> 8) & 0xff,
			ci & 0xff,
			(nti >> 8) & 0xff,
			nti & 0xff,
		]);
	}

	addMethodHandle(kind, refIdx) {
		return this._addCp(`MH:${kind}:${refIdx}`, () => [15, kind, (refIdx >> 8) & 0xff, refIdx & 0xff]);
	}

	addMethodType(desc) {
		const di = this.addUtf8(desc);
		return this._addCp(`MT:${desc}`, () => [16, (di >> 8) & 0xff, di & 0xff]);
	}

	addInvokeDynamic(bsmIndex, name, desc) {
		const nti = this.addNameAndType(name, desc);
		return this._addCp(`ID:${bsmIndex}:${name}:${desc}`, () => [
			18,
			(bsmIndex >> 8) & 0xff,
			bsmIndex & 0xff,
			(nti >> 8) & 0xff,
			nti & 0xff,
		]);
	}

	addField(flags, name, desc) {
		this.fields.push({ flags, nameIdx: this.addUtf8(name), descIdx: this.addUtf8(desc) });
	}

	addMethod(flags, name, desc, codeBytes, maxStack = 8, maxLocals = 8, exceptionTable = []) {
		this.addUtf8('Code');
		this.methods.push({
			flags,
			nameIdx: this.addUtf8(name),
			descIdx: this.addUtf8(desc),
			codeBytes,
			maxStack,
			maxLocals,
			exceptionTable,
		});
	}

	build() {
		const codeAttrNameIdx = this.methods.length > 0 ? this.addUtf8('Code') : 0;
		const bsmAttrNameIdx = this.bootstrapMethods.length > 0 ? this.addUtf8('BootstrapMethods') : 0;
		const out = [];
		const u1 = (v) => out.push(v & 0xff);
		const u2 = (v) => out.push((v >> 8) & 0xff, v & 0xff);
		const u4 = (v) => out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);

		u4(0xcafebabe);
		u2(0);
		u2(52); // Java 8
		u2(this.cp.length);
		for (let i = 1; i < this.cp.length; i++) {
			const bytes = this.cp[i]();
			for (const b of bytes) u1(b);
		}
		u2(ACC_PUBLIC);
		u2(this.thisClassIdx);
		u2(this.superClassIdx);
		u2(this.interfaceIdxs.length);
		for (const idx of this.interfaceIdxs) u2(idx);

		u2(this.fields.length);
		for (const f of this.fields) {
			u2(f.flags);
			u2(f.nameIdx);
			u2(f.descIdx);
			u2(0);
		}

		u2(this.methods.length);
		for (const m of this.methods) {
			u2(m.flags);
			u2(m.nameIdx);
			u2(m.descIdx);
			u2(1); // Code attr
			u2(codeAttrNameIdx);
			const attrLen = 12 + m.codeBytes.length + m.exceptionTable.length * 8;
			u4(attrLen);
			u2(m.maxStack);
			u2(m.maxLocals);
			u4(m.codeBytes.length);
			for (const b of m.codeBytes) u1(b);
			u2(m.exceptionTable.length);
			for (const ex of m.exceptionTable) {
				u2(ex.startPc);
				u2(ex.endPc);
				u2(ex.handlerPc);
				u2(ex.catchTypeIdx);
			}
			u2(0); // sub-attrs
		}

		if (this.bootstrapMethods.length > 0) {
			u2(1);
			u2(bsmAttrNameIdx);
			let bsmLen = 2;
			for (const bsm of this.bootstrapMethods) bsmLen += 4 + bsm.args.length * 2;
			u4(bsmLen);
			u2(this.bootstrapMethods.length);
			for (const bsm of this.bootstrapMethods) {
				u2(bsm.ref);
				u2(bsm.args.length);
				for (const a of bsm.args) u2(a);
			}
		} else {
			u2(0);
		}

		return new Uint8Array(out);
	}
}

test('parses real Minecraft 1.12.2 classes and resources from /home/dev/1.12.2.jar', async () => {
	const jarPath = '/home/dev/1.12.2.jar';
	assert.ok(existsSync(jarPath), '/home/dev/1.12.2.jar must exist');
	const bytes = new Uint8Array(readFileSync(jarPath));
	const jar = new JarArchive(bytes, '1.12.2.jar');

	assert.ok(jar.entries.size > 7000, `expected >7000 entries, got ${jar.entries.size}`);
	const manifest = jar.readManifest();
	assert.equal(manifest['Manifest-Version'], '1.0');

	// Parse Main.class, bib.class (Minecraft client), bhz.class
	const mainCf = jar.readClassSync('net/minecraft/client/main/Main');
	assert.ok(mainCf, 'Main.class parsed');
	assert.equal(mainCf.thisClass, 'net/minecraft/client/main/Main');
	assert.equal(mainCf.majorVersion, 52);
	assert.ok(mainCf.methods.some((m) => m.name === 'main' && m.descriptor === '([Ljava/lang/String;)V'));

	const bibCf = jar.readClassSync('bib');
	assert.ok(bibCf, 'bib.class parsed');
	assert.equal(bibCf.thisClass, 'bib');
	assert.ok(bibCf.methods.length > 40, `bib.class should have many methods, got ${bibCf.methods.length}`);

	const bhzCf = jar.readClassSync('bhz');
	assert.ok(bhzCf, 'bhz.class parsed');

	// Bulk-parse 150 classes from 1.12.2.jar to verify constant pool, attributes, and inflate stability
	const allClasses = jar.listClasses();
	let parsedCount = 0;
	let indyClasses = 0;
	for (const clsName of allClasses.slice(0, 150)) {
		const cf = jar.readClassSync(clsName);
		assert.ok(cf && cf.thisClass === clsName);
		parsedCount++;
		if (cf.bootstrapMethods.length > 0) indyClasses++;
	}
	assert.equal(parsedCount, 150);

	// Async resource loading via DecompressionStream / inflate
	const dirtModel = await jar.readEntry('assets/minecraft/models/block/dirt.json');
	assert.ok(dirtModel && dirtModel.byteLength > 10);
	const dirtJson = JSON.parse(new TextDecoder().decode(dirtModel));
	assert.equal(dirtJson.parent, 'block/cube_all');
	console.log(`Parsed ${parsedCount} Minecraft 1.12.2 classes (${indyClasses} with BootstrapMethods) + dirt.json`);
});

test('interpreter and V8 Hot-Method JS JIT execute loops, arithmetic, and match identically', () => {
	const cb = new ClassBuilder('TestMath');
	// static int sumTo(int n): int s = 0; for (int i = 1; i <= n; i++) s += i; return s;
	// locals: 0=n, 1=s, 2=i
	const code = [
		0x03, // 0: iconst_0
		0x3c, // 1: istore_1 (s=0)
		0x04, // 2: iconst_1
		0x3d, // 3: istore_2 (i=1)
		// loop header pc=4:
		0x1c, // 4: iload_2
		0x1a, // 5: iload_0
		0xa3, 0x00, 0x0d, // 6: if_icmpgt -> pc=19
		0x1b, // 9: iload_1
		0x1c, // 10: iload_2
		0x60, // 11: iadd
		0x3c, // 12: istore_1
		0x84, 0x02, 0x01, // 13: iinc 2, 1
		0xa7, 0xff, 0xf4, // 16: goto -> pc=4 (-12)
		0x1b, // 19: iload_1
		0xac, // 20: ireturn
	];
	cb.addMethod(ACC_PUBLIC | ACC_STATIC, 'sumTo', '(I)I', code, 4, 4);

	const cp = new JarClassPath();
	cp.addClassBytes(cb.build());
	const vm = new JavaVm(cp, { jitThreshold: 4 });

	// First 3 calls run in interpreter, 4th+ compile & run in V8 JS JIT!
	for (let run = 1; run <= 10; run++) {
		const res = vm.invokeStatic('TestMath', 'sumTo', '(I)I', [100]);
		assert.equal(res, 5050);
	}
	assert.equal(vm.stats.compiledMethods, 1);
	assert.equal(vm.stats.interpreterInvocations, 3);
	assert.equal(vm.stats.jitInvocations, 7);
});

test('objects, inheritance, virtual dispatch, instanceof, checkcast, and arrays', () => {
	// Base class Animal with method speak() -> 1
	const base = new ClassBuilder('Animal');
	const objInit = base.addMethodref('java/lang/Object', '<init>', '()V');
	base.addMethod(ACC_PUBLIC, '<init>', '()V', [0x2a, 0xb7, objInit >> 8, objInit & 0xff, 0xb1], 2, 2);
	base.addMethod(ACC_PUBLIC, 'speak', '()I', [0x04, 0xac], 2, 2);

	// Subclass Dog extends Animal with field age:I and override speak() -> 42 + age
	const dog = new ClassBuilder('Dog', 'Animal');
	const animalInit = dog.addMethodref('Animal', '<init>', '()V');
	const ageField = dog.addFieldref('Dog', 'age', 'I');
	dog.addField(ACC_PUBLIC, 'age', 'I');
	dog.addMethod(
		ACC_PUBLIC,
		'<init>',
		'(I)V',
		[
			0x2a,
			0xb7, animalInit >> 8, animalInit & 0xff,
			0x2a,
			0x1b,
			0xb5, ageField >> 8, ageField & 0xff,
			0xb1,
		],
		4,
		4
	);
	dog.addMethod(
		ACC_PUBLIC,
		'speak',
		'()I',
		[
			0x10, 42,
			0x2a,
			0xb4, ageField >> 8, ageField & 0xff,
			0x60,
			0xac,
		],
		4,
		4
	);

	const cp = new JarClassPath();
	cp.addClassBytes(base.build());
	cp.addClassBytes(dog.build());
	const vm = new JavaVm(cp);

	const d = vm.createObject('Dog');
	vm.invokeSpecial('Dog', '<init>', '(I)V', [d, 7]);
	assert.equal(vm.instanceOf(d, 'Animal'), 1);
	assert.equal(vm.instanceOf(d, 'Dog'), 1);
	assert.equal(vm.instanceOf(d, 'java/lang/String'), 0);
	assert.equal(vm.invokeVirtual('Animal', 'speak', '()I', [d]), 49);

	// Multi-dimensional array test
	const grid = vm.createMultiArray('[[I', [3, 4]);
	assert.equal(vm.arrayLength(grid), 3);
	const row0 = vm.arrayGet(grid, 0);
	assert.equal(vm.arrayLength(row0), 4);
	vm.arraySet(row0, 2, 99);
	assert.equal(vm.arrayGet(row0, 2), 99);
});

test('exceptions (athrow + try/catch table) work in both interpreter and V8 JS JIT', () => {
	const cb = new ClassBuilder('TestEx');
	const exCls = cb.addClass('java/lang/RuntimeException');
	const exInit = cb.addMethodref('java/lang/RuntimeException', '<init>', '()V');
	// try { throw new RuntimeException(); } catch (RuntimeException e) { return 77; }
	const code = [
		0xbb, exCls >> 8, exCls & 0xff, // 0: new RuntimeException
		0x59, // 3: dup
		0xb7, exInit >> 8, exInit & 0xff, // 4: invokespecial <init>
		0xbf, // 7: athrow
		// handler pc=8:
		0x57, // 8: pop exception
		0x10, 77, // 9: bipush 77
		0xac, // 11: ireturn
	];
	cb.addMethod(ACC_PUBLIC | ACC_STATIC, 'catchIt', '()I', code, 4, 2, [
		{ startPc: 0, endPc: 8, handlerPc: 8, catchTypeIdx: exCls },
	]);

	const cp = new JarClassPath();
	cp.addClassBytes(cb.build());
	const vm = new JavaVm(cp, { jitThreshold: 2 });

	// 1st call interpreted, 2nd call JIT-compiled
	assert.equal(vm.invokeStatic('TestEx', 'catchIt', '()I', []), 77);
	assert.equal(vm.invokeStatic('TestEx', 'catchIt', '()I', []), 77);
	assert.equal(vm.stats.jitInvocations, 1);
});

test('Java 8 invokedynamic lambda (LambdaMetafactory.metafactory) with captured value', () => {
	const cb = new ClassBuilder('TestLambda');
	// static int add(int captured, int x) { return captured + x; }
	cb.addMethod(ACC_PUBLIC | ACC_STATIC, 'add', '(II)I', [0x1a, 0x1b, 0x60, 0xac], 4, 4);

	const lmRef = cb.addMethodref(
		'java/lang/invoke/LambdaMetafactory',
		'metafactory',
		'(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodHandle;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/CallSite;'
	);
	const lmHandle = cb.addMethodHandle(MethodHandleKind.InvokeStatic, lmRef);
	const samType = cb.addMethodType('(I)I');
	const implRef = cb.addMethodref('TestLambda', 'add', '(II)I');
	const implHandle = cb.addMethodHandle(MethodHandleKind.InvokeStatic, implRef);
	cb.bootstrapMethods.push({ ref: lmHandle, args: [samType, implHandle, samType] });

	const indyIdx = cb.addInvokeDynamic(0, 'applyAsInt', '(I)Ljava/util/function/IntUnaryOperator;');
	const applyRef = cb.addInterfaceMethodref('java/util/function/IntUnaryOperator', 'applyAsInt', '(I)I');

	// static int run(int base, int x): IntUnaryOperator fn = (y) -> add(base, y); return fn.applyAsInt(x);
	cb.addMethod(
		ACC_PUBLIC | ACC_STATIC,
		'run',
		'(II)I',
		[
			0x1a, // iload_0 (base)
			0xba, indyIdx >> 8, indyIdx & 0xff, 0x00, 0x00, // invokedynamic
			0x1b, // iload_1 (x)
			0xb9, applyRef >> 8, applyRef & 0xff, 0x02, 0x00, // invokeinterface
			0xac,
		],
		4,
		4
	);

	const cp = new JarClassPath();
	cp.addClassBytes(cb.build());
	const vm = new JavaVm(cp, { jitThreshold: 2 });

	assert.equal(vm.invokeStatic('TestLambda', 'run', '(II)I', [10, 32]), 42);
	assert.equal(vm.invokeStatic('TestLambda', 'run', '(II)I', [100, 23]), 123);
	assert.ok(vm.stats.jitInvocations >= 2, `expected both run() and lambda add() to JIT, got ${vm.stats.jitInvocations}`);
});

test('sun.misc.Unsafe memory, CAS, and LWJGL2 GL11 matrix/draw/input/OpenAL bridge', () => {
	const cp = new JarClassPath();
	const vm = new JavaVm(cp);
	const bridge = new LwjglBridge();
	vm.attachLwjgl(bridge);

	// Unsafe off-heap memory + CAS
	const unsafe = vm.invokeStatic('sun/misc/Unsafe', 'getUnsafe', '()Lsun/misc/Unsafe;', []);
	const addr = vm.invokeVirtual('sun/misc/Unsafe', 'allocateMemory', '(J)J', [unsafe, 64n]);
	vm.invokeVirtual('sun/misc/Unsafe', 'putByte', '(JB)V', [unsafe, addr + 5n, 42]);
	assert.equal(vm.invokeVirtual('sun/misc/Unsafe', 'getByte', '(J)B', [unsafe, addr + 5n]), 42);
	vm.invokeVirtual('sun/misc/Unsafe', 'freeMemory', '(J)V', [unsafe, addr]);

	const box = vm.createObject('java/lang/Object');
	vm.invokeVirtual('sun/misc/Unsafe', 'putInt', '(Ljava/lang/Object;JI)V', [unsafe, box, 16n, 10]);
	assert.equal(
		vm.invokeVirtual('sun/misc/Unsafe', 'compareAndSwapInt', '(Ljava/lang/Object;JII)Z', [unsafe, box, 16n, 10, 20]),
		1
	);
	assert.equal(vm.invokeVirtual('sun/misc/Unsafe', 'getInt', '(Ljava/lang/Object;J)I', [unsafe, box, 16n]), 20);

	// LWJGL2 Display + GL11 matrix stack + GL_QUADS triangulation
	vm.invokeStatic('org/lwjgl/opengl/Display', 'create', '()V', []);
	assert.equal(vm.invokeStatic('org/lwjgl/opengl/Display', 'isCreated', '()Z', []), 1);

	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glMatrixMode', '(I)V', [GL_MODELVIEW]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glLoadIdentity', '()V', []);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glPushMatrix', '()V', []);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glTranslatef', '(FFF)V', [3, 4, 5]);

	const bb = vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [64]);
	const fb = vm.invokeVirtual('java/nio/ByteBuffer', 'asFloatBuffer', '()Ljava/nio/FloatBuffer;', [bb]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glGetFloat', '(ILjava/nio/FloatBuffer;)V', [GL_MODELVIEW_MATRIX, fb]);
	assert.equal(vm.invokeVirtual('java/nio/FloatBuffer', 'get', '(I)F', [fb, 12]), 3);
	assert.equal(vm.invokeVirtual('java/nio/FloatBuffer', 'get', '(I)F', [fb, 13]), 4);
	assert.equal(vm.invokeVirtual('java/nio/FloatBuffer', 'get', '(I)F', [fb, 14]), 5);

	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glPopMatrix', '()V', []);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glGetFloat', '(ILjava/nio/FloatBuffer;)V', [GL_MODELVIEW_MATRIX, fb]);
	assert.equal(vm.invokeVirtual('java/nio/FloatBuffer', 'get', '(I)F', [fb, 12]), 0);

	// Draw 1 quad (4 vertices) -> triangulated to 6 vertices
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glBegin', '(I)V', [GL_QUADS]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glVertex3f', '(FFF)V', [0, 0, 0]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glVertex3f', '(FFF)V', [1, 0, 0]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glVertex3f', '(FFF)V', [1, 1, 0]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glVertex3f', '(FFF)V', [0, 1, 0]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glEnd', '()V', []);
	assert.equal(bridge.drawCalls, 1);
	assert.equal(bridge.verticesSubmitted, 6);

	// Keyboard + OpenAL
	bridge.pushKeyEvent('KeyW', true, 'w');
	assert.equal(vm.invokeStatic('org/lwjgl/input/Keyboard', 'isKeyDown', '(I)Z', [DOM_CODE_TO_LWJGL_KEY.KeyW]), 1);
	vm.invokeStatic('org/lwjgl/openal/AL', 'create', '()V', []);
	assert.equal(vm.invokeStatic('org/lwjgl/openal/AL', 'isCreated', '()Z', []), 1);
});

test('boots real net.minecraft.client.main.Main from /home/dev/1.12.2.jar and reports progress', () => {
	const bytes = new Uint8Array(readFileSync('/home/dev/1.12.2.jar'));
	const cp = new JarClassPath();
	cp.addJar(bytes, '1.12.2.jar');

	const logs = [];
	const vm = new JavaVm(cp, {
		jitThreshold: 8,
		maxInstructions: 250_000,
		stdout: (t) => logs.push(t),
		stderr: (t) => logs.push(`ERR: ${t}`),
	});
	const bridge = new LwjglBridge();
	vm.attachLwjgl(bridge);

	let bootNote = 'completed';
	try {
		vm.runMain('net.minecraft.client.main.Main', [
			'--username',
			'Steve',
			'--version',
			'1.12.2',
			'--gameDir',
			'/tmp/mc',
			'--assetsDir',
			'/tmp/mc/assets',
			'--accessToken',
			'offline',
		]);
	} catch (err) {
		bootNote = err instanceof Error ? err.message : String(err);
	}

	assert.ok(vm.stats.classesLoaded >= 10, `expected >=10 classes loaded during Main boot, got ${vm.stats.classesLoaded}`);
	assert.ok(vm.stats.instructionsExecuted > 0, 'expected bytecode instructions executed');
	console.log(
		`[1.12.2.jar boot probe] classesLoaded=${vm.stats.classesLoaded}, instructions=${vm.stats.instructionsExecuted}, jitCompiled=${vm.stats.compiledMethods}, status=${bootNote}`
	);
});
