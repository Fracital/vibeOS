// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-provider.c and
// thunar-sbr-plugin.c. The wasm build links thunar-sbr statically
// (wasm/xfce/thunar-wasm/build-thunar-wasm.sh:68-72), so it is the one
// ThunarxRenamerProvider thunarx_provider_factory_list_providers returns.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later; see THUNAR.LICENSE.
import type { ThunarxRenamer, ThunarxRenamerProvider } from './thunarx-renamer';
import { ThunarSbrCaseRenamer } from './thunar-sbr-case-renamer';
import { ThunarSbrDateRenamer } from './thunar-sbr-date-renamer';
import { ThunarSbrInsertRenamer } from './thunar-sbr-insert-renamer';
import { ThunarSbrNumberRenamer } from './thunar-sbr-number-renamer';
import { ThunarSbrRemoveRenamer } from './thunar-sbr-remove-renamer';
import { ThunarSbrReplaceRenamer } from './thunar-sbr-replace-renamer';

// ThunarSbrProvider
export class ThunarSbrProvider implements ThunarxRenamerProvider {
	// thunar_sbr_provider_get_renamers: g_list_prepend of replace, remove,
	// number, insert, case and date
	getRenamers():ThunarxRenamer[]{
		return [new ThunarSbrDateRenamer(),new ThunarSbrCaseRenamer(),new ThunarSbrInsertRenamer(),new ThunarSbrNumberRenamer(),new ThunarSbrRemoveRenamer(),new ThunarSbrReplaceRenamer()];
	}
}
