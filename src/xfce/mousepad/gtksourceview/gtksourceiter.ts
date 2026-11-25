// GtkSourceView 4.8.4, gtksourceview/gtksourceiter.c (lines 46-735).
// Copyright (C) 2014, 2016 - Sebastien Wilmet <swilmet@gnome.org>
// SPDX-License-Identifier: LGPL-2.1-or-later
// Skipped functions: none. GTK/Pango iterator operations are delegated to
// the adapter, not reimplemented here. Adapter binding awaits vgtk.

export interface TextIter {
	copy(): TextIter;
	assign(other: TextIter): void;
	compare(other: TextIter): number;
	getChar(): string;
	isStart(): boolean;
	isEnd(): boolean;
	forwardVisibleCursorPosition(): boolean;
	backwardVisibleCursorPosition(): boolean;
	backwardCursorPosition(): boolean;
	forwardVisibleWordEnd(): boolean;
	backwardVisibleWordStart(): boolean;
	startsWord(): boolean;
	endsWord(): boolean;
	// GTK_TEXT_SEARCH_VISIBLE_ONLY | GTK_TEXT_SEARCH_TEXT_ONLY.
	forwardSearch(text: string, limit?: TextIter): {start: TextIter; end: TextIter} | undefined;
	backwardSearch(text: string, limit?: TextIter): {start: TextIter; end: TextIter} | undefined;
	getLine(): number;
	setLineOffset(offset: number): void;
	endsLine(): boolean;
	startsLine(): boolean;
	forwardToLineEnd(): void;
	forwardToEnd(): void;
	forwardChar(): boolean;
	backwardChar(): boolean;
}

// g_unichar_isspace: TAB, LF, FF, CR and Unicode separator categories.
const isSpace = (ch: string): boolean => /^[\t\n\f\r\p{Z}]$/u.test(ch);
const equal = (a: TextIter, b: TextIter): boolean => a.compare(b) === 0;

export function forwardFullWordEnd(iter: TextIter): void {
	const pos = iter.copy();
	let nonBlankFound = false;

	while (isSpace(pos.getChar())) {
		if (!pos.forwardVisibleCursorPosition()) break;
	}
	while (!pos.isEnd() && !isSpace(pos.getChar())) {
		nonBlankFound = true;
		if (!pos.forwardVisibleCursorPosition()) break;
	}
	if (nonBlankFound) iter.assign(pos);
}

export function backwardFullWordStart(iter: TextIter): void {
	const pos = iter.copy();
	let nonBlankFound = false;

	while (!pos.isStart()) {
		const prev = pos.copy();
		if (!prev.backwardVisibleCursorPosition()) break;
		if (!isSpace(prev.getChar())) break;
		pos.assign(prev);
	}
	while (!pos.isStart()) {
		const prev = pos.copy();
		if (!prev.backwardVisibleCursorPosition()) break;
		if (isSpace(prev.getChar())) break;
		nonBlankFound = true;
		pos.assign(prev);
	}
	if (nonBlankFound) iter.assign(pos);
}

export function startsFullWord(iter: TextIter): boolean {
	const prev = iter.copy();
	if (iter.isEnd()) return false;
	if (!prev.backwardVisibleCursorPosition()) return !isSpace(iter.getChar());
	return isSpace(prev.getChar()) && !isSpace(iter.getChar());
}

export function endsFullWord(iter: TextIter): boolean {
	const prev = iter.copy();
	if (!prev.backwardVisibleCursorPosition()) return false;
	return !isSpace(prev.getChar()) && (iter.isEnd() || isSpace(iter.getChar()));
}

export function forwardExtraNaturalWordEnd(iter: TextIter): void {
	const nextWordEnd = iter.copy();
	const limit = nextWordEnd.forwardVisibleWordEnd() ? nextWordEnd : undefined;
	const found = iter.forwardSearch('_', limit);
	iter.assign(found ? found.end : nextWordEnd);

	while (true) {
		if (iter.getChar() === '_') {
			if (!iter.forwardVisibleCursorPosition()) break;
		} else if (iter.startsWord()) {
			if (!iter.forwardVisibleWordEnd()) break;
		} else {
			break;
		}
	}
}

export function backwardExtraNaturalWordStart(iter: TextIter): void {
	const prevWordStart = iter.copy();
	const limit = prevWordStart.backwardVisibleWordStart() ? prevWordStart : undefined;
	const found = iter.backwardSearch('_', limit);
	iter.assign(found ? found.start : prevWordStart);

	while (!iter.isStart()) {
		const prev = iter.copy();
		if (!prev.backwardVisibleCursorPosition()) break;
		if (prev.getChar() === '_') {
			iter.assign(prev);
		} else if (iter.endsWord()) {
			if (!iter.backwardVisibleWordStart()) break;
		} else {
			break;
		}
	}
}

function backwardCursorPosition(iter: TextIter, visible: boolean): boolean {
	if (visible) return iter.backwardVisibleCursorPosition();
	return iter.backwardCursorPosition();
}

export function startsExtraNaturalWord(iter: TextIter, visible: boolean): boolean {
	const startsWord = iter.startsWord();
	const prev = iter.copy();
	if (!backwardCursorPosition(prev, visible)) return startsWord || iter.getChar() === '_';
	if (startsWord) return prev.getChar() !== '_';
	return iter.getChar() === '_' && prev.getChar() !== '_' && !iter.endsWord();
}

