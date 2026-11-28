// VTE 0.76.6 src/ring.cc and ring.hh.
// Copyright (C) 2002, 2009, 2010 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-3.0-or-later
// Stream records are JS values, using the same text byte offsets and
// attr record ordering. The file compression backend is not yet ported.
import { RowData } from './vterowdata.ts';
import { basicCell, Cell, CellAttr } from './cell.ts';
import * as unistr from './vteunistr.ts';
import { ByteStream } from './vtestream.ts';

// UTF-8 length of one code point (g_unichar_to_utf8), without a TextEncoder per character
const utf8Len=(c: number)=>c<0x80?1:c<0x800?2:c<0x10000?3:4;
export const DEFAULT_MAX_ROWS = 512;
const HYPERLINK_COUNT_MAX = (1 << 20) - 2;
const HYPERLINK_IDX_TARGET_IN_STREAM = HYPERLINK_COUNT_MAX + 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8',{ignoreBOM:true});
type RowRecord = { textStartOffset: number; attrStartOffset: number; width: number;
	isAscii: boolean; softWrapped: boolean; bidiFlags: number };
type CellAttrChange = { textEndOffset: number; attr: CellAttr; hyperlink: string };
export type VisualPosition = { row: number; col: number };
type CellTextOffset = { textOffset: number; fragmentCells: number; eolCells: number };
const equalAttr = (a: CellAttr,b: CellAttr) => a.attr===b.attr && a.colors()===b.colors() && a.hyperlinkIdx===b.hyperlinkIdx;

export class Ring {
	private max: number;
	private start = 0;
	private end = 0;
	private writable = 0;
	private mask = 31;
	private array = Array.from({length: 32}, () => new RowData());
	private visibleRows = 0;
	private hyperlinks = [''];
	private hyperlinkHighestUsedIdx = 0;
	private hyperlinkCurrentIdx = 0;
	private hyperlinkHoverIdx = 0;
	private hyperlinkMaybeGcCounter = 0;
	private lastAttr = basicCell.attr.clone();
	private lastAttrTextStartOffset = 0;
	private readonly hasStreams: boolean;
	private textStream = new ByteStream();
	private rowStream = new Map<number,RowRecord>();
	private attrStream = new Map<number,CellAttrChange>();
	private attrHead = 0;
	private attrTail = 0;
	private cachedRow = new RowData();
	private cachedRowNum = -1;

	constructor(maxRows = DEFAULT_MAX_ROWS, hasStreams = false) {
		this.hasStreams = hasStreams;
		this.max = Math.max(maxRows,3);
	}
	contains(position: number): boolean { return position >= this.start && position < this.end; }
	delta(): number { return this.start; }
	length(): number { return this.end-this.start; }
	next(): number { return this.end; }
	private getWritableIndex(position: number): RowData { return this.array[position & this.mask]; }

	private hyperlinkGc(): void {
		this.hyperlinkMaybeGcCounter = 0;
		if (this.hyperlinkHighestUsedIdx === 0)
			return;
		const used = new Set([this.hyperlinkCurrentIdx,this.hyperlinkHoverIdx,this.lastAttr.hyperlinkIdx]);
		for (let i=this.writable; i<this.end; i++) {
			const row = this.getWritableIndex(i);
			for (let j=0; j<row.len; j++)
				used.add(row.cells[j].attr.hyperlinkIdx);
		}
		for (let idx=1; idx<=this.hyperlinkHighestUsedIdx; idx++) {
			if (!used.has(idx) && this.hyperlinks[idx] !== '')
				this.hyperlinks[idx] = '';
		}
		while (this.hyperlinkHighestUsedIdx >= 1 && this.hyperlinks[this.hyperlinkHighestUsedIdx] === '')
			this.hyperlinkHighestUsedIdx--;
	}

	hyperlinkMaybeGc(increment: number): void {
		this.hyperlinkMaybeGcCounter += increment;
		if (this.hyperlinkMaybeGcCounter >= 65536)
			this.hyperlinkGc();
	}

