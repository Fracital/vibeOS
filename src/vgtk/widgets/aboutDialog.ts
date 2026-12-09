// GTK gtk/gtkaboutdialog.c and gtk/ui/gtkaboutdialog.ui, b28d16586dcb.
// The icon theme lives in the worker: logo-icon-name keeps GTK's storage
// type and logo-icon-url carries the worker's 128 px lookup result, as
// GtkImage's icon-name and src do. gtk_show_uri_on_window and transient
// mapping are supplied by the host. GTK_LICENSE_* types, credit sections
// and visited-link colors are not ported.
import {GtkBox} from './box';
import {GtkGrid} from './grid';
import {GtkImage} from './image';
import {GtkLabel} from './label';
import {GtkStack} from './stack';
import {GtkStackSwitcher} from './extra';
import {GtkScrolledWindow,GtkViewport} from './scrolledWindow';
import {GtkSettings} from './misc';
import {GtkTextBuffer,type GtkTextTag} from './textBuffer';
import {GtkTextView} from './textView';
import {GtkToggleButton} from './toggleButton';
import {GtkDialog,GtkMessageDialog,type GtkWindow} from './window';
import type {GtkWidget,WidgetProperties} from './widget';

export const gtkResponseDeleteEvent=-4;
// gtk_about_dialog_set_logo_icon_name picks 128 whenever the theme has a
// scalable or >= 128 px size, which every shipped Xfce application icon has.
export const aboutLogoPixelSize=128;

export interface AboutDialogProperties extends WidgetProperties {
	'program-name'?:string|null;
	version?:string|null;
	copyright?:string|null;
	comments?:string|null;
	license?:string|null;
	'wrap-license'?:boolean;
	website?:string|null;
	'website-label'?:string|null;
	authors?:readonly string[]|null;
	documenters?:readonly string[]|null;
	artists?:readonly string[]|null;
	'translator-credits'?:string|null;
	'logo-icon-name'?:string|null;
	'logo-icon-url'?:string|null;
}
export interface AboutDialogHost {
	// Maps the dialog as a transient window (ViewContext.mountTransient) and
	// returns the unmap function. The WM keeps a frame until it is unmapped.
	mount?(dialog:GtkDialog):(()=>void)|void;
	// The class default of activate-link (gtk_show_uri_on_window), for
	// example a worker request that runs xfce-open. A rejection shows GTK's
	// "Could not show link" message dialog.
	showUri?(uri:string):void|Promise<void>;
}

const stringProperties=new Set(['program-name','version','copyright','comments','license','website','website-label','translator-credits','logo-icon-name','logo-icon-url']);
const listProperties=new Set(['authors','documenters','artists']);
const aboutDefaults:AboutDialogProperties={
	'program-name':'',version:null,copyright:null,comments:null,license:null,'wrap-license':false,
	website:null,'website-label':null,authors:null,documenters:null,artists:null,
	'translator-credits':null,'logo-icon-name':null,'logo-icon-url':null,
};
const textNode=3;

