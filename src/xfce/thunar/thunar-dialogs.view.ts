// Thunar 4.21.7 c5787ce8, thunar-dialogs.c show_create and conflict response.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Filename input, real transient and response mapping. XfceFilenameInput
// warning text/locale and the full overwrite dialog remain to be ported.
import { GtkDialog, GtkMessageDialog } from '../../vgtk/widgets/window';
import { GtkGrid } from '../../vgtk/widgets/grid';
import { GtkCheckButton } from '../../vgtk/widgets/checkButton';
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkEntry } from '../../vgtk/widgets/entry';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkSeparator } from '../../vgtk/widgets/separator';
import type { ViewContext } from '../../vgtk/shell';
import { googleDrive, subscribeGoogleDrive, type GoogleDriveStatus } from '../../dom/googleDriveSync';
import type { GVfsMount } from '../../gvfs/types';
import { GOOGLE_DRIVE_ICON_DATA_URI } from './thunar-shortcuts-model';
import { filenameExtension } from './thunar-util';
import { labelSetA11yRelation } from './thunar-gtk-extensions.view';
import type { ConflictResponse } from './thunar-transfer-job';

// thunar_dialogs_show_create: the caller passes the title (thunar-action-manager.c:2772
// "Create New Folder", :2848 "New Empty File..."; thunar-application.c create_file)
export function showCreateFileDialog(context:ViewContext,name:string,iconUrl:string,respond:(name:string|undefined)=>void,folder=false,title=folder?'Create New Folder':'New Empty File...'):()=>void {
	if(!context.mountTransient){respond(undefined);return()=>{}}
	const dialog=new GtkDialog({title,modal:true,resizable:false,'default-width':320});
	const cancel=dialog.addButton('Cancel',-6);
	const create=dialog.addButton('Create',-5);
	dialog.setDefaultResponse(-5);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	const row=new GtkBox({orientation:'horizontal',spacing:6,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
	const image=new GtkImage({src:iconUrl,'pixel-size':48});
	const content=new GtkBox({orientation:'vertical',spacing:3,hexpand:true});
	content.element.style.minWidth='0';
	const label=new GtkLabel({label:'Enter the name:',xalign:0});
	const entry=new GtkEntry({text:name,hexpand:true});
	Object.assign(entry.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(entry.input.style,{minWidth:'0',width:'100%'});
	labelSetA11yRelation(label,entry);
	content.packStart(label);content.packStart(entry);row.packStart(image);row.packStart(content,true,true);dialog.getContentArea().packStart(row,true,true);
	const valid=()=>{const value=entry.getText();return !!value&&value!=='.'&&value!=='..'&&!value.includes('/')&&!value.includes('\0')&&new TextEncoder().encode(value).length<=255};
	const update=()=>create.setSensitive(valid());
	entry.connect('changed',update);update();
	let finished=false,release:()=>void=()=>{};
	const close=(result:string|undefined)=>{
		if(finished)return;finished=true;release();dialog.destroy();respond(result);
	};
	dialog.connect('response',(_sender,id:number)=>{if(id===-5){if(valid())close(entry.getText())}else close(undefined)});
	try{release=context.mountTransient(dialog);dialog.present();entry.grabFocus();entry.input.setSelectionRange(0,name.length-(folder?0:filenameExtension(name).length))}
	catch(error){close(undefined);throw error}
	void cancel;
	return()=>close(undefined);
}
export function showCopyConflictDialog(context:ViewContext,source:string,destination:string,respond:(response:ConflictResponse)=>void):()=>void{
	if(!context.mountTransient){respond('cancel');return()=>{}}
	const dialog=new GtkMessageDialog({title:'File already exists',modal:true,'message-type':'question',text:'The file "'+destination.slice(destination.lastIndexOf('/')+1)+'" already exists', 'secondary-text':'Copying "'+source+'" to "'+destination+'".'});
	dialog.addButton('Cancel',-6);dialog.addButton('Skip',1);dialog.addButton('Rename',2);
	dialog.setDefaultResponse(-6);
	let finished=false,release:()=>void=()=>{};
	const close=(response:ConflictResponse)=>{if(finished)return;finished=true;release();dialog.destroy();respond(response)};
	dialog.connect('response',(_sender,id:number)=>close(id===1?'skip':id===2?'rename':'cancel'));
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close('cancel');throw error}
	return()=>close('cancel');
}

export interface SelectPattern { pattern:string;caseSensitive:boolean;matchDiacritics:boolean }
export function showSelectPatternDialog(context:ViewContext,iconUrl:string,respond:(result:SelectPattern|undefined)=>void):()=>void{
	if(!context.mountTransient){respond(undefined);return()=>{}}
	const dialog=new GtkDialog({title:'Select by Pattern',modal:true,'default-width':340});
	dialog.addButton('Cancel',-6);dialog.addButton('Select',-5);dialog.setDefaultResponse(-5);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	const grid=new GtkGrid({'column-spacing':10,'row-spacing':10,'margin-start':6,'margin-end':6,'margin-top':16,'margin-bottom':16});
	Object.assign(grid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr) auto',width:'auto',alignSelf:'stretch',minWidth:'0',boxSizing:'border-box'});
	const label=new GtkLabel({label:'Pattern:','tooltip-text':'Files whose name matches the wildcard pattern you enter will be selected in the main window.'});
	const entry=new GtkEntry({hexpand:true,'width-chars':20});
	Object.assign(entry.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(entry.input.style,{minWidth:'0',width:'100%'});
	labelSetA11yRelation(label,entry);
	const info=new GtkImage({src:iconUrl,'pixel-size':16,'tooltip-text':'? matches exactly one character,\n* matches any number of characters, including zero.\n\nFor example: *.txt, file??.png, pict\n\nWithout any * or ? wildcards, the pattern will match anywhere in a name. With wildcards, the pattern must match at both the start and the end of a name.'});
	const sensitive=new GtkCheckButton({label:'Case sensitive',active:false,'tooltip-text':'If enabled, letter case must match the pattern.\nExamp* would match Example.txt and not example.txt'});
	const diacritics=new GtkCheckButton({label:'Match diacritics',active:false,'tooltip-text':'If enabled, require accents to match the pattern.\nRés* would match Résumé.txt and not Resume.txt'});
	grid.attach(label,0,0);grid.attach(entry,1,0);grid.attach(info,2,0);grid.attach(sensitive,1,1);grid.attach(diacritics,1,2);
	dialog.getContentArea().packStart(grid,true,true);
	let finished=false,release:()=>void=()=>{};
	const close=(result:SelectPattern|undefined)=>{if(finished)return;finished=true;release();dialog.destroy();respond(result)};
	const select=()=>close({pattern:entry.getText(),caseSensitive:sensitive.getActive(),matchDiacritics:diacritics.getActive()});
	dialog.connect('response',(_sender,id:number)=>{if(id===-5)select();else close(undefined)});
	entry.connect('activate',select);
	try{release=context.mountTransient(dialog);dialog.present();entry.grabFocus()}
	catch(error){close(undefined);throw error}
	return()=>close(undefined);
}

// thunar_dialogs_show_error: the diagnostic survives statusbar state refresh.
export function showErrorDialog(context:ViewContext,primary:string,secondary:string,finished:()=>void):()=>void{
	if(!context.mountTransient){finished();return()=>{}}
	const dialog=new GtkMessageDialog({title:'Error',modal:true,'message-type':'error',buttons:'close',text:primary,'secondary-text':secondary});
	dialog.setDefaultResponse(-7);
	let closed=false,release:()=>void=()=>{};
	const close=()=>{if(closed)return;closed=true;release();dialog.destroy();finished()};
	dialog.connect('response',close);
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close();throw error}
	return close;
}

// thunar_dialogs_show_rename_file: select the basename (or whole directory
// name), preserve the copied original name, and return only a changed name.
export function showRenameFileDialog(context:ViewContext,name:string,iconUrl:string,directory:boolean,respond:(name:string|undefined)=>void):()=>void{
	if(!context.mountTransient){respond(undefined);return()=>{}}
	const dialog=new GtkDialog({title:'Rename "'+name+'"',modal:true,'default-width':320});
	dialog.addButton('Cancel',-6);const rename=dialog.addButton('Rename',-5);dialog.setDefaultResponse(-5);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	const grid=new GtkGrid({'column-spacing':6,'row-spacing':3,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
	Object.assign(grid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',width:'auto',alignSelf:'stretch',minWidth:'0',boxSizing:'border-box'});
	const image=new GtkImage({src:iconUrl,'pixel-size':48,'margin-start':6,'margin-end':6,'margin-top':6,'margin-bottom':6});
	image.setSizeRequest(48,48);
	const label=new GtkLabel({label:'Enter the new name:',xalign:0,hexpand:true});
	const entry=new GtkEntry({text:name,hexpand:true,'max-width-chars':[...name].length});
	Object.assign(entry.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(entry.input.style,{minWidth:'0',width:'100%'});
	labelSetA11yRelation(label,entry);
	grid.attach(image,0,0,1,2);grid.attach(label,1,0);grid.attach(entry,1,1);
	dialog.getContentArea().packStart(grid,true,true);
	const valid=()=>{const value=entry.getText();return !!value&&value!=='.'&&value!=='..'&&!value.includes('/')&&!value.includes('\0')&&new TextEncoder().encode(value).length<=255};
	entry.connect('changed',()=>rename.setSensitive(valid()));rename.setSensitive(valid());
	let closed=false,release:()=>void=()=>{};
	const close=(result:string|undefined)=>{if(closed)return;closed=true;release();dialog.destroy();respond(result===name?undefined:result)};
	const accept=()=>{if(valid())close(entry.getText())};
	dialog.connect('response',(_sender,id:number)=>{if(id===-5)accept();else close(undefined)});
	entry.connect('activate',accept);
	try{release=context.mountTransient(dialog);dialog.present();entry.grabFocus();entry.input.setSelectionRange(0,name.length-(directory?0:filenameExtension(name).length))}
	catch(error){close(undefined);throw error}
	return()=>close(undefined);
}

// thunar_action_manager_open_windows: ask once before mapping multiple windows.
export function showOpenFoldersDialog(context:ViewContext,count:number,respond:(accepted:boolean)=>void):()=>void{
	if(!context.mountTransient){respond(false);return()=>{}}
	const dialog=new GtkMessageDialog({title:'Open folders',modal:true,'message-type':'question',text:'Are you sure you want to open all folders?','secondary-text':'This will open '+count+' separate file manager windows.'});
	dialog.addButton('_Cancel',-6);dialog.addButton('Open '+count+' New Windows',-8);dialog.setDefaultResponse(-8);
	let closed=false,release:()=>void=()=>{};
	const close=(accepted:boolean)=>{if(closed)return;closed=true;release();dialog.destroy();respond(accepted)};
	dialog.connect('response',(_sender,id:number)=>close(id===-8));
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close(false);throw error}
	return()=>close(false);
}

// A GtkMessageDialog the application runs with gtk_dialog_run, transient for
// the topmost Thunar window (thunar_util_find_associated_window).
export interface AppMessageDialogSpec {title:string;messageType:string;text:string;secondaryText?:string;buttons:[label:string,response:number][];defaultResponse?:number}
export function showAppMessageDialog(context:ViewContext,spec:AppMessageDialogSpec,respond:(response:number)=>void):()=>void{
	if(!context.mountTransient){respond(-4);return()=>{}}
	const dialog=new GtkMessageDialog({title:spec.title,modal:true,'message-type':spec.messageType,text:spec.text,...(spec.secondaryText?{'secondary-text':spec.secondaryText}:{})});
	for(const [label,response] of spec.buttons)dialog.addButton(label,response);
	if(spec.defaultResponse!==undefined)dialog.setDefaultResponse(spec.defaultResponse);
	let closed=false,release:()=>void=()=>{};
	const close=(response:number)=>{if(closed)return;closed=true;release();dialog.destroy();respond(response)};
	dialog.connect('response',(_sender,id:number)=>close(id));
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close(-4);throw error}
	return()=>close(-4);
}

// thunar_dialogs_show_about: modal GtkDialog presenting Thunar version and license.
export function showAboutDialog(context:ViewContext,iconUrl:string,finished:()=>void):()=>void{
	if(!context.mountTransient){finished();return()=>{}}
	const dialog=new GtkDialog({title:'About Thunar',modal:true,resizable:false,'default-width':360});
	dialog.addButton('Close',-7);
	dialog.setDefaultResponse(-7);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
	const body=new GtkBox({orientation:'vertical',spacing:8,'margin-start':20,'margin-end':20,'margin-top':16,'margin-bottom':12});
	const image=new GtkImage({'icon-name':'org.xfce.thunar','pixel-size':64,halign:'center'});
	const title=new GtkLabel({label:'Thunar 4.21.7',halign:'center'});
	title.element.style.fontWeight='700';
	title.element.style.fontSize='1.15em';
	const summary=new GtkLabel({label:'Thunar is a fast and easy to use file manager for the Xfce Desktop Environment.',wrap:true,justify:'center',halign:'center'});
	const copyright=new GtkLabel({label:'Copyright (c) 2004-2025 The Thunar development team\nLicense: GNU General Public License v2.0 or later',wrap:true,justify:'center',halign:'center'});
	copyright.element.style.opacity='0.8';
	copyright.element.style.fontSize='0.9em';
	body.packStart(image);body.packStart(title);body.packStart(summary);body.packStart(copyright);
	dialog.getContentArea().packStart(body,true,true);
	let closed=false,release:()=>void=()=>{};
	const close=()=>{if(closed)return;closed=true;release();dialog.destroy();finished()};
	dialog.connect('response',close);
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close();throw error}
	return close;
}

const formatDriveBytes=(bytes:number):string=>{
	if(!Number.isFinite(bytes)||bytes<=0)return'0 B';
	const units=['B','KB','MB','GB','TB'];
	let idx=0,val=bytes;
	while(val>=1024&&idx<units.length-1){val/=1024;idx++}
	return (idx===0?String(Math.round(val)):val.toFixed(val>=100?0:1))+' '+units[idx];
};

// Simple native Google Drive mount & storage dialog (/mnt/gdrive DriveFS + /home/user sync).
export function showGoogleDriveDialog(
	context:ViewContext,
	onOpenDrive:()=>void,
	finished:()=>void
):()=>void{
	if(!context.mountTransient){finished();return()=>{}}
	const initial=googleDrive.getStatus();
	const dialog=new GtkDialog({
		title:'Google Drive',
		modal:true,
		resizable:true,
		'default-width':440,
	});
	dialog.addButton(initial.connected?'Close':'Cancel',-6);
	dialog.setDefaultResponse(-6);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 12px 10px 12px',boxSizing:'border-box'});

	const body=new GtkBox({orientation:'vertical',spacing:12,'margin-start':16,'margin-end':16,'margin-top':14,'margin-bottom':8});
	Object.assign(body.element.style,{minWidth:'0',maxWidth:'100%',boxSizing:'border-box',overflow:'hidden'});

	// Header row with official 48px Google Drive SVG triangle logo.
	const header=new GtkBox({orientation:'horizontal',spacing:12});
	Object.assign(header.element.style,{minWidth:'0',maxWidth:'100%',alignItems:'center'});
	const logo=new GtkImage({src:GOOGLE_DRIVE_ICON_DATA_URI,'pixel-size':48,valign:'start'});
	logo.setSizeRequest(48,48);
	const headerText=new GtkBox({orientation:'vertical',spacing:3,hexpand:true});
	Object.assign(headerText.element.style,{minWidth:'0',flex:'1 1 0'});
	const titleLabel=new GtkLabel({label:initial.connected?'Google Drive':'Connect Google Drive',xalign:0});
	titleLabel.element.style.fontWeight='700';
	titleLabel.element.style.fontSize='1.1em';
	const subtitleLabel=new GtkLabel({
		label:initial.connected
			?(initial.email?`${initial.email} (${initial.mounted?'mounted at /mnt/gdrive':'unmounted'})`:(initial.mounted?'Mounted at /mnt/gdrive':'Unmounted'))
			:'Sign in with your Google account to mount Drive at /mnt/gdrive.',
		xalign:0,
		wrap:true,
	});
	Object.assign(subtitleLabel.element.style,{opacity:'0.82',overflowWrap:'anywhere',maxWidth:'100%'});
	headerText.packStart(titleLabel);
	headerText.packStart(subtitleLabel);
	header.packStart(logo);
	header.packStart(headerText,true,true);
	body.packStart(header);

	// Stacked multi-color storage usage meter + category legend.
	const quotaBox=new GtkBox({orientation:'vertical',spacing:6,visible:initial.connected,'no-show-all':true});
	Object.assign(quotaBox.element.style,{minWidth:'0',maxWidth:'100%'});
	const quotaTrack=document.createElement('div');
	Object.assign(quotaTrack.style,{
		width:'100%',
		height:'14px',
		borderRadius:'4px',
		background:'var(--vgtk-color-borders, rgba(128,128,128,0.24))',
		overflow:'hidden',
		display:'flex',
		flexDirection:'row',
		gap:'1px',
		boxSizing:'border-box',
	});
	quotaBox.element.append(quotaTrack);
	const quotaLabel=new GtkLabel({label:'Checking Drive storage...',xalign:0,wrap:true});
	Object.assign(quotaLabel.element.style,{fontSize:'0.88em',opacity:'0.88',overflowWrap:'anywhere'});
	quotaBox.packStart(quotaLabel);
	const legendEl=document.createElement('div');
	Object.assign(legendEl.style,{
		display:'flex',
		flexWrap:'wrap',
		gap:'6px 12px',
		fontSize:'0.84em',
		opacity:'0.92',
		minWidth:'0',
		maxWidth:'100%',
	});
	quotaBox.element.append(legendEl);
	body.packStart(quotaBox);

	const renderQuotaMeter=(used:number|null,limit:number|null,categories?:Array<{label:string;color:string;bytes:number}>):void=>{
		quotaTrack.replaceChildren();
		legendEl.replaceChildren();
		const denom=(limit&&limit>0)?limit:(used&&used>0?used:1);
		if(categories&&categories.length>0){
			for(const cat of categories){
				const pct=(cat.bytes/denom)*100;
				if(pct<=0)continue;
				const seg=document.createElement('div');
				seg.title=`${cat.label}: ${formatDriveBytes(cat.bytes)} (${pct.toFixed(1)}%)`;
				Object.assign(seg.style,{
					height:'100%',
					width:`${Math.max(1.5,pct)}%`,
					background:cat.color,
					flexShrink:'1',
				});
				quotaTrack.append(seg);

				const item=document.createElement('span');
				Object.assign(item.style,{display:'inline-flex',alignItems:'center',gap:'5px',whiteSpace:'nowrap'});
				const dot=document.createElement('span');
				Object.assign(dot.style,{width:'8px',height:'8px',borderRadius:'2px',background:cat.color,display:'inline-block',flexShrink:'0'});
				const pctLabel=Math.round(pct);
				const txt=document.createTextNode(`${cat.label} ${pctLabel}% (${formatDriveBytes(cat.bytes)})`);
				item.append(dot,txt);
				legendEl.append(item);
			}
			if(limit!=null&&limit>0&&used!=null){
				const free=Math.max(0,limit-used);
				const freePct=Math.max(0,100-Math.round((used/limit)*100));
				const item=document.createElement('span');
				Object.assign(item.style,{display:'inline-flex',alignItems:'center',gap:'5px',whiteSpace:'nowrap',opacity:'0.75'});
				const dot=document.createElement('span');
				Object.assign(dot.style,{width:'8px',height:'8px',borderRadius:'2px',background:'var(--vgtk-color-borders, rgba(128,128,128,0.45))',display:'inline-block',flexShrink:'0'});
				item.append(dot,document.createTextNode(`Free ${freePct}% (${formatDriveBytes(free)})`));
				legendEl.append(item);
			}
		}else if(limit!=null&&limit>0&&used!=null){
			const pct=Math.min(100,Math.max(0,Math.round((used/limit)*100)));
			const seg=document.createElement('div');
			Object.assign(seg.style,{
				height:'100%',
				width:pct+'%',
				background:pct>=92?'#e01b24':pct>=80?'#e5a50a':'var(--vgtk-color-theme_selected_bg_color, #3584e4)',
			});
			quotaTrack.append(seg);
		}
		if(limit!=null&&limit>0&&used!=null){
			const pct=Math.min(100,Math.max(0,Math.round((used/limit)*100)));
			const free=Math.max(0,limit-used);
			quotaLabel.setProperty('label',`${formatDriveBytes(used)} of ${formatDriveBytes(limit)} used (${pct}%) - ${formatDriveBytes(free)} free`);
		}else if(used!=null){
			quotaLabel.setProperty('label',`${formatDriveBytes(used)} used`);
		}else{
			quotaLabel.setProperty('label','Connected to Google Drive (/mnt/gdrive)');
		}
	};

	// Responsive wrapping action row so buttons never overflow the dialog.
	const actionRow=new GtkBox({orientation:'horizontal',spacing:8});
	Object.assign(actionRow.element.style,{flexWrap:'wrap',gap:'8px',minWidth:'0',maxWidth:'100%'});
	const signInBtn=new GtkButton({label:'Sign in with Google',visible:!initial.connected,'no-show-all':true});
	signInBtn.addCssClass('suggested-action');
	const openDriveBtn=new GtkButton({label:'Open Drive',visible:initial.connected&&initial.mounted,'no-show-all':true});
	openDriveBtn.addCssClass('suggested-action');
	const mountToggleBtn=new GtkButton({label:initial.mounted?'Unmount':'Mount',visible:initial.connected,'no-show-all':true});
	const syncNowBtn=new GtkButton({label:'Sync Now',visible:initial.connected,'no-show-all':true});
	const disconnectBtn=new GtkButton({label:'Sign Out',visible:initial.connected,'no-show-all':true});
	disconnectBtn.addCssClass('destructive-action');
	dialog.getActionArea().packEnd(signInBtn);
	actionRow.packStart(openDriveBtn);
	actionRow.packStart(mountToggleBtn);
	actionRow.packStart(syncNowBtn);
	actionRow.packStart(disconnectBtn);
	actionRow.setProperty('visible',initial.connected);
	body.packStart(actionRow);

	// Error-only feedback line (hidden unless an error occurs).
	const statusLabel=new GtkLabel({label:'',xalign:0,wrap:true,visible:false,'no-show-all':true});
	Object.assign(statusLabel.element.style,{fontSize:'0.9em',color:'#e01b24'});
	body.packStart(statusLabel);

	dialog.getContentArea().packStart(body,true,true);

	let closed=false,release:()=>void=()=>{};
	let activeOAuthCancel:(()=>void)|null=null;

	const setErrorText=(text:string):void=>{
		statusLabel.setProperty('label',text);
		statusLabel.setProperty('visible',Boolean(text));
	};

	let breakdownLoadedForEmail:string|null=null;
	let breakdownInFlight=false;

	const refreshFromStatus=(status:GoogleDriveStatus):void=>{
		titleLabel.setProperty('label',status.connected?'Google Drive':'Connect Google Drive');
		if(status.connected){
			const mountState=status.mounted?'Mounted at /mnt/gdrive':'Unmounted';
			subtitleLabel.setProperty('label',status.email?`${status.email} (${mountState})`:mountState);
		}else{
			subtitleLabel.setProperty('label','Sign in with your Google account to mount Drive at /mnt/gdrive.');
		}
		signInBtn.setProperty('visible',!status.connected);
		openDriveBtn.setProperty('visible',status.connected&&status.mounted);
		mountToggleBtn.setProperty('visible',status.connected);
		mountToggleBtn.setProperty('label',status.mounted?'Unmount':'Mount');
		syncNowBtn.setProperty('visible',status.connected);
		disconnectBtn.setProperty('visible',status.connected);
		quotaBox.setProperty('visible',status.connected);
		if(status.connected){
			const acctKey=status.email??'connected';
			if(breakdownLoadedForEmail!==acctKey){
				renderQuotaMeter(status.quotaUsage,status.quotaLimit);
				if(!breakdownInFlight){
					breakdownInFlight=true;
					void googleDrive.getStorageBreakdown().then(
						breakdown=>{
							breakdownInFlight=false;
							breakdownLoadedForEmail=acctKey;
							if(!closed)renderQuotaMeter(breakdown.totalUsed,breakdown.quotaLimit,breakdown.categories);
						},
						()=>{
							breakdownInFlight=false;
						}
					);
				}
			}
		}else{
			breakdownLoadedForEmail=null;
		}
		if(status.lastError){
			setErrorText(status.lastError);
		}else{
			setErrorText('');
		}
	};
	refreshFromStatus(initial);

	const unsubStatus=subscribeGoogleDrive(status=>{
		if(!closed)refreshFromStatus(status);
	});

	signInBtn.connect('clicked',()=>{
		activeOAuthCancel?.();
		setErrorText('');
		signInBtn.setSensitive(false);
		const flow=googleDrive.launchOAuthFlow({syncEnabled:true});
		activeOAuthCancel=flow.cancel;
		void flow.promise.then(
			()=>{
				activeOAuthCancel=null;
				if(closed)return;
				signInBtn.setSensitive(true);
				onOpenDrive();
				close();
			},
			(err:unknown)=>{
				activeOAuthCancel=null;
				if(closed)return;
				signInBtn.setSensitive(true);
				setErrorText(err instanceof Error?err.message:String(err));
			}
		);
	});

	openDriveBtn.connect('clicked',()=>{
		onOpenDrive();
		close();
	});

	mountToggleBtn.connect('clicked',()=>{
		const st=googleDrive.getStatus();
		if(st.mounted){
			googleDrive.unmountDrive();
		}else{
			void googleDrive.mountDrive();
		}
	});

	syncNowBtn.connect('clicked',()=>{
		syncNowBtn.setSensitive(false);
		void googleDrive.syncHomeNow().then(
			()=>{
				if(closed)return;
				syncNowBtn.setSensitive(true);
			},
			(err:unknown)=>{
				if(closed)return;
				syncNowBtn.setSensitive(true);
				setErrorText(err instanceof Error?err.message:String(err));
			}
		);
	});

	disconnectBtn.connect('clicked',()=>{
		googleDrive.disconnectDrive();
		setErrorText('');
	});

	const close=()=>{
		if(closed)return;
		closed=true;
		activeOAuthCancel?.();
		activeOAuthCancel=null;
		unsubStatus();
		release();
		dialog.destroy();
		finished();
	};
	dialog.connect('response',close);
	try{release=context.mountTransient(dialog);dialog.present()}
	catch(error){close();throw error}
	return close;
}

export function showVmMountPropertiesDialog(
	context:ViewContext,
	mount:GVfsMount,
	callbacks:{
		onOpen:(uri:string)=>void;
		onMount:()=>Promise<boolean>;
		onUnmount:()=>Promise<boolean>;
		finished:()=>void;
	}
):()=>void{
	if(!context.mountTransient){callbacks.finished();return()=>{}}
	const meta=mount.metadata??{};
	const targetPath=mount.friendlyPath??mount.mountPath;
	const osLabel=typeof meta.osLabel==='string'&&meta.osLabel?meta.osLabel:'Virtual Machine';
	const engineLabel=typeof meta.engine==='string'&&meta.engine?meta.engine:'vibeDOS';
	const bridgeLabel=typeof meta.bridgeMode==='string'&&meta.bridgeMode?meta.bridgeMode:'Live VM Kernel Bridge';

	const dialog=new GtkDialog({
		title:`${mount.label} - Properties`,
		modal:true,
		resizable:true,
		'default-width':430,
	});
	dialog.addButton('Close',-6);
	dialog.setDefaultResponse(-6);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 12px 10px 12px',boxSizing:'border-box'});

	const body=new GtkBox({orientation:'vertical',spacing:12,'margin-start':16,'margin-end':16,'margin-top':14,'margin-bottom':8});
	Object.assign(body.element.style,{minWidth:'0',maxWidth:'100%',boxSizing:'border-box',overflow:'hidden'});

	const header=new GtkBox({orientation:'horizontal',spacing:12});
	Object.assign(header.element.style,{minWidth:'0',maxWidth:'100%',alignItems:'center'});
	const iconSrc=mount.mounted?(mount.iconUrl||''):(mount.dimmedIconUrl||mount.iconUrl||'');
	const logo=new GtkImage({src:iconSrc,'pixel-size':32,valign:'start'});
	logo.setSizeRequest(32,32);
	logo.element.style.imageRendering='pixelated';
	const imgEl=logo.element.querySelector('img');
	if(imgEl)imgEl.style.imageRendering='pixelated';
	const headerText=new GtkBox({orientation:'vertical',spacing:2,hexpand:true});
	Object.assign(headerText.element.style,{minWidth:'0',flex:'1 1 0'});
	const titleLabel=new GtkLabel({label:mount.label,xalign:0});
	titleLabel.element.style.fontWeight='700';
	titleLabel.element.style.fontSize='1.08em';
	const subtitleLabel=new GtkLabel({label:`${osLabel} (${engineLabel})`,xalign:0,wrap:true});
	Object.assign(subtitleLabel.element.style,{opacity:'0.82',overflowWrap:'anywhere'});
	headerText.packStart(titleLabel);
	headerText.packStart(subtitleLabel);
	header.packStart(logo);
	header.packStart(headerText,true,true);
	body.packStart(header);

	const grid=new GtkGrid({'row-spacing':6,'column-spacing':12});
	const addRow=(row:number,labelText:string,valueText:string):GtkLabel=>{
		const k=new GtkLabel({label:labelText,xalign:1});
		k.element.style.fontWeight='600';
		k.element.style.opacity='0.82';
		const v=new GtkLabel({label:valueText,xalign:0,wrap:true});
		v.element.style.overflowWrap='anywhere';
		grid.attach(k,0,row,1,1);
		grid.attach(v,1,row,1,1);
		return v;
	};
	const statusValue=addRow(0,'Status:',mount.mounted?'Mounted (running VM)':'Unmounted (VM still running)');
	addRow(1,'Kernel Bridge:',bridgeLabel);
	addRow(2,'Mount Path:',targetPath);
	addRow(3,'GVfs URI:',mount.uri);
	const fsValue=addRow(4,'Filesystem:',typeof meta.fsType==='string'&&meta.fsType?meta.fsType.toUpperCase():'Detecting...');
	const spaceValue=addRow(5,'Disk Space:',mount.mounted?'Checking...':'Mount to inspect disk space');
	body.packStart(grid);

	const barTrack=document.createElement('div');
	Object.assign(barTrack.style,{
		width:'100%',
		height:'10px',
		borderRadius:'3px',
		background:'var(--vgtk-color-borders, rgba(128,128,128,0.24))',
		overflow:'hidden',
		display:'none',
	});
	const barFill=document.createElement('div');
	Object.assign(barFill.style,{
		height:'100%',
		width:'0%',
		background:'#3584e4',
		transition:'width 120ms ease',
	});
	barTrack.append(barFill);
	body.element.append(barTrack);

	const actionsBox=new GtkBox({orientation:'horizontal',spacing:8,'margin-top':4});
	const openBtn=new GtkButton({label:'Open in Thunar',sensitive:mount.mounted});
	const toggleBtn=new GtkButton({label:mount.mounted?'Unmount':'Mount'});
	actionsBox.packStart(openBtn);
	actionsBox.packStart(toggleBtn);
	body.packStart(actionsBox);

	dialog.getContentArea().packStart(body,true,true);
	dialog.showAll();

	let closed=false;
	let release=()=>{};

	const refreshSpace=()=>{
		if(!mount.mounted||typeof mount.backend.statfs!=='function'){
			barTrack.style.display='none';
			spaceValue.setProperty('label',mount.mounted?'Unknown':'Mount to inspect disk space');
			return;
		}
		void mount.backend.statfs().then((sf)=>{
			if(closed)return;
			if(sf.type)fsValue.setProperty('label',sf.type.toUpperCase());
			if(typeof sf.totalBytes==='number'&&sf.totalBytes>0){
				const used=typeof sf.usedBytes==='number'?sf.usedBytes:Math.max(0,sf.totalBytes-(sf.freeBytes??0));
				const free=typeof sf.freeBytes==='number'?sf.freeBytes:Math.max(0,sf.totalBytes-used);
				const pct=Math.min(100,Math.max(0,Math.round((used/sf.totalBytes)*100)));
				spaceValue.setProperty('label',`${fmtBytes(free)} free of ${fmtBytes(sf.totalBytes)} (${pct}% used)`);
				barTrack.style.display='block';
				barFill.style.width=`${pct}%`;
			}else{
				spaceValue.setProperty('label','Live VM volume');
				barTrack.style.display='none';
			}
		}).catch(()=>{
			if(closed)return;
			spaceValue.setProperty('label','Live VM volume (booting or unformatted)');
			barTrack.style.display='none';
		});
	};

	const syncUi=()=>{
		const mountedNow=mount.mounted;
		const vmState=typeof mount.metadata?.vmState==='string'?mount.metadata.vmState:'';
		const stateDesc=vmState==='paused'?'paused VM':vmState==='running'?'running VM':vmState==='saved'?'saved VM':'VM disk';
		statusValue.setProperty('label',mountedNow?`Mounted (${stateDesc})`:`Unmounted (${stateDesc})`);
		openBtn.setSensitive(mountedNow);
		toggleBtn.setProperty('label',mountedNow?'Unmount':'Mount');
		const nextIcon=mountedNow?(mount.iconUrl||''):(mount.dimmedIconUrl||mount.iconUrl||'');
		if(nextIcon)logo.setProperty('src',nextIcon);
		refreshSpace();
	};

	openBtn.connect('clicked',()=>{
		if(!mount.mounted)return;
		callbacks.onOpen('file://'+encodeURI(targetPath));
		close();
	});

	toggleBtn.connect('clicked',()=>{
		toggleBtn.setSensitive(false);
		const task=mount.mounted?callbacks.onUnmount():callbacks.onMount();
		void task.finally(()=>{
			if(closed)return;
			toggleBtn.setSensitive(true);
			syncUi();
		});
	});

	const close=()=>{
		if(closed)return;
		closed=true;
		release();
		dialog.destroy();
		callbacks.finished();
	};
	dialog.connect('response',close);
	try{
		release=context.mountTransient(dialog);
		dialog.present();
		refreshSpace();
	}catch(error){
		close();
		throw error;
	}
	return close;
}
