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

// Connect / configure Google Drive (/mnt/gdrive DriveFS + real-time /home/user sync).
export function showGoogleDriveDialog(
	context:ViewContext,
	onOpenDrive:()=>void,
	finished:()=>void
):()=>void{
	if(!context.mountTransient){finished();return()=>{}}
	const initial=googleDrive.getStatus();
	const dialog=new GtkDialog({
		title:initial.connected?'Google Drive':'Connect Google Drive',
		modal:true,
		resizable:false,
		'default-width':440,
	});
	dialog.addButton(initial.connected?'Close':'Cancel',-6);
	dialog.setDefaultResponse(-6);
	Object.assign(dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});

	const body=new GtkBox({orientation:'vertical',spacing:10,'margin-start':14,'margin-end':14,'margin-top':12,'margin-bottom':8});

	// Header row with official 48px Google Drive SVG triangle logo.
	const header=new GtkBox({orientation:'horizontal',spacing:12});
	const logo=new GtkImage({src:GOOGLE_DRIVE_ICON_DATA_URI,'pixel-size':48,valign:'start'});
	logo.setSizeRequest(48,48);
	const headerText=new GtkBox({orientation:'vertical',spacing:3,hexpand:true});
	const titleLabel=new GtkLabel({label:initial.connected?'Google Drive Connected':'Connect Google Drive',xalign:0});
	titleLabel.element.style.fontWeight='700';
	titleLabel.element.style.fontSize='1.08em';
	const subtitleLabel=new GtkLabel({
		label:initial.connected
			?(initial.email?`Signed in as ${initial.email}. Mounted at /mnt/gdrive.`:'Mounted at /mnt/gdrive.')
			:'Mount your Google Drive at /mnt/gdrive with on-demand DriveFS browsing over Stomp.',
		xalign:0,
		wrap:true,
	});
	subtitleLabel.element.style.opacity='0.85';
	headerText.packStart(titleLabel);
	headerText.packStart(subtitleLabel);
	header.packStart(logo);
	header.packStart(headerText,true,true);
	body.packStart(header);

	// Primary action row: Sign in with Google (or Sync Now / Open / Disconnect when connected).
	const actionRow=new GtkBox({orientation:'horizontal',spacing:8});
	const signInBtn=new GtkButton({label:initial.connected?'Re-authenticate with Google':'Sign in with Google'});
	const syncNowBtn=new GtkButton({label:'Sync /home/user Now',visible:initial.connected});
	const disconnectBtn=new GtkButton({label:'Disconnect',visible:initial.connected});
	actionRow.packStart(signInBtn);
	actionRow.packStart(syncNowBtn);
	actionRow.packStart(disconnectBtn);
	body.packStart(actionRow);

	// Real-time /home/user sync checkbox.
	const syncCheck=new GtkCheckButton({
		label:'Sync /home/user to Google Drive in real time',
		active:initial.syncEnabled,
		'tooltip-text':'Mirrors /home/user into a vibeOS/ folder on Google Drive with a .vibeos-inodes.json sidecar for POSIX modes, symlinks, and timestamps.',
	});
	body.packStart(syncCheck);

	// Status feedback line.
	const statusLabel=new GtkLabel({label:'',xalign:0,wrap:true});
	statusLabel.element.style.fontSize='0.9em';
	statusLabel.element.style.opacity='0.85';
	body.packStart(statusLabel);

	const sep=new GtkSeparator({orientation:'horizontal'});
	body.packStart(sep);

	// Expandable Advanced section for Custom OAuth Client ID or direct Access Token.
	let advancedOpen=false;
	const advancedToggle=new GtkButton({
		label:'\u25b8 Advanced: Custom OAuth Client ID / Access Token',
		relief:'none',
		halign:'start',
	});
	body.packStart(advancedToggle);

	const advancedGrid=new GtkGrid({'column-spacing':8,'row-spacing':6,visible:false});
	Object.assign(advancedGrid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',width:'auto',alignSelf:'stretch',minWidth:'0',boxSizing:'border-box'});
	const clientIdLabel=new GtkLabel({label:'OAuth Client ID:',xalign:0});
	const clientIdEntry=new GtkEntry({text:initial.clientId,hexpand:true});
	Object.assign(clientIdEntry.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(clientIdEntry.input.style,{minWidth:'0',width:'100%'});

	const tokenLabel=new GtkLabel({label:'Access Token:',xalign:0});
	const tokenEntry=new GtkEntry({text:'',hexpand:true,'placeholder-text':'ya29....'});
	Object.assign(tokenEntry.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
	Object.assign(tokenEntry.input.style,{minWidth:'0',width:'100%'});

	const tokenConnectBtn=new GtkButton({label:'Connect with Token',halign:'start'});
	advancedGrid.attach(clientIdLabel,0,0);
	advancedGrid.attach(clientIdEntry,1,0);
	advancedGrid.attach(tokenLabel,0,1);
	advancedGrid.attach(tokenEntry,1,1);
	advancedGrid.attach(tokenConnectBtn,1,2);
	body.packStart(advancedGrid);

	dialog.getContentArea().packStart(body,true,true);

	let closed=false,release:()=>void=()=>{};
	let activeOAuthCancel:(()=>void)|null=null;

	const setStatusText=(text:string,isError=false):void=>{
		statusLabel.setProperty('label',text);
		statusLabel.element.style.color=isError?'#cc241d':'';
	};

	const refreshFromStatus=(status:GoogleDriveStatus):void=>{
		titleLabel.setProperty('label',status.connected?(status.mounted?'Google Drive Connected':'Google Drive (Unmounted)'):'Connect Google Drive');
		if(status.connected){
			const acct=status.email?`Signed in as ${status.email}. `:'';
			const mountState=status.mounted?'Mounted at /mnt/gdrive.':'Currently unmounted.';
			subtitleLabel.setProperty('label',acct+mountState);
		}else{
			subtitleLabel.setProperty('label','Mount your Google Drive at /mnt/gdrive with on-demand DriveFS browsing over Stomp.');
		}
		signInBtn.setProperty('label',status.connected?'Re-authenticate with Google':'Sign in with Google');
		syncNowBtn.setProperty('visible',status.connected);
		disconnectBtn.setProperty('visible',status.connected);
		if(status.syncStatus==='syncing'){
			setStatusText('Syncing /home/user with Google Drive (vibeOS/)...');
		}else if(status.lastError){
			setStatusText(status.lastError,true);
		}else if(status.lastSyncAt){
			setStatusText('Last synced at '+new Date(status.lastSyncAt).toLocaleTimeString());
		}
	};
	refreshFromStatus(initial);

	const unsubStatus=subscribeGoogleDrive(status=>{
		if(!closed)refreshFromStatus(status);
	});

	advancedToggle.connect('clicked',()=>{
		advancedOpen=!advancedOpen;
		advancedToggle.setProperty('label',(advancedOpen?'\u25be':'\u25b8')+' Advanced: Custom OAuth Client ID / Access Token');
		advancedGrid.setProperty('visible',advancedOpen);
	});

	syncCheck.connect('toggled',()=>{
		const enabled=syncCheck.getActive();
		if(googleDrive.getStatus().connected){
			setStatusText(enabled?'Starting /home/user sync to vibeOS/...':'Real-time /home/user sync paused.');
			void googleDrive.setSyncEnabled(enabled).catch(err=>{
				if(!closed)setStatusText(err instanceof Error?err.message:String(err),true);
			});
		}
	});

	signInBtn.connect('clicked',()=>{
		activeOAuthCancel?.();
		const customClientId=clientIdEntry.getText().trim();
		const syncEnabled=syncCheck.getActive();
		setStatusText('Opening Google sign-in window... Waiting for OAuth redirect.');
		signInBtn.setSensitive(false);
		const flow=googleDrive.launchOAuthFlow({clientId:customClientId||undefined,syncEnabled});
		activeOAuthCancel=flow.cancel;
		void flow.promise.then(
			()=>{
				activeOAuthCancel=null;
				if(closed)return;
				signInBtn.setSensitive(true);
				setStatusText('Connected and mounted /mnt/gdrive.');
				onOpenDrive();
				close();
			},
			(err:unknown)=>{
				activeOAuthCancel=null;
				if(closed)return;
				signInBtn.setSensitive(true);
				setStatusText(err instanceof Error?err.message:String(err),true);
			}
		);
	});

	tokenConnectBtn.connect('clicked',()=>{
		const token=tokenEntry.getText().trim();
		if(!token){
			setStatusText('Enter a Google OAuth 2.0 access token first.',true);
			return;
		}
		const customClientId=clientIdEntry.getText().trim();
		const syncEnabled=syncCheck.getActive();
		setStatusText('Validating token and mounting /mnt/gdrive...');
		tokenConnectBtn.setSensitive(false);
		void googleDrive.connectWithToken(token,{clientId:customClientId||undefined,syncEnabled}).then(
			()=>{
				if(closed)return;
				tokenConnectBtn.setSensitive(true);
				setStatusText('Connected and mounted /mnt/gdrive.');
				onOpenDrive();
				close();
			},
			(err:unknown)=>{
				if(closed)return;
				tokenConnectBtn.setSensitive(true);
				setStatusText(err instanceof Error?err.message:String(err),true);
			}
		);
	});

	syncNowBtn.connect('clicked',()=>{
		setStatusText('Syncing /home/user with Google Drive (vibeOS/)...');
		syncNowBtn.setSensitive(false);
		void googleDrive.syncHomeNow().then(
			()=>{
				if(closed)return;
				syncNowBtn.setSensitive(true);
				setStatusText('Sync complete.');
			},
			(err:unknown)=>{
				if(closed)return;
				syncNowBtn.setSensitive(true);
				setStatusText(err instanceof Error?err.message:String(err),true);
			}
		);
	});

	disconnectBtn.connect('clicked',()=>{
		googleDrive.disconnectDrive();
		setStatusText('Disconnected Google Drive.');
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
