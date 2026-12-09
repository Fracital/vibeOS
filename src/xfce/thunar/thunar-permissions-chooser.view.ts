// Thunar 4.21.7 c5787ce8, thunar/thunar-permissions-chooser.c (widgets):
// thunar_permissions_chooser_init and the parts of file_changed, job_start,
// job_percent and job_cancel that touch widgets. GPL-2.0-or-later; see
// THUNAR.LICENSE. The stores and states come from the worker
// (thunar-permissions-chooser.ts); user changes go back as events.
import { GtkBox } from '../../vgtk/widgets/box';
import { GtkButton } from '../../vgtk/widgets/button';
import { GtkCheckButton } from '../../vgtk/widgets/checkButton';
import { GtkComboBox } from '../../vgtk/widgets/comboBox';
import { GtkGrid } from '../../vgtk/widgets/grid';
import { GtkImage } from '../../vgtk/widgets/image';
import { GtkLabel } from '../../vgtk/widgets/label';
import { GtkProgressBar } from '../../vgtk/widgets/progressBar';
import { GtkListStore } from '../../vgtk/widgets/treeStore';
import { PangoAttrList, pangoAttrWeightNew, PANGO_WEIGHT_BOLD } from '../../vgtk/widgets/pangoAttributes';
import type { GtkWidget } from '../../vgtk/widgets/widget';
import { labelSetA11yRelation } from './thunar-gtk-extensions.view';
import type { PermissionsState } from './thunar-permissions-chooser';

// thunar_pango_attr_list_bold
export function attrListBold():PangoAttrList{
	const list=new PangoAttrList();
	list.insert(pangoAttrWeightNew(PANGO_WEIGHT_BOLD));
	return list;
}
// g_markup_escape_text
export const markupEscape=(text:string)=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/'/g,'&#39;').replace(/"/g,'&quot;');
// thunar_pango_attr_list_small_italic (PANGO_SCALE_SMALL and italic): vgtk
// labels have no scale attribute, so the same span goes through markup
export function smallItalicLabel(text:string,properties:Record<string,unknown>={}):GtkLabel{
	const label=new GtkLabel({xalign:0,...properties});
	label.setMarkup('<span size="small" style="italic">'+markupEscape(text)+'</span>');
	return label;
}
const boldLabel=(text:string,mnemonic=false)=>{
	const label=new GtkLabel({label:text,xalign:1,'use-underline':mnemonic,visible:true});
	label.setAttributes(attrListBold());
	return label;
};

export type PermissionsEvent=
	|{type:'access';n:number;active:number}
	|{type:'group';index:number}
	|{type:'program';active:boolean}
	|{type:'fixperm'}
	|{type:'job-cancel'};

