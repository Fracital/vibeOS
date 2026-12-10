// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/window.cpp, resizer.cpp,
// profile.cpp (the widgets) and command.cpp (get_button, confirm).
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The menu window is an undecorated popup on the DisplayHost popup root,
// the browser counterpart of the GDK_WINDOW_TYPE_HINT_MENU toplevel.
// Focus-out is a pointer press or keyboard focus outside it.
import {
	GtkBox,GtkButton,GtkFrame,GtkGrid,GtkImage,GtkInfoBar,GtkLabel,GtkMessageDialog,GtkScrolledWindow,GtkSearchEntry,
	GtkSeparator,GtkStack,GtkWidget,GtkDrawingArea,GtkListStore,GtkTreeStore,type DisplayHost,type MonitorInfo,type GtkDialog,
} from '../../../../vgtk/index.ts';
import {CategoryButton,LauncherIconView,LauncherTreeView,PageScrollerView} from './launcher-view.view.ts';
import {ApplicationsPageView,FavoritesPage,Page,RecentPage,SearchPageView,columnTypes,defaultButtonOrder,type CategoryButtonLike,type MenuItemSpec,type PageFactory,type PageWindow,type PointerLike} from './page.ts';
import {Commands,ProfileShape} from './settings.ts';
import {StringList} from './settings-values.ts';
import {WindowPosition} from './whiskermenu.ts';
import type {WhiskerCommandData,WhiskerMenuData,WhiskerMessage,WhiskerSettingsData,WhiskerState} from './whiskermenu-types.ts';
import {Edge,centerWindow,moveWindow,resizerDeltas,setSize,updateLayout,type Rectangle} from './window-model.ts';

// what the window needs from the plugin and the panel
export interface WindowHost {
	readonly display:DisplayHost;
	readonly mountId:string;
	state():WhiskerState;
	send(event:string,value?:unknown):void;
	presentDialog(dialog:GtkDialog):void;
	popupMenu(items:MenuItemSpec[],event:PointerLike|null,done:()=>void,anchor:GtkWidget):void;
	// Plugin::get_menu_position: x, y for the window size; and the button's monitor
	menuPosition(width:number,height:number):{x:number;y:number}|null;
	buttonMonitor():MonitorInfo|undefined;
	buttonElement():HTMLElement|null;
	pointer():{clientX:number;clientY:number}|undefined;
	// Plugin::menu_hidden, the window "hide" handler and Plugin::set_loaded
	menuHidden():void;
	hidden():void;
	setLoaded(loaded:boolean):void;
}

// Command::get_button and Command::activate with confirm ()
export class CommandButton extends GtkButton {
	constructor(private readonly host:WindowHost,readonly index:number,before:()=>void){
		super({visible:false,relief:'none'});
		this.addCssClass('command-button');
		this.add(new GtkImage({visible:true,'pixel-size':24}));
		this.connect('clicked',before);
		this.connect('clicked',()=>activateCommand(this.host,this.index),{after:true});
	}
	update(data:WhiskerCommandData):void{
		this.setProperty('tooltip-text',data.tooltip);
		(this.getChildren()[0] as GtkImage|undefined)?.setProperty('src',data.icon);
		this.setVisible(data.shown);
		this.setSensitive(data.valid);
	}
}
export function activateCommand(host:WindowHost,index:number):void{
	const state=host.state(),command=state.commands[index];
	if(!command)return;
	if(state.settings.confirmSessionCommand&&command.confirm){
		confirmCommand(host,command,accept=>{if(accept)host.send('command',index);});
		return;
	}
	host.send('command',index);
}
// Command::confirm and confirm_countdown: accepts by itself after 60 seconds
function confirmCommand(host:WindowHost,command:WhiskerCommandData,done:(accept:boolean)=>void):void{
	const confirm=command.confirm!;
	const dialog=new GtkMessageDialog({visible:true,'message-type':'question',buttons:'cancel',text:confirm.question,'keep-above':true,'skip-taskbar-hint':true,deletable:false});
	dialog.getMessageArea().packStart(new GtkImage({visible:true,src:command.icon,'pixel-size':48}),false,false);
	dialog.addButton(command.text.replace(/_(.)/g,'$1'),-3);
	dialog.setDefaultResponse(-3);
	let timeLeft=60,answered=false;
	const countdown=()=>{
		if(timeLeft===0){dialog.response(-3);return false;}
		dialog.setSecondaryText(confirm.status.replace('%d',String(timeLeft)));
		return --timeLeft>=0;
	};
	countdown();
	const timer=setInterval(()=>{if(!countdown())clearInterval(timer);},1000);
	const answer=(accept:boolean)=>{if(answered)return;answered=true;clearInterval(timer);done(accept);};
	dialog.connect('response',(_:unknown,response:number)=>{answer(response===-3);dialog.destroy();});
	dialog.connect('destroy',()=>answer(false));
	host.presentDialog(dialog);
}

