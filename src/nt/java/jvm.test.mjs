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
const { exportJvmSnapshot, importJvmSnapshot } = await import('./jvmSnapshot.ts');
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

test('field shadowing keeps superclass and subclass fields with identical name:descriptor isolated', () => {
	const cp = new JarClassPath();

	// Base { Object value; }
	const base = new ClassBuilder('Base', 'java/lang/Object');
	base.addField(ACC_PUBLIC, 'value', 'Ljava/lang/Object;');
	const baseInit = base.addMethodref('java/lang/Object', '<init>', '()V');
	base.addMethod(ACC_PUBLIC, '<init>', '()V', [0x2a, 0xb7, baseInit >> 8, baseInit & 0xff, 0xb1], 1, 1);
	const baseValRef = base.addFieldref('Base', 'value', 'Ljava/lang/Object;');
	base.addMethod(ACC_PUBLIC, 'setBase', '(Ljava/lang/Object;)V', [0x2a, 0x2b, 0xb5, baseValRef >> 8, baseValRef & 0xff, 0xb1], 2, 2);
	base.addMethod(ACC_PUBLIC, 'getBase', '()Ljava/lang/Object;', [0x2a, 0xb4, baseValRef >> 8, baseValRef & 0xff, 0xb0], 1, 1);
	cp.addClassBytes(base.build());

	// Sub extends Base { Object value; }
	const sub = new ClassBuilder('Sub', 'Base');
	sub.addField(ACC_PUBLIC, 'value', 'Ljava/lang/Object;');
	const subSuperInit = sub.addMethodref('Base', '<init>', '()V');
	sub.addMethod(ACC_PUBLIC, '<init>', '()V', [0x2a, 0xb7, subSuperInit >> 8, subSuperInit & 0xff, 0xb1], 1, 1);
	const subValRef = sub.addFieldref('Sub', 'value', 'Ljava/lang/Object;');
	sub.addMethod(ACC_PUBLIC, 'setSub', '(Ljava/lang/Object;)V', [0x2a, 0x2b, 0xb5, subValRef >> 8, subValRef & 0xff, 0xb1], 2, 2);
	sub.addMethod(ACC_PUBLIC, 'getSub', '()Ljava/lang/Object;', [0x2a, 0xb4, subValRef >> 8, subValRef & 0xff, 0xb0], 1, 1);
	cp.addClassBytes(sub.build());

	const vm = new JavaVm(cp, { jitThreshold: 2 });
	const inst = vm.createObject('Sub');
	vm.invokeSpecial('Sub', '<init>', '()V', [inst]);

	// Run multiple times so both interpreter and V8 JIT paths are verified
	for (let i = 0; i < 4; i++) {
		const sBase = vm.createString(`base-${i}`);
		const sSub = vm.createString(`sub-${i}`);
		vm.invokeVirtual('Sub', 'setBase', '(Ljava/lang/Object;)V', [inst, sBase]);
		vm.invokeVirtual('Sub', 'setSub', '(Ljava/lang/Object;)V', [inst, sSub]);
		assert.equal(vm.extractString(vm.invokeVirtual('Sub', 'getBase', '()Ljava/lang/Object;', [inst])), `base-${i}`);
		assert.equal(vm.extractString(vm.invokeVirtual('Sub', 'getSub', '()Ljava/lang/Object;', [inst])), `sub-${i}`);
	}
});