// ThunarPermissionsChooser (a vertical GtkBox)
export class ThunarPermissionsChooserView {
	readonly root:GtkBox;
	private readonly grid:GtkGrid;
	private readonly userLabel:GtkLabel;
	private readonly groupCombo:GtkComboBox;
	private readonly accessCombos:GtkComboBox[]=[];
	private readonly programButton:GtkCheckButton;
	private readonly programLabel:GtkLabel;
	private readonly programHbox:GtkBox;
	private readonly fixpermLabel:GtkLabel;
	private readonly fixpermHbox:GtkBox;
	private readonly fixpermButton:GtkButton;
	private readonly fixpermButtonHbox:GtkBox;
	private readonly jobHbox:GtkBox;
	private readonly jobProgress:GtkProgressBar;
	private applying=false;
	private groupRows:string='';
	private readonly accessRows=['','',''];
	constructor(iconUrl:(name:string)=>string,emit:(event:PermissionsEvent)=>void){
		// setup the chooser
		this.root=new GtkBox({orientation:'vertical','border-width':12,visible:true});
		Object.assign(this.root.element.style,{minWidth:'0',minHeight:'0',maxWidth:'100%',overflowY:'auto',boxSizing:'border-box'});
		let row=0;
		this.grid=new GtkGrid({'column-spacing':12,'row-spacing':6,visible:true});
		Object.assign(this.grid.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',width:'100%',minWidth:'0',maxWidth:'100%',boxSizing:'border-box'});
		this.root.packStart(this.grid,true,true,0);
		let label=boldLabel('Owner:');
		this.grid.attach(label,0,row,1,1);
		let hbox=new GtkBox({orientation:'horizontal',spacing:6,hexpand:true,visible:true});
		Object.assign(hbox.element.style,{minWidth:'0',maxWidth:'100%'});
		this.grid.attach(hbox,1,row,1,1);
		this.userLabel=new GtkLabel({label:'Unknown',xalign:0,visible:true});
		Object.assign(this.userLabel.element.style,{minWidth:'0',maxWidth:'100%'});
		hbox.packStart(this.userLabel,true,true,0);
		labelSetA11yRelation(label,this.userLabel);
		row+=1;
		const accessCombo=(text:string,n:number)=>{
			const mnemonic=boldLabel(text,true);
			this.grid.attach(mnemonic,0,row,1,1);
			const combo=new GtkComboBox({'text-column':0,hexpand:true,visible:true});
			Object.assign(combo.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
			mnemonic.setMnemonicWidget(combo);
			combo.connect('changed',()=>{if(!this.applying)emit({type:'access',n,active:combo.getActive()})});
			this.grid.attach(combo,1,row,1,1);
			labelSetA11yRelation(mnemonic,combo);
			this.accessCombos[n]=combo;
			row+=1;
		};
		const separator=()=>{
			this.grid.attach(new GtkBox({orientation:'vertical',spacing:0,'margin-start':4,'margin-end':4,'margin-top':4,'margin-bottom':4,visible:true}),0,row,2,1);
			row+=1;
		};
		accessCombo('_Access:',2);
		separator();
		label=boldLabel('Gro_up:',true);
		this.grid.attach(label,0,row,1,1);
		this.groupCombo=new GtkComboBox({'text-column':0,hexpand:true,visible:true});
		Object.assign(this.groupCombo.element.style,{minWidth:'0',maxWidth:'100%',width:'100%',boxSizing:'border-box'});
		label.setMnemonicWidget(this.groupCombo);
		// thunar_permissions_chooser_row_separator: rows without a name
		this.groupCombo.setRowSeparatorFunc((model,iter)=>model.get(iter,0)==null);
		this.groupCombo.connect('changed',()=>{if(!this.applying)emit({type:'group',index:this.groupCombo.getActive()})});
		this.grid.attach(this.groupCombo,1,row,1,1);
		labelSetA11yRelation(label,this.groupCombo);
		row+=1;
		accessCombo('Acc_ess:',1);
		separator();
		this.grid.attach(boldLabel('Others'),0,row,1,1);
		row+=1;
		accessCombo('Acce_ss:',0);
		separator();
		this.programLabel=boldLabel('Program:');
		this.programLabel.setProperty('no-show-all',true);this.programLabel.setVisible(false);
		this.grid.attach(this.programLabel,0,row,1,1);
		this.programButton=new GtkCheckButton({label:'Allow this file to _run as a program','use-underline':true,'no-show-all':true,visible:false});
		this.programButton.connect('toggled',()=>{if(!this.applying)emit({type:'program',active:this.programButton.getActive()})});
		this.grid.attach(this.programButton,1,row,1,1);
		labelSetA11yRelation(this.programLabel,this.programButton);
		row+=1;
		const warning=()=>new GtkImage({src:iconUrl('dialog-warning'),'icon-name':'dialog-warning','pixel-size':24,visible:true});
		this.programHbox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true,visible:false});
		Object.assign(this.programHbox.element.style,{minWidth:'0',maxWidth:'100%'});
		this.grid.attach(this.programHbox,1,row,1,1);
		this.programHbox.packStart(warning(),false,false,0);
		this.programHbox.packStart(smallItalicLabel('Allowing untrusted programs to run presents a security risk to your system.',{wrap:true,visible:true}),true,true,0);
		this.fixpermHbox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true,visible:false});
		Object.assign(this.fixpermHbox.element.style,{minWidth:'0',maxWidth:'100%'});
		this.grid.attach(this.fixpermHbox,1,row,1,1);
		this.fixpermHbox.packStart(warning(),false,false,0);
		this.fixpermLabel=smallItalicLabel('The folder permissions are inconsistent, you may not be able to work with files in this folder.',{wrap:true,'no-show-all':true,visible:false});
		this.fixpermHbox.packStart(this.fixpermLabel,true,true,0);
		row+=1;
		this.fixpermButtonHbox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true,visible:false});
		Object.assign(this.fixpermButtonHbox.element.style,{minWidth:'0',maxWidth:'100%'});
		this.grid.attach(this.fixpermButtonHbox,1,row,1,1);
		this.fixpermButton=new GtkButton({label:'Correct _folder permissions...','use-underline':true,'tooltip-text':'Click here to automatically fix the folder permissions.','no-show-all':true,visible:false});
		this.fixpermButton.connect('clicked',()=>emit({type:'fixperm'}));
		this.fixpermButtonHbox.packEnd(this.fixpermButton,false,false,0);
		// the job control stuff
		this.jobHbox=new GtkBox({orientation:'horizontal',spacing:6,'no-show-all':true,visible:false});
		this.root.packStart(this.jobHbox,false,false,0);
		this.jobProgress=new GtkProgressBar({text:'Please wait...','no-show-all':true,visible:false});
		this.jobHbox.packStart(this.jobProgress,true,true,0);
		const cancel=new GtkButton({'tooltip-text':'Stop applying permissions recursively.',visible:true});
		cancel.connect('clicked',()=>emit({type:'job-cancel'}));
		this.jobHbox.packStart(cancel,false,false,0);
		this.jobHbox.setVisible(false);
	}
	// a new GtkListStore and active row only where the rows changed, with
	// the "changed" handler blocked as file_changed does
	private applyCombo(combo:GtkComboBox,rows:readonly (string|null)[],active:number,key:string,current:string):string{
		if(key!==current){
			const store=new GtkListStore(['gchararray']);
			for(const name of rows)store.append([name]);
			combo.setModel(store);
			combo.setActive(active);
		}else if(combo.getActive()!==active)combo.setActive(active);
		return key;
	}
	apply(state:PermissionsState):void{
		this.applying=true;
		try{
			this.userLabel.setText(state.userLabel);
			const groups=state.groupRows.map(row=>row.name);
			this.groupRows=this.applyCombo(this.groupCombo,groups,state.groupActive,JSON.stringify(groups),this.groupRows);
			state.access.forEach((access,n)=>{this.accessRows[n]=this.applyCombo(this.accessCombos[n],access.rows,access.active,JSON.stringify(access.rows),this.accessRows[n])});
			// the program button, its label and warning follow its visibility
			for(const widget of [this.programButton,this.programLabel,this.programHbox] as GtkWidget[])widget.setVisible(state.programVisible);
			if(this.programButton.getActive()!==state.programActive)this.programButton.setProperty('active',state.programActive);
			for(const widget of [this.fixpermLabel,this.fixpermHbox,this.fixpermButton,this.fixpermButtonHbox] as GtkWidget[])widget.setVisible(state.fixpermVisible);
			// "mutable" binds the sensitivity of the controls and warnings
			for(const widget of [...this.accessCombos,this.groupCombo,this.programButton,this.programHbox,this.fixpermHbox] as GtkWidget[])widget.setSensitive(state.mutable);
			this.grid.setSensitive(state.gridSensitive);
			this.jobProgress.setProperty('fraction',state.progressFraction);
			this.jobProgress.setVisible(state.progressVisible);this.jobHbox.setVisible(state.progressVisible);
		}finally{this.applying=false}
	}
}