// resizer.cpp: a 6x6 drawing area at an edge or corner
class Resizer {
	readonly widget=new GtkDrawingArea({visible:true});
	private pressed=false;
	private x=0;private y=0;
	constructor(edge:Edge,window:WhiskerWindow){
		const deltas=resizerDeltas(edge);
		this.widget.setSizeRequest(6,6);
		const element=this.widget.element;
		element.style.cursor=deltas.cursor;
		element.addEventListener('pointerdown',event=>{
			event.stopPropagation();
			if(event.button!==0)return;
			this.pressed=true;
			this.x=event.clientX;this.y=event.clientY;
			try {
				element.setPointerCapture(event.pointerId);
			} catch { /* synthetic or ended pointer */ }
			window.resizeStart();
		});
		element.addEventListener('pointerup',event=>{
			if(event.button!==0)return;
			if(!this.pressed)return;
			this.pressed=false;
			window.resizeEnd();
		});
		element.addEventListener('pointermove',event=>{
			if(!this.pressed)return;
			// the motion position stays relative to the press while the window moves
			const deltaX=Math.trunc(event.clientX-this.x),deltaY=Math.trunc(event.clientY-this.y);
			this.x+=deltaX*deltas.x;this.y+=deltaY*deltas.y;
			window.resize(deltaX*deltas.x,deltaY*deltas.y,deltaX*deltas.width,deltaY*deltas.height);
			if(deltas.width>0)this.x+=deltaX;
			if(deltas.height>0)this.y+=deltaY;
		});
	}
	cancel():void{this.pressed=false;}
}

// profile.cpp: picture and username, clicking runs Edit Profile
class Profile {
	readonly container=new GtkBox({visible:true,halign:'center',valign:'center'});
	readonly image=new GtkImage({visible:true,'pixel-size':32,halign:'center',valign:'center'});
	readonly username=new GtkLabel({visible:true,'use-markup':true,halign:'start'});
	constructor(private readonly window:WhiskerWindow,private readonly host:WindowHost){
		this.image.addCssClass('profile-picture');
		this.username.addCssClass('profile-username');
		this.container.add(this.image);
		this.container.element.addEventListener('pointerdown',event=>{
			event.preventDefault();event.stopPropagation();
			const command=this.host.state().commands[Commands.CommandProfile];
			if(command?.shown){
				this.window.hide();
				activateCommand(this.host,Commands.CommandProfile);
			}
		});
		this.update();
	}
	update():void{
		const state=this.host.state();
		this.container.setProperty('tooltip-text',state.commands[Commands.CommandProfile]?.tooltip??'');
		this.username.setMarkup(state.profile.username);
		this.image.setProperty('src',state.profile.picture);
	}
	resetTooltip():void{
		const shown=this.host.state().commands[Commands.CommandProfile]?.shown===true;
		if(shown)this.container.element.title=this.host.state().commands[Commands.CommandProfile].tooltip;
		else this.container.element.removeAttribute('title');
	}
	// update_picture: the square or round 32 pixel picture
	updatePicture():void{
		this.update();
		this.image.element.style.borderRadius=this.host.state().settings.profileShape===ProfileShape.ProfileRound?'50%':'';
		this.image.element.style.overflow='hidden';
	}
}

