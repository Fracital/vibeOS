// Microsoft Edge WebView2 (WebView2Loader.dll + COM vtable hierarchy) and
// Stomp / vibeBrowser iframe host bridge for x86-32 Win32 HRT.

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { HleImportRegistry } from './peLoader';

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;
export type ReturnCdeclFn = (cpu: X86Cpu, retVal: number) => void;

// Standard HRESULT constants
export const S_OK = 0x0000_0000;
export const S_FALSE = 0x0000_0001;
export const E_NOTIMPL = 0x8000_4001;
export const E_NOINTERFACE = 0x8000_4002;
export const E_POINTER = 0x8000_4003;
export const E_FAIL = 0x8000_4005;
export const E_INVALIDARG = 0x8007_0057;
export const HRESULT_ERROR_FILE_NOT_FOUND = 0x8007_0002;

export const WEBVIEW2_RUNTIME_VERSION = '132.0.2957.127';
export const DEFAULT_WEBVIEW2_VERSION = WEBVIEW2_RUNTIME_VERSION;
export const WEBVIEW2_CLIENT_GUID = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
export const WEBVIEW2_RUNTIME_NAME = 'Microsoft Edge WebView2 Runtime';
export const WEBVIEW2_RUNTIME_LOCATION =
	'C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\132.0.2957.127';
export const DEFAULT_USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 Edg/132.0.2957.127';

export interface WebView2RegistryEntry {
	root: 'HKLM' | 'HKCU';
	subKey: string;
	values: {
		pv: string;
		name: string;
		location: string;
	};
}

export function getWebView2RegistryEntries(
	version = WEBVIEW2_RUNTIME_VERSION,
	location = WEBVIEW2_RUNTIME_LOCATION,
): WebView2RegistryEntry[] {
	const values = {
		pv: version,
		name: WEBVIEW2_RUNTIME_NAME,
		location,
	};
	return [
		{
			root: 'HKLM',
			subKey: `SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_GUID}`,
			values: { ...values },
		},
		{
			root: 'HKLM',
			subKey: `SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_GUID}`,
			values: { ...values },
		},
		{
			root: 'HKCU',
			subKey: `Software\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_GUID}`,
			values: { ...values },
		},
	];
}

// CoreWebView2 enum constants
export const COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL = 0;
export const COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_NONE = 0;
export const COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT = 1;
export const COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_SHARED_WORKER = 2;
export const COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_SERVICE_WORKER = 4;
export const COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL = 0xffff_ffff;
export const COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY = 0;
export const COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_ALLOW = 1;
export const COREWEBVIEW2_HOST_RESOURCE_ACCESS_KIND_DENY_CORS = 2;
export const COREWEBVIEW2_PERMISSION_STATE_DEFAULT = 0;
export const COREWEBVIEW2_PERMISSION_STATE_ALLOW = 1;
export const COREWEBVIEW2_PERMISSION_STATE_DENY = 2;
export const COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC = 0;
export const COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN = 0;
export const COREWEBVIEW2_KEY_EVENT_KIND_KEY_UP = 1;
export const COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN = 2;
export const COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_UP = 3;
export const COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN = 0;
export const COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE = 6;
export const COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT = 7;
export const COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED = 8;
export const COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED = 9;
export const COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED = 10;
export const COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR = 11;
export const COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT = 14;
export const COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED = 15;
export const COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET = 16;
export const COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED = 17;
export const COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE = 18;

export interface WebView2Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

export interface WebView2Color {
	a: number;
	r: number;
	g: number;
	b: number;
}

export interface VirtualHostMapping {
	hostName: string;
	folderPath: string;
	accessKind: number;
}

export interface WebView2ResourceFilter {
	uriPattern: string;
	resourceContext: number;
	requestSourceKinds: number;
}

export interface WebView2ResourceResponseData {
	statusCode: number;
	reasonPhrase: string;
	headers: Record<string, string>;
	body: Uint8Array;
	streamPtr: number;
}

export interface WebView2HostCallbacks {
	onWebMessageFromPage?: (controllerId: number, message: string, isJson: boolean) => void;
	onNavigationStarting?: (controllerId: number, uri: string) => boolean | void;
	onNavigationCompleted?: (
		controllerId: number,
		uri: string,
		isSuccess: boolean,
		statusCode: number,
		webErrorStatus?: number,
	) => void;
	onLaunchingExternalUriScheme?: (
		controllerId: number,
		uri: string,
		initiatingOrigin: string,
		isUserInitiated: boolean,
	) => boolean | void;
	onResourceRequest?: (
		controllerId: number,
		uri: string,
		method: string,
		headers: Record<string, string>,
	) => WebView2ResourceResponseData | null;
}

export interface StompFrameLike {
	url: string | null;
	go(url: string): Promise<void>;
	back(): Promise<boolean>;
	forward(): Promise<boolean>;
	reload(): Promise<boolean>;
}

export interface WebView2HostAdapter {
	createSurface(controllerId: number, hwnd: number, bounds: WebView2Rect, visible: boolean): void;
	updateBounds(controllerId: number, bounds: WebView2Rect, zoomFactor: number): void;
	setVisible(controllerId: number, visible: boolean): void;
	setBackgroundColor?(controllerId: number, color: WebView2Color): void;
	navigate(controllerId: number, url: string, virtualHostMap: ReadonlyMap<string, VirtualHostMapping>): void;
	navigateToString(controllerId: number, html: string): void;
	reload(controllerId: number): void;
	stop(controllerId: number): void;
	goBack?(controllerId: number): void;
	goForward?(controllerId: number): void;
	executeScript(controllerId: number, script: string): string;
	executeScriptAsync?(controllerId: number, script: string): Promise<string>;
	addDocumentCreatedScript(controllerId: number, scriptId: string, script: string): void;
	removeDocumentCreatedScript(controllerId: number, scriptId: string): void;
	postWebMessage(controllerId: number, message: string, isJson: boolean): void;
	setVirtualHostMapping?(controllerId: number, hostName: string, folderPath: string, accessKind: number): void;
	clearVirtualHostMapping?(controllerId: number, hostName: string): void;
	onResourceSwap?(controllerId: number, uri: string, response: WebView2ResourceResponseData): void;
	getSurfaceIframe?(controllerId: number): HTMLIFrameElement | null;
	syncContainers?(): void;
	setCallbacks?(callbacks: WebView2HostCallbacks): void;
	close(controllerId: number): void;
}

export interface WebView2EngineOptions {
	browserVersion?: string;
	userDataFolder?: string;
	hostAdapter?: WebView2HostAdapter;
	hostContainer?: HTMLElement | null;
	getHostContainer?: (hwnd: number) => HTMLElement | null;
	invokeGuestStdcall?: (funcAddr: number, args: number[]) => number;
	readStreamBytes?: (streamPtr: number, mem: GuestMemory) => Uint8Array | null;
	getWindowBounds?: (hwnd: number) => WebView2Rect | null;
}

export interface StompWebView2HostOptions {
	getHostContainer: (hwnd: number) => HTMLElement | null;
	stompProxyUrl?: (url: string) => string;
	unwrapStompUrl?: (proxiedUrl: string) => string | null;
	createStompFrame?: (iframe: HTMLIFrameElement) => Promise<StompFrameLike | null>;
	resolveVirtualFile?: (
		folderPath: string,
		relativePath: string,
	) => { body: string | Uint8Array; mimeType?: string } | null;
	onWebMessageFromPage?: (controllerId: number, message: string, isJson: boolean) => void;
	onNavigationStarting?: (controllerId: number, uri: string) => boolean | void;
	onNavigationCompleted?: (
		controllerId: number,
		uri: string,
		isSuccess: boolean,
		statusCode: number,
		webErrorStatus?: number,
	) => void;
	onLaunchingExternalUriScheme?: (
		controllerId: number,
		uri: string,
		initiatingOrigin: string,
		isUserInitiated: boolean,
	) => boolean | void;
	onResourceRequest?: (
		controllerId: number,
		uri: string,
		method: string,
		headers: Record<string, string>,
	) => WebView2ResourceResponseData | null;
}

// ============================================================================
// GUID / IID catalog for QueryInterface across all versioned WebView2 IIDs
// ============================================================================

const IID_IUNKNOWN = '00000000-0000-0000-c000-000000000046';

export const WEBVIEW2_IIDS = {
	IUnknown: IID_IUNKNOWN,

	// ICoreWebView2Environment (1-14)
	ICoreWebView2Environment: 'b96d755e-0319-4e92-a296-23436f46a1fc',
	ICoreWebView2Environment2: '41f3632b-5ef4-404f-ad82-2d606c5a9a21',
	ICoreWebView2Environment3: '80a22ae3-be7c-4ce2-afe1-5a50056cdeeb',
	ICoreWebView2Environment4: '20944379-6dcf-41d6-a0a0-abc0fc50de0d',
	ICoreWebView2Environment5: '319e423d-e0d7-4b8d-9254-ae9475de9b17',
	ICoreWebView2Environment6: 'e59ee362-acbd-4857-9a8e-d3644d9459a9',
	ICoreWebView2Environment7: '43c22296-3bbd-43a4-9c00-5c0df6dd29a2',
	ICoreWebView2Environment8: 'd6eb91dd-c3d2-45e5-bd29-6dc2bc4de9cf',
	ICoreWebView2Environment9: 'f06f41bf-4b5a-49d8-b9f6-fa16cd29f274',
	ICoreWebView2Environment10: 'ee0eb9df-6f12-46ce-b53f-3f47b9c928e0',
	ICoreWebView2Environment11: 'f0913dc6-a0ec-42ef-9805-46da3a2667ba',
	ICoreWebView2Environment12: 'f503db9b-739f-48dd-b151-fdfcf253f54e',
	ICoreWebView2Environment13: 'af641f58-72b2-11ee-b962-0242ac120002',
	ICoreWebView2Environment14: 'a5e9fad9-c875-59da-9bd7-473aa5ca1cef',

	// ICoreWebView2Controller (1-4)
	ICoreWebView2Controller: '4d00c0d1-9434-4eb6-8078-8697a560334f',
	ICoreWebView2Controller2: 'c979903e-d4ca-4228-92eb-47ee3fa96eab',
	ICoreWebView2Controller3: 'f9614724-5d2b-41dc-aef7-73d62b51543b',
	ICoreWebView2Controller4: '97d418d5-a426-4e49-a151-e1a10f327d9e',

	// ICoreWebView2 (1-23)
	ICoreWebView2: '76eceacb-0462-4d94-ac83-423a6793775e',
	ICoreWebView2_2: '9e8f0cf8-e670-4b5e-b2bc-73e061e3184c',
	ICoreWebView2_3: 'a0d6df20-3b92-416d-aa0c-437a9c727857',
	ICoreWebView2_4: '20d02d59-6df2-42dc-bd06-f98a694b1302',
	ICoreWebView2_5: 'bedb11b8-d63c-11eb-b8bc-0242ac130003',
	ICoreWebView2_6: '499aadac-d92c-4589-8a75-111bfc167795',
	ICoreWebView2_7: '79c24d83-09a3-45ae-9418-487f32a58740',
	ICoreWebView2_8: 'e9632730-6e1e-43ab-b7b8-7b2c9e62e094',
	ICoreWebView2_9: '4d7b2eab-9fdc-468d-b998-a9260b5ed651',
	ICoreWebView2_10: 'b1690564-6f5a-4983-8e48-31d1143fecdb',
	ICoreWebView2_11: '0be78e56-c193-4051-b943-23b460c08bdb',
	ICoreWebView2_12: '35d69927-bcfa-4566-9349-6b3e0d154cac',
	ICoreWebView2_13: 'f75f09a8-667e-4983-88d6-c8773f315e84',
	ICoreWebView2_14: '6daa4f10-4a90-4753-8898-77c5df534165',
	ICoreWebView2_15: '517b2d1d-7dae-4a66-a4f4-10352ffb9518',
	ICoreWebView2_16: '0eb34dc9-9f91-41e1-8639-95cd5943906f',
	ICoreWebView2_17: '702e75d4-fd44-434d-9d70-1a68a6b1192a',
	ICoreWebView2_18: '7a626017-28be-49b2-b865-3ba2b3522d90',
	ICoreWebView2_19: '6921f954-79b0-437f-a997-c85811897c68',
	ICoreWebView2_20: 'b4bc1926-7305-11ee-b962-0242ac120002',
	ICoreWebView2_21: 'c4980dea-587b-43b9-8143-3ef3bf552d95',
	ICoreWebView2_22: 'db75dfc7-a857-4632-a398-6969dde26c0a',
	ICoreWebView2_23: '508f0db5-90c4-5872-90a7-267a91377502',

	// ICoreWebView2Settings (1-9)
	ICoreWebView2Settings: 'e562e4f0-d7fa-43ac-8d71-c05150499f00',
	ICoreWebView2Settings2: 'ee9a0f68-f46c-4e32-ac23-ef8cac224d2a',
	ICoreWebView2Settings3: 'fdb5ab74-af33-4854-84f0-0a631deb5eba',
	ICoreWebView2Settings4: 'cb56846c-4168-4d53-b04f-03b6d6796ff2',
	ICoreWebView2Settings5: '183e7052-1d03-43a0-ab99-98e043b66b39',
	ICoreWebView2Settings6: '11cb3acd-9bc8-43b8-83bf-f40753714f87',
	ICoreWebView2Settings7: '488dc902-35ef-42d2-bc7d-94b65c4bc49c',
	ICoreWebView2Settings8: '9e6b0e8f-86ad-4e81-8147-a9b5edb68650',
	ICoreWebView2Settings9: '0528a73b-e92d-49f4-927a-eab547dd82c6',

	// ICoreWebView2Profile (1-8)
	ICoreWebView2Profile: '79110ad3-cd5d-4373-8bc3-c60658f17a5f',
	ICoreWebView2Profile2: 'fa740d4b-5eae-4344-a8ad-74be31925397',
	ICoreWebView2Profile3: 'b188e659-5685-4e05-bdba-fc640e0f1992',
	ICoreWebView2Profile4: '8f4ae680-192e-4ec8-833a-21cfcadaef62',
	ICoreWebView2Profile5: '2ee5b76e-6e80-4df2-bcd3-d4ec3340a01b',
	ICoreWebView2Profile6: 'bd82fa6a-1d65-4c33-b2b4-0393020cc61b',
	ICoreWebView2Profile7: '7b4c7906-a1aa-4cb4-b723-db09f813d541',
	ICoreWebView2Profile8: 'fbf70c2f-eb1f-4383-85a0-163e92044011',

	// Cookie, HTTP, Resource, EventArgs, Deferral, DevTools
	ICoreWebView2CookieManager: '177cd9e7-b6f5-451a-94a0-5d7a3a4c4141',
	ICoreWebView2Cookie: 'ad26d6be-1486-43e6-bf87-a2034006ca21',
	ICoreWebView2CookieList: 'f7f6f714-5d2a-43c6-9503-346ece02d186',
	ICoreWebView2HttpRequestHeaders: 'e86cac0e-5523-465c-b536-8fb9fc8c8c60',
	ICoreWebView2HttpResponseHeaders: '03c5ff5a-9b45-4a88-881c-89a9f328619c',
	ICoreWebView2WebResourceRequest: '97055cd4-512c-4264-8b5f-e3f446cea6a5',
	ICoreWebView2WebResourceResponse: 'aafcc94f-fa27-48fd-97df-830ef75aaec9',
	ICoreWebView2WebResourceRequestedEventArgs: '453e667f-12c7-49d4-be6d-ddbe7956f57a',
	ICoreWebView2WebResourceRequestedEventArgs2: '9c562c24-b219-4d7f-92f6-b187fbbadd56',
	ICoreWebView2WebMessageReceivedEventArgs: '0f99a40c-e962-4207-9e92-e3d542eff849',
	ICoreWebView2WebMessageReceivedEventArgs2: '06fc7ab7-c90c-4297-9389-33ca01cf6d5e',
	ICoreWebView2NavigationStartingEventArgs: '5b495469-e119-438a-9b18-7604f25f2e49',
	ICoreWebView2NavigationCompletedEventArgs: '30d68b7d-20d9-4752-a9ca-ec8448fbb5c1',
	ICoreWebView2NavigationCompletedEventArgs2: 'fdf8b738-ee1e-4db2-a329-8d7d7b74d792',
	ICoreWebView2NewWindowRequestedEventArgs: '34acb11c-fc37-4418-9132-f9c21d1eafb9',
	ICoreWebView2Deferral: 'c10e7fcf-342b-45d5-9549-929d197b5482',
	ICoreWebView2DevToolsProtocolEventReceiver: 'b32ca51a-8371-45e9-9317-af021d080367',
	ICoreWebView2DevToolsProtocolEventReceivedEventArgs: '653c2959-bb3a-4377-8632-b58ada4e66c4',
	ICoreWebView2ControllerOptions: '12aae616-8ccb-44ec-bcb3-eb1831881635',
	ICoreWebView2SharedBuffer: 'b747a495-0c6f-449e-97b8-2f81e9d6ab43',
	ICoreWebView2ContextMenuItem: '7aed49e3-a93f-497a-811c-749c6b6b6c65',
	ICoreWebView2ExecuteScriptResult: '0ce15963-3698-4df7-9399-71ed6cdd8c9f',
	ICoreWebView2AcceleratorKeyPressedEventArgs: '9f760f8a-fb79-42be-9990-7b56900fa9c7',
	ICoreWebView2PermissionRequestedEventArgs: '973ae2ef-ff18-4894-8fb2-3c758f046810',
	ICoreWebView2DownloadStartingEventArgs: 'e99bbe21-43e9-4544-a732-282764eafa60',
	ICoreWebView2LaunchingExternalUriSchemeEventArgs: '07d1a6c3-7175-4ba1-9306-e593ca07e46c',
} as const;

const ENV_IID_SET = new Set<string>([
	IID_IUNKNOWN,
	WEBVIEW2_IIDS.ICoreWebView2Environment,
	WEBVIEW2_IIDS.ICoreWebView2Environment2,
	WEBVIEW2_IIDS.ICoreWebView2Environment3,
	WEBVIEW2_IIDS.ICoreWebView2Environment4,
	WEBVIEW2_IIDS.ICoreWebView2Environment5,
	WEBVIEW2_IIDS.ICoreWebView2Environment6,
	WEBVIEW2_IIDS.ICoreWebView2Environment7,
	WEBVIEW2_IIDS.ICoreWebView2Environment8,
	WEBVIEW2_IIDS.ICoreWebView2Environment9,
	WEBVIEW2_IIDS.ICoreWebView2Environment10,
	WEBVIEW2_IIDS.ICoreWebView2Environment11,
	WEBVIEW2_IIDS.ICoreWebView2Environment12,
	WEBVIEW2_IIDS.ICoreWebView2Environment13,
	WEBVIEW2_IIDS.ICoreWebView2Environment14,
]);

const CONTROLLER_IID_SET = new Set<string>([
	IID_IUNKNOWN,
	WEBVIEW2_IIDS.ICoreWebView2Controller,
	WEBVIEW2_IIDS.ICoreWebView2Controller2,
	WEBVIEW2_IIDS.ICoreWebView2Controller3,
	WEBVIEW2_IIDS.ICoreWebView2Controller4,
]);

const WEBVIEW_IID_SET = new Set<string>([
	IID_IUNKNOWN,
	WEBVIEW2_IIDS.ICoreWebView2,
	WEBVIEW2_IIDS.ICoreWebView2_2,
	WEBVIEW2_IIDS.ICoreWebView2_3,
	WEBVIEW2_IIDS.ICoreWebView2_4,
	WEBVIEW2_IIDS.ICoreWebView2_5,
	WEBVIEW2_IIDS.ICoreWebView2_6,
	WEBVIEW2_IIDS.ICoreWebView2_7,
	WEBVIEW2_IIDS.ICoreWebView2_8,
	WEBVIEW2_IIDS.ICoreWebView2_9,
	WEBVIEW2_IIDS.ICoreWebView2_10,
	WEBVIEW2_IIDS.ICoreWebView2_11,
	WEBVIEW2_IIDS.ICoreWebView2_12,
	WEBVIEW2_IIDS.ICoreWebView2_13,
	WEBVIEW2_IIDS.ICoreWebView2_14,
	WEBVIEW2_IIDS.ICoreWebView2_15,
	WEBVIEW2_IIDS.ICoreWebView2_16,
	WEBVIEW2_IIDS.ICoreWebView2_17,
	WEBVIEW2_IIDS.ICoreWebView2_18,
	WEBVIEW2_IIDS.ICoreWebView2_19,
	WEBVIEW2_IIDS.ICoreWebView2_20,
	WEBVIEW2_IIDS.ICoreWebView2_21,
	WEBVIEW2_IIDS.ICoreWebView2_22,
	WEBVIEW2_IIDS.ICoreWebView2_23,
]);

const SETTINGS_IID_SET = new Set<string>([
	IID_IUNKNOWN,
	WEBVIEW2_IIDS.ICoreWebView2Settings,
	WEBVIEW2_IIDS.ICoreWebView2Settings2,
	WEBVIEW2_IIDS.ICoreWebView2Settings3,
	WEBVIEW2_IIDS.ICoreWebView2Settings4,
	WEBVIEW2_IIDS.ICoreWebView2Settings5,
	WEBVIEW2_IIDS.ICoreWebView2Settings6,
	WEBVIEW2_IIDS.ICoreWebView2Settings7,
	WEBVIEW2_IIDS.ICoreWebView2Settings8,
	WEBVIEW2_IIDS.ICoreWebView2Settings9,
]);

