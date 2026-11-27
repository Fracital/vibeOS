// GtkSourceView 4.8.4, gtksourceview/gtksourceundomanagerdefault.c.
// Copyright (C) 1998, 1999 Alex Roberts, Evan Lawrence
// Copyright (C) 2000, 2001 Chema Celorio, Paolo Maggi
// Copyright (C) 2002-2005 Paolo Maggi
// Copyright (C) 2014, 2015 Sebastien Wilmet
// SPDX-License-Identifier: LGPL-2.1-or-later
// GType, ref counting and free functions replaced by JS lifetime.
// GQueue/GList location pointers become indices between action groups.
// Signal blocking uses a nesting counter, not a shared toolkit mutation.
import {GObject} from '../../../vgtk/object';
import {GtkTextBuffer,GtkTextIter} from '../../../vgtk/widgets/textBuffer';

const DEFAULT_MAX_UNDO_LEVELS=-1;
type ActionType='insert'|'delete';
type DeletionType='selection-deleted'|'backspace-key'|'delete-key'|'programmatically';
interface Action {
	type:ActionType;
	start:number;
	end:number;
	text:string;
	selectionInsert:number;
	selectionBound:number;
}
interface ActionGroup {actions:Action[];forceNotMergeable:boolean}
const actionNew=(type:ActionType,start:number,end:number,text:string):Action=>({type,start,end,text,selectionInsert:-1,selectionBound:-1});
const actionGroupNew=():ActionGroup=>({actions:[],forceNotMergeable:false});

export interface GtkSourceUndoManager extends GObject {
	canUndo():boolean;
	canRedo():boolean;
	undo():void;
	redo():void;
	beginNotUndoableAction():void;
	endNotUndoableAction():void;
}

export class GtkSourceUndoManagerDefault extends GObject implements GtkSourceUndoManager {
	private buffer:GtkTextBuffer|null=null;
	private actionGroups:ActionGroup[]=[];
	private location=0;
	private newActionGroup:ActionGroup|null=null;
	private runningNotUndoableActions=0;
	private maxUndoLevels=DEFAULT_MAX_UNDO_LEVELS;
	private savedLocation:number|null=null;
	private canUndoValue=false;
	private canRedoValue=false;
	private runningUserAction=false;
	private blocked=0;
	private handlers:number[]=[];