test('CRC32, Adler32, Deflater/Inflater zlib round-trip, and RandomAccessFile + WinNTFileSystem rename', () => {
	const cp = new JarClassPath();
	const vm = new JavaVm(cp);

	// CRC32 and Adler32
	const payload = new TextEncoder().encode('Hello Minecraft 1.12.2 Anvil Region File!');
	const byteArr = vm.createPrimitiveArray(8, payload.length);
	for (let i = 0; i < payload.length; i++) byteArr.array[i] = payload[i];
	const crc = vm.invokeStatic('java/util/zip/CRC32', 'updateBytes', '(I[BII)I', [0, byteArr, 0, payload.length]);
	assert.notEqual(crc, 0);
	const adler = vm.invokeStatic('java/util/zip/Adler32', 'updateBytes', '(I[BII)I', [1, byteArr, 0, payload.length]);
	assert.notEqual(adler, 1);

	// Deflater -> Inflater zlib round-trip
	const def = vm.createObject('java/util/zip/Deflater');
	const defAddr = vm.invokeStatic('java/util/zip/Deflater', 'init', '(IIZ)J', [6, 0, 0]);
	def.fields.set('buf:[B', byteArr);
	def.fields.set('off:I', 0);
	def.fields.set('len:I', payload.length);
	def.fields.set('finish:Z', 1);
	const compArr = vm.createPrimitiveArray(8, 256);
	const compLen = vm.invokeVirtual('java/util/zip/Deflater', 'deflateBytes', '(J[BIII)I', [def, defAddr, compArr, 0, 256, 0]);
	assert.ok(compLen > payload.length, `expected zlib stored output > payload, got ${compLen}`);
	assert.equal(def.fields.get('finished:Z'), 1);

	const inf = vm.createObject('java/util/zip/Inflater');
	const infAddr = vm.invokeStatic('java/util/zip/Inflater', 'init', '(Z)J', [0]);
	inf.fields.set('buf:[B', compArr);
	inf.fields.set('off:I', 0);
	inf.fields.set('len:I', compLen);
	const outArr = vm.createPrimitiveArray(8, 256);
	const outLen = vm.invokeVirtual('java/util/zip/Inflater', 'inflateBytes', '(J[BII)I', [inf, infAddr, outArr, 0, 256]);
	assert.equal(outLen, payload.length);
	assert.equal(inf.fields.get('finished:Z'), 1);
	const decoded = new TextDecoder().decode(new Uint8Array(outArr.array.buffer, 0, outLen));
	assert.equal(decoded, 'Hello Minecraft 1.12.2 Anvil Region File!');

	// RandomAccessFile write, seek, read, setLength, and WinNTFileSystem rename0
	const raf = vm.createObject('java/io/RandomAccessFile');
	vm.invokeVirtual('java/io/RandomAccessFile', 'open0', '(Ljava/lang/String;I)V', [raf, vm.createString('C:\\test\\r.0.0.mca'), 2]);
	vm.invokeVirtual('java/io/RandomAccessFile', 'writeBytes', '([BII)V', [raf, byteArr, 0, payload.length]);
	assert.equal(vm.invokeVirtual('java/io/RandomAccessFile', 'length', '()J', [raf]), BigInt(payload.length));
	vm.invokeVirtual('java/io/RandomAccessFile', 'seek0', '(J)V', [raf, 6n]);
	const readBuf = vm.createPrimitiveArray(8, 9);
	const nRead = vm.invokeVirtual('java/io/RandomAccessFile', 'readBytes', '([BII)I', [raf, readBuf, 0, 9]);
	assert.equal(nRead, 9);
	assert.equal(new TextDecoder().decode(new Uint8Array(readBuf.array.buffer, 0, 9)), 'Minecraft');
	vm.invokeVirtual('java/io/RandomAccessFile', 'close0', '()V', [raf]);

	const fsObj = vm.createObject('java/io/WinNTFileSystem');
	const f1 = vm.createObject('java/io/File', { path: 'C:\\test\\r.0.0.mca' });
	f1.fields.set('path:Ljava/lang/String;', vm.createString('C:\\test\\r.0.0.mca'));
	const f2 = vm.createObject('java/io/File', { path: 'C:\\test\\r.0.0.bak' });
	f2.fields.set('path:Ljava/lang/String;', vm.createString('C:\\test\\r.0.0.bak'));
	assert.equal(vm.invokeVirtual('java/io/WinNTFileSystem', 'rename0', '(Ljava/io/File;Ljava/io/File;)Z', [fsObj, f1, f2]), 1);
	assert.equal(vm.invokeVirtual('java/io/WinNTFileSystem', 'getLength', '(Ljava/io/File;)J', [fsObj, f2]), BigInt(payload.length));
	assert.equal(vm.invokeVirtual('java/io/WinNTFileSystem', 'getLength', '(Ljava/io/File;)J', [fsObj, f1]), 0n);
});

