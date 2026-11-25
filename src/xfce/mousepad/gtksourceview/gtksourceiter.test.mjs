// GtkSourceView 4.8.4, testsuite/test-iter.c.
// Copyright (C) 2014 - Sebastien Wilmet <swilmet@gnome.org>
// SPDX-License-Identifier: LGPL-2.1-or-later
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as source from './gtksourceiter.ts';

// Test double for the upstream GTK calls, restricted to the upstream fixture
// alphabet. This is not a production GtkTextIter or a Pango implementation.
class FixtureIter {
	constructor(text, offset = 0) {
		this.text = Array.from(text);
		this.offset = offset;
	}
	copy() { return new FixtureIter(this.text.join(''), this.offset); }
	assign(other) { this.offset = other.offset; }
	compare(other) { return this.offset - other.offset; }
	getChar() { return this.text[this.offset] ?? ''; }
	isStart() { return this.offset === 0; }
	isEnd() { return this.offset === this.text.length; }
	forwardVisibleCursorPosition() {
		if (!this.isEnd()) this.offset++;
		return !this.isEnd();
	}
	backwardVisibleCursorPosition() {
		if (this.isStart()) return false;
		this.offset--;
		return true;
	}
	backwardCursorPosition() { return this.backwardVisibleCursorPosition(); }
	wordAt(offset) { return /^[a-zA-Z0-9]$/.test(this.text[offset] ?? ''); }
	startsWord() { return this.wordAt(this.offset) && !this.wordAt(this.offset - 1); }
	endsWord() { return !this.wordAt(this.offset) && this.wordAt(this.offset - 1); }
	forwardVisibleWordEnd() {
		for (let i = this.offset + 1; i <= this.text.length; i++) {
			if (!this.wordAt(i) && this.wordAt(i - 1)) {
				this.offset = i;
				return !this.isEnd();
			}
		}
		return false;
	}
	backwardVisibleWordStart() {
		for (let i = this.offset - 1; i >= 0; i--) {
			if (this.wordAt(i) && !this.wordAt(i - 1)) {
				this.offset = i;
				return true;
			}
		}
		return false;
	}
	forwardSearch(text, limit) {
		const i = this.text.indexOf(text, this.offset);
		if (i < 0 || (limit && i + 1 > limit.offset)) return undefined;
		return {start: new FixtureIter(this.text.join(''), i), end: new FixtureIter(this.text.join(''), i + 1)};
	}
	backwardSearch(text, limit) {
		if (this.isStart()) return undefined;
		const i = this.text.lastIndexOf(text, this.offset - 1);
		if (i < 0 || (limit && i < limit.offset)) return undefined;
		return {start: new FixtureIter(this.text.join(''), i), end: new FixtureIter(this.text.join(''), i + 1)};
	}
	getLine() {
		let line = 0;
		for (let i = 0; i < this.offset; i++) {
			if (this.text[i] === '\n' || (this.text[i] === '\r' && this.text[i + 1] !== '\n')) line++;
		}
		return line;
	}
	setLineOffset(offset) {
		while (!this.startsLine()) this.offset--;
		this.offset += offset;
	}
	endsLine() { return this.isEnd() || this.getChar() === '\n' || this.getChar() === '\r'; }
	startsLine() {
		return this.isStart() || this.text[this.offset - 1] === '\n'
			|| (this.text[this.offset - 1] === '\r' && this.getChar() !== '\n');
	}
	forwardToLineEnd() { while (!this.endsLine()) this.offset++; }
	forwardToEnd() { this.offset = this.text.length; }
	forwardChar() { return this.forwardVisibleCursorPosition(); }
	backwardChar() { return this.backwardVisibleCursorPosition(); }
}

const checkMovement = (name, text, offset, result, ret) => {
	test(name + ' ' + JSON.stringify([text, offset, result, ret]), () => {
		const iter = new FixtureIter(text, offset);
		const actual = source[name](iter);
		assert.equal(iter.offset, result);
		if (ret !== undefined) assert.equal(actual, ret);
	});
};
const checkPredicate = (name, text, offset, expected) => {
	test(name + ' ' + JSON.stringify([text, offset, expected]), () => {
		assert.equal(source[name](new FixtureIter(text, offset), true), expected);
	});
};
const checkBoundary = (name, text, offset, expected) => {
	test(name + ' ' + JSON.stringify([text, offset, expected]), () => {
		const iter = new FixtureIter(text, offset);
		const result = iter.copy();
		source[name](iter, result);
		assert.equal(result.offset, expected);
		assert.equal(iter.offset, offset);
	});
};

