// Thunar 4.21.7 c5787ce8, thunar/thunar-permissions-chooser.c (worker side),
// with the parts of thunar-user.c, thunar-io-jobs.c (_thunar_io_jobs_chmod,
// _thunar_io_jobs_chown, _tij_collect_nofollow), thunar-io-scan-directory.c
// and thunar-job.c (thunar_job_ask_skip, thunar_job_processing_file) that
// the chooser runs. GPL-2.0-or-later; see THUNAR.LICENSE.
// The widgets live in thunar-permissions-chooser.view.ts; this module keeps
// the GtkComboBox stores, toggle states and sensitivity as data the view
// applies, and runs the jobs against the guest file system.
import type { FileInfo } from '../../vgtk/platform/types';
import { GioError, queryError, type ThunarFile } from './thunar-file';

// thunar-enum-types.h ThunarJobResponse
export const THUNAR_JOB_RESPONSE_YES=1<<0,THUNAR_JOB_RESPONSE_YES_ALL=1<<1,THUNAR_JOB_RESPONSE_NO=1<<2,
	THUNAR_JOB_RESPONSE_CANCEL=1<<3,THUNAR_JOB_RESPONSE_NO_ALL=1<<4,THUNAR_JOB_RESPONSE_RETRY=1<<5,
	THUNAR_JOB_RESPONSE_FORCE=1<<6,THUNAR_JOB_RESPONSE_REPLACE=1<<7,THUNAR_JOB_RESPONSE_REPLACE_ALL=1<<8,
	THUNAR_JOB_RESPONSE_SKIP=1<<9,THUNAR_JOB_RESPONSE_SKIP_ALL=1<<10,THUNAR_JOB_RESPONSE_RENAME=1<<11,
	THUNAR_JOB_RESPONSE_RENAME_ALL=1<<12,THUNAR_JOB_RESPONSE_MERGE=1<<13,THUNAR_JOB_RESPONSE_MERGE_ALL=1<<14;
// gtk/gtkdialog.h GtkResponseType
export const GTK_RESPONSE_DELETE_EVENT=-4,GTK_RESPONSE_OK=-5,GTK_RESPONSE_CANCEL=-6,GTK_RESPONSE_CLOSE=-7,GTK_RESPONSE_YES=-8,GTK_RESPONSE_NO=-9,GTK_RESPONSE_HELP=-11;

// /etc/passwd and /etc/group as getpwuid, getgrgid and getgrent read them
export interface GuestAccount {uid:number;name:string;gid:number;gecos:string;home:string}
export interface GuestGroup {gid:number;name:string;members:string[]}
export interface UserDatabase {accounts:GuestAccount[];groups:GuestGroup[]}
export function parseUserDatabase(passwd:string,group:string):UserDatabase{
	const accounts:GuestAccount[]=[],groups:GuestGroup[]=[];
	for(const line of passwd.split('\n')){
		const field=line.split(':');
		if(field.length<7||!/^\d+$/.test(field[2])||!/^\d+$/.test(field[3]))continue;
		accounts.push({name:field[0],uid:Number(field[2]),gid:Number(field[3]),gecos:field[4],home:field[5]});
	}
	for(const line of group.split('\n')){
		const field=line.split(':');
		if(field.length<4||!/^\d+$/.test(field[2]))continue;
		groups.push({name:field[0],gid:Number(field[2]),members:field[3].split(',').filter(Boolean)});
	}
	return {accounts,groups};
}
// geteuid (): there is no credentials service, so the session account is the
// passwd entry named by USER or LOGNAME, else the one whose home is HOME (as
// src/xfce/terminal/application.ts finds it); -1 when none matches
export function sessionUid(db:UserDatabase,env:Readonly<Record<string,string|undefined>>):number{
	const name=env.USER||env.LOGNAME;
	return (db.accounts.find(account=>name!==undefined&&account.name===name)??db.accounts.find(account=>account.home===env.HOME))?.uid??-1;
}

