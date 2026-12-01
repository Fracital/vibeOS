// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-encoding-dialog.c (the worker
// side: file reads, conversions and the dialog's MousepadFile), the
// encoding paths of mousepad_window_open_file (mousepad-window.c) and
// mousepad_dialogs_confirm_encoding (mousepad-dialogs.c).
// SPDX-License-Identifier: GPL-2.0-or-later
// The widgets are mousepad-encoding-dialog.view.ts on the page. Each
// gtk_dialog_run here is a message to the view and a promise of its
// response, which keeps every caller (a remote command line included)
// waiting as the nested main loop does upstream.
import type {CloneValue,ProgramMessage} from '../../vgtk/shell';
import {
	ERROR_CONVERTING_FAILED,ERROR_ENCODING_NOT_VALID,ERROR_FILE_STATUS_FAILED,ERROR_READING_FAILED,
	MOUSEPAD_LOCATION_REVERT,MOUSEPAD_MESSAGE_UNSUPPORTED_ENCODING,MousepadGFile,MousepadStringBuffer,
	g_file_load_contents,g_utf8_validate,mousepad_file_finalize,mousepad_file_get_encoding,mousepad_file_new,
	mousepad_file_open,mousepad_file_set_encoding,mousepad_file_set_location,
	type GError,type GErrorRef,type MousepadFile,type MousepadFileSettings,type MousepadFileSystem,type MousepadLoadedDocument,
} from './mousepad-file';
import {
	MOUSEPAD_ENCODING_LABEL_DEFAULT,MOUSEPAD_ENCODING_LABEL_HISTORY,MOUSEPAD_ENCODING_LABEL_SYSTEM,
	MOUSEPAD_ENCODING_NONE,MOUSEPAD_N_ENCODINGS,g_convert,mousepad_encoding_get_charset,
} from './mousepad-encoding';

// mousepad-dialogs.h
export const MOUSEPAD_RESPONSE_CANCEL=0;
export const MOUSEPAD_RESPONSE_OK=8;
export const MOUSEPAD_MESSAGE_IO_ERROR_OPEN='Failed to open the document';
// gtk/gtkdialog.h
export const GTK_RESPONSE_NONE=-1;
export const GTK_RESPONSE_DELETE_EVENT=-4;

// view to worker messages; they bypass the window's event queue as the
// nested main loop of gtk_dialog_run lets them
export const ENCODING_DIALOG_MESSAGES=['encoding-dialog-read','encoding-dialog-cancel-test','encoding-dialog-response'] as const;

// the transient parent: the toplevel the dialog is mounted on
export interface EncodingDialogSurface {send(type:string,payload?:CloneValue):void}

export interface EncodingDialogEnv {
	fs:MousepadFileSystem;
	settings:MousepadFileSettings;
	// mousepad_encoding_get_default and mousepad_encoding_get_system
	defaultEncoding():number;
	systemEncoding():number;
	// mousepad_history_recent_get_encoding; NONE when there is no history
	historyEncoding?(location:MousepadGFile):number;
}

// what the view replays once the encodings are tested, in the order the
// test idle function makes its widget calls
export interface EncodingDialogTested {
	request:number;
	// button labels and the encoding attached to each radio button
	defaultLabel:string;defaultEncoding:number;
	systemLabel?:string;systemEncoding?:number;
	historyLabel?:string;historyEncoding?:number;
	otherLabel?:string;
	// COLUMN_LABEL, COLUMN_ID rows of the store the combo box shows
	rows:[string,number][];
	wrapWidth:number;
	subtitle:string;
	// result < 2: the radio buttons and combo box were shown
	choose:boolean;
	show:{system:boolean;history:boolean;default:boolean};
	// which gtk_toggle_button call ends the test
	activate:'history'|'default-toggled'|'system'|'other';
}

interface Session {
	surface:EncodingDialogSurface;
	// the dialog's own document file (dialog->document->file)
	file:MousepadFile;
	cancelTesting:boolean;
	reads:Promise<void>;
	respond:(response:number)=>void;
	closed:boolean;
}