test('LwjglBridge VBO byte offsets, lightmap GL_TEXTURE1, display lists, and Mouse grabbed dx/dy', () => {
	const cp = new JarClassPath();
	const vm = new JavaVm(cp);
	const bridge = new LwjglBridge();
	vm.attachLwjgl(bridge);

	// VBO upload with interleaved 28-byte Minecraft chunk vertex format:
	// [float x, y, z (12B)] [ubyte r, g, b, a (4B)] [float u, v (8B)] [short u1, v1 (4B)]
	const vboId = vm.invokeStatic('org/lwjgl/opengl/GL15', 'glGenBuffers', '()I', []);
	vm.invokeStatic('org/lwjgl/opengl/GL15', 'glBindBuffer', '(II)V', [0x8892, vboId]);
	const bb = vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [28 * 4]);
	const raw = vm.extractByteBuffer(bb);
	const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
	for (let i = 0; i < 4; i++) {
		const o = i * 28;
		dv.setFloat32(o, i & 1, true);
		dv.setFloat32(o + 4, i >> 1, true);
		dv.setFloat32(o + 8, 0, true);
		dv.setUint32(o + 12, 0xffffffff, true);
		dv.setFloat32(o + 16, 0.5, true);
		dv.setFloat32(o + 20, 0.5, true);
		dv.setInt16(o + 24, 240, true);
		dv.setInt16(o + 26, 240, true);
	}
	vm.invokeStatic('org/lwjgl/opengl/GL15', 'glBufferData', '(ILjava/nio/ByteBuffer;I)V', [0x8892, bb, 0x88e4]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glEnableClientState', '(I)V', [0x8074]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glEnableClientState', '(I)V', [0x8076]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glEnableClientState', '(I)V', [0x8078]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glVertexPointer', '(IIIJ)V', [3, 0x1406, 28, 0n]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glColorPointer', '(IIIJ)V', [4, 0x1401, 28, 12n]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glTexCoordPointer', '(IIIJ)V', [2, 0x1406, 28, 16n]);
	vm.invokeStatic('org/lwjgl/opengl/GL13', 'glClientActiveTexture', '(I)V', [0x84c1]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glEnableClientState', '(I)V', [0x8078]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glTexCoordPointer', '(IIIJ)V', [2, 0x1402, 28, 24n]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glDrawArrays', '(III)V', [GL_QUADS, 0, 4]);
	assert.equal(bridge.drawCalls, 1);
	assert.equal(bridge.verticesSubmitted, 6);

	// Display list record + replay
	const listId = vm.invokeStatic('org/lwjgl/opengl/GL11', 'glGenLists', '(I)I', [1]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glNewList', '(II)V', [listId, 0x1300]); // GL_COMPILE
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glDrawArrays', '(III)V', [GL_QUADS, 0, 4]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glEndList', '()V', []);
	assert.equal(bridge.drawCalls, 1); // compile only did not draw
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glCallList', '(I)V', [listId]);
	assert.equal(bridge.drawCalls, 2);
	assert.equal(bridge.verticesSubmitted, 12);

	// Mouse grabbed + dx/dy delta accumulation
	let grabNotified = false;
	bridge.onGrabChange = (g) => {
		grabNotified = g;
	};
	vm.invokeStatic('org/lwjgl/input/Mouse', 'setGrabbed', '(Z)V', [1]);
	assert.equal(grabNotified, true);
	assert.equal(vm.invokeStatic('org/lwjgl/input/Mouse', 'isGrabbed', '()Z', []), 1);
	bridge.pushMouseMove(427, 240, 25, -10);
	assert.equal(vm.invokeStatic('org/lwjgl/input/Mouse', 'getDX', '()I', []), 25);
	assert.equal(vm.invokeStatic('org/lwjgl/input/Mouse', 'getDY', '()I', []), 10);
});

test('LwjglBridge recreates texture on glBindTexture after glDeleteTextures, supports glPixelStorei & glCopyTexSubImage2D, and round-trips JVM+GL snapshot', () => {
	const cp = new JarClassPath();
	const vm = new JavaVm(cp);
	const bridge = new LwjglBridge();
	bridge.recordSnapshots = true;

	let boundGlTex = null;
	let copiedArgs = null;
	let uploadedPixels = null;
	let texSeq = 0;
	bridge.gl = {
		TEXTURE_2D: 0x0de1,
		TEXTURE_MIN_FILTER: 0x2801,
		TEXTURE_MAG_FILTER: 0x2800,
		NEAREST: 0x2600,
		RGBA: 0x1908,
		UNSIGNED_BYTE: 0x1401,
		TEXTURE0: 0x84c0,
		TEXTURE1: 0x84c1,
		FRAMEBUFFER: 0x8d40,
		RENDERBUFFER: 0x8d41,
		ARRAY_BUFFER: 0x8892,
		STATIC_DRAW: 0x88e4,
		createTexture: () => ({ id: ++texSeq }),
		deleteTexture: () => {},
		bindTexture: (_t, tex) => {
			boundGlTex = tex;
		},
		texParameteri: () => {},
		texParameterf: () => {},
		texImage2D: () => {},
		texSubImage2D: (_t, _l, _x, _y, _w, _h, _f, _ty, pixels) => {
			uploadedPixels = pixels;
		},
		copyTexSubImage2D: (...args) => {
			copiedArgs = args;
		},
		activeTexture: () => {},
		blendFuncSeparate: () => {},
		depthFunc: () => {},
		depthMask: () => {},
		cullFace: () => {},
		clearColor: () => {},
		colorMask: () => {},
		viewport: () => {},
		enable: () => {},
		disable: () => {},
		bindFramebuffer: () => {},
		bindRenderbuffer: () => {},
		bindBuffer: () => {},
	};
	vm.attachLwjgl(bridge);

	// TextureUtil.allocateTextureImpl pattern: glGenTextures -> glDeleteTextures -> glBindTexture(same id)
	const texId = vm.invokeStatic('org/lwjgl/opengl/GL11', 'glGenTextures', '()I', []);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glDeleteTextures', '(I)V', [texId]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glBindTexture', '(II)V', [0x0de1, texId]);
	assert.ok(boundGlTex !== null, 'glBindTexture must lazily recreate a WebGLTexture after glDeleteTextures');

	// glTexImage2D + glPixelStorei (row length 2, skip 1 pixel) + BGRA->RGBA swizzle
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glTexImage2D', '(IIIIIIIILjava/nio/ByteBuffer;)V', [
		0x0de1, 0, 0x1908, 1, 1, 0, 0x1908, 0x1401, null,
	]);
	const bb = vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [8]);
	const raw = vm.extractByteBuffer(bb);
	// pixel 0: ignored, pixel 1 (BGRA): B=10, G=20, R=30, A=255 -> RGBA should be [30, 20, 10, 255]
	raw.set([0, 0, 0, 0, 10, 20, 30, 255]);
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glPixelStorei', '(II)V', [0x0cf2, 2]); // GL_UNPACK_ROW_LENGTH
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glPixelStorei', '(II)V', [0x0cf4, 1]); // GL_UNPACK_SKIP_PIXELS
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glTexSubImage2D', '(IIIIIIIILjava/nio/ByteBuffer;)V', [
		0x0de1, 0, 0, 0, 1, 1, 0x80e1, 0x8367, bb,
	]);
	assert.deepEqual(Array.from(uploadedPixels), [30, 20, 10, 255]);

	// glCopyTexSubImage2D forwards to WebGL2
	vm.invokeStatic('org/lwjgl/opengl/GL11', 'glCopyTexSubImage2D', '(IIIIIIII)V', [0x0de1, 0, 0, 0, 0, 0, 256, 256]);
	assert.deepEqual(copiedArgs, [0x0de1, 0, 0, 0, 0, 0, 256, 256]);

	// Snapshot export + import round-trip
	const root = vm.createObject('java/lang/Object');
	root.fields.set('score:I', 1337);
	root.fields.set('label:Ljava/lang/String;', vm.createString('Minecraft 1.12.2'));
	const snap = exportJvmSnapshot(vm, bridge, {
		rootObj: root,
		runLoopClass: 'bib',
		runLoopMethod: 'az',
		runLoopDesc: '()V',
	});

	const vm2 = new JavaVm(new JarClassPath());
	const bridge2 = new LwjglBridge();
	vm2.attachLwjgl(bridge2);
	const restored = importJvmSnapshot(vm2, bridge2, snap);
	assert.equal(restored.rootObj.fields.get('score:I'), 1337);
	assert.equal(vm2.extractString(restored.rootObj.fields.get('label:Ljava/lang/String;')), 'Minecraft 1.12.2');
	assert.equal(restored.runLoopClass, 'bib');
	assert.equal(restored.runLoopMethod, 'az');
	assert.equal(restored.textureCount, 1);
});