// thunar_user_load: name, primary group and the real name from the gecos
export interface ThunarUser {id:number;name:string;realName:string|null;primaryGroup:number|null}
export function thunarUser(db:UserDatabase,id:number):ThunarUser{
	const pw=db.accounts.find(account=>account.uid===id);
	if(!pw)return {id,name:String(id),realName:null,primaryGroup:null};
	const comma=pw.gecos.indexOf(',');
	let realName=comma>=0?pw.gecos.slice(0,comma):pw.gecos!==''?pw.gecos:null;
	// substitute '&' in the real_name with the account name, first char upper'd
	if(realName!==null&&realName.includes('&'))realName=realName.replaceAll('&',pw.name.charAt(0).toUpperCase()+pw.name.slice(1));
	return {id,name:pw.name,realName,primaryGroup:pw.gid};
}
// thunar_group_get_name: getgrgid, else the id as text
export function groupName(db:UserDatabase,id:number):string{
	return db.groups.find(group=>group.gid===id)?.name??String(id);
}
// thunar_user_get_groups: the primary group, then (only for the process
// owner) getgroups () without it; initgroups lists the supplementary groups
// in /etc/group order
export function userGroups(db:UserDatabase,user:ThunarUser,euid:number):number[]{
	const groups:number[]=[];
	if(user.id===euid){
		const seen=new Set<number>();
		for(const group of db.groups)if(group.members.includes(user.name)&&!seen.has(group.gid)){seen.add(group.gid);if(user.primaryGroup===null||user.primaryGroup!==group.gid)groups.push(group.gid)}
	}
	if(user.primaryGroup!==null)groups.unshift(user.primaryGroup);
	return groups;
}
// thunar_user_manager_get_all_groups: every getgrent () entry in order
export function allGroups(db:UserDatabase):number[]{return db.groups.map(group=>group.gid);}

// group_compare: the primary group first, system groups (< 100) last, then
// g_ascii_strcasecmp of the names
export function groupCompare(db:UserDatabase,a:number,b:number,primary:number|null):number{
	if(a===b)return 0;
	if(primary!==null){
		if(a===primary)return -1;
		else if(b===primary)return 1;
	}
	if(a<100&&b>=100)return 1;
	else if(b<100&&a>=100)return -1;
	return asciiStrcasecmp(groupName(db,a),groupName(db,b));
}
function asciiStrcasecmp(a:string,b:string):number{
	const lower=(s:string)=>new TextEncoder().encode(s).map(c=>c>=65&&c<=90?c+32:c);
	const x=lower(a),y=lower(b);
	for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];
	return x.length-y.length;
}

// one row of the group store: null name is a separator row
export interface GroupRow {name:string|null;gid:number}
// the store and active row thunar_permissions_chooser_file_changed builds
export function groupStore(db:UserDatabase,groups:readonly number[],group:number|null):{rows:GroupRow[];active:number}{
	const list=[...groups];
	// make sure that the group list includes the file group
	if(group!==null&&!list.includes(group))list.unshift(group);
	list.sort((a,b)=>groupCompare(db,a,b,group));
	const rows:GroupRow[]=[];
	let active=-1,n=0;
	list.forEach((gid,index)=>{
		// a separator after the primary group and after the user groups
		if(group!==null&&list[0]===group&&index>0&&n===0){rows.push({name:null,gid:0});n+=1}
		else if(index>0&&gid<100&&n===1){rows.push({name:null,gid:0});n+=1}
		rows.push({name:groupName(db,gid),gid});
		if(gid===group)active=rows.length-1;
	});
	return {rows,active};
}

