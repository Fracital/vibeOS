// Win32 HLE DLL dispatcher for WinRT & UWP APIs.
// Covers:
//   - combase.dll
//   - api-ms-win-core-winrt-l1-1-0.dll
//   - api-ms-win-core-winrt-string-l1-1-0.dll
//   - api-ms-win-core-winrt-error-l1-1-0.dll
//   - api-ms-win-core-winrt-error-l1-1-1.dll
//   - api-ms-win-core-winrt-roparameterizediid-l1-1-0.dll
//   - api-ms-win-core-com-l1-1-0.dll
//   - api-ms-win-appmodel-runtime-l1-1-0.dll / -1-1.dll / -1-2.dll
//   - Windows.UI.Xaml.dll
//   - CoreMessaging.dll
//   - dcomp.dll
//   - twinapi.appcore.dll
//   - winrt_com.dll (COM IInspectable / IActivationFactory vtable thunks)

import type { NtKernel } from '../ntoskrnl';
import type { X86Cpu } from '../x86hle/cpu';
import type { GuestMemory } from '../x86hle/memory';
import type { HleImportRegistry } from '../x86hle/peLoader';
import {
	computeDeterministicGuid,
	E_INVALIDARG,
	E_POINTER,
	IID_IActivationFactory,
	IID_IMarshal,
	readGuid,
	S_OK,
	TrustLevel,
	WinRtRuntime,
	writeGuid,
	writeUtf16Exact,
	type UwpReadArgFn,
	type UwpReturnStdcallFn,
} from './winrtCore';
import {
	IID_ICoreWindowStatic,
	registerUwpAppModelClasses,
	UwpAppModel,
	type AppThemeMode,
	type PackageConfig,
} from './uwpAppModel';
import {
	registerXamlClasses,
	XamlHost,
} from './xamlHost';
import {
	tryDispatchUwpCrtDll,
	UwpCrtRuntime,
} from './uwpCrtDlls';

const ERROR_SUCCESS = 0;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_INSUFFICIENT_BUFFER = 122;

const APPMODEL_DLLS = new Set([
	'api-ms-win-appmodel-runtime-l1-1-0.dll',
	'api-ms-win-appmodel-runtime-l1-1-1.dll',
	'api-ms-win-appmodel-runtime-l1-1-2.dll',
	'api-ms-win-appmodel-runtime-l1-1-3.dll',
]);

const WINRT_CORE_DLLS = new Set([
	'combase.dll',
	'api-ms-win-core-winrt-l1-1-0.dll',
	'api-ms-win-core-winrt-string-l1-1-0.dll',
	'api-ms-win-core-winrt-error-l1-1-0.dll',
	'api-ms-win-core-winrt-error-l1-1-1.dll',
	'api-ms-win-core-winrt-roparameterizediid-l1-1-0.dll',
	'api-ms-win-core-com-l1-1-0.dll',
]);

export interface UwpRuntimeHostOptions {
	package?: PackageConfig;
	kernel?: NtKernel;
	imports?: HleImportRegistry;
	theme?: AppThemeMode;
	xamlContainer?: HTMLElement | null;
}

export class UwpRuntimeHost {
	readonly winrt: WinRtRuntime;
	readonly appModel: UwpAppModel;
	readonly xaml: XamlHost;
	readonly crt: UwpCrtRuntime;
	private nextSurfaceHandle = 0x6200_0001;
	private nextPsmHandle = 0x6300_0001;
	private guidCounter = 1;