export class WhiskerWindow implements PageWindow {
	readonly factory:PageFactory;
	readonly favorites=new StringList(null,'/favorites',[]);
	readonly recent=new StringList(null,'/recent',[]);
	readonly root:GtkBox;
	private readonly windowStack=new GtkStack({visible:true});
	private readonly spinner=new GtkBox({visible:true,halign:'center',valign:'center'});
	private readonly vbox=new GtkBox({visible:true,orientation:'vertical',spacing:6});
	private readonly titleBox=new GtkBox({visible:true,orientation:'horizontal',spacing:6});
	private readonly commandsBox=new GtkBox({visible:true,orientation:'horizontal',spacing:0});
	private readonly searchBox=new GtkBox({visible:true,orientation:'horizontal',spacing:6});
	private readonly contentsStack=new GtkStack({visible:true,vexpand:true});
	private readonly contentsBox=new GtkGrid({visible:true,'column-spacing':6,'row-spacing':0});
	private readonly categoriesBox=new GtkBox({visible:false,orientation:'horizontal',spacing:0,halign:'center'});
	private readonly panelsStack=new GtkStack({visible:true,hexpand:true,vexpand:true});
	private readonly categoryButtons=new GtkBox({visible:true,orientation:'vertical',spacing:0});
	private readonly sidebar=new GtkScrolledWindow({visible:true,'hscrollbar-policy':'never','vscrollbar-policy':'automatic','propagate-natural-height':true});
	private readonly commandsSpacer=new GtkLabel({visible:true});
	private readonly resizers:Resizer[];
	private readonly profile:Profile;
	private readonly commandButtons:CommandButton[]=[];
	readonly searchEntry=new GtkSearchEntry({visible:true,hexpand:true});
	private readonly searchMessage=new GtkInfoBar({visible:false,'message-type':'info'});
	private readonly searchResults:SearchPageView;
	private readonly favoritesPage:FavoritesPage;
	private readonly recentPage:RecentPage;
	private readonly applicationsPage:ApplicationsPageView;
	private defaultButton:CategoryButtonLike;
	private position=WindowPosition.PositionAtButton;
	private monitor:Rectangle={x:0,y:0,width:1,height:1};
	private geometry:Rectangle={x:0,y:0,width:1,height:1};
	private layout:string|null=null;
	private childHasFocus=false;
	private resizing=false;
	private visible=false;
	private unmount:(()=>void)|null=null;
	private readonly outside:(event:Event)=>void;
	constructor(private readonly host:WindowHost){
		this.factory={
			createButton:(icon,text)=>new CategoryButton(icon,text,()=>this.settings().categoryHoverActivate),
			createView:iconView=>iconView?new LauncherIconView(host.state().iconSizes.launcher,this.settings().launcherIconSize):new LauncherTreeView(host.state().iconSizes.launcher),
			createScroller:()=>new PageScrollerView(),
			newStore:tree=>tree?new GtkTreeStore(columnTypes):new GtkListStore(columnTypes),
			popupMenu:(items,event,done)=>host.popupMenu(items,event,done,this.root),
		};
		// create the window and its border
		this.root=new GtkBox({visible:false,orientation:'vertical',name:'whiskermenu-window'});
		this.root.addCssClass('whiskermenu');
		this.root.element.setAttribute('role','dialog');
		this.root.element.setAttribute('aria-label','Whisker Menu');
		const frame=new GtkFrame({visible:true,'shadow-type':'out'});
		this.root.packStart(frame,true,true);
		frame.add(this.windowStack);
		// create loading message
		this.spinner.addCssClass('g-spinner');
		this.spinner.addCssClass('checked');
		this.windowStack.addNamed(this.spinner,'load');
		// create resizers
		this.resizers=[Edge.TopLeft,Edge.Top,Edge.TopRight,Edge.Left,Edge.Right,Edge.BottomLeft,Edge.Bottom,Edge.BottomRight].map(edge=>new Resizer(edge,this));
		// create the profile picture and username label
		this.profile=new Profile(this,host);
		// create action buttons
		for(let i=0;i<9;++i)this.commandButtons.push(new CommandButton(host,i,()=>this.hide()));
		// create search entry
		this.searchEntry.connect('changed',()=>this.search());
		// create favorites, recent and applications
		this.favoritesPage=new FavoritesPage(this);
		const favoritesButton=this.favoritesPage.getButton();
		favoritesButton.onToggled(()=>this.favoritesToggled());
		this.recentPage=new RecentPage(this);
		const recentButton=this.recentPage.getButton();
		recentButton.joinGroup(favoritesButton);
		recentButton.onToggled(()=>this.recentToggled());
		this.applicationsPage=new ApplicationsPageView(this);
		const applicationsButton=this.applicationsPage.getButton();
		applicationsButton.joinGroup(recentButton);
		applicationsButton.onToggled(()=>this.categoryToggled());
		// create search results
		this.searchMessage.getContentArea().add(new GtkLabel({visible:true,label:'No applications found'}));
		this.searchResults=new SearchPageView(this,visible=>this.searchMessage.setVisible(visible));
		this.searchEntry.connect('activate',()=>this.searchResults.activateSelected());
		const searchResults=new GtkBox({visible:true,orientation:'vertical',spacing:0});
		searchResults.packStart(this.searchMessage,false,false);
		searchResults.packStart(scrollerWidget(this.searchResults),true,true);
		// create grid for packing resizers
		const grid=new GtkGrid({visible:true});
		const r=this.resizers;
		grid.attach(r[Edge.TopLeft].widget,0,0);grid.attach(r[Edge.Top].widget,1,0);grid.attach(r[Edge.TopRight].widget,2,0);
		grid.attach(r[Edge.Left].widget,0,1);grid.attach(r[Edge.Right].widget,2,1);
		grid.attach(r[Edge.BottomLeft].widget,0,2);grid.attach(r[Edge.Bottom].widget,1,2);grid.attach(r[Edge.BottomRight].widget,2,2);
		this.windowStack.addNamed(grid,'contents');
		// create box for packing children
		this.vbox.setProperty('hexpand',true);this.vbox.setProperty('vexpand',true);
		grid.attach(this.vbox,1,1);
		// create box for packing commands
		this.commandsBox.packStart(this.commandsSpacer,true,true);
		for(const command of this.commandButtons)this.commandsBox.packStart(command,false,false);
		// create box for packing username and commands
		this.vbox.packStart(this.titleBox,false,false);
		this.titleBox.packStart(this.profile.container,false,false);
		this.titleBox.packStart(this.profile.username,true,true);
		this.titleBox.packStart(this.commandsBox,false,false);
		// add search to layout
		this.vbox.packStart(this.searchBox,false,true);
		this.searchBox.packStart(this.searchEntry,true,true);
		// create box for packing launcher pages and sidebar
		this.contentsStack.addNamed(this.contentsBox,'contents');
		this.contentsStack.addNamed(searchResults,'search');
		this.vbox.packStart(this.contentsStack,true,true);
		this.contentsBox.attach(this.categoriesBox,0,0,2,1);
		this.contentsBox.attach(this.panelsStack,0,1);
		this.panelsStack.addNamed(scrollerWidget(this.favoritesPage),'favorites');
		this.panelsStack.addNamed(scrollerWidget(this.recentPage),'recent');
		this.panelsStack.addNamed(scrollerWidget(this.applicationsPage),'applications');
		// create box for packing sidebar
		for(const button of [favoritesButton,recentButton,applicationsButton])this.categoryButtons.packStart(button as CategoryButton,false,false);
		this.categoryButtons.packStart(new GtkSeparator({visible:true,orientation:'horizontal','margin-top':4,'margin-bottom':4}),false,false);
		this.contentsBox.attach(this.sidebar,1,1);
		this.sidebar.add(this.categoryButtons);
		// handle default page
		this.defaultButton=favoritesButton;
		this.resetDefaultButton();
		// add CSS classes
		this.searchBox.addCssClass('search-area');
		this.titleBox.addCssClass('title-area');
		this.commandsBox.addCssClass('commands-area');
		this.contentsStack.addCssClass('contents');
		this.categoryButtons.addCssClass('categories');
		this.categoryButtons.addCssClass('right');
		this.defaultButton.setActive(true);
		// focus-in, enter-notify and focus-out-event
		this.root.element.addEventListener('pointerenter',()=>{this.childHasFocus=false;});
		this.root.element.addEventListener('focusin',()=>{this.childHasFocus=false;});
		this.outside=event=>{
			if(!this.visible)return;
			const target=event.target as Node|null;
			if(target&&this.root.element.contains(target))return;
			if(event.type==='focusin'&&!target)return;
			// a press on the panel button toggles the menu itself
			if(target&&this.host.buttonElement()?.contains(target))return;
			if(this.settings().stayOnFocusOut||this.childHasFocus)return;
			// needed to make focus out happen after the button press
			setTimeout(()=>{if(this.visible)this.hide(true);},0);
		};
		document.addEventListener('pointerdown',this.outside,true);
		document.addEventListener('focusin',this.outside,true);
		// key-press-event, before and after the focused widget
		this.root.element.addEventListener('keydown',event=>this.onKeyPressEvent(event),true);
		this.root.element.addEventListener('keydown',event=>this.onKeyPressEventAfter(event));
		// load applications
		this.applicationsPage.load();
	}
	settings():WhiskerSettingsData{return this.host.state().settings;}
	send(event:string,value?:unknown):void{this.host.send(event,value);}
	getFavorites():FavoritesPage{return this.favoritesPage;}
	getRecent():RecentPage{return this.recentPage;}
	getApplications():ApplicationsPageView{return this.applicationsPage;}
	getSearchText():string{return this.searchEntry.getText();}
	isVisible():boolean{return this.visible;}
	getActivePage():Page{
		if(this.contentsStack.getProperty('visible-child-name')==='search')return this.searchResults;
		if(this.favoritesPage.getButton().getActive())return this.favoritesPage;
		if(this.recentPage.getButton().getActive())return this.recentPage;
		return this.applicationsPage;
	}
	hide(lostFocus=false):void{
		// save settings
		const save:{favorites?:string[];recent?:string[]}={};
		if(this.favorites.isModified())save.favorites=[...this.favorites.values()];
		if(this.recent.isModified())save.recent=[...this.recent.values()];
		this.favorites.markSaved();this.recent.markSaved();
		if(save.favorites||save.recent)this.send('save',save);
		// scroll categories to top
		this.sidebar.element.scrollTop=0;
		// hide command buttons to remove active border
		for(const command of this.commandButtons)command.setVisible(false);
		// hide window
		const wasVisible=this.visible;
		this.visible=false;
		this.root.hide();
		// switch back to default page
		this.showDefaultPage();
		// inform plugin that window is hidden
		if(!lostFocus)this.host.menuHidden();
		if(wasVisible)this.host.hidden();
	}
	show(position:WindowPosition):void{
		this.position=position;
		const state=this.host.state(),settings=state.settings;
		// handle switching view types
		for(const page of this.pages())page.updateView();
		// handle showing tooltips
		for(const page of this.pages()){if(settings.launcherShowTooltip)page.getView().showTooltips();else page.getView().hideTooltips();}
		this.profile.resetTooltip();
		// make sure commands are valid and visible
		this.send('commands-check');
		this.updateCommands();
		// make sure recent item count is within max
		this.recentPage.enforceItemCount();
		// make sure recent button is only visible when tracked
		this.recentPage.getButton().setVisible(settings.recentItemsMax!==0);
		// make sure applications list is current
		if(this.applicationsPage.load())this.setLoaded();
		else{
			this.host.setLoaded(false);
			this.windowStack.setVisibleChildName('load');
		}
		// update default page
		this.resetDefaultButton();
		this.showDefaultPage();
		// clear any previous selection
		this.favoritesPage.resetSelection();
		this.recentPage.resetSelection();
		this.applicationsPage.resetSelection();
		// make sure icon sizes are correct
		const categoryShowName=settings.categoryShowName&&!settings.positionCategoriesHorizontal;
		for(const page of [this.favoritesPage,this.recentPage,this.applicationsPage])page.getButton().reloadIconSize(state.iconSizes.category,categoryShowName);
		this.applicationsPage.reloadCategoryIconSize(state.iconSizes.category,categoryShowName);
		for(const page of this.pages())page.getView().reloadIconSize(state.iconSizes.launcher);
		// fetch position and monitor
		let monitor:MonitorInfo|undefined;
		if(position===WindowPosition.PositionAtButton)monitor=this.host.buttonMonitor();
		else{
			const pointer=this.host.pointer();
			this.geometry.x=Math.trunc(pointer?.clientX??0);
			this.geometry.y=Math.trunc(pointer?.clientY??0);
			monitor=this.host.display.monitors().find(m=>this.geometry.x>=m.x&&this.geometry.x<m.x+m.width&&this.geometry.y>=m.y&&this.geometry.y<m.y+m.height);
		}
		monitor??=this.host.display.monitors().find(m=>m.primary)??this.host.display.monitors()[0];
		if(monitor)this.monitor={x:monitor.x,y:monitor.y,width:monitor.width,height:monitor.height};
		if(!this.unmount&&monitor)this.unmount=this.host.display.mountPopup(this.host.mountId,this.root.element,monitor.id);
		// resize window if necessary, and also prevent it from being larger than screen
		const resized=this.setSize(settings.menuWidth,settings.menuHeight);
		if(position===WindowPosition.PositionAtButton)this.fetchButtonPosition();
		// center window if requested
		if(position===WindowPosition.PositionAtCenter)centerWindow(this.geometry,this.monitor);
		// move window
		this.moveWindow();
		// relayout window if necessary
		const ltr=getComputedStyle(document.documentElement).direction!=='rtl';
		const key=JSON.stringify([ltr,settings.positionCategoriesHorizontal,settings.positionCategoriesAlternate,settings.positionSearchAlternate,settings.positionCommandsAlternate,settings.positionProfileAlternate,settings.profileShape]);
		if(this.layout!==key){
			this.layout=key;
			this.profile.updatePicture();
			this.updateLayout(ltr);
		}
		this.applyOpacity();
		// show window
		this.visible=true;
		this.root.show();
		this.searchEntry.grabFocus();
		if(resized)this.checkScrollbarNeeded();
		// fetch actual window size
		this.geometry.width=Math.max(this.root.element.offsetWidth,this.geometry.width);
		this.geometry.height=Math.max(this.root.element.offsetHeight,this.geometry.height);
		// fetch position again to make sure window does not overlap panel
		if(position===WindowPosition.PositionAtButton)this.fetchButtonPosition();
		else if(position===WindowPosition.PositionAtCenter)centerWindow(this.geometry,this.monitor);
		this.moveWindow();
	}
	private pages():Page[]{return [this.searchResults,this.favoritesPage,this.recentPage,this.applicationsPage];}
	private fetchButtonPosition():void{
		const position=this.host.menuPosition(this.geometry.width,this.geometry.height);
		if(position){this.geometry.x=position.x;this.geometry.y=position.y;}
	}
	updateCommands():void{
		const state=this.host.state();
		for(const button of this.commandButtons)button.update(state.commands[button.index]);
		this.profile.update();
	}
	resize(deltaX:number,deltaY:number,deltaWidth:number,deltaHeight:number):void{
		if(this.setSize(this.geometry.width+deltaWidth,this.geometry.height+deltaHeight))this.checkScrollbarNeeded();
		if(deltaX||deltaY){
			this.geometry.x+=deltaX;
			this.geometry.y+=deltaY;
			this.moveWindow();
		}
	}
	resizeStart():void{this.resizing=true;this.setChildHasFocus();}
	resizeEnd():void{
		// store new size
		this.send('setting',{key:'menuWidth',value:this.geometry.width});
		this.send('setting',{key:'menuHeight',value:this.geometry.height});
		// move window back to panel button or center of screen
		if(this.position===WindowPosition.PositionAtButton)this.fetchButtonPosition();
		else if(this.position===WindowPosition.PositionAtCenter)centerWindow(this.geometry,this.monitor);
		this.moveWindow();
		// allow menu to hide
		this.resizing=false;
		this.childHasFocus=false;
	}
	setChildHasFocus():void{this.childHasFocus=true;}
	setCategories(buttons:CategoryButtonLike[]):void{
		let lastButton:CategoryButtonLike=this.applicationsPage.getButton();
		for(const button of buttons){
			button.joinGroup(lastButton);
			lastButton=button;
			this.categoryButtons.packStart(button as CategoryButton,false,false);
			button.onToggled(()=>this.categoryToggled());
		}
		this.showDefaultPage();
	}
	setItems():void{
		this.searchResults.setMenuItems();
		this.favoritesPage.setMenuItems();
		this.recentPage.setMenuItems();
		// handle switching to favorites are added
		this.favoritesPage.getView().getModel()?.connect('row-inserted',()=>this.showFavorites());
	}
	setLoaded():void{
		// hide loading spinner
		this.windowStack.setVisibleChildName('contents');
		// focus search entry
		this.searchEntry.grabFocus();
		// show panel button
		this.host.setLoaded(true);
		// check in case of plugin reload
		this.checkScrollbarNeeded();
	}
	unsetItems():void{
		this.searchResults.unsetMenuItems();
		this.favoritesPage.unsetMenuItems();
		this.recentPage.unsetMenuItems();
		// the category buttons of the previous menu leave the sidebar
		for(const child of this.categoryButtons.getChildren().slice(4))this.categoryButtons.remove(child);
	}
	// the worker's messages for the menu
	receive(message:WhiskerMessage):void{
		switch(message.kind){
			case 'menu':this.applicationsPage.loadContents(message.menu as WhiskerMenuData);break;
			case 'invalidate':this.applicationsPage.invalidate();break;
			case 'reload':
				this.favorites.replace(message.favorites,false);this.favorites.markSaved();
				this.recent.replace(message.recent,false);this.recent.markSaved();
				this.hide();
				break;
			case 'search':this.searchResults.results(message.text,message.rows,message.message,message.favorites,message.recent);break;
			case 'autostart':this.applicationsPage.setAutostart(message.id,message.value);break;
		}
	}
	private getActiveCategoryButton():CategoryButton{
		for(const child of this.categoryButtons.getChildren())if(child instanceof CategoryButton&&child.getActive())return child;
		return this.defaultButton as CategoryButton;
	}
	private onKeyPressEvent(event:KeyboardEvent):void{
		const searchInput=this.searchEntry.input;
		const focused=document.activeElement;
		if(event.key==='Escape'){
			// cancel resize
			if(this.resizing){
				for(const resizer of this.resizers)resizer.cancel();
				this.setSize(this.settings().menuWidth,this.settings().menuHeight);
				this.resizeEnd();
			}
			// hide if escape is pressed and there is no text in search entry
			else if(!this.searchEntry.getText())this.hide();
			// clear search entry of text if escape is pressed
			else this.searchEntry.setText('');
			event.preventDefault();event.stopPropagation();
			return;
		}
		const page=this.getActivePage();
		const view=page.getView() as LauncherTreeView|LauncherIconView;
		const viewElement=view.widget.element;
		const inView=focused instanceof Node&&viewElement.contains(focused);
		const inSearch=focused===searchInput;
		const forward=()=>{
			// the focus widget changed: GTK delivers the key to the new focus
			viewElement.focus({preventScroll:true});
			viewElement.dispatchEvent(new KeyboardEvent('keydown',{key:event.key,code:event.code,shiftKey:event.shiftKey,bubbles:false}));
			event.preventDefault();event.stopPropagation();
		};
		switch(event.key){
			case 'ArrowLeft':case 'ArrowRight':
				// allow keyboard navigation out of treeview
				if(!view.iconView&&inView){this.getActiveCategoryButton().grabFocus();event.preventDefault();event.stopPropagation();}
				// allow keyboard navigation out of search into iconview
				else if(view.iconView&&inSearch){
					const length=searchInput.value.length;
					const atEnd=length>0&&searchInput.selectionStart===length&&searchInput.selectionEnd===length;
					const ltr=getComputedStyle(searchInput).direction!=='rtl';
					const moveNext=ltr?event.key==='ArrowRight':event.key==='ArrowLeft';
					if(atEnd&&moveNext)forward();
				}
				break;
			// make up and down keys scroll current list of applications from search
			case 'ArrowUp':case 'ArrowDown':{
				// determine if there is a selected item
				const reset=page!==this.searchResults&&!page.getView().getSelectedPath();
				// allow keyboard navigation out of search into view
				if(inSearch){
					if(reset){viewElement.focus({preventScroll:true});page.selectFirst();event.preventDefault();event.stopPropagation();}
					else forward();
					return;
				}
				// only select first item if there is no selected item
				if(inView&&reset){page.selectFirst();event.preventDefault();event.stopPropagation();}
				break;
			}
			// pass PageUp and PageDown keys to current view
			case 'PageUp':case 'PageDown':
				if(inSearch)forward();
				break;
		}
	}
	private onKeyPressEventAfter(event:KeyboardEvent):void{
		// pass unhandled key presses to search entry
		if(event.defaultPrevented||document.activeElement===this.searchEntry.input)return;
		if(['Shift','Control','Alt','Meta','AltGraph','CapsLock'].includes(event.key))return;
		if(event.key.length!==1||event.ctrlKey||event.metaKey||event.altKey)return;
		// gtk_entry_grab_focus_without_selecting, then the key goes to the entry
		const input=this.searchEntry.input;
		input.focus({preventScroll:true});
		const end=input.value.length;
		input.setSelectionRange(end,end);
	}
	private applyOpacity():void{
		// on_draw_event paints only the background with the opacity
		const frame=this.root.element;
		frame.style.removeProperty('background-color');
		const opacity=this.settings().menuOpacity;
		if(opacity===100)return;
		const color=getComputedStyle(this.windowStack.element.parentElement??frame).backgroundColor;
		const match=/rgba?\(([^)]+)\)/.exec(color);
		if(!match)return;
		const [r,g,b,a='1']=match[1].split(/[ ,/]+/).filter(Boolean);
		frame.style.backgroundColor='rgba('+r+','+g+','+b+','+Number(a)*opacity/100+')';
	}
	private checkScrollbarNeeded():void{
		// always show scrollbar if sidebar is shorter than buttons
		const buttonsHeight=this.categoryButtons.element.scrollHeight;
		const sidebarHeight=this.sidebar.element.clientHeight;
		this.sidebar.setProperty('vscrollbar-policy',sidebarHeight>=buttonsHeight?'automatic':'always');
	}
	private favoritesToggled():void{
		this.favoritesPage.resetSelection();
		this.panelsStack.setVisibleChildName('favorites');
		this.searchEntry.grabFocus();
	}
	private recentToggled():void{
		this.recentPage.resetSelection();
		this.panelsStack.setVisibleChildName('recent');
		this.searchEntry.grabFocus();
	}
	private categoryToggled():void{
		this.applicationsPage.resetSelection();
		this.panelsStack.setVisibleChildName('applications');
		this.searchEntry.grabFocus();
	}
	private moveWindow():void{
		moveWindow(this.geometry,this.monitor);
		Object.assign(this.root.element.style,{position:'fixed',left:this.geometry.x+'px',top:this.geometry.y+'px'});
	}
	private setSize(width:number,height:number):boolean{
		const resized=setSize(this.geometry,this.monitor,width,height);
		if(resized)this.root.setSizeRequest(this.geometry.width,this.geometry.height);
		return resized;
	}
	private resetDefaultButton():void{
		const buttons={favorites:this.favoritesPage.getButton(),recent:this.recentPage.getButton(),applications:this.applicationsPage.getButton()};
		const order=defaultButtonOrder(this.settings().defaultCategory);
		this.defaultButton=buttons[order[0]];
		order.forEach((name,i)=>this.categoryButtons.reorderChild(buttons[name] as CategoryButton,i));
	}
	showFavorites():void{
		// switch to favorites panel
		this.favoritesPage.getButton().setActive(true);
		// clear search entry
		this.searchEntry.setText('');
		this.searchEntry.grabFocus();
	}
	private showDefaultPage():void{
		this.defaultButton.setActive(true);
		this.searchEntry.setText('');
		this.searchEntry.grabFocus();
	}
	private search():void{
		// fetch search string
		const text=this.searchEntry.getText()||null;
		// show search results or the active panel
		this.contentsStack.setVisibleChildName(text?'search':'contents');
		// apply filter
		this.searchResults.setFilter(text);
	}
	private updateLayout(ltr:boolean):void{
		const s=this.settings();
		const plan=updateLayout({ltr,categoriesHorizontal:s.positionCategoriesHorizontal,categoriesAlternate:s.positionCategoriesAlternate,
			searchAlternate:s.positionSearchAlternate,commandsAlternate:s.positionCommandsAlternate,profileAlternate:s.positionProfileAlternate,
			profileShape:s.profileShape,categoryShowName:s.categoryShowName});
		// set vertical position of commands
		if(this.titleBox.getChildren().includes(this.commandsBox))this.titleBox.remove(this.commandsBox);
		if(this.searchBox.getChildren().includes(this.commandsBox))this.searchBox.remove(this.commandsBox);
		if(plan.commandsInSearch){
			this.searchBox.packStart(this.commandsBox,false,false);
			if(plan.commandsFirst){this.searchBox.reorderChild(this.commandsBox,0);this.searchBox.reorderChild(this.searchEntry,1);}
		}else this.titleBox.packStart(this.commandsBox,false,false);
		// set horizontal position of categories
		const horizontal=this.categoryButtons.getProperty('orientation')==='horizontal';
		if(plan.categoriesHorizontal&&!horizontal){
			this.categoryButtons.setProperty('orientation','horizontal');
			this.sidebar.remove(this.categoryButtons);
			this.sidebar.setVisible(false);
			this.categoriesBox.setVisible(true);
			this.categoriesBox.packStart(this.categoryButtons,false,false);
		}else if(!plan.categoriesHorizontal&&horizontal){
			this.categoryButtons.setProperty('orientation','vertical');
			this.categoriesBox.remove(this.categoryButtons);
			this.categoriesBox.setVisible(false);
			this.sidebar.setVisible(true);
			this.sidebar.add(this.categoryButtons);
		}
		// handle showing username and profile
		this.profile.container.setVisible(plan.profileVisible);
		this.profile.username.setVisible(plan.profileVisible);
		this.titleBox.setVisible(plan.titleVisible);
		// arrange horizontal order of profile picture, username, and commands
		this.profile.username.setProperty('halign',plan.usernameAlign);
		for(const [part,index] of Object.entries(plan.titleOrder)){
			const widget=part==='picture'?this.profile.container:part==='username'?this.profile.username:this.commandsBox;
			this.titleBox.reorderChild(widget,index);
		}
		this.commandButtons.forEach((button,i)=>this.commandsBox.reorderChild(button,(plan.commandsReversed?8-i:i)+(plan.spacerFirst?1:0)));
		// arrange horizontal order of applications and sidebar
		for(const name of ['left','right','top','bottom'])this.categoryButtons.removeCssClass(name);
		this.categoryButtons.addCssClass(plan.categoriesClass);
		for(const child of [this.panelsStack,this.sidebar,this.categoriesBox])this.contentsBox.remove(child);
		this.contentsBox.setProperty('column-spacing',plan.columnSpacing);
		this.contentsBox.setProperty('row-spacing',plan.rowSpacing);
		const row=plan.categoriesRow===0?1:0;
		if(plan.panelsFirst){this.contentsBox.attach(this.panelsStack,0,row);this.contentsBox.attach(this.sidebar,1,row);}
		else{this.contentsBox.attach(this.sidebar,0,row);this.contentsBox.attach(this.panelsStack,1,row);}
		this.commandsBox.reorderChild(this.commandsSpacer,plan.spacerFirst?0:9);
		this.contentsBox.attach(this.categoriesBox,0,plan.categoriesRow===0?0:1,2,1);
		// arrange vertical order of header, applications, and search
		const parts={title:this.titleBox,search:this.searchBox,contents:this.contentsStack};
		plan.vboxOrder.forEach((part,i)=>this.vbox.reorderChild(parts[part],i));
		// a size group shares the sidebar width with the commands next to the search entry
		this.commandsBox.element.style.minWidth=plan.sizeGroup?this.sidebar.element.offsetWidth+'px':'';
	}
	destroy():void{
		document.removeEventListener('pointerdown',this.outside,true);
		document.removeEventListener('focusin',this.outside,true);
		for(const page of this.pages())page.destroy();
		this.unmount?.();this.unmount=null;
		this.root.destroy();
	}
}

const scrollerWidget=(page:Page)=>(page.getWidget() as PageScrollerView).widget;