// mousepad-encoding-dialog.c, the dialog's worker half
export class MousepadEncodingDialogs{
	private serial=0;
	private readonly sessions=new Map<number,Session>();
	private readonly questions=new Map<number,(response:number)=>void>();
	private readonly questionSurfaces=new Map<number,EncodingDialogSurface>();
	constructor(private readonly env:EncodingDialogEnv){}

	// the view's replies; true when the message was one of them
	receive(message:ProgramMessage):boolean{
		if(!(ENCODING_DIALOG_MESSAGES as readonly string[]).includes(message.type))return false;
		const p=(message.payload??{}) as {request?:number;serial?:number;encoding?:number;response?:number};
		if(message.type==='encoding-dialog-response'){
			const question=this.questions.get(p.request!);
			if(question){this.questions.delete(p.request!);this.questionSurfaces.delete(p.request!);question(Number(p.response));return true;}
		}
		const session=this.sessions.get(p.request!);
		if(!session)return true;
		switch(message.type){
			// mousepad_encoding_dialog_cancel_encoding_test
			case 'encoding-dialog-cancel-test':session.cancelTesting=true;break;
			case 'encoding-dialog-read':{
				const encoding=Math.trunc(Number(p.encoding));
				if(!Number.isInteger(encoding)||encoding<0||encoding>=MOUSEPAD_N_ENCODINGS)break;
				// reads run in the order the toggles came, as the synchronous C does
				session.reads=session.reads.then(()=>this.readFile(p.request!,session,encoding,Number(p.serial))).catch(()=>{});
				break;
			}
			case 'encoding-dialog-response':
				// mousepad_encoding_dialog_response: cancel the testing asap
				session.cancelTesting=true;
				session.respond(Number(p.response));
				break;
		}
		return true;
	}

	// mousepad_encoding_dialog_read_file: the preview and the OK sensitivity
	private async readFile(request:number,session:Session,encoding:number,serial:number):Promise<void>{
		const error:GErrorRef={value:null};
		let result:number;

		// clear buffer
		const buffer=session.file.buffer as MousepadStringBuffer;
		const [start,end]=buffer.getBounds();
		buffer.delete(start,end);

		if(encoding){
			// set encoding
			mousepad_file_set_encoding(session.file,encoding);

			// try to open the file
			result=await mousepad_file_open(session.file,0,0,true,true,true,error);
		}
		// unsupported system charset
		else result=1;

		if(session.closed)return;
		// <b>%s.</b>: the message goes into the markup unescaped
		const message=result===0?null:error.value?'<b>'+error.value.message+'.</b>':'<b>'+MOUSEPAD_MESSAGE_UNSUPPORTED_ENCODING+'.</b>';
		session.surface.send('encoding-dialog-preview',{request,serial,text:buffer.text,ok:result===0,error:message});
	}

	// mousepad_encoding_dialog_set_radio
	private setRadio(name:string,encoding:number,contents:Uint8Array):{label:string;valid:boolean}{
		const charset=mousepad_encoding_get_charset(encoding);
		const written={value:0};
		const encoded=g_convert(contents,contents.length,'UTF-8',charset,null,written,null);
		if(encoded==null)return {label:name+' ('+charset+', failed)',valid:false};
		if(g_utf8_validate(encoded,0,written.value)!==written.value)return {label:name+' ('+charset+', partial)',valid:false};
		return {label:name+' ('+charset+')',valid:true};
	}

