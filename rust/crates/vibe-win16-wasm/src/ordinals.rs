// Generated directly from real Windows 3.1 .DEF files in /home/dev/src/NT3.1/WIN31/WIN31/.
// Do not edit by hand. Contains zero-allocation static export tables for 9 Win3.1 modules:
// KERNEL, USER, GDI, KEYBOARD, SYSTEM, SOUND, SHELL, COMMDLG, DDEML.
// Total exports: 1064, packed string table: 13675 bytes.

pub const MOD_KERNEL: u32 = 0;
pub const MOD_USER: u32 = 1;
pub const MOD_GDI: u32 = 2;
pub const MOD_KEYBOARD: u32 = 3;
pub const MOD_SYSTEM: u32 = 4;
pub const MOD_SOUND: u32 = 5;
pub const MOD_SHELL: u32 = 6;
pub const MOD_COMMDLG: u32 = 7;
pub const MOD_DDEML: u32 = 8;
pub const MOD_COUNT: usize = 9;
pub const MOD_UNKNOWN: u32 = 0xFFFF;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct OrdinalEntry {
    pub ordinal: u16,
    pub name_off: u16,
    pub name_len: u16,
    pub _pad: u16,
}

pub static ORDINAL_STRINGS: [u8; 13675] = *b"\
FATALEXITEXITKERNELGETVERSIONLOCALINITLOCALALLOCLOCALREALLOCLOCALFREELOCALLOCKLOCALUNLOCKLOC\
ALSIZELOCALHANDLELOCALFLAGSLOCALCOMPACTLOCALNOTIFYGLOBALALLOCGLOBALREALLOCGLOBALFREEGLOBALLO\
CKGLOBALUNLOCKGLOBALSIZEGLOBALHANDLEGLOBALFLAGSLOCKSEGMENTUNLOCKSEGMENTGLOBALCOMPACTGLOBALFR\
EEALLGLOBALMASTERHANDLEYIELDWAITEVENTPOSTEVENTSETPRIORITYLOCKCURRENTTASKSETTASKQUEUEGETTASKQ\
UEUEGETCURRENTTASKGETCURRENTPDBSETTASKSIGNALPROCENABLEDOSDISABLEDOSLOADMODULEFREEMODULEGETMO\
DULEHANDLEGETMODULEUSAGEGETMODULEFILENAMEGETPROCADDRESSMAKEPROCINSTANCEFREEPROCINSTANCECALLP\
ROCINSTANCEGETINSTANCEDATACATCHTHROWGETPROFILEINTGETPROFILESTRINGWRITEPROFILESTRINGFINDRESOU\
RCELOADRESOURCELOCKRESOURCEFREERESOURCEACCESSRESOURCESIZEOFRESOURCEALLOCRESOURCESETRESOURCEH\
ANDLERINITATOMTABLEFINDATOMADDATOMDELETEATOMGETATOMNAMEGETATOMHANDLEOPENFILEOPENPATHNAMEDELE\
TEPATHNAMERESERVED1RESERVED2RESERVED3RESERVED4_LCLOSE_LREAD_LCREAT_LLSEEK_LOPEN_LWRITERESERV\
ED5LSTRCPYLSTRCATLSTRLENINITTASKGETTEMPDRIVEGETCODEHANDLEDEFINEHANDLETABLELOADLIBRARYFREELIB\
RARYGETTEMPFILENAMEGETLASTDISKCHANGEGETLPERRMODEVALIDATECODESEGMENTSNOHOOKDOSCALLDOS3CALLNET\
BIOSCALLGETCODEINFOGETEXEVERSIONSETSWAPAREASIZESETERRORMODESWITCHSTACKTOSWITCHSTACKBACKPATCH\
CODEHANDLEGLOBALWIREGLOBALUNWIRE__AHSHIFT__AHINCROUTPUTDEBUGSTRINGINITLIBOLDYIELDGETTASKQUEU\
EDSGETTASKQUEUEESUNDEFDYNLINKLOCALSHRINKISTASKLOCKEDKBDRSTENABLEKERNELDISABLEKERNELMEMORYFRE\
EDGETPRIVATEPROFILEINTGETPRIVATEPROFILESTRINGWRITEPRIVATEPROFILESTRINGFILECDRGETDOSENVIRONME\
NTGETWINFLAGSGETEXEPTRGETWINDOWSDIRECTORYGETSYSTEMDIRECTORYGETDRIVETYPEFATALAPPEXITGETHEAPSP\
ACESDOSIGNALSETSIGHANDLERINITTASK1DIRECTEDYIELDWINOLDAPCALLGETNUMTASKSGLOBALNOTIFYGETTASKDSL\
IMITEMSPAGESGETCURPIDISWINOLDAPTASKGLOBALHANDLENORIPEMSCOPYLOCALCOUNTFREELOCALHEAPSIZEGLOBAL\
LRUOLDESTGLOBALLRUNEWESTA20PROCWINEXECGETEXPWINVERDIRECTRESALLOCGETFREESPACEALLOCCSTODSALIAS\
ALLOCDSTOCSALIASALLOCALIAS__ROMBIOS__A000hALLOCSELECTORFREESELECTORPRESTOCHANGOSELECTOR__WIN\
FLAGS__D000hLONGPTRADD__B000h__B800h__0000hGLOBALDOSALLOCGLOBALDOSFREEGETSELECTORBASESETSELE\
CTORBASEGETSELECTORLIMITSETSELECTORLIMIT__E000hGLOBALPAGELOCKGLOBALPAGEUNLOCK__0040h__F000h_\
_C000hSELECTORACCESSRIGHTSGLOBALFIXGLOBALUNFIXSETHANDLECOUNTVALIDATEFREESPACESREPLACEINSTREG\
ISTERPTRACEDEBUGBREAKSWAPRECORDINGCVWBREAKALLOCSELECTORARRAYISDBCSLEADBYTELOCALHANDLEDELTAGE\
TSETKERNELDOSPROCDEBUGDEFINESEGMENTWRITEOUTPROFILESGETFREEMEMINFOFATALEXITHOOKFLUSHCACHEDFIL\
EHANDLEISTASKISROMMODULELOGERRORLOGPARAMERRORISROMFILEK327_DebugOutputK329THHOOKISBADREADPTR\
ISBADWRITEPTRISBADCODEPTRISBADSTRINGPTRHASGPHANDLERDIAGQUERYDIAGOUTPUTTOOLHELPHOOK__GPREGIST\
ERWINOLDAPHOOKGETWINOLDAPHOOKSISSHAREDSELECTORISBADHUGEREADPTRISBADHUGEWRITEPTRHMEMCPY_HREAD\
_HWRITEBUNNY_351LSTRCPYNGETAPPCOMPATFLAGSGETWINDEBUGINFOSETWINDEBUGINFOK403K404MESSAGEBOXOLD\
EXITWINDOWSENABLEOEMLAYERDISABLEOEMLAYERINITAPPPOSTQUITMESSAGEEXITWINDOWSSETTIMERBEAR11KILLT\
IMERGETTICKCOUNTGETTIMERRESOLUTIONGETCURRENTTIMECLIPCURSORGETCURSORPOSSETCAPTURERELEASECAPTU\
RESETDOUBLECLICKTIMEGETDOUBLECLICKTIMESETFOCUSGETFOCUSREMOVEPROPGETPROPSETPROPENUMPROPSCLIEN\
TTOSCREENSCREENTOCLIENTWINDOWFROMPOINTISICONICGETWINDOWRECTGETCLIENTRECTENABLEWINDOWISWINDOW\
ENABLEDGETWINDOWTEXTSETWINDOWTEXTGETWINDOWTEXTLENGTHBEGINPAINTENDPAINTCREATEWINDOWSHOWWINDOW\
CLOSEWINDOWOPENICONBRINGWINDOWTOTOPGETPARENTISWINDOWISCHILDISWINDOWVISIBLEFINDWINDOWBEAR51AN\
YPOPUPDESTROYWINDOWENUMWINDOWSENUMCHILDWINDOWSMOVEWINDOWREGISTERCLASSGETCLASSNAMESETACTIVEWI\
NDOWGETACTIVEWINDOWSCROLLWINDOWSETSCROLLPOSGETSCROLLPOSSETSCROLLRANGEGETSCROLLRANGEGETDCGETW\
INDOWDCRELEASEDCSETCURSORSETCURSORPOSSHOWCURSORSETRECTSETRECTEMPTYCOPYRECTISRECTEMPTYPTINREC\
TOFFSETRECTINFLATERECTINTERSECTRECTUNIONRECTFILLRECTINVERTRECTFRAMERECTDRAWICONDRAWTEXTBEAR8\
6DIALOGBOXENDDIALOGCREATEDIALOGISDIALOGMESSAGEGETDLGITEMSETDLGITEMTEXTGETDLGITEMTEXTSETDLGIT\
EMINTGETDLGITEMINTCHECKRADIOBUTTONCHECKDLGBUTTONISDLGBUTTONCHECKEDDLGDIRSELECTDLGDIRLISTSEND\
DLGITEMMESSAGEADJUSTWINDOWRECTMAPDIALOGRECTMESSAGEBEEPFLASHWINDOWGETKEYSTATEDEFWINDOWPROCGET\
MESSAGEPEEKMESSAGEPOSTMESSAGESENDMESSAGEWAITMESSAGETRANSLATEMESSAGEDISPATCHMESSAGEREPLYMESSA\
GEPOSTAPPMESSAGEREGISTERWINDOWMESSAGEGETMESSAGEPOSGETMESSAGETIMESETWINDOWSHOOKCALLWINDOWPROC\
CALLMSGFILTERUPDATEWINDOWINVALIDATERECTINVALIDATERGNVALIDATERECTVALIDATERGNGETCLASSWORDSETCL\
ASSWORDGETCLASSLONGSETCLASSLONGGETWINDOWWORDSETWINDOWWORDGETWINDOWLONGSETWINDOWLONGOPENCLIPB\
OARDCLOSECLIPBOARDEMPTYCLIPBOARDGETCLIPBOARDOWNERSETCLIPBOARDDATAGETCLIPBOARDDATACOUNTCLIPBO\
ARDFORMATSENUMCLIPBOARDFORMATSREGISTERCLIPBOARDFORMATGETCLIPBOARDFORMATNAMESETCLIPBOARDVIEWE\
RGETCLIPBOARDVIEWERCHANGECLIPBOARDCHAINLOADMENUCREATEMENUDESTROYMENUCHANGEMENUCHECKMENUITEME\
NABLEMENUITEMGETSYSTEMMENUGETMENUSETMENUGETSUBMENUDRAWMENUBARGETMENUSTRINGHILITEMENUITEMCREA\
TECARETDESTROYCARETSETCARETPOSHIDECARETSHOWCARETSETCARETBLINKTIMEGETCARETBLINKTIMEARRANGEICO\
NICWINDOWSWINHELPSWITCHTOTHISWINDOWLOADCURSORLOADICONLOADBITMAPLOADSTRINGLOADACCELERATORSTRA\
NSLATEACCELERATORGETSYSTEMMETRICSGETSYSCOLORSETSYSCOLORSBEAR182GETCARETPOSQUERYSENDMESSAGEGR\
AYSTRINGSWAPMOUSEBUTTONENDMENUSETSYSMODALWINDOWGETSYSMODALWINDOWGETUPDATERECTCHILDWINDOWFROM\
POINTINSENDMESSAGEISCLIPBOARDFORMATAVAILABLEDLGDIRSELECTCOMBOBOXDLGDIRLISTCOMBOBOXTABBEDTEXT\
OUTGETTABBEDTEXTEXTENTCASCADECHILDWINDOWSTILECHILDWINDOWSOPENCOMMSETCOMMSTATEGETCOMMSTATEGET\
COMMERRORREADCOMMWRITECOMMTRANSMITCOMMCHARCLOSECOMMSETCOMMEVENTMASKGETCOMMEVENTMASKSETCOMMBR\
EAKCLEARCOMMBREAKUNGETCOMMCHARBUILDCOMMDCBESCAPECOMMFUNCTIONFLUSHCOMMUSERSEEUSERDOLOOKUPMENU\
HANDLEDIALOGBOXINDIRECTCREATEDIALOGINDIRECTLOADMENUINDIRECTSCROLLDCGETKEYBOARDSTATESETKEYBOA\
RDSTATEGETWINDOWTASKENUMTASKWINDOWSLOCKINPUTGETNEXTDLGGROUPITEMGETNEXTDLGTABITEMGETTOPWINDOW\
GETNEXTWINDOWGETSYSTEMDEBUGSTATESETWINDOWPOSSETPARENTUNHOOKWINDOWSHOOKDEFHOOKPROCGETCAPTUREG\
ETUPDATERGNEXCLUDEUPDATERGNDIALOGBOXPARAMDIALOGBOXINDIRECTPARAMCREATEDIALOGPARAMCREATEDIALOG\
INDIRECTPARAMGETDIALOGBASEUNITSEQUALRECTENABLECOMMNOTIFICATIONEXITWINDOWSEXECGETCURSORGETOPE\
NCLIPBOARDWINDOWGETASYNCKEYSTATEGETMENUSTATESENDDRIVERMESSAGEOPENDRIVERCLOSEDRIVERGETDRIVERM\
ODULEHANDLEDEFDRIVERPROCGETDRIVERINFOGETNEXTDRIVERMAPWINDOWPOINTSBEGINDEFERWINDOWPOSDEFERWIN\
DOWPOSENDDEFERWINDOWPOSGETWINDOWGETMENUITEMCOUNTGETMENUITEMIDSHOWOWNEDPOPUPSSETMESSAGEQUEUES\
HOWSCROLLBARGLOBALADDATOMGLOBALDELETEATOMGLOBALFINDATOMGLOBALGETATOMNAMEISZOOMEDCONTROLPANEL\
INFOGETNEXTQUEUEWINDOWREPAINTSCREENLOCKMYTASKGETDLGCTRLIDGETDESKTOPHWNDOLDSETDESKPATTERNSETS\
YSTEMMENUSELECTPALETTEREALIZEPALETTEGETFREESYSTEMRESOURCESBEAR285GETDESKTOPWINDOWGETLASTACTI\
VEPOPUPGETMESSAGEEXTRAINFOKEYBD_EVENTREDRAWWINDOWSETWINDOWSHOOKEXUNHOOKWINDOWSHOOKEXCALLNEXT\
HOOKEXLOCKWINDOWUPDATEMOUSE_EVENTBOZOSLIVEHEREBEAR306DEFDLGPROCGETCLIPCURSORSIGNALPROCSCROLL\
WINDOWEXSYSERRORBOXSETEVENTHOOKWINOLDAPPHACKOMATICGETMESSAGE2FILLWINDOWPAINTRECTGETCONTROLBR\
USHENABLEHARDWAREINPUTUSERYIELDISUSERIDLEGETQUEUESTATUSGETINPUTSTATELOADCURSORICONHANDLERGET\
MOUSEEVENTPROC_FFFE_FARFRAMEGETFILEPORTNAMELOADDIBCURSORHANDLERLOADDIBICONHANDLERISMENUGETDC\
EXDCHOOKCOPYICONCOPYCURSORGETWINDOWPLACEMENTSETWINDOWPLACEMENTGETINTERNALICONHEADERSUBTRACTR\
ECTFINALUSERINITGETPRIORITYCLIPBOARDFORMATUNREGISTERCLASSGETCLASSINFOCREATECURSORCREATEICONC\
REATECURSORICONINDIRECTINSERTMENUAPPENDMENUREMOVEMENUDELETEMENUMODIFYMENUCREATEPOPUPMENUTRAC\
KPOPUPMENUGETMENUCHECKMARKDIMENSIONSSETMENUITEMBITMAPS_WSPRINTFWVSPRINTFDLGDIRSELECTEXDLGDIR\
SELECTCOMBOBOXEXLSTRCMPANSIUPPERANSILOWERISCHARALPHAISCHARALPHANUMERICISCHARUPPERISCHARLOWER\
ANSIUPPERBUFFANSILOWERBUFFDEFFRAMEPROCDEFMDICHILDPROCTRANSLATEMDISYSACCELCREATEWINDOWEXADJUS\
TWINDOWRECTEXGETICONIDLOADICONHANDLERDESTROYICONDESTROYCURSORDUMPICONGETINTERNALWINDOWPOSSET\
INTERNALWINDOWPOSCALCCHILDSCROLLSCROLLCHILDRENDRAGOBJECTDRAGDETECTDRAWFOCUSRECTSTRINGFUNCLST\
RCMPIANSINEXTANSIPREVGETUSERLOCALOBJTYPEHARDWARE_EVENTENABLESCROLLBARSYSTEMPARAMETERSINFOWNE\
TERRORTEXTWNETOPENJOBWNETCLOSEJOBWNETABORTJOBWNETHOLDJOBWNETRELEASEJOBWNETCANCELJOBWNETSETJO\
BCOPIESWNETWATCHQUEUEWNETUNWATCHQUEUEWNETLOCKQUEUEDATAWNETUNLOCKQUEUEDATAWNETGETCONNECTIONWN\
ETGETCAPSWNETDEVICEMODEWNETBROWSEDIALOGWNETGETUSERWNETADDCONNECTIONWNETCANCELCONNECTIONWNETG\
ETERRORWNETGETERRORTEXTWNETENABLEWNETDISABLEWNETRESTORECONNECTIONWNETWRITEJOBWNETCONNECTDIAL\
OGWNETDISCONNECTDIALOGWNETCONNECTIONDIALOGWNETVIEWQUEUEDIALOGWNETPROPERTYDIALOGWNETGETDIRECT\
ORYTYPEWNETDIRECTORYNOTIFYWNETGETPROPERTYTEXTSETBKCOLORSETBKMODESETMAPMODESETROP2SETRELABSSE\
TPOLYFILLMODESETSTRETCHBLTMODESETTEXTCHARACTEREXTRASETTEXTCOLORSETTEXTJUSTIFICATIONSETWINDOW\
ORGSETWINDOWEXTSETVIEWPORTORGSETVIEWPORTEXTOFFSETWINDOWORGSCALEWINDOWEXTOFFSETVIEWPORTORGSCA\
LEVIEWPORTEXTLINETOMOVETOEXCLUDECLIPRECTINTERSECTCLIPRECTARCELLIPSEFLOODFILLPIERECTANGLEROUN\
DRECTPATBLTSAVEDCSETPIXELOFFSETCLIPRGNTEXTOUTBITBLTSTRETCHBLTPOLYGONPOLYLINEESCAPERESTOREDCF\
ILLRGNFRAMERGNINVERTRGNPAINTRGNSELECTCLIPRGNSELECTOBJECTCOMBINERGNCREATEBITMAPCREATEBITMAPIN\
DIRECTCREATEBRUSHINDIRECTCREATECOMPATIBLEBITMAPCREATECOMPATIBLEDCCREATEDCCREATEELLIPTICRGNCR\
EATEELLIPTICRGNINDIRECTCREATEFONTCREATEFONTINDIRECTCREATEHATCHBRUSHCREATEPATTERNBRUSHCREATEP\
ENCREATEPENINDIRECTCREATEPOLYGONRGNCREATERECTRGNCREATERECTRGNINDIRECTCREATESOLIDBRUSHDPTOLPD\
ELETEDCDELETEOBJECTENUMFONTSENUMOBJECTSEQUALRGNEXCLUDEVISRECTGETBITMAPBITSGETBKCOLORGETBKMOD\
EGETCLIPBOXGETCURRENTPOSITIONGETDCORGGETDEVICECAPSGETMAPMODEGETOBJECTGETPIXELGETPOLYFILLMODE\
GETROP2GETRELABSGETSTOCKOBJECTGETSTRETCHBLTMODEGETTEXTCHARACTEREXTRAGETTEXTCOLORGETTEXTEXTEN\
TGETTEXTFACEGETTEXTMETRICSGETVIEWPORTEXTGETVIEWPORTORGGETWINDOWEXTGETWINDOWORGINTERSECTVISRE\
CTLPTODPLINEDDAOFFSETRGNOFFSETVISRGNPTVISIBLERECTVISIBLESELECTVISRGNSETBITMAPBITSSETDCORGADD\
FONTRESOURCEDEATHRESURRECTIONPLAYMETAFILEGETMETAFILECREATEMETAFILECLOSEMETAFILEDELETEMETAFIL\
EMULDIVSAVEVISRGNRESTOREVISRGNINQUIREVISRGNSETENVIRONMENTGETENVIRONMENTGETRGNBOXSCANLRREMOVE\
FONTRESOURCESETBRUSHORGGETBRUSHORGUNREALIZEOBJECTCOPYMETAFILECREATEICGETNEARESTCOLORQUERYABO\
RTCREATEDISCARDABLEBITMAPGETMETAFILEBITSSETMETAFILEBITSPTINREGIONGETBITMAPDIMENSIONSETBITMAP\
DIMENSIONISDCDIRTYSETDCSTATUSSETRECTRGNGETCLIPRGNENUMMETAFILEPLAYMETAFILERECORDGETDCSTATESET\
DCSTATERECTINREGIONSETDCHOOKGETDCHOOKSETHOOKFLAGSSETBOUNDSRECTGETBOUNDSRECTSELECTBITMAPSETME\
TAFILEBITSBETTERDMBITBLTDMCOLORINFODMENUMDFONTSDMENUMOBJDMOUTPUTDMPIXELDMREALIZEOBJECTDMSTRB\
LTDMSCANLRBRUTEDMEXTTEXTOUTDMGETCHARWIDTHDMSTRETCHBLTDMDIBBITSDMSTRETCHDIBITSDMSETDIBTODEVDM\
TRANSPOSECREATEPQMINPQEXTRACTPQINSERTPQSIZEPQDELETEPQOPENJOBWRITESPOOLWRITEDIALOGCLOSEJOBDEL\
ETEJOBGETSPOOLJOBSTARTSPOOLPAGEENDSPOOLPAGEQUERYJOBCOPYDELETESPOOLPAGESPOOLFILEENGINEENUMERA\
TEFONTENGINEDELETEFONTENGINEREALIZEFONTENGINEGETCHARWIDTHENGINESETFONTCONTEXTENGINEGETGLYPHB\
MPENGINEMAKEFONTDIRGETCHARABCWIDTHSGETOUTLINETEXTMETRICSGETGLYPHOUTLINECREATESCALABLEFONTRES\
OURCEGETFONTDATACONVERTOUTLINEFONTFILEGETRASTERIZERCAPSENGINEEXTTEXTOUTENUMFONTFAMILIESGETKE\
RNINGPAIRSGETTEXTALIGNSETTEXTALIGNCHORDSETMAPPERFLAGSGETCHARWIDTHEXTTEXTOUTGETPHYSICALFONTHA\
NDLEGETASPECTRATIOFILTERSHRINKGDIHEAPFTRAPPING0CREATEPALETTEGDISELECTPALETTEGDIREALIZEPALETT\
EGETPALETTEENTRIESSETPALETTEENTRIESREALIZEDEFAULTPALETTEUPDATECOLORSANIMATEPALETTERESIZEPALE\
TTEGETNEARESTPALETTEINDEXEXTFLOODFILLSETSYSTEMPALETTEUSEGETSYSTEMPALETTEUSEGETSYSTEMPALETTEE\
NTRIESRESETDCSTARTDOCENDDOCSTARTPAGEENDPAGESETABORTPROCABORTDOCFASTWINDOWFRAMEGDIMOVEBITMAPG\
DIINIT2FINALGDIINITCREATEUSERBITMAPCREATEUSERDISCARDABLEBITMAPISVALIDMETAFILEGETCURLOGFONTIS\
DCCURRENTPALETTESTRETCHDIBITSSETDIBITSGETDIBITSCREATEDIBITMAPSETDIBITSTODEVICECREATEROUNDREC\
TRGNCREATEDIBPATTERNBRUSHDEVICECOLORMATCHPOLYPOLYGONCREATEPOLYPOLYGONRGNGDISEEGDIDOGDITASKTE\
RMINATIONSETOBJECTOWNERISGDIOBJECTMAKEOBJECTPRIVATEFIXUPBOGUSPUBLISHERMETAFILERECTVISIBLE_EH\
HRECTINREGION_EHHUNICODETOANSIGETBITMAPDIMENSIONEXGETBRUSHORGEXGETCURRENTPOSITIONEXGETTEXTEX\
TENTPOINTGETVIEWPORTEXTEXGETVIEWPORTORGEXGETWINDOWEXTEXGETWINDOWORGEXOFFSETVIEWPORTORGEXOFFS\
ETWINDOWORGEXSETBITMAPDIMENSIONEXSETVIEWPORTEXTEXSETVIEWPORTORGEXSETWINDOWEXTEXSETWINDOWORGE\
XMOVETOEXSCALEVIEWPORTEXTEXSCALEWINDOWEXTEXGETASPECTRATIOFILTEREXInquireEnableDisableToAscii\
AnsiToOemOemToAnsiSetSpeedScreenSwitchEnableGetTableSegNewTableOEMKeyScanVkKeyScanGetKeyboar\
dTypeMapVirtualKeyGetKBCodePageGetKeyNameTextAnsiToOemBuffOemToAnsiBuffEnableKBSysReqGetBIOS\
KeyProcInquireSystemCreateSystemTimerKillSystemTimerEnableSystemTimersDisableSystemTimersGet\
SystemMsecCountGet80x87SaveSizeSave80x87StateRestore80x87StateA20_ProcOPENSOUNDCLOSESOUNDSET\
VOICEQUEUESIZESETVOICENOTESETVOICEACCENTSETVOICEENVELOPESETSOUNDNOISESETVOICESOUNDSTARTSOUND\
STOPSOUNDWAITSOUNDSTATESYNCALLVOICESCOUNTVOICENOTESGETTHRESHOLDEVENTGETTHRESHOLDSTATUSSETVOI\
CETHRESHOLDDOBEEPMYOPENSOUNDREGOPENKEYREGCREATEKEYREGCLOSEKEYREGDELETEKEYREGSETVALUEREGQUERY\
VALUEREGENUMKEYDRAGACCEPTFILESDRAGQUERYFILEDRAGFINISHDRAGQUERYPOINTSHELLEXECUTEFINDEXECUTABL\
ESHELLABOUTWCIABOUTDLGPROCEXTRACTICONEXTRACTASSOCIATEDICONDOENVIRONMENTSUBSTFINDENVIRONMENTS\
TRINGINTERNALEXTRACTICONHERETHARBETYGARSFINDEXEDLGPROCREGISTERSHELLHOOKSHELLHOOKPROCGETOPENF\
ILENAMEGETSAVEFILENAMECHOOSECOLORFileOpenDlgProcFileSaveDlgProcColorDlgProcLoadAlterBitmapFI\
NDTEXTREPLACETEXTFindTextDlgProcReplaceTextDlgProcCHOOSEFONTFormatCharDlgProcFontStyleEnumPr\
ocFontFamilyEnumProcPRINTDLGPrintDlgProcPrintSetupDlgProcEditIntegerOnlyWantArrowsCOMMDLGEXT\
ENDEDERRORGETFILETITLEWEPdwLBSubclassdwUpArrowHackdwOKSubclassDDEINITIALIZEDDEUNINITIALIZEDD\
ECONNECTLISTDDEQUERYNEXTSERVERDDEDISCONNECTLISTDDECONNECTDDEDISCONNECTDDEQUERYCONVINFODDESET\
USERHANDLEDDECLIENTTRANSACTIONDDEABANDONTRANSACTIONDDEPOSTADVISEDDECREATEDATAHANDLEDDEADDDAT\
ADDEGETDATADDEACCESSDATADDEUNACCESSDATADDEFREEDATAHANDLEDDEGETLASTERRORDDECREATESTRINGHANDLE\
DDEFREESTRINGHANDLEDDEQUERYSTRINGDDEKEEPSTRINGHANDLEDDEENABLECALLBACKDDENAMESERVICECLIENTWND\
PROCSERVERWNDPROCSUBFRAMEWNDPROCDMGWNDPROCCONVLISTWNDPROCMONITORWNDPROCDDESENDHOOKPROCDDEPOS\
THOOKPROCDDECMPSTRINGHANDLESDDERECONNECTINITENUMTERMDLGPROC";

