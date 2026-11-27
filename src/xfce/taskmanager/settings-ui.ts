// settings-dialog.c, settings-dialog.ui, meson.build (1.6.0).
export const refreshRates = [500, 750, 1000, 2000, 5000, 10000];
export const interfaceOptions = [
	['show-all-processes', 'Show all processes'],
	['full-command-line', 'Show full command lines'],
	['process-tree', 'Show processes as tree'],
	['show-legend', 'Show legend'],
	['more-precision', 'Show values with more precision'],
] as const;
export const columnOptions = [
	['column-pid', 'PID'], ['column-ppid', 'PPID'], ['column-state', 'State'],
	['column-vsz', 'Virtual Bytes'], ['column-group-vsz', 'Group Virtual Bytes'],
	['column-rss', 'Resident Bytes'], ['column-group-rss', 'Group Resident Bytes'],
	['column-uid', 'UID'], ['column-cpu', 'CPU'], ['column-group-cpu', 'Group CPU'],
	['column-priority', 'Priority'],
] as const;

export const settingsActions = [
  {label:'Help', mnemonic:'_Help', icon:'help-browser',response:1},
  {label:'About', mnemonic:'About',icon:'help-about',response:2},
  {label:'Close', mnemonic:'_Close',icon:'window-close-symbolic',response:-7},
] as const;
export const helpUri='https://docs.xfce.org/apps/xfce4-taskmanager/start';
export const aboutInfo={
  name:'Task Manager',version:'1.6.0',copyright:'Copyright © 2005-2025 The Xfce development team',
  logo:'org.xfce.taskmanager',comments:'Easy to use task manager',website:helpUri,
  license:'This program is free software; you can redistribute it and/or modify\nit under the terms of the GNU General Public License as published by\nthe Free Software Foundation; either version 2 of the License, or\n(at your option) any later version.\n',
  authors:['(c) 2014-2021 Simon Steinbeiss','(c) 2018-2019 Rozhuk Ivan','(c) 2014 Landry Breuil','(c) 2014 Harald Judt','(c) 2014 Peter de Ridder','(c) 2008-2010 Mike Massonnet','(c) 2005-2008 Johannes Zellner','','FreeBSD','  • Rozhuk Ivan','  • Mike Massonnet','  • Oliver Lehmann','','OpenBSD','  • Landry Breuil','','Linux','  • Johannes Zellner','  • Mike Massonnet','','OpenSolaris','  • Mike Massonnet','  • Peter Tribble'],
  translatorCredits:'translator-credits'
} as const;
export function refreshRateId(rate:number):string|undefined{return refreshRates.includes(rate)?String(rate):undefined;}
export function refreshRateValue(text:string|null|undefined):number|undefined{
  const rate=Number(text);return refreshRates.includes(rate)?rate:undefined;
}