	// mousepad_encoding_dialog_test_encodings_idle
	private async testEncodings(request:number,session:Session,location:MousepadGFile,hasSystemRadio:boolean):Promise<void>{
		const error:GErrorRef={value:null};
		let historyEncoding=MOUSEPAD_ENCODING_NONE,systemValid=false,historyValid=false,result=0;

		// exit with a popup dialog in case of problem
		const loaded=await g_file_load_contents(this.env.fs,location,error);
		if(session.closed)return;
		if(!loaded){
			// show the warning, then cancel encoding test
			await this.showError(session.surface,error.value,MOUSEPAD_MESSAGE_IO_ERROR_OPEN);
			session.respond(MOUSEPAD_RESPONSE_CANCEL);
			return;
		}
		const contents=loaded.contents;

		// see if default, system and history encodings are valid and set their button labels
		const defaultValid=g_utf8_validate(contents,0,contents.length)===contents.length;
		const defaultEncoding=this.env.defaultEncoding();
		const defaultCharset=mousepad_encoding_get_charset(defaultEncoding);
		const tested:EncodingDialogTested={
			request,
			defaultLabel:defaultValid?MOUSEPAD_ENCODING_LABEL_DEFAULT+' ('+defaultCharset+')':MOUSEPAD_ENCODING_LABEL_DEFAULT+' ('+defaultCharset+', partial)',
			defaultEncoding,
			rows:[],wrapWidth:0,subtitle:'',choose:false,
			show:{system:false,history:false,default:false},
			activate:'default-toggled',
		};

		// set the system radio button
		const systemEncoding=this.env.systemEncoding();
		if(hasSystemRadio){
			const radio=this.setRadio(MOUSEPAD_ENCODING_LABEL_SYSTEM,systemEncoding,contents);
			tested.systemLabel=radio.label;tested.systemEncoding=systemEncoding;systemValid=radio.valid;
		}

		// set the history radio button
		historyEncoding=this.env.historyEncoding?.(location)??MOUSEPAD_ENCODING_NONE;
		const showHistory=historyEncoding!==MOUSEPAD_ENCODING_NONE&&historyEncoding!==defaultEncoding&&historyEncoding!==systemEncoding;
		if(showHistory){
			const radio=this.setRadio(MOUSEPAD_ENCODING_LABEL_HISTORY,historyEncoding,contents);
			tested.historyLabel=radio.label;tested.historyEncoding=historyEncoding;historyValid=radio.valid;
		}

		// test all other encodings; both stores share the insert position n
		const store:[string,number][]=[],fallback:[string,number][]=[];
		const insert=(list:[string,number][],position:number,row:[string,number])=>list.splice(Math.min(position,list.length),0,row);
		let n=0;
		for(let i=1;i<MOUSEPAD_N_ENCODINGS&&!session.cancelTesting;i++){
			// skip default, system and history encodings
			if(i===defaultEncoding||i===systemEncoding||i===historyEncoding)continue;

			// set progress bar fraction
			session.surface.send('encoding-dialog-progress',{request,fraction:(i+1.00)/MOUSEPAD_N_ENCODINGS});

			// try to convert the content
			const charset=mousepad_encoding_get_charset(i);
			const written={value:0};
			const encoded=g_convert(contents,contents.length,'UTF-8',charset,null,written,null);
			if(encoded!=null){
				// insert in the store
				if(g_utf8_validate(encoded,0,written.value)===written.value)insert(store,n++,[charset!,i]);
				else insert(fallback,n++,[charset!,i]);
			}

			// iterate the main loop to update the gui
			await new Promise<void>(resolve=>setTimeout(resolve,0));
			if(session.closed)return;
		}

		// check if we have something to propose to the user apart from the default encoding
		let rows=store;
		if(!store.length){
			// fall back to partially valid conversions if possible
			if(fallback.length){
				result=1-(defaultValid||systemValid||historyValid?1:0);
				rows=fallback;
				tested.otherLabel='Other (partial):';
			}
			else result=2*(1-(defaultValid||systemValid||historyValid?1:0));
		}
		tested.rows=rows;

		// show and activate radio buttons as needed
		if(result<2){
			tested.choose=true;
			tested.subtitle=result===0?'Other valid encodings were found, please choose below.':'Other partially valid encodings were found, please choose below.';
			tested.show={default:true,system:hasSystemRadio,history:showHistory};
			// spread the encoding list over several columns
			tested.wrapWidth=Math.floor(n/10)+(n%10!==0?1:0);
			// activate history encoding if possible, or the first valid encoding
			tested.activate=historyValid?'history':defaultValid?'default-toggled':systemValid?'system':'other';
		}else{
			tested.subtitle='No other valid encoding was found.';
			// the system and history charsets won't be recognized here, this is
			// just to inform the user that they are different from default
			tested.show={default:hasSystemRadio||showHistory,system:hasSystemRadio,history:showHistory};
			// activate the radio button (maybe hidden)
			tested.activate='default-toggled';
		}
		session.surface.send('encoding-dialog-tested',tested as unknown as CloneValue);
	}

