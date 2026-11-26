// VTE 0.76.6 src/cell.hh.
// Copyright (C) 2002 Red Hat, Inc.
// Copyright (C) 2018, 2019 Christian Persch
// SPDX-License-Identifier: LGPL-3.0-or-later
// Packed memory layout is replaced by managed fields. Stream serialization pending.
import * as a from './attr.ts';
import * as color from './color-triple.ts';

export const TAB_WIDTH_MAX = 15;
export class CellAttr {
	constructor(public attr = a.DEFAULT, public mColors = color.init(), public hyperlinkIdx = 0) {}
	colors(): bigint { return this.mColors; }
	copyColors(other: CellAttr): void { this.mColors = color.copy(other.colors()); }
	setFore(v: number): void { this.mColors = color.setFore(this.mColors,v); }
	fore(): number { return color.getFore(this.mColors); }
	setBack(v: number): void { this.mColors = color.setBack(this.mColors,v); }
	back(): number { return color.getBack(this.mColors); }
	setDeco(v: number): void { this.mColors = color.setDeco(this.mColors,v); }
	deco(): number { return color.getDeco(this.mColors); }
	hasAny(mask: number): boolean { return Boolean(this.attr & mask); }
	hasAll(mask: number): boolean { return ((this.attr & mask) >>> 0) === (mask >>> 0); }
	hasNone(mask: number): boolean { return !(this.attr & mask); }
	unset(mask: number): void { this.attr = (this.attr & ~mask) >>> 0; }
	setColumns(v: number): void { this.attr = a.setValue(this.attr,a.COLUMNS,0,v); }
	columns(): number { return a.getValue(this.attr,15,0); }
	setFragment(v: boolean): void { this.attr = a.setBool(this.attr,a.FRAGMENT,v); }
	fragment(): boolean { return a.getBool(this.attr,4); }
	setBold(v: boolean): void { this.attr = a.setBool(this.attr,a.BOLD,v); }
	bold(): boolean { return a.getBool(this.attr,5); }
	setItalic(v: boolean): void { this.attr = a.setBool(this.attr,a.ITALIC,v); }
	italic(): boolean { return a.getBool(this.attr,6); }
	setUnderline(v: number): void { this.attr = a.setValue(this.attr,a.UNDERLINE,7,v); }
	underline(): number { return a.getValue(this.attr,7,7); }
	setStrikethrough(v: boolean): void { this.attr = a.setBool(this.attr,a.STRIKETHROUGH,v); }
	strikethrough(): boolean { return a.getBool(this.attr,10); }
	setOverline(v: boolean): void { this.attr = a.setBool(this.attr,a.OVERLINE,v); }
	overline(): boolean { return a.getBool(this.attr,11); }
	setReverse(v: boolean): void { this.attr = a.setBool(this.attr,a.REVERSE,v); }
	reverse(): boolean { return a.getBool(this.attr,12); }
	setBlink(v: boolean): void { this.attr = a.setBool(this.attr,a.BLINK,v); }
	blink(): boolean { return a.getBool(this.attr,13); }
	setDim(v: boolean): void { this.attr = a.setBool(this.attr,a.DIM,v); }
	dim(): boolean { return a.getBool(this.attr,14); }
	setInvisible(v: boolean): void { this.attr = a.setBool(this.attr,a.INVISIBLE,v); }
	invisible(): boolean { return a.getBool(this.attr,15); }
	setShellintegration(v: number): void { this.attr = a.setValue(this.attr,a.SHELLINTEGRATION,16,v); }
	shellintegration(): number { return a.getValue(this.attr,3,16); }
	clone(): CellAttr { return new CellAttr(this.attr,this.mColors,this.hyperlinkIdx); }
}

export class StreamCellAttr {
	constructor(public attr: number, public colors: bigint, public hyperlinkLength: number) {}
	setColumns(v: number): void { this.attr = a.setValue(this.attr,a.COLUMNS,0,v); }
	columns(): number { return a.getValue(this.attr,15,0); }
	setFragment(v: boolean): void { this.attr = a.setBool(this.attr,a.FRAGMENT,v); }
	fragment(): boolean { return a.getBool(this.attr,4); }
}

export class Cell {
	constructor(public c = 0, public attr = new CellAttr()) {}
	clone(): Cell { return new Cell(this.c,this.attr.clone()); }
}
export const basicCell = new Cell();
