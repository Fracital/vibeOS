// GNU coreutils 9.7 lib/randint.c (GPL-3.0-or-later).
// Copyright (C) 2006-2025 Free Software Foundation, Inc. Written by Paul Eggert.
export type RandRead = (size: number) => Promise<Uint8Array>;
export class RandintSource {
	private randnum = 0n;
	private randmax = 0n;
	private source: RandRead;
	constructor(source: RandRead) {this.source=source;}
	// randint_genmax: retain unused entropy, including rejected ranges.
	async randint_genmax(genmax: bigint): Promise<bigint> {
		let randnum = this.randnum, randmax = this.randmax;
		const choices = genmax + 1n;
		if(genmax < 0n || genmax > 0xffffffffffffffffn) throw RangeError('invalid random range');
		while(true) {
			if(randmax < genmax) {
				let i = 0, rmax = randmax;
				do {rmax = BigInt.asUintN(64,(rmax << 8n) + 255n);i++;} while(rmax < genmax);
				const buf = await this.source(i);
				if(buf.length !== i) throw Error('end of file');
				i = 0;
				do {randnum=BigInt.asUintN(64,(randnum << 8n)+BigInt(buf[i++]));randmax=BigInt.asUintN(64,(randmax<<8n)+255n);} while(randmax < genmax);
			}
			if(randmax===genmax){this.randnum=this.randmax=0n;return randnum;}
			const excess_choices=randmax-genmax;
			const unusable_choices=excess_choices%choices;
			const last_usable_choice=randmax-unusable_choices;
			const reduced_randnum=randnum%choices;
			if(randnum<=last_usable_choice){this.randnum=randnum/choices;this.randmax=excess_choices/choices;return reduced_randnum;}
			randnum=reduced_randnum;randmax=unusable_choices-1n;
		}
	}
	choose(choices: bigint): Promise<bigint> {return this.randint_genmax(choices-1n);}
}