pub static MOD_KERNEL_EXPORTS: [OrdinalEntry; 233] = [
    OrdinalEntry { ordinal: 1, name_off: 0, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 9, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 19, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 29, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 38, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 48, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 60, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 8, name_off: 69, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 9, name_off: 78, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 10, name_off: 89, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 98, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 12, name_off: 109, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 13, name_off: 119, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 14, name_off: 131, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 15, name_off: 142, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 16, name_off: 153, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 17, name_off: 166, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 18, name_off: 176, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 19, name_off: 186, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 20, name_off: 198, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 21, name_off: 208, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 22, name_off: 220, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 23, name_off: 231, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 24, name_off: 242, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 25, name_off: 255, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 26, name_off: 268, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 28, name_off: 281, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 29, name_off: 299, name_len: 5, _pad: 0 }, OrdinalEntry { ordinal: 30, name_off: 304, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 31, name_off: 313, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 32, name_off: 322, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 33, name_off: 333, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 34, name_off: 348, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 35, name_off: 360, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 36, name_off: 372, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 37, name_off: 386, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 38, name_off: 399, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 41, name_off: 416, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 42, name_off: 425, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 45, name_off: 435, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 46, name_off: 445, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 47, name_off: 455, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 48, name_off: 470, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 49, name_off: 484, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 50, name_off: 501, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 51, name_off: 515, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 52, name_off: 531, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 53, name_off: 547, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 54, name_off: 563, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 55, name_off: 578, name_len: 5, _pad: 0 }, OrdinalEntry { ordinal: 56, name_off: 583, name_len: 5, _pad: 0 },
    OrdinalEntry { ordinal: 57, name_off: 588, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 58, name_off: 601, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 59, name_off: 617, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 60, name_off: 635, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 61, name_off: 647, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 62, name_off: 659, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 63, name_off: 671, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 64, name_off: 683, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 65, name_off: 697, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 66, name_off: 711, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 67, name_off: 724, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 68, name_off: 742, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 69, name_off: 755, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 70, name_off: 763, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 71, name_off: 770, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 72, name_off: 780, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 73, name_off: 791, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 74, name_off: 804, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 75, name_off: 812, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 76, name_off: 824, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 77, name_off: 838, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 78, name_off: 847, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 79, name_off: 856, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 80, name_off: 865, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 81, name_off: 874, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 82, name_off: 881, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 83, name_off: 887, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 84, name_off: 894, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 85, name_off: 901, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 86, name_off: 907, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 87, name_off: 914, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 88, name_off: 923, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 89, name_off: 930, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 90, name_off: 937, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 91, name_off: 944, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 92, name_off: 952, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 93, name_off: 964, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 94, name_off: 977, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 95, name_off: 994, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 96, name_off: 1005, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 97, name_off: 1016, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 98, name_off: 1031, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 99, name_off: 1048, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 100, name_off: 1060, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 101, name_off: 1080, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 102, name_off: 1093, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 103, name_off: 1101, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 104, name_off: 1112, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 105, name_off: 1123, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 106, name_off: 1136, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 107, name_off: 1151, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 108, name_off: 1163, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 109, name_off: 1176, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 110, name_off: 1191, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 111, name_off: 1206, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 112, name_off: 1216, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 113, name_off: 1228, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 114, name_off: 1237, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 115, name_off: 1245, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 116, name_off: 1262, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 117, name_off: 1269, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 118, name_off: 1277, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 119, name_off: 1291, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 120, name_off: 1305, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 121, name_off: 1317, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 122, name_off: 1328, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 123, name_off: 1340, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 124, name_off: 1346, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 125, name_off: 1358, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 126, name_off: 1371, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 127, name_off: 1382, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 128, name_off: 1402, name_len: 23, _pad: 0 },
    OrdinalEntry { ordinal: 129, name_off: 1425, name_len: 25, _pad: 0 }, OrdinalEntry { ordinal: 130, name_off: 1450, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 131, name_off: 1457, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 132, name_off: 1474, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 133, name_off: 1485, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 134, name_off: 1494, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 135, name_off: 1513, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 136, name_off: 1531, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 137, name_off: 1543, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 138, name_off: 1555, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 139, name_off: 1568, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 140, name_off: 1576, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 141, name_off: 1589, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 150, name_off: 1598, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 151, name_off: 1611, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 152, name_off: 1623, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 154, name_off: 1634, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 155, name_off: 1646, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 156, name_off: 1655, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 157, name_off: 1668, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 158, name_off: 1677, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 159, name_off: 1691, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 160, name_off: 1708, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 161, name_off: 1715, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 162, name_off: 1729, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 163, name_off: 1742, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 164, name_off: 1757, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 165, name_off: 1772, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 166, name_off: 1779, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 167, name_off: 1786, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 168, name_off: 1798, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 169, name_off: 1812, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 170, name_off: 1824, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 171, name_off: 1840, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 172, name_off: 1856, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 173, name_off: 1866, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 174, name_off: 1875, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 175, name_off: 1882, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 176, name_off: 1895, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 177, name_off: 1907, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 178, name_off: 1927, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 179, name_off: 1937, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 180, name_off: 1944, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 181, name_off: 1954, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 182, name_off: 1961, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 183, name_off: 1968, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 184, name_off: 1975, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 185, name_off: 1989, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 186, name_off: 2002, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 187, name_off: 2017, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 188, name_off: 2032, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 189, name_off: 2048, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 190, name_off: 2064, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 191, name_off: 2071, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 192, name_off: 2085, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 193, name_off: 2101, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 194, name_off: 2108, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 195, name_off: 2115, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 196, name_off: 2122, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 197, name_off: 2142, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 198, name_off: 2151, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 199, name_off: 2162, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 200, name_off: 2176, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 201, name_off: 2194, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 202, name_off: 2205, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 203, name_off: 2219, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 204, name_off: 2229, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 205, name_off: 2242, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 206, name_off: 2250, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 207, name_off: 2268, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 310, name_off: 2282, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 311, name_off: 2298, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 314, name_off: 2317, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 315, name_off: 2335, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 316, name_off: 2351, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 318, name_off: 2365, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 319, name_off: 2378, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 320, name_off: 2399, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 323, name_off: 2405, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 324, name_off: 2416, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 325, name_off: 2424, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 326, name_off: 2437, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 327, name_off: 2446, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 328, name_off: 2450, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 329, name_off: 2462, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 332, name_off: 2466, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 334, name_off: 2472, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 335, name_off: 2484, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 336, name_off: 2497, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 337, name_off: 2509, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 338, name_off: 2523, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 339, name_off: 2535, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 340, name_off: 2544, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 341, name_off: 2554, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 342, name_off: 2566, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 343, name_off: 2570, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 344, name_off: 2590, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 345, name_off: 2606, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 346, name_off: 2622, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 347, name_off: 2638, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 348, name_off: 2655, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 349, name_off: 2662, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 350, name_off: 2668, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 351, name_off: 2675, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 353, name_off: 2684, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 354, name_off: 2692, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 355, name_off: 2709, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 356, name_off: 2724, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 403, name_off: 2739, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 404, name_off: 2743, name_len: 4, _pad: 0 },
];

