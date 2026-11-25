// Thunar 4.21.7 c5787ce8, thunar/thunar-enum-types.c and .h.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Partial: column and zoom enums and icon sizes/margins. Other GType registration
// and enums not yet ported; names here match the persisted xfconf enum strings.
export const columns = [
	'THUNAR_COLUMN_DATE_CREATED','THUNAR_COLUMN_DATE_ACCESSED','THUNAR_COLUMN_DATE_MODIFIED',
	'THUNAR_COLUMN_DATE_DELETED','THUNAR_COLUMN_RECENCY','THUNAR_COLUMN_LOCATION',
	'THUNAR_COLUMN_GROUP','THUNAR_COLUMN_MIME_TYPE','THUNAR_COLUMN_NAME','THUNAR_COLUMN_OWNER',
	'THUNAR_COLUMN_PERMISSIONS','THUNAR_COLUMN_SIZE','THUNAR_COLUMN_SIZE_IN_BYTES','THUNAR_COLUMN_TYPE',
] as const;
export type ThunarColumn = typeof columns[number];
export const columnNames: Record<ThunarColumn,string> = Object.fromEntries(columns.map((column,i) => [column,[
	'Date Created','Date Accessed','Date Modified','Date Deleted','Recency','Location','Group',
	'MIME Type','Name','Owner','Permissions','Size','Size in Bytes','Type',
][i]])) as Record<ThunarColumn,string>;
export const zoomLevels = [25,38,50,75,100,150,200,250,300,400,800,1600] as const;
export function zoomLevelToIconSize(level: string): number {
	const index = zoomLevels.findIndex(zoom => level === 'THUNAR_ZOOM_LEVEL_' + zoom + '_PERCENT');
	return index < 0 ? 64 : [16,24,32,48,64,96,128,160,192,256,512,1024][index];
}
export function zoomLevelToViewMargin(level: string): number {
	const index = zoomLevels.findIndex(zoom => level === 'THUNAR_ZOOM_LEVEL_' + zoom + '_PERCENT');
	return index < 0 ? 3 : [3,3,3,3,3,5,10,12,15,18,20,40][index];
}