// the r/w/r+w index of each class: 0 others, 1 group, 2 owner
export function accessModes(mode:number):number[]{
	return [0,1,2].map(n=>((mode>>(n*3))&0o007)>>1);
}
const accessRows=['None','Write only','Read only','Read & Write'];
export const accessStoreRows=(mode:number)=>mode===4?[...accessRows,'Varying (no change)']:[...accessRows];
// thunar_permissions_chooser_access_changed: the masks for combo n
export function accessChangeMasks(n:number,active:number,hasDirectory:boolean):{dirMask:number;dirMode:number;fileMask:number;fileMode:number}|null{
	// leave if the active mode is varying
	if(active>3)return null;
	let dirMode=(active<<1)<<(n*3);
	const fileMode=dirMode;
	let dirMask=0o006<<(n*3);
	const fileMask=dirMask;
	// keep exec bit in sync for folders
	if(hasDirectory){
		if((dirMode&(0o004<<(n*3)))!==0)dirMode|=0o001<<(n*3);
		dirMask=0o007<<(n*3);
	}
	return {dirMask,dirMode,fileMask,fileMode};
}
// thunar_permissions_chooser_is_fixable_directory
export function isFixableDirectory(file:ThunarFile,euid:number):boolean{
	if(!file.isDirectory()||!file.isChmodable(euid))return false;
	const mode=file.getMode();
	return (mode&0o111)!==((mode>>2)&0o111);
}
// thunar_permissions_chooser_fixperm_clicked: the owner can read and enter,
// the others may enter where they may read
export function fixedDirectoryMode(mode:number):number{
	return 0o400|0o100|((mode&0o040)!==0?0o010:0)|((mode&0o004)!==0?0o001:0);
}

// _thunar_job_ask_valist and thunar_dialogs_show_job_ask: the question text,
// split into the dialog's primary and secondary text, and its buttons
export function jobAskMessage(text:string,question:string|null):string{
	return question!==null?text+'.\n\n'+question:text+'.';
}
export function jobAskDialogText(question:string):{primary:string;secondary:string}{
	const colon=question.indexOf(': ');
	if(colon>=0){
		let rest=colon+1;
		while(rest<question.length&&/[\t\n\v\f\r ]/.test(question[rest]))rest++;
		return {primary:question.slice(0,colon)+'.',secondary:question.slice(rest)};
	}
	const blank=question.indexOf('\n\n');
	if(blank>=0){
		let rest=blank;
		while(rest<question.length&&/[\t\n\v\f\r ]/.test(question[rest]))rest++;
		return {primary:question.slice(0,blank),secondary:question.slice(rest)};
	}
	return {primary:question,secondary:''};
}
const responseMnemonics:Record<number,string>={
	[THUNAR_JOB_RESPONSE_YES]:'_Yes',[THUNAR_JOB_RESPONSE_YES_ALL]:'Yes to _all',[THUNAR_JOB_RESPONSE_REPLACE]:'_Replace',
	[THUNAR_JOB_RESPONSE_REPLACE_ALL]:'Replace _All',[THUNAR_JOB_RESPONSE_SKIP]:'_Skip',[THUNAR_JOB_RESPONSE_SKIP_ALL]:'S_kip All',
	[THUNAR_JOB_RESPONSE_RENAME]:'Re_name',[THUNAR_JOB_RESPONSE_RENAME_ALL]:'Rena_me All',[THUNAR_JOB_RESPONSE_MERGE]:'_Merge',
	[THUNAR_JOB_RESPONSE_MERGE_ALL]:'_Merge All',[THUNAR_JOB_RESPONSE_NO]:'_No',[THUNAR_JOB_RESPONSE_NO_ALL]:'N_o to all',
	[THUNAR_JOB_RESPONSE_RETRY]:'_Retry',[THUNAR_JOB_RESPONSE_FORCE]:'Copy _Anyway',
};
// highest flag first, cancel always last; each added button becomes the default
export function jobAskButtons(choices:number):{buttons:[string,number][];defaultResponse:number}{
	const buttons:[string,number][]=[];
	let defaultResponse=0,cancel=false;
	for(let n=14;n>=0;n--){
		const response=choices&(1<<n);
		if(!response)continue;
		if(response===THUNAR_JOB_RESPONSE_CANCEL){cancel=true;continue}
		buttons.push([responseMnemonics[response],response]);defaultResponse=response;
	}
	if(cancel){buttons.push(['_Cancel',GTK_RESPONSE_CANCEL]);defaultResponse=GTK_RESPONSE_CANCEL}
	return {buttons,defaultResponse};
}