	constructor(options: UwpRuntimeHostOptions = {}) {
		this.winrt = new WinRtRuntime(options.imports);
		this.appModel = new UwpAppModel({
			package: options.package,
			kernel: options.kernel,
		});
		this.xaml = new XamlHost(options.theme ?? 'dark');
		this.crt = new UwpCrtRuntime();
		registerUwpAppModelClasses(this.winrt, this.appModel);
		registerXamlClasses(this.winrt, this.xaml);

		// Bridge CoreWindow activation into XamlHost live DOM sync.
		this.appModel.coreWindow.activated.add(() => {
			if (!this.xaml.currentWindow.visible) {
				this.xaml.currentWindow.activate();
			} else {
				this.xaml.syncDom();
			}
		});

		// Upgrade Windows.UI.Core.CoreWindow COM instances with Activate/Close slots
		// so native UWP apps invoking CoreWindow::Activate trigger XamlHost rendering.
		const createCoreWindowInspectable = (mem: GuestMemory, rt: WinRtRuntime) =>
			rt.com.createInspectable(mem, {
				className: 'Windows.UI.Core.CoreWindow',
				payload: this.appModel.coreWindow,
				extraMethods: [
					{
						name: 'Activate',
						handler: (_self, cpu, _m, _readArg, returnStdcall) => {
							this.appModel.coreWindow.activate();
							returnStdcall(cpu, S_OK, 1);
						},
					},
					{
						name: 'Close',
						handler: (_self, cpu, _m, _readArg, returnStdcall) => {
							this.appModel.coreWindow.close();
							this.xaml.currentWindow.close();
							returnStdcall(cpu, S_OK, 1);
						},
					},
				],
			});

		this.winrt.registerClass({
			className: 'Windows.UI.Core.CoreWindow',
			factoryIids: [IID_ICoreWindowStatic],
			trustLevel: TrustLevel.BaseTrust,
			createFactoryPayload: () => this.appModel.coreWindow,
			factoryMethods: [
				{
					name: 'GetForCurrentThread',
					handler: (_self, cpu, mem, readArg, returnStdcall) => {
						const outPtr = readArg(cpu, 1);
						if (!outPtr) {
							returnStdcall(cpu, E_POINTER, 2);
							return;
						}
						const winObj = createCoreWindowInspectable(mem, this.winrt);
						mem.writeU32(outPtr, winObj.addr);
						returnStdcall(cpu, S_OK, 2);
					},
				},
			],
			activateInstance: (mem, rt) => createCoreWindowInspectable(mem, rt),
		});

		if (options.xamlContainer) {
			this.xaml.mountToContainer(options.xamlContainer);
		}
		// Windows 11 Explorer queries WindowsUdk.ApplicationModel.AppExtensions.XamlExtensions
		// during shell startup to probe for optional XAML shell extensions.
		const IID_IXamlExtensions = '34a95314-ca5c-5fad-ae7c-1a90181166c1';
		const IID_IXamlExtensionsFactory = '18c02f2e-2754-5a20-8bd5-0b34ce79da2b';
		this.winrt.registerClass({
			className: 'WindowsUdk.ApplicationModel.AppExtensions.XamlExtensions',
			factoryIids: [IID_IXamlExtensions, IID_IXamlExtensionsFactory],
			instanceIids: [IID_IXamlExtensions],
			factoryMethods: [
				{
					name: 'GetDefault',
					handler: (_self, cpu, m, readArg, returnStdcall) => {
						const outInst = readArg(cpu, 1);
						const inst = this.winrt.createInstance(m, 'WindowsUdk.ApplicationModel.AppExtensions.XamlExtensions');
						if (outInst !== 0) m.writeU32(outInst, inst ? inst.addr : 0);
						returnStdcall(cpu, 0, 2);
					},
				},
			],
			activateInstance: (mem, rt) =>
				rt.com.createInspectable(mem, {
					className: 'WindowsUdk.ApplicationModel.AppExtensions.XamlExtensions',
					iids: [IID_IXamlExtensions],
					extraMethods: [
						{
							name: 'IsExtensionAvailable',
							handler: (_self, cpu, m, readArg, returnStdcall) => {
								const outBool = readArg(cpu, 3);
								if (outBool !== 0) m.writeU8(outBool, 0);
								returnStdcall(cpu, 0, 4);
							},
						},
					],
				}),
		});
	}

	nextGuid(): string {
		return computeDeterministicGuid(`vibedos-uwp-guid-${this.guidCounter++}`);
	}

	allocSurfaceHandle(): number {
		return this.nextSurfaceHandle++;
	}

	allocPsmHandle(): number {
		return this.nextPsmHandle++;
	}

	mountXamlToContainer(container: HTMLElement): () => void {
		return this.xaml.mountToContainer(container);
	}
}

let defaultHost: UwpRuntimeHost | null = null;

export function getDefaultUwpRuntimeHost(): UwpRuntimeHost {
	if (!defaultHost) {
		defaultHost = new UwpRuntimeHost();
	}
	return defaultHost;
}

export function setDefaultUwpRuntimeHost(host: UwpRuntimeHost | null): void {
	defaultHost = host;
}