const PROFILE_IID_SET = new Set<string>([
	IID_IUNKNOWN,
	WEBVIEW2_IIDS.ICoreWebView2Profile,
	WEBVIEW2_IIDS.ICoreWebView2Profile2,
	WEBVIEW2_IIDS.ICoreWebView2Profile3,
	WEBVIEW2_IIDS.ICoreWebView2Profile4,
	WEBVIEW2_IIDS.ICoreWebView2Profile5,
	WEBVIEW2_IIDS.ICoreWebView2Profile6,
	WEBVIEW2_IIDS.ICoreWebView2Profile7,
	WEBVIEW2_IIDS.ICoreWebView2Profile8,
]);

// ============================================================================
// Exact COM vtable slot arrays (IUnknown + versioned methods in ABI order)
// ============================================================================

const ENVIRONMENT_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	// ICoreWebView2Environment (3-7)
	'CreateCoreWebView2Controller',
	'CreateWebResourceResponse',
	'get_BrowserVersionString',
	'add_NewBrowserVersionAvailable',
	'remove_NewBrowserVersionAvailable',
	// ICoreWebView2Environment2 (8)
	'CreateWebResourceRequest',
	// ICoreWebView2Environment3 (9-10)
	'CreateCoreWebView2CompositionController',
	'CreateCoreWebView2PointerInfo',
	// ICoreWebView2Environment4 (11)
	'GetAutomationProviderForWindow',
	// ICoreWebView2Environment5 (12-13)
	'add_BrowserProcessExited',
	'remove_BrowserProcessExited',
	// ICoreWebView2Environment6 (14)
	'CreatePrintSettings',
	// ICoreWebView2Environment7 (15)
	'get_UserDataFolder',
	// ICoreWebView2Environment8 (16-18)
	'add_ProcessInfosChanged',
	'remove_ProcessInfosChanged',
	'GetProcessInfos',
	// ICoreWebView2Environment9 (19)
	'CreateContextMenuItem',
	// ICoreWebView2Environment10 (20-22)
	'CreateCoreWebView2ControllerOptions',
	'CreateCoreWebView2ControllerWithOptions',
	'CreateCoreWebView2CompositionControllerWithOptions',
	// ICoreWebView2Environment11 (23)
	'get_FailureReportFolderPath',
	// ICoreWebView2Environment12 (24)
	'CreateSharedBuffer',
	// ICoreWebView2Environment13 (25)
	'GetProcessExtendedInfos',
	// ICoreWebView2Environment14 (26-28)
	'CreateWebFileSystemFileHandle',
	'CreateWebFileSystemDirectoryHandle',
	'CreateObjectCollection',
] as const;

const CONTROLLER_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	// ICoreWebView2Controller (3-25)
	'get_IsVisible',
	'put_IsVisible',
	'get_Bounds',
	'put_Bounds',
	'get_ZoomFactor',
	'put_ZoomFactor',
	'add_ZoomFactorChanged',
	'remove_ZoomFactorChanged',
	'SetBoundsAndZoomFactor',
	'MoveFocus',
	'add_MoveFocusRequested',
	'remove_MoveFocusRequested',
	'add_GotFocus',
	'remove_GotFocus',
	'add_LostFocus',
	'remove_LostFocus',
	'add_AcceleratorKeyPressed',
	'remove_AcceleratorKeyPressed',
	'get_ParentWindow',
	'put_ParentWindow',
	'NotifyParentWindowPositionChanged',
	'Close',
	'get_CoreWebView2',
	// ICoreWebView2Controller2 (26-27)
	'get_DefaultBackgroundColor',
	'put_DefaultBackgroundColor',
	// ICoreWebView2Controller3 (28-35)
	'get_RasterizationScale',
	'put_RasterizationScale',
	'get_ShouldDetectMonitorScaleChanges',
	'put_ShouldDetectMonitorScaleChanges',
	'add_RasterizationScaleChanged',
	'remove_RasterizationScaleChanged',
	'get_BoundsMode',
	'put_BoundsMode',
	// ICoreWebView2Controller4 (36-37)
	'get_AllowExternalDrop',
	'put_AllowExternalDrop',
] as const;

const WEBVIEW_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	// ICoreWebView2 (3-60)
	'get_Settings',
	'get_Source',
	'Navigate',
	'NavigateToString',
	'add_NavigationStarting',
	'remove_NavigationStarting',
	'add_ContentLoading',
	'remove_ContentLoading',
	'add_SourceChanged',
	'remove_SourceChanged',
	'add_HistoryChanged',
	'remove_HistoryChanged',
	'add_NavigationCompleted',
	'remove_NavigationCompleted',
	'add_FrameNavigationStarting',
	'remove_FrameNavigationStarting',
	'add_FrameNavigationCompleted',
	'remove_FrameNavigationCompleted',
	'add_ScriptDialogOpening',
	'remove_ScriptDialogOpening',
	'add_PermissionRequested',
	'remove_PermissionRequested',
	'add_ProcessFailed',
	'remove_ProcessFailed',
	'AddScriptToExecuteOnDocumentCreated',
	'RemoveScriptToExecuteOnDocumentCreated',
	'ExecuteScript',
	'CapturePreview',
	'Reload',
	'PostWebMessageAsJson',
	'PostWebMessageAsString',
	'add_WebMessageReceived',
	'remove_WebMessageReceived',
	'CallDevToolsProtocolMethod',
	'get_BrowserProcessId',
	'get_CanGoBack',
	'get_CanGoForward',
	'GoBack',
	'GoForward',
	'GetDevToolsProtocolEventReceiver',
	'Stop',
	'add_NewWindowRequested',
	'remove_NewWindowRequested',
	'add_DocumentTitleChanged',
	'remove_DocumentTitleChanged',
	'get_DocumentTitle',
	'AddHostObjectToScript',
	'RemoveHostObjectFromScript',
	'OpenDevToolsWindow',
	'add_ContainsFullScreenElementChanged',
	'remove_ContainsFullScreenElementChanged',
	'get_ContainsFullScreenElement',
	'add_WebResourceRequested',
	'remove_WebResourceRequested',
	'AddWebResourceRequestedFilter',
	'RemoveWebResourceRequestedFilter',
	'add_WindowCloseRequested',
	'remove_WindowCloseRequested',
	// ICoreWebView2_2 (61-67)
	'add_WebResourceResponseReceived',
	'remove_WebResourceResponseReceived',
	'NavigateWithWebResourceRequest',
	'add_DOMContentLoaded',
	'remove_DOMContentLoaded',
	'get_CookieManager',
	'get_Environment',
	// ICoreWebView2_3 (68-72)
	'TrySuspend',
	'Resume',
	'get_IsSuspended',
	'SetVirtualHostNameToFolderMapping',
	'ClearVirtualHostNameToFolderMapping',
	// ICoreWebView2_4 (73-76)
	'add_FrameCreated',
	'remove_FrameCreated',
	'add_DownloadStarting',
	'remove_DownloadStarting',
	// ICoreWebView2_5 (77-78)
	'add_ClientCertificateRequested',
	'remove_ClientCertificateRequested',
	// ICoreWebView2_6 (79)
	'OpenTaskManagerWindow',
	// ICoreWebView2_7 (80)
	'PrintToPdf',
	// ICoreWebView2_8 (81-87)
	'add_IsMutedChanged',
	'remove_IsMutedChanged',
	'get_IsMuted',
	'put_IsMuted',
	'add_IsDocumentPlayingAudioChanged',
	'remove_IsDocumentPlayingAudioChanged',
	'get_IsDocumentPlayingAudio',
	// ICoreWebView2_9 (88-96)
	'add_IsDefaultDownloadDialogOpenChanged',
	'remove_IsDefaultDownloadDialogOpenChanged',
	'get_IsDefaultDownloadDialogOpen',
	'OpenDefaultDownloadDialog',
	'CloseDefaultDownloadDialog',
	'get_DefaultDownloadDialogCornerAlignment',
	'put_DefaultDownloadDialogCornerAlignment',
	'get_DefaultDownloadDialogMargin',
	'put_DefaultDownloadDialogMargin',
	// ICoreWebView2_10 (97-98)
	'add_BasicAuthenticationRequested',
	'remove_BasicAuthenticationRequested',
	// ICoreWebView2_11 (99-101)
	'CallDevToolsProtocolMethodForSession',
	'add_ContextMenuRequested',
	'remove_ContextMenuRequested',
	// ICoreWebView2_12 (102-104)
	'add_StatusBarTextChanged',
	'remove_StatusBarTextChanged',
	'get_StatusBarText',
	// ICoreWebView2_13 (105)
	'get_Profile',
	// ICoreWebView2_14 (106-108)
	'add_ServerCertificateErrorDetected',
	'remove_ServerCertificateErrorDetected',
	'ClearServerCertificateErrorActions',
	// ICoreWebView2_15 (109-112)
	'add_FaviconChanged',
	'remove_FaviconChanged',
	'get_FaviconUri',
	'GetFavicon',
	// ICoreWebView2_16 (113-115)
	'Print',
	'ShowPrintUI',
	'PrintToPdfStream',
	// ICoreWebView2_17 (116)
	'PostSharedBufferToScript',
	// ICoreWebView2_18 (117-118)
	'add_LaunchingExternalUriScheme',
	'remove_LaunchingExternalUriScheme',
	// ICoreWebView2_19 (119-120)
	'get_MemoryUsageTargetLevel',
	'put_MemoryUsageTargetLevel',
	// ICoreWebView2_20 (121)
	'get_FrameId',
	// ICoreWebView2_21 (122)
	'ExecuteScriptWithResult',
	// ICoreWebView2_22 (123-124)
	'AddWebResourceRequestedFilterWithRequestSourceKinds',
	'RemoveWebResourceRequestedFilterWithRequestSourceKinds',
	// ICoreWebView2_23 (125)
	'PostWebMessageAsJsonWithAdditionalObjects',
] as const;

const SETTINGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	// ICoreWebView2Settings (3-20)
	'get_IsScriptEnabled',
	'put_IsScriptEnabled',
	'get_IsWebMessageEnabled',
	'put_IsWebMessageEnabled',
	'get_AreDefaultScriptDialogsEnabled',
	'put_AreDefaultScriptDialogsEnabled',
	'get_IsStatusBarEnabled',
	'put_IsStatusBarEnabled',
	'get_AreDevToolsEnabled',
	'put_AreDevToolsEnabled',
	'get_AreDefaultContextMenusEnabled',
	'put_AreDefaultContextMenusEnabled',
	'get_AreHostObjectsAllowed',
	'put_AreHostObjectsAllowed',
	'get_IsZoomControlEnabled',
	'put_IsZoomControlEnabled',
	'get_IsBuiltInErrorPageEnabled',
	'put_IsBuiltInErrorPageEnabled',
	// ICoreWebView2Settings2 (21-22)
	'get_UserAgent',
	'put_UserAgent',
	// ICoreWebView2Settings3 (23-24)
	'get_AreBrowserAcceleratorKeysEnabled',
	'put_AreBrowserAcceleratorKeysEnabled',
	// ICoreWebView2Settings4 (25-28)
	'get_IsPasswordAutosaveEnabled',
	'put_IsPasswordAutosaveEnabled',
	'get_IsGeneralAutofillEnabled',
	'put_IsGeneralAutofillEnabled',
	// ICoreWebView2Settings5 (29-30)
	'get_IsPinchZoomEnabled',
	'put_IsPinchZoomEnabled',
	// ICoreWebView2Settings6 (31-32)
	'get_IsSwipeNavigationEnabled',
	'put_IsSwipeNavigationEnabled',
	// ICoreWebView2Settings7 (33-34)
	'get_HiddenPdfToolbarItems',
	'put_HiddenPdfToolbarItems',
	// ICoreWebView2Settings8 (35-36)
	'get_IsReputationCheckingRequired',
	'put_IsReputationCheckingRequired',
	// ICoreWebView2Settings9 (37-38)
	'get_IsNonClientRegionSupportEnabled',
	'put_IsNonClientRegionSupportEnabled',
] as const;

const PROFILE_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	// ICoreWebView2Profile (3-8)
	'get_ProfileName',
	'get_IsInPrivateModeEnabled',
	'get_DefaultDownloadFolderPath',
	'put_DefaultDownloadFolderPath',
	'get_PreferredColorScheme',
	'put_PreferredColorScheme',
	// ICoreWebView2Profile2 (9-11)
	'ClearBrowsingData',
	'ClearBrowsingDataInTimeRange',
	'ClearBrowsingDataAll',
	// ICoreWebView2Profile3 (12-13)
	'get_PreferredTrackingPreventionLevel',
	'put_PreferredTrackingPreventionLevel',
	// ICoreWebView2Profile4 (14-15)
	'SetPermissionState',
	'GetNonDefaultPermissionSettings',
	// ICoreWebView2Profile5 (16)
	'get_CookieManager',
	// ICoreWebView2Profile6 (17-20)
	'get_IsPasswordAutosaveEnabled',
	'put_IsPasswordAutosaveEnabled',
	'get_IsGeneralAutofillEnabled',
	'put_IsGeneralAutofillEnabled',
	// ICoreWebView2Profile7 (21-22)
	'AddBrowserExtension',
	'GetBrowserExtensions',
	// ICoreWebView2Profile8 (23-25)
	'Delete',
	'add_Deleted',
	'remove_Deleted',
] as const;

const COOKIE_MANAGER_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'CreateCookie',
	'CopyCookie',
	'GetCookies',
	'AddOrUpdateCookie',
	'DeleteCookie',
	'DeleteCookies',
	'DeleteCookiesWithDomainAndPath',
	'DeleteAllCookies',
] as const;

const COOKIE_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Name',
	'get_Value',
	'put_Value',
	'get_Domain',
	'get_Path',
	'get_Expires',
	'put_Expires',
	'get_IsHttpOnly',
	'put_IsHttpOnly',
	'get_SameSite',
	'put_SameSite',
	'get_IsSecure',
	'put_IsSecure',
	'get_IsSession',
] as const;

const COOKIE_LIST_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Count',
	'GetValueAtIndex',
] as const;

const HTTP_REQUEST_HEADERS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'GetHeader',
	'GetHeaders',
	'Contains',
	'SetHeader',
	'RemoveHeader',
	'GetIterator',
] as const;

const HTTP_RESPONSE_HEADERS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'AppendHeader',
	'Contains',
	'GetHeader',
	'GetHeaders',
	'GetIterator',
] as const;

const WEB_RESOURCE_REQUEST_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Uri',
	'put_Uri',
	'get_Method',
	'put_Method',
	'get_Content',
	'put_Content',
	'get_Headers',
] as const;

const WEB_RESOURCE_RESPONSE_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Content',
	'put_Content',
	'get_Headers',
	'get_StatusCode',
	'put_StatusCode',
	'get_ReasonPhrase',
	'put_ReasonPhrase',
] as const;

const WEB_RESOURCE_REQUESTED_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Request',
	'get_Response',
	'put_Response',
	'GetDeferral',
	'get_ResourceContext',
	'get_RequestedSourceKind',
] as const;

const WEB_MESSAGE_RECEIVED_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Source',
	'get_WebMessageAsJson',
	'TryGetWebMessageAsString',
	'get_AdditionalObjects',
] as const;

const NAVIGATION_STARTING_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Uri',
	'get_IsUserInitiated',
	'get_IsRedirected',
	'get_RequestHeaders',
	'get_Cancel',
	'put_Cancel',
	'get_NavigationId',
] as const;

const NAVIGATION_COMPLETED_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_IsSuccess',
	'get_WebErrorStatus',
	'get_NavigationId',
	'get_HttpStatusCode',
] as const;

const NEW_WINDOW_REQUESTED_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Uri',
	'put_NewWindow',
	'get_NewWindow',
	'put_Handled',
	'get_Handled',
	'get_IsUserInitiated',
	'GetDeferral',
	'get_WindowFeatures',
] as const;

const DEFERRAL_METHODS = ['QueryInterface', 'AddRef', 'Release', 'Complete'] as const;

const DEVTOOLS_RECEIVER_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'add_DevToolsProtocolEventReceived',
	'remove_DevToolsProtocolEventReceived',
] as const;

const DEVTOOLS_EVENT_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_ParameterObjectAsJson',
	'get_SessionId',
] as const;

const CONTROLLER_OPTIONS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_ProfileName',
	'put_ProfileName',
	'get_IsInPrivateModeEnabled',
	'put_IsInPrivateModeEnabled',
] as const;

const SHARED_BUFFER_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Size',
	'get_Buffer',
	'OpenStream',
	'get_FileMappingHandle',
	'Close',
] as const;

const CONTEXT_MENU_ITEM_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Name',
	'get_Label',
	'get_CommandId',
	'get_ShortcutKeyDescription',
	'get_Icon',
	'get_Kind',
	'put_IsEnabled',
	'get_IsEnabled',
	'put_IsChecked',
	'get_IsChecked',
	'get_Children',
	'add_CustomItemSelected',
	'remove_CustomItemSelected',
] as const;

const EXECUTE_SCRIPT_RESULT_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Succeeded',
	'get_ResultAsJson',
	'TryGetResultAsString',
	'get_Exception',
] as const;

const ACCELERATOR_KEY_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_KeyEventKind',
	'get_VirtualKey',
	'get_KeyEventLParam',
	'get_PhysicalKeyStatus',
	'get_Handled',
	'put_Handled',
] as const;

const PERMISSION_REQUESTED_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Uri',
	'get_PermissionKind',
	'get_IsUserInitiated',
	'get_State',
	'put_State',
	'GetDeferral',
] as const;

const DOWNLOAD_STARTING_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_DownloadOperation',
	'get_Cancel',
	'put_Cancel',
	'get_ResultFilePath',
	'put_ResultFilePath',
	'get_Handled',
	'put_Handled',
	'GetDeferral',
] as const;

const LAUNCHING_EXTERNAL_URI_SCHEME_ARGS_METHODS = [
	'QueryInterface',
	'AddRef',
	'Release',
	'get_Uri',
	'get_InitiatingOrigin',
	'get_IsUserInitiated',
	'get_Cancel',
	'put_Cancel',
	'GetDeferral',
] as const;

// ============================================================================
// Float64 / GUID / string / version helpers
// ============================================================================

const f64Buf = new ArrayBuffer(8);
const f64View = new Float64Array(f64Buf);
const u32Pair = new Uint32Array(f64Buf);

function bitsToF64(lo: number, hi: number): number {
	u32Pair[0] = lo >>> 0;
	u32Pair[1] = hi >>> 0;
	return f64View[0];
}

function writeF64(mem: GuestMemory, addr: number, value: number): void {
	f64View[0] = value;
	mem.writeU32(addr, u32Pair[0]);
	mem.writeU32((addr + 4) >>> 0, u32Pair[1]);
}

function normalizeDllName(dll: string): string {
	const lower = dll.trim().toLowerCase();
	return lower.endsWith('.dll') ? lower.slice(0, -4) : lower;
}

function readGuidString(mem: GuestMemory, addr: number): string {
	const u = addr >>> 0;
	if (u === 0) return '';
	const d1 = mem.readU32(u).toString(16).padStart(8, '0');
	const d2 = mem.readU16(u + 4).toString(16).padStart(4, '0');
	const d3 = mem.readU16(u + 6).toString(16).padStart(4, '0');
	const bytes = mem.readBytes(u + 8, 8);
	const hex = (i: number) => bytes[i].toString(16).padStart(2, '0');
	return `${d1}-${d2}-${d3}-${hex(0)}${hex(1)}-${hex(2)}${hex(3)}${hex(4)}${hex(5)}${hex(6)}${hex(7)}`;
}

export function writeGuidToMemory(mem: GuestMemory, addr: number, guid: string): void {
	const clean = guid.trim().replace(/^\{|\}$/g, '').toLowerCase();
	const parts = clean.split('-');
	if (parts.length !== 5) throw new Error(`Invalid GUID: ${guid}`);
	const d1 = parseInt(parts[0], 16) >>> 0;
	const d2 = parseInt(parts[1], 16) & 0xffff;
	const d3 = parseInt(parts[2], 16) & 0xffff;
	const tail = parts[3] + parts[4];
	mem.writeU32(addr, d1);
	mem.writeU16(addr + 4, d2);
	mem.writeU16(addr + 6, d3);
	for (let i = 0; i < 8; i++) {
		mem.writeU8(addr + 8 + i, parseInt(tail.slice(i * 2, i * 2 + 2), 16) & 0xff);
	}
}

function allocCoTaskWString(mem: GuestMemory, text: string): number {
	const byteLen = (text.length + 1) * 2;
	const ptr = mem.heapAlloc(byteLen, true);
	mem.writeWString(ptr, text);
	return ptr >>> 0;
}

function parseVersion4(text: string): [number, number, number, number] | null {
	const trimmed = text.trim();
	if (trimmed.length === 0) return null;
	// Allow optional channel suffix after whitespace (e.g. "132.0.2957.127 beta")
	const versionToken = trimmed.split(/\s+/)[0];
	const parts = versionToken.split('.');
	if (parts.length < 1 || parts.length > 4) return null;
	const out: [number, number, number, number] = [0, 0, 0, 0];
	for (let i = 0; i < parts.length; i++) {
		if (!/^\d+$/.test(parts[i])) return null;
		const n = Number(parts[i]);
		if (!Number.isSafeInteger(n) || n < 0 || n > 0xffff_ffff) return null;
		out[i] = n;
	}
	return out;
}

