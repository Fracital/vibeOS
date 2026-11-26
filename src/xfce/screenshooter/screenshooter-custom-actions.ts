// xfce4-screenshooter 1.11.1, lib/screenshooter-custom-actions.c.
// Copyright (c) 2022 Yogesh Kaushik. GPL-2.0-or-later.
export interface CustomAction {name:string; command:string}
export interface ActionChannel {
	getProperty<T>(path:string,fallback:T):Promise<T|undefined>;
	setProperty(path:string,value:string|number|boolean,signature?:string):Promise<void>;
	resetProperty(path:string,recursive:boolean):Promise<void>;
}
export function screenshooterParseEnvp(command:string,environment:Readonly<Record<string,string>>):{command:string;env:Record<string,string>} {
	const env={...environment};
	let offset=0;
	for (const token of command.split(' ')) {
		const index=token.lastIndexOf('=');
		if(index<0) break;
		offset+=token.length;
		const name=token.slice(0,index);
		// g_environ_setenv rejects names containing '=' or an empty name.
		if(name&&!name.includes('=')) Object.defineProperty(env,name,{value:token.slice(index+1),writable:true,enumerable:true,configurable:true});
	}
	// Preserve the upstream offset calculation, including its multi-assignment quirk.
	return {command:offset>0?command.slice(offset+1):command,env};
}
export async function screenshooterCustomActionSave(actions:readonly CustomAction[],channel:ActionChannel):Promise<void> {
	const maxId=await channel.getProperty('/actions/actions',0)??0;
	let id=0;
	for(const action of actions){
		await channel.setProperty('/actions/action-'+id+'/name',action.name,'s');
		await channel.setProperty('/actions/action-'+id+'/command',action.command,'s');
		id++;
	}
	for(let i=id;i<maxId;i++) await channel.resetProperty('/actions/action-'+i,true);
	await channel.setProperty('/actions/actions',id,'i');
}
export async function screenshooterCustomActionLoad(channel:ActionChannel,scriptsDir='/usr/libexec/xfce4/screenshooter/scripts'):Promise<CustomAction[]> {
	const maxId=await channel.getProperty('/actions/actions',0)??0;
	const actions:CustomAction[]=[];
	for(let id=0;id<maxId;id++){
		const name=await channel.getProperty('/actions/action-'+id+'/name','')??'';
		const command=await channel.getProperty('/actions/action-'+id+'/command','')??'';
		actions.push({name,command});
	}
	if(!await channel.getProperty('/imgur-custom-action-added',false)){
		await channel.setProperty('/imgur-custom-action-added',true,'b');
		actions.push({name:'Host on Imgur\u2122',command:scriptsDir+'/imgur-upload.sh %f %imgur_client_id'});
		await screenshooterCustomActionSave(actions,channel);
	}
	return actions;
}
export interface CustomActionServices {
	env:Readonly<Record<string,string>>;
	homeForUser(user:string):Promise<string|undefined>;
	home:string;
	spawn(argv:string[],env:Record<string,string>):Promise<void>;
	warning(title:string,detail:string):Promise<void>;
	error(title:string,error:unknown):Promise<void>;
}
export const shellQuote=(text:string):string=>"'"+text.replace(/'/g,"'\\''")+"'";
export async function expandVariables(command:string,services:Pick<CustomActionServices,'env'|'home'|'homeForUser'>):Promise<string>{
	let result='';
	for(let i=0;i<command.length;){
		const c=command[i];
		if(c==='~'&&(i===0||/[\s='"]/.test(command[i-1]))){
			const slash=command.indexOf('/',i+1);
			const end=slash<0?command.length:slash;
			const name=command.slice(i+1,end);
			result+=name?(await services.homeForUser(name)??'~'+name):services.home;
			i=end;continue;
		}
		if(c==='$'){
			const name=/^[a-zA-Z0-9_]+/.exec(command.slice(i+1))?.[0];
			if(name){result+=Object.hasOwn(services.env,name)?services.env[name]:'';i+=name.length+1;continue;}
		}
		result+=c;i++;
	}
	return result;
}
// GLib g_shell_parse_argv tokenization: no shell expansion or execution.
export function shellParseArgv(command:string):string[]|null{
	const args:string[]=[];
	let word='',started=false,quote='';
	for(let i=0;i<command.length;i++){
		const c=command[i];
		if(quote==="'"){
			if(c==="'")quote='';else word+=c;
			continue;
		}
		if(c==='\\'){
			const next=command[++i];
			if(next===undefined)return null;
			if(quote==='"'&&!['"','\\','$','`','\n'].includes(next))word+='\\';
			if(next!=='\n'){word+=next;started=true;}
			continue;
		}
		if(quote==='"'){if(c==='"')quote='';else word+=c;continue;}
		if(c==="'"||c==='"'){quote=c;started=true;continue;}
		if(c==='#'&&!started){while(i+1<command.length&&command[i+1]!=='\n')i++;continue;}
		if(/[ \t\n]/.test(c)){
			if(started)args.push(word);
			word='';started=false;continue;
		}
		word+=c;started=true;
	}
	if(quote)return null;
	if(started)args.push(word);
	return args.length?args:null;
}
export async function screenshooterCustomActionExecute(saveLocation:string,name:string,command:string,services:CustomActionServices):Promise<void>{
	if(name==='none'||command==='none'||name===''||command===''){
		await services.warning('Unable to execute the custom action','Invalid custom action selected');return;
	}
	const formatted=command.split('%f').join(shellQuote(saveLocation)).split('%imgur_client_id').join('66ab680b597e293');
	const expanded=await expandVariables(formatted,services);
	const parsed=screenshooterParseEnvp(expanded,services.env);
	const argv=shellParseArgv(parsed.command);
	if(argv)try{await services.spawn(argv,parsed.env);}catch(error){await services.error('Failed to run the custom action '+name,error);}
}