const aboutDialogCss=`
.g-aboutdialog {
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #f5f6f7));
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #5c616c));
	font-family: var(--vgtk-font-family, sans-serif);
	font-size: 13px;
	box-sizing: border-box;
	min-width: 380px;
	max-width: 480px;
}
.g-aboutdialog .g-aboutdialog-body {
	width: 100% !important;
	box-sizing: border-box !important;
	padding: 20px 24px 12px !important;
	gap: 8px !important;
	align-items: center !important;
	text-align: center !important;
}
.g-aboutdialog .icon-dropshadow:not([hidden]) {
	width: 128px !important;
	height: 128px !important;
	align-self: center !important;
	margin: 4px auto 6px !important;
	display: flex !important;
	align-items: center !important;
	justify-content: center !important;
}
.g-aboutdialog .icon-dropshadow img:not([hidden]),
.g-aboutdialog img.icon-dropshadow:not([hidden]) {
	width: 128px !important;
	height: 128px !important;
	object-fit: contain !important;
	margin: 0 auto !important;
	display: block !important;
}
.g-aboutdialog .g-aboutdialog-name {
	font-size: 15px;
	font-weight: 700;
	line-height: 1.3;
	text-align: center;
	align-self: center !important;
}
.g-aboutdialog .g-aboutdialog-main {
	align-items: center !important;
	text-align: center !important;
	gap: 8px !important;
	padding: 2px 0 4px !important;
	width: 100% !important;
}
.g-aboutdialog .g-aboutdialog-version {
	font-size: 12px;
	opacity: 0.85;
	text-align: center;
}
.g-aboutdialog .g-aboutdialog-comments {
	font-size: 12px;
	line-height: 1.45;
	text-align: center;
	max-width: 360px;
}
.g-aboutdialog .g-aboutdialog-copyright {
	font-size: 12px;
	opacity: 0.78;
	line-height: 1.4;
	text-align: center;
	max-width: 360px;
}
.g-aboutdialog .g-aboutdialog-website {
	font-size: 12px;
	text-align: center;
}
.g-aboutdialog a {
	color: var(--vgtk-color-link_color, #5294e2);
	text-decoration: underline;
	cursor: pointer;
}
.g-aboutdialog a:hover {
	opacity: 0.85;
}
.g-aboutdialog .g-stack {
	width: 100%;
	min-width: 0 !important;
	min-height: 120px;
	box-sizing: border-box;
}
.g-aboutdialog .g-scrolledwindow {
	width: 100%;
	box-sizing: border-box;
	border: 1px solid var(--vgtk-color-borders, rgba(0, 0, 0, 0.16));
	border-radius: 2px;
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #ffffff));
	color: var(--vgtk-color-theme_text_color, var(--gtk-text, inherit));
	max-height: 200px;
	overflow-x: hidden;
	overflow-y: auto;
	text-align: left;
}
.g-aboutdialog .g-text {
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #ffffff));
	color: var(--vgtk-color-theme_text_color, var(--gtk-text, inherit));
	padding: 8px 10px;
	line-height: 1.45;
}
.g-aboutdialog .g-grid {
	padding: 8px 12px;
	gap: 4px 12px;
}
.vgtk-theme .g-aboutdialog[data-vgtk] .dialog-action-area:not([hidden]),
.g-aboutdialog .dialog-action-area:not([hidden]) {
	display: flex !important;
	align-items: center !important;
	gap: 6px !important;
	padding: 8px 16px 12px 16px !important;
	border-top: none !important;
	width: 100% !important;
	box-sizing: border-box !important;
}
.vgtk-theme .g-aboutdialog[data-vgtk] .dialog-action-area button,
.g-aboutdialog .dialog-action-area button {
	min-height: 28px !important;
	min-width: 72px !important;
	padding: 4px 14px !important;
	margin-top: 0 !important;
	margin-bottom: 0 !important;
	box-sizing: border-box !important;
	flex: 0 0 auto !important;
}
`;

function ensureAboutDialogStyle(doc:Document|null):void{
	const head=doc?.head;
	if(!head||typeof head.querySelector!=='function')return;
	if(head.querySelector('style[data-vgtk-about-dialog]'))return;
	const style=doc.createElement('style');
	style.setAttribute('data-vgtk-about-dialog','');
	style.textContent=aboutDialogCss;
	head.append(style);
}