	// mousepad_encoding_dialog: the response and, for OK, the encoding the
	// dialog's document was last read in
	async run(surface:EncodingDialogSurface,file:MousepadFile,valid:boolean):Promise<{response:number;encoding:number}>{
		const error:GErrorRef={value:null};
		let encoding=MOUSEPAD_ENCODING_NONE;

		// try first to read the file with the history or the default encoding if needed
		if(mousepad_file_get_encoding(file)===MOUSEPAD_ENCODING_NONE){
			if(file.location)encoding=this.env.historyEncoding?.(file.location)??MOUSEPAD_ENCODING_NONE;
			if(encoding===MOUSEPAD_ENCODING_NONE)encoding=this.env.defaultEncoding();

			mousepad_file_set_encoding(file,encoding);
			const result=await mousepad_file_open(file,0,0,true,true,false,error);

			// handle error
			if(result===ERROR_READING_FAILED||result===ERROR_FILE_STATUS_FAILED){
				await this.showError(surface,error.value,MOUSEPAD_MESSAGE_IO_ERROR_OPEN);
				return {response:MOUSEPAD_RESPONSE_CANCEL,encoding};
			}
			valid=result===0;
		}

		// dialog title
		const charset=mousepad_encoding_get_charset(mousepad_file_get_encoding(file));
		const title=valid?'The document is '+charset+' valid.':'The document is not '+charset+' valid.';

		// set the file location; the dialog's file has no monitor here
		const dialogFile=mousepad_file_new(new MousepadStringBuffer(),{fs:this.env.fs,settings:this.env.settings});
		const location=file.location??MousepadGFile.newForPath('/');
		await mousepad_file_set_location(dialogFile,location,MOUSEPAD_LOCATION_REVERT);

		const request=++this.serial;
		const hasSystemRadio=this.env.defaultEncoding()!==this.env.systemEncoding();
		let respond!:(response:number)=>void;
		const responded=new Promise<number>(resolve=>{respond=resolve;});
		const session:Session={surface,file:dialogFile,cancelTesting:false,reads:Promise.resolve(),respond,closed:false};
		this.sessions.set(request,session);
		try{
			surface.send('encoding-dialog',{request,title,system:hasSystemRadio});

			// queue idle function
			void this.testEncodings(request,session,location,hasSystemRadio).catch(()=>{if(!session.closed)respond(MOUSEPAD_RESPONSE_CANCEL);});

			// run the dialog, get the new encoding
			const response=await responded;
			session.closed=true;
			// a read the user toggled before answering still sets the encoding
			await session.reads;
			surface.send('encoding-dialog-close',{request});
			return {response,encoding:response===MOUSEPAD_RESPONSE_OK?mousepad_file_get_encoding(dialogFile):encoding};
		}finally{
			session.closed=true;
			this.sessions.delete(request);
			mousepad_file_finalize(dialogFile);
		}
	}

	// mousepad_dialogs_confirm_encoding: GTK_RESPONSE_YES keeps the chosen
	// encoding, anything else uses the one of the BOM
	confirmEncoding(surface:EncodingDialogSurface|undefined,charset:string,userCharset:string|null):Promise<number>{
		if(!surface)return Promise.resolve(GTK_RESPONSE_DELETE_EVENT);
		return this.question(surface,'encoding-confirm',{charset,userCharset:userCharset??'(null)'});
	}