pub static MOD_USER_EXPORTS: [OrdinalEntry; 412] = [
    OrdinalEntry { ordinal: 1, name_off: 2747, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 2757, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 2771, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 2785, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 2800, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 2807, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 2822, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 10, name_off: 2833, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 2841, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 12, name_off: 2847, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 13, name_off: 2856, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 14, name_off: 2868, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 15, name_off: 2886, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 16, name_off: 2900, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 17, name_off: 2910, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 18, name_off: 2922, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 19, name_off: 2932, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 20, name_off: 2946, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 21, name_off: 2964, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 22, name_off: 2982, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 23, name_off: 2990, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 24, name_off: 2998, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 25, name_off: 3008, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 26, name_off: 3015, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 27, name_off: 3022, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 28, name_off: 3031, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 29, name_off: 3045, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 30, name_off: 3059, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 31, name_off: 3074, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 32, name_off: 3082, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 33, name_off: 3095, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 34, name_off: 3108, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 35, name_off: 3120, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 36, name_off: 3135, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 37, name_off: 3148, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 38, name_off: 3161, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 39, name_off: 3180, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 40, name_off: 3190, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 41, name_off: 3198, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 42, name_off: 3210, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 43, name_off: 3220, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 44, name_off: 3231, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 45, name_off: 3239, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 46, name_off: 3255, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 47, name_off: 3264, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 48, name_off: 3272, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 49, name_off: 3279, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 50, name_off: 3294, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 51, name_off: 3304, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 52, name_off: 3310, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 53, name_off: 3318, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 54, name_off: 3331, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 55, name_off: 3342, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 56, name_off: 3358, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 57, name_off: 3368, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 58, name_off: 3381, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 59, name_off: 3393, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 60, name_off: 3408, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 61, name_off: 3423, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 62, name_off: 3435, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 63, name_off: 3447, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 64, name_off: 3459, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 65, name_off: 3473, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 66, name_off: 3487, name_len: 5, _pad: 0 }, OrdinalEntry { ordinal: 67, name_off: 3492, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 68, name_off: 3503, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 69, name_off: 3512, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 70, name_off: 3521, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 71, name_off: 3533, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 72, name_off: 3543, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 73, name_off: 3550, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 74, name_off: 3562, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 75, name_off: 3570, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 76, name_off: 3581, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 77, name_off: 3589, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 78, name_off: 3599, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 79, name_off: 3610, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 80, name_off: 3623, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 81, name_off: 3632, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 82, name_off: 3640, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 83, name_off: 3650, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 84, name_off: 3659, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 85, name_off: 3667, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 86, name_off: 3675, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 87, name_off: 3681, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 88, name_off: 3690, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 89, name_off: 3699, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 90, name_off: 3711, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 91, name_off: 3726, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 92, name_off: 3736, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 93, name_off: 3750, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 94, name_off: 3764, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 95, name_off: 3777, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 96, name_off: 3790, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 97, name_off: 3806, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 98, name_off: 3820, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 99, name_off: 3838, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 100, name_off: 3850, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 101, name_off: 3860, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 102, name_off: 3878, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 103, name_off: 3894, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 104, name_off: 3907, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 105, name_off: 3918, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 106, name_off: 3929, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 107, name_off: 3940, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 108, name_off: 3953, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 109, name_off: 3963, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 110, name_off: 3974, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 111, name_off: 3985, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 112, name_off: 3996, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 113, name_off: 4007, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 114, name_off: 4023, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 115, name_off: 4038, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 116, name_off: 4050, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 118, name_off: 4064, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 119, name_off: 4085, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 120, name_off: 4098, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 121, name_off: 4112, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 122, name_off: 4126, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 123, name_off: 4140, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 124, name_off: 4153, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 125, name_off: 4165, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 126, name_off: 4179, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 127, name_off: 4192, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 128, name_off: 4204, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 129, name_off: 4215, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 130, name_off: 4227, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 131, name_off: 4239, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 132, name_off: 4251, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 133, name_off: 4263, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 134, name_off: 4276, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 135, name_off: 4289, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 136, name_off: 4302, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 137, name_off: 4315, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 138, name_off: 4328, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 139, name_off: 4342, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 140, name_off: 4356, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 141, name_off: 4373, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 142, name_off: 4389, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 143, name_off: 4405, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 144, name_off: 4426, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 145, name_off: 4446, name_len: 23, _pad: 0 }, OrdinalEntry { ordinal: 146, name_off: 4469, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 147, name_off: 4491, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 148, name_off: 4509, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 149, name_off: 4527, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 150, name_off: 4547, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 151, name_off: 4555, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 152, name_off: 4565, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 153, name_off: 4576, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 154, name_off: 4586, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 155, name_off: 4599, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 156, name_off: 4613, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 157, name_off: 4626, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 158, name_off: 4633, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 159, name_off: 4640, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 160, name_off: 4650, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 161, name_off: 4661, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 162, name_off: 4674, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 163, name_off: 4688, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 164, name_off: 4699, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 165, name_off: 4711, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 166, name_off: 4722, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 167, name_off: 4731, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 168, name_off: 4740, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 169, name_off: 4757, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 170, name_off: 4774, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 171, name_off: 4794, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 172, name_off: 4801, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 173, name_off: 4819, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 174, name_off: 4829, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 175, name_off: 4837, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 176, name_off: 4847, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 177, name_off: 4857, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 178, name_off: 4873, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 179, name_off: 4893, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 180, name_off: 4909, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 181, name_off: 4920, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 182, name_off: 4932, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 183, name_off: 4939, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 184, name_off: 4950, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 185, name_off: 4966, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 186, name_off: 4976, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 187, name_off: 4991, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 188, name_off: 4998, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 189, name_off: 5015, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 190, name_off: 5032, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 191, name_off: 5045, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 192, name_off: 5065, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 193, name_off: 5078, name_len: 26, _pad: 0 }, OrdinalEntry { ordinal: 194, name_off: 5104, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 195, name_off: 5124, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 196, name_off: 5142, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 197, name_off: 5155, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 198, name_off: 5174, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 199, name_off: 5193, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 200, name_off: 5209, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 201, name_off: 5217, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 202, name_off: 5229, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 203, name_off: 5241, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 204, name_off: 5253, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 205, name_off: 5261, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 206, name_off: 5270, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 207, name_off: 5286, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 208, name_off: 5295, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 209, name_off: 5311, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 210, name_off: 5327, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 211, name_off: 5339, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 212, name_off: 5353, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 213, name_off: 5366, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 214, name_off: 5378, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 215, name_off: 5396, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 216, name_off: 5405, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 217, name_off: 5418, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 218, name_off: 5434, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 219, name_off: 5451, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 220, name_off: 5471, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 221, name_off: 5487, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 222, name_off: 5495, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 223, name_off: 5511, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 224, name_off: 5527, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 225, name_off: 5540, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 226, name_off: 5555, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 227, name_off: 5564, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 228, name_off: 5583, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 229, name_off: 5600, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 230, name_off: 5612, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 231, name_off: 5625, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 232, name_off: 5644, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 233, name_off: 5656, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 234, name_off: 5665, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 235, name_off: 5682, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 236, name_off: 5693, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 237, name_off: 5703, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 238, name_off: 5715, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 239, name_off: 5731, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 240, name_off: 5745, name_len: 22, _pad: 0 },
    OrdinalEntry { ordinal: 241, name_off: 5767, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 242, name_off: 5784, name_len: 25, _pad: 0 }, OrdinalEntry { ordinal: 243, name_off: 5809, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 244, name_off: 5827, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 245, name_off: 5836, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 246, name_off: 5858, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 247, name_off: 5873, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 248, name_off: 5882, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 249, name_off: 5904, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 250, name_off: 5920, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 251, name_off: 5932, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 252, name_off: 5949, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 253, name_off: 5959, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 254, name_off: 5970, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 255, name_off: 5991, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 256, name_off: 6004, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 257, name_off: 6017, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 258, name_off: 6030, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 259, name_off: 6045, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 260, name_off: 6064, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 261, name_off: 6078, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 262, name_off: 6095, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 263, name_off: 6104, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 264, name_off: 6120, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 265, name_off: 6133, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 266, name_off: 6148, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 267, name_off: 6163, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 268, name_off: 6176, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 269, name_off: 6189, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 270, name_off: 6205, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 271, name_off: 6219, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 272, name_off: 6236, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 273, name_off: 6244, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 274, name_off: 6260, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 275, name_off: 6278, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 276, name_off: 6291, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 277, name_off: 6301, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 278, name_off: 6313, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 279, name_off: 6327, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 280, name_off: 6344, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 282, name_off: 6357, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 283, name_off: 6370, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 284, name_off: 6384, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 285, name_off: 6406, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 286, name_off: 6413, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 287, name_off: 6429, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 288, name_off: 6447, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 289, name_off: 6466, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 290, name_off: 6477, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 291, name_off: 6489, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 292, name_off: 6505, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 293, name_off: 6524, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 294, name_off: 6538, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 299, name_off: 6554, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 301, name_off: 6565, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 306, name_off: 6578, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 308, name_off: 6585, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 309, name_off: 6595, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 314, name_off: 6608, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 319, name_off: 6618, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 320, name_off: 6632, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 321, name_off: 6643, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 322, name_off: 6655, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 323, name_off: 6674, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 324, name_off: 6685, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 325, name_off: 6695, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 326, name_off: 6704, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 331, name_off: 6719, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 332, name_off: 6738, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 333, name_off: 6747, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 334, name_off: 6757, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 335, name_off: 6771, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 336, name_off: 6784, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 337, name_off: 6805, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 341, name_off: 6822, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 343, name_off: 6836, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 356, name_off: 6851, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 357, name_off: 6871, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 358, name_off: 6889, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 359, name_off: 6895, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 362, name_off: 6902, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 368, name_off: 6908, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 369, name_off: 6916, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 370, name_off: 6926, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 371, name_off: 6944, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 372, name_off: 6962, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 373, name_off: 6983, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 400, name_off: 6995, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 402, name_off: 7008, name_len: 26, _pad: 0 }, OrdinalEntry { ordinal: 403, name_off: 7034, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 404, name_off: 7049, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 406, name_off: 7061, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 407, name_off: 7073, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 408, name_off: 7083, name_len: 24, _pad: 0 }, OrdinalEntry { ordinal: 410, name_off: 7107, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 411, name_off: 7117, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 412, name_off: 7127, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 413, name_off: 7137, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 414, name_off: 7147, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 415, name_off: 7157, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 416, name_off: 7172, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 417, name_off: 7186, name_len: 26, _pad: 0 },
    OrdinalEntry { ordinal: 418, name_off: 7212, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 420, name_off: 7230, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 421, name_off: 7239, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 422, name_off: 7248, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 423, name_off: 7262, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 430, name_off: 7284, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 431, name_off: 7291, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 432, name_off: 7300, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 433, name_off: 7309, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 434, name_off: 7320, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 435, name_off: 7338, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 436, name_off: 7349, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 437, name_off: 7360, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 438, name_off: 7373, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 445, name_off: 7386, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 447, name_off: 7398, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 451, name_off: 7413, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 452, name_off: 7433, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 454, name_off: 7447, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 455, name_off: 7465, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 456, name_off: 7474, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 457, name_off: 7489, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 458, name_off: 7500, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 459, name_off: 7513, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 460, name_off: 7521, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 461, name_off: 7541, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 462, name_off: 7561, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 463, name_off: 7576, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 464, name_off: 7590, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 465, name_off: 7600, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 466, name_off: 7610, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 470, name_off: 7623, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 471, name_off: 7633, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 472, name_off: 7641, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 473, name_off: 7649, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 480, name_off: 7657, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 481, name_off: 7676, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 482, name_off: 7690, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 483, name_off: 7705, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 484, name_off: 2566, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 499, name_off: 7725, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 501, name_off: 7738, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 502, name_off: 7749, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 503, name_off: 7761, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 504, name_off: 7773, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 505, name_off: 7784, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 506, name_off: 7798, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 507, name_off: 7811, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 508, name_off: 7827, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 509, name_off: 7841, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 510, name_off: 7857, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 511, name_off: 7874, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 512, name_off: 7893, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 513, name_off: 7910, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 514, name_off: 7921, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 515, name_off: 7935, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 516, name_off: 7951, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 517, name_off: 7962, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 518, name_off: 7979, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 519, name_off: 7999, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 520, name_off: 8011, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 521, name_off: 8027, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 522, name_off: 8037, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 523, name_off: 8048, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 524, name_off: 8069, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 525, name_off: 8081, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 526, name_off: 8098, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 527, name_off: 8118, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 528, name_off: 8138, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 529, name_off: 8157, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 530, name_off: 8175, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 531, name_off: 8195, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 532, name_off: 8214, name_len: 19, _pad: 0 },
];

