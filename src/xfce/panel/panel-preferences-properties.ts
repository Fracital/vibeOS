// xfce4-panel e801d6e2, panel/panel-application.c and panel-window.c.
// xfconf types used by panel_application_xfconf_window_bindings.
const b=(initial:boolean)=>({type:'b' as const,initial});
const u=(initial:number,min:number,max:number)=>({type:'u' as const,initial,min,max});
export const panelProperties={
	mode:u(0,0,2),'span-monitors':b(false),'position-locked':b(false),'autohide-behavior':u(0,0,2),
	'enable-struts':b(true),'keep-below':b(false),size:u(48,16,128),nrows:u(1,1,6),
	length:{type:'d',initial:10,min:1,max:100},'length-adjust':b(true),
	'enter-opacity':u(100,0,100),'leave-opacity':u(100,0,100),'background-style':u(0,0,2),
	'background-image':{type:'s',initial:''},'icon-size':u(0,0,100),'dark-mode':b(false),
	'border-width':u(0,0,128),'output-name':{type:'s',initial:'Automatic'},
} as const;
export type PanelPropertyKey=keyof typeof panelProperties;
export function validatePanelProperty(key:string,value:unknown){
	if(!Object.hasOwn(panelProperties,key))return undefined;
	const spec=panelProperties[key as PanelPropertyKey];
	if(spec.type==='b'&&typeof value==='boolean'||spec.type==='s'&&typeof value==='string')return spec;
	if('min' in spec&&typeof value==='number'&&Number.isFinite(value)&&value>=spec.min&&value<=spec.max&&(spec.type==='d'||Number.isInteger(value)))return spec;
	return undefined;
}