// the guest file system the jobs use; chmod and chown are optional because
// the platform FileSystem service does not offer them yet
export interface ChangeFileSystem {
	stat(path:string):Promise<FileInfo>;
	lstat?(path:string):Promise<FileInfo>;
	readDir(path:string):Promise<string[]>;
	chmod?(path:string,mode:number):Promise<void>;
	chown?(path:string,uid:number,gid:number):Promise<void>;
}
export interface JobHooks {
	// thunar_job_ask: the "ask" signal, resolving with the chosen response
	ask(message:string,choices:number):Promise<number>;
	// thunar_job_percent
	percent?(value:number):void;
	cancelled():boolean;
	cancel():void;
}
const isLink=(info:FileInfo)=>info.symlink===true||info.kind==='symbolic-link';
const isDirectory=(info:FileInfo)=>info.directory&&!isLink(info);
const basename=(path:string)=>path==='/'?'/':path.slice(path.lastIndexOf('/')+1);
const cancelledError=()=>new GioError('CANCELLED','Operation was cancelled');
// the text after the last ": " of a mapped GError, which is g_strerror (errno)
function strerror(error:unknown,path:string):string{
	const mapped=queryError(error,path);
	const message=mapped instanceof Error?mapped.message:String(mapped);
	return message.slice(message.lastIndexOf(': ')+2);
}
async function lstat(fs:ChangeFileSystem,path:string):Promise<FileInfo>{
	try{return fs.lstat?await fs.lstat(path):await fs.stat(path)}
	catch(error){throw queryError(error,path)}
}
// thunar_io_scan_directory (recursively, NOFOLLOW): children before their
// folder, each later sibling in front of the earlier ones
export async function scanDirectory(fs:ChangeFileSystem,path:string,hooks:Pick<JobHooks,'cancelled'>):Promise<string[]>{
	if(hooks.cancelled())throw cancelledError();
	// g_file_query_file_type answers G_FILE_TYPE_UNKNOWN on errors
	let info:FileInfo;
	try{info=fs.lstat?await fs.lstat(path):await fs.stat(path)}catch{return []}
	if(hooks.cancelled())throw cancelledError();
	if(!isDirectory(info))return [];
	let names:string[];
	try{names=await fs.readDir(path)}
	catch(error){throw new GioError(queryErrorCode(error,path),'Error opening directory \u201c'+path+'\u201d: '+strerror(error,path))}
	let files:string[]=[];
	for(const name of names){
		if(hooks.cancelled())break;
		if(name==='.'||name==='..')continue;
		const child=(path==='/'?'':path)+'/'+name;
		let childInfo:FileInfo;
		// a child that vanished during the scan is skipped by the enumerator
		try{childInfo=await lstat(fs,child)}catch(error){if(error instanceof GioError&&error.code==='NOT_FOUND')continue;throw error}
		files.unshift(child);
		if(isDirectory(childInfo))files=[...await scanDirectory(fs,child,hooks),...files];
	}
	if(hooks.cancelled())throw cancelledError();
	return files;
}
function queryErrorCode(error:unknown,path:string):string{
	const mapped=queryError(error,path);
	return mapped instanceof GioError?mapped.code:'FAILED';
}
// _tij_collect_nofollow
export async function collectNofollow(fs:ChangeFileSystem,paths:readonly string[],hooks:Pick<JobHooks,'cancelled'>):Promise<string[]>{
	let list:string[]=[];
	for(const path of paths){
		if(hooks.cancelled())break;
		const children=await scanDirectory(fs,path,hooks);
		list=[...children,path,...list];
	}
	if(hooks.cancelled())throw cancelledError();
	return list;
}