// GTK copies strings and string vectors (g_strdup, g_strdupv), so a later
// change to the caller's array does not reach the dialog.
function normalize(name:string,value:unknown):unknown{
	if(stringProperties.has(name))return value==null?null:String(value);
	if(listProperties.has(name))return value==null?null:Object.freeze(Array.from(value as Iterable<unknown>,String));
	if(name==='wrap-license')return Boolean(value);
	return value;
}
function escapeMarkup(text:string):string{
	const entities:Record<string,string>={'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'};
	return text.replace(/[&<>'"]/g,c=>entities[c]);
}
// g_uri_escape_string(link, NULL, FALSE) keeps only RFC 3986 unreserved
// characters, so the mailto address is percent-encoded ('@' as %40).
function escapeUri(text:string):string{
	return Array.from(new TextEncoder().encode(text),b=>{
		const c=String.fromCharCode(b);
		return /[A-Za-z0-9\-._~]/.test(c)?c:'%'+b.toString(16).toUpperCase().padStart(2,'0');
	}).join('');
}
function firstUrl(text:string,from:number):number{
	const http=text.indexOf('http://',from),https=text.indexOf('https://',from);
	if(http<0)return https;
	return https>=0&&https<http?https:http;
}
function firstOf(text:string,from:number,chars:string):number{
	for(let i=from;i<text.length;i++)if(chars.includes(text[i]))return i;
	return -1;
}
// The untranslated gettext msgid means no translator credits.
export function translatorCreditsShown(credits:string|null|undefined):credits is string{
	return credits!=null&&credits!=='translator_credits'&&credits!=='translator-credits';
}

/** add_credits_section's per-person markup: "Name <mail>" becomes a mailto
 * link and bare http(s) URLs become links. Other text is not escaped, as in
 * GTK, so an existing <a href> survives for GtkLabel to parse. */
export function aboutCreditMarkup(person:string):string{
	let out='<span size="small">',q0=0;
	while(q0<person.length){
		let q1=person.indexOf('<',q0),q2=q1>=0?person.indexOf('>',q1):-1;
		const r1=firstUrl(person,q0);
		let r2=-1;
		if(r1>=0){r2=firstOf(person,r1,' \n\t');if(r2<0)r2=person.length;}
		if(r1>=0&&(q1<0||q2<0||r1<q1)){q1=r1;q2=r2;}
		else if(q1>=0&&(person[q1+1]==='a'||person[q1+1]==='A')&&person[q1+2]===' ')q1=-1;
		if(q1<0||q2<0){out+=person.slice(q0);break;}
		const name=escapeMarkup(person.slice(q0,q1).trim());
		if(person[q1]==='<'){
			const link=person.slice(q1+1,q2);
			out+='<a href="mailto:'+escapeUri(link)+'">'+(name||link)+'</a>';
			q0=q2+1;
		}else{
			const link=person.slice(q1,q2);
			out+='<a href="'+link+'">'+(name||link)+'</a>';
			q0=q2;
		}
	}
	return out+'</span>';
}

export interface AboutLicenseSegment {text:string;uri?:string}
/** text_buffer_new: split the license into plain text and link runs. A
 * "<mail>" address keeps its angle brackets as plain text. */
export function aboutLicenseSegments(license:string):AboutLicenseSegment[]{
	const segments:AboutLicenseSegment[]=[];
	const plain=(text:string)=>{if(text)segments.push({text});};
	let q0=0;
	while(q0<license.length){
		let q1=license.indexOf('<',q0),q2=q1>=0?license.indexOf('>',q1):-1;
		const r1=firstUrl(license,q0);
		if(r1>=0&&(q1<0||q2<0||r1<=q1+1)){
			q1=r1;q2=firstOf(license,r1,' \n\t>');if(q2<0)q2=license.length;
		}
		if(q1<0||q2<0){plain(license.slice(q0));break;}
		let email=false;
		if(license[q1]==='<'){plain(license.slice(q0,q1+1));q1++;email=true;}
		else plain(license.slice(q0,q1));
		const link=license.slice(q1,q2);
		segments.push({text:link,uri:email?'mailto:'+escapeUri(link):link});
		q0=q2;
	}
	return segments;
}

export class GtkAboutDialog extends GtkDialog {
	private ready=false;
	private host:AboutDialogHost;
	private readonly logo:GtkImage;
	private readonly nameLabel:GtkLabel;
	private readonly versionLabel:GtkLabel;
	private readonly commentsLabel:GtkLabel;
	private readonly websiteLabel:GtkLabel;
	private readonly copyrightLabel:GtkLabel;
	private readonly stack:GtkStack;
	private readonly creditsPage:GtkBox;
	private readonly creditsGrid:GtkGrid;
	private readonly licensePage:GtkBox;
	private readonly licenseView:GtkTextView;
	private readonly switcher?:GtkStackSwitcher;
	private readonly creditsButton?:GtkToggleButton;
	private readonly licenseButton?:GtkToggleButton;
	private readonly linkTags=new Map<GtkTextTag,string>();
	private readonly events=new AbortController();
	private creditsInitialized=false;
	private licenseInitialized=false;
	private inSwitchPage=false;
	constructor(properties:AboutDialogProperties={},host:AboutDialogHost={}){
		const initial:Record<string,unknown>={};
		for(const [name,value] of Object.entries(properties))initial[name]=normalize(name,value);
		// gtkaboutdialog.ui template and gtk_about_dialog_init.
		super({'border-width':5,resizable:false,'default-response':-6,...aboutDefaults,...initial});
		this.host=host;
		this.element.classList.add('g-aboutdialog');
		ensureAboutDialogStyle(this.element.ownerDocument);
		const useHeaderBar=Boolean(GtkSettings.getDefault().getProperty('gtk-dialogs-use-header'));
		const content=this.getContentArea();
		content.setProperty('spacing',2);
		const box=new GtkBox({visible:true,'border-width':5,orientation:'vertical',spacing:12});
		box.addCssClass('g-aboutdialog-body');
		this.logo=new GtkImage({visible:true,halign:'center'});
		this.logo.addCssClass('icon-dropshadow');
		box.packStart(this.logo,false,false);
		this.nameLabel=new GtkLabel({visible:true,halign:'center',justify:'center',selectable:true});
		this.nameLabel.addCssClass('g-aboutdialog-name');
		box.packStart(this.nameLabel,false,false);
		this.stack=new GtkStack({visible:true,'width-request':400,'height-request':100,'transition-type':'over-up-down','transition-duration':600});
		const page=new GtkBox({visible:true,orientation:'vertical',spacing:8});
		page.addCssClass('g-aboutdialog-main');
		const label=(extra:WidgetProperties)=>new GtkLabel({halign:'center',justify:'center',selectable:true,'no-show-all':true,...extra});
		this.versionLabel=label({});
		this.versionLabel.addCssClass('g-aboutdialog-version');
		this.commentsLabel=label({wrap:true,'max-width-chars':60});
		this.commentsLabel.addCssClass('g-aboutdialog-comments');
		this.websiteLabel=label({justify:'center'});
		this.websiteLabel.addCssClass('g-aboutdialog-website');
		this.copyrightLabel=label({wrap:true,'max-width-chars':60});
		this.copyrightLabel.addCssClass('g-aboutdialog-copyright');
		this.websiteLabel.connect('activate-link',(_label,uri)=>this.emitActivateLink(String(uri)));
		for(const child of [this.versionLabel,this.commentsLabel,this.websiteLabel,this.copyrightLabel])page.packStart(child,false,false);
		this.stack.addTitled(page,'main','About');
		this.creditsGrid=new GtkGrid({visible:true,halign:'center',valign:'start','border-width':5,orientation:'vertical','row-spacing':2,'column-spacing':8});
		const viewport=new GtkViewport({visible:true});
		viewport.addCssClass('view');
		viewport.add(this.creditsGrid);
		this.creditsPage=this.scrolledPage(viewport);
		this.stack.addTitled(this.creditsPage,'credits','Credits');
		this.licenseView=new GtkTextView({visible:true,editable:false,'left-margin':8,'right-margin':8,'cursor-visible':false});
		this.licensePage=this.scrolledPage(this.licenseView);
		this.stack.addTitled(this.licensePage,'license','License');
		box.packStart(this.stack,true,true);
		this.stack.connect('notify::visible-child-name',()=>this.populateVisiblePage());
		if(useHeaderBar){
			// The native WM owns the title bar, so the GtkHeaderBar title
			// widget sits above the dialog content instead.
			this.switcher=new GtkStackSwitcher({'no-show-all':true,halign:'center',stack:this.stack});
			for(const signal of ['pages-changed','notify::visible-child-name'])this.stack.connect(signal,()=>this.syncSwitcherButtons());
			content.packStart(this.switcher,false,false);
		}
		content.packStart(box,true,true);
		if(!useHeaderBar){
			// apply_use_header_bar. no-show-all stands in for the
			// page-to-button visible binding when the host calls showAll.
			const actions=this.getActionArea();
			const toggle=(text:string,name:string)=>{
				const button=new GtkToggleButton({label:text,'no-show-all':true});
				button.connect('toggled',()=>{if(!this.inSwitchPage)this.switchPage(button.getActive()?name:'main');});
				actions.packStart(button,false,true);
				actions.setChildSecondary(button,true);
				return button;
			};
			this.creditsButton=toggle('Credits','credits');
			this.licenseButton=toggle('License','license');
			this.addButton('Close',gtkResponseDeleteEvent);
		}
		this.listenLicenseLinks();
		this.ready=true;
		this.updateNameVersion();
		// g_object_new applies properties in order after init has set the
		// title from the program name, so a later title wins.
		const keys=Object.keys(properties);
		if(keys.includes('title')&&keys.indexOf('title')>keys.indexOf('program-name'))super.setProperty('title',String(properties.title??''));
		this.updateComments();
		this.updateCopyright();
		this.updateWebsite();
		this.updateLogo();
		this.updateCreditsVisibility();
		this.updateLicenseVisibility();
		this.switchPage('main');
	}
	private scrolledPage(child:GtkWidget):GtkBox{
		const page=new GtkBox({orientation:'vertical',spacing:8,'no-show-all':true});
		const scrolled=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','shadow-type':'in'});
		scrolled.add(child);
		page.packStart(scrolled,true,true);
		return page;
	}
	setHost(host:AboutDialogHost):void{this.host=host;}
	override setProperty(name:string,value:unknown):void{super.setProperty(name,normalize(name,value));}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(!this.ready)return;
		switch(name){
			case 'program-name':case 'version':this.updateNameVersion();break;
			case 'comments':this.updateComments();break;
			case 'copyright':this.updateCopyright();break;
			case 'website':case 'website-label':this.updateWebsite();break;
			case 'logo-icon-name':case 'logo-icon-url':this.updateLogo();break;
			case 'authors':case 'documenters':case 'artists':case 'translator-credits':this.updateCreditsVisibility();break;
			case 'license':this.updateLicenseVisibility();break;
		}
	}
	private text(name:string):string|null{return this.getProperty<string|null>(name);}
	private list(name:string):readonly string[]|null{return this.getProperty<readonly string[]|null>(name);}
	private updateNameVersion():void{
		const name=this.text('program-name')??'';
		super.setProperty('title','About '+name);
		const version=this.text('version');
		if(version!==null){this.versionLabel.setMarkup(version);this.versionLabel.show();}
		else this.versionLabel.hide();
		this.nameLabel.setMarkup('<span weight="bold">'+escapeMarkup(name)+'</span>');
	}
	private updateComments():void{
		const comments=this.text('comments');
		if(comments!==null){this.commentsLabel.setText(comments);this.commentsLabel.show();}
		else this.commentsLabel.hide();
	}
	private updateCopyright():void{
		const copyright=this.text('copyright');
		if(copyright!==null){this.copyrightLabel.setMarkup('<span size="small">'+escapeMarkup(copyright)+'</span>');this.copyrightLabel.show();}
		else this.copyrightLabel.hide();
	}
	// GTK pastes the url into the markup unescaped; escaping it keeps a url
	// with '&' a link instead of a markup parse failure.
	private updateWebsite():void{
		const url=this.text('website'),text=this.text('website-label');
		this.websiteLabel.show();
		if(url!==null)this.websiteLabel.setMarkup('<a href="'+escapeMarkup(url)+'">'+escapeMarkup(text??'Website')+'</a>');
		else if(text!==null)this.websiteLabel.setText(text);
		else this.websiteLabel.hide();
	}
	private updateLogo():void{
		const name=this.text('logo-icon-name'),url=this.text('logo-icon-url')??'';
		this.logo.freezeNotify();
		this.logo.setProperty('icon-name',name??'');
		this.logo.setProperty('src',url);
		this.logo.setProperty('pixel-size',name!==null?aboutLogoPixelSize:-1);
		this.logo.thawNotify();
	}
	private updateCreditsVisibility():void{
		const show=this.list('authors')!==null||this.list('documenters')!==null||this.list('artists')!==null||translatorCreditsShown(this.text('translator-credits'));
		this.creditsPage.setVisible(show);
		this.creditsButton?.setVisible(show);
		this.updateSwitcherVisibility();
	}
	private updateLicenseVisibility():void{
		const license=this.text('license');
		const show=license!==null&&license!=='';
		this.licensePage.setVisible(show);
		this.licenseButton?.setVisible(show);
		this.updateSwitcherVisibility();
	}
	private updateSwitcherVisibility():void{
		if(!this.switcher)return;
		this.switcher.setVisible(Boolean(this.creditsPage.getProperty('visible')||this.licensePage.getProperty('visible')));
		this.syncSwitcherButtons();
	}
	// GtkStackSwitcher only shows buttons for visible stack children.
	private syncSwitcherButtons():void{
		if(!this.switcher)return;
		const buttons=this.switcher.getChildren();
		this.stack.getPages().forEach((e,i)=>buttons[i]?.setVisible(Boolean(e.child.getProperty('visible'))));
	}
	/** switch_page: "main", "credits" or "license". */
	switchPage(name:string):void{
		this.stack.setVisibleChildName(name);
		this.inSwitchPage=true;
		try{
			this.creditsButton?.setActive(name==='credits');
			this.licenseButton?.setActive(name==='license');
		}finally{this.inSwitchPage=false;}
	}
	getVisiblePage():string{return this.stack.getProperty<string>('visible-child-name');}
	getStack():GtkStack{return this.stack;}
	getCreditsGrid():GtkGrid{return this.creditsGrid;}
	getLicenseView():GtkTextView{return this.licenseView;}
	getPageButtons():{credits?:GtkToggleButton;license?:GtkToggleButton;switcher?:GtkStackSwitcher}{
		return {credits:this.creditsButton,license:this.licenseButton,switcher:this.switcher};
	}
	// stack_visible_child_notify fills each page once, on first view.
	private populateVisiblePage():void{
		const page=this.getVisiblePage();
		if(page==='credits'&&!this.creditsInitialized){this.creditsInitialized=true;this.populateCredits();}
		else if(page==='license'&&!this.licenseInitialized){this.licenseInitialized=true;this.populateLicense();}
	}
	private populateCredits():void{
		let row=0;
		const section=(title:string,people:readonly string[]|null)=>{
			if(people===null)return;
			this.creditsGrid.attach(new GtkLabel({visible:true,label:'<span size="small">'+title+'</span>','use-markup':true,halign:'end',valign:'center'}),0,row,1,1);
			for(const person of people){
				const label=new GtkLabel({visible:true,label:aboutCreditMarkup(person),'use-markup':true,selectable:true,halign:'start',valign:'center'});
				label.connect('activate-link',(_label,uri)=>this.emitActivateLink(String(uri)));
				this.creditsGrid.attach(label,1,row++,1,1);
			}
			// GTK attaches this spacer without showing it.
			this.creditsGrid.attach(new GtkLabel({label:'','no-show-all':true}),1,row++,1,1);
		};
		section('Created by',this.list('authors'));
		section('Documented by',this.list('documenters'));
		const translators=this.text('translator-credits');
		if(translatorCreditsShown(translators))section('Translated by',translators.split('\n'));
		section('Artwork by',this.list('artists'));
	}
	// The theme's *:link color, read from a real link in this dialog's scope.
	private linkColor():string{
		const doc=this.element.ownerDocument,probe=doc.createElement('a');
		probe.setAttribute('href','about:blank');
		this.element.append(probe);
		try{return doc.defaultView?.getComputedStyle(probe).color??'';}finally{probe.remove();}
	}
	private populateLicense():void{
		this.licenseView.setProperty('wrap-mode',this.getProperty('wrap-license')?'word':'none');
		const buffer=new GtkTextBuffer();
		const color=this.linkColor();
		for(const segment of aboutLicenseSegments(this.text('license')??'')){
			const start=buffer.getCharCount();
			buffer.insert(buffer.getEndIter(),segment.text);
			if(!segment.uri)continue;
			const tag=buffer.createTag(null,{...(color?{foreground:color}:{}),underline:'single'});
			this.linkTags.set(tag,segment.uri);
			buffer.applyTag(tag,buffer.getIterAtOffset(start),buffer.getEndIter());
		}
		// PANGO_SCALE_SMALL over the whole buffer. GtkTextView does not map
		// the scale tag property, so the view's font carries the same ratio.
		buffer.applyTag(buffer.createTag(null,{scale:1/1.2}),buffer.getStartIter(),buffer.getEndIter());
		this.licenseView.element.style.fontSize='calc(1em / 1.2)';
		this.licenseView.setBuffer(buffer);
	}
	/** The link uri under a license view DOM node, from its text offset. */
	licenseLinkAt(node:Node|null):string|undefined{
		const root=this.licenseView.textElement;
		if(!node||!root.contains(node))return;
		const target=node.nodeType===textNode?node:node.firstChild;
		if(!target)return;
		let offset=0,found=false;
		const walk=(current:Node)=>{
			if(found)return;
			if(current===target){found=true;return;}
			if(current.nodeType===textNode){offset+=Array.from(current.textContent??'').length;return;}
			for(const child of current.childNodes)walk(child);
		};
		walk(root);
		const buffer=this.licenseView.getBuffer();
		if(!found||offset>=buffer.getCharCount())return;
		for(const tag of buffer.getIterAtOffset(offset).getTags()){
			const uri=this.linkTags.get(tag);
			if(uri)return uri;
		}
	}
	// text_view_event_after and set_cursor_if_appropriate: follow a link on
	// a click without a selection and show the hand cursor over links.
	private listenLicenseLinks():void{
		const text=this.licenseView.textElement,signal=this.events.signal;
		text.addEventListener('click',event=>{
			if(this.element.ownerDocument.getSelection?.()?.isCollapsed===false)return;
			const uri=this.licenseLinkAt(event.target as Node|null);
			if(uri)this.emitActivateLink(uri);
		},{signal});
		text.addEventListener('pointermove',event=>{
			const cursor=this.licenseLinkAt(event.target as Node|null)?'pointer':'';
			if(text.style.cursor!==cursor)text.style.cursor=cursor;
		},{signal});
	}
	/** emit_activate_link: a handler that returns true has handled the uri;
	 * otherwise the class default passes it to the host's showUri. */
	emitActivateLink(uri:string):boolean{
		if(this.emit('activate-link',uri)===true)return true;
		const showUri=this.host.showUri;
		if(!showUri)return true;
		void (async()=>{
			try{await showUri(uri);}
			catch(error){this.showLinkError(error);}
		})();
		return true;
	}
	private showLinkError(error:unknown):void{
		const mount=this.host.mount;
		if(!mount)return;
		const dialog=new GtkMessageDialog({'message-type':'error',buttons:'close',text:'Could not show link','secondary-text':error instanceof Error?error.message:String(error),modal:true,'transient-for':this});
		const unmount=mount(dialog);
		dialog.connect('response',()=>{unmount?.();dialog.destroy();});
		dialog.present();
	}
	override show():void{
		// gtk_about_dialog_show refreshes the website label on every map.
		if(this.ready)this.updateWebsite();
		super.show();
	}
	override dispose():void{this.events.abort();super.dispose();}
}

interface ShownDialog {host:AboutDialogHost;mapped:boolean;unmount?:()=>void}
const shown=new WeakMap<GtkAboutDialog,ShownDialog>();
const parentDialogs=new WeakMap<GtkWindow,GtkAboutDialog>();
let globalDialog:GtkAboutDialog|undefined;

/** gtk_show_about_dialog: one dialog per parent (or one global dialog),
 * created with the given properties on first use and only presented again
 * afterwards. Any response returns it to the About page, hides it and
 * unmaps it from the host. */
export function showAboutDialog(parent:GtkWindow|undefined,properties:AboutDialogProperties,host:AboutDialogHost={}):GtkAboutDialog{
	let dialog=parent?parentDialogs.get(parent):globalDialog;
	if(!dialog){
		const about=new GtkAboutDialog({...properties,...(parent?{modal:true,'transient-for':parent}:{})},host);
		const state:ShownDialog={host,mapped:false};
		const unmap=()=>{const release=state.unmount;state.mapped=false;state.unmount=undefined;release?.();};
		shown.set(about,state);
		// gtk_widget_hide_on_delete and close_cb.
		about.connect('delete-event',()=>{about.hide();return true;});
		about.connect('response',()=>{about.switchPage('main');about.hide();unmap();});
		about.connect('destroy',()=>{
			unmap();
			if(parent&&parentDialogs.get(parent)===about)parentDialogs.delete(parent);
			if(globalDialog===about)globalDialog=undefined;
		});
		if(parent){
			parentDialogs.set(parent,about);
			// gtk_window_set_destroy_with_parent
			parent.connect('destroy',()=>about.destroy());
		}else globalDialog=about;
		dialog=about;
	}
	const state=shown.get(dialog)!;
	if(!state.mapped){
		state.mapped=true;
		state.unmount=state.host.mount?.(dialog)??undefined;
	}
	dialog.present();
	return dialog;
}