// ---- audio: OpenAL state machine, mixer, javax.sound lines, paulscode SimpleThread steps ----

const audioMod = await import('./javaAudio.ts');
const {
	JavaAudio,
	AL_BUFFER,
	AL_SOURCE_STATE,
	AL_INITIAL,
	AL_PLAYING,
	AL_PAUSED,
	AL_STOPPED,
	AL_BUFFERS_QUEUED,
	AL_BUFFERS_PROCESSED,
	AL_SAMPLE_OFFSET,
	AL_POSITION,
	AL_SOURCE_RELATIVE,
	AL_FORMAT_MONO16,
	AL_INVALID_NAME,
	AL_INVALID_VALUE,
} = audioMod;

const AL10 = 'org/lwjgl/openal/AL10';

function makeAudioVm() {
	const vm = new JavaVm(new JarClassPath());
	const audio = new JavaAudio();
	const clock = { t: 1000 };
	audio.now = () => clock.t;
	const out = [];
	audio.setOutput(48000, (s) => out.push(s));
	vm.attachAudio(audio);
	// time passes in 20 ms pumps, as Display.update would drive it
	const advance = (ms) => {
		for (let done = 0; done < ms; done += 20) {
			clock.t += Math.min(20, ms - done);
			audio.pump(true);
		}
	};
	const take = () => {
		const frames = out.reduce((n, s) => n + s.length / 2, 0);
		const all = new Float32Array(frames * 2);
		let p = 0;
		for (const s of out) {
			all.set(s, p);
			p += s.length;
		}
		out.length = 0;
		let l = 0;
		let r = 0;
		for (let i = 0; i < all.length; i += 2) {
			l += all[i] * all[i];
			r += all[i + 1] * all[i + 1];
		}
		return { frames, rmsL: Math.sqrt(l / Math.max(1, frames)), rmsR: Math.sqrt(r / Math.max(1, frames)) };
	};
	return { vm, audio, clock, advance, take };
}

function sineBuffer(vm, seconds, rate, amp = 0.5, freq = 440) {
	const frames = Math.round(seconds * rate);
	const bb = vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [frames * 2]);
	const dv = new DataView(bb.nativeData.bytes.buffer);
	for (let i = 0; i < frames; i++) dv.setInt16(i * 2, Math.round(Math.sin((i * 2 * Math.PI * freq) / rate) * amp * 32767), true);
	const id = vm.invokeStatic(AL10, 'alGenBuffers', '()I', []);
	vm.invokeStatic(AL10, 'alBufferData', '(IILjava/nio/ByteBuffer;I)V', [id, AL_FORMAT_MONO16, bb, rate]);
	return id;
}

