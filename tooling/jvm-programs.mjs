// Test programs for the vibe-jvm differential (tooling/jvm-diff.mjs). Each builds one class
// with a main method; output goes through System.out so the TS and Rust JVMs can be compared.

import { ClassAsm } from './jvm-asm.mjs';

const PS = 'java/io/PrintStream';
const SB = 'java/lang/StringBuilder';
const OUT = ['getstatic', 'java/lang/System', 'out', `L${PS};`];
const println = (d) => ['invokevirtual', PS, 'println', `(${d})V`];
const sbNew = [['new', SB], ['dup'], ['invokespecial', SB, '<init>', '()V']];
const app = (d) => ['invokevirtual', SB, 'append', `(${d})L${SB};`];
const sbStr = ['invokevirtual', SB, 'toString', '()Ljava/lang/String;'];
const MAIN = '([Ljava/lang/String;)V';
const PUBSTATIC = 0x0009;

// print "label=" + <value insns of type d>
function show(label, value, d) {
	return [OUT, ...sbNew, ['ldc', `${label}=`], app('Ljava/lang/String;'), ...value, app(d), sbStr, println('Ljava/lang/String;')];
}

function hello() {
	const c = new ClassAsm('Hello');
	c.method(PUBSTATIC, 'main', MAIN, [OUT, ['ldc', 'Hello, World!'], println('Ljava/lang/String;'), OUT, ['iconst', 42], println('I'), ['return']]);
	return c;
}

function arith() {
	const c = new ClassAsm('Arith');
	const I = (v) => [['iconst', v]];
	const L = (v) => [['ldc_l', v]];
	const D = (v) => [['ldc_d', v]];
	const F = (v) => [['ldc_f', v]];
	c.method(PUBSTATIC, 'main', MAIN, [
		...show('iadd_ovf', [...I(2147483647), ...I(1), ['iadd']], 'I'),
		...show('idiv', [...I(-7), ...I(2), ['idiv']], 'I'),
		...show('irem', [...I(-7), ...I(2), ['irem']], 'I'),
		...show('imin_div', [...I(-2147483648), ...I(-1), ['idiv']], 'I'),
		...show('ishl', [...I(1), ...I(33), ['ishl']], 'I'),
		...show('ishr', [...I(-16), ...I(2), ['ishr']], 'I'),
		...show('iushr', [...I(-16), ...I(28), ['iushr']], 'I'),
		...show('imul', [...I(123456789), ...I(987654321), ['imul']], 'I'),
		...show('lmul', [...L(123456789123n), ...L(987654321987n), ['lmul']], 'J'),
		...show('ldiv', [...L(-9000000000000000000n), ...L(7n), ['ldiv']], 'J'),
		...show('lrem', [...L(-9000000000000000000n), ...L(7n), ['lrem']], 'J'),
		...show('lshl', [...L(1n), ...I(65), ['lshl']], 'J'),
		...show('lushr', [...L(-1n), ...I(60), ['lushr']], 'J'),
		...show('lcmp', [...L(5n), ...L(9n), ['lcmp']], 'I'),
		...show('i2l', [...I(-5), ['i2l']], 'J'),
		...show('l2i', [...L(0x1234567890n), ['l2i']], 'I'),
		...show('d2i_nan', [...D(NaN), ['d2i']], 'I'),
		...show('d2i_big', [...D(1e20), ['d2i']], 'I'),
		...show('d2l_neg', [...D(-1e30), ['d2l']], 'J'),
		...show('f2i', [...F(-3.75), ['f2i']], 'I'),
		...show('i2b', [...I(300), ['i2b']], 'I'),
		...show('i2c', [...I(-1), ['i2c']], 'I'),
		...show('i2s', [...I(70000), ['i2s']], 'I'),
		...show('dcmpl_nan', [...D(NaN), ...D(1), ['dcmpl']], 'I'),
		...show('dcmpg_nan', [...D(NaN), ...D(1), ['dcmpg']], 'I'),
		...show('fcmpl', [...F(2.5), ...F(1.5), ['fcmpl']], 'I'),
		...show('drem', [...D(10.5), ...D(3), ['drem']], 'D'),
		...show('ddiv', [...D(1), ...D(3), ['ddiv']], 'D'),
		...show('fdiv', [...F(1), ...F(3), ['fdiv']], 'F'),
		...show('dmul', [...D(1e300), ...D(1e10), ['dmul']], 'D'),
		...show('dneg', [...D(0), ['dneg']], 'D'),
		...show('i2f', [...I(16777217), ['i2f']], 'F'),
		...show('l2d', [...L(9007199254740993n), ['l2d']], 'D'),
		...show('char', [...I(65)], 'C'),
		...show('bool', [...I(1)], 'Z'),
		// dup2 / pop2 on category-2 values
		...show('dup2', [...L(21n), ['dup2'], ['ladd']], 'J'),
		...show('pop2', [...I(7), ...D(2.5), ['pop2']], 'I'),
		...show('dup_x1', [...I(1), ...I(2), ['dup_x1'], ['isub'], ['isub']], 'I'),
		['return'],
	]);
	return c;
}

