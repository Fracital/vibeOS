// Thunar 4.21.7 c5787ce8, thunar/thunar-renamer-progress.c (the logic; the
// GtkProgressBar is in thunar-renamer-dialog.view.ts).
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
// The inner GMainLoop with its low priority idle source is an async loop
// that yields to the event loop before each pair; gtk_dialog_run of the
// error dialog is the ask hook.
import type { AppMessageDialogSpec } from './thunar-dialogs.view';
import { renamerPairCompareAscending, renamerPairCompareDescending, renamerPairCopy, renamerPairListCopy, type ThunarRenamerPair } from './thunar-renamer-pair';

export const GTK_RESPONSE_REJECT=-2,GTK_RESPONSE_ACCEPT=-3,GTK_RESPONSE_CANCEL=-6;

export interface RenamerProgressFile {getDisplayName():string;getBasename():string}
export interface RenamerProgressHooks<F extends RenamerProgressFile> {
	// thunar_file_rename (file, name, NULL, FALSE, &error): rejects with the GError
	rename(file:F,name:string):Promise<void>;
	// thunar_file_compare_by_name (a, b, TRUE)
	compare(a:F,b:F):number;
	// gtk_progress_bar_set_text and _set_fraction
	progress(text:string,fraction:number):void;
	// gtk_dialog_run of the GtkMessageDialog: the response id
	ask(spec:AppMessageDialogSpec):Promise<number>;
	// the idle priority yield; tests may make it immediate
	idle?():Promise<void>;
}
interface MainLoop {quit:boolean}

// ThunarRenamerProgress
export class ThunarRenamerProgress<F extends RenamerProgressFile> {
	private pairsRenamedCurrentRun:ThunarRenamerPair<F>[]=[];
	private pairsRenamedAllRuns:ThunarRenamerPair<F>[]=[];
	private pairsFailedCurrentRun:ThunarRenamerPair<F>[]=[];
	private pairsPendingCurrentRun:ThunarRenamerPair<F>[]=[];
	private showDialogOnError=false;
	private pairsUndo=false;
	private cancelAllRemainingRuns=false;
	private nextIdleLoop:MainLoop|null=null;
	private readonly hooks:RenamerProgressHooks<F>;
	constructor(hooks:RenamerProgressHooks<F>){this.hooks=hooks}