// _thunar_io_jobs_chmod and _thunar_io_jobs_chown share their loop
async function changeLoop(fs:ChangeFileSystem,paths:readonly string[],recursive:boolean,hooks:JobHooks,
	apply:(path:string,info:FileInfo)=>Promise<void>,format:string):Promise<void>{
	const list=recursive?await collectNofollow(fs,paths,hooks):[...paths];
	const total=list.length;
	let earlier=0;
	// thunar_job_ask_skip
	const askSkip=async(name:string,message:string):Promise<number>=>{
		if(hooks.cancelled())return THUNAR_JOB_RESPONSE_CANCEL;
		if(earlier===THUNAR_JOB_RESPONSE_SKIP_ALL)return THUNAR_JOB_RESPONSE_SKIP;
		const text=format.replace('%s',name).replace('%s',message);
		let response=await hooks.ask(jobAskMessage(text,'Do you want to skip it?'),THUNAR_JOB_RESPONSE_SKIP|THUNAR_JOB_RESPONSE_SKIP_ALL|THUNAR_JOB_RESPONSE_CANCEL|THUNAR_JOB_RESPONSE_RETRY);
		if(response===THUNAR_JOB_RESPONSE_CANCEL)hooks.cancel();
		earlier=response;
		if(response===THUNAR_JOB_RESPONSE_SKIP_ALL)response=THUNAR_JOB_RESPONSE_SKIP;
		return response;
	};
	for(let n=0;n<list.length;n++){
		const path=list[n];
		// thunar_job_processing_file: every eighth file
		if(n%8===0&&total>0)hooks.percent?.((n*100.0)/total);
		if(hooks.cancelled())throw cancelledError();
		const info=await lstat(fs,path);
		for(;;){
			try{await apply(path,info);break}
			catch(error){
				if(hooks.cancelled())throw error;
				const message=error instanceof Error?error.message:String(error);
				if(await askSkip(basename(path),message)===THUNAR_JOB_RESPONSE_RETRY)continue;
				break;
			}
		}
	}
}
// _thunar_io_jobs_chmod: the new mode keeps the bits outside the mask; the
// old unix::mode includes the file type bits, so it is written whenever
// the stat mode carries them
export function chmodMode(oldMode:number,mask:number,mode:number):number{
	return ((oldMode&~mask)|mode)&0o7777;
}
export async function changeModeJob(fs:ChangeFileSystem,paths:readonly string[],dirMask:number,dirMode:number,fileMask:number,fileMode:number,recursive:boolean,hooks:JobHooks):Promise<void>{
	await changeLoop(fs,paths,recursive,hooks,async(path,info)=>{
		const directory=isDirectory(info);
		const oldMode=info.mode??0;
		const newMode=chmodMode(oldMode,directory?dirMask:fileMask,directory?dirMode:fileMode);
		if(oldMode===newMode)return;
		// g_local_file_set_attribute (unix::mode, NOFOLLOW) uses lchmod,
		// which musl answers with EOPNOTSUPP on a symlink
		if(!fs.chmod||isLink(info))throw new GioError('NOT_SUPPORTED','Error setting permissions: Operation not supported');
		try{await fs.chmod(path,newMode)}
		catch(error){throw new GioError(queryErrorCode(error,path),'Error setting permissions: '+strerror(error,path))}
	},'Failed to change the permissions of "%s": %s');
}
export async function changeGroupJob(fs:ChangeFileSystem,paths:readonly string[],gid:number,recursive:boolean,hooks:JobHooks):Promise<void>{
	await changeLoop(fs,paths,recursive,hooks,async path=>{
		// g_local_file_set_attribute (unix::gid, NOFOLLOW) runs lchown
		if(!fs.chown)throw new GioError('NOT_SUPPORTED','Error setting owner: Operation not supported');
		try{await fs.chown(path,-1,gid)}
		catch(error){throw new GioError(queryErrorCode(error,path),'Error setting owner: '+strerror(error,path))}
	},'Failed to change the group of "%s": %s');
}