pub static MOD_GDI_EXPORTS: [OrdinalEntry; 282] = [
    OrdinalEntry { ordinal: 1, name_off: 8233, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 8243, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 8252, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 8262, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 8269, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 8278, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 8293, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 8, name_off: 8310, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 9, name_off: 8331, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 10, name_off: 8343, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 8363, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 12, name_off: 8375, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 13, name_off: 8387, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 14, name_off: 8401, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 15, name_off: 8415, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 16, name_off: 8430, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 17, name_off: 8444, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 18, name_off: 8461, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 19, name_off: 8477, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 20, name_off: 8483, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 21, name_off: 8489, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 22, name_off: 8504, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 23, name_off: 8521, name_len: 3, _pad: 0 }, OrdinalEntry { ordinal: 24, name_off: 8524, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 25, name_off: 8531, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 26, name_off: 8540, name_len: 3, _pad: 0 }, OrdinalEntry { ordinal: 27, name_off: 8543, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 28, name_off: 8552, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 29, name_off: 8561, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 30, name_off: 8567, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 31, name_off: 8573, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 32, name_off: 8581, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 33, name_off: 8594, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 34, name_off: 8601, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 35, name_off: 8607, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 36, name_off: 8617, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 37, name_off: 8624, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 38, name_off: 8632, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 39, name_off: 8638, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 40, name_off: 8647, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 41, name_off: 8654, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 42, name_off: 8662, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 43, name_off: 8671, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 44, name_off: 8679, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 45, name_off: 8692, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 46, name_off: 2566, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 47, name_off: 8704, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 48, name_off: 8714, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 49, name_off: 8726, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 50, name_off: 8746, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 51, name_off: 8765, name_len: 22, _pad: 0 },
    OrdinalEntry { ordinal: 52, name_off: 8787, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 53, name_off: 8805, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 54, name_off: 8813, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 55, name_off: 8830, name_len: 25, _pad: 0 }, OrdinalEntry { ordinal: 56, name_off: 8855, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 57, name_off: 8865, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 58, name_off: 8883, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 60, name_off: 8899, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 61, name_off: 8917, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 62, name_off: 8926, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 63, name_off: 8943, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 64, name_off: 8959, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 65, name_off: 8972, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 66, name_off: 8993, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 67, name_off: 9009, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 68, name_off: 9015, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 69, name_off: 9023, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 70, name_off: 9035, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 71, name_off: 9044, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 72, name_off: 9055, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 73, name_off: 9063, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 74, name_off: 9077, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 75, name_off: 9090, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 76, name_off: 9100, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 77, name_off: 9109, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 78, name_off: 9119, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 79, name_off: 9137, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 80, name_off: 9145, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 81, name_off: 9158, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 82, name_off: 9168, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 83, name_off: 9177, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 84, name_off: 9185, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 85, name_off: 9200, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 86, name_off: 9207, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 87, name_off: 9216, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 88, name_off: 9230, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 89, name_off: 9247, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 90, name_off: 9268, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 91, name_off: 9280, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 92, name_off: 9293, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 93, name_off: 9304, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 94, name_off: 9318, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 95, name_off: 9332, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 96, name_off: 9346, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 97, name_off: 9358, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 98, name_off: 9370, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 99, name_off: 9386, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 100, name_off: 9392, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 101, name_off: 9399, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 102, name_off: 9408, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 103, name_off: 9420, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 104, name_off: 9429, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 105, name_off: 9440, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 106, name_off: 9452, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 117, name_off: 9465, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 119, name_off: 9473, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 121, name_off: 9488, name_len: 5, _pad: 0 },
    OrdinalEntry { ordinal: 122, name_off: 9493, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 123, name_off: 9505, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 124, name_off: 9517, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 125, name_off: 9528, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 126, name_off: 9542, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 127, name_off: 9555, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 128, name_off: 9569, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 129, name_off: 9575, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 130, name_off: 9585, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 131, name_off: 9598, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 132, name_off: 9611, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 133, name_off: 9625, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 134, name_off: 9639, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 135, name_off: 9648, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 136, name_off: 9654, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 148, name_off: 9672, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 149, name_off: 9683, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 150, name_off: 9694, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 151, name_off: 9709, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 153, name_off: 9721, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 154, name_off: 9729, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 155, name_off: 9744, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 156, name_off: 9754, name_len: 23, _pad: 0 }, OrdinalEntry { ordinal: 159, name_off: 9777, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 160, name_off: 9792, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 161, name_off: 9807, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 162, name_off: 9817, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 163, name_off: 9835, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 169, name_off: 9853, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 170, name_off: 9862, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 172, name_off: 9873, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 173, name_off: 9883, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 175, name_off: 9893, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 176, name_off: 9905, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 179, name_off: 9923, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 180, name_off: 9933, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 181, name_off: 9943, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 190, name_off: 9955, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 191, name_off: 9964, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 192, name_off: 9973, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 193, name_off: 9985, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 194, name_off: 9998, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 195, name_off: 10011, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 196, name_off: 10023, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 201, name_off: 10044, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 202, name_off: 10052, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 206, name_off: 10063, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 207, name_off: 10075, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 208, name_off: 10084, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 209, name_off: 10092, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 210, name_off: 10099, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 211, name_off: 10114, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 212, name_off: 10122, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 213, name_off: 10130, name_len: 5, _pad: 0 },
    OrdinalEntry { ordinal: 214, name_off: 10135, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 215, name_off: 10147, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 216, name_off: 10161, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 217, name_off: 10173, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 218, name_off: 10182, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 219, name_off: 10197, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 220, name_off: 10210, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 230, name_off: 10221, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 231, name_off: 10229, name_len: 5, _pad: 0 },
    OrdinalEntry { ordinal: 232, name_off: 10234, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 233, name_off: 10243, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 234, name_off: 10251, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 235, name_off: 10257, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 240, name_off: 10265, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 241, name_off: 10272, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 242, name_off: 10282, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 243, name_off: 10293, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 244, name_off: 10301, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 245, name_off: 10310, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 246, name_off: 10321, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 247, name_off: 10335, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 248, name_off: 10347, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 250, name_off: 10355, name_len: 4, _pad: 0 }, OrdinalEntry { ordinal: 253, name_off: 10359, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 254, name_off: 10374, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 300, name_off: 10383, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 301, name_off: 10402, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 302, name_off: 10418, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 303, name_off: 10435, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 304, name_off: 10453, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 305, name_off: 10473, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 306, name_off: 10490, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 307, name_off: 10507, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 308, name_off: 10523, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 309, name_off: 10544, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 310, name_off: 10559, name_len: 26, _pad: 0 },
    OrdinalEntry { ordinal: 311, name_off: 10585, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 312, name_off: 10596, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 313, name_off: 10618, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 314, name_off: 10635, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 330, name_off: 10651, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 332, name_off: 10667, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 345, name_off: 10682, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 346, name_off: 10694, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 348, name_off: 10706, name_len: 5, _pad: 0 },
    OrdinalEntry { ordinal: 349, name_off: 10711, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 350, name_off: 10725, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 351, name_off: 10737, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 352, name_off: 10747, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 353, name_off: 10768, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 354, name_off: 10788, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 355, name_off: 10801, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 360, name_off: 10811, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 361, name_off: 10824, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 362, name_off: 10840, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 363, name_off: 10857, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 364, name_off: 10874, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 365, name_off: 10891, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 366, name_off: 10912, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 367, name_off: 10924, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 368, name_off: 10938, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 370, name_off: 10951, name_len: 22, _pad: 0 }, OrdinalEntry { ordinal: 372, name_off: 10973, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 373, name_off: 10985, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 374, name_off: 11004, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 375, name_off: 11023, name_len: 23, _pad: 0 },
    OrdinalEntry { ordinal: 376, name_off: 11046, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 377, name_off: 11053, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 378, name_off: 11061, name_len: 6, _pad: 0 },
    OrdinalEntry { ordinal: 379, name_off: 11067, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 380, name_off: 11076, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 381, name_off: 11083, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 382, name_off: 11095, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 400, name_off: 11103, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 401, name_off: 11118, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 403, name_off: 11131, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 405, name_off: 11139, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 407, name_off: 11151, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 409, name_off: 11167, name_len: 27, _pad: 0 }, OrdinalEntry { ordinal: 410, name_off: 11194, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 411, name_off: 11209, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 412, name_off: 11222, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 439, name_off: 11240, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 440, name_off: 11253, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 441, name_off: 11262, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 442, name_off: 11271, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 443, name_off: 11285, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 444, name_off: 11302, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 445, name_off: 11320, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 449, name_off: 11341, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 450, name_off: 11357, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 451, name_off: 11368, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 452, name_off: 11388, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 460, name_off: 11399, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 461, name_off: 11417, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 462, name_off: 11431, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 463, name_off: 11442, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 464, name_off: 11459, name_len: 27, _pad: 0 }, OrdinalEntry { ordinal: 465, name_off: 11486, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 466, name_off: 11501, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 467, name_off: 11517, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 468, name_off: 11530, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 469, name_off: 11550, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 470, name_off: 11563, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 471, name_off: 11583, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 472, name_off: 11601, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 473, name_off: 11617, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 474, name_off: 11633, name_len: 14, _pad: 0 },
    OrdinalEntry { ordinal: 475, name_off: 11647, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 476, name_off: 11661, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 477, name_off: 11680, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 478, name_off: 11697, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 479, name_off: 11717, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 480, name_off: 11733, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 481, name_off: 11749, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 482, name_off: 11763, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 483, name_off: 11777, name_len: 8, _pad: 0 },
    OrdinalEntry { ordinal: 484, name_off: 11785, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 485, name_off: 11803, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 486, name_off: 11819, name_len: 22, _pad: 0 },
];