function loops() {
	const c = new ClassAsm('Loops');
	// static int sumTo(int n)
	c.method(PUBSTATIC, 'sumTo', '(I)I', [
		['iconst', 0], ['istore', 1], ['iconst', 1], ['istore', 2],
		['label', 'top'], ['iload', 2], ['iload', 0], ['if_icmpgt', 'end'],
		['iload', 1], ['iload', 2], ['iadd'], ['istore', 1], ['iinc', 2, 1], ['goto', 'top'],
		['label', 'end'], ['iload', 1], ['ireturn'],
	]);
	// static int fib(int n) recursive
	c.method(PUBSTATIC, 'fib', '(I)I', [
		['iload', 0], ['iconst', 2], ['if_icmpge', 'rec'], ['iload', 0], ['ireturn'],
		['label', 'rec'], ['iload', 0], ['iconst', 1], ['isub'], ['invokestatic', 'Loops', 'fib', '(I)I'],
		['iload', 0], ['iconst', 2], ['isub'], ['invokestatic', 'Loops', 'fib', '(I)I'], ['iadd'], ['ireturn'],
	]);
	// static String kind(int k): tableswitch and lookupswitch
	c.method(PUBSTATIC, 'kind', '(I)Ljava/lang/String;', [
		['iload', 0], ['tableswitch', 0, 3, 'big', ['z', 'o', 't', 'th']],
		['label', 'z'], ['ldc', 'zero'], ['areturn'],
		['label', 'o'], ['ldc', 'one'], ['areturn'],
		['label', 't'], ['ldc', 'two'], ['areturn'],
		['label', 'th'], ['ldc', 'three'], ['areturn'],
		['label', 'big'], ['iload', 0], ['lookupswitch', 'dflt', [[100, 'h'], [-5, 'm'], [1000000, 'mil']]],
		['label', 'h'], ['ldc', 'hundred'], ['areturn'],
		['label', 'm'], ['ldc', 'minus five'], ['areturn'],
		['label', 'mil'], ['ldc', 'million'], ['areturn'],
		['label', 'dflt'], ['ldc', 'other'], ['areturn'],
	]);
	const kinds = [0, 1, 2, 3, 4, 100, -5, 1000000, 7];
	c.method(PUBSTATIC, 'main', MAIN, [
		...show('sumTo(100000)', [['ldc', 'x'], ['pop'], ['iconst', 100000], ['invokestatic', 'Loops', 'sumTo', '(I)I']], 'I'),
		...show('fib(20)', [['iconst', 20], ['invokestatic', 'Loops', 'fib', '(I)I']], 'I'),
		...kinds.flatMap((k) => show(`kind(${k})`, [['iconst', k], ['invokestatic', 'Loops', 'kind', '(I)Ljava/lang/String;']], 'Ljava/lang/String;')),
		['return'],
	]);
	return c;
}