	private getHyperlinkIdxNoUpdateCurrent(hyperlink?: string): number {
		if (!hyperlink)
			return 0;
		for (let idx=1; idx<=this.hyperlinkHighestUsedIdx; idx++) {
			if (this.hyperlinks[idx] === hyperlink)
				return idx;
		}
		this.hyperlinkGc();
		for (let idx=1; idx<this.hyperlinks.length; idx++) {
			if (this.hyperlinks[idx] === '') {
				this.hyperlinks[idx] = hyperlink;
				this.hyperlinkHighestUsedIdx = Math.max(this.hyperlinkHighestUsedIdx,idx);
				return idx;
			}
		}
		if (this.hyperlinkHighestUsedIdx === HYPERLINK_COUNT_MAX)
			return 0;
		const idx = ++this.hyperlinkHighestUsedIdx;
		this.hyperlinks.push(hyperlink);
		return idx;
	}

	getHyperlinkIdx(hyperlink?: string): number {
		this.hyperlinkCurrentIdx = 0;
		this.hyperlinkGc();
		this.hyperlinkCurrentIdx = this.getHyperlinkIdxNoUpdateCurrent(hyperlink);
		return this.hyperlinkCurrentIdx;
	}

	private appendAttrChange(end: number): void {
		const attr=this.lastAttr.clone();
		const hyperlink=this.hyperlinks[attr.hyperlinkIdx] ?? '';
		this.attrStream.set(this.attrHead++,{textEndOffset:end,attr,hyperlink});
	}
	private readRowRecord(position: number): RowRecord | undefined { return this.rowStream.get(position); }

	private freezeRow(position: number,row: RowData): void {
		if(!this.hasStreams)
			throw new Error('freeze without streams');
		const record: RowRecord = {textStartOffset:this.textStream.head(),attrStartOffset:this.attrHead,
			width:row.len,isAscii:true,softWrapped:row.attr.softWrapped,bidiFlags:row.attr.bidiFlags};
		let text='';
		let bytes=0;
		let frozeHyperlink=false;
		for(let i=0;i<row.len;i++) {
			const cell=row.cells[i];
			const attr=cell.attr.clone();
			if(!attr.fragment()) {
				if(!equalAttr(this.lastAttr,attr)) {
					this.lastAttrTextStartOffset=record.textStartOffset+bytes;
					this.appendAttrChange(this.lastAttrTextStartOffset);
					frozeHyperlink ||= Boolean(this.hyperlinks[this.lastAttr.hyperlinkIdx]);
					if(!bytes) record.attrStartOffset++;
					this.lastAttr=attr.clone();
				}
				const numChars=unistr.strlen(cell.c);
				if(numChars>1) {
					attr.setColumns(0);
					this.lastAttrTextStartOffset=record.textStartOffset+bytes+
						utf8Len(unistr.getBase(cell.c));
					this.appendAttrChange(this.lastAttrTextStartOffset);
					frozeHyperlink ||= Boolean(this.hyperlinks[this.lastAttr.hyperlinkIdx]);
					this.lastAttr=attr;
				}
				if(cell.c<32 || cell.c>126)record.isAscii=false;
				const str=unistr.appendToString(cell.c);
				text+=str;
				for(const ch of str)bytes+=utf8Len(ch.codePointAt(0)!);
			}
		}
		if(!row.attr.softWrapped)text+='\n';
		this.textStream.append(encoder.encode(text));
		this.rowStream.set(position,record);
		if(frozeHyperlink)this.hyperlinkMaybeGc(1024);
	}