pub static MOD_KEYBOARD_EXPORTS: [OrdinalEntry; 20] = [
    OrdinalEntry { ordinal: 1, name_off: 11841, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 11848, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 11854, name_len: 7, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 11861, name_len: 7, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 11868, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 11877, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 11886, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 100, name_off: 11894, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 126, name_off: 11912, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 127, name_off: 11923, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 128, name_off: 11931, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 129, name_off: 11941, name_len: 9, _pad: 0 },
    OrdinalEntry { ordinal: 130, name_off: 11950, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 131, name_off: 11965, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 132, name_off: 11978, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 133, name_off: 11991, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 134, name_off: 12005, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 135, name_off: 12018, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 136, name_off: 12031, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 137, name_off: 12045, name_len: 14, _pad: 0 },
];

pub static MOD_SYSTEM_EXPORTS: [OrdinalEntry; 10] = [
    OrdinalEntry { ordinal: 1, name_off: 12059, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 12072, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 12089, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 12104, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 12122, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 12141, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 12159, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 8, name_off: 12175, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 9, name_off: 12189, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 20, name_off: 12206, name_len: 8, _pad: 0 },
];

pub static MOD_SOUND_EXPORTS: [OrdinalEntry; 18] = [
    OrdinalEntry { ordinal: 1, name_off: 12214, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 12223, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 12233, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 12250, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 12262, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 12276, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 12292, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 8, name_off: 12305, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 9, name_off: 12318, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 10, name_off: 12328, name_len: 9, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 12337, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 12, name_off: 12351, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 13, name_off: 12364, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 14, name_off: 12379, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 15, name_off: 12396, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 16, name_off: 12414, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 17, name_off: 12431, name_len: 6, _pad: 0 }, OrdinalEntry { ordinal: 18, name_off: 12437, name_len: 11, _pad: 0 },
];