function objects() {
	const c = new ClassAsm('Objects');
	const animal = new ClassAsm('Animal');
	animal.field(0x0001, 'legs', 'I');
	animal.method(0x0001, '<init>', '(I)V', [['aload', 0], ['invokespecial', 'java/lang/Object', '<init>', '()V'], ['aload', 0], ['iload', 1], ['putfield', 'Animal', 'legs', 'I'], ['return']]);
	animal.method(0x0001, 'speak', '()Ljava/lang/String;', [['ldc', '...'], ['areturn']]);
	animal.method(0x0001, 'toString', '()Ljava/lang/String;', [
		...sbNew, ['aload', 0], ['invokevirtual', 'Animal', 'speak', '()Ljava/lang/String;'], app('Ljava/lang/String;'),
		['ldc', ' legs='], app('Ljava/lang/String;'), ['aload', 0], ['getfield', 'Animal', 'legs', 'I'], app('I'), sbStr, ['areturn'],
	]);
	const dog = new ClassAsm('Dog', 'Animal', ['java/lang/Comparable']);
	dog.field(0x0001, 'legs', 'I'); // shadows Animal.legs
	dog.method(0x0001, '<init>', '()V', [['aload', 0], ['iconst', 4], ['invokespecial', 'Animal', '<init>', '(I)V'], ['aload', 0], ['iconst', 99], ['putfield', 'Dog', 'legs', 'I'], ['return']]);
	dog.method(0x0001, 'speak', '()Ljava/lang/String;', [['ldc', 'woof'], ['areturn']]);
	dog.method(0x0001, 'compareTo', '(Ljava/lang/Object;)I', [['iconst', 0], ['ireturn']]);
	c.method(PUBSTATIC, 'main', MAIN, [
		['new', 'Dog'], ['dup'], ['invokespecial', 'Dog', '<init>', '()V'], ['astore', 1],
		OUT, ['aload', 1], ['invokevirtual', 'java/lang/Object', 'toString', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		...show('dog.legs', [['aload', 1], ['getfield', 'Dog', 'legs', 'I']], 'I'),
		...show('instanceof Animal', [['aload', 1], ['instanceof', 'Animal']], 'Z'),
		...show('instanceof Comparable', [['aload', 1], ['instanceof', 'java/lang/Comparable']], 'Z'),
		...show('instanceof String', [['aload', 1], ['instanceof', 'java/lang/String']], 'Z'),
		// int[][] grid = new int[3][4]; grid[2][3] = 7
		['iconst', 3], ['iconst', 4], ['multianewarray', '[[I', 2], ['astore', 2],
		['aload', 2], ['iconst', 2], ['aaload'], ['iconst', 3], ['iconst', 7], ['iastore'],
		...show('grid[2][3]', [['aload', 2], ['iconst', 2], ['aaload'], ['iconst', 3], ['iaload']], 'I'),
		...show('grid.length', [['aload', 2], ['arraylength']], 'I'),
		// int[] a = {5,3,9,1,7}; Arrays.sort(a); Arrays.toString(a)
		['iconst', 5], ['newarray', 'int'], ['astore', 3],
		...[5, 3, 9, 1, 7].flatMap((v, i) => [['aload', 3], ['iconst', i], ['iconst', v], ['iastore']]),
		['aload', 3], ['invokestatic', 'java/util/Arrays', 'sort', '([I)V'],
		OUT, ['aload', 3], ['invokestatic', 'java/util/Arrays', 'toString', '([I)Ljava/lang/String;'], println('Ljava/lang/String;'),
		// char[] -> String, arraycopy
		['ldc', 'abcdef'], ['invokevirtual', 'java/lang/String', 'toCharArray', '()[C'], ['astore', 4],
		['aload', 4], ['iconst', 0], ['aload', 4], ['iconst', 2], ['iconst', 3], ['invokestatic', 'java/lang/System', 'arraycopy', '(Ljava/lang/Object;ILjava/lang/Object;II)V'],
		OUT, ['new', 'java/lang/String'], ['dup'], ['aload', 4], ['invokespecial', 'java/lang/String', '<init>', '([C)V'], println('Ljava/lang/String;'),
		// checkcast failure caught
		['label', 'cs'], ['aload', 1], ['checkcast', 'java/lang/String'], ['pop'], ['label', 'ce'], ['goto', 'after'],
		['label', 'ch'], ['astore', 5], OUT, ['aload', 5], ['invokevirtual', 'java/lang/Throwable', 'getMessage', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		['label', 'after'],
		['return'],
	], { ex: [['cs', 'ce', 'ch', 'java/lang/ClassCastException']] });
	return [c, animal, dog];
}

function exceptions() {
	const c = new ClassAsm('Exc');
	c.method(PUBSTATIC, 'thrower', '(I)I', [
		['iload', 0], ['ifne', 'nz'], ['new', 'java/lang/IllegalStateException'], ['dup'], ['ldc', 'zero!'],
		['invokespecial', 'java/lang/IllegalStateException', '<init>', '(Ljava/lang/String;)V'], ['athrow'],
		['label', 'nz'], ['iconst', 100], ['iload', 0], ['idiv'], ['ireturn'],
	]);
	c.method(PUBSTATIC, 'main', MAIN, [
		// div by zero caught as ArithmeticException
		['label', 's1'], ['iconst', 1], ['iconst', 0], ['idiv'], ['pop'], ['label', 'e1'], ['goto', 'n1'],
		['label', 'h1'], ['astore', 1], OUT, ['aload', 1], ['invokevirtual', 'java/lang/Throwable', 'getMessage', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		['label', 'n1'],
		// array index out of bounds
		['label', 's2'], ['iconst', 3], ['newarray', 'int'], ['iconst', 5], ['iaload'], ['pop'], ['label', 'e2'], ['goto', 'n2'],
		['label', 'h2'], ['astore', 1], OUT, ['aload', 1], ['invokevirtual', 'java/lang/Object', 'getClass', '()Ljava/lang/Class;'],
		['invokevirtual', 'java/lang/Class', 'getName', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		OUT, ['aload', 1], ['invokevirtual', 'java/lang/Throwable', 'getMessage', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		['label', 'n2'],
		// thrown from a callee, caught by superclass type in the caller
		['label', 's3'], ['iconst', 0], ['invokestatic', 'Exc', 'thrower', '(I)I'], ['pop'], ['label', 'e3'], ['goto', 'n3'],
		['label', 'h3'], ['astore', 1], OUT, ['aload', 1], ['invokevirtual', 'java/lang/Throwable', 'getMessage', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		['label', 'n3'],
		...show('thrower(4)', [['iconst', 4], ['invokestatic', 'Exc', 'thrower', '(I)I']], 'I'),
		// nested try with a catch-all handler (finally shape)
		['label', 's4'], ['label', 's5'], ['aconst_null'], ['invokevirtual', 'java/lang/Object', 'hashCode', '()I'], ['pop'], ['label', 'e5'], ['goto', 'n5'],
		['label', 'h5'], ['pop'], OUT, ['ldc', 'caught NPE'], println('Ljava/lang/String;'), ['goto', 'n5'],
		['label', 'n5'], ['label', 'e4'], OUT, ['ldc', 'finally'], println('Ljava/lang/String;'), ['goto', 'n4'],
		['label', 'h4'], ['pop'], OUT, ['ldc', 'outer'], println('Ljava/lang/String;'),
		['label', 'n4'],
		['return'],
	], {
		ex: [
			['s1', 'e1', 'h1', 'java/lang/ArithmeticException'],
			['s2', 'e2', 'h2', 'java/lang/RuntimeException'],
			['s3', 'e3', 'h3', 'java/lang/RuntimeException'],
			['s5', 'e5', 'h5', 'java/lang/NullPointerException'],
			['s4', 'e4', 'h4', null],
		],
	});
	return c;
}

function collections() {
	const c = new ClassAsm('Coll');
	const HM = 'java/util/HashMap';
	const AL = 'java/util/ArrayList';
	c.method(PUBSTATIC, 'main', MAIN, [
		['new', HM], ['dup'], ['invokespecial', HM, '<init>', '()V'], ['astore', 1],
		['iconst', 0], ['istore', 2],
		['label', 'put'], ['iload', 2], ['iconst', 200], ['if_icmpge', 'putdone'],
		['aload', 1], ...sbNew, ['ldc', 'k'], app('Ljava/lang/String;'), ['iload', 2], app('I'), sbStr,
		['iload', 2], ['iload', 2], ['imul'], ['invokestatic', 'java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;'],
		['invokevirtual', HM, 'put', '(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;'], ['pop'],
		['iinc', 2, 1], ['goto', 'put'], ['label', 'putdone'],
		...show('size', [['aload', 1], ['invokevirtual', HM, 'size', '()I']], 'I'),
		...show('k77', [['aload', 1], ['ldc', 'k77'], ['invokevirtual', HM, 'get', '(Ljava/lang/Object;)Ljava/lang/Object;']], 'Ljava/lang/Object;'),
		// ArrayList of strings, Collections.sort, toString
		['new', AL], ['dup'], ['invokespecial', AL, '<init>', '()V'], ['astore', 3],
		...['pear', 'apple', 'fig', 'banana', 'cherry'].flatMap((s) => [['aload', 3], ['ldc', s], ['invokevirtual', AL, 'add', '(Ljava/lang/Object;)Z'], ['pop']]),
		['aload', 3], ['invokestatic', 'java/util/Collections', 'sort', '(Ljava/util/List;)V'],
		OUT, ['aload', 3], ['invokevirtual', 'java/lang/Object', 'toString', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		// String.format
		OUT, ['ldc', '%d|%s|%.3f|%08X'], ['iconst', 4], ['anewarray', 'java/lang/Object'],
		['dup'], ['iconst', 0], ['iconst', 42], ['invokestatic', 'java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;'], ['aastore'],
		['dup'], ['iconst', 1], ['ldc', 'str'], ['aastore'],
		['dup'], ['iconst', 2], ['ldc_d', Math.PI], ['invokestatic', 'java/lang/Double', 'valueOf', '(D)Ljava/lang/Double;'], ['aastore'],
		['dup'], ['iconst', 3], ['iconst', 48879], ['invokestatic', 'java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;'], ['aastore'],
		['invokestatic', 'java/lang/String', 'format', '(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;'], println('Ljava/lang/String;'),
		// BigInteger 50!
		['ldc_l', 1n], ['invokestatic', 'java/math/BigInteger', 'valueOf', '(J)Ljava/math/BigInteger;'], ['astore', 4],
		['iconst', 2], ['istore', 2],
		['label', 'fact'], ['iload', 2], ['iconst', 50], ['if_icmpgt', 'factdone'],
		['aload', 4], ['iload', 2], ['i2l'], ['invokestatic', 'java/math/BigInteger', 'valueOf', '(J)Ljava/math/BigInteger;'],
		['invokevirtual', 'java/math/BigInteger', 'multiply', '(Ljava/math/BigInteger;)Ljava/math/BigInteger;'], ['astore', 4],
		['iinc', 2, 1], ['goto', 'fact'], ['label', 'factdone'],
		OUT, ['aload', 4], ['invokevirtual', 'java/math/BigInteger', 'toString', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		...show('hash', [['ldc', 'The quick brown fox'], ['invokevirtual', 'java/lang/String', 'hashCode', '()I']], 'I'),
		...show('upper', [['ldc', 'mixed Case'], ['invokevirtual', 'java/lang/String', 'toUpperCase', '()Ljava/lang/String;']], 'Ljava/lang/String;'),
		...show('dtoa', [['ldc_d', 0.1], ['ldc_d', 0.2], ['dadd']], 'D'),
		...show('ftoa', [['ldc_f', 1.1]], 'F'),
		['return'],
	]);
	return c;
}

function lambdas() {
	const c = new ClassAsm('Lam');
	c.method(0x100a, 'lambda$add', '(II)I', [['iload', 0], ['iload', 1], ['iadd'], ['ireturn']]);
	c.method(0x100a, 'lambda$len', '(Ljava/lang/String;)Ljava/lang/Integer;', [
		['aload', 0], ['invokevirtual', 'java/lang/String', 'length', '()I'], ['invokestatic', 'java/lang/Integer', 'valueOf', '(I)Ljava/lang/Integer;'], ['areturn'],
	]);
	const addIndy = c.lambda('applyAsInt', '(I)Ljava/util/function/IntUnaryOperator;', '(I)I', 'Lam', 'lambda$add', '(II)I');
	const lenIndy = c.lambda('apply', '()Ljava/util/function/Function;', '(Ljava/lang/Object;)Ljava/lang/Object;', 'Lam', 'lambda$len', '(Ljava/lang/String;)Ljava/lang/Integer;');
	const AL = 'java/util/ArrayList';
	c.method(PUBSTATIC, 'main', MAIN, [
		['iconst', 10], ['invokedynamic', addIndy], ['astore', 1],
		...show('add10(32)', [['aload', 1], ['iconst', 32], ['invokeinterface', 'java/util/function/IntUnaryOperator', 'applyAsInt', '(I)I']], 'I'),
		['new', AL], ['dup'], ['invokespecial', AL, '<init>', '()V'], ['astore', 2],
		...['a', 'bbb', 'cc', 'dddd'].flatMap((s) => [['aload', 2], ['ldc', s], ['invokevirtual', AL, 'add', '(Ljava/lang/Object;)Z'], ['pop']]),
		// list.stream().map(String::length via lambda).collect(Collectors.toList())
		OUT, ['aload', 2], ['invokevirtual', AL, 'stream', '()Ljava/util/stream/Stream;'],
		['invokedynamic', lenIndy], ['invokeinterface', 'java/util/stream/Stream', 'map', '(Ljava/util/function/Function;)Ljava/util/stream/Stream;'],
		['invokestatic', 'java/util/stream/Collectors', 'toList', '()Ljava/util/stream/Collector;'],
		['invokeinterface', 'java/util/stream/Stream', 'collect', '(Ljava/util/stream/Collector;)Ljava/lang/Object;'],
		['invokevirtual', 'java/lang/Object', 'toString', '()Ljava/lang/String;'], println('Ljava/lang/String;'),
		['return'],
	]);
	return c;
}

function bench() {
	const c = new ClassAsm('Bench');
	// static int sieve(int n): count primes below n
	c.method(PUBSTATIC, 'sieve', '(I)I', [
		['iload', 0], ['newarray', 'boolean'], ['astore', 1], ['iconst', 0], ['istore', 2], ['iconst', 2], ['istore', 3],
		['label', 'outer'], ['iload', 3], ['iload', 0], ['if_icmpge', 'done'],
		['aload', 1], ['iload', 3], ['baload'], ['ifne', 'next'],
		['iinc', 2, 1], ['iload', 3], ['iload', 3], ['imul'], ['istore', 4],
		['label', 'inner'], ['iload', 4], ['iload', 0], ['if_icmpge', 'next'], ['iload', 4], ['iflt', 'next'],
		['aload', 1], ['iload', 4], ['iconst', 1], ['bastore'], ['iload', 4], ['iload', 3], ['iadd'], ['istore', 4], ['goto', 'inner'],
		['label', 'next'], ['iinc', 3, 1], ['goto', 'outer'],
		['label', 'done'], ['iload', 2], ['ireturn'],
	]);
	c.method(PUBSTATIC, 'fib', '(I)I', [
		['iload', 0], ['iconst', 2], ['if_icmpge', 'rec'], ['iload', 0], ['ireturn'],
		['label', 'rec'], ['iload', 0], ['iconst', 1], ['isub'], ['invokestatic', 'Bench', 'fib', '(I)I'],
		['iload', 0], ['iconst', 2], ['isub'], ['invokestatic', 'Bench', 'fib', '(I)I'], ['iadd'], ['ireturn'],
	]);
	// static long mix(int n): long and double arithmetic loop
	c.method(PUBSTATIC, 'mix', '(I)J', [
		['ldc_l', 1n], ['lstore', 1], ['dconst_1'], ['dstore', 3], ['iconst', 0], ['istore', 5],
		['label', 'top'], ['iload', 5], ['iload', 0], ['if_icmpge', 'end'],
		['lload', 1], ['ldc_l', 6364136223846793005n], ['lmul'], ['ldc_l', 1442695040888963407n], ['ladd'], ['lstore', 1],
		['dload', 3], ['ldc_d', 1.0000001], ['dmul'], ['dstore', 3], ['iinc', 5, 1], ['goto', 'top'],
		['label', 'end'], ['lload', 1], ['dload', 3], ['d2l'], ['lxor'], ['lreturn'],
	]);
	c.method(PUBSTATIC, 'main', MAIN, [
		...show('sieve(2000000)', [['ldc', 'x'], ['pop'], ['ldc_l', 0n], ['pop2'], ['iconst', 2000000], ['invokestatic', 'Bench', 'sieve', '(I)I']], 'I'),
		...show('fib(27)', [['iconst', 27], ['invokestatic', 'Bench', 'fib', '(I)I']], 'I'),
		...show('mix(3000000)', [['iconst', 3000000], ['invokestatic', 'Bench', 'mix', '(I)J']], 'J'),
		['return'],
	]);
	return c;
}


function sound() {
	const c = new ClassAsm('Sound');
	const AF = 'javax/sound/sampled/AudioFormat';
	const SDL = 'javax/sound/sampled/SourceDataLine';
	const CLIP = 'javax/sound/sampled/Clip';
	// byte[] tone(int frames): 16-bit mono little-endian 440 Hz sine at 22050 Hz
	c.method(PUBSTATIC, 'tone', '(I)[B', [
		['iload', 0], ['iconst', 2], ['imul'], ['newarray', 'byte'], ['astore', 1], ['iconst', 0], ['istore', 2],
		['label', 'top'], ['iload', 2], ['iload', 0], ['if_icmpge', 'end'],
		['ldc_d', 2 * Math.PI * 440 / 22050], ['iload', 2], ['i2d'], ['dmul'], ['invokestatic', 'java/lang/Math', 'sin', '(D)D'],
		['ldc_d', 12000], ['dmul'], ['d2i'], ['istore', 3],
		['aload', 1], ['iload', 2], ['iconst', 2], ['imul'], ['iload', 3], ['i2b'], ['bastore'],
		['aload', 1], ['iload', 2], ['iconst', 2], ['imul'], ['iconst', 1], ['iadd'], ['iload', 3], ['iconst', 8], ['ishr'], ['i2b'], ['bastore'],
		['iinc', 2, 1], ['goto', 'top'], ['label', 'end'], ['aload', 1], ['areturn'],
	]);
	c.method(PUBSTATIC, 'main', MAIN, [
		['new', AF], ['dup'], ['ldc_f', 22050], ['iconst', 16], ['iconst', 1], ['iconst', 1], ['iconst', 0],
		['invokespecial', AF, '<init>', '(FIIZZ)V'], ['astore', 1],
		['aload', 1], ['invokestatic', 'javax/sound/sampled/AudioSystem', 'getSourceDataLine', `(L${AF};)L${SDL};`], ['astore', 2],
		['aload', 2], ['aload', 1], ['invokeinterface', SDL, 'open', `(L${AF};)V`],
		['aload', 2], ['invokeinterface', SDL, 'start', '()V'],
		['iconst', 4410], ['invokestatic', 'Sound', 'tone', '(I)[B'], ['astore', 3],
		...show('written', [['aload', 2], ['aload', 3], ['iconst', 0], ['aload', 3], ['arraylength'], ['invokeinterface', SDL, 'write', '([BII)I']], 'I'),
		['aload', 2], ['invokeinterface', SDL, 'drain', '()V'],
		...show('sdlOpen', [['aload', 2], ['invokeinterface', SDL, 'isOpen', '()Z']], 'Z'),
		['aload', 2], ['invokeinterface', SDL, 'close', '()V'],
		// Clip with the same tone
		['invokestatic', 'javax/sound/sampled/AudioSystem', 'getClip', `()L${CLIP};`], ['astore', 4],
		['aload', 4], ['aload', 1], ['aload', 3], ['iconst', 0], ['aload', 3], ['arraylength'], ['invokeinterface', CLIP, 'open', `(L${AF};[BII)V`],
		...show('clipFrames', [['aload', 4], ['invokeinterface', CLIP, 'getFrameLength', '()I']], 'I'),
		...show('clipMicros', [['aload', 4], ['invokeinterface', CLIP, 'getMicrosecondLength', '()J']], 'J'),
		['aload', 4], ['invokeinterface', CLIP, 'start', '()V'],
		['aload', 4], ['invokeinterface', CLIP, 'drain', '()V'],
		...show('clipRunning', [['aload', 4], ['invokeinterface', CLIP, 'isRunning', '()Z']], 'Z'),
		['aload', 4], ['invokeinterface', CLIP, 'close', '()V'],
		OUT, ['ldc', 'sound done'], println('Ljava/lang/String;'),
		['return'],
	]);
	return c;
}

export const PROGRAMS = { Hello: hello, Arith: arith, Loops: loops, Objects: objects, Exc: exceptions, Coll: collections, Lam: lambdas, Bench: bench, Sound: sound };