function intBuffer(vm, n) {
	const bb = vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [n * 4]);
	return vm.invokeVirtual('java/nio/ByteBuffer', 'asIntBuffer', '()Ljava/nio/IntBuffer;', [bb]);
}

test('OpenAL source state machine: play, pause, resume, end, rewind, stop and error codes', () => {
	const { vm, advance } = makeAudioVm();
	const buf = sineBuffer(vm, 0.5, 48000);
	const src = vm.invokeStatic(AL10, 'alGenSources', '()I', []);
	const state = () => vm.invokeStatic(AL10, 'alGetSourcei', '(II)I', [src, AL_SOURCE_STATE]);
	vm.invokeStatic(AL10, 'alSourcei', '(III)V', [src, AL_BUFFER, buf]);
	assert.equal(state(), AL_INITIAL);
	vm.invokeStatic(AL10, 'alSourcePlay', '(I)V', [src]);
	assert.equal(state(), AL_PLAYING);
	advance(200);
	const offset = vm.invokeStatic(AL10, 'alGetSourcei', '(II)I', [src, AL_SAMPLE_OFFSET]);
	assert.ok(Math.abs(offset - 9600) <= 48, `offset after 200 ms was ${offset}`);
	vm.invokeStatic(AL10, 'alSourcePause', '(I)V', [src]);
	advance(1000);
	assert.equal(state(), AL_PAUSED);
	assert.equal(vm.invokeStatic(AL10, 'alGetSourcei', '(II)I', [src, AL_SAMPLE_OFFSET]), offset);
	vm.invokeStatic(AL10, 'alSourcePlay', '(I)V', [src]);
	assert.equal(state(), AL_PLAYING);
	advance(320);
	assert.equal(state(), AL_STOPPED);
	assert.equal(vm.invokeStatic(AL10, 'alGetSourcei', '(II)I', [src, AL_BUFFERS_PROCESSED]), 1);
	vm.invokeStatic(AL10, 'alSourceRewind', '(I)V', [src]);
	assert.equal(state(), AL_INITIAL);
	assert.equal(vm.invokeStatic(AL10, 'alGetSourcei', '(II)I', [src, AL_BUFFERS_PROCESSED]), 0);
	vm.invokeStatic(AL10, 'alSourceStop', '(I)V', [src]);
	assert.equal(state(), AL_STOPPED);
	assert.equal(vm.invokeStatic(AL10, 'alGetError', '()I', []), 0);
	vm.invokeStatic(AL10, 'alSourcePlay', '(I)V', [9999]);
	assert.equal(vm.invokeStatic(AL10, 'alGetError', '()I', []), AL_INVALID_NAME);
	assert.equal(vm.invokeStatic(AL10, 'alGetError', '()I', []), 0);

	// IntBuffer overloads generate and delete names
	const ids = intBuffer(vm, 3);
	vm.invokeStatic(AL10, 'alGenSources', '(Ljava/nio/IntBuffer;)V', [ids]);
	const made = Array.from(ids.nativeData.ints);
	assert.equal(new Set(made).size, 3);
	for (const id of made) assert.equal(vm.invokeStatic(AL10, 'alIsSource', '(I)Z', [id]), 1);
	vm.invokeStatic(AL10, 'alDeleteSources', '(Ljava/nio/IntBuffer;)V', [ids]);
	for (const id of made) assert.equal(vm.invokeStatic(AL10, 'alIsSource', '(I)Z', [id]), 0);
});

test('OpenAL buffer queue: processed count follows the wall clock, unqueue and requeue', () => {
	const { vm, advance } = makeAudioVm();
	const bufs = intBuffer(vm, 3);
	vm.invokeStatic(AL10, 'alGenBuffers', '(Ljava/nio/IntBuffer;)V', [bufs]);
	const ids = Array.from(bufs.nativeData.ints);
	const bb = vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [4800 * 2]);
	bb.nativeData.bytes.fill(0x10);
	for (const id of ids) vm.invokeStatic(AL10, 'alBufferData', '(IILjava/nio/ByteBuffer;I)V', [id, AL_FORMAT_MONO16, bb, 48000]);
	const src = vm.invokeStatic(AL10, 'alGenSources', '()I', []);
	vm.invokeStatic(AL10, 'alSourceQueueBuffers', '(ILjava/nio/IntBuffer;)V', [src, bufs]);
	const geti = (p) => vm.invokeStatic(AL10, 'alGetSourcei', '(II)I', [src, p]);
	assert.equal(geti(AL_BUFFERS_QUEUED), 3);
	assert.equal(geti(AL_BUFFERS_PROCESSED), 0);
	vm.invokeStatic(AL10, 'alSourcePlay', '(I)V', [src]);
	advance(60);
	assert.equal(geti(AL_BUFFERS_PROCESSED), 0);
	advance(90);
	assert.equal(geti(AL_BUFFERS_PROCESSED), 1);
	// only processed buffers may be unqueued
	const two = intBuffer(vm, 2);
	vm.invokeStatic(AL10, 'alSourceUnqueueBuffers', '(ILjava/nio/IntBuffer;)V', [src, two]);
	assert.equal(vm.invokeStatic(AL10, 'alGetError', '()I', []), AL_INVALID_VALUE);
	const first = vm.invokeStatic(AL10, 'alSourceUnqueueBuffers', '(I)I', [src]);
	assert.equal(first, ids[0]);
	assert.equal(geti(AL_BUFFERS_QUEUED), 2);
	assert.equal(geti(AL_BUFFERS_PROCESSED), 0);
	vm.invokeStatic(AL10, 'alSourceQueueBuffers', '(II)V', [src, first]);
	assert.equal(geti(AL_BUFFERS_QUEUED), 3);
	advance(100);
	assert.equal(geti(AL_BUFFERS_PROCESSED), 1);
	assert.equal(geti(AL_SOURCE_STATE), AL_PLAYING);
	advance(200);
	assert.equal(geti(AL_SOURCE_STATE), AL_STOPPED);
	assert.equal(geti(AL_BUFFERS_PROCESSED), 3);
});

