// GTK gtk/gtkcolorbutton.c: boxed color, use-alpha and dialog response semantics.
// Dialog presentation is delegated to the owning view, like GtkFontButton.
import { GtkButton } from './button';
import { GtkWidget, type WidgetProperties } from './widget';
import { GtkWindow } from './window';
import { GtkColorChooserDialog } from './colorChooser';

export interface GdkRGBA { red:number; green:number; blue:number; alpha:number }
function copyColor(color:GdkRGBA):GdkRGBA {
	const {red,green,blue,alpha}=color;
	if (![red,green,blue,alpha].every(v=>Number.isFinite(v)&&v>=0&&v<=1)) throw RangeError('RGBA outside [0,1]');
	return {red,green,blue,alpha};
}
export class GtkColorButton extends GtkButton {
	private readonly swatch:GtkWidget;
	private csDialog?:GtkColorChooserDialog;
	constructor(properties:WidgetProperties={}) {
		super({title:'Pick a Color','use-alpha':false,'show-editor':false,...properties,
			rgba:copyColor((properties.rgba as GdkRGBA|undefined)??{red:0,green:0,blue:0,alpha:1})});
		this.element.classList.add('color','g-colorbutton');
		this.swatch=new GtkWidget({visible:true},'colorswatch');
		Object.assign(this.swatch.element.style,{
			display:'inline-block',
			minWidth:'40px',
			minHeight:'16px',
			width:'40px',
			height:'16px',
			borderRadius:'2px',
			border:'1px solid rgba(0,0,0,0.28)',
			boxSizing:'border-box',
			verticalAlign:'middle',
		});
		this.add(this.swatch);
		this.connect('clicked',()=>this.emit('choose-color',this.getRgba(),this.getUseAlpha()));
		this.paint();
	}
	private paint():void {
		if (!this.swatch) return;
		const {red,green,blue,alpha}=this.getRgba();
		this.swatch.element.style.backgroundColor='rgba('+[red*255,green*255,blue*255,this.getUseAlpha()?alpha:1].join(',')+')';
	}
	override setProperty(name:string,value:unknown):void {
		super.setProperty(name,name==='rgba'?copyColor(value as GdkRGBA):value);
	}
	protected override propertyChanged(name:string,value:unknown):void {
		super.propertyChanged(name,value);
		if(name==='rgba'||name==='use-alpha') this.paint();
		// gtk_color_button_set_title retitles an open dialog
		if(name==='title') this.csDialog?.setProperty('title',value);
	}
	getRgba():GdkRGBA { return copyColor(this.getProperty('rgba')); }
	setRgba(color:GdkRGBA):void { this.setProperty('rgba',color); }
	getUseAlpha():boolean { return this.getProperty('use-alpha'); }
	setUseAlpha(value:boolean):void { this.setProperty('use-alpha',value); }
	chooseRgba(color:GdkRGBA):void {
		this.freezeNotify();
		try { this.setRgba(color); this.emit('color-set'); }
		finally { this.thawNotify(); }
	}
	// gtk_color_button_clicked: ensure_dialog, then show-editor, use-alpha and
	// rgba, then gtk_window_present. Opt-in: a "choose-color" handler calls
	// it with the view's transient host, which mounts a new dialog.
	openDialog(present:(dialog:GtkColorChooserDialog)=>void):GtkColorChooserDialog {
		const existing=this.csDialog;
		const dialog=this.ensureDialog();
		dialog.setShowEditor(this.getProperty<boolean>('show-editor'));
		dialog.setUseAlpha(this.getUseAlpha());
		dialog.setRgba(this.getRgba());
		if(existing)dialog.present();
		else present(dialog);
		return dialog;
	}
	// ensure_dialog. The view mounts the dialog as a WM child frame, so the
	// hide of dialog_response would leave an empty frame: the dialog is
	// destroyed instead (dialog_destroy clears cs_dialog) and the next click
	// builds one. Custom and selected colors live in the chooser's settings
	// store and show-editor is reset on unmap, so nothing else is lost.
	private ensureDialog():GtkColorChooserDialog {
		if(this.csDialog)return this.csDialog;
		const dialog=new GtkColorChooserDialog({title:this.getProperty<string>('title'),visible:true});
		let parent=this.parent;
		while(parent?.parent)parent=parent.parent;
		if(parent instanceof GtkWindow)dialog.setProperty('modal',Boolean(parent.getProperty('modal')));
		dialog.connect('response',(_sender,response:number)=>{
			// dialog_response; dialog_delete_event answers GTK_RESPONSE_CANCEL
			if(response===-5){
				const rgba=dialog.getRgba();
				dialog.destroy();
				this.chooseRgba(rgba);
			}else if(response===-6||response===-4)dialog.destroy();
		});
		dialog.connect('destroy',()=>{if(this.csDialog===dialog)this.csDialog=undefined;});
		this.csDialog=dialog;
		return dialog;
	}
	override dispose():void { this.csDialog?.destroy(); super.dispose(); }
}
