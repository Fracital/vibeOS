// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-enum-types.c and .h.
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// LGPL-2.0-or-later; see THUNAR.LICENSE.
// The wasm build is configured with -Dgexiv2=disabled, so HAVE_GEXIV2 is
// undefined and the date mode has no "Date Picture Taken" value.
import type { GEnumValue } from './thunarx-renamer';

// ThunarSbrCaseRenamerMode
export const THUNAR_SBR_CASE_RENAMER_MODE_LOWER=0,THUNAR_SBR_CASE_RENAMER_MODE_UPPER=1,THUNAR_SBR_CASE_RENAMER_MODE_TITLE=2,THUNAR_SBR_CASE_RENAMER_MODE_FIRST_UPPER=3;
export const caseRenamerModeValues:readonly GEnumValue[]=[
	{value:THUNAR_SBR_CASE_RENAMER_MODE_LOWER,name:'THUNAR_SBR_CASE_RENAMER_MODE_LOWER',nick:'lowercase'},
	{value:THUNAR_SBR_CASE_RENAMER_MODE_UPPER,name:'THUNAR_SBR_CASE_RENAMER_MODE_UPPER',nick:'UPPERCASE'},
	{value:THUNAR_SBR_CASE_RENAMER_MODE_TITLE,name:'THUNAR_SBR_CASE_RENAMER_MODE_TITLE',nick:'Title Case'},
	{value:THUNAR_SBR_CASE_RENAMER_MODE_FIRST_UPPER,name:'THUNAR_SBR_CASE_RENAMER_MODE_FIRST_UPPER',nick:'First character uppercase'},
];

// ThunarSbrInsertMode
export const THUNAR_SBR_INSERT_MODE_INSERT=0,THUNAR_SBR_INSERT_MODE_OVERWRITE=1;
export const insertModeValues:readonly GEnumValue[]=[
	{value:THUNAR_SBR_INSERT_MODE_INSERT,name:'THUNAR_SBR_INSERT_MODE_INSERT',nick:'Insert'},
	{value:THUNAR_SBR_INSERT_MODE_OVERWRITE,name:'THUNAR_SBR_INSERT_MODE_OVERWRITE',nick:'Overwrite'},
];

// ThunarSbrNumberMode
export const THUNAR_SBR_NUMBER_MODE_123=0,THUNAR_SBR_NUMBER_MODE_010203=1,THUNAR_SBR_NUMBER_MODE_001002003=2,
	THUNAR_SBR_NUMBER_MODE_000100020003=3,THUNAR_SBR_NUMBER_MODE_000010000200003=4,THUNAR_SBR_NUMBER_MODE_ABC=5;
export const numberModeValues:readonly GEnumValue[]=[
	{value:THUNAR_SBR_NUMBER_MODE_123,name:'THUNAR_SBR_NUMBER_MODE_123',nick:'1, 2, 3, ...'},
	{value:THUNAR_SBR_NUMBER_MODE_010203,name:'THUNAR_SBR_NUMBER_MODE_010203',nick:'01, 02, 03, ...'},
	{value:THUNAR_SBR_NUMBER_MODE_001002003,name:'THUNAR_SBR_NUMBER_MODE_001002003',nick:'001, 002, 003, ...'},
	{value:THUNAR_SBR_NUMBER_MODE_000100020003,name:'THUNAR_SBR_NUMBER_MODE_000100020003',nick:'0001, 0002, 0003, ...'},
	{value:THUNAR_SBR_NUMBER_MODE_000010000200003,name:'THUNAR_SBR_NUMBER_MODE_000010000200003',nick:'00001, 00002, 00003, ...'},
	{value:THUNAR_SBR_NUMBER_MODE_ABC,name:'THUNAR_SBR_NUMBER_MODE_ABC',nick:'a, b, c, d, ...'},
];

// ThunarSbrOffsetMode
export const THUNAR_SBR_OFFSET_MODE_LEFT=0,THUNAR_SBR_OFFSET_MODE_RIGHT=1;
export const offsetModeValues:readonly GEnumValue[]=[
	{value:THUNAR_SBR_OFFSET_MODE_LEFT,name:'THUNAR_SBR_OFFSET_MODE_LEFT',nick:'From the front (left)'},
	{value:THUNAR_SBR_OFFSET_MODE_RIGHT,name:'THUNAR_SBR_OFFSET_MODE_RIGHT',nick:'From the back (right)'},
];

// ThunarSbrTextMode
export const THUNAR_SBR_TEXT_MODE_OTN=0,THUNAR_SBR_TEXT_MODE_NTO=1,THUNAR_SBR_TEXT_MODE_TN=2,THUNAR_SBR_TEXT_MODE_NT=3;
export const textModeValues:readonly GEnumValue[]=[
	{value:THUNAR_SBR_TEXT_MODE_OTN,name:'THUNAR_SBR_TEXT_MODE_OTN',nick:'Old Name - Text - Number'},
	{value:THUNAR_SBR_TEXT_MODE_NTO,name:'THUNAR_SBR_TEXT_MODE_NTO',nick:'Number - Text - Old Name'},
	{value:THUNAR_SBR_TEXT_MODE_TN,name:'THUNAR_SBR_TEXT_MODE_TN',nick:'Text - Number'},
	{value:THUNAR_SBR_TEXT_MODE_NT,name:'THUNAR_SBR_TEXT_MODE_NT',nick:'Number - Text'},
];

// ThunarSbrDateMode
export const THUNAR_SBR_DATE_MODE_NOW=0,THUNAR_SBR_DATE_MODE_ATIME=1,THUNAR_SBR_DATE_MODE_MTIME=2;
export const dateModeValues:readonly GEnumValue[]=[
	{value:THUNAR_SBR_DATE_MODE_NOW,name:'THUNAR_SBR_DATE_MODE_NOW',nick:'Current'},
	{value:THUNAR_SBR_DATE_MODE_ATIME,name:'THUNAR_SBR_DATE_MODE_ATIME',nick:'Date Accessed'},
	{value:THUNAR_SBR_DATE_MODE_MTIME,name:'THUNAR_SBR_DATE_MODE_MTIME',nick:'Date Modified'},
];