// the chooser as the view shows it
export interface PermissionsState {
	userLabel:string;
	groupRows:GroupRow[];groupActive:number;
	// index n: 0 others, 1 group, 2 owner (chooser->access_combos[n])
	access:{rows:string[];active:number}[];
	programVisible:boolean;programActive:boolean;
	fixpermVisible:boolean;
	// the "mutable" property every control binds its sensitivity to
	mutable:boolean;
	// chooser->grid sensitivity while a recursive job runs
	gridSensitive:boolean;
	progressVisible:boolean;progressFraction:number;
}

// the dialogs the chooser runs with gtk_dialog_run, answered by the view
export interface PermissionsHost {
	readonly fs:ChangeFileSystem;
	readonly db:UserDatabase;
	readonly euid:number;
	getPreference(name:'misc-recursive-permissions'):string;
	setPreference(name:'misc-recursive-permissions',value:string):Promise<void>;
	// thunar_permissions_chooser_ask_recursive's dialog: response and the
	// "Do not ask me again" check
	askRecursive():Promise<{response:number;remember:boolean}>;
	// the "Correct folder permissions automatically?" question
	confirmFixPermissions():Promise<number>;
	// thunar_dialogs_show_job_ask
	jobAsk(question:string,choices:number):Promise<number>;
	// xfce_dialog_show_error (toplevel, error, primary)
	showError(primary:string,error:unknown):Promise<void>;
	changed():void;
}

interface RunningJob {cancelled:boolean;detached:boolean}

export class ThunarPermissionsChooser {
	private files:ThunarFile[]=[];
	private readonly signals=new Map<ThunarFile,number>();
	private job:RunningJob|null=null;
	private readonly host:PermissionsHost;
	readonly state:PermissionsState={
		userLabel:'Unknown',groupRows:[],groupActive:-1,
		access:[0,1,2].map(()=>({rows:[],active:-1})),
		programVisible:true,programActive:false,fixpermVisible:true,
		mutable:false,gridSensitive:true,progressVisible:false,progressFraction:0,
	};
	constructor(host:PermissionsHost){this.host=host}

	// thunar_permissions_chooser_set_files
	setFiles(files:readonly ThunarFile[]):void{
		for(const [file,id] of this.signals)file.disconnect(id);
		this.signals.clear();
		this.files=[...files];
		for(const file of this.files)this.signals.set(file,file.connect('changed',()=>this.fileChanged()));
		if(this.files.length)this.fileChanged();
	}
	// the "mutable" property
	private isMutable():boolean{
		return this.files.length>0&&this.files.every(file=>file.isChmodable(this.host.euid));
	}
	private hasDirectory():boolean{return this.files.some(file=>file.isDirectory())}
	private hasFixableDirectory():boolean{return this.files.some(file=>isFixableDirectory(file,this.host.euid))}

