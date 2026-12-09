// Thunar 4.21.7 c5787ce8, thunar/thunar-preferences-dialog.c (the transform
// functions, thunar_preferences_dialog_init, _response and _configure),
// transform_enum_value_to_index and transform_index_to_enum_value
// (thunar-enum-types.c), transform_string_to_enum (thunar-gobject-extensions.c)
// and the enum classes they read. GPL-2.0-or-later; see THUNAR.LICENSE.
//
// Worker side, no widgets. thunar_preferences_dialog_init is translated into
// preferencesDialogSpec, a widget tree as data that
// thunar-preferences-dialog.view.ts builds on vgtk; every
// g_object_bind_property of the dialog is a PrefsBinding whose transfer
// functions run here, against the window's ThunarPreferences. The
// controller owns the dialogs a window shows and is driven by messages.
import type { ThunarPreferences, PreferenceName } from './thunar-preferences';
import type { CloneValue, ProgramMessage } from '../../vgtk/shell';
import type { XfconfValue } from '../../vgtk/platform/xfconfCache';
import { humanizeFileTime } from './thunar-util';
import { vfsIsUriSchemeSupported } from './thunar-gio-extensions';
import { thunarShortcutSections, type ThunarShortcutSection } from './thunar-action-entries';
import { showHelp, findProgramInPath, type HelpHost, type XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs';

// GEnumClass values in declaration order, aliases included, as
// thunar-enum-types.c registers them: [value_name, value]
type EnumClass = readonly (readonly [string, number])[];
export const enumClasses = {
	THUNAR_TYPE_DATE_STYLE: [['THUNAR_DATE_STYLE_SIMPLE', 0], ['THUNAR_DATE_STYLE_SHORT', 1], ['THUNAR_DATE_STYLE_LONG', 2], ['THUNAR_DATE_STYLE_YYYYMMDD', 3], ['THUNAR_DATE_STYLE_MMDDYYYY', 4], ['THUNAR_DATE_STYLE_DDMMYYYY', 5], ['THUNAR_DATE_STYLE_CUSTOM', 6], ['THUNAR_DATE_STYLE_CUSTOM_SIMPLE', 7], ['THUNAR_DATE_STYLE_ISO', 3]],
	THUNAR_TYPE_THUMBNAIL_MODE: [['THUNAR_THUMBNAIL_MODE_NEVER', 0], ['THUNAR_THUMBNAIL_MODE_ONLY_LOCAL', 1], ['THUNAR_THUMBNAIL_MODE_ALWAYS', 2]],
	// the class lists ALWAYS first although its value is the last one
	THUNAR_TYPE_PARALLEL_COPY_MODE: [['THUNAR_PARALLEL_COPY_MODE_ALWAYS', 4], ['THUNAR_PARALLEL_COPY_MODE_ONLY_LOCAL', 1], ['THUNAR_PARALLEL_COPY_MODE_ONLY_LOCAL_SAME_DEVICES', 2], ['THUNAR_PARALLEL_COPY_MODE_ONLY_LOCAL_IDLE_DEVICE', 3], ['THUNAR_PARALLEL_COPY_MODE_NEVER', 0]],
	THUNAR_TYPE_USE_PARTIAL_MODE: [['THUNAR_USE_PARTIAL_MODE_NEVER', 0], ['THUNAR_USE_PARTIAL_MODE_REMOTE', 1], ['THUNAR_USE_PARTIAL_MODE_ALWAYS', 2]],
	THUNAR_TYPE_VERIFY_FILE_MODE: [['THUNAR_VERIFY_FILE_MODE_NEVER', 0], ['THUNAR_VERIFY_FILE_MODE_REMOTE', 1], ['THUNAR_VERIFY_FILE_MODE_ALWAYS', 2]],
	THUNAR_TYPE_IMAGE_PREVIEW_MODE: [['THUNAR_IMAGE_PREVIEW_MODE_STANDALONE', 0], ['THUNAR_IMAGE_PREVIEW_MODE_EMBEDDED', 1]],
	THUNAR_TYPE_FILE_DRAG_MODE: [['THUNAR_FILE_DRAG_MODE_DISABLED', 0], ['THUNAR_FILE_DRAG_MODE_MENU_CONDITIONAL', 1], ['THUNAR_FILE_DRAG_MODE_MENU_ALWAYS', 2]],
	THUNAR_TYPE_ICON_SIZE: [['THUNAR_ICON_SIZE_16', 16], ['THUNAR_ICON_SIZE_24', 24], ['THUNAR_ICON_SIZE_32', 32], ['THUNAR_ICON_SIZE_48', 48], ['THUNAR_ICON_SIZE_64', 64], ['THUNAR_ICON_SIZE_96', 96], ['THUNAR_ICON_SIZE_128', 128], ['THUNAR_ICON_SIZE_160', 160], ['THUNAR_ICON_SIZE_192', 192], ['THUNAR_ICON_SIZE_256', 256], ['THUNAR_ICON_SIZE_512', 512], ['THUNAR_ICON_SIZE_1024', 1024], ['THUNAR_ICON_SIZE_SMALLEST', 16], ['THUNAR_ICON_SIZE_SMALLER', 24], ['THUNAR_ICON_SIZE_SMALL', 32], ['THUNAR_ICON_SIZE_NORMAL', 48], ['THUNAR_ICON_SIZE_LARGE', 64], ['THUNAR_ICON_SIZE_LARGER', 96], ['THUNAR_ICON_SIZE_LARGEST', 128], ['*', 48]],
	THUNAR_TYPE_RECURSIVE_SEARCH: [['THUNAR_RECURSIVE_SEARCH_LOCAL', 1], ['THUNAR_RECURSIVE_SEARCH_ALWAYS', 0], ['THUNAR_RECURSIVE_SEARCH_NEVER', 2]],
	THUNAR_TYPE_RECURSIVE_PERMISSIONS: [['THUNAR_RECURSIVE_PERMISSIONS_ASK', 0], ['THUNAR_RECURSIVE_PERMISSIONS_ALWAYS', 1], ['THUNAR_RECURSIVE_PERMISSIONS_NEVER', 2]],
	THUNAR_TYPE_EXECUTE_SHELL_SCRIPT: [['THUNAR_EXECUTE_SHELL_SCRIPT_NEVER', 0], ['THUNAR_EXECUTE_SHELL_SCRIPT_ALWAYS', 1], ['THUNAR_EXECUTE_SHELL_SCRIPT_ASK', 2]],
} as const satisfies Record<string, EnumClass>;
export type EnumType = keyof typeof enumClasses;

// transform_string_to_enum: the loop leaves the last value of the class when
// no name matches, so an unknown xfconf string reads as the last entry
export function enumFromString(type: EnumType, name: string): number {
	let value = 0;
	for (const [valueName, v] of enumClasses[type]) {
		value = v;
		if (valueName === name) break;
	}
	return value;
}
// value_transform_enum_string (gvaluetransform.c), which
// thunar_preferences_set_property uses before xfconf_channel_set_property:
// g_enum_get_value takes the first entry, a value without one prints as %d
export function enumToString(type: EnumType, value: number): string {
	return enumClasses[type].find(([, v]) => v === value)?.[0] ?? String(value);
}
// transform_enum_value_to_index: no break, so the last matching entry wins,
// and no match leaves the GBinding's zeroed gint
export function transformEnumValueToIndex(type: EnumType, value: number): number {
	let index = 0;
	enumClasses[type].forEach(([, v], n) => { if (v === value) index = n; });
	return index;
}
// transform_index_to_enum_value
export function transformIndexToEnumValue(type: EnumType, index: number): number | undefined {
	return enumClasses[type][index]?.[1];
}
// transform_icon_size_to_index: the first entry with the value
export function transformIconSizeToIndex(value: number): number {
	const index = enumClasses.THUNAR_TYPE_ICON_SIZE.findIndex(([, v]) => v === value);
	return index < 0 ? 0 : index;
}
// transform_index_to_icon_size
export function transformIndexToIconSize(index: number): number | undefined {
	return enumClasses.THUNAR_TYPE_ICON_SIZE[index]?.[1];
}
// transform_view_string_to_index: g_type_from_name of the three view types;
// any other name, "void" (G_TYPE_NONE) included, is Last Active View
export function transformViewStringToIndex(name: string): number {
	return name === 'ThunarIconView' ? 0 : name === 'ThunarDetailsView' ? 1 : name === 'ThunarCompactView' ? 2 : 3;
}
// transform_view_index_to_string
export function transformViewIndexToString(index: number): string {
	return index === 0 ? 'ThunarIconView' : index === 1 ? 'ThunarDetailsView' : index === 2 ? 'ThunarCompactView' : 'void';
}
// transform_uint64_to_string: g_strdup_printf ("%ld") of a guint64. long is
// 32 bits on wasm32 and va_arg reads the low word of the 64-bit argument,
// so the wasm build prints its low 32 bits as a signed number: 10GiB
// (0x280000000) becomes "-2147483648" and matches no row of the combo
export function transformUint64ToString(value: bigint): string {
	return String(BigInt.asIntN(32, value));
}
// transform_string_to_uint64: g_ascii_strtoull (string, NULL, 10), which
// saturates at G_MAXUINT64 and negates a leading minus modulo 2^64
export function transformStringToUint64(text: string): bigint {
	const match = /^[\t\n\v\f\r ]*([+-]?)([0-9]*)/.exec(text);
	if (!match?.[2]) return 0n;
	const max = 18446744073709551615n;
	let value = BigInt(match[2]);
	if (value > max) return max;
	if (match[1] === '-') value = BigInt.asUintN(64, -value);
	return value;
}

// How a widget property is bound to a preference. kind names the transfer:
// plain GValue transforms (boolean, number, string, enum-active: an enum
// bound to "active" through the int transform), transform_enum_value_to_index
// on indexType (enum-index), the icon size and view transforms, and the
// uint64 to "active-id" pair.
export type PrefsBindKind = 'boolean' | 'number' | 'string' | 'enum-active' | 'enum-index' | 'icon-size' | 'view' | 'uint64-id';
export interface PrefsBinding {property: PreferenceName; kind: PrefsBindKind; enumType?: EnumType; indexType?: EnumType}
export type PrefsWidgetValue = boolean | number | string;

// the source to target transfer of a binding, from the current preference
export function bindingToWidget(preferences: Pick<ThunarPreferences, 'getProperty'>, binding: PrefsBinding): PrefsWidgetValue {
	const value = preferences.getProperty<unknown>(binding.property);
	switch (binding.kind) {
		case 'boolean': return Boolean(value);
		case 'number': return Number(value);
		case 'string': return String(value ?? '');
		case 'enum-active': return enumFromString(binding.enumType!, String(value));
		case 'enum-index': return transformEnumValueToIndex(binding.indexType!, enumFromString(binding.enumType!, String(value)));
		case 'icon-size': return transformIconSizeToIndex(enumFromString('THUNAR_TYPE_ICON_SIZE', String(value)));
		case 'view': return transformViewStringToIndex(String(value));
		case 'uint64-id': return transformUint64ToString(typeof value === 'bigint' ? value : 0n);
	}
}
// the target to source transfer: the value g_object_set_property hands to
// thunar_preferences_set_property, in the form ThunarPreferences.set stores;
// undefined when the transform has nothing to set
export function bindingFromWidget(binding: PrefsBinding, value: unknown): XfconfValue | undefined {
	switch (binding.kind) {
		case 'boolean': return typeof value === 'boolean' ? value : undefined;
		// gdouble to gint and guint is a C cast, which truncates
		case 'number': return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
		case 'string': return typeof value === 'string' ? value : undefined;
		case 'enum-active': return typeof value === 'number' && value >= 0 ? enumToString(binding.enumType!, value) : undefined;
		case 'enum-index': {
			if (typeof value !== 'number') return undefined;
			const enumValue = transformIndexToEnumValue(binding.indexType!, value);
			return enumValue === undefined ? undefined : enumToString(binding.enumType!, enumValue);
		}
		case 'icon-size': {
			if (typeof value !== 'number') return undefined;
			const size = transformIndexToIconSize(value);
			return size === undefined ? undefined : enumToString('THUNAR_TYPE_ICON_SIZE', size);
		}
		case 'view': return typeof value === 'number' ? transformViewIndexToString(value) : undefined;
		case 'uint64-id': return typeof value === 'string' ? transformStringToUint64(value) : undefined;
	}
}

// The widget tree of thunar_preferences_dialog_init. A label with mnemonic
// set is gtk_label_new_with_mnemonic; mnemonicWidget is
// gtk_label_set_mnemonic_widget and a11yFor thunar_gtk_label_set_a11y_relation.
// sensitiveFrom is a G_BINDING_SYNC_CREATE binding to "sensitive" from a
// preference or from another widget's "active". visibleWhen is the
// "changed" handler of a combo (on_date_format_changed,
// on_execute_shell_scripts_changed); visible is the state before it runs.
export type PrefsSensitiveSource = {property: PreferenceName} | {widget: string};
export interface PrefsCommon {id?: string; tooltip?: string; hexpand?: boolean; halign?: 'start'; marginStart?: number; marginTop?: number; marginBottom?: number; sensitive?: boolean; sensitiveFrom?: PrefsSensitiveSource}
export type PrefsWidgetSpec = PrefsCommon & (
	| {type: 'check'; label: string; bind: PrefsBinding}
	| {type: 'radio'; label: string; group?: string; bind: PrefsBinding; invert?: boolean; oneWay?: boolean}
	| {type: 'label'; label: string; mnemonic?: boolean; markup?: boolean; xalign?: number; yalign?: number; attributes?: 'bold' | 'small-italic'; mnemonicWidget?: string; a11yFor?: string; activateLink?: 'configure' | 'uri'}
	| {type: 'combo'; items: readonly (readonly [id: string | null, text: string])[]; bind: PrefsBinding; bindProperty: 'active' | 'active-id'}
	| {type: 'spin'; lower: number; upper: number; step: number; bind: PrefsBinding}
	| {type: 'scale'; lower: number; upper: number; step: number; drawValue: boolean; marks: readonly number[]; bind: PrefsBinding}
	| {type: 'entry'; bind: PrefsBinding; visible: boolean; visibleWhen: {combo: string; active: readonly number[]}}
	| {type: 'image'; iconName: string; pixelSize: number; visible: boolean; visibleWhen: {combo: string; notActive: readonly number[]}}
	| {type: 'box'; orientation: 'horizontal' | 'vertical'; spacing: number; homogeneous?: boolean; children: readonly {child: PrefsWidgetSpec; expand: boolean; fill: boolean}[]}
	| {type: 'grid'; columnSpacing: number; rowSpacing: number; columnHomogeneous?: boolean; cells: readonly {child: PrefsWidgetSpec; left: number; top: number; width: number; height: number}[]}
	| {type: 'infobar'; borderWidth: number; messageType: 'warning'; child: PrefsWidgetSpec}
	| {type: 'shortcuts'; sections: readonly ThunarShortcutSection[]; accels: Readonly<Record<string, string>>}
);
// a GtkFrame packed into the page vbox; label is its bold label widget
export interface PrefsFrameSpec {label?: string; shadow: 'none' | 'in'; expand: boolean; child: PrefsWidgetSpec}
export interface PrefsPageSpec {label: string; borderWidth: number; spacing: number; frames: readonly PrefsFrameSpec[]}
export interface PrefsDialogSpec {
	title: string; iconName: string; resizable: boolean; notebookBorderWidth: number;
	// xfce_titled_dialog_add_action_widget: label, icon, response, in packing order
	buttons: readonly (readonly [label: string, iconName: string, response: number])[];
	pages: readonly PrefsPageSpec[];
	// thunar_preferences_dialog_new with a parent centers the dialog on it
	centerOnParent: boolean;
}
export const GTK_RESPONSE_CLOSE = -7, GTK_RESPONSE_HELP = -11;

// What thunar_preferences_dialog_init reads from the runtime besides the
// preferences: the GVfs checks, the date samples and the window list.
export interface PrefsDialogEnvironment {
	// thunar_g_vfs_is_uri_scheme_supported for trash, computer and sftp
	trash: boolean; computer: boolean; sftp: boolean;
	// thunar_g_vfs_metadata_is_supported
	metadata: boolean;
	// thunar_util_humanize_file_time (time (NULL), style, NULL) for SIMPLE to DDMMYYYY
	dateFormats: readonly string[];
	// thunar_application_get_windows () != NULL, with the accel map paths
	// the editor reads (gtk_accel_map_lookup_entry)
	shortcuts: {sections: readonly ThunarShortcutSection[]; accels: Readonly<Record<string, string>>} | null;
	centerOnParent: boolean;
}

const bool = (property: PreferenceName): PrefsBinding => ({property, kind: 'boolean'});
// gtk_grid_new with the spacing and margins every frame of the dialog uses
function grid(cells: {child: PrefsWidgetSpec; left: number; top: number; width?: number; height?: number}[], columnHomogeneous = false): PrefsWidgetSpec {
	return {type: 'grid', columnSpacing: 12, rowSpacing: 6, marginTop: 6, marginStart: 12, ...(columnHomogeneous ? {columnHomogeneous} : {}), cells: cells.map(cell => ({width: 1, height: 1, ...cell}))};
}
// g_object_new (GTK_TYPE_FRAME, "border-width", 0, "shadow-type", GTK_SHADOW_NONE)
// packed FALSE, TRUE, with a bold label (thunar_pango_attr_list_bold)
const frame = (label: string, child: PrefsWidgetSpec): PrefsFrameSpec => ({label, shadow: 'none', expand: false, child});
const iconSizes = ['16px', '24px', '32px', '48px', '64px', '96px', '128px', '160px', '192px', '256px', '512px', '1024px'];
const texts = (items: readonly string[]) => items.map(text => [null, text] as const);

// thunar_preferences_dialog_init
export function preferencesDialogSpec(env: PrefsDialogEnvironment): PrefsDialogSpec {
	const pages: PrefsPageSpec[] = [];
	// the notebook pages: a vbox with border-width 12 and spacing 18
	const page = (label: string, frames: PrefsFrameSpec[]) => pages.push({label, borderWidth: 12, spacing: 18, frames});

	/* Display */
	// the Window Settings grid fills rows 0 and 1; the View Settings grid
	// starts with row still at 1, which GtkGrid shows without a gap
	let row = 0;
	const windowSettings = grid([
		{child: {type: 'check', label: 'Use custom window decorations (only applied to new windows)', bind: bool('misc-use-csd'), tooltip: 'Use custom, client-side window decorations instead of global, server-side ones. - Only applied to new Thunar windows'}, left: 0, top: row++},
		{child: {type: 'check', label: 'Use current folder icon as window icon', bind: bool('misc-change-window-icon'), tooltip: 'Select this option to use the current folder icon as window icon'}, left: 0, top: row},
	]);
	const viewSettings = grid([
		{child: {type: 'label', label: 'View _new folders using:', mnemonic: true, xalign: 0, mnemonicWidget: 'default-view', a11yFor: 'default-view'}, left: 0, top: row},
		{child: {type: 'combo', id: 'default-view', items: texts(['Icon View', 'List View', 'Compact View', 'Last Active View']), bind: {property: 'default-view', kind: 'view'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		// without GVfs metadata the button is unset, which the binding writes
		// back to the preference, and made insensitive (PrefsController.open)
		{child: {type: 'check', label: '_Remember view settings for each folder', bind: bool('misc-directory-specific-settings'), hexpand: true,
			...(env.metadata ? {tooltip: 'Select this option to remember view type, zoom level and sort settings individually for each folder'} : {tooltip: 'gvfs metadata support is required', sensitive: false})}, left: 0, top: row++},
		{child: {type: 'check', label: 'Show file size in binary format', bind: bool('misc-file-size-binary'), tooltip: 'Select this option to show file size in binary format instead of decimal.', hexpand: true}, left: 0, top: row},
	]);
	row = 0;
	const thumbnails = grid([
		{child: {type: 'label', label: 'Show thumbnails:', mnemonic: true, xalign: 0, mnemonicWidget: 'thumbnail-mode', a11yFor: 'thumbnail-mode'}, left: 0, top: row},
		{child: {type: 'combo', id: 'thumbnail-mode', items: texts(['Never', 'Local Files Only', 'Always']), bind: {property: 'misc-thumbnail-mode', kind: 'enum-index', enumType: 'THUNAR_TYPE_THUMBNAIL_MODE', indexType: 'THUNAR_TYPE_THUMBNAIL_MODE'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		{child: {type: 'label', label: 'Only show thumbnails for files smaller than:', mnemonic: true, xalign: 0, mnemonicWidget: 'thumbnail-max-file-size', a11yFor: 'thumbnail-max-file-size'}, left: 0, top: row},
		{child: {type: 'combo', id: 'thumbnail-max-file-size', items: [['524288', '512KiB'], ['1048576', '1MiB'], ['10485760', '10MiB'], ['104857600', '100MiB'], ['1073741824', '1GiB'], ['10737418240', '10GiB'], ['0', 'Unlimited']], bind: {property: 'misc-thumbnail-max-file-size', kind: 'uint64-id'}, bindProperty: 'active-id', hexpand: true}, left: 1, top: row++},
		{child: {type: 'check', label: 'Draw frames around thumbnails', bind: bool('misc-thumbnail-draw-frames'), tooltip: 'Select this option to draw black frames around thumbnails.', hexpand: true}, left: 0, top: row},
	]);
	row = 0;
	const iconView = grid([
		{child: {type: 'check', label: '_Text beside icons', bind: bool('misc-text-beside-icons'), tooltip: 'Select this option to place the icon captions for items beside the icon rather than below the icon.', hexpand: true}, left: 0, top: row},
	]);
	// row is not reset for the Date grid; it is still 0
	const date = grid([
		{child: {type: 'label', label: '_Format:', mnemonic: true, mnemonicWidget: 'date-style', a11yFor: 'date-style'}, left: 0, top: row},
		{child: {type: 'combo', id: 'date-style', items: texts([...env.dateFormats, 'Custom', 'Today / Custom']), bind: {property: 'misc-date-style', kind: 'enum-active', enumType: 'THUNAR_TYPE_DATE_STYLE'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		// on_date_format_changed; the entry is only shown at creation for the
		// two custom styles (THUNAR_DATE_STYLE_CUSTOM, _CUSTOM_SIMPLE)
		{child: {type: 'entry', bind: {property: 'misc-date-custom-style', kind: 'string'}, visible: false, visibleWhen: {combo: 'date-style', active: [6, 7]},
			tooltip: 'Custom date format to apply.\n\nThe most common specifiers are:\n%d day of month\n%m month\n%Y year including century\n%H hour\n%M minute\n%S second\n\nFor a complete list, search \'Glib.DateTime.format\'.'}, left: 1, top: row},
	]);
	page('Display', [frame('Window Settings', windowSettings), frame('View Settings', viewSettings), frame('Thumbnails', thumbnails), frame('Icon View', iconView), frame('Date', date)]);

	/* Side Pane */
	// the warning and error rows: a label and a spin button with a "%" label,
	// all insensitive while the usage bar is off
	const usageBar = {property: 'shortcuts-disk-space-usage-bar'} as const;
	const percentRow = (label: string, id: string, property: PreferenceName, top: number) => [
		{child: {type: 'label', label, mnemonic: true, sensitiveFrom: usageBar, marginStart: 24, xalign: 0, mnemonicWidget: id, a11yFor: id} as PrefsWidgetSpec, left: 0, top},
		{child: {type: 'box', orientation: 'horizontal', spacing: 5, children: [
			{child: {type: 'spin', id, lower: 0, upper: 100, step: 1, sensitiveFrom: usageBar, bind: {property, kind: 'number'}, tooltip: 'Set the value to 0 to disable progress bar color changing', halign: 'start'}, expand: false, fill: false},
			{child: {type: 'label', label: '%', sensitiveFrom: usageBar, xalign: 0}, expand: false, fill: false},
		]} as PrefsWidgetSpec, left: 1, top},
	];
	row = 0;
	const shortcutsPane = grid([
		{child: {type: 'label', label: '_Icon Size:', mnemonic: true, xalign: 0, mnemonicWidget: 'shortcuts-icon-size', a11yFor: 'shortcuts-icon-size'}, left: 0, top: row},
		{child: {type: 'combo', id: 'shortcuts-icon-size', items: texts(iconSizes), bind: {property: 'shortcuts-icon-size', kind: 'icon-size'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		{child: {type: 'check', label: 'Show icon _emblems', bind: bool('shortcuts-icon-emblems'), tooltip: 'Select this option to display icon emblems in the shortcuts pane for all folders for which emblems have been defined in the folders properties dialog.', hexpand: true}, left: 0, top: row++, width: 2},
		{child: {type: 'check', label: 'Show disk space _usage bar', bind: bool('shortcuts-disk-space-usage-bar'), hexpand: true}, left: 0, top: row++, width: 2},
		...percentRow('Use warning color when used disk space exceeds:', 'usage-warning', 'shortcuts-disk-space-usage-warning-percent', row++),
		...percentRow('Use error color when used disk space exceeds:', 'usage-error', 'shortcuts-disk-space-usage-error-percent', row),
	]);
	row = 0;
	const treePane = grid([
		{child: {type: 'label', label: 'Icon _Size:', mnemonic: true, mnemonicWidget: 'tree-icon-size', a11yFor: 'tree-icon-size'}, left: 0, top: row},
		{child: {type: 'combo', id: 'tree-icon-size', items: texts(iconSizes), bind: {property: 'tree-icon-size', kind: 'icon-size'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		{child: {type: 'check', label: 'Show icon e_mblems', bind: bool('tree-icon-emblems'), tooltip: 'Select this option to display icon emblems in the tree pane for all folders for which emblems have been defined in the folders properties dialog.', hexpand: true}, left: 0, top: row, width: 2},
	]);
	row = 0;
	const iconStyle = grid([
		{child: {type: 'check', label: 'Use symbolic folder icons', bind: bool('misc-symbolic-icons-in-sidepane'), tooltip: 'Select this option to use symbolic folder icons instead of regular ones.', hexpand: true}, left: 0, top: row, width: 2},
	]);
	row = 0;
	const imagePreview = grid([
		{child: {type: 'label', label: 'Image Preview Mode:', mnemonic: true, xalign: 0, mnemonicWidget: 'image-preview-mode', a11yFor: 'image-preview-mode', tooltip: '- Standalone: Image Preview uses a separate pane\n- Embedded: Image Preview is embedded in the left sidepane\n'}, left: 0, top: row},
		// the binding passes thunar_verify_file_get_type, not the image preview
		// mode type; both classes have the values 0 and 1 at indexes 0 and 1
		{child: {type: 'combo', id: 'image-preview-mode', items: texts(['Standalone', 'Embedded']), bind: {property: 'misc-image-preview-mode', kind: 'enum-index', enumType: 'THUNAR_TYPE_IMAGE_PREVIEW_MODE', indexType: 'THUNAR_TYPE_VERIFY_FILE_MODE'}, bindProperty: 'active', hexpand: true}, left: 1, top: row},
	]);
	page('Side Pane', [frame('Shortcuts Pane', shortcutsPane), frame('Tree Pane', treePane), frame('Icon Style', iconStyle), frame('Image Preview', imagePreview)]);

	/* Behavior */
	row = 0;
	const smallItalic = (label: string, xalign?: number): PrefsWidgetSpec => ({type: 'label', label, attributes: 'small-italic', ...(xalign === undefined ? {} : {xalign})});
	const mouse = grid([
		// both radio buttons follow misc-single-click; only the first writes it
		{child: {type: 'radio', id: 'single-click', group: 'click', label: '_Single click to activate items', bind: bool('misc-single-click'), hexpand: true}, left: 0, top: row++},
		{child: {type: 'box', orientation: 'vertical', spacing: 0, hexpand: true, marginStart: 12, marginBottom: 6, sensitiveFrom: {widget: 'single-click'}, children: [
			{child: {type: 'label', label: 'Specify the d_elay before an item gets selected\nwhen the mouse pointer is paused over it:', mnemonic: true, xalign: 0, yalign: 0, mnemonicWidget: 'single-click-timeout', a11yFor: 'single-click-timeout'}, expand: false, fill: false},
			{child: {type: 'scale', id: 'single-click-timeout', lower: 0, upper: 2000, step: 100, drawValue: false, marginTop: 6, marks: [0, 1000, 2000], bind: {property: 'misc-single-click-timeout', kind: 'number'},
				tooltip: 'When single-click activation is enabled, pausing the mouse pointer over an item will automatically select that item after the chosen delay. You can disable this behavior by moving the slider to the left-most position. This behavior may be useful when single clicks activate items, and you want only to select the item without activating it.'}, expand: false, fill: false},
			{child: {type: 'box', orientation: 'horizontal', spacing: 6, homogeneous: true, children: [
				{child: smallItalic('Disabled', 0), expand: true, fill: true},
				{child: smallItalic('Medium'), expand: true, fill: true},
				{child: smallItalic('Long', 1), expand: true, fill: true},
			]}, expand: false, fill: false},
		]}, left: 0, top: row++},
		{child: {type: 'radio', group: 'click', label: '_Double click to activate items', bind: bool('misc-single-click'), invert: true, oneWay: true, hexpand: true}, left: 0, top: row++},
		{child: {type: 'label', label: '_File Drag and Drop behavior:', mnemonic: true, xalign: 0, mnemonicWidget: 'file-drag-mode', a11yFor: 'file-drag-mode'}, left: 0, top: row},
		{child: {type: 'combo', id: 'file-drag-mode', items: texts(['Disabled', 'Show menu only on Right Click', 'Always show menu']), bind: {property: 'misc-file-drag-mode', kind: 'enum-index', enumType: 'THUNAR_TYPE_FILE_DRAG_MODE', indexType: 'THUNAR_TYPE_FILE_DRAG_MODE'}, bindProperty: 'active', hexpand: true,
			tooltip: 'Disabled:\n\t- Ignore file dragging.\nShow menu only on Right Click:\n\t- Left click + drag:\n\t\tTo same drive: Move\n\t\tTo different drive: Copy\n\t- Right click + drag:\n\t\tShow a menu to select an action.\nAlways show menu:\n\t- Show a menu to select an action.\n\nKeyboard-shortcuts to select the action ahead of the drop:\n\t- [Ctrl]: Copy\n\t- [Shift]: Move\n\t- [Ctrl]+[Shift]: Create a Link'}, left: 1, top: row},
	]);
	row = 0;
	const tabs = grid([
		{child: {type: 'check', label: 'Open folders in new tabs on middle click', bind: bool('misc-middle-click-in-tab'), tooltip: 'Select this option to open a new tab on middle click instead of a new window'}, left: 0, top: row++},
		{child: {type: 'check', label: 'Open new thunar instances as tabs', bind: bool('misc-open-new-window-as-tab'), tooltip: 'Select this option to open new thunar instances as tabs in an existing thunar window', hexpand: true}, left: 0, top: row++},
		{child: {type: 'check', label: 'Show full directory paths in tab titles', bind: bool('misc-full-path-in-tab-title'), tooltip: 'Select this option to show the full directory path in the tab title instead of only the directory name'}, left: 0, top: row++},
		{child: {type: 'check', label: 'Restore tabs on startup', bind: bool('last-restore-tabs'), tooltip: 'Select this option to restore your tabs as they were last time you used Thunar', hexpand: true}, left: 0, top: row},
	]);
	const behavior = [frame('Mouse Interactions', mouse), frame('Tabs and Windows', tabs)];
	if (env.trash) {
		row = 0;
		behavior.push(frame('Context Menu', grid([
			{child: {type: 'check', label: 'Show action to permanently delete files and folders', bind: bool('misc-show-delete-action'), tooltip: 'Select this option to show the \'Delete\' action in the context menu', hexpand: true}, left: 0, top: row},
		])));
	}
	page('Behavior', behavior);

	/* Advanced */
	row = 0;
	const transfer = grid([
		{child: {type: 'label', label: 'Transfer files in parallel:', mnemonic: true, xalign: 0, mnemonicWidget: 'parallel-copy-mode', a11yFor: 'parallel-copy-mode',
			tooltip: 'Indicates the behavior during multiple copies:\n- Always: all copies are done simultaneously\n- Local Files Only: simultaneous copies for local (not remote, not attached) files\n- Local Files Only (Same Devices): if all files are local but on different devices (disks, mount points), copies will be sequential\n- Local Files Only (Idle Devices): if all files are local but on busy devices (disks, mount points), copies will be sequential\n- Never: all copies are done sequentially'}, left: 0, top: row},
		{child: {type: 'combo', id: 'parallel-copy-mode', items: texts(['Always', 'Local Files Only', 'Local Files Only (Same Devices)', 'Local Files Only (Idle Devices)', 'Never']), bind: {property: 'misc-parallel-copy-mode', kind: 'enum-index', enumType: 'THUNAR_TYPE_PARALLEL_COPY_MODE', indexType: 'THUNAR_TYPE_PARALLEL_COPY_MODE'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		{child: {type: 'label', label: 'Use intermediate file on copy:', mnemonic: true, xalign: 0, mnemonicWidget: 'transfer-use-partial', a11yFor: 'transfer-use-partial',
			tooltip: 'Use intermediate file \'*.partial~\' to copy files. This will prevent fragmented files. The new file will only be shown after the copy was successfully finished.'}, left: 0, top: row},
		// the value nicks of ThunarUsePartialMode and ThunarVerifyFileMode
		{child: {type: 'combo', id: 'transfer-use-partial', items: texts(['Never', 'Only For Remote Location', 'Always']), bind: {property: 'misc-transfer-use-partial', kind: 'enum-index', enumType: 'THUNAR_TYPE_USE_PARTIAL_MODE', indexType: 'THUNAR_TYPE_USE_PARTIAL_MODE'}, bindProperty: 'active', hexpand: true}, left: 1, top: row++},
		{child: {type: 'label', label: 'Verify file contents on copy:', mnemonic: true, xalign: 0, mnemonicWidget: 'transfer-verify-file', a11yFor: 'transfer-verify-file',
			tooltip: 'Compare contents of original file and copy in order to detect corruption. While this will attempt to compare the actual contents that are on the destination media, Thunar may be unable to bypass filesystem caches, so this comparison may not detect all instances of corruption. Enabling this option will increase copy time.'}, left: 0, top: row},
		{child: {type: 'combo', id: 'transfer-verify-file', items: texts(['Never', 'Only For Remote Location', 'Always']), bind: {property: 'misc-transfer-verify-file', kind: 'enum-index', enumType: 'THUNAR_TYPE_VERIFY_FILE_MODE', indexType: 'THUNAR_TYPE_VERIFY_FILE_MODE'}, bindProperty: 'active', hexpand: true}, left: 1, top: row},
	], true);
	row = 0;
	const search = grid([
		{child: {type: 'label', label: 'Include subfolders:', mnemonic: true, xalign: 0, mnemonicWidget: 'recursive-search', a11yFor: 'recursive-search'}, left: 0, top: row},
		{child: {type: 'combo', id: 'recursive-search', items: texts(['Always', 'Local Files Only', 'Never']), bind: {property: 'misc-recursive-search', kind: 'enum-active', enumType: 'THUNAR_TYPE_RECURSIVE_SEARCH'}, bindProperty: 'active', hexpand: true}, left: 1, top: row},
	], true);
	row = 0;
	const permissions = grid([
		{child: {type: 'label', label: 'When changing the permissions of a folder, you\ncan also apply the changes to the contents of the\nfolder. Select the default behavior below:', mnemonic: true, xalign: 0, yalign: 0, a11yFor: 'recursive-permissions'}, left: 0, top: row++},
		// no gtk_label_set_mnemonic_widget for this pair
		{child: {type: 'combo', id: 'recursive-permissions', items: texts(['Ask every time', 'Apply to Folder and Contents', 'Apply to Folder Only']), bind: {property: 'misc-recursive-permissions', kind: 'enum-active', enumType: 'THUNAR_TYPE_RECURSIVE_PERMISSIONS'}, bindProperty: 'active', hexpand: true}, left: 0, top: row},
	]);
	row = 0;
	const security = grid([
		{child: {type: 'label', label: 'Execute shell scripts:', mnemonic: true, xalign: 0, mnemonicWidget: 'exec-shell-scripts', a11yFor: 'exec-shell-scripts'}, left: 0, top: row},
		{child: {type: 'box', orientation: 'horizontal', spacing: 6, children: [
			{child: {type: 'combo', id: 'exec-shell-scripts', items: texts(['Never', 'Always', 'Ask every time']), bind: {property: 'misc-exec-shell-scripts-by-default', kind: 'enum-active', enumType: 'THUNAR_TYPE_EXECUTE_SHELL_SCRIPT'}, bindProperty: 'active', hexpand: true}, expand: false, fill: true},
			// on_execute_shell_scripts_changed is connected after the binding
			// synced, so the image starts shown whatever the setting
			{child: {type: 'image', iconName: 'dialog-warning', pixelSize: 16, tooltip: 'Allowing untrusted programs to run presents a security risk to your system.', visible: true, visibleWhen: {combo: 'exec-shell-scripts', notActive: [0]}}, expand: false, fill: false},
		]}, left: 1, top: row},
	], true);
	row = 0;
	const volumes = grid([
		{child: {type: 'check', id: 'volume-management', label: 'Enable _volume management', bind: bool('misc-volume-management'), hexpand: true}, left: 0, top: row++},
		{child: {type: 'label', label: '<a href="volman-config:">Configure</a> the management of removable drives,\ndevices and media.', markup: true, xalign: 0, sensitiveFrom: {widget: 'volume-management'}, activateLink: 'configure', hexpand: true}, left: 0, top: row},
	]);
	const advanced = [frame('File Transfer', transfer), frame('Search', search), frame('Folder Permissions', permissions), frame('Security', security), frame('Volume Management', volumes)];
	// check the most important gvfs-backends, and inform if they are missing or active
	if (!env.trash || !env.computer || !env.sftp) {
		advanced.push(frame('Missing dependencies', {type: 'infobar', borderWidth: 12, messageType: 'warning', child: {type: 'label', markup: true, activateLink: 'uri',
			label: 'It looks like <a href="https://wiki.gnome.org/Projects/gvfs">gvfs</a> is not available.\nImportant features including trash support,\nremovable media and remote location browsing\nwill not work. <a href="https://docs.xfce.org/xfce/thunar/unix-filesystem#gnome_virtual_file_system">[Read more]</a>'}}));
	} else {
		advanced.push(frame('Virtual Filesystem (GVfs)', {type: 'infobar', borderWidth: 12, messageType: 'info', child: {type: 'label', markup: true, activateLink: 'uri',
			label: '<a href="https://wiki.gnome.org/Projects/gvfs">GVfs</a> is active.\nTrash support, file metadata (highlights and emblems),\nand removable/remote device mounts are enabled.'}}));
	}
	page('Advanced', advanced);

	/* Shortcuts */
	// the accel map is set up by thunar-window.c, so the editor needs a window
	const shortcuts: PrefsWidgetSpec = env.shortcuts
		? {type: 'shortcuts', sections: env.shortcuts.sections, accels: env.shortcuts.accels}
		: {type: 'label', label: 'The Shortcuts Editor requires a Thunar window to be present.'};
	pages.push({label: 'Shortcuts', borderWidth: 12, spacing: 18, frames: [{shadow: 'in', expand: true, child: shortcuts}]});

	return {
		title: 'Thunar Preferences', iconName: 'org.xfce.thunar', resizable: false, notebookBorderWidth: 6,
		buttons: [['_Close', 'window-close-symbolic', GTK_RESPONSE_CLOSE], ['_Help', 'help-browser', GTK_RESPONSE_HELP]],
		pages, centerOnParent: env.centerOnParent,
	};
}

// every binding in a spec, by preference
export function specBindings(spec: PrefsDialogSpec): Map<PreferenceName, PrefsBinding> {
	const bindings = new Map<PreferenceName, PrefsBinding>();
	const walk = (widget: PrefsWidgetSpec): void => {
		if ('bind' in widget && !('oneWay' in widget && widget.oneWay)) bindings.set(widget.bind.property, widget.bind);
		if (widget.sensitiveFrom && 'property' in widget.sensitiveFrom && !bindings.has(widget.sensitiveFrom.property)) bindings.set(widget.sensitiveFrom.property, bool(widget.sensitiveFrom.property));
		if (widget.type === 'box') widget.children.forEach(c => walk(c.child));
		else if (widget.type === 'grid') widget.cells.forEach(c => walk(c.child));
		else if (widget.type === 'infobar') walk(widget.child);
	};
	for (const p of spec.pages) for (const f of p.frames) walk(f.child);
	return bindings;
}

// the values every binding of the dialog shows, by preference
export function bindingValues(preferences: Pick<ThunarPreferences, 'getProperty'>, bindings: ReadonlyMap<PreferenceName, PrefsBinding>, only?: string): Record<string, PrefsWidgetValue> {
	const values: Record<string, PrefsWidgetValue> = {};
	for (const [name, binding] of bindings) if (only === undefined || only === name) values[name] = bindingToWidget(preferences, binding);
	return values;
}

// The services the dialogs use. The accel map is GTK's process-global
// gtk_accel_map: path to accelerator name, for paths changed in this process.
export interface PrefsControllerOptions {
	preferences: ThunarPreferences;
	send(type: string, payload?: CloneValue): void;
	launcher: {spawn(argv: string[], options?: {cwd?: string; env?: Record<string, string>}): Promise<number>; openUri(uri: string): Promise<void>};
	fs: {readFile(path: string): Promise<Uint8Array>; writeFileAtomic(path: string, data: Uint8Array): Promise<void>; mkdir(path: string, recursive?: boolean): Promise<void>; stat(path: string): Promise<{directory: boolean; executable?: boolean}>};
	env: Readonly<Record<string, string | undefined>>;
	accelMap: Map<string, string>;
	// g_vfs_get_supported_uri_schemes and thunar_g_vfs_metadata_is_supported;
	// the wasm runtime has GIO without GVfs: only "file", no metadata
	supportedSchemes?: readonly string[];
	metadataSupported?: boolean;
	// time (NULL), in milliseconds
	now?(): number;
	// an application request (D-Bus DisplayPreferencesDialog) is answered
	appDone?(token: number): void;
}

const encoder = new TextEncoder(), decoder = new TextDecoder();
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

// The preferences dialogs of one window. thunar_window_action_preferences
// and thunar_dbus_service_display_preferences_dialog each allocate a new
// dialog; nothing keeps them unique.
export class ThunarPreferencesDialogs {
	private readonly options: PrefsControllerOptions;
	private readonly dialogs = new Map<number, Map<PreferenceName, PrefsBinding>>();
	private readonly questions = new Map<number, {resolve(response: number): void; toggled?(active: boolean): void}>();
	private signals: number[] = [];
	private serial = 0;
	private disposed = false;
	constructor(options: PrefsControllerOptions) { this.options = options; }

	// thunar_preferences_dialog_init's view of the runtime
	environment(centerOnParent: boolean): PrefsDialogEnvironment {
		const schemes = this.options.supportedSchemes ?? ['file', 'trash', 'computer', 'sftp', 'gdrive', 'mtp', 'disk', 'gocryptfs'];
		const now = Math.floor((this.options.now?.() ?? Date.now()) / 1000) * 1000;
		const styles = ['SIMPLE', 'SHORT', 'LONG', 'YYYYMMDD', 'MMDDYYYY', 'DDMMYYYY'];
		const accels: Record<string, string> = {};
		for (const section of thunarShortcutSections) for (const entry of section.entries) {
			if (entry.path) accels[entry.path] = this.options.accelMap.get(entry.path) ?? entry.defaultAccel;
		}
		return {
			trash: vfsIsUriSchemeSupported('trash', schemes), computer: vfsIsUriSchemeSupported('computer', schemes), sftp: vfsIsUriSchemeSupported('sftp', schemes),
			metadata: this.options.metadataSupported ?? true,
			dateFormats: styles.map(style => humanizeFileTime(now, 'THUNAR_DATE_STYLE_' + style, null, new Date(now))),
			// a dialog always runs through a ThunarWindow here
			shortcuts: {sections: thunarShortcutSections, accels},
			centerOnParent,
		};
	}

	// thunar_preferences_dialog_new and gtk_widget_show
	async open(centerOnParent: boolean): Promise<number> {
		const {preferences, send} = this.options;
		const env = this.environment(centerOnParent);
		const spec = preferencesDialogSpec(env);
		const bindings = specBindings(spec);
		// thunar_preferences_dialog_init: gtk_toggle_button_set_active (FALSE)
		// on the bound button writes FALSE through the binding
		if (!env.metadata && preferences.getProperty<boolean>('misc-directory-specific-settings'))
			await preferences.set('misc-directory-specific-settings', false);
		const id = ++this.serial;
		this.dialogs.set(id, bindings);
		this.watch();
		send('preferences-dialog', {id, spec, values: bindingValues(preferences, bindings)} as unknown as CloneValue);
		return id;
	}

	// GBinding's notify handlers: one connection per bound preference while a
	// dialog is open; every dialog of the window gets the new value
	private watch(): void {
		if (this.signals.length) return;
		const names = new Set<PreferenceName>();
		for (const bindings of this.dialogs.values()) for (const name of bindings.keys()) names.add(name);
		const {preferences, send} = this.options;
		this.signals = [...names].map(name => preferences.connect('notify::' + name, () => {
			if (this.disposed) return;
			for (const [id, bindings] of this.dialogs) if (bindings.has(name)) send('preferences-values', {id, values: bindingValues(preferences, bindings, name)} as unknown as CloneValue);
		}));
	}
	private unwatch(): void {
		for (const id of this.signals) this.options.preferences.disconnect(id);
		this.signals = [];
	}

	// the target to source half of a binding: the view changed a widget
	private async setFromWidget(id: number, name: string, value: unknown): Promise<void> {
		const binding = this.dialogs.get(id)?.get(name as PreferenceName);
		if (!binding) return;
		const converted = bindingFromWidget(binding, value);
		if (converted === undefined) return;
		await this.options.preferences.set(binding.property, converted);
	}

	// thunar_preferences_dialog_configure: g_spawn_async with
	// G_SPAWN_SEARCH_PATH, an error dialog when it fails
	async configure(id: number): Promise<void> {
		const argv = ['thunar-volman', '--configure'];
		let error: string | undefined;
		if (await findProgramInPath({env: this.options.env, isExecutable: path => this.isExecutable(path)}, argv[0]) === undefined)
			error = 'Failed to execute child process \u201c' + argv[0] + '\u201d (No such file or directory)';
		else {
			try { await this.options.launcher.spawn(argv); } catch (failure) { error = errorText(failure); }
		}
		// thunar_dialogs_show_error: "%s." for the title and the GError message
		if (error !== undefined && !this.disposed) this.options.send('preferences-error', {id, primary: 'Failed to display the volume management settings.', secondary: error + '.'});
	}
	private async isExecutable(path: string): Promise<boolean> {
		try { const info = await this.options.fs.stat(path); return !info.directory && info.executable === true; } catch { return false; }
	}

	// thunar_preferences_dialog_response for GTK_RESPONSE_HELP:
	// xfce_dialog_show_help (dialog, "thunar", "preferences", NULL)
	help(id: number): Promise<void> {
		const {fs, env, launcher} = this.options;
		const dialog = (spec: XfceMessageDialogSpec, toggled?: (active: boolean) => void) => new Promise<number>(resolve => {
			if (this.disposed) { resolve(-4); return; }
			const qid = ++this.serial;
			this.questions.set(qid, {resolve, ...(toggled ? {toggled} : {})});
			this.options.send('preferences-message', {id, qid, spec} as unknown as CloneValue);
		});
		const host: HelpHost = {
			env, cwd: env.PWD,
			async readFile(path) { try { return decoder.decode(await fs.readFile(path)); } catch { return undefined; } },
			async writeFileAtomic(path, text) { await fs.writeFileAtomic(path, encoder.encode(text)); },
			async mkdir(path) { await fs.mkdir(path, true); },
			isExecutable: path => this.isExecutable(path),
			async spawn(argv, childEnv) { await launcher.spawn(argv, {env: childEnv}); },
			showUri: uri => launcher.openUri(uri),
			question: (spec, toggled) => dialog(spec, toggled),
			message: spec => dialog(spec),
		};
		// main.c: g_set_application_name (_("Thunar")) and g_set_prgname ("Thunar")
		return showHelp(host, {component: 'thunar', page: 'preferences', applicationName: 'Thunar', prgname: 'Thunar', parent: true});
	}

	// the messages of the window's view and of the application; false for
	// any other message
	async receive(message: ProgramMessage): Promise<boolean> {
		const data = (message.payload ?? {}) as Record<string, unknown>;
		const id = typeof data.id === 'number' ? data.id : -1;
		switch (message.type) {
			case 'request-preferences': await this.open(true); return true;
			case 'app-preferences-dialog':
				// thunar_dbus_service_display_preferences_dialog: no parent, and
				// the method returns once the dialog is shown
				try { await this.open(false); } finally { if (typeof data.token === 'number') this.options.appDone?.(data.token); }
				return true;
			case 'preferences-set': if (typeof data.name === 'string') await this.setFromWidget(id, data.name, data.value); return true;
			case 'preferences-accel-changed':
				// gtk_accel_map_change_entry from the shortcuts editor
				if (typeof data.path === 'string' && typeof data.accel === 'string') this.options.accelMap.set(data.path, data.accel);
				return true;
			case 'preferences-configure': if (this.dialogs.has(id)) await this.configure(id); return true;
			case 'preferences-help': if (this.dialogs.has(id)) await this.help(id); return true;
			case 'preferences-open-uri': if (typeof data.uri === 'string') await this.options.launcher.openUri(data.uri); return true;
			case 'preferences-message-response': {
				const qid = typeof data.qid === 'number' ? data.qid : -1, pending = this.questions.get(qid);
				if (pending) { this.questions.delete(qid); pending.resolve(typeof data.response === 'number' ? data.response : -4); }
				return true;
			}
			case 'preferences-message-toggled': {
				const pending = this.questions.get(typeof data.qid === 'number' ? data.qid : -1);
				pending?.toggled?.(data.active === true);
				return true;
			}
			case 'preferences-closed':
				// gtk_widget_destroy: the bindings go with the dialog
				this.dialogs.delete(id);
				if (!this.dialogs.size) this.unwatch();
				return true;
		}
		return false;
	}

	dispose(): void {
		this.disposed = true;
		this.unwatch();
		this.dialogs.clear();
		for (const pending of this.questions.values()) pending.resolve(-4);
		this.questions.clear();
	}
}

// gtk_accel_map: one per process (per PlatformServices of a Thunar process)
const accelMaps = new WeakMap<object, Map<string, string>>();
export function processAccelMap(owner: object): Map<string, string> {
	let map = accelMaps.get(owner);
	if (!map) { map = new Map(); accelMaps.set(owner, map); }
	return map;
}