export function compareBrowserVersionStrings(version1: string, version2: string): number | null {
	const v1 = parseVersion4(version1);
	const v2 = parseVersion4(version2);
	if (!v1 || !v2) return null;
	for (let i = 0; i < 4; i++) {
		if (v1[i] < v2[i]) return -1;
		if (v1[i] > v2[i]) return 1;
	}
	return 0;
}

export function matchWebView2Filter(pattern: string, uri: string): boolean {
	if (pattern === '*' || pattern === '*://*/*') return true;
	const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
	const re = new RegExp(`^${escaped}$`, 'i');
	return re.test(uri);
}

const INTERNAL_URI_SCHEMES = new Set([
	'http',
	'https',
	'about',
	'data',
	'blob',
	'javascript',
	'file',
	'ws',
	'wss',
]);

export function isExternalUriScheme(uri: string): boolean {
	const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(uri.trim());
	if (!match) return false;
	return !INTERNAL_URI_SCHEMES.has(match[1].toLowerCase());
}

export function unwrapStompServiceUrl(href: string): string | null {
	if (!href) return null;
	try {
		const parsed = new URL(href);
		const svcMatch = /\/stomp\/service\/(.+)$/i.exec(parsed.pathname);
		if (svcMatch) {
			const decoded = decodeURIComponent(svcMatch[1]);
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) {
				return decoded + parsed.search + parsed.hash;
			}
		}
	} catch {
		const svcMatch = /\/stomp\/service\/(.+)$/i.exec(href);
		if (svcMatch) {
			try {
				const decoded = decodeURIComponent(svcMatch[1]);
				if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)) return decoded;
			} catch {
				// Malformed encoding
			}
		}
	}
	return null;
}

function parseRawHeaders(raw: string): Map<string, string[]> {
	const map = new Map<string, string[]>();
	if (!raw) return map;
	for (const line of raw.split(/\r?\n/)) {
		const idx = line.indexOf(':');
		if (idx <= 0) continue;
		const key = line.slice(0, idx).trim();
		const value = line.slice(idx + 1).trim();
		const lower = key.toLowerCase();
		const existing = map.get(lower);
		if (existing) {
			existing.push(value);
		} else {
			map.set(lower, [value]);
		}
	}
	return map;
}

function headersMapToRecord(map: Map<string, string[]>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, vals] of map.entries()) {
		out[k] = vals.join(', ');
	}
	return out;
}

function packColor(c: WebView2Color): number {
	// COREWEBVIEW2_COLOR layout: BYTE A, BYTE R, BYTE G, BYTE B
	return ((c.a & 0xff) | ((c.r & 0xff) << 8) | ((c.g & 0xff) << 16) | ((c.b & 0xff) << 24)) >>> 0;
}

function unpackColor(packed: number): WebView2Color {
	const u = packed >>> 0;
	return {
		a: u & 0xff,
		r: (u >>> 8) & 0xff,
		g: (u >>> 16) & 0xff,
		b: (u >>> 24) & 0xff,
	};
}

// ============================================================================
// Internal COM object state definitions
// ============================================================================

interface ComBase {
	addr: number;
	refCount: number;
}

export interface WebView2EnvironmentState extends ComBase {
	browserExecutableFolder: string;
	userDataFolder: string;
	browserVersion: string;
	failureReportFolderPath: string;
	events: Map<string, Map<bigint, number>>;
}

export interface WebView2ControllerState extends ComBase {
	id: number;
	envAddr: number;
	webviewAddr: number;
	parentWindow: number;
	isVisible: boolean;
	bounds: WebView2Rect;
	zoomFactor: number;
	defaultBackgroundColor: WebView2Color;
	rasterizationScale: number;
	shouldDetectMonitorScaleChanges: boolean;
	boundsMode: number;
	allowExternalDrop: boolean;
	closed: boolean;
	events: Map<string, Map<bigint, number>>;
}

export interface WebView2SettingsState extends ComBase {
	isScriptEnabled: boolean;
	isWebMessageEnabled: boolean;
	areDefaultScriptDialogsEnabled: boolean;
	isStatusBarEnabled: boolean;
	areDevToolsEnabled: boolean;
	areDefaultContextMenusEnabled: boolean;
	areHostObjectsAllowed: boolean;
	isZoomControlEnabled: boolean;
	isBuiltInErrorPageEnabled: boolean;
	userAgent: string;
	areBrowserAcceleratorKeysEnabled: boolean;
	isPasswordAutosaveEnabled: boolean;
	isGeneralAutofillEnabled: boolean;
	isPinchZoomEnabled: boolean;
	isSwipeNavigationEnabled: boolean;
	hiddenPdfToolbarItems: number;
	isReputationCheckingRequired: boolean;
	isNonClientRegionSupportEnabled: boolean;
}

export interface WebView2ProfileState extends ComBase {
	profileName: string;
	isInPrivateModeEnabled: boolean;
	defaultDownloadFolderPath: string;
	preferredColorScheme: number;
	preferredTrackingPreventionLevel: number;
	isPasswordAutosaveEnabled: boolean;
	isGeneralAutofillEnabled: boolean;
	cookieManagerAddr: number;
	events: Map<string, Map<bigint, number>>;
}

export interface WebView2CookieState extends ComBase {
	name: string;
	value: string;
	domain: string;
	path: string;
	expires: number;
	isHttpOnly: boolean;
	sameSite: number;
	isSecure: boolean;
	isSession: boolean;
}

export interface WebView2CookieManagerState extends ComBase {
	cookies: Map<string, WebView2CookieState>;
}

export interface WebView2HeadersState extends ComBase {
	headers: Map<string, string[]>;
}

export interface WebView2ResourceRequestState extends ComBase {
	uri: string;
	method: string;
	contentStreamPtr: number;
	headersAddr: number;
}

export interface WebView2ResourceResponseState extends ComBase {
	contentStreamPtr: number;
	headersAddr: number;
	statusCode: number;
	reasonPhrase: string;
	body: Uint8Array;
}

export interface WebView2ResourceRequestedArgsState extends ComBase {
	requestAddr: number;
	responseAddr: number;
	resourceContext: number;
	requestedSourceKind: number;
	deferred: boolean;
}

export interface WebView2WebMessageArgsState extends ComBase {
	source: string;
	webMessageAsJson: string;
	webMessageAsString: string | null;
}

export interface WebView2NavigationStartingArgsState extends ComBase {
	uri: string;
	isUserInitiated: boolean;
	isRedirected: boolean;
	requestHeadersAddr: number;
	cancel: boolean;
	navigationId: bigint;
}

export interface WebView2NavigationCompletedArgsState extends ComBase {
	isSuccess: boolean;
	webErrorStatus: number;
	navigationId: bigint;
	httpStatusCode: number;
}

export interface WebView2NewWindowArgsState extends ComBase {
	uri: string;
	newWindowAddr: number;
	handled: boolean;
	isUserInitiated: boolean;
}

export interface WebView2DeferralState extends ComBase {
	completed: boolean;
	onComplete?: () => void;
}

export interface WebView2DevToolsReceiverState extends ComBase {
	webviewAddr: number;
	eventName: string;
	handlers: Map<bigint, number>;
}

export interface WebView2DevToolsEventArgsState extends ComBase {
	parameterObjectAsJson: string;
	sessionId: string;
}

export interface WebView2ControllerOptionsState extends ComBase {
	profileName: string;
	isInPrivateModeEnabled: boolean;
}

export interface WebView2SharedBufferState extends ComBase {
	size: number;
	bufferAddr: number;
	closed: boolean;
}

export interface WebView2ContextMenuItemState extends ComBase {
	name: string;
	label: string;
	commandId: number;
	shortcutKeyDescription: string;
	iconStreamPtr: number;
	kind: number;
	isEnabled: boolean;
	isChecked: boolean;
}

export interface WebView2ExecuteScriptResultState extends ComBase {
	succeeded: boolean;
	resultAsJson: string;
	resultAsString: string | null;
}

export interface WebView2AcceleratorKeyArgsState extends ComBase {
	keyEventKind: number;
	virtualKey: number;
	lParam: number;
	handled: boolean;
}

export interface WebView2PermissionArgsState extends ComBase {
	uri: string;
	permissionKind: number;
	isUserInitiated: boolean;
	state: number;
}

export interface WebView2DownloadArgsState extends ComBase {
	cancel: boolean;
	resultFilePath: string;
	handled: boolean;
}

export interface WebView2LaunchingExternalUriSchemeArgsState extends ComBase {
	uri: string;
	initiatingOrigin: string;
	isUserInitiated: boolean;
	cancel: boolean;
}

export interface WebView2State extends ComBase {
	controllerId: number;
	controllerAddr: number;
	envAddr: number;
	settingsAddr: number;
	profileAddr: number;
	cookieManagerAddr: number;
	source: string;
	pendingNavigationId: bigint;
	pendingNavigationUri: string | null;
	documentTitle: string;
	statusBarText: string;
	faviconUri: string;
	browserProcessId: number;
	history: string[];
	historyIndex: number;
	containsFullScreenElement: boolean;
	isSuspended: boolean;
	isMuted: boolean;
	isDocumentPlayingAudio: boolean;
	isDefaultDownloadDialogOpen: boolean;
	defaultDownloadDialogCornerAlignment: number;
	defaultDownloadDialogMarginX: number;
	defaultDownloadDialogMarginY: number;
	memoryUsageTargetLevel: number;
	frameId: number;
	documentScripts: Map<string, string>;
	hostObjects: Map<string, number>;
	resourceFilters: WebView2ResourceFilter[];
	virtualHosts: Map<string, VirtualHostMapping>;
	devToolsReceivers: Map<string, number>;
	events: Map<string, Map<bigint, number>>;
	postedWebMessages: Array<{ message: string; isJson: boolean }>;
	executedScripts: Array<{ script: string; resultJson: string }>;
	devToolsCalls: Array<{ sessionId: string; methodName: string; parametersJson: string }>;
}

// ============================================================================
// WebView2Engine: WebView2Loader.dll exports + full COM vtable hierarchy
// ============================================================================

export class WebView2Engine {
	private readonly imports: HleImportRegistry;
	private readonly browserVersion: string;
	private readonly defaultUserDataFolder: string;
	private hostAdapter?: WebView2HostAdapter;
	private invokeGuestStdcall?: (funcAddr: number, args: number[]) => number;
	private invokeGuestStdcallSync?: (funcAddr: number, args: number[]) => number;
	private asyncComCallbacksEnabled = false;
	private onComCallbackQueued?: () => void;
	private readonly pendingComCallbacks: Array<{
		handlerPtr: number;
		invokeAddr: number;
		releaseAddr: number;
		args: number[];
		releaseAfter: boolean;
	}> = [];
	private readonly readStreamBytesFn?: (streamPtr: number, mem: GuestMemory) => Uint8Array | null;
	private readonly getWindowBounds?: (hwnd: number) => WebView2Rect | null;

	private readonly comVtables = new Map<string, number>();
	private readonly streamPayloads = new Map<number, Uint8Array>();
	private lastIsX64 = false;

	private nextToken = 1n;
	private nextNavigationId = 1n;
	private nextControllerId = 1;
	private nextScriptId = 1;
	private nextCommandId = 1000;

	private readonly environments = new Map<number, WebView2EnvironmentState>();
	private readonly controllers = new Map<number, WebView2ControllerState>();
	private readonly webviews = new Map<number, WebView2State>();
	private readonly settings = new Map<number, WebView2SettingsState>();
	private readonly profiles = new Map<number, WebView2ProfileState>();
	private readonly cookieManagers = new Map<number, WebView2CookieManagerState>();
	private readonly cookies = new Map<number, WebView2CookieState>();
	private readonly cookieLists = new Map<number, { addr: number; refCount: number; cookieAddrs: number[] }>();
	private readonly requestHeaders = new Map<number, WebView2HeadersState>();
	private readonly responseHeaders = new Map<number, WebView2HeadersState>();
	private readonly resourceRequests = new Map<number, WebView2ResourceRequestState>();
	private readonly resourceResponses = new Map<number, WebView2ResourceResponseState>();
	private readonly resourceRequestedArgs = new Map<number, WebView2ResourceRequestedArgsState>();
	private readonly webMessageArgs = new Map<number, WebView2WebMessageArgsState>();
	private readonly navStartingArgs = new Map<number, WebView2NavigationStartingArgsState>();
	private readonly navCompletedArgs = new Map<number, WebView2NavigationCompletedArgsState>();
	private readonly newWindowArgs = new Map<number, WebView2NewWindowArgsState>();
	private readonly deferrals = new Map<number, WebView2DeferralState>();
	private readonly devToolsReceivers = new Map<number, WebView2DevToolsReceiverState>();
	private readonly devToolsEventArgs = new Map<number, WebView2DevToolsEventArgsState>();
	private readonly controllerOptions = new Map<number, WebView2ControllerOptionsState>();
	private readonly sharedBuffers = new Map<number, WebView2SharedBufferState>();
	private readonly contextMenuItems = new Map<number, WebView2ContextMenuItemState>();
	private readonly executeScriptResults = new Map<number, WebView2ExecuteScriptResultState>();
	private readonly acceleratorKeyArgs = new Map<number, WebView2AcceleratorKeyArgsState>();
	private readonly permissionArgs = new Map<number, WebView2PermissionArgsState>();
	private readonly downloadArgs = new Map<number, WebView2DownloadArgsState>();
	private readonly launchingExternalUriArgs = new Map<number, WebView2LaunchingExternalUriSchemeArgsState>();
	private lastMem?: GuestMemory;

	constructor(imports?: HleImportRegistry | null, options: WebView2EngineOptions = {}) {
		this.imports = imports ?? new HleImportRegistry();
		this.browserVersion = options.browserVersion ?? DEFAULT_WEBVIEW2_VERSION;
		this.defaultUserDataFolder = options.userDataFolder ?? 'C:\\Users\\Default\\AppData\\Local\\WebView2\\UserData';
		this.invokeGuestStdcall = options.invokeGuestStdcall;
		this.readStreamBytesFn = options.readStreamBytes;
		this.getWindowBounds = options.getWindowBounds;
		if (options.hostAdapter) {
			this.setHostAdapter(options.hostAdapter);
		} else if (options.getHostContainer || options.hostContainer) {
			const resolver = options.getHostContainer ?? (() => options.hostContainer ?? null);
			const adapter = createStompWebView2Host({
				getHostContainer: resolver,
			});
			this.setHostAdapter(adapter);
		}
	}

	private createEngineHostCallbacks(): WebView2HostCallbacks {
		return {
			onNavigationStarting: (controllerId, uri) => {
				const wv = this.getWebViewByControllerId(controllerId);
				const mem = this.lastMem;
				if (!wv || !mem) return false;
				if (isExternalUriScheme(uri)) {
					const ext = this.dispatchLaunchingExternalUriScheme(wv.addr, mem, uri, wv.source, false);
					return ext.cancelled || true;
				}
				// Avoid double-firing NavigationStarting for the initial guest-triggered Navigate(uri)
				if (wv.pendingNavigationId !== 0n && wv.pendingNavigationUri === uri) {
					return false;
				}
				const nav = this.dispatchNavigationStarting(wv.addr, mem, uri, false, wv.pendingNavigationId !== 0n);
				return nav.cancelled;
			},
			onNavigationCompleted: (controllerId, uri, isSuccess, statusCode, webErrorStatus) => {
				const wv = this.getWebViewByControllerId(controllerId);
				const mem = this.lastMem;
				if (!wv || !mem) return;
				if (isExternalUriScheme(uri)) {
					this.dispatchLaunchingExternalUriScheme(wv.addr, mem, uri, wv.source, false);
					return;
				}
				this.dispatchNavigationCompleted(wv.addr, mem, uri, isSuccess, statusCode, webErrorStatus);
			},
			onWebMessageFromPage: (controllerId, message, isJson) => {
				const wv = this.getWebViewByControllerId(controllerId);
				const mem = this.lastMem;
				if (!wv || !mem) return;
				this.dispatchWebMessageFromHost(wv.addr, mem, message, isJson);
			},
			onLaunchingExternalUriScheme: (controllerId, uri, initiatingOrigin, isUserInitiated) => {
				const wv = this.getWebViewByControllerId(controllerId);
				const mem = this.lastMem;
				if (!wv || !mem) return false;
				return this.dispatchLaunchingExternalUriScheme(wv.addr, mem, uri, initiatingOrigin, isUserInitiated).cancelled;
			},
			onResourceRequest: (controllerId, uri, method, headers) => {
				const wv = this.getWebViewByControllerId(controllerId);
				const mem = this.lastMem;
				if (!wv || !mem) return null;
				return this.dispatchWebResourceRequest(wv.addr, mem, uri, method, headers);
			},
		};
	}

	getWebViewByControllerId(controllerId: number): WebView2State | undefined {
		for (const wv of this.webviews.values()) {
			if (wv.controllerId === controllerId) return wv;
		}
		return undefined;
	}

	getImportRegistry(): HleImportRegistry {
		return this.imports;
	}

	setHostAdapter(adapter: WebView2HostAdapter | undefined): void {
		this.hostAdapter = adapter;
		adapter?.setCallbacks?.(this.createEngineHostCallbacks());
	}

	mountToContainer(
		container: HTMLElement | ((hwnd: number) => HTMLElement | null),
		options: Omit<StompWebView2HostOptions, 'getHostContainer'> = {},
	): void {
		const resolver = typeof container === 'function' ? container : () => container;
		const adapter = createStompWebView2Host({
			...options,
			getHostContainer: resolver,
		});
		this.setHostAdapter(adapter);
		for (const ctrl of this.controllers.values()) {
			if (ctrl.closed) continue;
			adapter.createSurface(ctrl.id, ctrl.parentWindow, ctrl.bounds, ctrl.isVisible);
			adapter.updateBounds(ctrl.id, ctrl.bounds, ctrl.zoomFactor);
			adapter.setBackgroundColor?.(ctrl.id, ctrl.defaultBackgroundColor);
			const wv = this.webviews.get(ctrl.webviewAddr);
			if (wv) {
				for (const [scriptId, script] of wv.documentScripts.entries()) {
					adapter.addDocumentCreatedScript(ctrl.id, scriptId, script);
				}
				if (wv.source && wv.source !== 'about:blank') {
					adapter.navigate(ctrl.id, wv.source, wv.virtualHosts);
				}
			}
		}
	}

	getControllerIframe(controllerId: number): HTMLIFrameElement | null {
		return this.hostAdapter?.getSurfaceIframe?.(controllerId) ?? null;
	}

	setGuestStdcallInvoker(invoker: ((funcAddr: number, args: number[]) => number) | undefined): void {
		this.invokeGuestStdcall = invoker;
	}

	enableAsyncComCallbacks(options: {
		onQueued?: () => void;
		invokeSync?: (funcAddr: number, args: number[]) => number;
	} = {}): void {
		this.asyncComCallbacksEnabled = true;
		this.onComCallbackQueued = options.onQueued;
		this.invokeGuestStdcallSync = options.invokeSync;
	}

	hasPendingComCallbacks(): boolean {
		return this.pendingComCallbacks.length > 0;
	}

	async drainPendingComCallbacks(
		invokeAsync: (funcAddr: number, args: number[]) => Promise<number>,
		maxPerDrain = 16,
	): Promise<number> {
		let count = 0;
		while (this.pendingComCallbacks.length > 0 && count < maxPerDrain) {
			const item = this.pendingComCallbacks.shift()!;
			count++;
			if (item.invokeAddr !== 0) {
				await invokeAsync(item.invokeAddr, item.args);
			}
			if (item.releaseAfter && item.releaseAddr !== 0 && item.handlerPtr !== 0) {
				await invokeAsync(item.releaseAddr, [item.handlerPtr]);
			}
		}
		return count;
	}

	registerStreamBytes(streamPtr: number, data: Uint8Array): void {
		this.streamPayloads.set(streamPtr >>> 0, new Uint8Array(data));
	}

	getEnvironmentState(addr: number): WebView2EnvironmentState | undefined {
		return this.environments.get(addr >>> 0);
	}

	getControllerState(addr: number): WebView2ControllerState | undefined {
		return this.controllers.get(addr >>> 0);
	}

	getWebViewState(addr: number): WebView2State | undefined {
		return this.webviews.get(addr >>> 0);
	}

	getSettingsState(addr: number): WebView2SettingsState | undefined {
		return this.settings.get(addr >>> 0);
	}

	getProfileState(addr: number): WebView2ProfileState | undefined {
		return this.profiles.get(addr >>> 0);
	}

	private readStreamPayload(streamPtr: number, mem: GuestMemory): Uint8Array {
		const u = streamPtr >>> 0;
		if (u === 0) return new Uint8Array(0);
		const registered = this.streamPayloads.get(u);
		if (registered) return new Uint8Array(registered);
		const sb = this.sharedBuffers.get(u);
		if (sb && !sb.closed) {
			return mem.readBytes(sb.bufferAddr, sb.size);
		}
		if (this.readStreamBytesFn) {
			const bytes = this.readStreamBytesFn(u, mem);
			if (bytes) return new Uint8Array(bytes);
		}
		return new Uint8Array(0);
	}

	private ptrSize(): number {
		return this.lastIsX64 ? 8 : 4;
	}

	private readPtr(mem: GuestMemory, addr: number): number {
		const u = addr >>> 0;
		return this.lastIsX64 ? Number(mem.readU64(u) & 0xffff_ffffn) >>> 0 : mem.readU32(u);
	}

	private writePtr(mem: GuestMemory, addr: number, val: number): void {
		const u = addr >>> 0;
		if (u === 0) return;
		if (this.lastIsX64) {
			mem.writeU64(u, BigInt(val >>> 0));
		} else {
			mem.writeU32(u, val >>> 0);
		}
	}