test('mixer output: sine buffers are attenuated by distance and equal-power panned', () => {
	const { vm, audio, advance, take } = makeAudioVm();
	const buf = sineBuffer(vm, 2, 44100, 0.5);
	const sineRms = 0.5 / Math.SQRT2;
	const src = vm.invokeStatic(AL10, 'alGenSources', '()I', []);
	vm.invokeStatic(AL10, 'alSourcei', '(III)V', [src, AL_BUFFER, buf]);

	// 2 units to the right: inverse clamped distance gives 1 / (1 + 1 * (2 - 1)) = 0.5, fully right
	vm.invokeStatic(AL10, 'alSource3f', '(IIFFF)V', [src, AL_POSITION, 2, 0, 0]);
	vm.invokeStatic(AL10, 'alSourcePlay', '(I)V', [src]);
	take();
	advance(200);
	let m = take();
	assert.ok(m.frames >= 9500 && m.frames <= 9700, `frames ${m.frames}`);
	assert.ok(m.rmsL < 1e-4, `left ${m.rmsL}`);
	assert.ok(Math.abs(m.rmsR - 0.5 * sineRms) < 0.01, `right ${m.rmsR}`);

	// 1 unit ahead (-Z): no attenuation, centered at cos(pi/4) per channel
	vm.invokeStatic(AL10, 'alSource3f', '(IIFFF)V', [src, AL_POSITION, 0, 0, -1]);
	advance(200);
	m = take();
	assert.ok(Math.abs(m.rmsL - sineRms * Math.SQRT1_2) < 0.01, `left ${m.rmsL}`);
	assert.ok(Math.abs(m.rmsR - m.rmsL) < 0.002, `right ${m.rmsR}`);

	// listener-relative source on the left; the listener turned to face +X does not move it
	const fb = vm.invokeVirtual('java/nio/ByteBuffer', 'asFloatBuffer', '()Ljava/nio/FloatBuffer;', [
		vm.invokeStatic('java/nio/ByteBuffer', 'allocateDirect', '(I)Ljava/nio/ByteBuffer;', [24]),
	]);
	fb.nativeData.floats.set([1, 0, 0, 0, 1, 0]);
	vm.invokeStatic(AL10, 'alListener', '(ILjava/nio/FloatBuffer;)V', [0x100f, fb]);
	assert.deepEqual(audio.listener.at, [1, 0, 0]);
	vm.invokeStatic(AL10, 'alSourcei', '(III)V', [src, AL_SOURCE_RELATIVE, 1]);
	vm.invokeStatic(AL10, 'alSource3f', '(IIFFF)V', [src, AL_POSITION, -1, 0, 0]);
	advance(200);
	m = take();
	assert.ok(m.rmsR < 1e-4 && Math.abs(m.rmsL - sineRms) < 0.01, `relative left ${m.rmsL} right ${m.rmsR}`);

	// absolute source at +Z is on the right of a listener facing +X (right = at x up = +Z)
	vm.invokeStatic(AL10, 'alSourcei', '(III)V', [src, AL_SOURCE_RELATIVE, 0]);
	vm.invokeStatic(AL10, 'alSource3f', '(IIFFF)V', [src, AL_POSITION, 0, 0, 1]);
	advance(200);
	m = take();
	assert.ok(m.rmsL < 1e-4 && Math.abs(m.rmsR - sineRms) < 0.01, `turned listener left ${m.rmsL} right ${m.rmsR}`);
	assert.ok(audio.stats.nonZeroSamples > 0);
});

