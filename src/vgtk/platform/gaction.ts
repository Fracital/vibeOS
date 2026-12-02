// GLib 2.86.0 gio/gsimpleaction.c, gio/gsimpleactiongroup.c, gio/gactiongroup.c
// and gio/gactionmap.c, the parts GApplication and GtkApplicationWindow use.
// Copyright (C) 2010 Codethink Limited, Ryan Lortie <desrt@desrt.ca>.
// SPDX-License-Identifier: LGPL-2.1-or-later
//
// A GVariant is the vibeOS D-Bus value shape ({signature,value}, see
// wasm/xfce/dbus-wasm/dbus-wire.mjs). g_variant_is_of_type is a string
// comparison, which is exact for the definite types actions use.
import type {Unsubscribe} from './types';
import {GStrHashTable} from './gapplicationOptions';

export interface GVariant {signature:string;value:unknown}
export type GActionActivate=(action:GSimpleAction,parameter:GVariant|null)=>void|Promise<void>;
export type GActionChangeState=(action:GSimpleAction,value:GVariant)=>void|Promise<void>;
export interface GActionGroupListener {
	actionAdded?(name:string):void;
	actionRemoved?(name:string):void;
	actionEnabledChanged?(name:string,enabled:boolean):void;
	actionStateChanged?(name:string,state:GVariant):void;
}
export interface GActionQuery {enabled:boolean;parameterType:string|null;stateType:string|null;stateHint:GVariant|null;state:GVariant|null}
export interface GActionGroup {
	hasAction(name:string):boolean;
	listActions():string[];
	queryAction(name:string):GActionQuery|undefined;
	activateAction(name:string,parameter:GVariant|null,platformData?:unknown):void|Promise<void>;
	changeActionState(name:string,value:GVariant,platformData?:unknown):void|Promise<void>;
	connect(listener:GActionGroupListener):Unsubscribe;
}

const equalValue=(a:unknown,b:unknown):boolean=>{
	if(a===b)return true;
	if(Array.isArray(a)&&Array.isArray(b))return a.length===b.length&&a.every((v,i)=>equalValue(v,b[i]));
	if(a&&b&&typeof a==='object'&&typeof b==='object'&&'signature' in a&&'signature' in b)
		return (a as GVariant).signature===(b as GVariant).signature&&equalValue((a as GVariant).value,(b as GVariant).value);
	return false;
};
export const variantEqual=(a:GVariant|null,b:GVariant|null):boolean=>a===b||(!!a&&!!b&&a.signature===b.signature&&equalValue(a.value,b.value));
// g_action_name_is_valid
export const actionNameIsValid=(name:string):boolean=>/^[A-Za-z0-9.-]+$/.test(name);

// gsimpleaction.c
export class GSimpleAction {
	private enabledValue=true;
	private stateValue:GVariant|null;
	private stateHintValue:GVariant|null=null;
	private readonly activateHandlers=new Set<GActionActivate>();
	private readonly changeStateHandlers=new Set<GActionChangeState>();
	// notify::enabled and notify::state, which the action group forwards
	readonly notify=new Set<(property:'enabled'|'state')=>void>();
	readonly name:string;
	readonly parameterType:string|null;
	constructor(name:string,parameterType:string|null=null,state:GVariant|null=null){
		if(!actionNameIsValid(name))throw Error('Invalid action name: '+name);
		this.name=name;this.parameterType=parameterType;this.stateValue=state;
	}
	get enabled():boolean{return this.enabledValue;}
	get state():GVariant|null{return this.stateValue;}
	get stateType():string|null{return this.stateValue?.signature??null;}
	get stateHint():GVariant|null{return this.stateHintValue;}
	onActivate(handler:GActionActivate):Unsubscribe{this.activateHandlers.add(handler);return()=>{this.activateHandlers.delete(handler);};}
	onChangeState(handler:GActionChangeState):Unsubscribe{this.changeStateHandlers.add(handler);return()=>{this.changeStateHandlers.delete(handler);};}
	// g_simple_action_change_state: with no change-state handler, set it directly
	async changeState(value:GVariant):Promise<void>{
		if(this.changeStateHandlers.size){for(const handler of [...this.changeStateHandlers])await handler(this,value);return;}
		this.setState(value);
	}
	// g_simple_action_activate: the default handler toggles a boolean state
	// or sets a state of the parameter's type when nobody handles ::activate
	async activate(parameter:GVariant|null):Promise<void>{
		if(!(parameter===null?this.parameterType===null:this.parameterType!==null&&parameter.signature===this.parameterType))return;
		if(!this.enabledValue)return;
		if(this.activateHandlers.size){for(const handler of [...this.activateHandlers])await handler(this,parameter);return;}
		if(parameter===null&&this.stateValue?.signature==='b'){await this.changeState({signature:'b',value:!this.stateValue.value});return;}
		if(parameter!==null&&this.stateValue&&parameter.signature===this.stateValue.signature)await this.changeState(parameter);
	}
	setEnabled(enabled:boolean):void{
		enabled=!!enabled;
		if(this.enabledValue===enabled)return;
		this.enabledValue=enabled;
		for(const notify of [...this.notify])notify('enabled');
	}
	setState(value:GVariant):void{
		if(!this.stateValue||value.signature!==this.stateValue.signature)throw Error('g_simple_action_set_state: type mismatch for '+this.name);
		if(variantEqual(this.stateValue,value))return;
		this.stateValue=value;
		for(const notify of [...this.notify])notify('state');
	}
	setStateHint(hint:GVariant|null):void{this.stateHintValue=hint;}
}

