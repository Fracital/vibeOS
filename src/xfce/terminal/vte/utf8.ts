/*
 * Copyright (C) 2008-2009 Bjoern Hoehrmann <bjoern@hoehrmann.de>
 *
 * Permission is hereby granted, free of charge, to any person
 * obtaining a copy of this software and associated documentation
 * files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, sublicense, and/or
 * sell copies of the Software, and to permit persons to whom
 * the Software is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
 * OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 * WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
 * OTHER DEALINGS IN THE SOFTWARE.
 */

// VTE 0.76.6 src/utf8.cc and src/utf8.hh.
// Skipped: C++ copy/move and destructor (managed storage).
const kTable = new Uint8Array([
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
	1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
	9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9,
	7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
	7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
	8, 8, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
	2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
	10, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 3, 3,
	11, 6, 6, 6, 5, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 8,
	0, 12, 24, 36, 60, 96, 84, 12, 12, 12, 48, 72, 12, 12, 12, 12,
	12, 12, 12, 12, 12, 12, 12, 12, 108, 0, 108, 108, 108, 108, 108, 0,
	108, 0, 108, 108, 108, 24, 108, 108, 108, 108, 108, 24, 108, 24, 108, 108,
	108, 108, 108, 108, 108, 108, 108, 24, 108, 108, 108, 108, 108, 24, 108, 108,
	108, 108, 108, 108, 108, 24, 108, 108, 108, 108, 108, 108, 108, 108, 108, 36,
	108, 36, 108, 108, 108, 36, 108, 108, 108, 108, 108, 36, 108, 36, 108, 108,
	108, 36, 108, 108, 108, 108, 108, 108, 108, 108, 108, 108, 12, 12, 12, 12,
	12, 12, 12, 12, 12, 12, 12, 12,
]);

export class UTF8Decoder {
	static readonly ACCEPT = 0;
	static readonly REJECT = 12;
	static readonly REJECT_REWIND = 108;
	private mState = UTF8Decoder.ACCEPT;
	private mCodepoint = 0;

	codepoint(): number { return this.mCodepoint; }

	decode(byte: number): number {
		const type = kTable[byte];
		this.mCodepoint = (this.mState !== UTF8Decoder.ACCEPT ?
			(byte & 0x3f) | (this.mCodepoint << 6) :
			(0xff >> type) & byte) >>> 0;
		this.mState = kTable[256 + this.mState + type];
		return this.mState;
	}

	reset(): void {
		this.mState = UTF8Decoder.ACCEPT;
		this.mCodepoint = 0xfffd;
	}

	flush(): boolean {
		const state = this.mState;
		if (this.mState !== UTF8Decoder.ACCEPT)
			this.reset();
		return state !== this.mState;
	}
}