// AudioFormat stand-in read through the same getters the lines call on the rt.jar class
function fakeAudioFormat(vm, rate, bits, channels) {
	const F = 'javax/sound/sampled/AudioFormat';
	vm.registerNative(F, 'getEncoding', '*', (a) => a[0].nativeData.enc);
	vm.registerNative(F, 'getSampleRate', '*', (a) => a[0].nativeData.rate);
	vm.registerNative(F, 'getSampleSizeInBits', '*', (a) => a[0].nativeData.bits);
	vm.registerNative(F, 'getChannels', '*', (a) => a[0].nativeData.channels);
	vm.registerNative(F, 'isBigEndian', '*', () => 0);
	vm.registerNative(F + '$Encoding', 'toString', '*', (a) => vm.createString(a[0].nativeData));
	const enc = vm.createObject(F + '$Encoding', 'PCM_SIGNED');
	return vm.createObject(F, { enc, rate, bits, channels });
}

test('javax.sound SourceDataLine: write blocks past the buffer, drain plays it out, positions advance', () => {
	const { vm, audio, clock, take } = makeAudioVm();
	const fmt = fakeAudioFormat(vm, 8000, 16, 1);
	const line = vm.invokeStatic('javax/sound/sampled/AudioSystem', 'getSourceDataLine', '(Ljavax/sound/sampled/AudioFormat;)Ljavax/sound/sampled/SourceDataLine;', [fmt]);
	assert.ok(vm.isAssignableFrom('javax/sound/sampled/SourceDataLine', line.cls));
	const SDL = 'javax/sound/sampled/SourceDataLine';
	vm.invokeVirtual(SDL, 'open', '(Ljavax/sound/sampled/AudioFormat;I)V', [line, fmt, 1600]);
	assert.equal(vm.invokeVirtual(SDL, 'getBufferSize', '()I', [line]), 1600);
	assert.equal(vm.invokeVirtual(SDL, 'available', '()I', [line]), 1600);
	vm.invokeVirtual(SDL, 'start', '()V', [line]);
	const data = vm.createPrimitiveArray(8, 4000);
	const dv = new DataView(data.array.buffer);
	for (let i = 0; i < 2000; i++) dv.setInt16(i * 2, Math.round(Math.sin(i * 0.3) * 12000), true);
	const t0 = clock.t;
	assert.equal(vm.invokeVirtual(SDL, 'write', '([BII)I', [line, data, 0, 1600]), 1600);
	assert.equal(vm.invokeVirtual(SDL, 'available', '()I', [line]), 0);
	assert.equal(vm.invokeVirtual(SDL, 'isRunning', '()Z', [line]), 1);
	assert.equal(clock.t, t0);
	// from here the clock moves 2 ms per read, so the blocking loops see the mixer progress;
	// a write that does not fit waits for it to free 100 ms (800 frames)
	audio.now = () => (clock.t += 2);
	assert.equal(vm.invokeVirtual(SDL, 'write', '([BII)I', [line, data, 1600, 2400]), 2400);
	assert.ok(clock.t - t0 >= 100, `write returned after ${clock.t - t0} ms of mixer time`);
	vm.invokeVirtual(SDL, 'drain', '()V', [line]);
	assert.ok(clock.t - t0 >= 250, `drain returned after ${clock.t - t0} ms`);
	assert.equal(vm.invokeVirtual(SDL, 'getLongFramePosition', '()J', [line]), 2000n);
	assert.equal(vm.invokeVirtual(SDL, 'getMicrosecondPosition', '()J', [line]), 250000n);
	assert.equal(vm.invokeVirtual(SDL, 'isRunning', '()Z', [line]), 0);
	const m = take();
	assert.ok(m.rmsL > 0.1 && Math.abs(m.rmsL - m.rmsR) < 1e-3, `rms ${m.rmsL} ${m.rmsR}`);
	vm.invokeVirtual(SDL, 'close', '()V', [line]);
	assert.equal(vm.invokeVirtual(SDL, 'isOpen', '()Z', [line]), 0);
});

test('javax.sound Clip: loop(n) replays, LOOP_CONTINUOUSLY keeps going until stop, start at end is a no-op', () => {
	const { vm, advance } = makeAudioVm();
	const fmt = fakeAudioFormat(vm, 8000, 8, 1);
	const clip = vm.invokeStatic('javax/sound/sampled/AudioSystem', 'getClip', '()Ljavax/sound/sampled/Clip;', []);
	const C = 'javax/sound/sampled/Clip';
	const pcm = vm.createPrimitiveArray(8, 800);
	for (let i = 0; i < 800; i++) pcm.array[i] = (i & 8) !== 0 ? 60 : -60;
	vm.invokeVirtual(C, 'open', '(Ljavax/sound/sampled/AudioFormat;[BII)V', [clip, fmt, pcm, 0, 800]);
	assert.equal(vm.invokeVirtual(C, 'getFrameLength', '()I', [clip]), 800);
	assert.equal(vm.invokeVirtual(C, 'getMicrosecondLength', '()J', [clip]), 100000n);
	const running = () => vm.invokeVirtual(C, 'isRunning', '()Z', [clip]);
	vm.invokeVirtual(C, 'loop', '(I)V', [clip, 1]);
	advance(150);
	assert.equal(running(), 1);
	advance(80);
	assert.equal(running(), 0);
	assert.equal(vm.invokeVirtual(C, 'getFramePosition', '()I', [clip]), 800);
	vm.invokeVirtual(C, 'start', '()V', [clip]);
	assert.equal(running(), 0);
	vm.invokeVirtual(C, 'setFramePosition', '(I)V', [clip, 400]);
	vm.invokeVirtual(C, 'start', '()V', [clip]);
	assert.equal(running(), 1);
	advance(40);
	assert.ok(Math.abs(vm.invokeVirtual(C, 'getFramePosition', '()I', [clip]) - 720) <= 2);
	vm.invokeVirtual(C, 'stop', '()V', [clip]);
	vm.invokeVirtual(C, 'setFramePosition', '(I)V', [clip, 0]);
	vm.invokeVirtual(C, 'loop', '(I)V', [clip, -1]);
	advance(1000);
	assert.equal(running(), 1);
	vm.invokeVirtual(C, 'stop', '()V', [clip]);
	assert.equal(running(), 0);
});