	private readF64Arg(cpu: X86Cpu, readArg: ReadArgFn, x86LoIndex: number, x64XmmIndex: number): number {
		if (this.lastIsX64) {
			const xmm = (cpu as unknown as { xmm?: Uint8Array }).xmm;
			if (xmm && xmm.byteLength >= (x64XmmIndex + 1) * 16) {
				return new DataView(xmm.buffer, xmm.byteOffset + x64XmmIndex * 16, 8).getFloat64(0, true);
			}
		}
		return bitsToF64(readArg(cpu, x86LoIndex), readArg(cpu, x86LoIndex + 1));
	}

	private readRectArg(cpu: X86Cpu, mem: GuestMemory, readArg: ReadArgFn, argIndex: number): WebView2Rect {
		if (this.lastIsX64) {
			const rectPtr = readArg(cpu, argIndex) >>> 0;
			if (rectPtr === 0) return { left: 0, top: 0, right: 0, bottom: 0 };
			return {
				left: mem.readU32(rectPtr) | 0,
				top: mem.readU32((rectPtr + 4) >>> 0) | 0,
				right: mem.readU32((rectPtr + 8) >>> 0) | 0,
				bottom: mem.readU32((rectPtr + 12) >>> 0) | 0,
			};
		}
		return {
			left: readArg(cpu, argIndex) | 0,
			top: readArg(cpu, argIndex + 1) | 0,
			right: readArg(cpu, argIndex + 2) | 0,
			bottom: readArg(cpu, argIndex + 3) | 0,
		};
	}

	private registerComVtable(mem: GuestMemory, ifaceName: string, methods: readonly string[]): number {
		const stride = this.ptrSize();
		const key = `${this.lastIsX64 ? 'x64:' : 'x86:'}webview2loader!${ifaceName}`;
		const cached = this.comVtables.get(key);
		if (cached !== undefined) return cached;
		const vtableAddr = mem.heapAlloc(methods.length * stride, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register('webview2loader.dll', `${ifaceName}::${methods[i]}`);
			this.writePtr(mem, (vtableAddr + i * stride) >>> 0, entry.thunkAddr);
		}
		this.comVtables.set(key, vtableAddr);
		return vtableAddr;
	}

	private allocComObject(mem: GuestMemory, ifaceName: string, methods: readonly string[]): number {
		const vtableAddr = this.registerComVtable(mem, ifaceName, methods);
		const stride = this.ptrSize();
		const obj = mem.heapAlloc(16, true);
		this.writePtr(mem, obj, vtableAddr);
		mem.writeU32((obj + stride) >>> 0, 1);
		return obj >>> 0;
	}

	private addRefComHandler(mem: GuestMemory, handlerPtr: number): void {
		const h = handlerPtr >>> 0;
		if (h === 0 || !this.invokeGuestStdcallSync) return;
		const vtable = this.readPtr(mem, h);
		if (vtable === 0) return;
		const addRefAddr = this.readPtr(mem, (vtable + this.ptrSize()) >>> 0);
		if (addRefAddr !== 0) {
			this.invokeGuestStdcallSync(addRefAddr, [h]);
		}
	}

	private queueReleaseComHandler(mem: GuestMemory, handlerPtr: number): void {
		const h = handlerPtr >>> 0;
		if (h === 0 || !this.asyncComCallbacksEnabled) return;
		const vtable = this.readPtr(mem, h);
		if (vtable === 0) return;
		const releaseAddr = this.readPtr(mem, (vtable + this.ptrSize() * 2) >>> 0);
		if (releaseAddr === 0) return;
		this.pendingComCallbacks.push({
			handlerPtr: h,
			invokeAddr: 0,
			releaseAddr,
			args: [],
			releaseAfter: true,
		});
		this.onComCallbackQueued?.();
	}

	private invokeComCallback(mem: GuestMemory, handlerPtr: number, args: number[]): number {
		const h = handlerPtr >>> 0;
		if (h === 0) return S_OK;
		const vtable = this.readPtr(mem, h);
		if (vtable === 0) return E_POINTER;
		// COM callback interfaces put Invoke at vtable slot 3 (after IUnknown)
		const invokeAddr = this.readPtr(mem, (vtable + this.ptrSize() * 3) >>> 0);
		if (invokeAddr === 0) return E_POINTER;
		if (this.invokeGuestStdcall) {
			return this.invokeGuestStdcall(invokeAddr, [h, ...args]) >>> 0;
		}
		if (this.asyncComCallbacksEnabled) {
			// Hold a reference across the async hop because WRL callers Release()
			// immediately after passing the handler to CreateCoreWebView2* / GetCookies.
			this.addRefComHandler(mem, h);
			const releaseAddr = this.readPtr(mem, (vtable + this.ptrSize() * 2) >>> 0);
			this.pendingComCallbacks.push({
				handlerPtr: h,
				invokeAddr,
				releaseAddr,
				args: [h, ...args],
				releaseAfter: true,
			});
			this.onComCallbackQueued?.();
		}
		return S_OK;
	}

	private addEventHandler(
		events: Map<string, Map<bigint, number>>,
		eventName: string,
		handlerPtr: number,
		tokenOutPtr: number,
		mem: GuestMemory,
	): number {
		if (handlerPtr === 0) return E_POINTER;
		let map = events.get(eventName);
		if (!map) {
			map = new Map<bigint, number>();
			events.set(eventName, map);
		}
		if (this.asyncComCallbacksEnabled && !this.invokeGuestStdcall) {
			this.addRefComHandler(mem, handlerPtr);
		}
		const token = this.nextToken++;
		map.set(token, handlerPtr >>> 0);
		if (tokenOutPtr !== 0) {
			mem.writeU64(tokenOutPtr, token);
		}
		return S_OK;
	}

	private removeEventHandler(
		events: Map<string, Map<bigint, number>>,
		eventName: string,
		tokenLo: number,
		tokenHi: number,
	): number {
		// On x64 Win64 ABI, 8-byte EventRegistrationToken is passed in a single register (rdx),
		// so arg 2 (r8) is not the high half of the token.
		const token = this.lastIsX64
			? BigInt(tokenLo >>> 0)
			: BigInt(tokenLo >>> 0) | (BigInt(tokenHi >>> 0) << 32n);
		const map = events.get(eventName);
		const existing = map?.get(token);
		if (existing !== undefined) {
			map?.delete(token);
			if (this.asyncComCallbacksEnabled && !this.invokeGuestStdcall && this.lastMem) {
				this.queueReleaseComHandler(this.lastMem, existing);
			}
		}
		return S_OK;
	}

	private fireEvent(
		mem: GuestMemory,
		events: Map<string, Map<bigint, number>>,
		eventName: string,
		senderAddr: number,
		argsAddr: number,
	): void {
		const map = events.get(eventName);
		if (!map || map.size === 0) return;
		for (const handlerPtr of [...map.values()]) {
			this.invokeComCallback(mem, handlerPtr, [senderAddr >>> 0, argsAddr >>> 0]);
		}
	}