	// thunar_renamer_progress_run_error_dialog
	private async runErrorDialog(pair:ThunarRenamerPair<F>,error:unknown,loop:MainLoop):Promise<void>{
		const display=pair.file.getDisplayName(),basename=pair.file.getBasename();
		const oldname=display!==basename?display+' ('+basename+')':display;
		let spec:AppMessageDialogSpec;
		const text='Failed to rename "'+oldname+'" to "'+pair.name+'".';
		// check if we should provide undo
		if(!this.pairsUndo&&this.pairsRenamedAllRuns.length){
			spec={title:'Error',messageType:'error',text,
				secondaryText:'You can either choose to skip this file and continue to rename the remaining files, or revert the previously renamed files to their previous names, or cancel the operation without reverting previous changes.',
				buttons:[['_Cancel',GTK_RESPONSE_CANCEL],['_Revert Changes',GTK_RESPONSE_REJECT],['_Skip This File',GTK_RESPONSE_ACCEPT]],defaultResponse:GTK_RESPONSE_ACCEPT};
		}else if(this.pairsPendingCurrentRun.length){
			spec={title:'Error',messageType:'error',text,secondaryText:'Do you want to skip this file and continue to rename the remaining files?',
				buttons:[['_Cancel',GTK_RESPONSE_CANCEL],['_Skip This File',GTK_RESPONSE_ACCEPT]],defaultResponse:GTK_RESPONSE_ACCEPT};
		}else{
			spec={title:'Error',messageType:'error',text,secondaryText:(error instanceof Error?error.message:String(error))+'.',buttons:[['_Close',GTK_RESPONSE_CANCEL]]};
		}
		const response=await this.hooks.ask(spec);
		if(response===GTK_RESPONSE_REJECT){
			// undo previous changes: the done pairs become the todo pairs
			this.pairsUndo=true;
			this.pairsPendingCurrentRun=this.pairsRenamedAllRuns;
			this.pairsRenamedAllRuns=[];
		}else if(response!==GTK_RESPONSE_ACCEPT){
			// canceled, just exit the main loop
			loop.quit=true;
		}
	}
	// thunar_renamer_progress_next_idle: TRUE keeps the idle source
	private async nextIdle(loop:MainLoop):Promise<boolean>{
		if(this.pairsPendingCurrentRun.length){
			const pair=this.pairsPendingCurrentRun.shift()!;
			const processed=this.pairsRenamedCurrentRun.length+this.pairsFailedCurrentRun.length+1;
			const total=processed+this.pairsPendingCurrentRun.length;
			this.hooks.progress(processed+'/'+total,Math.min(1,Math.max(0,processed/Math.max(total,1))));
			let failure:{error:unknown}|null=null;
			try{await this.hooks.rename(pair.file,pair.name)}catch(error){failure={error}}
			if(failure){
				this.pairsFailedCurrentRun.unshift(pair);
				if(this.showDialogOnError)await this.runErrorDialog(pair,failure.error,loop);
			}else{
				// remember the old file name (for undo)
				pair.name=pair.file.getBasename();
				this.pairsRenamedCurrentRun.unshift(pair);
				this.pairsRenamedAllRuns.unshift(renamerPairCopy(pair));
			}
		}
		// be sure to cancel the internal loop once we're done
		if(!this.pairsPendingCurrentRun.length)loop.quit=true;
		return this.pairsPendingCurrentRun.length>0;
	}
	// thunar_renamer_progress_cancel
	cancel():void{
		if(this.nextIdleLoop)this.nextIdleLoop.quit=true;
		this.cancelAllRemainingRuns=true;
	}
	// thunar_renamer_progress_running
	running():boolean{return this.nextIdleLoop!==null}
	// thunar_renamer_progress_run_helper: returns once the loop quits
	private async runHelper(pairs:readonly ThunarRenamerPair<F>[]):Promise<void>{
		if(this.nextIdleLoop)return;
		this.pairsRenamedCurrentRun=[];
		this.pairsFailedCurrentRun=[];
		this.pairsPendingCurrentRun=renamerPairListCopy(pairs);
		const loop:MainLoop={quit:false};
		this.nextIdleLoop=loop;
		const idle=this.hooks.idle??(()=>new Promise<void>(resolve=>setTimeout(resolve,0)));
		try{
			while(!loop.quit){
				await idle();
				if(loop.quit||!await this.nextIdle(loop))break;
			}
		}finally{
			this.nextIdleLoop=null;
			this.pairsRenamedCurrentRun=[];
			this.pairsPendingCurrentRun=[];
		}
	}
	// thunar_renamer_progress_run: a first run in the given order, then the
	// failed pairs sorted ascending, then descending with error dialogs, so a
	// new name that matches a file yet to be renamed resolves itself
	async run(pairs:readonly ThunarRenamerPair<F>[]):Promise<void>{
		if(this.nextIdleLoop)return;
		this.showDialogOnError=false;
		this.cancelAllRemainingRuns=false;
		this.pairsUndo=false;
		this.pairsRenamedAllRuns=[];
		await this.runHelper(pairs);
		if(!this.cancelAllRemainingRuns&&this.pairsFailedCurrentRun.length)
			await this.runHelper(renamerPairListCopy(this.pairsFailedCurrentRun).sort(renamerPairCompareAscending(this.hooks.compare)));
		if(!this.cancelAllRemainingRuns&&this.pairsFailedCurrentRun.length){
			this.showDialogOnError=true;
			await this.runHelper(renamerPairListCopy(this.pairsFailedCurrentRun).sort(renamerPairCompareDescending(this.hooks.compare)));
		}
		this.pairsFailedCurrentRun=[];
	}
}