	// mousepad_dialogs_show_error: "%s." and the error's "%s." below it
	async showError(surface:EncodingDialogSurface,error:GError|null,message:string):Promise<void>{
		await this.question(surface,'encoding-error',{text:message+'.',secondary:error?error.message+'.':null});
	}

	// a modal message dialog run to its response
	private question(surface:EncodingDialogSurface,type:string,payload:Record<string,CloneValue>):Promise<number>{
		const request=++this.serial;
		return new Promise<number>(resolve=>{
			this.questions.set(request,resolve);
			this.questionSurfaces.set(request,surface);
			surface.send(type,{request,...payload});
		});
	}

	// a window went away: its dialogs answer as if closed
	closeAll(surface:EncodingDialogSurface):void{
		for(const session of this.sessions.values())if(session.surface===surface)session.respond(GTK_RESPONSE_NONE);
		for(const [request,owner] of this.questionSurfaces)if(owner===surface){
			const question=this.questions.get(request);
			this.questions.delete(request);this.questionSurfaces.delete(request);
			question?.(GTK_RESPONSE_NONE);
		}
	}
}

// what mousepad_window_open_file needs from the window
export interface OpenFileRequest {path:string;encoding:number;userSetEncoding:boolean;mustExist:boolean}
export type OpenFileResult =
	| {kind:'opened';document:MousepadLoadedDocument}
	// the user cancelled an encoding dialog: no document, no error
	| {kind:'cancelled'}
	// mousepad_file_open's error code and GError
	| {kind:'failed';result:number;error:GError|null};

// mousepad_window_open_file from the encoding dialog to the end of the
// retry loop: the document's file is read here, the window adds it
export async function mousepadWindowOpenFile(dialogs:MousepadEncodingDialogs,env:EncodingDialogEnv,surface:EncodingDialogSurface,confirm:(charset:string,userCharset:string|null)=>Promise<number>,request:OpenFileRequest):Promise<OpenFileResult>{
	const buffer=new MousepadStringBuffer();
	const file=mousepad_file_new(buffer,{fs:env.fs,settings:env.settings,confirmEncoding:confirm});
	try{
		let encoding=request.encoding,userSetEncoding=request.userSetEncoding;

		// set the file location
		await mousepad_file_set_location(file,MousepadGFile.newForPath(request.path),MOUSEPAD_LOCATION_REVERT);

		// the user chose to open the file in the encoding dialog
		if(encoding===MOUSEPAD_ENCODING_NONE){
			const answer=await dialogs.run(surface,file,false);
			if(answer.response!==MOUSEPAD_RESPONSE_OK)return {kind:'cancelled'};
			encoding=answer.encoding;
			userSetEncoding=true;
		}
		// try to lookup the encoding from the recent history if not set by the user
		else if(!userSetEncoding&&file.location){
			const history=env.historyEncoding?.(file.location)??MOUSEPAD_ENCODING_NONE;
			if(history!==MOUSEPAD_ENCODING_NONE){
				encoding=history;
				userSetEncoding=true;
			}
		}

		for(;;){
			// set the file encoding
			mousepad_file_set_encoding(file,encoding);

			// read the content into the buffer
			const error:GErrorRef={value:null};
			const result=await mousepad_file_open(file,0,0,request.mustExist,false,userSetEncoding,error);
			if(result===0)return {kind:'opened',document:{
				text:buffer.text,modified:buffer.getModified(),
				format:{encoding:file.encoding,line_ending:file.line_ending,write_bom:file.write_bom},
				version:{etag:file.etag,exists:file.etag!==null||!buffer.getModified()},
				readOnly:file.readonly,
			}};
			if(result!==ERROR_CONVERTING_FAILED&&result!==ERROR_ENCODING_NOT_VALID)return {kind:'failed',result,error:error.value};

			// run the encoding dialog
			const answer=await dialogs.run(surface,file,false);
			if(answer.response!==MOUSEPAD_RESPONSE_OK)return {kind:'cancelled'};
			encoding=answer.encoding;
			userSetEncoding=true;
		}
	}finally{
		mousepad_file_finalize(file);
	}
}