	private thawRow(position: number,row: RowData,doTruncate: boolean,hyperlinkColumn=-1): string | undefined {
		if(!this.hasStreams)throw new Error('thaw without streams');
		row.clear();
		const first=this.readRowRecord(position);
		if(!first)return undefined;
		const next=this.readRowRecord(position+1);
		const end=next?.textStartOffset ?? this.textStream.head();
		const buffer=this.textStream.read(first.textStartOffset,end-first.textStartOffset);
		if(!buffer)return undefined;
		const hard=buffer.length>0 && buffer[buffer.length-1]===10;
		const text=decoder.decode(hard ? buffer.subarray(0,buffer.length-1) : buffer);
		row.attr.softWrapped=!hard;
		row.attr.bidiFlags=first.bidiFlags;
		let textOffset=first.textStartOffset;
		let attrOffset=first.attrStartOffset;
		let attrChangeEnd=0;
		let attr=basicCell.attr.clone();
		let hyperlinkRead='';
		let hyperlinkResult: string | undefined;
		for(const ch of text) {
			if(textOffset>=this.lastAttrTextStartOffset) {
				attr=this.lastAttr.clone();
				hyperlinkRead=this.hyperlinks[attr.hyperlinkIdx] ?? '';
			} else if(textOffset>=attrChangeEnd) {
				const change=this.attrStream.get(attrOffset++);
				if(!change)return hyperlinkResult;
				attrChangeEnd=change.textEndOffset;
				hyperlinkRead=change.hyperlink;
				attr=change.attr.clone();
				attr.hyperlinkIdx=0;
				if(hyperlinkRead) {
					if(doTruncate)attr.hyperlinkIdx=this.getHyperlinkIdxNoUpdateCurrent(hyperlinkRead);
					else {
						attr.hyperlinkIdx=HYPERLINK_IDX_TARGET_IN_STREAM;
						if(this.hyperlinkHoverIdx!==0 && hyperlinkRead===this.hyperlinks[this.hyperlinkHoverIdx])
							attr.hyperlinkIdx=this.getHyperlinkIdxNoUpdateCurrent(hyperlinkRead);
					}
				}
			}
			const cell=new Cell(ch.codePointAt(0)!,attr.clone());
			textOffset+=utf8Len(ch.codePointAt(0)!);
			if(cell.attr.columns()===0) {
				if(row.len) {
					const last=row.cells[row.len-1];
					last.c=unistr.appendUnichar(last.c,cell.c);
					for(let i=row.len-1;i>=1 && row.cells[i].attr.fragment();i--)
						row.cells[i-1].c=row.cells[i].c;
				} else {
					cell.attr.setColumns(1);
					if(row.len===hyperlinkColumn)hyperlinkResult=hyperlinkRead;
					row.append(cell);
				}
			} else {
				if(row.len===hyperlinkColumn)hyperlinkResult=hyperlinkRead;
				row.append(cell);
				const columns=cell.attr.columns();
				if(columns>1) {
					cell.attr.setFragment(true);
					cell.attr.setColumns(1);
					for(let i=1;i<columns;i++) {
						if(row.len===hyperlinkColumn)hyperlinkResult=hyperlinkRead;
						row.append(cell);
					}
				}
			}
		}
		if(doTruncate) {
			let truncateAt=first.attrStartOffset;
			if(first.textStartOffset<=this.lastAttrTextStartOffset) {
				const previous=this.attrStream.get(truncateAt-1);
				if(previous?.textEndOffset===first.textStartOffset)
					truncateAt--;
				const change=this.attrStream.get(truncateAt);
				if(change) {
					this.lastAttr=change.attr.clone();
					this.lastAttr.hyperlinkIdx=0;
					if(change.hyperlink)
						this.lastAttr.hyperlinkIdx=this.getHyperlinkIdx(change.hyperlink);
					this.lastAttrTextStartOffset=this.attrStream.get(truncateAt-1)?.textEndOffset ?? 0;
				} else {
					this.lastAttrTextStartOffset=0;
					this.lastAttr=basicCell.attr.clone();
				}
			}
			for(const key of this.rowStream.keys())if(key>=position)this.rowStream.delete(key);
			for(let i=truncateAt;i<this.attrHead;i++)this.attrStream.delete(i);
			this.attrHead=truncateAt;
			this.textStream.truncate(first.textStartOffset);
		}
		return hyperlinkResult;
	}

	private resetStreams(_position: number): void {
		if(this.hasStreams) {
			this.rowStream.clear();
			this.textStream.reset(this.textStream.head());
			this.attrStream.clear();
			this.attrTail=this.attrHead;
		}
		this.lastAttrTextStartOffset=0;
		this.lastAttr=basicCell.attr.clone();
	}