	// thunar_permissions_chooser_file_changed
	fileChanged():void{
		if(!this.files.length)return;
		const {db,euid}=this.host;
		let user:number|null=null,group:number|null=null,mode=0,nFiles=0,modes=[0,0,0];
		// thunar_file_get_user and _get_group: g_file_info_get_attribute_uint32
		// answers 0 for a missing attribute, NULL only without info
		const uidOf=(file:ThunarFile)=>{const info=file.getInfo();return info?info.uid??0:null};
		const gidOf=(file:ThunarFile)=>{const info=file.getInfo();return info?info.gid??0:null};
		for(const file of this.files){
			mode=file.getMode();
			const fileModes=accessModes(mode);
			if(nFiles===0){user=uidOf(file);group=gidOf(file);modes=fileModes}
			else{
				if(user!==null&&user!==uidOf(file))user=null;
				if(group!==null&&group!==gidOf(file))group=null;
				for(let n=0;n<3;n++)if(fileModes[n]!==modes[n])modes[n]=4;
			}
			nFiles++;
		}
		const file=this.files[0];
		let owner=user===null?null:thunarUser(db,user);
		if(owner!==null)this.state.userLabel=owner.realName!==null?owner.realName+' ('+owner.name+')':owner.name;
		else this.state.userLabel=nFiles>1?'Mixed file owners':'Unknown file owner';
		let groups:number[]=[];
		// check if we have superuser privileges
		if(euid===0)groups=allGroups(db);
		else{
			// get groups of the active user
			if(owner===null&&nFiles>1)owner=thunarUser(db,euid);
			if(owner!==null)groups=userGroups(db,owner,euid);
		}
		const store=groupStore(db,groups,group);
		this.state.groupRows=store.rows;this.state.groupActive=store.active;
		this.state.access=modes.map(value=>({rows:accessStoreRows(value),active:value}));
		// the program setting (only visible for regular files)
		this.state.programVisible=file.isRegular();
		this.state.programActive=(mode&0o111)!==0;
		// always display the warning even if we cannot fix it
		this.state.fixpermVisible=this.hasFixableDirectory();
		this.state.mutable=this.isMutable();
		this.host.changed();
	}

	// thunar_permissions_chooser_ask_recursive
	private async askRecursive():Promise<number>{
		const mode=this.host.getPreference('misc-recursive-permissions');
		if(mode==='THUNAR_RECURSIVE_PERMISSIONS_ASK'){
			const {response,remember}=await this.host.askRecursive();
			if(response===GTK_RESPONSE_YES&&remember)await this.host.setPreference('misc-recursive-permissions','THUNAR_RECURSIVE_PERMISSIONS_ALWAYS');
			else if(response===GTK_RESPONSE_NO&&remember)await this.host.setPreference('misc-recursive-permissions','THUNAR_RECURSIVE_PERMISSIONS_NEVER');
			return response;
		}
		return mode==='THUNAR_RECURSIVE_PERMISSIONS_ALWAYS'?GTK_RESPONSE_YES:GTK_RESPONSE_NO;
	}
	// the recursive question of change_group and change_mode; null when the
	// user cancelled, after the chooser was reset to the file state
	private async recursive():Promise<boolean|null>{
		if(!this.hasDirectory())return false;
		const response=await this.askRecursive();
		if(response===GTK_RESPONSE_YES)return true;
		if(response===GTK_RESPONSE_NO)return false;
		this.fileChanged();
		return null;
	}
	private paths():string[]{
		return this.files.map(file=>{if(file.path===null)throw new GioError('NOT_SUPPORTED','Operation not supported');return file.path});
	}
	// thunar_permissions_chooser_change_group
	private async changeGroup(gid:number):Promise<void>{
		if(!this.files.length)return;
		const recursive=await this.recursive();
		if(recursive===null)return;
		const paths=this.paths();
		this.launch(hooks=>changeGroupJob(this.host.fs,paths,gid,recursive,hooks),recursive);
	}
	// thunar_permissions_chooser_change_mode
	private async changeMode(dirMask:number,dirMode:number,fileMask:number,fileMode:number):Promise<boolean>{
		if(!this.files.length)return false;
		const recursive=await this.recursive();
		if(recursive===null)return false;
		const paths=this.paths();
		this.launch(hooks=>changeModeJob(this.host.fs,paths,dirMask,dirMode,fileMask,fileMode,recursive,hooks),recursive);
		return true;
	}
	// thunar_job_launch and thunar_permissions_chooser_job_start: a second job
	// started while one runs keeps running, but job_start refuses to connect
	// its signals (its questions answer cancel and its errors go unseen)
	private launch(run:(hooks:JobHooks)=>Promise<void>,recursive:boolean):void{
		const job:RunningJob={cancelled:false,detached:this.job!==null};
		const connected=()=>!job.detached&&this.job===job;
		const hooks:JobHooks={
			cancelled:()=>job.cancelled,
			cancel:()=>{job.cancelled=true},
			ask:async(message,choices)=>{
				if(!connected())return THUNAR_JOB_RESPONSE_CANCEL;
				// be sure to display the progress bar prior to opening the question dialog
				this.state.progressVisible=true;this.host.changed();
				const response=await this.host.jobAsk(message,choices);
				// thunar_dialogs_show_job_ask: a closed dialog is a cancel
				return response<=0?THUNAR_JOB_RESPONSE_CANCEL:response;
			},
			// don't connect percent for single file operations
			percent:recursive?value=>{if(!connected())return;this.state.progressFraction=value/100.0;this.state.progressVisible=true;this.host.changed()}:undefined,
		};
		if(!job.detached){
			this.job=job;
			this.state.progressFraction=0.0;
			// make the majority of widgets insensitive if doing recursively
			this.state.gridSensitive=!recursive;
			this.host.changed();
		}
		void (async()=>{
			try{await run(hooks)}
			catch(error){
				// a cancelled job finishes without its error
				if(connected()&&!(error instanceof GioError&&error.code==='CANCELLED')){
					// thunar_permissions_chooser_job_error
					this.state.progressVisible=true;this.host.changed();
					await this.host.showError('Error while changing file permissions',error);
				}
			}
			// thunar_permissions_chooser_job_finished: the job is done, so job_cancel
			if(connected())this.jobCancel();
		})();
	}
	// thunar_permissions_chooser_job_cancel
	jobCancel():void{
		const job=this.job;
		if(job===null)return;
		job.cancelled=true;
		this.job=null;
		this.state.progressVisible=false;
		this.state.gridSensitive=true;
		this.host.changed();
	}