pub static MOD_SHELL_EXPORTS: [OrdinalEntry; 25] = [
    OrdinalEntry { ordinal: 1, name_off: 12448, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 12458, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 12470, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 12481, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 12493, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 12504, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 12517, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 9, name_off: 12527, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 12542, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 12, name_off: 12555, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 13, name_off: 12565, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 20, name_off: 12579, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 21, name_off: 12591, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 22, name_off: 12605, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 32, name_off: 12615, name_len: 3, _pad: 0 },
    OrdinalEntry { ordinal: 33, name_off: 12618, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 34, name_off: 12630, name_len: 11, _pad: 0 }, OrdinalEntry { ordinal: 36, name_off: 12641, name_len: 21, _pad: 0 },
    OrdinalEntry { ordinal: 37, name_off: 12662, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 38, name_off: 12680, name_len: 21, _pad: 0 }, OrdinalEntry { ordinal: 39, name_off: 12701, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 100, name_off: 12720, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 101, name_off: 12736, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 102, name_off: 12750, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 103, name_off: 12767, name_len: 13, _pad: 0 },
];

pub static MOD_COMMDLG_EXPORTS: [OrdinalEntry; 26] = [
    OrdinalEntry { ordinal: 1, name_off: 12780, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 12795, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 12810, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 6, name_off: 12821, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 7, name_off: 12836, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 8, name_off: 12851, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 9, name_off: 12863, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 12878, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 12, name_off: 12886, name_len: 11, _pad: 0 },
    OrdinalEntry { ordinal: 13, name_off: 12897, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 14, name_off: 12912, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 15, name_off: 12930, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 16, name_off: 12940, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 18, name_off: 12957, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 19, name_off: 12974, name_len: 18, _pad: 0 },
    OrdinalEntry { ordinal: 20, name_off: 12992, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 21, name_off: 13000, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 22, name_off: 13012, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 23, name_off: 13029, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 25, name_off: 13044, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 26, name_off: 13054, name_len: 20, _pad: 0 },
    OrdinalEntry { ordinal: 27, name_off: 13074, name_len: 12, _pad: 0 }, OrdinalEntry { ordinal: 28, name_off: 13086, name_len: 3, _pad: 0 }, OrdinalEntry { ordinal: 29, name_off: 13089, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 30, name_off: 13101, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 31, name_off: 13114, name_len: 12, _pad: 0 },
];