	reset(): number {
		this.resetStreams(this.end);
		this.start = this.writable = this.end;
		this.cachedRowNum=-1;
		return this.end;
	}

	index(position: number): RowData | undefined {
		if(!this.contains(position))return undefined;
		if(position>=this.writable)return this.getWritableIndex(position);
		if(this.cachedRowNum!==position) {
			this.thawRow(position,this.cachedRow,false);
			this.cachedRowNum=position;
		}
		return this.cachedRow;
	}

	// Ring::index as upstream has it: no contains() check, so a position
	// outside the ring reads a stale writable slot or the stream record
	// still stored there (screen_set_size relies on this when the cursor is
	// above the ring start)
	indexUnchecked(position: number): RowData {
		if(position>=this.writable)return this.getWritableIndex(position);
		if(this.cachedRowNum!==position) {
			this.thawRow(position,this.cachedRow,false);
			this.cachedRowNum=position;
		}
		return this.cachedRow;
	}

	isSoftWrapped(position: number): boolean {
		if (!this.contains(position))
			return false;
		if(position>=this.writable)return this.getWritableIndex(position).attr.softWrapped;
		return this.readRowRecord(position)?.softWrapped ?? false;
	}

	containsPromptBeginning(position: number): boolean {
		let row = this.index(position);
		if (!row || row.len === 0)
			return false;
		let col = 0;
		while (col < row.len && row.cells[col].attr.shellintegration() === 1)
			col++;
		while (col < row.len && row.cells[col].attr.shellintegration() !== 1)
			col++;
		if (col < row.len)
			return true;
		if (row.cells[0].attr.shellintegration() === 1) {
			row = this.index(position-1);
			if (!row || !row.attr.softWrapped ||
				(row.len >= 1 && row.cells[row.len-1].attr.shellintegration() !== 1))
				return true;
		}
		return false;
	}

	getHyperlinkAtPosition(position: number, col: number, updateHoverIdx: boolean): {idx: number; hyperlink?: string} {
		let idx = 0;
		let hyperlink: string | undefined;
		if(updateHoverIdx)this.cachedRowNum=-1;
		if (this.contains(position) && col >= 0) {
			if(position>=this.writable) {
				const row = this.getWritableIndex(position);
				if (col < row.len) {
					idx = row.cells[col].attr.hyperlinkIdx;
					hyperlink = this.hyperlinks[idx] || undefined;
				}
			} else {
				hyperlink=this.thawRow(position,this.cachedRow,false,col);
				idx=this.getHyperlinkIdxNoUpdateCurrent(hyperlink);
			}
		}
		if (updateHoverIdx)
			this.hyperlinkHoverIdx = idx;
		return {idx,hyperlink};
	}

	private freezeOneRow(): void {
		if(this.writable===this.start)this.resetStreams(this.writable);
		this.freezeRow(this.writable,this.getWritableIndex(this.writable));
		this.writable++;
	}

	private thawOneRow(): void {
		this.ensureWritableRoom();
		this.writable--;
		if(this.writable===this.cachedRowNum)this.cachedRowNum=-1;
		this.thawRow(this.writable,this.getWritableIndex(this.writable),true);
	}

	private ensureWritable(position: number): void {
		while(position<this.writable)this.thawOneRow();
	}

	private discardOneRow(): void {
		this.start++;
		if (this.start === this.writable)
			this.resetStreams(this.writable);
		else if(this.start<this.writable) {
			if(this.start%256===0) {
				const record=this.readRowRecord(this.start);
				for(const key of this.rowStream.keys())if(key<this.start)this.rowStream.delete(key);
				if(record) {
					this.textStream.advanceTail(record.textStartOffset);
					for(let i=this.attrTail;i<record.attrStartOffset;i++)this.attrStream.delete(i);
					this.attrTail=record.attrStartOffset;
				}
			}
		} else this.writable=this.start;
	}

	private maybeFreezeOneRow(): void {
		if(this.hasStreams && this.mask>=this.visibleRows+1 && this.writable+this.mask+1===this.end)
			this.freezeOneRow();
		else this.ensureWritableRoom();
	}