test('paulscode SimpleThread: one cooperative step per pump, ends at the second snooze, exits through dying()', () => {
	const cp = new JarClassPath();
	const st = new ClassBuilder('paulscode/sound/SimpleThread', 'java/lang/Thread');
	st.addMethod(ACC_PUBLIC, 'snooze', '(J)V', [0xb1], 2, 3);
	cp.addClassBytes(st.build());

	const cb = new ClassBuilder('TestCmdThread', 'paulscode/sound/SimpleThread');
	cb.addField(ACC_PUBLIC, 'dying', 'Z');
	cb.addField(ACC_PUBLIC | ACC_STATIC, 'passes', 'I');
	cb.addField(ACC_PUBLIC | ACC_STATIC, 'finished', 'I');
	const snooze = cb.addMethodref('TestCmdThread', 'snooze', '(J)V');
	const dying = cb.addFieldref('TestCmdThread', 'dying', 'Z');
	const passes = cb.addFieldref('TestCmdThread', 'passes', 'I');
	const finished = cb.addFieldref('TestCmdThread', 'finished', 'I');
	const u2 = (v) => [(v >> 8) & 0xff, v & 0xff];
	// run(): snooze(100); while (!dying) { passes++; snooze(100); } finished = 1;
	cb.addMethod(ACC_PUBLIC, 'run', '()V', [
		0x2a, 0x10, 100, 0x85, 0xb6, ...u2(snooze), // 0: snooze at the loop top
		0x2a, 0xb4, ...u2(dying), // 7
		0x9a, ...u2(21), // 11: ifne -> 32
		0xb2, ...u2(passes), 0x04, 0x60, 0xb3, ...u2(passes), // 14
		0x2a, 0x10, 100, 0x85, 0xb6, ...u2(snooze), // 22
		0xa7, ...u2(-22 & 0xffff), // 29: goto 7
		0x04, 0xb3, ...u2(finished), // 32
		0xb1, // 36
	], 4, 2);
	cp.addClassBytes(cb.build());

	const runner = new ClassBuilder('TestLoader', 'java/lang/Object', ['java/lang/Runnable']);
	runner.addField(ACC_PUBLIC | ACC_STATIC, 'ran', 'I');
	const ran = runner.addFieldref('TestLoader', 'ran', 'I');
	runner.addMethod(ACC_PUBLIC, 'run', '()V', [0x04, 0xb3, ...u2(ran), 0xb1], 2, 1);
	cp.addClassBytes(runner.build());

	const vm = new JavaVm(cp, { jitThreshold: 1000 });
	const t = vm.createObject('TestCmdThread');
	const stat = (name) => vm.loadClass('TestCmdThread').staticFields.get(`${name}:I`);
	vm.invokeVirtual('java/lang/Thread', 'start', '()V', [t]);
	assert.equal(vm.invokeVirtual('java/lang/Thread', 'isAlive', '()Z', [t]), 1);
	assert.equal(stat('passes'), 0);
	vm.pumpCooperativeThreads();
	assert.equal(stat('passes'), 1);
	// Thread.sleep and a snooze outside the step are idle points that pump the thread
	vm.invokeStatic('java/lang/Thread', 'sleep', '(J)V', [10n]);
	vm.invokeVirtual('TestCmdThread', 'snooze', '(J)V', [t, 10n]);
	assert.equal(stat('passes'), 3);
	t.fields.set('dying:Z', 1);
	vm.pumpCooperativeThreads();
	assert.equal(stat('finished'), 1);
	assert.equal(stat('passes'), 3);
	assert.equal(vm.invokeVirtual('java/lang/Thread', 'isAlive', '()Z', [t]), 0);

	// the "Sound Library Loader" runnable finishes inside start()
	const loader = vm.createObject('java/lang/Thread', { name: 'Sound Library Loader' });
	loader.fields.set('target:Ljava/lang/Runnable;', vm.createObject('TestLoader'));
	vm.invokeVirtual('java/lang/Thread', 'start', '()V', [loader]);
	assert.equal(vm.loadClass('TestLoader').staticFields.get('ran:I'), 1);
});
