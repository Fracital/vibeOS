// Thunar 4.21.7 c5787ce8, thunar/thunar-renamer-pair.c.
// Copyright (c) 2005-2006 Benedikt Meurer <benny@xfce.org>
// GPL-2.0-or-later; see THUNAR.LICENSE.
import type { ThunarFile } from './thunar-file';

// ThunarRenamerPair: the file and the name it should get
export interface ThunarRenamerPair<F=ThunarFile> {file:F;name:string}

// thunar_renamer_pair_new and thunar_renamer_pair_copy
export const renamerPairNew=<F>(file:F,name:string):ThunarRenamerPair<F>=>({file,name});
export const renamerPairCopy=<F>(pair:ThunarRenamerPair<F>):ThunarRenamerPair<F>=>({file:pair.file,name:pair.name});
// thunar_renamer_pair_list_copy
export const renamerPairListCopy=<F>(list:readonly ThunarRenamerPair<F>[]):ThunarRenamerPair<F>[]=>list.map(renamerPairCopy);
// thunar_renamer_pair_compare_ascending and _descending: by the file names
// (thunar_file_compare_by_name, case sensitive)
export const renamerPairCompareAscending=<F>(compare:(a:F,b:F)=>number)=>(a:ThunarRenamerPair<F>,b:ThunarRenamerPair<F>)=>compare(a.file,b.file);
export const renamerPairCompareDescending=<F>(compare:(a:F,b:F)=>number)=>(a:ThunarRenamerPair<F>,b:ThunarRenamerPair<F>)=>-1*compare(a.file,b.file);