	private maybeDiscardOneRow(): void {
		if (this.length() === this.max)
			this.discardOneRow();
	}

	private ensureWritableRoom(): void {
		if (this.mask >= this.visibleRows+1 && this.writable+this.mask+1 > this.end)
			return;
		const oldMask = this.mask;
		const oldArray = this.array;
		do {
			this.mask = (this.mask << 1)+1;
		} while (this.mask < this.visibleRows+1 || this.writable+this.mask+1 <= this.end);
		this.array = Array.from({length: this.mask+1}, () => new RowData());
		const end = this.writable+oldMask+1;
		for (let i=this.writable; i<end; i++)
			this.array[i & this.mask] = oldArray[i & oldMask];
	}

	resize(maxRows: number): void {
		if (this.length() > maxRows) {
			this.start = this.end-maxRows;
			if (this.start >= this.writable) {
				this.resetStreams(this.writable);
				this.writable = this.start;
			}
		}
		this.max = maxRows;
	}

	shrink(maxLen: number): void {
		if (this.length() <= maxLen)
			return;
		if(this.writable-this.start<=maxLen)
			this.end=this.start+maxLen;
		else {
			while(this.writable-this.start>maxLen) {
				this.ensureWritable(this.writable-1);
				this.end=this.writable;
			}
		}
	}

	insert(position: number, bidiFlags: number): RowData {
		this.maybeDiscardOneRow();
		if(position<this.start || position>this.end)throw new RangeError('ring insertion outside retained range');
		this.ensureWritable(position);
		this.ensureWritableRoom();
		const tmp = this.getWritableIndex(this.end);
		for (let i=this.end; i>position; i--)
			this.array[i & this.mask] = this.getWritableIndex(i-1);
		this.array[position & this.mask] = tmp;
		const row = this.getWritableIndex(position);
		row.clear();
		row.attr.bidiFlags = bidiFlags & 15;
		this.end++;
		this.maybeFreezeOneRow();
		return row;
	}

	remove(position: number): void {
		if (!this.contains(position))
			return;
		this.ensureWritable(position);
		const tmp = this.getWritableIndex(position);
		for (let i=position; i<this.end-1; i++)
			this.array[i & this.mask] = this.getWritableIndex(i+1);
		this.array[(this.end-1) & this.mask] = tmp;
		if (this.end > this.writable)
			this.end--;
	}

	append(bidiFlags: number): RowData { return this.insert(this.next(),bidiFlags); }

	dropScrollback(position: number): void {
		this.ensureWritable(position);
		this.start = this.writable = position;
		this.resetStreams(position);
	}
	setVisibleRows(rows: number): void { this.visibleRows = rows; }

	private frozenRowColumnToTextOffset(position: number,column: number): CellTextOffset {
		if(position>=this.end)
			return {textOffset:this.textStream.head()+position-this.end,fragmentCells:0,eolCells:column};
		if(position<this.start) {
			position=this.start;
			column=0;
		}
		const record=this.readRowRecord(position)!;
		const next=this.readRowRecord(position+1);
		const end=next?.textStartOffset ?? this.textStream.head();
		let buffer=this.textStream.read(record.textStartOffset,end-record.textStartOffset)!;
		if(buffer.length && buffer[buffer.length-1]===10)buffer=buffer.subarray(0,buffer.length-1);
		const row=this.index(position)!;
		let fragmentCells=0,eolCells=-1,numChars=0,i=0;
		for(;i<row.len && i<column;i++) {
			const cell=row.cells[i];
			if(!cell.attr.fragment()) {
				if(i+cell.attr.columns()>column) {
					fragmentCells=column-i;
					break;
				}
				numChars+=unistr.strlen(cell.c);
			}
		}
		if(i>=row.len)eolCells=column-i;
		let off=0;
		while(numChars>0 && off<buffer.length) {
			off++;
			if((buffer[off]&0xc0)!==0x80)numChars--;
		}
		return {textOffset:record.textStartOffset+off,fragmentCells,eolCells};
	}