export interface GActionEntry {name:string;activate?:GActionActivate;parameterType?:string|null;state?:GVariant|null;changeState?:GActionChangeState}

// gsimpleactiongroup.c and gactionmap.c. The actions live in a GHashTable
// (simple->priv->table), and g_action_group_list_actions returns its
// iteration order, which org.gtk.Actions.List sends over D-Bus: the table
// mirrors every insert and remove so the order is GLib's.
export class GSimpleActionGroup implements GActionGroup {
	private readonly actions=new Map<string,{action:GSimpleAction;release:()=>void}>();
	private readonly table=new GStrHashTable<true>();
	private readonly listeners=new Set<GActionGroupListener>();
	connect(listener:GActionGroupListener):Unsubscribe{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
	private emit(callback:(listener:GActionGroupListener)=>void):void{for(const listener of [...this.listeners])callback(listener);}
	lookupAction(name:string):GSimpleAction|undefined{return this.actions.get(name)?.action;}
	// g_action_map_add_action: replacing an action removes the old one first
	addAction(action:GSimpleAction):void{
		const existing=this.actions.get(action.name);
		if(existing?.action===action)return;
		if(existing)this.removeAction(action.name);
		const listener=(property:'enabled'|'state')=>{
			if(property==='enabled')this.emit(l=>l.actionEnabledChanged?.(action.name,action.enabled));
			else this.emit(l=>l.actionStateChanged?.(action.name,action.state!));
		};
		action.notify.add(listener);
		this.actions.set(action.name,{action,release:()=>{action.notify.delete(listener);}});
		this.table.insert(action.name,true);
		this.emit(l=>l.actionAdded?.(action.name));
	}
	// g_action_map_add_action_entries
	addActionEntries(entries:readonly GActionEntry[]):GSimpleAction[]{
		return entries.map(entry=>{
			const action=new GSimpleAction(entry.name,entry.parameterType??null,entry.state??null);
			if(entry.activate)action.onActivate(entry.activate);
			if(entry.changeState)action.onChangeState(entry.changeState);
			this.addAction(action);return action;
		});
	}
	removeAction(name:string):void{
		const entry=this.actions.get(name);if(!entry)return;
		this.emit(l=>l.actionRemoved?.(name));
		entry.release();this.actions.delete(name);this.table.remove(name);
	}
	hasAction(name:string):boolean{return this.actions.has(name);}
	listActions():string[]{return this.table.entries().map(([name])=>name);}
	queryAction(name:string):GActionQuery|undefined{
		const action=this.actions.get(name)?.action;if(!action)return;
		return {enabled:action.enabled,parameterType:action.parameterType,stateType:action.stateType,stateHint:action.stateHint,state:action.state};
	}
	async activateAction(name:string,parameter:GVariant|null):Promise<void>{await this.actions.get(name)?.action.activate(parameter);}
	async changeActionState(name:string,value:GVariant):Promise<void>{await this.actions.get(name)?.action.changeState(value);}
}