function writeAppModelWideString(
	mem: GuestMemory,
	lengthPtr: number,
	bufPtr: number,
	text: string,
): number {
	if (!lengthPtr) return ERROR_INVALID_PARAMETER;
	const required = text.length + 1;
	const capacity = mem.readU32(lengthPtr) >>> 0;
	mem.writeU32(lengthPtr, required >>> 0);
	if (!bufPtr || capacity < required) {
		return ERROR_INSUFFICIENT_BUFFER;
	}
	writeUtf16Exact(mem, bufPtr, text);
	return ERROR_SUCCESS;
}

function dispatchWinRtCoreAndCombase(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpRuntimeHost,
): boolean {
	const { winrt } = host;
	const { hstrings } = winrt;

	switch (fn) {
		// ---- HSTRING APIs ----
		case 'WindowsCreateString': {
			const hr = hstrings.windowsCreateString(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsCreateStringReference': {
			const hr = hstrings.windowsCreateStringReference(
				mem,
				readArg(cpu, 0),
				readArg(cpu, 1),
				readArg(cpu, 2),
				readArg(cpu, 3),
			);
			returnStdcall(cpu, hr, 4);
			return true;
		}
		case 'WindowsDeleteString': {
			const hr = hstrings.windowsDeleteString(mem, readArg(cpu, 0));
			returnStdcall(cpu, hr, 1);
			return true;
		}
		case 'WindowsDuplicateString': {
			const hr = hstrings.windowsDuplicateString(mem, readArg(cpu, 0), readArg(cpu, 1));
			returnStdcall(cpu, hr, 2);
			return true;
		}
		case 'WindowsGetStringRawBuffer': {
			const ptr = hstrings.windowsGetStringRawBuffer(mem, readArg(cpu, 0), readArg(cpu, 1));
			returnStdcall(cpu, ptr, 2);
			return true;
		}
		case 'WindowsGetStringLen': {
			const len = hstrings.windowsGetStringLen(readArg(cpu, 0));
			returnStdcall(cpu, len, 1);
			return true;
		}
		case 'WindowsIsStringEmpty': {
			const empty = hstrings.windowsIsStringEmpty(readArg(cpu, 0));
			returnStdcall(cpu, empty, 1);
			return true;
		}
		case 'WindowsStringHasEmbeddedNull': {
			const hr = hstrings.windowsStringHasEmbeddedNull(readArg(cpu, 0), readArg(cpu, 1), mem);
			returnStdcall(cpu, hr, 2);
			return true;
		}
		case 'WindowsCompareStringOrdinal': {
			const hr = hstrings.windowsCompareStringOrdinal(readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2), mem);
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsConcatString': {
			const hr = hstrings.windowsConcatString(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsSubstring': {
			const hr = hstrings.windowsSubstring(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsSubstringWithSpecifiedLength': {
			const hr = hstrings.windowsSubstringWithSpecifiedLength(
				mem,
				readArg(cpu, 0),
				readArg(cpu, 1),
				readArg(cpu, 2),
				readArg(cpu, 3),
			);
			returnStdcall(cpu, hr, 4);
			return true;
		}
		case 'WindowsTrimStringStart': {
			const hr = hstrings.windowsTrimStringStart(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsTrimStringEnd': {
			const hr = hstrings.windowsTrimStringEnd(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsPreallocateStringBuffer': {
			const hr = hstrings.windowsPreallocateStringBuffer(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'WindowsPromoteStringBuffer': {
			const hr = hstrings.windowsPromoteStringBuffer(mem, readArg(cpu, 0), readArg(cpu, 1));
			returnStdcall(cpu, hr, 2);
			return true;
		}
		case 'WindowsDeleteStringBuffer': {
			const hr = hstrings.windowsDeleteStringBuffer(mem, readArg(cpu, 0));
			returnStdcall(cpu, hr, 1);
			return true;
		}

		// ---- WinRT Activation & Metadata ----
		case 'RoInitialize': {
			const hr = winrt.roInitialize(readArg(cpu, 0));
			returnStdcall(cpu, hr, 1);
			return true;
		}
		case 'RoUninitialize': {
			winrt.roUninitialize();
			returnStdcall(cpu, 0, 0);
			return true;
		}
		case 'RoGetActivationFactory': {
			const hr = winrt.roGetActivationFactory(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		case 'RoActivateInstance': {
			const hr = winrt.roActivateInstance(mem, readArg(cpu, 0), readArg(cpu, 1));
			returnStdcall(cpu, hr, 2);
			return true;
		}
		case 'RoRegisterActivationFactories': {
			const hr = winrt.roRegisterActivationFactories(
				mem,
				readArg(cpu, 0),
				readArg(cpu, 1),
				readArg(cpu, 2),
				readArg(cpu, 3),
			);
			returnStdcall(cpu, hr, 4);
			return true;
		}
		case 'RoRevokeActivationFactories': {
			winrt.roRevokeActivationFactories(readArg(cpu, 0));
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'RoGetParameterizedTypeInstanceIID': {
			const hr = winrt.roGetParameterizedTypeInstanceIID(
				mem,
				readArg(cpu, 0),
				readArg(cpu, 1),
				readArg(cpu, 3),
			);
			returnStdcall(cpu, hr, 5);
			return true;
		}
		case 'RoGetMetaDataFile': {
			const hr = winrt.roGetMetaDataFile(mem, readArg(cpu, 0), readArg(cpu, 2));
			returnStdcall(cpu, hr, 5);
			return true;
		}

		// ---- WinRT Error Handling ----
		case 'RoOriginateError': {
			const ok = winrt.roOriginateError(readArg(cpu, 0), readArg(cpu, 1));
			returnStdcall(cpu, ok, 2);
			return true;
		}
		case 'RoOriginateErrorW': {
			const ok = winrt.roOriginateErrorW(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, ok, 3);
			return true;
		}
		case 'RoOriginateLanguageException': {
			const ok = winrt.roOriginateLanguageException(readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, ok, 3);
			return true;
		}
		case 'RoTransformError': {
			const ok = winrt.roTransformError(readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, ok, 3);
			return true;
		}
		case 'RoTransformErrorW': {
			const ok = winrt.roTransformErrorW(
				mem,
				readArg(cpu, 0),
				readArg(cpu, 1),
				readArg(cpu, 2),
				readArg(cpu, 3),
			);
			returnStdcall(cpu, ok, 4);
			return true;
		}
		case 'RoReportUnhandledError': {
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'GetRestrictedErrorInfo': {
			const hr = winrt.getRestrictedErrorInfo(mem, readArg(cpu, 0));
			returnStdcall(cpu, hr, 1);
			return true;
		}
		case 'SetRestrictedErrorInfo': {
			const hr = winrt.setRestrictedErrorInfo(readArg(cpu, 0));
			returnStdcall(cpu, hr, 1);
			return true;
		}
		case 'RoFailFastWithErrorContext': {
			winrt.roFailFastWithErrorContext(readArg(cpu, 0));
			returnStdcall(cpu, 0, 1);
			return true;
		}

		// ---- COM / combase.dll Helpers ----
		case 'CoInitializeEx': {
			const flags = readArg(cpu, 1);
			const hr = winrt.roInitialize((flags & 0x2) !== 0 ? 0 : 1);
			returnStdcall(cpu, hr, 2);
			return true;
		}
		case 'CoUninitialize': {
			winrt.roUninitialize();
			returnStdcall(cpu, 0, 0);
			return true;
		}
		case 'CoIncrementMTAUsage': {
			const cookiePtr = readArg(cpu, 0);
			const cookie = winrt.incrementMtaUsage();
			if (cookiePtr) mem.writeU32(cookiePtr, cookie >>> 0);
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'CoDecrementMTAUsage': {
			winrt.decrementMtaUsage();
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'CoGetContextToken': {
			const outPtr = readArg(cpu, 0);
			if (!outPtr) {
				returnStdcall(cpu, E_POINTER, 1);
				return true;
			}
			mem.writeU32(outPtr, 0x0000_0001);
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'CoCreateFreeThreadedMarshaler': {
			const ppunk = readArg(cpu, 1);
			if (!ppunk) {
				returnStdcall(cpu, E_POINTER, 2);
				return true;
			}
			const ftm = winrt.com.createInspectable(mem, {
				className: 'Com.FreeThreadedMarshaler',
				iids: [IID_IMarshal],
				trustLevel: TrustLevel.FullTrust,
			});
			mem.writeU32(ppunk, ftm.addr);
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		case 'CoGetApartmentType': {
			const pType = readArg(cpu, 0);
			const pQual = readArg(cpu, 1);
			if (!pType || !pQual) {
				returnStdcall(cpu, E_INVALIDARG, 2);
				return true;
			}
			// APTTYPE_STA = 0, APTTYPE_MTA = 1
			mem.writeU32(pType, winrt.apartmentType === 0 ? 0 : 1);
			mem.writeU32(pQual, 0);
			returnStdcall(cpu, S_OK, 2);
			return true;
		}
		case 'CoTaskMemAlloc': {
			const size = Math.max(1, readArg(cpu, 0) >>> 0);
			const ptr = mem.heapAlloc(size, true);
			returnStdcall(cpu, ptr, 1);
			return true;
		}
		case 'CoTaskMemFree': {
			const ptr = readArg(cpu, 0) >>> 0;
			if (ptr) mem.heapFree(ptr);
			returnStdcall(cpu, 0, 1);
			return true;
		}
		case 'CoTaskMemRealloc': {
			const ptr = readArg(cpu, 0) >>> 0;
			const size = Math.max(1, readArg(cpu, 1) >>> 0);
			const next = ptr ? mem.heapRealloc(ptr, size) : mem.heapAlloc(size, true);
			returnStdcall(cpu, next, 2);
			return true;
		}
		case 'CoCreateGuid': {
			const outPtr = readArg(cpu, 0);
			if (!outPtr) {
				returnStdcall(cpu, E_POINTER, 1);
				return true;
			}
			writeGuid(mem, outPtr, host.nextGuid());
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		case 'StringFromGUID2': {
			const rguid = readArg(cpu, 0);
			const lpsz = readArg(cpu, 1);
			const cchMax = readArg(cpu, 2) >>> 0;
			const formatted = `{${readGuid(mem, rguid)}}`;
			if (!lpsz || cchMax < formatted.length + 1) {
				returnStdcall(cpu, 0, 3);
				return true;
			}
			writeUtf16Exact(mem, lpsz, formatted);
			returnStdcall(cpu, formatted.length + 1, 3);
			return true;
		}
		case 'IIDFromString': {
			const strPtr = readArg(cpu, 0);
			const outPtr = readArg(cpu, 1);
			if (!strPtr || !outPtr) {
				returnStdcall(cpu, E_INVALIDARG, 2);
				return true;
			}
			const text = mem.readWString(strPtr);
			const ok = writeGuid(mem, outPtr, text);
			returnStdcall(cpu, ok ? S_OK : E_INVALIDARG, 2);
			return true;
		}
		default:
			return false;
	}
}

function dispatchAppModelRuntime(
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpRuntimeHost,
): boolean {
	const pkg = host.appModel.package;
	switch (fn) {
		case 'GetCurrentPackageFullName': {
			const res = writeAppModelWideString(mem, readArg(cpu, 0), readArg(cpu, 1), pkg.id.fullName);
			returnStdcall(cpu, res, 2);
			return true;
		}
		case 'GetCurrentPackageFamilyName': {
			const res = writeAppModelWideString(mem, readArg(cpu, 0), readArg(cpu, 1), pkg.id.familyName);
			returnStdcall(cpu, res, 2);
			return true;
		}
		case 'GetCurrentPackagePath': {
			const res = writeAppModelWideString(mem, readArg(cpu, 0), readArg(cpu, 1), pkg.installedLocation.path);
			returnStdcall(cpu, res, 2);
			return true;
		}
		case 'GetCurrentPackagePath2': {
			const res = writeAppModelWideString(mem, readArg(cpu, 1), readArg(cpu, 2), pkg.installedLocation.path);
			returnStdcall(cpu, res, 3);
			return true;
		}
		case 'GetCurrentApplicationUserModelId': {
			const res = writeAppModelWideString(mem, readArg(cpu, 0), readArg(cpu, 1), pkg.applicationUserModelId);
			returnStdcall(cpu, res, 2);
			return true;
		}
		case 'GetPackageFullName': {
			const res = writeAppModelWideString(mem, readArg(cpu, 1), readArg(cpu, 2), pkg.id.fullName);
			returnStdcall(cpu, res, 3);
			return true;
		}
		case 'GetPackageFamilyName': {
			const res = writeAppModelWideString(mem, readArg(cpu, 1), readArg(cpu, 2), pkg.id.familyName);
			returnStdcall(cpu, res, 3);
			return true;
		}
		case 'GetPackagePathByFullName': {
			const res = writeAppModelWideString(mem, readArg(cpu, 1), readArg(cpu, 2), pkg.installedLocation.path);
			returnStdcall(cpu, res, 3);
			return true;
		}
		case 'PackageFamilyNameFromFullName': {
			const fullNamePtr = readArg(cpu, 0);
			const fullName = fullNamePtr ? mem.readWString(fullNamePtr) : pkg.id.fullName;
			const parts = fullName.split('_');
			const family = parts.length >= 2 ? `${parts[0]}_${parts[parts.length - 1]}` : pkg.id.familyName;
			const res = writeAppModelWideString(mem, readArg(cpu, 1), readArg(cpu, 2), family);
			returnStdcall(cpu, res, 3);
			return true;
		}
		case 'GetCurrentPackageId': {
			const lenPtr = readArg(cpu, 0);
			const bufPtr = readArg(cpu, 1);
			if (!lenPtr) {
				returnStdcall(cpu, ERROR_INVALID_PARAMETER, 2);
				return true;
			}
			// PACKAGE_ID struct header (48 bytes on x86) + strings
			const required = 48;
			const cap = mem.readU32(lenPtr) >>> 0;
			mem.writeU32(lenPtr, required);
			if (!bufPtr || cap < required) {
				returnStdcall(cpu, ERROR_INSUFFICIENT_BUFFER, 2);
				return true;
			}
			mem.writeU32(bufPtr, 0); // reserved
			mem.writeU32(bufPtr + 4, pkg.id.architecture === 'x64' ? 9 : 0); // processorArchitecture
			mem.writeU16(bufPtr + 8, pkg.id.version.revision);
			mem.writeU16(bufPtr + 10, pkg.id.version.build);
			mem.writeU16(bufPtr + 12, pkg.id.version.minor);
			mem.writeU16(bufPtr + 14, pkg.id.version.major);
			returnStdcall(cpu, ERROR_SUCCESS, 2);
			return true;
		}
		case 'AppPolicyGetProcessTerminationMethod':
		case 'AppPolicyGetThreadInitializationType':
		case 'AppPolicyGetWindowingModel':
		case 'AppPolicyGetShowDeveloperDiagnostic':
		case 'AppPolicyGetMediaFoundationCodecLoading':
		case 'AppPolicyGetLifecycleManagement':
		case 'AppPolicyGetCreateFileAccess': {
			const policyPtr = readArg(cpu, 1);
			if (!policyPtr) {
				returnStdcall(cpu, ERROR_INVALID_PARAMETER, 2);
				return true;
			}
			// AppPolicyWindowingModel_Universal = 2; default 1 for other policies
			const policyVal = fn === 'AppPolicyGetWindowingModel' ? 2 : 1;
			mem.writeU32(policyPtr, policyVal);
			returnStdcall(cpu, ERROR_SUCCESS, 2);
			return true;
		}
		default:
			return false;
	}
}

function dispatchXamlAndShellUwpDlls(
	dll: string,
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpRuntimeHost,
): boolean {
	if (fn === 'DllGetActivationFactory') {
		const classIdHString = readArg(cpu, 0);
		const outFactoryPtr = readArg(cpu, 1);
		if (!outFactoryPtr) {
			returnStdcall(cpu, E_POINTER, 2);
			return true;
		}
		const iidBuf = mem.heapAlloc(16, true);
		writeGuid(mem, iidBuf, IID_IActivationFactory);
		const hr = host.winrt.roGetActivationFactory(mem, classIdHString, iidBuf, outFactoryPtr);
		mem.heapFree(iidBuf);
		returnStdcall(cpu, hr, 2);
		return true;
	}

	if (dll === 'windows.ui.xaml.dll') {
		if (fn === 'XamlCheckProcessForDebugger' || fn === 'InitializeXamlDiagnosticsEx') {
			returnStdcall(cpu, S_OK, fn === 'XamlCheckProcessForDebugger' ? 0 : 6);
			return true;
		}
		return false;
	}

	if (dll === 'coremessaging.dll') {
		if (fn === 'CreateDispatcherQueueController') {
			// DispatcherQueueOptions (3 dwords by value) + outControllerPtr (1 dword) = 4 args
			const outControllerPtr = readArg(cpu, 3);
			if (!outControllerPtr) {
				returnStdcall(cpu, E_POINTER, 4);
				return true;
			}
			const controller = host.winrt.com.createInspectable(mem, {
				className: 'Windows.System.DispatcherQueueController',
				payload: host.appModel.coreWindow.dispatcher,
			});
			mem.writeU32(outControllerPtr, controller.addr);
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		return false;
	}

	if (dll === 'dcomp.dll') {
		if (
			fn === 'DCompositionCreateDevice' ||
			fn === 'DCompositionCreateDevice2' ||
			fn === 'DCompositionCreateDevice3' ||
			fn === 'Ordinal#1017'
		) {
			const outDevicePtr = readArg(cpu, 2);
			if (!outDevicePtr) {
				returnStdcall(cpu, E_POINTER, 3);
				return true;
			}
			if (fn === 'Ordinal#1017') {
				// Win8.1 private DCompositionCreateDevice2 ordinal: return E_NOINTERFACE so explorer.exe
				// cleanly falls back to standard GDI/UxTheme rendering without crashing on unimplemented DComp vtable slots.
				mem.writeU32(outDevicePtr, 0);
				returnStdcall(cpu, 0x80004002, 3);
				return true;
			}
			const dev = host.winrt.com.createInspectable(mem, {
				className: 'DirectComposition.IDCompositionDevice',
				payload: { xamlHost: host.xaml },
			});
			mem.writeU32(outDevicePtr, dev.addr);
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		if (fn === 'DCompositionCreateSurfaceHandle') {
			const outHandlePtr = readArg(cpu, 2);
			if (!outHandlePtr) {
				returnStdcall(cpu, E_POINTER, 3);
				return true;
			}
			mem.writeU32(outHandlePtr, host.allocSurfaceHandle());
			returnStdcall(cpu, S_OK, 3);
			return true;
		}
		return false;
	}

	if (dll === 'twinapi.appcore.dll') {
		if (fn === 'RoGetActivationFactory') {
			const hr = host.winrt.roGetActivationFactory(mem, readArg(cpu, 0), readArg(cpu, 1), readArg(cpu, 2));
			returnStdcall(cpu, hr, 3);
			return true;
		}
		if (fn === 'GetCurrentPackageFullName') {
			const res = writeAppModelWideString(
				mem,
				readArg(cpu, 0),
				readArg(cpu, 1),
				host.appModel.package.id.fullName,
			);
			returnStdcall(cpu, res, 2);
			return true;
		}
		if (fn === 'PsmRegisterAppStateChangeNotification') {
			const outHandlePtr = readArg(cpu, 3);
			if (outHandlePtr) mem.writeU32(outHandlePtr, host.allocPsmHandle());
			returnStdcall(cpu, S_OK, 4);
			return true;
		}
		if (fn === 'PsmUnregisterAppStateChangeNotification') {
			returnStdcall(cpu, S_OK, 1);
			return true;
		}
		return false;
	}

	return false;
}

export function tryDispatchUwpDll(
	dll: string,
	fn: string,
	cpu: X86Cpu,
	mem: GuestMemory,
	readArg: UwpReadArgFn,
	returnStdcall: UwpReturnStdcallFn,
	host: UwpRuntimeHost = getDefaultUwpRuntimeHost(),
): boolean {
	const d = dll.toLowerCase();

	if (d === 'winrt_com.dll') {
		return host.winrt.com.dispatchByMethodKey(fn, cpu, mem, readArg, returnStdcall);
	}

	if (WINRT_CORE_DLLS.has(d)) {
		return dispatchWinRtCoreAndCombase(fn, cpu, mem, readArg, returnStdcall, host);
	}

	if (APPMODEL_DLLS.has(d)) {
		return dispatchAppModelRuntime(fn, cpu, mem, readArg, returnStdcall, host);
	}

	if (
		d === 'windows.ui.xaml.dll' ||
		d === 'coremessaging.dll' ||
		d === 'dcomp.dll' ||
		d === 'twinapi.appcore.dll'
	) {
		return dispatchXamlAndShellUwpDlls(d, fn, cpu, mem, readArg, returnStdcall, host);
	}

	if (tryDispatchUwpCrtDll(d, fn, cpu, mem, readArg, returnStdcall, host)) {
		return true;
	}

	return false;
}
