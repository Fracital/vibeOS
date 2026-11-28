// Whisker Menu worker and view data: the structured-clone payloads that
// replace the shared GtkTreeModel rows and wm_settings reads across the
// worker boundary. Icons are resolved URLs ('' when none or hidden).

// one LauncherView::Columns row; a launcher row names its desktop id
export type WhiskerRow =
	| {kind:'launcher';id:string}
	| {kind:'category';icon:string;text:string;tooltip:string|null;children:WhiskerRow[]}
	| {kind:'separator'};

export interface WhiskerLauncherData {
	id:string;icon:string;text:string;tooltip:string|null;displayName:string;uri:string;
	actions:{name:string;icon:string}[];autostart:boolean;
}
export interface WhiskerCategoryData {icon:string;text:string;tooltip:string|null;hasSeparators:boolean;tree:boolean;rows:WhiskerRow[]}
export interface WhiskerMenuData {
	// false when the menu was invalidated while it loaded (LoadStatus::ReloadRequired)
	valid:boolean;
	// find_all () order
	launchers:WhiskerLauncherData[];
	// m_categories: All Applications first
	categories:WhiskerCategoryData[];
	favorites:string[];recent:string[];
}
export interface WhiskerCommandData {
	iconName:string;icon:string;menuIcon:string;text:string;tooltip:string;command:string;shown:boolean;valid:boolean;
	confirm:{question:string;status:string}|null;
}
export interface WhiskerSearchActionData {name:string;pattern:string;command:string;regex:boolean}
export interface WhiskerSettingsData {
	buttonTitle:string;buttonIconName:string;buttonTitleVisible:boolean;buttonIconVisible:boolean;buttonSingleRow:boolean;
	launcherShowName:boolean;launcherShowDescription:boolean;launcherShowTooltip:boolean;launcherIconSize:number;
	categoryHoverActivate:boolean;categoryShowName:boolean;sortCategories:boolean;categoryIconSize:number;
	viewMode:number;defaultCategory:number;recentItemsMax:number;favoritesInRecent:boolean;
	positionProfileAlternate:boolean;positionSearchAlternate:boolean;positionCommandsAlternate:boolean;
	positionCategoriesAlternate:boolean;positionCategoriesHorizontal:boolean;stayOnFocusOut:boolean;
	profileShape:number;confirmSessionCommand:boolean;menuWidth:number;menuHeight:number;menuOpacity:number;
	customMenuFile:string;searchActions:WhiskerSearchActionData[];
}
export interface WhiskerState {
	// the panel button icon: a themed icon at the button size, or a file
	buttonIcon:string;fileIcon:boolean;buttonTitleDefault:string;
	settings:WhiskerSettingsData;commands:WhiskerCommandData[];
	profile:{username:string;picture:string};
	iconSizes:{launcher:number;category:number};
}
export interface WhiskerSearchRow {key:string;icon:string;text:string;tooltip:string|null;launcher:string|null}
export interface WhiskerListState {data:string[];orderUnchanged:boolean}

// worker to view, as the 'whiskermenu' message {id, ...}
export type WhiskerMessage =
	| {kind:'menu';menu:WhiskerMenuData}
	| {kind:'invalidate'}
	| {kind:'reload';favorites:string[];recent:string[]}
	| {kind:'search';text:string|null;rows:WhiskerSearchRow[];message:boolean;favorites:boolean;recent:boolean}
	| {kind:'popup';position:number}
	| {kind:'error';primary:string;secondary:string}
	| {kind:'confirm';serial:number;icon:string|null;confirmLabel:string;secondary:string;primary:string}
	| {kind:'autostart';id:string;value:boolean}
	| {kind:'configure'}
	| {kind:'about'};
