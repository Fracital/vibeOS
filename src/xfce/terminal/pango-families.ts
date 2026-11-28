// The family list GtkFontChooser gets from pango_context_list_families on
// the fontconfig font map: pango 1.59.0 pango/pangofc-fontmap.c
// ensure_families and ensure_faces. The guest catalog (vgtk
// platform/choosers.ts, GuestFontService.list) holds the font files only;
// pango adds the four standard alias families itself.
// Copyright (C) 2000 Red Hat Software, Copyright (C) 2000 Tor Lillqvist
// SPDX-License-Identifier: LGPL-2.0-or-later
//
// Skipped: the FcFontSetList query and the variable flag (the catalog
// already groups faces by family; GtkFontChooser here has no variations).
import {FC_MONO,FC_PROPORTIONAL,type FontFace,type FontFamily} from '../../vgtk/platform/choosers.ts';

// is_alias_family
export function isAliasFamily(name:string):boolean {
	return ['cursive','fantasy','monospace','sans','serif','system-ui'].includes(name.toLowerCase());
}
// ensure_faces for an alias family: four synthesized faces, no font file
function aliasFaces(family:string,spacing:number):FontFace[] {
	return [['Regular',400],['Bold',700],['Italic',400],['Bold Italic',700]].map(([style,weight])=>
		({name:family+' '+style,style:String(style),weight:Number(weight),path:'',spacing}));
}
// compare_font_family_names: g_strcmp0, a byte order
const byteCompare=(a:string,b:string)=>{
	const x=new TextEncoder().encode(a),y=new TextEncoder().encode(b);
	for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];
	return x.length-y.length;
};
// ensure_families: the real families except alias names, then Sans,
// Serif, Monospace (FC_MONO, so pango_font_family_is_monospace) and
// System-ui, sorted by name
export function pangoFcFamilies(catalog:readonly FontFamily[]):FontFamily[] {
	const families:FontFamily[]=catalog.filter(f=>!isAliasFamily(f.name)).map(f=>({...f,faces:f.faces.map(face=>({...face}))}));
	for(const [name,spacing] of [['Sans',FC_PROPORTIONAL],['Serif',FC_PROPORTIONAL],['Monospace',FC_MONO],['System-ui',FC_PROPORTIONAL]] as const)
		families.push({name,faces:aliasFaces(name,spacing),monospace:spacing===FC_MONO});
	return families.sort((a,b)=>byteCompare(a.name,b.name));
}
