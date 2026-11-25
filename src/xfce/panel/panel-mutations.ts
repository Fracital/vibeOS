// xfce4-panel e801d6e2, panel/panel-application.c.
// Save panel/plugin IDs in their original order. Reset stale groups before reuse.
import type {PanelConfiguration} from './panel-application.ts';
import type {XfconfChannel} from '../../vgtk/platform/index.ts';
import {implementedPluginNames} from './panel-module.ts';
type Channel=Pick<XfconfChannel,'setProperty'|'resetProperty'>;
export function nextUniqueId(ids:readonly number[]):number{
	let id=1;while(ids.includes(id))id++;return id;
}
export async function addPanel(config:PanelConfiguration,channel:Channel):Promise<number>{
	const ids=config.panels.map(panel=>panel.id),id=nextUniqueId(ids),base='/panels/panel-'+id;
	await channel.resetProperty(base,true);
	await channel.setProperty(base+'/position','p=0;x=100;y='+(30+ids.length*58),'s');
	await channel.setProperty(base+'/size',48,'u');
	await channel.setProperty('/panels',[...ids,id]);
	return id;
}
export async function removePanel(config:PanelConfiguration,channel:Channel,id:number):Promise<void>{
	const panel=config.panels.find(p=>p.id===id);
	if(!panel||config.panels.length<2)return;
	await channel.setProperty('/panels',config.panels.filter(p=>p.id!==id).map(p=>p.id));
	await channel.resetProperty('/panels/panel-'+id,true);
	for(const plugin of panel.plugins)await channel.resetProperty('/plugins/plugin-'+plugin.id,true);
}
export async function addItem(config:PanelConfiguration,channel:Channel,panelId:number,name:string,args:string[]=[]):Promise<number|undefined>{
	const panel=config.panels.find(p=>p.id===panelId);
	if(!panel||!(implementedPluginNames as readonly string[]).includes(name))return undefined;
	const id=nextUniqueId(config.panels.flatMap(p=>p.plugins.map(plugin=>plugin.id)));
	const base='/plugins/plugin-'+id;
	await channel.resetProperty(base,true);
	await channel.setProperty(base,name,'s');
	if(name==='launcher'&&args.length)await channel.setProperty(base+'/items',args);
	await channel.setProperty('/panels/panel-'+panelId+'/plugin-ids',[...panel.plugins.map(p=>p.id),id]);
	return id;
}
export async function removeItem(config:PanelConfiguration,channel:Channel,panelId:number,id:number):Promise<void>{
	const panel=config.panels.find(p=>p.id===panelId);
	if(!panel?.plugins.some(p=>p.id===id))return;
	await channel.setProperty('/panels/panel-'+panelId+'/plugin-ids',panel.plugins.filter(p=>p.id!==id).map(p=>p.id));
	await channel.resetProperty('/plugins/plugin-'+id,true);
}
export async function reorderItems(config:PanelConfiguration,channel:Channel,panelId:number,ids:number[]):Promise<void>{
	const panel=config.panels.find(p=>p.id===panelId);
	if(!panel||ids.length!==panel.plugins.length||new Set(ids).size!==ids.length||!ids.every(id=>panel.plugins.some(p=>p.id===id)))return;
	await channel.setProperty('/panels/panel-'+panelId+'/plugin-ids',ids);
}