pub static MOD_DDEML_EXPORTS: [OrdinalEntry; 38] = [
    OrdinalEntry { ordinal: 1, name_off: 13086, name_len: 3, _pad: 0 }, OrdinalEntry { ordinal: 2, name_off: 13126, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 3, name_off: 13139, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 4, name_off: 13154, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 5, name_off: 13168, name_len: 18, _pad: 0 }, OrdinalEntry { ordinal: 6, name_off: 13186, name_len: 17, _pad: 0 },
    OrdinalEntry { ordinal: 7, name_off: 13203, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 8, name_off: 13213, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 9, name_off: 13226, name_len: 16, _pad: 0 },
    OrdinalEntry { ordinal: 10, name_off: 13242, name_len: 16, _pad: 0 }, OrdinalEntry { ordinal: 11, name_off: 13258, name_len: 20, _pad: 0 }, OrdinalEntry { ordinal: 12, name_off: 13278, name_len: 21, _pad: 0 },
    OrdinalEntry { ordinal: 13, name_off: 13299, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 14, name_off: 13312, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 15, name_off: 13331, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 16, name_off: 13341, name_len: 10, _pad: 0 }, OrdinalEntry { ordinal: 17, name_off: 13351, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 18, name_off: 13364, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 19, name_off: 13379, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 20, name_off: 13396, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 21, name_off: 13411, name_len: 21, _pad: 0 },
    OrdinalEntry { ordinal: 22, name_off: 13432, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 23, name_off: 13451, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 24, name_off: 13465, name_len: 19, _pad: 0 },
    OrdinalEntry { ordinal: 26, name_off: 13484, name_len: 17, _pad: 0 }, OrdinalEntry { ordinal: 27, name_off: 13501, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 28, name_off: 13515, name_len: 13, _pad: 0 },
    OrdinalEntry { ordinal: 29, name_off: 13528, name_len: 13, _pad: 0 }, OrdinalEntry { ordinal: 30, name_off: 13541, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 31, name_off: 13556, name_len: 10, _pad: 0 },
    OrdinalEntry { ordinal: 32, name_off: 13566, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 33, name_off: 13581, name_len: 14, _pad: 0 }, OrdinalEntry { ordinal: 34, name_off: 13595, name_len: 15, _pad: 0 },
    OrdinalEntry { ordinal: 35, name_off: 13610, name_len: 15, _pad: 0 }, OrdinalEntry { ordinal: 36, name_off: 13625, name_len: 19, _pad: 0 }, OrdinalEntry { ordinal: 37, name_off: 13644, name_len: 12, _pad: 0 },
    OrdinalEntry { ordinal: 38, name_off: 13656, name_len: 8, _pad: 0 }, OrdinalEntry { ordinal: 39, name_off: 13664, name_len: 11, _pad: 0 },
];