	private frozenRowTextOffsetToColumn(position: number,offset: CellTextOffset): number {
		if(position>=this.end)return offset.eolCells;
		if(position<this.start)return 0;
		const record=this.readRowRecord(position)!;
		const next=this.readRowRecord(position+1);
		const end=next?.textStartOffset ?? this.textStream.head();
		let buffer=this.textStream.read(record.textStartOffset,end-record.textStartOffset)!;
		if(buffer.length && buffer[buffer.length-1]===10)buffer=buffer.subarray(0,buffer.length-1);
		const row=this.index(position)!;
		const off=offset.textOffset-record.textStartOffset;
		let numChars=0,i=0;
		for(;i<off;i++)if((buffer[i]&0xc0)!==0x80)numChars++;
		for(i=0;i<row.len;i++) {
			const cell=row.cells[i];
			if(!cell.attr.fragment()) {
				if(numChars===0)break;
				const nc=unistr.strlen(cell.c);
				if(nc>numChars)break;
				numChars-=nc;
			}
		}
		i+=offset.fragmentCells;
		if(offset.eolCells>=0 && i===row.len)i+=offset.eolCells;
		return i;
	}

	rewrap(columns: number,markers: VisualPosition[]): void {
		if(!this.length())return;
		if(!this.hasStreams || columns<1)throw new Error('rewrap requires streams and positive width');
		const newRowStream=new Map<number,RowRecord>();
		while(this.writable<this.end)this.freezeOneRow();
		const offsets=markers.map(m=>this.frozenRowColumnToTextOffset(m.row,m.col));
		const newMarkers=markers.map(()=>({row:-1,col:-1}));
		let oldRecord=this.readRowRecord(this.start)!;
		let paragraphStartTextOffset=oldRecord.textStartOffset;
		let paragraphEndTextOffset=this.textStream.head();
		let newRowIndex=0;
		let attrOffset=oldRecord.attrStartOffset;
		const fallbackAttr=()=>({attr:this.lastAttr.clone(),hyperlink:this.hyperlinks[this.lastAttr.hyperlinkIdx]??'',
			textEndOffset:this.textStream.head()});
		let attrChange=this.attrStream.get(attrOffset)??fallbackAttr();
		let oldRowIndex=this.start+1;
		while(paragraphStartTextOffset<this.textStream.head()) {
			let paragraphWidth=0;
			let prevRecordWasSoftWrapped=false;
			let paragraphIsAscii=true;
			const paragraphBidiFlags=oldRecord.bidiFlags;
			let textOffset=paragraphStartTextOffset;
			let col=0;
			while(oldRowIndex<=this.end) {
				paragraphWidth+=oldRecord.width;
				prevRecordWasSoftWrapped=oldRecord.softWrapped;
				paragraphIsAscii &&= oldRecord.isAscii;
				if(oldRowIndex<this.end) {
					oldRecord=this.readRowRecord(oldRowIndex)!;
					paragraphEndTextOffset=oldRecord.textStartOffset;
				} else paragraphEndTextOffset=this.textStream.head();
				oldRowIndex++;
				if(!prevRecordWasSoftWrapped)break;
			}
			let paragraphLen=paragraphEndTextOffset-paragraphStartTextOffset;
			if(!prevRecordWasSoftWrapped)paragraphLen--;
			if(attrChange.textEndOffset<=textOffset)
				attrChange=this.attrStream.get(++attrOffset)??fallbackAttr();
			let newRecord: RowRecord={textStartOffset:textOffset,attrStartOffset:attrOffset,
				isAscii:paragraphIsAscii,bidiFlags:paragraphBidiFlags,width:0,softWrapped:false};
			while(paragraphLen>0) {
				if(attrChange.textEndOffset<=textOffset)
					attrChange=this.attrStream.get(++attrOffset)??fallbackAttr();
				// gsize arithmetic: an attr change ending before the offset wraps
				// around and the MIN takes the paragraph; an empty run re-reads
				// the next attr change on the next pass, as upstream does
				const runDiff=attrChange.textEndOffset-textOffset;
				let runlength=runDiff<0?paragraphLen:Math.min(paragraphLen,runDiff);
				if(runlength===0)continue;
				if(paragraphWidth<=columns) {
					textOffset+=runlength;
					paragraphLen-=runlength;
					col=paragraphWidth;
				} else if(attrChange.attr.columns()===0) {
					textOffset+=runlength;
					paragraphLen-=runlength;
				} else {
					while(runlength) {
						// ring.cc compares in unsigned 32-bit arithmetic (column_t is a
						// 32-bit long on wasm32, columns() is uint32_t): a cell wider
						// than columns+1 never wraps before itself
						if((col>>>0)>=((columns-attrChange.attr.columns()+1)>>>0)) {
							newRecord.width=col;
							newRecord.softWrapped=true;
							newRowStream.set(newRowIndex,{...newRecord});
							for(let i=0;i<offsets.length;i++) {
								if(offsets[i].textOffset>=newRecord.textStartOffset && offsets[i].textOffset<textOffset)
									newMarkers[i].row=newRowIndex;
							}
							newRowIndex++;
							newRecord={...newRecord,textStartOffset:textOffset,attrStartOffset:attrOffset};
							col=0;
						}
						if(paragraphIsAscii) {
							const len=Math.min(runlength,columns-col);
							col+=len;
							textOffset+=len;
							paragraphLen-=len;
							runlength-=len;
						} else {
							col+=attrChange.attr.columns();
							textOffset++;paragraphLen--;runlength--;
							const textbuf=this.textStream.read(textOffset,Math.min(runlength,6))!;
							for(let i=0;i<textbuf.length && (textbuf[i]&0xc0)===0x80;i++) {
								textOffset++;paragraphLen--;runlength--;
							}
						}
					}
				}
			}
			newRecord.width=col;
			newRecord.softWrapped=prevRecordWasSoftWrapped;
			newRowStream.set(newRowIndex,newRecord);
			for(let i=0;i<offsets.length;i++) {
				if(offsets[i].textOffset>=newRecord.textStartOffset && offsets[i].textOffset<paragraphEndTextOffset)
					newMarkers[i].row=newRowIndex;
			}
			newRowIndex++;
			paragraphStartTextOffset=paragraphEndTextOffset;
		}
		const oldRingEnd=this.end;
		this.rowStream=newRowStream;
		this.writable=this.end=newRowIndex;
		this.start=Math.max(0,this.end-this.max);
		this.cachedRowNum=-1;
		for(let i=0;i<markers.length;i++) {
			if(newMarkers[i].row===-1)
				newMarkers[i].row=markers[i].row-oldRingEnd+this.end;
			newMarkers[i].col=this.frozenRowTextOffsetToColumn(newMarkers[i].row,offsets[i]);
			markers[i].row=newMarkers[i].row;
			markers[i].col=newMarkers[i].col;
		}
	}

	private writeRow(row: RowData): string {
		let text='';
		for(let i=0;i<row.len;i++) {
			const cell=row.cells[i];
			if(!cell.attr.fragment())text+=unistr.appendToString(cell.c);
		}
		if(!row.attr.softWrapped)text+='\n';
		return text;
	}

	writeContents(): Uint8Array {
		const stream=new ByteStream();
		if(this.start<this.writable) {
			const record=this.readRowRecord(this.start)!;
			const end=this.textStream.head();
			for(let offset=record.textStartOffset;offset<end;) {
				const len=Math.min(4096,end-offset);
				const bytes=this.textStream.read(offset,len);
				if(!bytes)throw new Error('unable to read frozen row');
				stream.append(bytes);
				offset+=len;
			}
		}
		for(let i=this.writable;i<this.end;i++)
			stream.append(encoder.encode(this.writeRow(this.getWritableIndex(i))));
		return stream.read(0,stream.head())!.slice();
	}

	indexWritable(position: number): RowData {
		if (!this.contains(position))
			throw new RangeError('ring row outside retained range');
		this.ensureWritable(position);
		return this.getWritableIndex(position);
	}
}