	private handleIUnknown(
		method: string,
		state: ComBase | undefined,
		iidSet: ReadonlySet<string>,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		if (method === 'QueryInterface') {
			const riidPtr = readArg(cpu, 1);
			const ppvPtr = readArg(cpu, 2);
			if (!state || ppvPtr === 0) {
				returnStdcall(cpu, E_POINTER, 3);
				return true;
			}
			const guid = readGuidString(mem, riidPtr);
			if (iidSet.has(guid)) {
				state.refCount++;
				this.writePtr(mem, ppvPtr, state.addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			this.writePtr(mem, ppvPtr, 0);
			returnStdcall(cpu, E_NOINTERFACE, 3);
			return true;
		}
		if (method === 'AddRef') {
			const next = state ? ++state.refCount : 1;
			returnStdcall(cpu, next, 1);
			return true;
		}
		if (method === 'Release') {
			const next = state ? Math.max(0, --state.refCount) : 0;
			returnStdcall(cpu, next, 1);
			return true;
		}
		return false;
	}

	// =========================================================================
	// Object creation helpers
	// =========================================================================

	private createEnvironmentObject(
		mem: GuestMemory,
		browserExecutableFolder: string,
		userDataFolder: string,
	): WebView2EnvironmentState {
		const addr = this.allocComObject(mem, 'ICoreWebView2Environment', ENVIRONMENT_METHODS);
		const state: WebView2EnvironmentState = {
			addr,
			refCount: 1,
			browserExecutableFolder,
			userDataFolder: userDataFolder || this.defaultUserDataFolder,
			browserVersion: this.browserVersion,
			failureReportFolderPath: `${userDataFolder || this.defaultUserDataFolder}\\Crashpad`,
			events: new Map(),
		};
		this.environments.set(addr, state);
		return state;
	}

	private createSettingsObject(mem: GuestMemory): WebView2SettingsState {
		const addr = this.allocComObject(mem, 'ICoreWebView2Settings', SETTINGS_METHODS);
		const state: WebView2SettingsState = {
			addr,
			refCount: 1,
			isScriptEnabled: true,
			isWebMessageEnabled: true,
			areDefaultScriptDialogsEnabled: true,
			isStatusBarEnabled: true,
			areDevToolsEnabled: true,
			areDefaultContextMenusEnabled: true,
			areHostObjectsAllowed: true,
			isZoomControlEnabled: true,
			isBuiltInErrorPageEnabled: true,
			userAgent: DEFAULT_USER_AGENT,
			areBrowserAcceleratorKeysEnabled: true,
			isPasswordAutosaveEnabled: false,
			isGeneralAutofillEnabled: true,
			isPinchZoomEnabled: true,
			isSwipeNavigationEnabled: true,
			hiddenPdfToolbarItems: 0,
			isReputationCheckingRequired: true,
			isNonClientRegionSupportEnabled: false,
		};
		this.settings.set(addr, state);
		return state;
	}

	private createCookieManagerObject(mem: GuestMemory): WebView2CookieManagerState {
		const addr = this.allocComObject(mem, 'ICoreWebView2CookieManager', COOKIE_MANAGER_METHODS);
		const state: WebView2CookieManagerState = {
			addr,
			refCount: 1,
			cookies: new Map(),
		};
		this.cookieManagers.set(addr, state);
		return state;
	}

	private createProfileObject(
		mem: GuestMemory,
		profileName: string,
		isInPrivate: boolean,
		cookieManagerAddr: number,
	): WebView2ProfileState {
		const addr = this.allocComObject(mem, 'ICoreWebView2Profile', PROFILE_METHODS);
		const state: WebView2ProfileState = {
			addr,
			refCount: 1,
			profileName: profileName || 'Default',
			isInPrivateModeEnabled: isInPrivate,
			defaultDownloadFolderPath: 'C:\\Users\\Default\\Downloads',
			preferredColorScheme: 0,
			preferredTrackingPreventionLevel: 2,
			isPasswordAutosaveEnabled: false,
			isGeneralAutofillEnabled: true,
			cookieManagerAddr,
			events: new Map(),
		};
		this.profiles.set(addr, state);
		return state;
	}

	private createControllerAndWebView(
		mem: GuestMemory,
		envAddr: number,
		parentWindow: number,
		profileName = 'Default',
		isInPrivate = false,
	): WebView2ControllerState {
		const controllerId = this.nextControllerId++;
		const controllerAddr = this.allocComObject(mem, 'ICoreWebView2Controller', CONTROLLER_METHODS);
		const webviewAddr = this.allocComObject(mem, 'ICoreWebView2', WEBVIEW_METHODS);
		const settingsObj = this.createSettingsObject(mem);
		const cookieMgr = this.createCookieManagerObject(mem);
		const profileObj = this.createProfileObject(mem, profileName, isInPrivate, cookieMgr.addr);

		const initialBounds = this.getWindowBounds?.(parentWindow) ?? {
			left: 0,
			top: 0,
			right: 1280,
			bottom: 720,
		};

		const controllerState: WebView2ControllerState = {
			addr: controllerAddr,
			refCount: 1,
			id: controllerId,
			envAddr,
			webviewAddr,
			parentWindow: parentWindow >>> 0,
			isVisible: true,
			bounds: { ...initialBounds },
			zoomFactor: 1.0,
			defaultBackgroundColor: { a: 255, r: 255, g: 255, b: 255 },
			rasterizationScale: 1.0,
			shouldDetectMonitorScaleChanges: true,
			boundsMode: 0,
			allowExternalDrop: true,
			closed: false,
			events: new Map(),
		};
		this.controllers.set(controllerAddr, controllerState);

		const webviewState: WebView2State = {
			addr: webviewAddr,
			refCount: 1,
			controllerId,
			controllerAddr,
			envAddr,
			settingsAddr: settingsObj.addr,
			profileAddr: profileObj.addr,
			cookieManagerAddr: cookieMgr.addr,
			source: 'about:blank',
			pendingNavigationId: 0n,
			pendingNavigationUri: null,
			documentTitle: '',
			statusBarText: '',
			faviconUri: '',
			browserProcessId: 4096 + controllerId,
			history: ['about:blank'],
			historyIndex: 0,
			containsFullScreenElement: false,
			isSuspended: false,
			isMuted: false,
			isDocumentPlayingAudio: false,
			isDefaultDownloadDialogOpen: false,
			defaultDownloadDialogCornerAlignment: 0,
			defaultDownloadDialogMarginX: 0,
			defaultDownloadDialogMarginY: 0,
			memoryUsageTargetLevel: 0,
			frameId: controllerId,
			documentScripts: new Map(),
			hostObjects: new Map(),
			resourceFilters: [],
			virtualHosts: new Map(),
			devToolsReceivers: new Map(),
			events: new Map(),
			postedWebMessages: [],
			executedScripts: [],
			devToolsCalls: [],
		};
		this.webviews.set(webviewAddr, webviewState);

		this.hostAdapter?.createSurface(controllerId, parentWindow >>> 0, controllerState.bounds, controllerState.isVisible);
		return controllerState;
	}

	private createHeadersObject(mem: GuestMemory, isResponse: boolean, initial?: Map<string, string[]>): WebView2HeadersState {
		const iface = isResponse ? 'ICoreWebView2HttpResponseHeaders' : 'ICoreWebView2HttpRequestHeaders';
		const methods = isResponse ? HTTP_RESPONSE_HEADERS_METHODS : HTTP_REQUEST_HEADERS_METHODS;
		const addr = this.allocComObject(mem, iface, methods);
		const headers = new Map<string, string[]>();
		if (initial) {
			for (const [k, v] of initial.entries()) {
				headers.set(k.toLowerCase(), [...v]);
			}
		}
		const state: WebView2HeadersState = { addr, refCount: 1, headers };
		if (isResponse) {
			this.responseHeaders.set(addr, state);
		} else {
			this.requestHeaders.set(addr, state);
		}
		return state;
	}

	private createResourceRequestObject(
		mem: GuestMemory,
		uri: string,
		method: string,
		contentStreamPtr: number,
		rawHeaders: string,
	): WebView2ResourceRequestState {
		const headersObj = this.createHeadersObject(mem, false, parseRawHeaders(rawHeaders));
		const addr = this.allocComObject(mem, 'ICoreWebView2WebResourceRequest', WEB_RESOURCE_REQUEST_METHODS);
		const state: WebView2ResourceRequestState = {
			addr,
			refCount: 1,
			uri,
			method: method || 'GET',
			contentStreamPtr: contentStreamPtr >>> 0,
			headersAddr: headersObj.addr,
		};
		this.resourceRequests.set(addr, state);
		return state;
	}

	private createResourceResponseObject(
		mem: GuestMemory,
		contentStreamPtr: number,
		statusCode: number,
		reasonPhrase: string,
		rawHeaders: string,
	): WebView2ResourceResponseState {
		const headersObj = this.createHeadersObject(mem, true, parseRawHeaders(rawHeaders));
		const addr = this.allocComObject(mem, 'ICoreWebView2WebResourceResponse', WEB_RESOURCE_RESPONSE_METHODS);
		const body = this.readStreamPayload(contentStreamPtr, mem);
		const state: WebView2ResourceResponseState = {
			addr,
			refCount: 1,
			contentStreamPtr: contentStreamPtr >>> 0,
			headersAddr: headersObj.addr,
			statusCode: statusCode | 0,
			reasonPhrase,
			body,
		};
		this.resourceResponses.set(addr, state);
		return state;
	}

	private createDeferralObject(mem: GuestMemory, onComplete?: () => void): WebView2DeferralState {
		const addr = this.allocComObject(mem, 'ICoreWebView2Deferral', DEFERRAL_METHODS);
		const state: WebView2DeferralState = {
			addr,
			refCount: 1,
			completed: false,
			onComplete,
		};
		this.deferrals.set(addr, state);
		return state;
	}

	// =========================================================================
	// Host-to-guest event dispatchers (for iframe bridge and tests)
	// =========================================================================

	dispatchNavigationStarting(
		webviewAddr: number,
		mem: GuestMemory,
		uri: string,
		isUserInitiated = false,
		isRedirected = false,
	): { cancelled: boolean; navigationId: bigint; externalScheme?: boolean } {
		this.lastMem = mem;
		const wv = this.webviews.get(webviewAddr >>> 0);
		if (!wv) return { cancelled: false, navigationId: 0n };
		const external = isExternalUriScheme(uri);
		const navigationId = this.nextNavigationId++;
		const reqHeaders = this.createHeadersObject(mem, false);
		const startArgsAddr = this.allocComObject(
			mem,
			'ICoreWebView2NavigationStartingEventArgs',
			NAVIGATION_STARTING_ARGS_METHODS,
		);
		const startState: WebView2NavigationStartingArgsState = {
			addr: startArgsAddr,
			refCount: 1,
			uri,
			isUserInitiated,
			isRedirected,
			requestHeadersAddr: reqHeaders.addr,
			cancel: false,
			navigationId,
		};
		this.navStartingArgs.set(startArgsAddr, startState);
		this.fireEvent(mem, wv.events, 'NavigationStarting', wv.addr, startArgsAddr);

		if (external) {
			if (!startState.cancel) {
				this.dispatchLaunchingExternalUriScheme(wv.addr, mem, uri, wv.source, isUserInitiated);
			}
			wv.pendingNavigationId = 0n;
			wv.pendingNavigationUri = null;
			return { cancelled: true, navigationId: 0n, externalScheme: true };
		}

		if (startState.cancel) {
			wv.pendingNavigationId = 0n;
			wv.pendingNavigationUri = null;
			return { cancelled: true, navigationId };
		}

		wv.pendingNavigationId = navigationId;
		wv.pendingNavigationUri = uri;
		return { cancelled: false, navigationId };
	}

	dispatchNavigationCompleted(
		webviewAddr: number,
		mem: GuestMemory,
		finalUri: string,
		isSuccess = true,
		httpStatusCode = isSuccess ? 200 : 0,
		webErrorStatus = isSuccess ? 0 : COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR,
	): { navigationId: bigint } {
		this.lastMem = mem;
		const wv = this.webviews.get(webviewAddr >>> 0);
		if (!wv) return { navigationId: 0n };
		const navigationId = wv.pendingNavigationId !== 0n ? wv.pendingNavigationId : this.nextNavigationId++;
		wv.pendingNavigationId = 0n;
		wv.pendingNavigationUri = null;

		const resolvedUri = finalUri || wv.source;
		if (resolvedUri !== wv.source) {
			wv.source = resolvedUri;
		}
		if (isSuccess && wv.history[wv.historyIndex] !== resolvedUri) {
			wv.history = wv.history.slice(0, wv.historyIndex + 1);
			wv.history.push(resolvedUri);
			wv.historyIndex = wv.history.length - 1;
		}

		this.fireEvent(mem, wv.events, 'SourceChanged', wv.addr, 0);
		this.fireEvent(mem, wv.events, 'HistoryChanged', wv.addr, 0);
		if (isSuccess) {
			this.fireEvent(mem, wv.events, 'ContentLoading', wv.addr, 0);
			this.fireEvent(mem, wv.events, 'DOMContentLoaded', wv.addr, 0);
		}

		const compArgsAddr = this.allocComObject(
			mem,
			'ICoreWebView2NavigationCompletedEventArgs',
			NAVIGATION_COMPLETED_ARGS_METHODS,
		);
		const compState: WebView2NavigationCompletedArgsState = {
			addr: compArgsAddr,
			refCount: 1,
			isSuccess,
			webErrorStatus: isSuccess ? 0 : (webErrorStatus || COREWEBVIEW2_WEB_ERROR_STATUS_UNEXPECTED_ERROR),
			navigationId,
			httpStatusCode: httpStatusCode | 0,
		};
		this.navCompletedArgs.set(compArgsAddr, compState);
		this.fireEvent(mem, wv.events, 'NavigationCompleted', wv.addr, compArgsAddr);

		return { navigationId };
	}

	dispatchLaunchingExternalUriScheme(
		webviewAddr: number,
		mem: GuestMemory,
		uri: string,
		initiatingOrigin = '',
		isUserInitiated = false,
	): { cancelled: boolean } {
		this.lastMem = mem;
		const wv = this.webviews.get(webviewAddr >>> 0);
		if (!wv) return { cancelled: false };
		const argsAddr = this.allocComObject(
			mem,
			'ICoreWebView2LaunchingExternalUriSchemeEventArgs',
			LAUNCHING_EXTERNAL_URI_SCHEME_ARGS_METHODS,
		);
		const state: WebView2LaunchingExternalUriSchemeArgsState = {
			addr: argsAddr,
			refCount: 1,
			uri,
			initiatingOrigin,
			isUserInitiated,
			cancel: false,
		};
		this.launchingExternalUriArgs.set(argsAddr, state);
		this.fireEvent(mem, wv.events, 'LaunchingExternalUriScheme', wv.addr, argsAddr);
		return { cancelled: state.cancel };
	}

	dispatchNavigationEvents(
		webviewAddr: number,
		mem: GuestMemory,
		uri: string,
		isUserInitiated = false,
		isRedirected = false,
	): { cancelled: boolean; navigationId: bigint } {
		const start = this.dispatchNavigationStarting(webviewAddr, mem, uri, isUserInitiated, isRedirected);
		if (start.cancelled) {
			return { cancelled: true, navigationId: start.navigationId };
		}
		this.dispatchNavigationCompleted(webviewAddr, mem, uri, true, 200, 0);
		return { cancelled: false, navigationId: start.navigationId };
	}

	dispatchWebMessageFromHost(webviewAddr: number, mem: GuestMemory, message: string, isJson = true): void {
		const wv = this.webviews.get(webviewAddr >>> 0);
		if (!wv) return;
		const settings = this.settings.get(wv.settingsAddr);
		if (settings && !settings.isWebMessageEnabled) return;

		let jsonStr = message;
		let plainStr: string | null = null;
		if (isJson) {
			try {
				const parsed = JSON.parse(message);
				if (typeof parsed === 'string') {
					plainStr = parsed;
				}
			} catch {
				// Leave plainStr null for non-string JSON
			}
		} else {
			plainStr = message;
			jsonStr = JSON.stringify(message);
		}

		const argsAddr = this.allocComObject(
			mem,
			'ICoreWebView2WebMessageReceivedEventArgs',
			WEB_MESSAGE_RECEIVED_ARGS_METHODS,
		);
		this.webMessageArgs.set(argsAddr, {
			addr: argsAddr,
			refCount: 1,
			source: wv.source,
			webMessageAsJson: jsonStr,
			webMessageAsString: plainStr,
		});
		this.fireEvent(mem, wv.events, 'WebMessageReceived', wv.addr, argsAddr);
	}

	dispatchWebResourceRequest(
		webviewAddr: number,
		mem: GuestMemory,
		uri: string,
		method = 'GET',
		headers: Record<string, string> = {},
		resourceContext = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
		requestSourceKind = COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
	): WebView2ResourceResponseData | null {
		const wv = this.webviews.get(webviewAddr >>> 0);
		if (!wv) return null;

		const matched = wv.resourceFilters.some((filter) => {
			const ctxMatch =
				filter.resourceContext === COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL ||
				filter.resourceContext === resourceContext;
			const kindMatch = (filter.requestSourceKinds & requestSourceKind) !== 0;
			return ctxMatch && kindMatch && matchWebView2Filter(filter.uriPattern, uri);
		});
		if (!matched) return null;

		const rawHeaders = Object.entries(headers)
			.map(([k, v]) => `${k}: ${v}`)
			.join('\r\n');
		const req = this.createResourceRequestObject(mem, uri, method, 0, rawHeaders);
		const argsAddr = this.allocComObject(
			mem,
			'ICoreWebView2WebResourceRequestedEventArgs',
			WEB_RESOURCE_REQUESTED_ARGS_METHODS,
		);
		const argsState: WebView2ResourceRequestedArgsState = {
			addr: argsAddr,
			refCount: 1,
			requestAddr: req.addr,
			responseAddr: 0,
			resourceContext,
			requestedSourceKind: requestSourceKind,
			deferred: false,
		};
		this.resourceRequestedArgs.set(argsAddr, argsState);
		this.fireEvent(mem, wv.events, 'WebResourceRequested', wv.addr, argsAddr);

		if (argsState.responseAddr === 0) return null;
		const resp = this.resourceResponses.get(argsState.responseAddr);
		if (!resp) return null;
		const respHeaders = this.responseHeaders.get(resp.headersAddr);
		const responseData: WebView2ResourceResponseData = {
			statusCode: resp.statusCode,
			reasonPhrase: resp.reasonPhrase,
			headers: respHeaders ? headersMapToRecord(respHeaders.headers) : {},
			body: new Uint8Array(resp.body),
			streamPtr: resp.contentStreamPtr,
		};
		this.hostAdapter?.onResourceSwap?.(wv.controllerId, uri, responseData);
		return responseData;
	}

	dispatchDevToolsEvent(webviewAddr: number, mem: GuestMemory, eventName: string, paramJson: string): void {
		const wv = this.webviews.get(webviewAddr >>> 0);
		if (!wv) return;
		const receiverAddr = wv.devToolsReceivers.get(eventName);
		if (!receiverAddr) return;
		const receiver = this.devToolsReceivers.get(receiverAddr);
		if (!receiver || receiver.handlers.size === 0) return;

		const argsAddr = this.allocComObject(
			mem,
			'ICoreWebView2DevToolsProtocolEventReceivedEventArgs',
			DEVTOOLS_EVENT_ARGS_METHODS,
		);
		this.devToolsEventArgs.set(argsAddr, {
			addr: argsAddr,
			refCount: 1,
			parameterObjectAsJson: paramJson,
			sessionId: '',
		});
		for (const handlerPtr of [...receiver.handlers.values()]) {
			this.invokeComCallback(mem, handlerPtr, [wv.addr, argsAddr]);
		}
	}

	dispatchAcceleratorKey(
		controllerAddr: number,
		mem: GuestMemory,
		keyEventKind: number,
		virtualKey: number,
		lParam = 0,
	): { handled: boolean } {
		const ctrl = this.controllers.get(controllerAddr >>> 0);
		if (!ctrl) return { handled: false };
		const argsAddr = this.allocComObject(
			mem,
			'ICoreWebView2AcceleratorKeyPressedEventArgs',
			ACCELERATOR_KEY_ARGS_METHODS,
		);
		const state: WebView2AcceleratorKeyArgsState = {
			addr: argsAddr,
			refCount: 1,
			keyEventKind,
			virtualKey,
			lParam,
			handled: false,
		};
		this.acceleratorKeyArgs.set(argsAddr, state);
		this.fireEvent(mem, ctrl.events, 'AcceleratorKeyPressed', ctrl.addr, argsAddr);
		return { handled: state.handled };
	}

	// =========================================================================
	// Top-level Win32 HRT dispatch
	// =========================================================================

	dispatch(
		dll: string,
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
		_returnCdecl?: ReturnCdeclFn,
	): boolean {
		const d = normalizeDllName(dll);
		if (d !== 'webview2loader' && d !== 'embeddedbrowserwebview') return false;
		this.lastMem = mem;
		this.lastIsX64 = (cpu as unknown as { isX64?: boolean }).isX64 === true;

		// 1. Flat WebView2Loader.dll exports
		if (!fn.includes('::')) {
			return this.dispatchLoaderExport(fn, cpu, mem, readArg, returnStdcall);
		}

		// 2. COM vtable thunks ("InterfaceName::MethodName")
		const sep = fn.indexOf('::');
		const iface = fn.slice(0, sep);
		const method = fn.slice(sep + 2);

		switch (iface) {
			case 'ICoreWebView2Environment':
				return this.dispatchEnvironment(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2Controller':
				return this.dispatchController(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2':
				return this.dispatchWebView(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2Settings':
				return this.dispatchSettings(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2Profile':
				return this.dispatchProfile(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2CookieManager':
				return this.dispatchCookieManager(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2Cookie':
				return this.dispatchCookie(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2CookieList':
				return this.dispatchCookieList(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2HttpRequestHeaders':
				return this.dispatchHttpRequestHeaders(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2HttpResponseHeaders':
				return this.dispatchHttpResponseHeaders(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2WebResourceRequest':
				return this.dispatchWebResourceRequestCom(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2WebResourceResponse':
				return this.dispatchWebResourceResponseCom(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2WebResourceRequestedEventArgs':
				return this.dispatchWebResourceRequestedArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2WebMessageReceivedEventArgs':
				return this.dispatchWebMessageArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2NavigationStartingEventArgs':
				return this.dispatchNavigationStartingArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2NavigationCompletedEventArgs':
				return this.dispatchNavigationCompletedArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2NewWindowRequestedEventArgs':
				return this.dispatchNewWindowArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2Deferral':
				return this.dispatchDeferral(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2DevToolsProtocolEventReceiver':
				return this.dispatchDevToolsReceiver(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2DevToolsProtocolEventReceivedEventArgs':
				return this.dispatchDevToolsEventArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2ControllerOptions':
				return this.dispatchControllerOptions(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2SharedBuffer':
				return this.dispatchSharedBuffer(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2ContextMenuItem':
				return this.dispatchContextMenuItem(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2ExecuteScriptResult':
				return this.dispatchExecuteScriptResult(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2AcceleratorKeyPressedEventArgs':
				return this.dispatchAcceleratorKeyArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2PermissionRequestedEventArgs':
				return this.dispatchPermissionArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2DownloadStartingEventArgs':
				return this.dispatchDownloadArgs(method, cpu, mem, readArg, returnStdcall);
			case 'ICoreWebView2LaunchingExternalUriSchemeEventArgs':
				return this.dispatchLaunchingExternalUriSchemeArgs(method, cpu, mem, readArg, returnStdcall);
			default:
				return false;
		}
	}

	// =========================================================================
	// 1. WebView2Loader.dll flat exports
	// =========================================================================

	private dispatchLoaderExport(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'CreateWebViewEnvironmentWithOptionsInternal': {
				// EmbeddedBrowserWebView.dll internal entry point called by WebView2LoaderStatic.lib:
				// (bool checkRunning, int runtimeType, PCWSTR userDataFolder, IUnknown* envOptions, handler)
				const _checkRunning = readArg(cpu, 0);
				const _runtimeType = readArg(cpu, 1);
				const userDataFolderPtr = readArg(cpu, 2);
				const _envOptionsPtr = readArg(cpu, 3);
				const handlerPtr = readArg(cpu, 4);
				if (handlerPtr === 0) {
					returnStdcall(cpu, E_POINTER, 5);
					return true;
				}
				const userDataFolder = userDataFolderPtr !== 0 ? mem.readWString(userDataFolderPtr) : '';
				const env = this.createEnvironmentObject(mem, WEBVIEW2_RUNTIME_LOCATION, userDataFolder);
				this.invokeComCallback(mem, handlerPtr, [S_OK, env.addr]);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'CreateCoreWebView2EnvironmentWithOptions': {
				const browserFolderPtr = readArg(cpu, 0);
				const userDataFolderPtr = readArg(cpu, 1);
				const _envOptionsPtr = readArg(cpu, 2);
				const handlerPtr = readArg(cpu, 3);
				if (handlerPtr === 0) {
					returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				const browserFolder = browserFolderPtr !== 0 ? mem.readWString(browserFolderPtr) : '';
				const userDataFolder = userDataFolderPtr !== 0 ? mem.readWString(userDataFolderPtr) : '';
				const env = this.createEnvironmentObject(mem, browserFolder, userDataFolder);
				this.invokeComCallback(mem, handlerPtr, [S_OK, env.addr]);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'CreateCoreWebView2Environment': {
				const handlerPtr = readArg(cpu, 0);
				if (handlerPtr === 0) {
					returnStdcall(cpu, E_POINTER, 1);
					return true;
				}
				const env = this.createEnvironmentObject(mem, '', '');
				this.invokeComCallback(mem, handlerPtr, [S_OK, env.addr]);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'GetAvailableCoreWebView2BrowserVersionString': {
				const _browserFolderPtr = readArg(cpu, 0);
				const versionOutPtr = readArg(cpu, 1);
				if (versionOutPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const strPtr = allocCoTaskWString(mem, this.browserVersion);
				this.writePtr(mem, versionOutPtr, strPtr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'CompareBrowserVersions': {
				const v1Ptr = readArg(cpu, 0);
				const v2Ptr = readArg(cpu, 1);
				const resultPtr = readArg(cpu, 2);
				if (v1Ptr === 0 || v2Ptr === 0 || resultPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const v1 = mem.readWString(v1Ptr);
				const v2 = mem.readWString(v2Ptr);
				const cmp = compareBrowserVersionStrings(v1, v2);
				if (cmp === null) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				mem.writeU32(resultPtr, cmp);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2. ICoreWebView2Environment (1-14)
	// =========================================================================

	private dispatchEnvironment(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const env = this.environments.get(self);
		if (this.handleIUnknown(method, env, ENV_IID_SET, cpu, mem, readArg, returnStdcall)) return true;
		if (!env) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'CreateCoreWebView2Controller':
			case 'CreateCoreWebView2CompositionController': {
				const parentWindow = readArg(cpu, 1);
				const handlerPtr = readArg(cpu, 2);
				if (handlerPtr === 0) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				const ctrl = this.createControllerAndWebView(mem, env.addr, parentWindow);
				this.invokeComCallback(mem, handlerPtr, [S_OK, ctrl.addr]);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'CreateWebResourceResponse': {
				const contentPtr = readArg(cpu, 1);
				const statusCode = readArg(cpu, 2) | 0;
				const reasonPtr = readArg(cpu, 3);
				const headersPtr = readArg(cpu, 4);
				const outPtr = readArg(cpu, 5);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 6);
					return true;
				}
				const reason = reasonPtr !== 0 ? mem.readWString(reasonPtr) : '';
				const headers = headersPtr !== 0 ? mem.readWString(headersPtr) : '';
				const resp = this.createResourceResponseObject(mem, contentPtr, statusCode, reason, headers);
				this.writePtr(mem, outPtr, resp.addr);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'get_BrowserVersionString': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, env.browserVersion));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'add_NewBrowserVersionAvailable':
			case 'add_BrowserProcessExited':
			case 'add_ProcessInfosChanged': {
				const eventName = method.slice(4);
				const hr = this.addEventHandler(env.events, eventName, readArg(cpu, 1), readArg(cpu, 2), mem);
				returnStdcall(cpu, hr, 3);
				return true;
			}
			case 'remove_NewBrowserVersionAvailable':
			case 'remove_BrowserProcessExited':
			case 'remove_ProcessInfosChanged': {
				const eventName = method.slice(7);
				const hr = this.removeEventHandler(env.events, eventName, readArg(cpu, 1), readArg(cpu, 2));
				returnStdcall(cpu, hr, 3);
				return true;
			}
			case 'CreateWebResourceRequest': {
				const uriPtr = readArg(cpu, 1);
				const methodPtr = readArg(cpu, 2);
				const postDataPtr = readArg(cpu, 3);
				const headersPtr = readArg(cpu, 4);
				const outPtr = readArg(cpu, 5);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 6);
					return true;
				}
				const uri = uriPtr !== 0 ? mem.readWString(uriPtr) : '';
				const httpMethod = methodPtr !== 0 ? mem.readWString(methodPtr) : 'GET';
				const rawHeaders = headersPtr !== 0 ? mem.readWString(headersPtr) : '';
				const req = this.createResourceRequestObject(mem, uri, httpMethod, postDataPtr, rawHeaders);
				this.writePtr(mem, outPtr, req.addr);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'get_UserDataFolder': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, env.userDataFolder));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_FailureReportFolderPath': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, env.failureReportFolderPath));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'CreateContextMenuItem': {
				const labelPtr = readArg(cpu, 1);
				const iconStreamPtr = readArg(cpu, 2);
				const kind = readArg(cpu, 3) | 0;
				const outPtr = readArg(cpu, 4);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 5);
					return true;
				}
				const label = labelPtr !== 0 ? mem.readWString(labelPtr) : '';
				const itemAddr = this.allocComObject(mem, 'ICoreWebView2ContextMenuItem', CONTEXT_MENU_ITEM_METHODS);
				this.contextMenuItems.set(itemAddr, {
					addr: itemAddr,
					refCount: 1,
					name: label,
					label,
					commandId: this.nextCommandId++,
					shortcutKeyDescription: '',
					iconStreamPtr: iconStreamPtr >>> 0,
					kind,
					isEnabled: true,
					isChecked: false,
				});
				this.writePtr(mem, outPtr, itemAddr);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'CreateCoreWebView2ControllerOptions': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const optAddr = this.allocComObject(mem, 'ICoreWebView2ControllerOptions', CONTROLLER_OPTIONS_METHODS);
				this.controllerOptions.set(optAddr, {
					addr: optAddr,
					refCount: 1,
					profileName: 'Default',
					isInPrivateModeEnabled: false,
				});
				this.writePtr(mem, outPtr, optAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'CreateCoreWebView2ControllerWithOptions':
			case 'CreateCoreWebView2CompositionControllerWithOptions': {
				const parentWindow = readArg(cpu, 1);
				const optionsPtr = readArg(cpu, 2);
				const handlerPtr = readArg(cpu, 3);
				if (handlerPtr === 0) {
					returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				const opts = this.controllerOptions.get(optionsPtr >>> 0);
				const ctrl = this.createControllerAndWebView(
					mem,
					env.addr,
					parentWindow,
					opts?.profileName ?? 'Default',
					opts?.isInPrivateModeEnabled ?? false,
				);
				this.invokeComCallback(mem, handlerPtr, [S_OK, ctrl.addr]);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'CreateSharedBuffer': {
				const sizeLo = readArg(cpu, 1) >>> 0;
				const outPtr = this.lastIsX64 ? readArg(cpu, 2) : readArg(cpu, 3);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 4);
					return true;
				}
				const size = Math.max(1, sizeLo);
				const bufferAddr = mem.heapAlloc(size, true);
				const sbAddr = this.allocComObject(mem, 'ICoreWebView2SharedBuffer', SHARED_BUFFER_METHODS);
				this.sharedBuffers.set(sbAddr, {
					addr: sbAddr,
					refCount: 1,
					size,
					bufferAddr,
					closed: false,
				});
				this.writePtr(mem, outPtr, sbAddr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'CreateCoreWebView2PointerInfo':
			case 'CreatePrintSettings':
			case 'GetProcessInfos':
			case 'GetProcessExtendedInfos': {
				const outPtr = readArg(cpu, 1);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 2);
				return true;
			}
			case 'GetAutomationProviderForWindow': {
				const outPtr = readArg(cpu, 2);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 3);
				return true;
			}
			case 'CreateWebFileSystemFileHandle':
			case 'CreateWebFileSystemDirectoryHandle': {
				const outPtr = readArg(cpu, 3);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 4);
				return true;
			}
			case 'CreateObjectCollection': {
				const outPtr = readArg(cpu, 3);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 4);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 3. ICoreWebView2Controller (1-4)
	// =========================================================================

	private dispatchController(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const ctrl = this.controllers.get(self);
		if (this.handleIUnknown(method, ctrl, CONTROLLER_IID_SET, cpu, mem, readArg, returnStdcall)) return true;
		if (!ctrl) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_IsVisible': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, ctrl.isVisible ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_IsVisible': {
				ctrl.isVisible = readArg(cpu, 1) !== 0;
				this.hostAdapter?.setVisible(ctrl.id, ctrl.isVisible);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_Bounds': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, ctrl.bounds.left);
				mem.writeU32(outPtr + 4, ctrl.bounds.top);
				mem.writeU32(outPtr + 8, ctrl.bounds.right);
				mem.writeU32(outPtr + 12, ctrl.bounds.bottom);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_Bounds': {
				ctrl.bounds = this.readRectArg(cpu, mem, readArg, 1);
				this.hostAdapter?.updateBounds(ctrl.id, ctrl.bounds, ctrl.zoomFactor);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'get_ZoomFactor': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				writeF64(mem, outPtr, ctrl.zoomFactor);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_ZoomFactor': {
				const nextZoom = this.readF64Arg(cpu, readArg, 1, 1);
				if (!Number.isFinite(nextZoom) || nextZoom <= 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				ctrl.zoomFactor = nextZoom;
				this.hostAdapter?.updateBounds(ctrl.id, ctrl.bounds, ctrl.zoomFactor);
				this.fireEvent(mem, ctrl.events, 'ZoomFactorChanged', ctrl.addr, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'SetBoundsAndZoomFactor': {
				ctrl.bounds = this.readRectArg(cpu, mem, readArg, 1);
				const nextZoom = this.readF64Arg(cpu, readArg, 5, 2);
				if (Number.isFinite(nextZoom) && nextZoom > 0) {
					ctrl.zoomFactor = nextZoom;
				}
				this.hostAdapter?.updateBounds(ctrl.id, ctrl.bounds, ctrl.zoomFactor);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'MoveFocus': {
				const _reason = readArg(cpu, 1);
				this.fireEvent(mem, ctrl.events, 'GotFocus', ctrl.addr, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'add_ZoomFactorChanged':
			case 'add_MoveFocusRequested':
			case 'add_GotFocus':
			case 'add_LostFocus':
			case 'add_AcceleratorKeyPressed':
			case 'add_RasterizationScaleChanged': {
				const eventName = method.slice(4);
				const hr = this.addEventHandler(ctrl.events, eventName, readArg(cpu, 1), readArg(cpu, 2), mem);
				returnStdcall(cpu, hr, 3);
				return true;
			}
			case 'remove_ZoomFactorChanged':
			case 'remove_MoveFocusRequested':
			case 'remove_GotFocus':
			case 'remove_LostFocus':
			case 'remove_AcceleratorKeyPressed':
			case 'remove_RasterizationScaleChanged': {
				const eventName = method.slice(7);
				const hr = this.removeEventHandler(ctrl.events, eventName, readArg(cpu, 1), readArg(cpu, 2));
				returnStdcall(cpu, hr, 3);
				return true;
			}
			case 'get_ParentWindow': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, ctrl.parentWindow);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_ParentWindow': {
				ctrl.parentWindow = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'NotifyParentWindowPositionChanged': {
				this.hostAdapter?.updateBounds(ctrl.id, ctrl.bounds, ctrl.zoomFactor);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'Close': {
				ctrl.closed = true;
				this.hostAdapter?.close(ctrl.id);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'get_CoreWebView2': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const wv = this.webviews.get(ctrl.webviewAddr);
				if (wv) wv.refCount++;
				this.writePtr(mem, outPtr, ctrl.webviewAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_DefaultBackgroundColor': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, packColor(ctrl.defaultBackgroundColor));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_DefaultBackgroundColor': {
				ctrl.defaultBackgroundColor = unpackColor(readArg(cpu, 1));
				this.hostAdapter?.setBackgroundColor?.(ctrl.id, ctrl.defaultBackgroundColor);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_RasterizationScale': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				writeF64(mem, outPtr, ctrl.rasterizationScale);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_RasterizationScale': {
				const scale = this.readF64Arg(cpu, readArg, 1, 1);
				if (!Number.isFinite(scale) || scale <= 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				ctrl.rasterizationScale = scale;
				this.fireEvent(mem, ctrl.events, 'RasterizationScaleChanged', ctrl.addr, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'get_ShouldDetectMonitorScaleChanges': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, ctrl.shouldDetectMonitorScaleChanges ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_ShouldDetectMonitorScaleChanges': {
				ctrl.shouldDetectMonitorScaleChanges = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_BoundsMode': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, ctrl.boundsMode >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_BoundsMode': {
				ctrl.boundsMode = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_AllowExternalDrop': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, ctrl.allowExternalDrop ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_AllowExternalDrop': {
				ctrl.allowExternalDrop = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 4. ICoreWebView2 (1-23)
	// =========================================================================

	private dispatchWebView(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const wv = this.webviews.get(self);
		if (this.handleIUnknown(method, wv, WEBVIEW_IID_SET, cpu, mem, readArg, returnStdcall)) return true;
		if (!wv) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		// Generic add_* / remove_* event handlers
		if (method.startsWith('add_')) {
			const eventName = method.slice(4);
			const hr = this.addEventHandler(wv.events, eventName, readArg(cpu, 1), readArg(cpu, 2), mem);
			returnStdcall(cpu, hr, 3);
			return true;
		}
		if (method.startsWith('remove_')) {
			const eventName = method.slice(7);
			const hr = this.removeEventHandler(wv.events, eventName, readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}

		switch (method) {
			case 'get_Settings': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const s = this.settings.get(wv.settingsAddr);
				if (s) s.refCount++;
				this.writePtr(mem, outPtr, wv.settingsAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_Source': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, wv.source));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'Navigate': {
				const uriPtr = readArg(cpu, 1);
				if (uriPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const uri = mem.readWString(uriPtr);
				if (isExternalUriScheme(uri)) {
					this.dispatchLaunchingExternalUriScheme(wv.addr, mem, uri, wv.source, false);
					returnStdcall(cpu, S_OK, 2);
					return true;
				}
				if (this.hostAdapter) {
					const nav = this.dispatchNavigationStarting(wv.addr, mem, uri);
					if (!nav.cancelled) {
						this.hostAdapter.navigate(wv.controllerId, uri, wv.virtualHosts);
					}
				} else {
					this.dispatchNavigationEvents(wv.addr, mem, uri);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'NavigateToString': {
				const htmlPtr = readArg(cpu, 1);
				if (htmlPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const html = mem.readWString(htmlPtr);
				if (this.hostAdapter) {
					const nav = this.dispatchNavigationStarting(wv.addr, mem, 'about:blank');
					if (!nav.cancelled) {
						this.hostAdapter.navigateToString(wv.controllerId, html);
					}
				} else {
					this.dispatchNavigationEvents(wv.addr, mem, 'about:blank');
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'NavigateWithWebResourceRequest': {
				const reqPtr = readArg(cpu, 1) >>> 0;
				const req = this.resourceRequests.get(reqPtr);
				if (!req) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				if (isExternalUriScheme(req.uri)) {
					this.dispatchLaunchingExternalUriScheme(wv.addr, mem, req.uri, wv.source, false);
					returnStdcall(cpu, S_OK, 2);
					return true;
				}
				if (this.hostAdapter) {
					const nav = this.dispatchNavigationStarting(wv.addr, mem, req.uri);
					if (!nav.cancelled) {
						this.hostAdapter.navigate(wv.controllerId, req.uri, wv.virtualHosts);
					}
				} else {
					this.dispatchNavigationEvents(wv.addr, mem, req.uri);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'AddScriptToExecuteOnDocumentCreated': {
				const jsPtr = readArg(cpu, 1);
				const handlerPtr = readArg(cpu, 2);
				if (jsPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const script = mem.readWString(jsPtr);
				const id = String(this.nextScriptId++);
				wv.documentScripts.set(id, script);
				this.hostAdapter?.addDocumentCreatedScript(wv.controllerId, id, script);
				if (handlerPtr !== 0) {
					const idPtr = allocCoTaskWString(mem, id);
					this.invokeComCallback(mem, handlerPtr, [S_OK, idPtr]);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'RemoveScriptToExecuteOnDocumentCreated': {
				const idPtr = readArg(cpu, 1);
				if (idPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const id = mem.readWString(idPtr);
				wv.documentScripts.delete(id);
				this.hostAdapter?.removeDocumentCreatedScript(wv.controllerId, id);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'ExecuteScript': {
				const jsPtr = readArg(cpu, 1);
				const handlerPtr = readArg(cpu, 2);
				if (jsPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const script = mem.readWString(jsPtr);
				if (this.hostAdapter?.executeScriptAsync) {
					const asyncExec = this.hostAdapter.executeScriptAsync(wv.controllerId, script);
					void asyncExec.then(
						(resultJson) => {
							wv.executedScripts.push({ script, resultJson });
							if (handlerPtr !== 0) {
								const resPtr = allocCoTaskWString(mem, resultJson);
								this.invokeComCallback(mem, handlerPtr, [S_OK, resPtr]);
							}
						},
						() => {
							wv.executedScripts.push({ script, resultJson: 'null' });
							if (handlerPtr !== 0) {
								const resPtr = allocCoTaskWString(mem, 'null');
								this.invokeComCallback(mem, handlerPtr, [S_OK, resPtr]);
							}
						},
					);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				const resultJson = this.hostAdapter ? this.hostAdapter.executeScript(wv.controllerId, script) : 'null';
				wv.executedScripts.push({ script, resultJson });
				if (handlerPtr !== 0) {
					const resPtr = allocCoTaskWString(mem, resultJson);
					this.invokeComCallback(mem, handlerPtr, [S_OK, resPtr]);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ExecuteScriptWithResult': {
				const jsPtr = readArg(cpu, 1);
				const handlerPtr = readArg(cpu, 2);
				if (jsPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const script = mem.readWString(jsPtr);
				const finishWithResult = (resultJson: string, succeeded: boolean): void => {
					wv.executedScripts.push({ script, resultJson });
					if (handlerPtr !== 0) {
						let strVal: string | null = null;
						try {
							const parsed = JSON.parse(resultJson);
							if (typeof parsed === 'string') strVal = parsed;
						} catch {
							// non-string JSON
						}
						const resObjAddr = this.allocComObject(
							mem,
							'ICoreWebView2ExecuteScriptResult',
							EXECUTE_SCRIPT_RESULT_METHODS,
						);
						this.executeScriptResults.set(resObjAddr, {
							addr: resObjAddr,
							refCount: 1,
							succeeded,
							resultAsJson: resultJson,
							resultAsString: strVal,
						});
						this.invokeComCallback(mem, handlerPtr, [S_OK, resObjAddr]);
					}
				};
				if (this.hostAdapter?.executeScriptAsync) {
					void this.hostAdapter.executeScriptAsync(wv.controllerId, script).then(
						(resultJson) => finishWithResult(resultJson, true),
						() => finishWithResult('null', false),
					);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				const resultJson = this.hostAdapter ? this.hostAdapter.executeScript(wv.controllerId, script) : 'null';
				finishWithResult(resultJson, true);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'CapturePreview': {
				const _format = readArg(cpu, 1);
				const _streamPtr = readArg(cpu, 2);
				const handlerPtr = readArg(cpu, 3);
				if (handlerPtr !== 0) {
					this.invokeComCallback(mem, handlerPtr, [S_OK]);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'Reload': {
				this.hostAdapter?.reload(wv.controllerId);
				this.dispatchNavigationEvents(wv.addr, mem, wv.source);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'PostWebMessageAsJson': {
				const jsonPtr = readArg(cpu, 1);
				if (jsonPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const message = mem.readWString(jsonPtr);
				wv.postedWebMessages.push({ message, isJson: true });
				this.hostAdapter?.postWebMessage(wv.controllerId, message, true);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PostWebMessageAsString': {
				const strPtr = readArg(cpu, 1);
				if (strPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const message = mem.readWString(strPtr);
				wv.postedWebMessages.push({ message, isJson: false });
				this.hostAdapter?.postWebMessage(wv.controllerId, message, false);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PostWebMessageAsJsonWithAdditionalObjects': {
				const jsonPtr = readArg(cpu, 1);
				const _additionalObjectsPtr = readArg(cpu, 2);
				if (jsonPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const message = mem.readWString(jsonPtr);
				wv.postedWebMessages.push({ message, isJson: true });
				this.hostAdapter?.postWebMessage(wv.controllerId, message, true);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'CallDevToolsProtocolMethod': {
				const methodPtr = readArg(cpu, 1);
				const paramsPtr = readArg(cpu, 2);
				const handlerPtr = readArg(cpu, 3);
				const methodName = methodPtr !== 0 ? mem.readWString(methodPtr) : '';
				const paramsJson = paramsPtr !== 0 ? mem.readWString(paramsPtr) : '{}';
				wv.devToolsCalls.push({ sessionId: '', methodName, parametersJson: paramsJson });
				if (handlerPtr !== 0) {
					const emptyJson = allocCoTaskWString(mem, '{}');
					this.invokeComCallback(mem, handlerPtr, [S_OK, emptyJson]);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'CallDevToolsProtocolMethodForSession': {
				const sessionPtr = readArg(cpu, 1);
				const methodPtr = readArg(cpu, 2);
				const paramsPtr = readArg(cpu, 3);
				const handlerPtr = readArg(cpu, 4);
				const sessionId = sessionPtr !== 0 ? mem.readWString(sessionPtr) : '';
				const methodName = methodPtr !== 0 ? mem.readWString(methodPtr) : '';
				const paramsJson = paramsPtr !== 0 ? mem.readWString(paramsPtr) : '{}';
				wv.devToolsCalls.push({ sessionId, methodName, parametersJson: paramsJson });
				if (handlerPtr !== 0) {
					const emptyJson = allocCoTaskWString(mem, '{}');
					this.invokeComCallback(mem, handlerPtr, [S_OK, emptyJson]);
				}
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'get_BrowserProcessId': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.browserProcessId >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_CanGoBack': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.historyIndex > 0 ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_CanGoForward': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.historyIndex + 1 < wv.history.length ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GoBack': {
				if (wv.historyIndex > 0) {
					wv.historyIndex--;
					wv.source = wv.history[wv.historyIndex];
					this.hostAdapter?.goBack?.(wv.controllerId);
				}
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'GoForward': {
				if (wv.historyIndex + 1 < wv.history.length) {
					wv.historyIndex++;
					wv.source = wv.history[wv.historyIndex];
					this.hostAdapter?.goForward?.(wv.controllerId);
				}
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'GetDevToolsProtocolEventReceiver': {
				const eventNamePtr = readArg(cpu, 1);
				const outPtr = readArg(cpu, 2);
				if (eventNamePtr === 0 || outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				const eventName = mem.readWString(eventNamePtr);
				let receiverAddr = wv.devToolsReceivers.get(eventName);
				if (receiverAddr === undefined) {
					receiverAddr = this.allocComObject(
						mem,
						'ICoreWebView2DevToolsProtocolEventReceiver',
						DEVTOOLS_RECEIVER_METHODS,
					);
					this.devToolsReceivers.set(receiverAddr, {
						addr: receiverAddr,
						refCount: 1,
						webviewAddr: wv.addr,
						eventName,
						handlers: new Map(),
					});
					wv.devToolsReceivers.set(eventName, receiverAddr);
				} else {
					const existing = this.devToolsReceivers.get(receiverAddr);
					if (existing) existing.refCount++;
				}
				this.writePtr(mem, outPtr, receiverAddr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'Stop': {
				this.hostAdapter?.stop(wv.controllerId);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'get_DocumentTitle': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, wv.documentTitle));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'AddHostObjectToScript': {
				const namePtr = readArg(cpu, 1);
				const variantPtr = readArg(cpu, 2);
				if (namePtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				wv.hostObjects.set(mem.readWString(namePtr), variantPtr >>> 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'RemoveHostObjectFromScript': {
				const namePtr = readArg(cpu, 1);
				if (namePtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				wv.hostObjects.delete(mem.readWString(namePtr));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'OpenDevToolsWindow':
			case 'OpenTaskManagerWindow':
			case 'OpenDefaultDownloadDialog':
			case 'CloseDefaultDownloadDialog':
			case 'Resume': {
				if (method === 'OpenDefaultDownloadDialog') wv.isDefaultDownloadDialogOpen = true;
				if (method === 'CloseDefaultDownloadDialog') wv.isDefaultDownloadDialogOpen = false;
				if (method === 'Resume') wv.isSuspended = false;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'get_ContainsFullScreenElement': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.containsFullScreenElement ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'AddWebResourceRequestedFilter': {
				const uriPtr = readArg(cpu, 1);
				const resourceContext = readArg(cpu, 2) | 0;
				const uriPattern = uriPtr !== 0 ? mem.readWString(uriPtr) : '*';
				wv.resourceFilters.push({
					uriPattern,
					resourceContext,
					requestSourceKinds: COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
				});
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'RemoveWebResourceRequestedFilter': {
				const uriPtr = readArg(cpu, 1);
				const resourceContext = readArg(cpu, 2) | 0;
				const uriPattern = uriPtr !== 0 ? mem.readWString(uriPtr) : '*';
				const idx = wv.resourceFilters.findIndex(
					(f) => f.uriPattern === uriPattern && f.resourceContext === resourceContext,
				);
				if (idx >= 0) wv.resourceFilters.splice(idx, 1);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'AddWebResourceRequestedFilterWithRequestSourceKinds': {
				const uriPtr = readArg(cpu, 1);
				const resourceContext = readArg(cpu, 2) | 0;
				const requestSourceKinds = readArg(cpu, 3) >>> 0;
				const uriPattern = uriPtr !== 0 ? mem.readWString(uriPtr) : '*';
				wv.resourceFilters.push({
					uriPattern,
					resourceContext,
					requestSourceKinds,
				});
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'RemoveWebResourceRequestedFilterWithRequestSourceKinds': {
				const uriPtr = readArg(cpu, 1);
				const resourceContext = readArg(cpu, 2) | 0;
				const requestSourceKinds = readArg(cpu, 3) >>> 0;
				const uriPattern = uriPtr !== 0 ? mem.readWString(uriPtr) : '*';
				const idx = wv.resourceFilters.findIndex(
					(f) =>
						f.uriPattern === uriPattern &&
						f.resourceContext === resourceContext &&
						f.requestSourceKinds === requestSourceKinds,
				);
				if (idx >= 0) wv.resourceFilters.splice(idx, 1);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'get_CookieManager': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const cm = this.cookieManagers.get(wv.cookieManagerAddr);
				if (cm) cm.refCount++;
				this.writePtr(mem, outPtr, wv.cookieManagerAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_Environment': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const env = this.environments.get(wv.envAddr);
				if (env) env.refCount++;
				this.writePtr(mem, outPtr, wv.envAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'TrySuspend': {
				const handlerPtr = readArg(cpu, 1);
				wv.isSuspended = true;
				if (handlerPtr !== 0) {
					this.invokeComCallback(mem, handlerPtr, [S_OK, 1]);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsSuspended': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.isSuspended ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'SetVirtualHostNameToFolderMapping': {
				const hostPtr = readArg(cpu, 1);
				const folderPtr = readArg(cpu, 2);
				const accessKind = readArg(cpu, 3) | 0;
				if (hostPtr === 0 || folderPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 4);
					return true;
				}
				const hostName = mem.readWString(hostPtr).toLowerCase();
				const folderPath = mem.readWString(folderPtr);
				wv.virtualHosts.set(hostName, { hostName, folderPath, accessKind });
				this.hostAdapter?.setVirtualHostMapping?.(wv.controllerId, hostName, folderPath, accessKind);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ClearVirtualHostNameToFolderMapping': {
				const hostPtr = readArg(cpu, 1);
				if (hostPtr === 0) {
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				const hostName = mem.readWString(hostPtr).toLowerCase();
				wv.virtualHosts.delete(hostName);
				this.hostAdapter?.clearVirtualHostMapping?.(wv.controllerId, hostName);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_Profile': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const prof = this.profiles.get(wv.profileAddr);
				if (prof) prof.refCount++;
				this.writePtr(mem, outPtr, wv.profileAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsMuted': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.isMuted ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_IsMuted': {
				wv.isMuted = readArg(cpu, 1) !== 0;
				this.fireEvent(mem, wv.events, 'IsMutedChanged', wv.addr, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsDocumentPlayingAudio': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.isDocumentPlayingAudio ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsDefaultDownloadDialogOpen': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.isDefaultDownloadDialogOpen ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_DefaultDownloadDialogCornerAlignment': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.defaultDownloadDialogCornerAlignment >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_DefaultDownloadDialogCornerAlignment': {
				wv.defaultDownloadDialogCornerAlignment = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_DefaultDownloadDialogMargin': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.defaultDownloadDialogMarginX);
				mem.writeU32(outPtr + 4, wv.defaultDownloadDialogMarginY);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_DefaultDownloadDialogMargin': {
				wv.defaultDownloadDialogMarginX = readArg(cpu, 1) | 0;
				wv.defaultDownloadDialogMarginY = readArg(cpu, 2) | 0;
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'get_StatusBarText': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, wv.statusBarText));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_FaviconUri': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, wv.faviconUri));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetFavicon': {
				const _format = readArg(cpu, 1);
				const handlerPtr = readArg(cpu, 2);
				if (handlerPtr !== 0) {
					this.invokeComCallback(mem, handlerPtr, [S_OK, 0]);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ClearServerCertificateErrorActions': {
				const handlerPtr = readArg(cpu, 1);
				if (handlerPtr !== 0) {
					this.invokeComCallback(mem, handlerPtr, [S_OK]);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_MemoryUsageTargetLevel': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.memoryUsageTargetLevel >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_MemoryUsageTargetLevel': {
				wv.memoryUsageTargetLevel = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_FrameId': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, wv.frameId >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PrintToPdf': {
				const handlerPtr = readArg(cpu, 3);
				if (handlerPtr !== 0) {
					this.invokeComCallback(mem, handlerPtr, [S_OK, 1]);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'Print':
			case 'PrintToPdfStream': {
				const handlerPtr = readArg(cpu, 2);
				if (handlerPtr !== 0) {
					this.invokeComCallback(mem, handlerPtr, [S_OK, 0]);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ShowPrintUI': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'PostSharedBufferToScript': {
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 5. ICoreWebView2Settings (1-9)
	// =========================================================================

	private dispatchSettings(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const s = this.settings.get(self);
		if (this.handleIUnknown(method, s, SETTINGS_IID_SET, cpu, mem, readArg, returnStdcall)) return true;
		if (!s) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		const boolProps: Record<string, keyof WebView2SettingsState> = {
			IsScriptEnabled: 'isScriptEnabled',
			IsWebMessageEnabled: 'isWebMessageEnabled',
			AreDefaultScriptDialogsEnabled: 'areDefaultScriptDialogsEnabled',
			IsStatusBarEnabled: 'isStatusBarEnabled',
			AreDevToolsEnabled: 'areDevToolsEnabled',
			AreDefaultContextMenusEnabled: 'areDefaultContextMenusEnabled',
			AreHostObjectsAllowed: 'areHostObjectsAllowed',
			IsZoomControlEnabled: 'isZoomControlEnabled',
			IsBuiltInErrorPageEnabled: 'isBuiltInErrorPageEnabled',
			AreBrowserAcceleratorKeysEnabled: 'areBrowserAcceleratorKeysEnabled',
			IsPasswordAutosaveEnabled: 'isPasswordAutosaveEnabled',
			IsGeneralAutofillEnabled: 'isGeneralAutofillEnabled',
			IsPinchZoomEnabled: 'isPinchZoomEnabled',
			IsSwipeNavigationEnabled: 'isSwipeNavigationEnabled',
			IsReputationCheckingRequired: 'isReputationCheckingRequired',
			IsNonClientRegionSupportEnabled: 'isNonClientRegionSupportEnabled',
		};

		if (method.startsWith('get_')) {
			const prop = method.slice(4);
			const outPtr = readArg(cpu, 1);
			if (outPtr === 0) {
				returnStdcall(cpu, E_POINTER, 2);
				return true;
			}
			if (prop === 'UserAgent') {
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, s.userAgent));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			if (prop === 'HiddenPdfToolbarItems') {
				mem.writeU32(outPtr, s.hiddenPdfToolbarItems >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			const key = boolProps[prop];
			if (key) {
				mem.writeU32(outPtr, s[key] ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
		}

		if (method.startsWith('put_')) {
			const prop = method.slice(4);
			const val = readArg(cpu, 1);
			if (prop === 'UserAgent') {
				s.userAgent = val !== 0 ? mem.readWString(val) : '';
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			if (prop === 'HiddenPdfToolbarItems') {
				s.hiddenPdfToolbarItems = val >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			const key = boolProps[prop];
			if (key) {
				(s as unknown as Record<string, unknown>)[key] = val !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
		}

		return false;
	}

	// =========================================================================
	// 6. ICoreWebView2Profile (1-8)
	// =========================================================================

	private dispatchProfile(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const p = this.profiles.get(self);
		if (this.handleIUnknown(method, p, PROFILE_IID_SET, cpu, mem, readArg, returnStdcall)) return true;
		if (!p) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_ProfileName': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, p.profileName));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsInPrivateModeEnabled': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, p.isInPrivateModeEnabled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_DefaultDownloadFolderPath': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, p.defaultDownloadFolderPath));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_DefaultDownloadFolderPath': {
				const ptr = readArg(cpu, 1);
				p.defaultDownloadFolderPath = ptr !== 0 ? mem.readWString(ptr) : '';
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_PreferredColorScheme': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, p.preferredColorScheme >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_PreferredColorScheme': {
				p.preferredColorScheme = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'ClearBrowsingData': {
				const handlerPtr = readArg(cpu, 2);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK]);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ClearBrowsingDataInTimeRange': {
				// (this, dataKinds, startLo, startHi, endLo, endHi, handler)
				const handlerPtr = readArg(cpu, 6);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK]);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'ClearBrowsingDataAll': {
				const handlerPtr = readArg(cpu, 1);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK]);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_PreferredTrackingPreventionLevel': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, p.preferredTrackingPreventionLevel >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_PreferredTrackingPreventionLevel': {
				p.preferredTrackingPreventionLevel = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'SetPermissionState': {
				const handlerPtr = readArg(cpu, 4);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK]);
				returnStdcall(cpu, S_OK, 5);
				return true;
			}
			case 'GetNonDefaultPermissionSettings': {
				const handlerPtr = readArg(cpu, 1);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK, 0]);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_CookieManager': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				const cm = this.cookieManagers.get(p.cookieManagerAddr);
				if (cm) cm.refCount++;
				this.writePtr(mem, outPtr, p.cookieManagerAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsPasswordAutosaveEnabled': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, p.isPasswordAutosaveEnabled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_IsPasswordAutosaveEnabled': {
				p.isPasswordAutosaveEnabled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_IsGeneralAutofillEnabled': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, p.isGeneralAutofillEnabled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_IsGeneralAutofillEnabled': {
				p.isGeneralAutofillEnabled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'AddBrowserExtension': {
				const handlerPtr = readArg(cpu, 2);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK, 0]);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'GetBrowserExtensions': {
				const handlerPtr = readArg(cpu, 1);
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK, 0]);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'Delete': {
				this.fireEvent(mem, p.events, 'Deleted', p.addr, 0);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'add_Deleted': {
				const hr = this.addEventHandler(p.events, 'Deleted', readArg(cpu, 1), readArg(cpu, 2), mem);
				returnStdcall(cpu, hr, 3);
				return true;
			}
			case 'remove_Deleted': {
				const hr = this.removeEventHandler(p.events, 'Deleted', readArg(cpu, 1), readArg(cpu, 2));
				returnStdcall(cpu, hr, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 7. CookieManager & Cookie
	// =========================================================================

	private dispatchCookieManager(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const cm = this.cookieManagers.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2CookieManager]);
		if (this.handleIUnknown(method, cm, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!cm) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'CreateCookie': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				const value = readArg(cpu, 2) !== 0 ? mem.readWString(readArg(cpu, 2)) : '';
				const domain = readArg(cpu, 3) !== 0 ? mem.readWString(readArg(cpu, 3)) : '';
				const path = readArg(cpu, 4) !== 0 ? mem.readWString(readArg(cpu, 4)) : '/';
				const outPtr = readArg(cpu, 5);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 6);
					return true;
				}
				const addr = this.allocComObject(mem, 'ICoreWebView2Cookie', COOKIE_METHODS);
				this.cookies.set(addr, {
					addr,
					refCount: 1,
					name,
					value,
					domain,
					path,
					expires: -1,
					isHttpOnly: false,
					sameSite: 1,
					isSecure: false,
					isSession: true,
				});
				this.writePtr(mem, outPtr, addr);
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'CopyCookie': {
				const src = this.cookies.get(readArg(cpu, 1) >>> 0);
				const outPtr = readArg(cpu, 2);
				if (!src || outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				const addr = this.allocComObject(mem, 'ICoreWebView2Cookie', COOKIE_METHODS);
				this.cookies.set(addr, { ...src, addr, refCount: 1 });
				this.writePtr(mem, outPtr, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'GetCookies': {
				const uriPtr = readArg(cpu, 1);
				const handlerPtr = readArg(cpu, 2);
				const uri = uriPtr !== 0 ? mem.readWString(uriPtr) : '';
				let host = '';
				if (uri) {
					try {
						host = new URL(uri).hostname.toLowerCase();
					} catch {
						host = '';
					}
				}
				const matched: number[] = [];
				for (const c of cm.cookies.values()) {
					const cd = c.domain.replace(/^\./, '').toLowerCase();
					if (!host || !cd || host === cd || host.endsWith(`.${cd}`)) {
						matched.push(c.addr);
					}
				}
				const listAddr = this.allocComObject(mem, 'ICoreWebView2CookieList', COOKIE_LIST_METHODS);
				this.cookieLists.set(listAddr, { addr: listAddr, refCount: 1, cookieAddrs: matched });
				if (handlerPtr !== 0) this.invokeComCallback(mem, handlerPtr, [S_OK, listAddr]);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'AddOrUpdateCookie': {
				const c = this.cookies.get(readArg(cpu, 1) >>> 0);
				if (c) {
					cm.cookies.set(`${c.domain}|${c.path}|${c.name}`, c);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'DeleteCookie': {
				const c = this.cookies.get(readArg(cpu, 1) >>> 0);
				if (c) {
					cm.cookies.delete(`${c.domain}|${c.path}|${c.name}`);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'DeleteCookies': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				for (const [k, v] of cm.cookies.entries()) {
					if (v.name === name) cm.cookies.delete(k);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'DeleteCookiesWithDomainAndPath': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				const domain = readArg(cpu, 2) !== 0 ? mem.readWString(readArg(cpu, 2)) : '';
				const path = readArg(cpu, 3) !== 0 ? mem.readWString(readArg(cpu, 3)) : '';
				cm.cookies.delete(`${domain}|${path}|${name}`);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'DeleteAllCookies': {
				cm.cookies.clear();
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchCookieList(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const list = this.cookieLists.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2CookieList]);
		if (this.handleIUnknown(method, list, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!list) {
			returnStdcall(cpu, E_POINTER, 2);
			return true;
		}
		switch (method) {
			case 'get_Count': {
				const outPtr = readArg(cpu, 1);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 2);
					return true;
				}
				mem.writeU32(outPtr, list.cookieAddrs.length >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetValueAtIndex': {
				const idx = readArg(cpu, 1) >>> 0;
				const outPtr = readArg(cpu, 2);
				if (outPtr === 0) {
					returnStdcall(cpu, E_POINTER, 3);
					return true;
				}
				if (idx >= list.cookieAddrs.length) {
					this.writePtr(mem, outPtr, 0);
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				const cookieAddr = list.cookieAddrs[idx];
				const c = this.cookies.get(cookieAddr);
				if (c) c.refCount++;
				this.writePtr(mem, outPtr, cookieAddr >>> 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchCookie(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const c = this.cookies.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2Cookie]);
		if (this.handleIUnknown(method, c, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!c) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Name':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, c.name));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Value':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, c.value));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Value':
				c.value = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Domain':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, c.domain));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Path':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, c.path));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Expires':
				writeF64(mem, readArg(cpu, 1), c.expires);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Expires':
				c.expires = bitsToF64(readArg(cpu, 1), readArg(cpu, 2));
				c.isSession = c.expires < 0;
				returnStdcall(cpu, S_OK, 3);
				return true;
			case 'get_IsHttpOnly':
				mem.writeU32(readArg(cpu, 1), c.isHttpOnly ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_IsHttpOnly':
				c.isHttpOnly = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_SameSite':
				mem.writeU32(readArg(cpu, 1), c.sameSite >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_SameSite':
				c.sameSite = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsSecure':
				mem.writeU32(readArg(cpu, 1), c.isSecure ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_IsSecure':
				c.isSecure = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsSession':
				mem.writeU32(readArg(cpu, 1), c.isSession ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	// =========================================================================
	// 8. HTTP Headers, WebResourceRequest, WebResourceResponse
	// =========================================================================

	private dispatchHttpRequestHeaders(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const h = this.requestHeaders.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2HttpRequestHeaders]);
		if (this.handleIUnknown(method, h, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!h) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'GetHeader': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				const outPtr = readArg(cpu, 2);
				const vals = h.headers.get(name);
				if (!vals || vals.length === 0) {
					if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
					returnStdcall(cpu, HRESULT_ERROR_FILE_NOT_FOUND, 3);
					return true;
				}
				if (outPtr !== 0) this.writePtr(mem, outPtr, allocCoTaskWString(mem, vals[0]));
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'Contains': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				const outPtr = readArg(cpu, 2);
				if (outPtr !== 0) mem.writeU32(outPtr, h.headers.has(name) ? 1 : 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'SetHeader': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				const value = readArg(cpu, 2) !== 0 ? mem.readWString(readArg(cpu, 2)) : '';
				h.headers.set(name, [value]);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'RemoveHeader': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				h.headers.delete(name);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetHeaders': {
				const outPtr = readArg(cpu, 2);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 3);
				return true;
			}
			case 'GetIterator': {
				const outPtr = readArg(cpu, 1);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchHttpResponseHeaders(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const h = this.responseHeaders.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2HttpResponseHeaders]);
		if (this.handleIUnknown(method, h, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!h) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'AppendHeader': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				const value = readArg(cpu, 2) !== 0 ? mem.readWString(readArg(cpu, 2)) : '';
				const existing = h.headers.get(name);
				if (existing) existing.push(value);
				else h.headers.set(name, [value]);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'Contains': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				const outPtr = readArg(cpu, 2);
				if (outPtr !== 0) mem.writeU32(outPtr, h.headers.has(name) ? 1 : 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'GetHeader': {
				const name = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)).toLowerCase() : '';
				const outPtr = readArg(cpu, 2);
				const vals = h.headers.get(name);
				if (!vals || vals.length === 0) {
					if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
					returnStdcall(cpu, HRESULT_ERROR_FILE_NOT_FOUND, 3);
					return true;
				}
				if (outPtr !== 0) this.writePtr(mem, outPtr, allocCoTaskWString(mem, vals[0]));
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'GetHeaders': {
				const outPtr = readArg(cpu, 2);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 3);
				return true;
			}
			case 'GetIterator': {
				const outPtr = readArg(cpu, 1);
				if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
				returnStdcall(cpu, E_NOTIMPL, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchWebResourceRequestCom(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const req = this.resourceRequests.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2WebResourceRequest]);
		if (this.handleIUnknown(method, req, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!req) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Uri':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, req.uri));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Uri':
				req.uri = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Method':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, req.method));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Method':
				req.method = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : 'GET';
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Content':
				mem.writeU32(readArg(cpu, 1), req.contentStreamPtr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Content':
				req.contentStreamPtr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Headers': {
				const h = this.requestHeaders.get(req.headersAddr);
				if (h) h.refCount++;
				mem.writeU32(readArg(cpu, 1), req.headersAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchWebResourceResponseCom(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const resp = this.resourceResponses.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2WebResourceResponse]);
		if (this.handleIUnknown(method, resp, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!resp) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Content':
				mem.writeU32(readArg(cpu, 1), resp.contentStreamPtr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Content':
				resp.contentStreamPtr = readArg(cpu, 1) >>> 0;
				resp.body = this.readStreamPayload(resp.contentStreamPtr, mem);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Headers': {
				const h = this.responseHeaders.get(resp.headersAddr);
				if (h) h.refCount++;
				mem.writeU32(readArg(cpu, 1), resp.headersAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_StatusCode':
				mem.writeU32(readArg(cpu, 1), resp.statusCode);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_StatusCode':
				resp.statusCode = readArg(cpu, 1) | 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_ReasonPhrase':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, resp.reasonPhrase));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_ReasonPhrase':
				resp.reasonPhrase = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	// =========================================================================
	// 9. EventArgs, Deferral, DevToolsReceiver, Options, SharedBuffer
	// =========================================================================

	private dispatchWebResourceRequestedArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.resourceRequestedArgs.get(self);
		const iidSet = new Set([
			IID_IUNKNOWN,
			WEBVIEW2_IIDS.ICoreWebView2WebResourceRequestedEventArgs,
			WEBVIEW2_IIDS.ICoreWebView2WebResourceRequestedEventArgs2,
		]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Request': {
				const req = this.resourceRequests.get(args.requestAddr);
				if (req) req.refCount++;
				mem.writeU32(readArg(cpu, 1), args.requestAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_Response': {
				const resp = this.resourceResponses.get(args.responseAddr);
				if (resp) resp.refCount++;
				mem.writeU32(readArg(cpu, 1), args.responseAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'put_Response': {
				args.responseAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetDeferral': {
				const def = this.createDeferralObject(mem);
				args.deferred = true;
				mem.writeU32(readArg(cpu, 1), def.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_ResourceContext':
				mem.writeU32(readArg(cpu, 1), args.resourceContext >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_RequestedSourceKind':
				mem.writeU32(readArg(cpu, 1), args.requestedSourceKind >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchWebMessageArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.webMessageArgs.get(self);
		const iidSet = new Set([
			IID_IUNKNOWN,
			WEBVIEW2_IIDS.ICoreWebView2WebMessageReceivedEventArgs,
			WEBVIEW2_IIDS.ICoreWebView2WebMessageReceivedEventArgs2,
		]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Source':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.source));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_WebMessageAsJson':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.webMessageAsJson));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'TryGetWebMessageAsString': {
				const outPtr = readArg(cpu, 1);
				if (args.webMessageAsString === null) {
					if (outPtr !== 0) this.writePtr(mem, outPtr, 0);
					returnStdcall(cpu, E_INVALIDARG, 2);
					return true;
				}
				this.writePtr(mem, outPtr, allocCoTaskWString(mem, args.webMessageAsString));
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_AdditionalObjects':
				mem.writeU32(readArg(cpu, 1), 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchNavigationStartingArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.navStartingArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2NavigationStartingEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Uri':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.uri));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsUserInitiated':
				mem.writeU32(readArg(cpu, 1), args.isUserInitiated ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsRedirected':
				mem.writeU32(readArg(cpu, 1), args.isRedirected ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_RequestHeaders':
				mem.writeU32(readArg(cpu, 1), args.requestHeadersAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Cancel':
				mem.writeU32(readArg(cpu, 1), args.cancel ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Cancel':
				args.cancel = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_NavigationId':
				mem.writeU64(readArg(cpu, 1), args.navigationId);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchNavigationCompletedArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.navCompletedArgs.get(self);
		const iidSet = new Set([
			IID_IUNKNOWN,
			WEBVIEW2_IIDS.ICoreWebView2NavigationCompletedEventArgs,
			WEBVIEW2_IIDS.ICoreWebView2NavigationCompletedEventArgs2,
		]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_IsSuccess':
				mem.writeU32(readArg(cpu, 1), args.isSuccess ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_WebErrorStatus':
				mem.writeU32(readArg(cpu, 1), args.webErrorStatus >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_NavigationId':
				mem.writeU64(readArg(cpu, 1), args.navigationId);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_HttpStatusCode':
				mem.writeU32(readArg(cpu, 1), args.httpStatusCode);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchNewWindowArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.newWindowArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2NewWindowRequestedEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Uri':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.uri));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_NewWindow':
				args.newWindowAddr = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_NewWindow':
				mem.writeU32(readArg(cpu, 1), args.newWindowAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Handled':
				args.handled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Handled':
				mem.writeU32(readArg(cpu, 1), args.handled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsUserInitiated':
				mem.writeU32(readArg(cpu, 1), args.isUserInitiated ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'GetDeferral': {
				const def = this.createDeferralObject(mem);
				mem.writeU32(readArg(cpu, 1), def.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_WindowFeatures':
				mem.writeU32(readArg(cpu, 1), 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchDeferral(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const def = this.deferrals.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2Deferral]);
		if (this.handleIUnknown(method, def, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!def) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}
		if (method === 'Complete') {
			def.completed = true;
			def.onComplete?.();
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}

	private dispatchDevToolsReceiver(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const r = this.devToolsReceivers.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2DevToolsProtocolEventReceiver]);
		if (this.handleIUnknown(method, r, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!r) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		if (method === 'add_DevToolsProtocolEventReceived') {
			const handlerPtr = readArg(cpu, 1) >>> 0;
			const tokenOut = readArg(cpu, 2);
			if (handlerPtr === 0) {
				returnStdcall(cpu, E_POINTER, 3);
				return true;
			}
			const token = this.nextToken++;
			r.handlers.set(token, handlerPtr);
			if (tokenOut !== 0) mem.writeU64(tokenOut, token);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		if (method === 'remove_DevToolsProtocolEventReceived') {
			const token = BigInt(readArg(cpu, 1) >>> 0) | (BigInt(readArg(cpu, 2) >>> 0) << 32n);
			r.handlers.delete(token);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		return false;
	}

	private dispatchDevToolsEventArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.devToolsEventArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2DevToolsProtocolEventReceivedEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		if (method === 'get_ParameterObjectAsJson') {
			mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.parameterObjectAsJson));
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		if (method === 'get_SessionId') {
			mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.sessionId));
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		return false;
	}

	private dispatchControllerOptions(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const opt = this.controllerOptions.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2ControllerOptions]);
		if (this.handleIUnknown(method, opt, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!opt) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_ProfileName':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, opt.profileName));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_ProfileName':
				opt.profileName = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : 'Default';
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsInPrivateModeEnabled':
				mem.writeU32(readArg(cpu, 1), opt.isInPrivateModeEnabled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_IsInPrivateModeEnabled':
				opt.isInPrivateModeEnabled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchSharedBuffer(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const sb = this.sharedBuffers.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2SharedBuffer]);
		if (this.handleIUnknown(method, sb, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!sb) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Size':
				mem.writeU64(readArg(cpu, 1), BigInt(sb.size));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Buffer':
				mem.writeU32(readArg(cpu, 1), sb.closed ? 0 : sb.bufferAddr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'OpenStream':
				mem.writeU32(readArg(cpu, 1), sb.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_FileMappingHandle':
				mem.writeU32(readArg(cpu, 1), sb.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'Close':
				sb.closed = true;
				returnStdcall(cpu, S_OK, 1);
				return true;
			default:
				return false;
		}
	}

	private dispatchContextMenuItem(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const item = this.contextMenuItems.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2ContextMenuItem]);
		if (this.handleIUnknown(method, item, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!item) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Name':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, item.name));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Label':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, item.label));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_CommandId':
				mem.writeU32(readArg(cpu, 1), item.commandId);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_ShortcutKeyDescription':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, item.shortcutKeyDescription));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Icon':
				mem.writeU32(readArg(cpu, 1), item.iconStreamPtr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Kind':
				mem.writeU32(readArg(cpu, 1), item.kind);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_IsEnabled':
				item.isEnabled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsEnabled':
				mem.writeU32(readArg(cpu, 1), item.isEnabled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_IsChecked':
				item.isChecked = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsChecked':
				mem.writeU32(readArg(cpu, 1), item.isChecked ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Children':
				mem.writeU32(readArg(cpu, 1), 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'add_CustomItemSelected':
			case 'remove_CustomItemSelected':
				returnStdcall(cpu, S_OK, 3);
				return true;
			default:
				return false;
		}
	}

	private dispatchExecuteScriptResult(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const res = this.executeScriptResults.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2ExecuteScriptResult]);
		if (this.handleIUnknown(method, res, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!res) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Succeeded':
				mem.writeU32(readArg(cpu, 1), res.succeeded ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_ResultAsJson':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, res.resultAsJson));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'TryGetResultAsString': {
				const strOut = readArg(cpu, 1);
				const valOut = readArg(cpu, 2);
				if (res.resultAsString === null) {
					if (strOut !== 0) this.writePtr(mem, strOut, 0);
					if (valOut !== 0) mem.writeU32(valOut, 0);
					returnStdcall(cpu, S_OK, 3);
					return true;
				}
				if (strOut !== 0) this.writePtr(mem, strOut, allocCoTaskWString(mem, res.resultAsString));
				if (valOut !== 0) mem.writeU32(valOut, 1);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'get_Exception':
				mem.writeU32(readArg(cpu, 1), 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchAcceleratorKeyArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.acceleratorKeyArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2AcceleratorKeyPressedEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_KeyEventKind':
				mem.writeU32(readArg(cpu, 1), args.keyEventKind >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_VirtualKey':
				mem.writeU32(readArg(cpu, 1), args.virtualKey >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_KeyEventLParam':
				mem.writeU32(readArg(cpu, 1), args.lParam);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_PhysicalKeyStatus': {
				const outPtr = readArg(cpu, 1);
				if (outPtr !== 0) {
					for (let i = 0; i < 6; i++) mem.writeU32(outPtr + i * 4, 0);
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'get_Handled':
				mem.writeU32(readArg(cpu, 1), args.handled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Handled':
				args.handled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			default:
				return false;
		}
	}

	private dispatchPermissionArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.permissionArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2PermissionRequestedEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Uri':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.uri));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_PermissionKind':
				mem.writeU32(readArg(cpu, 1), args.permissionKind >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsUserInitiated':
				mem.writeU32(readArg(cpu, 1), args.isUserInitiated ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_State':
				mem.writeU32(readArg(cpu, 1), args.state >>> 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_State':
				args.state = readArg(cpu, 1) >>> 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'GetDeferral': {
				const def = this.createDeferralObject(mem);
				mem.writeU32(readArg(cpu, 1), def.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchDownloadArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.downloadArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2DownloadStartingEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_DownloadOperation':
				mem.writeU32(readArg(cpu, 1), 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Cancel':
				mem.writeU32(readArg(cpu, 1), args.cancel ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Cancel':
				args.cancel = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_ResultFilePath':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.resultFilePath));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_ResultFilePath':
				args.resultFilePath = readArg(cpu, 1) !== 0 ? mem.readWString(readArg(cpu, 1)) : '';
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Handled':
				mem.writeU32(readArg(cpu, 1), args.handled ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Handled':
				args.handled = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'GetDeferral': {
				const def = this.createDeferralObject(mem);
				mem.writeU32(readArg(cpu, 1), def.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	private dispatchLaunchingExternalUriSchemeArgs(
		method: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		const self = readArg(cpu, 0) >>> 0;
		const args = this.launchingExternalUriArgs.get(self);
		const iidSet = new Set([IID_IUNKNOWN, WEBVIEW2_IIDS.ICoreWebView2LaunchingExternalUriSchemeEventArgs]);
		if (this.handleIUnknown(method, args, iidSet, cpu, mem, readArg, returnStdcall)) return true;
		if (!args) {
			returnStdcall(cpu, E_POINTER, 1);
			return true;
		}

		switch (method) {
			case 'get_Uri':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.uri));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_InitiatingOrigin':
				mem.writeU32(readArg(cpu, 1), allocCoTaskWString(mem, args.initiatingOrigin));
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_IsUserInitiated':
				mem.writeU32(readArg(cpu, 1), args.isUserInitiated ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'get_Cancel':
				mem.writeU32(readArg(cpu, 1), args.cancel ? 1 : 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'put_Cancel':
				args.cancel = readArg(cpu, 1) !== 0;
				returnStdcall(cpu, S_OK, 2);
				return true;
			case 'GetDeferral': {
				const def = this.createDeferralObject(mem);
				mem.writeU32(readArg(cpu, 1), def.addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}
}

// ============================================================================
// Stomp / vibeBrowser Native Iframe Host Bridge
// ============================================================================

interface IframeSurfaceRecord {
	controllerId: number;
	hwnd: number;
	iframe: HTMLIFrameElement | null;
	stompFrame?: StompFrameLike | null;
	stompFramePromise?: Promise<StompFrameLike | null> | null;
	bounds: WebView2Rect;
	zoomFactor: number;
	visible: boolean;
	currentUrl: string;
	documentScripts: Map<string, string>;
	virtualHosts: Map<string, VirtualHostMapping>;
	resourceSwaps: Map<string, WebView2ResourceResponseData>;
	messageListener?: (ev: MessageEvent) => void;
}

function buildChromeWebViewBootstrap(
	controllerId: number,
	documentScripts: ReadonlyMap<string, string>,
	swaps: ReadonlyMap<string, WebView2ResourceResponseData>,
): string {
	const swapEntries: Array<{ uri: string; statusCode: number; headers: Record<string, string>; base64: string }> = [];
	for (const [uri, resp] of swaps.entries()) {
		let binary = '';
		for (let i = 0; i < resp.body.length; i++) binary += String.fromCharCode(resp.body[i]);
		const base64 = typeof btoa === 'function' ? btoa(binary) : '';
		swapEntries.push({
			uri,
			statusCode: resp.statusCode,
			headers: resp.headers,
			base64,
		});
	}

	const scriptsSource = [...documentScripts.values()].join('\n;\n');
	return `(function(){
		if (!window.chrome) window.chrome = {};
		const listeners = new Set();
		const controllerId = ${controllerId};
		window.chrome.webview = {
			postMessage: function(data) {
				const isStr = typeof data === 'string';
				const payload = isStr ? data : JSON.stringify(data);
				if (window.parent && window.parent !== window) {
					window.parent.postMessage({ __vibeWv2: true, controllerId: controllerId, isJson: !isStr, message: payload }, '*');
				}
			},
			addEventListener: function(type, fn) {
				if (type === 'message' && typeof fn === 'function') listeners.add(fn);
			},
			removeEventListener: function(type, fn) {
				if (type === 'message') listeners.delete(fn);
			},
			hostObjects: {}
		};
		window.addEventListener('message', function(ev) {
			if (ev.data && ev.data.__vibeWv2Host === true && ev.data.controllerId === controllerId) {
				const data = ev.data.isJson ? JSON.parse(ev.data.message) : ev.data.message;
				const msgEv = { type: 'message', data: data };
				listeners.forEach(function(fn) { try { fn(msgEv); } catch (_e) {} });
			}
		});
		const internalSchemes = { http: 1, https: 1, about: 1, data: 1, blob: 1, javascript: 1, file: 1, ws: 1, wss: 1 };
		if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
			document.addEventListener('click', function(ev) {
				const target = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
				if (!target) return;
				const href = target.getAttribute('href') || '';
				const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(href.trim());
				if (m && !internalSchemes[m[1].toLowerCase()]) {
					ev.preventDefault();
					if (window.parent && window.parent !== window) {
						window.parent.postMessage({
							__vibeWv2ExternalUri: true,
							controllerId: controllerId,
							uri: href.trim(),
							initiatingOrigin: window.location ? window.location.origin : '',
							isUserInitiated: true,
						}, '*');
					}
				}
			}, true);
		}
		const swaps = ${JSON.stringify(swapEntries)};
		if (swaps.length > 0 && typeof window.fetch === 'function') {
			const origFetch = window.fetch.bind(window);
			window.fetch = function(input, init) {
				const url = typeof input === 'string' ? input : (input && input.url) || '';
				const hit = swaps.find(function(s) { return url === s.uri || url.endsWith(s.uri); });
				if (hit) {
					const raw = atob(hit.base64);
					const bytes = new Uint8Array(raw.length);
					for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
					return Promise.resolve(new Response(bytes, { status: hit.statusCode, headers: hit.headers }));
				}
				return origFetch(input, init);
			};
		}
		${scriptsSource}
	})();`;
}

export function createStompWebView2Host(options: StompWebView2HostOptions): WebView2HostAdapter {
	const surfaces = new Map<number, IframeSurfaceRecord>();
	const proxyUrl = options.stompProxyUrl ?? ((url: string) => url);
	let engineCallbacks: WebView2HostCallbacks = {};

	function emitNavigationStarting(controllerId: number, uri: string): boolean {
		const c1 = options.onNavigationStarting?.(controllerId, uri) === true;
		const c2 = engineCallbacks.onNavigationStarting?.(controllerId, uri) === true;
		return c1 || c2;
	}

	function emitNavigationCompleted(
		controllerId: number,
		finalUrl: string,
		isSuccess: boolean,
		statusCode: number,
		webErrorStatus?: number,
	): void {
		options.onNavigationCompleted?.(controllerId, finalUrl, isSuccess, statusCode, webErrorStatus);
		engineCallbacks.onNavigationCompleted?.(controllerId, finalUrl, isSuccess, statusCode, webErrorStatus);
	}

	function emitWebMessageFromPage(controllerId: number, message: string, isJson: boolean): void {
		options.onWebMessageFromPage?.(controllerId, message, isJson);
		engineCallbacks.onWebMessageFromPage?.(controllerId, message, isJson);
	}

	function emitLaunchingExternalUriScheme(
		controllerId: number,
		uri: string,
		initiatingOrigin: string,
		isUserInitiated: boolean,
	): boolean {
		const c1 = options.onLaunchingExternalUriScheme?.(controllerId, uri, initiatingOrigin, isUserInitiated) === true;
		const c2 = engineCallbacks.onLaunchingExternalUriScheme?.(controllerId, uri, initiatingOrigin, isUserInitiated) === true;
		return c1 || c2;
	}

	function emitResourceRequest(
		controllerId: number,
		uri: string,
		method: string,
		headers: Record<string, string>,
	): WebView2ResourceResponseData | null {
		return (
			options.onResourceRequest?.(controllerId, uri, method, headers) ??
			engineCallbacks.onResourceRequest?.(controllerId, uri, method, headers) ??
			null
		);
	}

	function resolveFinalIframeUrl(rec: IframeSurfaceRecord): string {
		if (rec.stompFrame?.url && typeof rec.stompFrame.url === 'string' && rec.stompFrame.url.length > 0) {
			return rec.stompFrame.url;
		}
		try {
			const href = rec.iframe?.contentWindow?.location?.href;
			if (href && typeof href === 'string' && href !== 'about:srcdoc') {
				const customUnwrapped = options.unwrapStompUrl?.(href);
				if (customUnwrapped) return customUnwrapped;
				const stompUnwrapped = unwrapStompServiceUrl(href);
				if (stompUnwrapped) return stompUnwrapped;
				if (href !== 'about:blank' || rec.currentUrl === 'about:blank') {
					return href;
				}
			}
		} catch {
			// Cross-origin frame location is unreadable; fall back to tracked URL
		}
		return rec.currentUrl;
	}

	function applyGeometry(rec: IframeSurfaceRecord): void {
		const iframe = rec.iframe;
		if (!iframe) return;
		const width = Math.max(0, rec.bounds.right - rec.bounds.left);
		const height = Math.max(0, rec.bounds.bottom - rec.bounds.top);
		iframe.style.position = 'absolute';
		iframe.style.left = `${rec.bounds.left}px`;
		iframe.style.top = `${rec.bounds.top}px`;
		iframe.style.width = `${width}px`;
		iframe.style.height = `${height}px`;
		iframe.style.border = '0';
		iframe.style.display = rec.visible ? 'block' : 'none';
		if (rec.zoomFactor !== 1) {
			iframe.style.transformOrigin = '0 0';
			iframe.style.transform = `scale(${rec.zoomFactor})`;
		} else {
			iframe.style.transform = '';
		}
	}

	function injectIntoContentWindow(rec: IframeSurfaceRecord): void {
		const win = rec.iframe?.contentWindow as (Window & { eval?: (s: string) => unknown }) | null | undefined;
		if (!win) return;
		try {
			if (typeof win.eval !== 'function') return;
			const bootstrap = buildChromeWebViewBootstrap(rec.controllerId, rec.documentScripts, rec.resourceSwaps);
			win.eval(bootstrap);
		} catch {
			// Cross-origin or opaque-origin frame throws SecurityError when reading win.eval;
			// srcdoc / Stomp SW handles injection instead.
		}
	}

	function syncHostContainer(rec: IframeSurfaceRecord): void {
		if (!rec.iframe) return;
		const nextContainer = options.getHostContainer(rec.hwnd);
		if (nextContainer && rec.iframe.parentElement !== nextContainer) {
			nextContainer.appendChild(rec.iframe);
		}
	}

	function resolveTargetUrl(url: string, virtualHostMap: ReadonlyMap<string, VirtualHostMapping>): {
		proxiedUrl: string | null;
		srcdocHtml: string | null;
	} {
		try {
			const parsed = new URL(url);
			const mapping = virtualHostMap.get(parsed.hostname.toLowerCase());
			if (mapping && options.resolveVirtualFile) {
				const relPath = parsed.pathname.replace(/^\/+/, '') || 'index.html';
				const file = options.resolveVirtualFile(mapping.folderPath, relPath);
				if (file) {
					const html =
						typeof file.body === 'string'
							? file.body
							: new TextDecoder().decode(file.body);
					return { proxiedUrl: null, srcdocHtml: html };
				}
			}
		} catch {
			// Non-URL input falls back to direct assignment
		}
		if (/^https?:\/\//i.test(url)) {
			return { proxiedUrl: proxyUrl(url), srcdocHtml: null };
		}
		return { proxiedUrl: url, srcdocHtml: null };
	}

	return {
		createSurface(controllerId: number, hwnd: number, bounds: WebView2Rect, visible: boolean): void {
			const container = options.getHostContainer(hwnd);
			let iframe: HTMLIFrameElement | null = null;
			const rec: IframeSurfaceRecord = {
				controllerId,
				hwnd,
				iframe: null,
				bounds: { ...bounds },
				zoomFactor: 1.0,
				visible,
				currentUrl: 'about:blank',
				documentScripts: new Map(),
				virtualHosts: new Map(),
				resourceSwaps: new Map(),
			};

			const doc = container?.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
			if (container && doc) {
				iframe = doc.createElement('iframe');
				iframe.setAttribute('data-webview2-controller', String(controllerId));
				iframe.setAttribute('allow', 'autoplay; fullscreen; pointer-lock; clipboard-read; clipboard-write');
				rec.iframe = iframe;
				applyGeometry(rec);
				iframe.addEventListener('load', () => {
					injectIntoContentWindow(rec);
					const prevUrl = rec.currentUrl;
					const finalUrl = resolveFinalIframeUrl(rec);
					if (isExternalUriScheme(finalUrl)) {
						emitLaunchingExternalUriScheme(controllerId, finalUrl, prevUrl, false);
						return;
					}
					rec.currentUrl = finalUrl;
					emitNavigationCompleted(controllerId, finalUrl, true, 200, 0);
				});
				iframe.addEventListener('error', () => {
					emitNavigationCompleted(
						controllerId,
						rec.currentUrl,
						false,
						0,
						COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
					);
				});
				container.appendChild(iframe);
			}

			if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
				const listener = (ev: MessageEvent) => {
					const d = ev.data as
						| {
								__vibeWv2?: boolean;
								__vibeWv2ExternalUri?: boolean;
								__vibeWv2NavCompleted?: boolean;
								controllerId?: number;
								message?: string;
								isJson?: boolean;
								uri?: string;
								initiatingOrigin?: string;
								isUserInitiated?: boolean;
								isSuccess?: boolean;
								statusCode?: number;
								webErrorStatus?: number;
						  }
						| null
						| undefined;
					if (!d || d.controllerId !== controllerId) return;
					if (d.__vibeWv2 === true && typeof d.message === 'string') {
						emitWebMessageFromPage(controllerId, d.message, d.isJson !== false);
						return;
					}
					if (d.__vibeWv2ExternalUri === true && typeof d.uri === 'string') {
						emitLaunchingExternalUriScheme(
							controllerId,
							d.uri,
							typeof d.initiatingOrigin === 'string' ? d.initiatingOrigin : rec.currentUrl,
							Boolean(d.isUserInitiated),
						);
						return;
					}
					if (d.__vibeWv2NavCompleted === true && typeof d.uri === 'string') {
						if (isExternalUriScheme(d.uri)) {
							emitLaunchingExternalUriScheme(controllerId, d.uri, rec.currentUrl, false);
							return;
						}
						rec.currentUrl = d.uri;
						emitNavigationCompleted(
							controllerId,
							d.uri,
							d.isSuccess !== false,
							typeof d.statusCode === 'number' ? d.statusCode : (d.isSuccess !== false ? 200 : 0),
							typeof d.webErrorStatus === 'number' ? d.webErrorStatus : undefined,
						);
					}
				};
				rec.messageListener = listener;
				window.addEventListener('message', listener);
			}

			surfaces.set(controllerId, rec);
		},

		setCallbacks(callbacks: WebView2HostCallbacks): void {
			engineCallbacks = callbacks;
		},

		updateBounds(controllerId: number, bounds: WebView2Rect, zoomFactor: number): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			syncHostContainer(rec);
			rec.bounds = { ...bounds };
			rec.zoomFactor = zoomFactor;
			applyGeometry(rec);
		},

		setVisible(controllerId: number, visible: boolean): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			syncHostContainer(rec);
			rec.visible = visible;
			applyGeometry(rec);
		},

		setBackgroundColor(controllerId: number, color: WebView2Color): void {
			const rec = surfaces.get(controllerId);
			if (!rec?.iframe) return;
			const alpha = Math.max(0, Math.min(1, color.a / 255));
			rec.iframe.style.backgroundColor = `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
		},

		navigate(controllerId: number, url: string, virtualHostMap: ReadonlyMap<string, VirtualHostMapping>): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			if (isExternalUriScheme(url)) {
				emitLaunchingExternalUriScheme(controllerId, url, rec.currentUrl, false);
				return;
			}
			if (emitNavigationStarting(controllerId, url)) {
				return;
			}
			rec.currentUrl = url;
			const swapped = emitResourceRequest(controllerId, url, 'GET', {});
			if (swapped) {
				rec.resourceSwaps.set(url, swapped);
				if (rec.iframe) {
					const html = new TextDecoder().decode(swapped.body);
					const bootstrap = buildChromeWebViewBootstrap(controllerId, rec.documentScripts, rec.resourceSwaps);
					rec.iframe.srcdoc = `<script>${bootstrap}</script>${html}`;
				}
				return;
			}
			const resolved = resolveTargetUrl(url, virtualHostMap);
			if (rec.iframe) {
				if (resolved.srcdocHtml !== null) {
					const bootstrap = buildChromeWebViewBootstrap(controllerId, rec.documentScripts, rec.resourceSwaps);
					rec.iframe.srcdoc = `<script>${bootstrap}</script>${resolved.srcdocHtml}`;
				} else if (/^https?:\/\//i.test(url) && options.createStompFrame) {
					rec.iframe.removeAttribute('srcdoc');
					const framePromise =
						rec.stompFramePromise ??
						(rec.stompFramePromise = options
							.createStompFrame(rec.iframe)
							.then((frame) => {
								rec.stompFrame = frame;
								return frame;
							})
							.catch(() => {
								rec.stompFramePromise = null;
								return null;
							}));
					void framePromise.then((frame) => {
						if (!surfaces.has(controllerId)) return;
						if (frame) {
							void frame.go(url).catch(() => {
								if (!surfaces.has(controllerId)) return;
								emitNavigationCompleted(
									controllerId,
									url,
									false,
									0,
									COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
								);
							});
						} else if (rec.iframe && resolved.proxiedUrl !== null) {
							rec.iframe.src = resolved.proxiedUrl;
						}
					});
				} else if (resolved.proxiedUrl !== null) {
					rec.iframe.removeAttribute('srcdoc');
					rec.iframe.src = resolved.proxiedUrl;
				}
			}
		},

		navigateToString(controllerId: number, html: string): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			rec.currentUrl = 'about:blank';
			if (rec.iframe) {
				const bootstrap = buildChromeWebViewBootstrap(controllerId, rec.documentScripts, rec.resourceSwaps);
				rec.iframe.srcdoc = `<script>${bootstrap}</script>${html}`;
			}
		},

		reload(controllerId: number): void {
			const rec = surfaces.get(controllerId);
			if (!rec?.iframe) return;
			try {
				rec.iframe.contentWindow?.location.reload();
			} catch {
				if (rec.iframe.src) {
					rec.iframe.src = rec.iframe.src;
				}
			}
		},

		stop(controllerId: number): void {
			const rec = surfaces.get(controllerId);
			try {
				rec?.iframe?.contentWindow?.stop();
			} catch {
				// Ignore cross-origin stop errors
			}
		},

		goBack(controllerId: number): void {
			const rec = surfaces.get(controllerId);
			try {
				rec?.iframe?.contentWindow?.history.back();
			} catch {
				// Ignore cross-origin history errors
			}
		},

		goForward(controllerId: number): void {
			const rec = surfaces.get(controllerId);
			try {
				rec?.iframe?.contentWindow?.history.forward();
			} catch {
				// Ignore cross-origin history errors
			}
		},

		executeScript(controllerId: number, script: string): string {
			const rec = surfaces.get(controllerId);
			const win = rec?.iframe?.contentWindow as (Window & { eval?: (s: string) => unknown }) | null | undefined;
			if (!win || typeof win.eval !== 'function') return 'null';
			try {
				const result = win.eval(script);
				const serialized = JSON.stringify(result);
				return serialized === undefined ? 'null' : serialized;
			} catch {
				return 'null';
			}
		},

		addDocumentCreatedScript(controllerId: number, scriptId: string, script: string): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			rec.documentScripts.set(scriptId, script);
		},

		removeDocumentCreatedScript(controllerId: number, scriptId: string): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			rec.documentScripts.delete(scriptId);
		},

		postWebMessage(controllerId: number, message: string, isJson: boolean): void {
			const rec = surfaces.get(controllerId);
			try {
				rec?.iframe?.contentWindow?.postMessage(
					{ __vibeWv2Host: true, controllerId, isJson, message },
					'*',
				);
			} catch {
				// Ignore detached frame postMessage
			}
		},

		setVirtualHostMapping(controllerId: number, hostName: string, folderPath: string, accessKind: number): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			rec.virtualHosts.set(hostName.toLowerCase(), { hostName: hostName.toLowerCase(), folderPath, accessKind });
		},

		clearVirtualHostMapping(controllerId: number, hostName: string): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			rec.virtualHosts.delete(hostName.toLowerCase());
		},

		onResourceSwap(controllerId: number, uri: string, response: WebView2ResourceResponseData): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			rec.resourceSwaps.set(uri, response);
		},

		getSurfaceIframe(controllerId: number): HTMLIFrameElement | null {
			return surfaces.get(controllerId)?.iframe ?? null;
		},

		syncContainers(): void {
			for (const rec of surfaces.values()) {
				syncHostContainer(rec);
			}
		},

		close(controllerId: number): void {
			const rec = surfaces.get(controllerId);
			if (!rec) return;
			if (rec.messageListener && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
				window.removeEventListener('message', rec.messageListener);
			}
			rec.iframe?.remove();
			surfaces.delete(controllerId);
		},
	};
}