#[inline]
pub fn module_table(module_id: u32) -> &'static [OrdinalEntry] {
    match module_id {
        MOD_KERNEL => &MOD_KERNEL_EXPORTS,
        MOD_USER => &MOD_USER_EXPORTS,
        MOD_GDI => &MOD_GDI_EXPORTS,
        MOD_KEYBOARD => &MOD_KEYBOARD_EXPORTS,
        MOD_SYSTEM => &MOD_SYSTEM_EXPORTS,
        MOD_SOUND => &MOD_SOUND_EXPORTS,
        MOD_SHELL => &MOD_SHELL_EXPORTS,
        MOD_COMMDLG => &MOD_COMMDLG_EXPORTS,
        MOD_DDEML => &MOD_DDEML_EXPORTS,
        _ => &[],
    }
}

#[inline]
pub fn module_id_from_ascii(name: &[u8]) -> u32 {
    let eq = |a: &[u8], b: &[u8]| -> bool {
        if a.len() != b.len() { return false; }
        let mut i = 0;
        while i < a.len() {
            let c = a[i];
            let u = if c >= b'a' && c <= b'z' { c - 32 } else { c };
            if u != b[i] { return false; }
            i += 1;
        }
        true
    };
    if eq(name, b"KERNEL") || eq(name, b"KRNL386") || eq(name, b"KRNL286") { return MOD_KERNEL; }
    if eq(name, b"USER") || eq(name, b"USER32") { return MOD_USER; }
    if eq(name, b"GDI") || eq(name, b"GDI32") { return MOD_GDI; }
    if eq(name, b"KEYBOARD") || eq(name, b"KBD") { return MOD_KEYBOARD; }
    if eq(name, b"SYSTEM") { return MOD_SYSTEM; }
    if eq(name, b"SOUND") { return MOD_SOUND; }
    if eq(name, b"SHELL") { return MOD_SHELL; }
    if eq(name, b"COMMDLG") { return MOD_COMMDLG; }
    if eq(name, b"DDEML") { return MOD_DDEML; }
    MOD_UNKNOWN
}

/// Binary-search ordinal resolution in O(log N). Returns packed `(name_off << 16) | name_len`, or 0.
#[inline]
pub fn resolve_ordinal(module_id: u32, ordinal: u32) -> u32 {
    let table = module_table(module_id);
    if table.is_empty() || ordinal > 0xFFFF { return 0; }
    let target = ordinal as u16;
    let mut lo = 0usize;
    let mut hi = table.len();
    while lo < hi {
        let mid = lo + ((hi - lo) >> 1);
        let o = table[mid].ordinal;
        if o == target {
            return ((table[mid].name_off as u32) << 16) | (table[mid].name_len as u32);
        } else if o < target {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    0
}

/// Case-insensitive export name resolution. Returns ordinal, or 0 if not found.
#[inline]
pub fn resolve_name(module_id: u32, name: &[u8]) -> u32 {
    let table = module_table(module_id);
    if table.is_empty() || name.is_empty() { return 0; }
    let nlen = name.len();
    let mut i = 0usize;
    while i < table.len() {
        let e = table[i];
        if e.name_len as usize == nlen {
            let start = e.name_off as usize;
            let mut j = 0usize;
            let mut matched = true;
            while j < nlen {
                let a = name[j];
                let b = ORDINAL_STRINGS[start + j];
                let ua = if a >= b'a' && a <= b'z' { a - 32 } else { a };
                let ub = if b >= b'a' && b <= b'z' { b - 32 } else { b };
                if ua != ub { matched = false; break; }
                j += 1;
            }
            if matched { return e.ordinal as u32; }
        }
        i += 1;
    }
    0
}