	private updateCanUndoCanRedo():void {
		let canUndo:boolean,canRedo:boolean;
		if (this.runningUserAction) {
			canUndo=false;canRedo=false;
		} else if (this.location<this.actionGroups.length) {
			canUndo=this.location>0;canRedo=true;
		} else {
			canUndo=this.actionGroups.length>0;canRedo=false;
		}
		if (this.canUndoValue!==canUndo) {
			this.canUndoValue=canUndo;this.emit('can-undo-changed');
		}
		if (this.canRedoValue!==canRedo) {
			this.canRedoValue=canRedo;this.emit('can-redo-changed');
		}
	}
	private clearAll():void {
		if (this.savedLocation!==null&&this.savedLocation!==this.location) this.savedLocation=null;
		else if (this.savedLocation!==null) this.savedLocation=0;
		this.actionGroups=[];
		this.location=0;
		this.newActionGroup=null;
		this.updateCanUndoCanRedo();
	}
	private removeLastActionGroup():void {
		const length=this.actionGroups.length;
		if (length===0) return;
		if (this.location===length-1) this.location=length;
		if (this.savedLocation!==null) {
			if (this.savedLocation===length) this.savedLocation=null;
		}
		this.actionGroups.pop();
		this.location=Math.min(this.location,this.actionGroups.length);
	}
	private removeFirstActionGroup():void {
		if (this.actionGroups.length===0) return;
		if (this.savedLocation===0) this.savedLocation=null;
		else if (this.savedLocation!==null) this.savedLocation--;
		this.actionGroups.shift();
		this.location=Math.max(0,this.location-1);
	}
	private checkHistorySize():void {
		if (this.maxUndoLevels===-1) return;
		if (this.maxUndoLevels===0) {
			this.clearAll();
			return;
		}
		while (this.actionGroups.length>this.maxUndoLevels) {
			if (this.location<this.actionGroups.length) this.removeLastActionGroup();
			else this.removeFirstActionGroup();
		}
		this.updateCanUndoCanRedo();
	}
	private removeRedoActionGroups():void {
		while (this.location<this.actionGroups.length) this.removeLastActionGroup();
	}
	private actionGroupMerge(group:ActionGroup,newGroup:ActionGroup):boolean {
		if (newGroup.actions.length===0) return true;
		if (group.forceNotMergeable||newGroup.forceNotMergeable||group.actions.length>1||newGroup.actions.length>1) return false;
		return this.actionMerge(group.actions[0],newGroup.actions[0]);
	}
	private insertNewActionGroup():void {
		const newGroup=this.newActionGroup;
		if (!newGroup||newGroup.actions.length===0) return;
		this.removeRedoActionGroups();
		const prevGroup=this.actionGroups.at(-1);
		const canMerge=this.savedLocation===null||this.savedLocation!==this.location;
		if (canMerge&&prevGroup&&this.actionGroupMerge(prevGroup,newGroup)) {
			this.newActionGroup=null;
			this.updateCanUndoCanRedo();
			return;
		}
		this.actionGroups.push(newGroup);
		this.location=this.actionGroups.length;
		this.newActionGroup=null;
		// An index denotes a position, so the old saved tail stays at the
		// boundary before the newly appended action.
		if (prevGroup) prevGroup.forceNotMergeable=true;
		this.checkHistorySize();
		this.updateCanUndoCanRedo();
	}
	private insertAction(newAction:Action):void {
		if (!this.newActionGroup) this.newActionGroup=actionGroupNew();
		const newGroup=this.newActionGroup;
		newGroup.actions.push(newAction);
		if (newAction.end-newAction.start>1||newAction.text==='\n') newGroup.forceNotMergeable=true;
		if (!this.runningUserAction) this.insertNewActionGroup();
	}
	private deleteText(start:number,end:number):void {
		const buffer=this.buffer!;
		const startIter=buffer.getIterAtOffset(start),endIter=buffer.getIterAtOffset(end);
		buffer.beginUserAction();
		try { buffer.delete(startIter,endIter); }
		finally { buffer.endUserAction(); }
	}
	private insertText(offset:number,text:string):void {
		const buffer=this.buffer!;
		const iter=buffer.getIterAtOffset(offset);
		buffer.beginUserAction();
		try { buffer.insert(iter,text); }
		finally { buffer.endUserAction(); }
	}
	private getLastChar(text:string):string { return Array.from(text).at(-1)??'\0'; }
	private actionInsertUndo(action:Action):void { this.deleteText(action.start,action.end); }
	private actionInsertRedo(action:Action):void { this.insertText(action.start,action.text); }
	private actionInsertMerge(action:Action,newAction:Action):boolean {
		const newChar=Array.from(newAction.text)[0];
		if (action.end!==newAction.start) return false;
		const lastChar=this.getLastChar(action.text);
		if ((newChar===' '||newChar==='\t')&&(lastChar!==' '&&lastChar!=='\t')) return false;
		action.text+=newAction.text;
		action.end=newAction.end;
		return true;
	}
	private actionInsertRestoreSelection(action:Action,undo:boolean):void {
		const buffer=this.buffer!;
		buffer.placeCursor(buffer.getIterAtOffset(undo?action.start:action.end));
	}
	private actionDeleteUndo(action:Action):void { this.insertText(action.start,action.text); }
	private actionDeleteRedo(action:Action):void { this.deleteText(action.start,action.end); }
	private getDeletionType(action:Action):DeletionType {
		if (action.selectionInsert===-1) return 'programmatically';
		if (action.selectionInsert===action.end&&action.selectionBound===action.end) return 'backspace-key';
		if (action.selectionInsert===action.start&&action.selectionBound===action.start) return 'delete-key';
		return 'selection-deleted';
	}
	private actionDeleteMerge(action:Action,newAction:Action):boolean {
		const newTextLength=newAction.end-newAction.start;
		const newChar=Array.from(newAction.text)[0];
		const deletionType=this.getDeletionType(action),newDeletionType=this.getDeletionType(newAction);
		if (deletionType!==newDeletionType) return false;
		switch(deletionType) {
			case 'selection-deleted':
			case 'programmatically': return false;
			case 'delete-key':
				if (action.start!==newAction.start) return false;
				break;
			case 'backspace-key':
				if (action.start!==newAction.end) return false;
				break;
		}
		if (action.start===newAction.start) {
			const lastChar=this.getLastChar(action.text);
			if ((newChar===' '||newChar==='\t')&&(lastChar!==' '&&lastChar!=='\t')) return false;
			action.text+=newAction.text;
			action.end+=newTextLength;
			return true;
		}
		if (action.start===newAction.end) {
			const lastChar=Array.from(action.text)[0];
			if ((newChar!==' '&&newChar!=='\t')&&(lastChar===' '||lastChar==='\t')) return false;
			action.text=newAction.text+action.text;
			action.start=newAction.start;
			return true;
		}
		return false;
	}
	private actionDeleteRestoreSelection(action:Action,undo:boolean):void {
		const buffer=this.buffer!;
		if (undo) {
			if (action.selectionInsert===-1) buffer.placeCursor(buffer.getIterAtOffset(action.end));
			else buffer.selectRange(buffer.getIterAtOffset(action.selectionInsert),buffer.getIterAtOffset(action.selectionBound));
		} else buffer.placeCursor(buffer.getIterAtOffset(action.start));
	}
	private actionUndo(action:Action):void {
		if (action.type==='insert') this.actionInsertUndo(action);
		else this.actionDeleteUndo(action);
	}
	private actionRedo(action:Action):void {
		if (action.type==='insert') this.actionInsertRedo(action);
		else this.actionDeleteRedo(action);
	}
	private actionMerge(action:Action,newAction:Action):boolean {
		if (action.type!==newAction.type) return false;
		return action.type==='insert'?this.actionInsertMerge(action,newAction):this.actionDeleteMerge(action,newAction);
	}
	private actionRestoreSelection(action:Action,undo:boolean):void {
		if (action.type==='insert') this.actionInsertRestoreSelection(action,undo);
		else this.actionDeleteRestoreSelection(action,undo);
	}
	private setSelectionBounds(action:Action):void {
		const buffer=this.buffer!;
		action.selectionInsert=buffer.getIterAtMark(buffer.getInsert()).getOffset();
		action.selectionBound=buffer.getIterAtMark(buffer.getSelectionBound()).getOffset();
	}
	private insertTextCb(location:GtkTextIter,text:string):void {
		if (this.blocked) return;
		const start=location.getOffset(),action=actionNew('insert',start,start+Array.from(text).length,text);
		this.setSelectionBounds(action);
		if (action.selectionInsert!==action.selectionBound||action.selectionInsert!==action.start) {
			action.selectionInsert=-1;action.selectionBound=-1;
		}
		this.insertAction(action);
	}
	private deleteRangeCb(start:GtkTextIter,end:GtkTextIter):void {
		if (this.blocked) return;
		const action=actionNew('delete',start.getOffset(),end.getOffset(),this.buffer!.getSlice(start,end,true));
		this.setSelectionBounds(action);
		if ((action.selectionInsert!==action.start&&action.selectionInsert!==action.end)||
			(action.selectionBound!==action.start&&action.selectionBound!==action.end)) {
			action.selectionInsert=-1;action.selectionBound=-1;
		}
		this.insertAction(action);
	}
	private beginUserActionCb():void {
		this.runningUserAction=true;
		this.updateCanUndoCanRedo();
	}
	private endUserActionCb():void {
		this.insertNewActionGroup();
		this.runningUserAction=false;
		this.updateCanUndoCanRedo();
	}
	private modifiedChangedCb():void {
		const buffer=this.buffer;
		if (!buffer) return;
		if (buffer.getModified()) {
			if (this.savedLocation!==null&&this.savedLocation===this.location&&
				(!this.newActionGroup||this.newActionGroup.actions.length===0)) this.savedLocation=null;
		} else {
			if (this.runningUserAction) this.insertNewActionGroup();
			this.savedLocation=this.location;
		}
	}
	private blockSignalHandlers():void { if (this.buffer) this.blocked++; }
	private unblockSignalHandlers():void { if (this.buffer&&this.blocked) this.blocked--; }
	private setBuffer(buffer:GtkTextBuffer|null):void {
		if (this.buffer) throw Error('Undo manager already has a buffer');
		if (!buffer) return;
		this.buffer=buffer;
		this.handlers=[
			buffer.connect('insert-text',(_b,i:GtkTextIter,text:string)=>this.insertTextCb(i,text)),
			buffer.connect('delete-range',(_b,s:GtkTextIter,e:GtkTextIter)=>this.deleteRangeCb(s,e)),
			buffer.connect('begin-user-action',()=>this.beginUserActionCb()),
			buffer.connect('end-user-action',()=>this.endUserActionCb()),
			buffer.connect('modified-changed',()=>{if (!this.blocked) this.modifiedChangedCb();}),
			buffer.connect('source-buffer-disposing',()=>this.detachBuffer()),
		];
		this.modifiedChangedCb();
	}
	private detachBuffer():void {
		if (!this.buffer) return;
		for (const id of this.handlers) this.buffer.disconnect(id);
		this.buffer=null;
		this.handlers=[];
	}
	override dispose():void {
		this.detachBuffer();
		this.actionGroups=[];
		this.newActionGroup=null;
		super.dispose();
	}
	constructor(buffer:GtkTextBuffer|null,maxUndoLevels=DEFAULT_MAX_UNDO_LEVELS) {
		super();
		this.setBuffer(buffer);
		this.setMaxUndoLevels(maxUndoLevels);
	}
	canUndo():boolean { return this.canUndoValue; }
	canRedo():boolean { return this.canRedoValue; }
	private restoreModifiedState(oldLocation:number,newLocation:number):void {
		if (this.savedLocation!==null) {
			if (oldLocation===this.savedLocation) this.buffer!.setModified(true);
			else if (newLocation===this.savedLocation) this.buffer!.setModified(false);
		}
	}
	undo():void {
		if (!this.canUndoValue||!this.buffer) return;
		const oldLocation=this.location,newLocation=oldLocation-1;
		const group=this.actionGroups[newLocation];
		this.blockSignalHandlers();
		try {
			for (let i=group.actions.length-1;i>=0;i--) this.actionUndo(group.actions[i]);
			this.restoreModifiedState(oldLocation,newLocation);
			this.actionRestoreSelection(group.actions[0],true);
		} finally { this.unblockSignalHandlers(); }
		this.location=newLocation;
		this.updateCanUndoCanRedo();
	}
	redo():void {
		if (!this.canRedoValue||!this.buffer) return;
		const oldLocation=this.location,newLocation=oldLocation+1;
		const group=this.actionGroups[oldLocation];
		this.blockSignalHandlers();
		try {
			for (let i=0;i<group.actions.length;i++) {
				const action=group.actions[i];
				this.actionRedo(action);
				if (i===0) this.actionRestoreSelection(action,false);
			}
			this.restoreModifiedState(oldLocation,newLocation);
		} finally { this.unblockSignalHandlers(); }
		this.location=newLocation;
		this.updateCanUndoCanRedo();
	}
	beginNotUndoableAction():void {
		if (++this.runningNotUndoableActions===1) this.blockSignalHandlers();
	}
	endNotUndoableAction():void {
		if (this.runningNotUndoableActions===0) throw Error('Unbalanced not undoable action');
		if (--this.runningNotUndoableActions===0) {
			this.unblockSignalHandlers();
			this.clearAll();
			this.modifiedChangedCb();
		}
	}
	setMaxUndoLevels(value:number):void {
		if (!Number.isInteger(value)||value<-1) throw Error('Invalid max undo levels');
		if (this.maxUndoLevels===value) return;
		if (value===0) this.blockSignalHandlers();
		else if (this.maxUndoLevels===0) {
			this.unblockSignalHandlers();
			this.modifiedChangedCb();
		}
		this.maxUndoLevels=value;
		this.checkHistorySize();
		this.notify('max-undo-levels');
	}
}