	// thunar_permissions_chooser_access_changed: n as in chooser->access_combos
	async accessChanged(n:number,active:number):Promise<void>{
		if(n<0||n>2)return;
		this.state.access[n].active=active;
		const masks=accessChangeMasks(n,active,this.hasDirectory());
		if(masks===null)return;
		if(await this.changeMode(masks.dirMask,masks.dirMode,masks.fileMask,masks.fileMode)){
			// for better feedback remove the varying item
			const access=this.state.access[n];
			if(access.rows.length>4){access.rows=access.rows.slice(0,4);this.host.changed()}
		}
	}
	// thunar_permissions_chooser_group_changed: index into the group store
	async groupChanged(index:number):Promise<void>{
		if(!this.files.length)return;
		const row=this.state.groupRows[index];
		if(!row||row.name===null)return;
		this.state.groupActive=index;
		await this.changeGroup(row.gid);
	}
	// thunar_permissions_chooser_program_toggled
	async programToggled(active:boolean):Promise<void>{
		if(!this.files.length)return;
		this.state.programActive=active;
		// apply the new mode (only the executable bits for files)
		await this.changeMode(0o000,0o000,0o111,active?0o111:0o000);
	}
	// thunar_permissions_chooser_fixperm_clicked
	async fixpermClicked():Promise<void>{
		if(!this.files.length||!this.hasFixableDirectory())return;
		if(await this.host.confirmFixPermissions()!==GTK_RESPONSE_OK)return;
		for(const file of this.files){
			// skip files that are fine
			if(!isFixableDirectory(file,this.host.euid)||file.path===null)continue;
			const path=file.path,mode=fixedDirectoryMode(file.getMode());
			this.launch(hooks=>changeModeJob(this.host.fs,[path],0o511,mode,0o000,0o000,false,hooks),false);
		}
	}
	// thunar_permissions_chooser_finalize
	dispose():void{
		if(this.job){this.job.cancelled=true;this.job=null}
		this.setFiles([]);
	}
}