// Upstream vectors, in upstream function order.
checkMovement("forwardFullWordEnd", "  ---- abcd ", 2, 6);
checkMovement("forwardFullWordEnd", "  ---- abcd ", 0, 6);
checkMovement("forwardFullWordEnd", "  ---- abcd ", 4, 6);
checkMovement("forwardFullWordEnd", "  ---- abcd ", 8, 11);
checkMovement("forwardFullWordEnd", "  ---- abcd ", 11, 11);
checkMovement("forwardFullWordEnd", "  ---- abcd \n  ----", 11, 19);
checkMovement("backwardFullWordStart", "---- abcd  ", 9, 5);
checkMovement("backwardFullWordStart", "---- abcd  ", 11, 5);
checkMovement("backwardFullWordStart", "---- abcd  ", 7, 5);
checkMovement("backwardFullWordStart", "---- abcd  ", 3, 0);
checkMovement("backwardFullWordStart", " ---- abcd  ", 1, 1);
checkMovement("backwardFullWordStart", "abcd \n ---- abcd  ", 7, 0);
checkMovement("forwardExtraNaturalWordEnd", "hello_world ---- blah", 0, 11);
checkMovement("forwardExtraNaturalWordEnd", "hello_world ---- blah", 1, 11);
checkMovement("forwardExtraNaturalWordEnd", "hello_world ---- blah", 5, 11);
checkMovement("forwardExtraNaturalWordEnd", "hello_world ---- blah", 6, 11);
checkMovement("forwardExtraNaturalWordEnd", "hello_world ---- blah", 11, 21);
checkMovement("forwardExtraNaturalWordEnd", "hello_world ---- blah", 21, 21);
checkMovement("forwardExtraNaturalWordEnd", "ab ", 2, 2);
checkMovement("forwardExtraNaturalWordEnd", "a_ ", 2, 2);
checkMovement("forwardExtraNaturalWordEnd", "ab \ncd", 2, 6);
checkMovement("forwardExtraNaturalWordEnd", "a_ \n_d", 2, 6);
checkMovement("forwardExtraNaturalWordEnd", "__ ab", 0, 2);
checkMovement("forwardExtraNaturalWordEnd", "--__--", 0, 4);
checkMovement("forwardExtraNaturalWordEnd", "--__-- ab", 0, 4);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 21, 17);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 20, 17);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 17, 0);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 11, 0);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 6, 0);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 5, 0);
checkMovement("backwardExtraNaturalWordStart", "hello_world ---- blah", 0, 0);
checkMovement("backwardExtraNaturalWordStart", " cd", 1, 1);
checkMovement("backwardExtraNaturalWordStart", " _d", 1, 1);
checkMovement("backwardExtraNaturalWordStart", "ab\n cd", 4, 0);
checkMovement("backwardExtraNaturalWordStart", "_b\n c_", 4, 0);
checkMovement("backwardExtraNaturalWordStart", "ab __", 5, 3);
checkMovement("backwardExtraNaturalWordStart", "--__--", 6, 2);
checkMovement("backwardExtraNaturalWordStart", "ab --__--", 9, 5);
checkPredicate("startsExtraNaturalWord", "ab", 2, false);
checkPredicate("startsExtraNaturalWord", "hello", 0, true);
checkPredicate("startsExtraNaturalWord", "__", 0, true);
checkPredicate("startsExtraNaturalWord", " hello", 0, false);
checkPredicate("startsExtraNaturalWord", " hello", 1, true);
checkPredicate("startsExtraNaturalWord", "_hello", 1, false);
checkPredicate("startsExtraNaturalWord", "()", 1, false);
checkPredicate("startsExtraNaturalWord", "__", 1, false);
checkPredicate("startsExtraNaturalWord", " __", 1, true);
checkPredicate("startsExtraNaturalWord", " __hello", 1, true);
checkPredicate("startsExtraNaturalWord", "hello_", 5, false);
checkPredicate("endsExtraNaturalWord", "ab", 0, false);
checkPredicate("endsExtraNaturalWord", "ab", 2, true);
checkPredicate("endsExtraNaturalWord", "__", 2, true);
checkPredicate("endsExtraNaturalWord", "ab ", 3, false);
checkPredicate("endsExtraNaturalWord", "ab ", 2, true);
checkPredicate("endsExtraNaturalWord", "ab_", 2, false);
checkPredicate("endsExtraNaturalWord", "()", 1, false);
checkPredicate("endsExtraNaturalWord", "__ ", 1, false);
checkPredicate("endsExtraNaturalWord", "__ab ", 2, false);
checkPredicate("endsExtraNaturalWord", "__ ", 2, true);
checkPredicate("startsWord", "ab()cd", 0, true);
checkPredicate("endsWord", "ab()cd", 0, false);
checkPredicate("insideWord", "ab()cd", 0, true);
checkPredicate("startsWord", "ab()cd", 1, false);
checkPredicate("endsWord", "ab()cd", 1, false);
checkPredicate("insideWord", "ab()cd", 1, true);
checkPredicate("startsWord", "ab()cd", 2, true);
checkPredicate("endsWord", "ab()cd", 2, true);
checkPredicate("insideWord", "ab()cd", 2, true);
checkPredicate("startsWord", "ab()cd", 3, false);
checkPredicate("endsWord", "ab()cd", 3, false);
checkPredicate("insideWord", "ab()cd", 3, true);
checkPredicate("startsWord", "ab()cd", 4, true);
checkPredicate("endsWord", "ab()cd", 4, true);
checkPredicate("insideWord", "ab()cd", 4, true);
checkPredicate("startsWord", "ab()cd", 5, false);
checkPredicate("endsWord", "ab()cd", 5, false);
checkPredicate("insideWord", "ab()cd", 5, true);
checkPredicate("startsWord", "ab()cd", 6, false);
checkPredicate("endsWord", "ab()cd", 6, true);
checkPredicate("insideWord", "ab()cd", 6, false);
checkPredicate("startsWord", " ab", 0, false);
checkPredicate("endsWord", " ab", 0, false);
checkPredicate("insideWord", " ab", 0, false);
checkPredicate("startsWord", "ab ", 3, false);
checkPredicate("endsWord", "ab ", 3, false);
checkPredicate("insideWord", "ab ", 3, false);
checkPredicate("startsWord", " () ", 1, true);
checkPredicate("endsWord", " () ", 1, false);
checkPredicate("insideWord", " () ", 1, true);
checkPredicate("startsWord", " () ", 3, false);
checkPredicate("endsWord", " () ", 3, true);
checkPredicate("insideWord", " () ", 3, false);
checkMovement("forwardVisibleWordEnd", "---- aaaa", 0, 4, true);
checkMovement("forwardVisibleWordEnd", "---- aaaa", 1, 4, true);
checkMovement("forwardVisibleWordEnd", "---- aaaa", 4, 9, false);
checkMovement("forwardVisibleWordEnd", "---- aaaa", 5, 9, false);
checkMovement("forwardVisibleWordEnd", "---- aaaa", 6, 9, false);
checkMovement("forwardVisibleWordEnd", "aaaa ----", 0, 4, true);
checkMovement("forwardVisibleWordEnd", "aaaa ----", 1, 4, true);
checkMovement("forwardVisibleWordEnd", "aaaa ----", 4, 9, false);
checkMovement("forwardVisibleWordEnd", "aaaa ----", 5, 9, false);
checkMovement("forwardVisibleWordEnd", "aaaa ----", 6, 9, false);
checkMovement("forwardVisibleWordEnd", "abcd", 2, 4, false);
checkMovement("forwardVisibleWordEnd", "abcd ", 2, 4, true);
checkMovement("forwardVisibleWordEnd", " abcd()", 0, 5, true);
checkMovement("forwardVisibleWordEnd", "abcd()efgh", 4, 6, true);
checkMovement("forwardVisibleWordEnd", "ab ", 2, 2, false);
checkMovement("forwardVisibleWordEnd", "ab \n", 2, 2, false);
checkMovement("forwardVisibleWordEnd", "ab \ncd", 2, 6, false);
checkMovement("forwardVisibleWordEnd", "--__--", 0, 2, true);
checkMovement("forwardVisibleWordEnd", "--__--", 2, 4, true);
checkMovement("forwardVisibleWordEnd", "--__--", 4, 6, false);
checkMovement("backwardVisibleWordStart", "aaaa ----", 9, 5, true);
checkMovement("backwardVisibleWordStart", "aaaa ----", 8, 5, true);
checkMovement("backwardVisibleWordStart", "aaaa ----", 5, 0, true);
checkMovement("backwardVisibleWordStart", "aaaa ----", 4, 0, true);
checkMovement("backwardVisibleWordStart", "aaaa ----", 3, 0, true);
checkMovement("backwardVisibleWordStart", "---- aaaa", 9, 5, true);
checkMovement("backwardVisibleWordStart", "---- aaaa", 8, 5, true);
checkMovement("backwardVisibleWordStart", "---- aaaa", 5, 0, true);
checkMovement("backwardVisibleWordStart", "---- aaaa", 4, 0, true);
checkMovement("backwardVisibleWordStart", "---- aaaa", 3, 0, true);
checkMovement("backwardVisibleWordStart", "abcd", 2, 0, true);
checkMovement("backwardVisibleWordStart", "()abcd ", 7, 2, true);
checkMovement("backwardVisibleWordStart", "abcd()", 6, 4, true);
checkMovement("backwardVisibleWordStart", "abcd()", 0, 0, false);
checkMovement("backwardVisibleWordStart", " cd", 1, 1, false);
checkMovement("backwardVisibleWordStart", "\n cd", 2, 2, false);
checkMovement("backwardVisibleWordStart", "ab\n cd", 4, 0, true);
checkMovement("backwardVisibleWordStart", "--__--", 6, 4, true);
checkMovement("backwardVisibleWordStart", "--__--", 4, 2, true);
checkMovement("backwardVisibleWordStart", "--__--", 2, 0, true);
checkBoundary("getLeadingSpacesEndBoundary", "  abc\n", 0, 2);
checkBoundary("getLeadingSpacesEndBoundary", "  \n", 0, 2);
checkBoundary("getLeadingSpacesEndBoundary", "\t\n", 0, 1);
checkBoundary("getLeadingSpacesEndBoundary", "\t\r\n", 0, 1);
checkBoundary("getLeadingSpacesEndBoundary", "\t\r", 0, 1);
checkBoundary("getLeadingSpacesEndBoundary", " \t \n", 0, 3);
checkBoundary("getLeadingSpacesEndBoundary", "\u00a0abc\n", 0, 1);
checkBoundary("getLeadingSpacesEndBoundary", " \t\u00a0\t\n", 0, 4);
checkBoundary("getLeadingSpacesEndBoundary", "\u202fabc\n", 0, 1);
checkBoundary("getLeadingSpacesEndBoundary", "\t \u202f\n", 0, 3);
checkBoundary("getTrailingSpacesStartBoundary", "", 0, 0);
checkBoundary("getTrailingSpacesStartBoundary", "a", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a ", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a \n", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a \r\n", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a \r", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a\t\n", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", " \t\t  \n", 0, 0);
checkBoundary("getTrailingSpacesStartBoundary", "\n", 1, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a\u00a0", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a \t\u00a0 \t\u00a0", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", "a\u202f", 0, 1);
checkBoundary("getTrailingSpacesStartBoundary", " \ta;\t  \u202f \t\u00a0\n", 0, 4);
checkPredicate("startsFullWord", "foo--- ---bar", 0, true);
checkPredicate("startsFullWord", "foo--- ---bar", 1, false);
checkPredicate("startsFullWord", "foo--- ---bar", 7, true);
checkPredicate("startsFullWord", "foo--- ---bar", 10, false);
checkPredicate("startsFullWord", " ab ", 0, false);
checkPredicate("startsFullWord", " ab ", 4, false);
checkPredicate("endsFullWord", "foo--- ---bar ", 14, false);
checkPredicate("endsFullWord", "foo--- ---bar ", 13, true);
checkPredicate("endsFullWord", "foo--- ---bar ", 12, false);
checkPredicate("endsFullWord", "foo--- ---bar ", 6, true);
checkPredicate("endsFullWord", "foo--- ---bar ", 3, false);
checkPredicate("endsFullWord", "foo--- ---bar ", 0, false);

test('word selection and whitespace selection', () => {
	for (const [text, offset, first, last] of [
		['abc def', 1, 0, 3],
		['abc  def', 4, 3, 5],
		['abc\n  def', 5, 4, 6],
		['ab()cd', 3, 2, 4],
	]) {
		const iter = new FixtureIter(text, offset);
		const start = iter.copy();
		const end = iter.copy();
		source.extendSelectionWord(iter, start, end);
		assert.deepEqual([start.offset, end.offset], [first, last]);
	}
});

test('signed multiword movement and end return', () => {
	const iter = new FixtureIter('ab()cd ef');
	assert.equal(source.forwardVisibleWordEnds(iter, 2), true);
	assert.equal(iter.offset, 4);
	assert.equal(source.backwardVisibleWordStarts(iter, -2), false);
	assert.equal(iter.offset, 9);
	assert.equal(source.forwardVisibleWordEnds(iter, -2), true);
	assert.equal(iter.offset, 4);
	assert.equal(source.backwardVisibleWordStarts(iter, 0), false);
});