export function endsExtraNaturalWord(iter: TextIter, visible: boolean): boolean {
	const prev = iter.copy();
	if (!backwardCursorPosition(prev, visible)) return false;
	const endsWord = iter.endsWord();
	if (iter.isEnd()) return endsWord || prev.getChar() === '_';
	if (endsWord) return iter.getChar() !== '_';
	return prev.getChar() === '_' && iter.getChar() !== '_' && !iter.startsWord();
}

export function forwardVisibleWordEnd(iter: TextIter): boolean {
	const orig = iter.copy();
	const farthest = iter.copy();
	const nextWordEnd = iter.copy();
	forwardFullWordEnd(farthest);
	forwardExtraNaturalWordEnd(nextWordEnd);
	if (farthest.compare(nextWordEnd) < 0 || equal(iter, nextWordEnd)) {
		iter.assign(farthest);
	} else {
		const wordStart = nextWordEnd.copy();
		backwardExtraNaturalWordStart(wordStart);
		if (wordStart.compare(iter) <= 0) {
			iter.assign(nextWordEnd);
		} else if (startsFullWord(wordStart)) {
			iter.assign(nextWordEnd);
		} else {
			iter.assign(wordStart);
		}
	}
	return !equal(orig, iter) && !iter.isEnd();
}

export function backwardVisibleWordStart(iter: TextIter): boolean {
	const orig = iter.copy();
	const farthest = iter.copy();
	const prevWordStart = iter.copy();
	backwardFullWordStart(farthest);
	backwardExtraNaturalWordStart(prevWordStart);
	if (prevWordStart.compare(farthest) < 0 || equal(iter, prevWordStart)) {
		iter.assign(farthest);
	} else {
		const wordEnd = prevWordStart.copy();
		forwardExtraNaturalWordEnd(wordEnd);
		if (iter.compare(wordEnd) <= 0) {
			iter.assign(prevWordStart);
		} else if (endsFullWord(wordEnd)) {
			iter.assign(prevWordStart);
		} else {
			iter.assign(wordEnd);
		}
	}
	return !equal(orig, iter) && !iter.isEnd();
}

export function forwardVisibleWordEnds(iter: TextIter, count: number): boolean {
	const orig = iter.copy();
	if (count < 0) return backwardVisibleWordStarts(iter, -count);
	for (let i = 0; i < count; i++) {
		if (!forwardVisibleWordEnd(iter)) break;
	}
	return !equal(orig, iter) && !iter.isEnd();
}

export function backwardVisibleWordStarts(iter: TextIter, count: number): boolean {
	const orig = iter.copy();
	if (count < 0) return forwardVisibleWordEnds(iter, -count);
	for (let i = 0; i < count; i++) {
		if (!backwardVisibleWordStart(iter)) break;
	}
	return !equal(orig, iter) && !iter.isEnd();
}

export function startsWord(iter: TextIter): boolean {
	if (startsFullWord(iter) || startsExtraNaturalWord(iter, true)) return true;
	return !endsFullWord(iter) && endsExtraNaturalWord(iter, true);
}

export function endsWord(iter: TextIter): boolean {
	if (endsFullWord(iter) || endsExtraNaturalWord(iter, true)) return true;
	return !startsFullWord(iter) && startsExtraNaturalWord(iter, true);
}

export function insideWord(iter: TextIter): boolean {
	if (startsWord(iter)) return true;
	const prevWordStart = iter.copy();
	if (!backwardVisibleWordStart(prevWordStart)) return false;
	const wordEnd = prevWordStart.copy();
	forwardVisibleWordEnd(wordEnd);
	return prevWordStart.compare(iter) <= 0 && iter.compare(wordEnd) < 0;
}

export function extendSelectionWord(location: TextIter, start: TextIter, end: TextIter): void {
	start.assign(location);
	end.assign(location);
	if (insideWord(start)) {
		if (!startsWord(start)) backwardVisibleWordStart(start);
		if (!endsWord(end)) forwardVisibleWordEnd(end);
	} else {
		let tmp = start.copy();
		if (backwardVisibleWordStart(tmp)) forwardVisibleWordEnd(tmp);
		if (tmp.getLine() === start.getLine()) {
			start.assign(tmp);
		} else {
			start.setLineOffset(0);
		}
		tmp = end.copy();
		if (!forwardVisibleWordEnd(tmp)) tmp.forwardToEnd();
		if (endsWord(tmp)) backwardVisibleWordStart(tmp);
		if (tmp.getLine() === end.getLine()) {
			end.assign(tmp);
		} else {
			end.forwardToLineEnd();
		}
	}
}

export function getLeadingSpacesEndBoundary(iter: TextIter, leadingEnd: TextIter): void {
	leadingEnd.assign(iter);
	leadingEnd.setLineOffset(0);
	while (!leadingEnd.endsLine()) {
		const ch = leadingEnd.getChar();
		if (!isSpace(ch)) break;
		leadingEnd.forwardChar();
	}
}

export function getTrailingSpacesStartBoundary(iter: TextIter, trailingStart: TextIter): void {
	trailingStart.assign(iter);
	if (!trailingStart.endsLine()) trailingStart.forwardToLineEnd();
	while (!trailingStart.startsLine()) {
		const prev = trailingStart.copy();
		prev.backwardChar();
		const ch = prev.getChar();
		if (!isSpace(ch)) break;
		trailingStart.assign(prev);
	}
}
