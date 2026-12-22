// Supermium / ANGLE / Chromium 3D, composition, and modern Win32 HLE bridge.
// Implements:
//   1. dxgi.dll (CreateDXGIFactory/1/2, IDXGIFactory, IDXGIAdapter, IDXGISwapChain)
//   2. libEGL.dll & libGLESv2.dll (ANGLE / WebGL / WebGPU bridge with RGBA framebuffer present)
//   3. d2d1.dll & dwrite.dll (D2D1CreateFactory, DWriteCreateFactory COM vtables)
//   4. dwmapi.dll (DWM composition status, timing, window attributes)
//   5. shcore.dll (Process & monitor DPI awareness)
//   6. vulkan-1.dll (Vulkan 1.3 instance, physical device, properties, logical device)

import type { X86Cpu } from './cpu';
import type { GuestMemory } from './memory';
import { HleImportRegistry } from './peLoader';

export type ReadArgFn = (cpu: X86Cpu, index: number) => number;
export type ReturnStdcallFn = (cpu: X86Cpu, retVal: number, argCount: number) => void;
export type ReturnCdeclFn = (cpu: X86Cpu, retVal: number) => void;

export interface Win3dPresentedFrame {
	api: 'dxgi' | 'egl';
	hwnd: number;
	surface: number;
	width: number;
	height: number;
	rgba: Uint8Array;
}

export interface Win3dEngineOptions {
	defaultWidth?: number;
	defaultHeight?: number;
	onPresent?: (frame: Win3dPresentedFrame) => void;
	getWindowSize?: (hwnd: number) => { width: number; height: number } | null;
}

// Common HRESULT / status constants
export const S_OK = 0x0000_0000;
export const E_INVALIDARG = 0x8007_0057;
export const DXGI_ERROR_NOT_FOUND = 0x887a_0002;

// EGL constants
export const EGL_FALSE = 0;
export const EGL_TRUE = 1;
export const EGL_SUCCESS = 0x3000;
export const EGL_NOT_INITIALIZED = 0x3001;
export const EGL_BAD_CONFIG = 0x3005;
export const EGL_BAD_CONTEXT = 0x3006;
export const EGL_BAD_DISPLAY = 0x3008;
export const EGL_BAD_SURFACE = 0x300d;
export const EGL_BUFFER_SIZE = 0x3020;
export const EGL_ALPHA_SIZE = 0x3021;
export const EGL_BLUE_SIZE = 0x3022;
export const EGL_GREEN_SIZE = 0x3023;
export const EGL_RED_SIZE = 0x3024;
export const EGL_DEPTH_SIZE = 0x3025;
export const EGL_STENCIL_SIZE = 0x3026;
export const EGL_CONFIG_ID = 0x3028;
export const EGL_MAX_PBUFFER_HEIGHT = 0x302a;
export const EGL_MAX_PBUFFER_WIDTH = 0x302c;
export const EGL_NATIVE_VISUAL_ID = 0x302e;
export const EGL_SAMPLES = 0x3031;
export const EGL_SAMPLE_BUFFERS = 0x3032;
export const EGL_SURFACE_TYPE = 0x3033;
export const EGL_NONE = 0x3038;
export const EGL_RENDERABLE_TYPE = 0x3040;
export const EGL_CONFORMANT = 0x3042;
export const EGL_VENDOR = 0x3053;
export const EGL_VERSION = 0x3054;
export const EGL_EXTENSIONS = 0x3055;
export const EGL_HEIGHT = 0x3056;
export const EGL_WIDTH = 0x3057;
export const EGL_DRAW = 0x3059;
export const EGL_READ = 0x305a;
export const EGL_CLIENT_APIS = 0x308d;
export const EGL_OPENGL_ES_API = 0x30a0;
export const EGL_PBUFFER_BIT = 0x0001;
export const EGL_WINDOW_BIT = 0x0004;
export const EGL_OPENGL_ES2_BIT = 0x0004;
export const EGL_OPENGL_ES3_BIT = 0x0040;

// GLESv2 constants
export const GL_NO_ERROR = 0;
export const GL_COLOR_BUFFER_BIT = 0x4000;
export const GL_DEPTH_BUFFER_BIT = 0x0100;
export const GL_STENCIL_BUFFER_BIT = 0x0400;
export const GL_VIEWPORT = 0x0ba2;
export const GL_MAX_TEXTURE_SIZE = 0x0d33;
export const GL_MAX_VIEWPORT_DIMS = 0x0d3a;
export const GL_RED_BITS = 0x0d52;
export const GL_GREEN_BITS = 0x0d53;
export const GL_BLUE_BITS = 0x0d54;
export const GL_ALPHA_BITS = 0x0d55;
export const GL_DEPTH_BITS = 0x0d56;
export const GL_STENCIL_BITS = 0x0d57;
export const GL_VENDOR = 0x1f00;
export const GL_RENDERER = 0x1f01;
export const GL_VERSION = 0x1f02;
export const GL_EXTENSIONS = 0x1f03;
export const GL_MAJOR_VERSION = 0x821b;
export const GL_MINOR_VERSION = 0x821c;
export const GL_MAX_RENDERBUFFER_SIZE = 0x84e8;
export const GL_MAX_VERTEX_ATTRIBS = 0x8869;
export const GL_MAX_TEXTURE_IMAGE_UNITS = 0x8872;
export const GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS = 0x8b4d;
export const GL_SHADING_LANGUAGE_VERSION = 0x8b8c;

// Vulkan constants
export const VK_SUCCESS = 0;
export const VK_INCOMPLETE = 5;
export const VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU = 2;
export const VK_API_VERSION_1_3 = (1 << 22) | (3 << 12);

const f32Buf = new ArrayBuffer(4);
const f32View = new Float32Array(f32Buf);
const u32View = new Uint32Array(f32Buf);

function bitsToF32(bits: number): number {
	u32View[0] = bits >>> 0;
	return f32View[0];
}

function clampByte(v: number): number {
	if (!Number.isFinite(v)) return 0;
	if (v <= 0) return 0;
	if (v >= 1) return 255;
	return Math.round(v * 255);
}

function normalizeDllName(dll: string): string {
	const lower = dll.trim().toLowerCase();
	return lower.endsWith('.dll') ? lower.slice(0, -4) : lower;
}

interface ComObjectState {
	addr: number;
	refCount: number;
}

interface DxgiSwapChainState extends ComObjectState {
	hwnd: number;
	width: number;
	height: number;
	format: number;
	presentCount: number;
	rgba: Uint8Array;
}

interface EglDisplayState {
	handle: number;
	nativeDisplay: number;
	initialized: boolean;
}

interface EglSurfaceState {
	handle: number;
	display: number;
	hwnd: number;
	isPbuffer: boolean;
	width: number;
	height: number;
	rgba: Uint8Array;
}

interface EglContextState {
	handle: number;
	display: number;
	clearColor: [number, number, number, number];
	viewport: [number, number, number, number];
	glError: number;
}

export class Win3dEngine {
	private readonly imports: HleImportRegistry;
	private readonly defaultWidth: number;
	private readonly defaultHeight: number;
	private readonly onPresent?: (frame: Win3dPresentedFrame) => void;
	private readonly getWindowSize?: (hwnd: number) => { width: number; height: number } | null;

	private nextHandle = 0x5100_0000;
	private readonly comVtables = new Map<string, number>();
	private readonly staticStrings = new Map<string, number>();

	// DXGI state
	private readonly dxgiFactories = new Map<number, ComObjectState>();
	private readonly dxgiAdapters = new Map<number, ComObjectState>();
	private readonly dxgiSwapChains = new Map<number, DxgiSwapChainState>();

	// D2D1 / DWrite state
	private readonly d2dFactories = new Map<number, ComObjectState>();
	private readonly dwriteFactories = new Map<number, ComObjectState>();
	private readonly dwriteFontCollections = new Map<number, ComObjectState>();

	// EGL / GLESv2 state
	private readonly eglDisplays = new Map<number, EglDisplayState>();
	private readonly eglSurfaces = new Map<number, EglSurfaceState>();
	private readonly eglContexts = new Map<number, EglContextState>();
	private readonly eglDefaultConfig = 0x5100_00f0;
	private eglCurrentDisplay = 0;
	private eglCurrentDrawSurface = 0;
	private eglCurrentReadSurface = 0;
	private eglCurrentContext = 0;
	private eglCurrentApi = EGL_OPENGL_ES_API;
	private eglLastError = EGL_SUCCESS;
	private nextGlObjectId = 1;

	// SHCore state
	private processDpiAwareness = 2; // PROCESS_PER_MONITOR_DPI_AWARE

	// Vulkan state
	private readonly vkInstances = new Set<number>();
	private readonly vkDevices = new Set<number>();
	private readonly vkPhysicalDevice = 0x5200_0001;

	// Last presented RGBA framebuffers keyed by HWND and surface handle
	private readonly lastFramesByHwnd = new Map<number, Win3dPresentedFrame>();
	private readonly lastFramesBySurface = new Map<number, Win3dPresentedFrame>();

	constructor(imports?: HleImportRegistry | null, options: Win3dEngineOptions = {}) {
		this.imports = imports ?? new HleImportRegistry();
		this.defaultWidth = Math.max(1, options.defaultWidth ?? 640);
		this.defaultHeight = Math.max(1, options.defaultHeight ?? 480);
		this.onPresent = options.onPresent;
		this.getWindowSize = options.getWindowSize;
	}

	getImportRegistry(): HleImportRegistry {
		return this.imports;
	}

	getWindowFramebuffer(hwnd: number): Win3dPresentedFrame | undefined {
		return this.lastFramesByHwnd.get(hwnd >>> 0);
	}

	getSurfaceFramebuffer(surface: number): Win3dPresentedFrame | undefined {
		return this.lastFramesBySurface.get(surface >>> 0);
	}

	private allocHandle(): number {
		const h = this.nextHandle >>> 0;
		this.nextHandle = (this.nextHandle + 4) >>> 0;
		return h;
	}

	private getStaticStringA(mem: GuestMemory, text: string): number {
		const cached = this.staticStrings.get(text);
		if (cached !== undefined) return cached;
		const addr = mem.allocStaticStringA(text);
		this.staticStrings.set(text, addr);
		return addr;
	}

	private registerComVtable(
		mem: GuestMemory,
		dllName: string,
		ifaceName: string,
		methods: readonly string[],
	): number {
		const key = `${dllName}!${ifaceName}`;
		const cached = this.comVtables.get(key);
		if (cached !== undefined) return cached;
		const vtableAddr = mem.heapAlloc(methods.length * 4, true);
		for (let i = 0; i < methods.length; i++) {
			const entry = this.imports.register(dllName, `${ifaceName}::${methods[i]}`);
			mem.writeU32(vtableAddr + i * 4, entry.thunkAddr);
		}
		this.comVtables.set(key, vtableAddr);
		return vtableAddr;
	}

	private allocComObject(mem: GuestMemory, vtableAddr: number): number {
		const obj = mem.heapAlloc(16, true);
		mem.writeU32(obj, vtableAddr);
		mem.writeU32(obj + 4, 1);
		return obj;
	}

	private emitPresent(frame: Win3dPresentedFrame): void {
		const snapshot: Win3dPresentedFrame = {
			api: frame.api,
			hwnd: frame.hwnd >>> 0,
			surface: frame.surface >>> 0,
			width: frame.width,
			height: frame.height,
			rgba: new Uint8Array(frame.rgba),
		};
		if (snapshot.hwnd !== 0) {
			this.lastFramesByHwnd.set(snapshot.hwnd, snapshot);
		}
		if (snapshot.surface !== 0) {
			this.lastFramesBySurface.set(snapshot.surface, snapshot);
		}
		this.onPresent?.(snapshot);
	}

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
		switch (d) {
			case 'dxgi':
				return this.dispatchDxgi(fn, cpu, mem, readArg, returnStdcall);
			case 'libegl':
				return this.dispatchEgl(fn, cpu, mem, readArg, returnStdcall);
			case 'libglesv2':
				return this.dispatchGlesv2(fn, cpu, mem, readArg, returnStdcall);
			case 'd2d1':
				return this.dispatchD2d1(fn, cpu, mem, readArg, returnStdcall);
			case 'dwrite':
				return this.dispatchDwrite(fn, cpu, mem, readArg, returnStdcall);
			case 'dwmapi':
				return this.dispatchDwmapi(fn, cpu, mem, readArg, returnStdcall);
			case 'shcore':
				return this.dispatchShcore(fn, cpu, mem, readArg, returnStdcall);
			case 'vulkan-1':
				return this.dispatchVulkan(fn, cpu, mem, readArg, returnStdcall);
			default:
				return false;
		}
	}

	// =========================================================================
	// 1. dxgi.dll
	// =========================================================================
	private ensureDxgiVtables(mem: GuestMemory): {
		factory: number;
		adapter: number;
		swapChain: number;
	} {
		const dxgiObj = [
			'QueryInterface',
			'AddRef',
			'Release',
			'SetPrivateData',
			'SetPrivateDataInterface',
			'GetPrivateData',
			'GetParent',
		];
		const factoryMethods = [
			...dxgiObj,
			'EnumAdapters',
			'MakeWindowAssociation',
			'GetWindowAssociation',
			'CreateSwapChain',
			'CreateSoftwareAdapter',
			'EnumAdapters1',
			'IsCurrent',
			'IsWindowedStereoEnabled',
			'CreateSwapChainForHwnd',
		];
		const adapterMethods = [
			...dxgiObj,
			'EnumOutputs',
			'GetDesc',
			'CheckInterfaceSupport',
			'GetDesc1',
		];
		const swapChainMethods = [
			...dxgiObj,
			'GetDevice',
			'Present',
			'GetBuffer',
			'SetFullscreenState',
			'GetFullscreenState',
			'GetDesc',
			'ResizeBuffers',
			'ResizeTarget',
			'GetContainingOutput',
			'GetFrameStatistics',
			'GetLastPresentCount',
		];
		return {
			factory: this.registerComVtable(mem, 'dxgi.dll', 'IDXGIFactory', factoryMethods),
			adapter: this.registerComVtable(mem, 'dxgi.dll', 'IDXGIAdapter', adapterMethods),
			swapChain: this.registerComVtable(mem, 'dxgi.dll', 'IDXGISwapChain', swapChainMethods),
		};
	}

	private createDxgiSwapChain(mem: GuestMemory, pDesc: number, overrideHwnd = 0): DxgiSwapChainState {
		const vt = this.ensureDxgiVtables(mem);
		let width = this.defaultWidth;
		let height = this.defaultHeight;
		let format = 28; // DXGI_FORMAT_R8G8B8A8_UNORM
		let hwnd = overrideHwnd >>> 0;
		if (pDesc !== 0) {
			const dw = mem.readU32(pDesc + 0);
			const dh = mem.readU32(pDesc + 4);
			const df = mem.readU32(pDesc + 16);
			const h = mem.readU32(pDesc + 44);
			if (dw > 0 && dw <= 8192) width = dw;
			if (dh > 0 && dh <= 8192) height = dh;
			if (df !== 0) format = df;
			if (hwnd === 0 && h !== 0) hwnd = h >>> 0;
		}
		const addr = this.allocComObject(mem, vt.swapChain);
		const sc: DxgiSwapChainState = {
			addr,
			refCount: 1,
			hwnd,
			width,
			height,
			format,
			presentCount: 0,
			rgba: new Uint8Array(width * height * 4),
		};
		this.dxgiSwapChains.set(addr, sc);
		return sc;
	}

	private writeAdapterDesc(mem: GuestMemory, pDesc: number, isDesc1: boolean): void {
		const size = isDesc1 ? 296 : 292;
		mem.zero(pDesc, size);
		mem.writeWString(pDesc + 0, 'vibeOS WebGPU/ANGLE 3D Adapter', 128);
		mem.writeU32(pDesc + 256, 0x1414); // VendorId
		mem.writeU32(pDesc + 260, 0x008c); // DeviceId
		mem.writeU32(pDesc + 264, 0x0000); // SubSysId
		mem.writeU32(pDesc + 268, 1); // Revision
		mem.writeU32(pDesc + 272, 1024 * 1024 * 1024); // DedicatedVideoMemory (1024 MiB)
		mem.writeU32(pDesc + 276, 0); // DedicatedSystemMemory
		mem.writeU32(pDesc + 280, 512 * 1024 * 1024); // SharedSystemMemory (512 MiB)
		mem.writeU32(pDesc + 284, 1); // AdapterLuid.LowPart
		mem.writeU32(pDesc + 288, 0); // AdapterLuid.HighPart
		if (isDesc1) {
			mem.writeU32(pDesc + 292, 0); // Flags (DXGI_ADAPTER_FLAG_NONE)
		}
	}

	private dispatchDxgi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'CreateDXGIFactory':
			case 'CreateDXGIFactory1': {
				const ppFactory = readArg(cpu, 1);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				this.dxgiFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'CreateDXGIFactory2': {
				// (UINT Flags, REFIID riid, void **ppFactory)
				const ppFactory = readArg(cpu, 2);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				this.dxgiFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::QueryInterface':
			case 'IDXGIAdapter::QueryInterface':
			case 'IDXGISwapChain::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::AddRef':
			case 'IDXGIAdapter::AddRef':
			case 'IDXGISwapChain::AddRef': {
				const self = readArg(cpu, 0);
				const obj =
					this.dxgiFactories.get(self) ??
					this.dxgiAdapters.get(self) ??
					this.dxgiSwapChains.get(self);
				const rc = obj ? ++obj.refCount : 2;
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDXGIFactory::Release':
			case 'IDXGIAdapter::Release':
			case 'IDXGISwapChain::Release': {
				const self = readArg(cpu, 0);
				const obj =
					this.dxgiFactories.get(self) ??
					this.dxgiAdapters.get(self) ??
					this.dxgiSwapChains.get(self);
				const rc = obj ? Math.max(0, --obj.refCount) : 0;
				returnStdcall(cpu, rc, 1);
				return true;
			}
			case 'IDXGIFactory::SetPrivateData':
			case 'IDXGIAdapter::SetPrivateData':
			case 'IDXGISwapChain::SetPrivateData':
			case 'IDXGIFactory::GetPrivateData':
			case 'IDXGIAdapter::GetPrivateData':
			case 'IDXGISwapChain::GetPrivateData': {
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGIFactory::SetPrivateDataInterface':
			case 'IDXGIAdapter::SetPrivateDataInterface':
			case 'IDXGISwapChain::SetPrivateDataInterface':
			case 'IDXGIFactory::GetParent':
			case 'IDXGIAdapter::GetParent':
			case 'IDXGISwapChain::GetParent': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::EnumAdapters':
			case 'IDXGIFactory::EnumAdapters1': {
				const idx = readArg(cpu, 1) >>> 0;
				const ppAdapter = readArg(cpu, 2);
				if (idx > 0) {
					returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 3);
					return true;
				}
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.adapter);
				this.dxgiAdapters.set(addr, { addr, refCount: 1 });
				if (ppAdapter !== 0) mem.writeU32(ppAdapter, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::MakeWindowAssociation': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::GetWindowAssociation': {
				const pHwnd = readArg(cpu, 1);
				if (pHwnd !== 0) mem.writeU32(pHwnd, 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIFactory::CreateSwapChain': {
				// (this, pDevice, pDesc, ppSwapChain)
				const pDesc = readArg(cpu, 2);
				const ppSc = readArg(cpu, 3);
				const sc = this.createDxgiSwapChain(mem, pDesc);
				if (ppSc !== 0) mem.writeU32(ppSc, sc.addr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGIFactory::CreateSoftwareAdapter': {
				const ppAdapter = readArg(cpu, 2);
				const vt = this.ensureDxgiVtables(mem);
				const addr = this.allocComObject(mem, vt.adapter);
				this.dxgiAdapters.set(addr, { addr, refCount: 1 });
				if (ppAdapter !== 0) mem.writeU32(ppAdapter, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGIFactory::IsCurrent': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDXGIFactory::IsWindowedStereoEnabled': {
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'IDXGIFactory::CreateSwapChainForHwnd': {
				// (this, pDevice, hWnd, pDesc, pFullscreenDesc, pRestrictToOutput, ppSwapChain)
				const hwnd = readArg(cpu, 2);
				const pDesc = readArg(cpu, 3);
				const ppSc = readArg(cpu, 6);
				const sc = this.createDxgiSwapChain(mem, pDesc, hwnd);
				if (ppSc !== 0) mem.writeU32(ppSc, sc.addr);
				returnStdcall(cpu, S_OK, 7);
				return true;
			}
			case 'IDXGIAdapter::EnumOutputs': {
				returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 3);
				return true;
			}
			case 'IDXGIAdapter::GetDesc': {
				const pDesc = readArg(cpu, 1);
				if (pDesc !== 0) this.writeAdapterDesc(mem, pDesc, false);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIAdapter::GetDesc1': {
				const pDesc = readArg(cpu, 1);
				if (pDesc !== 0) this.writeAdapterDesc(mem, pDesc, true);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGIAdapter::CheckInterfaceSupport': {
				const pUmd = readArg(cpu, 2);
				if (pUmd !== 0) {
					mem.writeU32(pUmd, 0x0001_0000);
					mem.writeU32(pUmd + 4, 0x000a_0000);
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetDevice': {
				const ppDev = readArg(cpu, 2);
				if (ppDev !== 0) mem.writeU32(ppDev, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::Present': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				if (sc) {
					sc.presentCount++;
					this.emitPresent({
						api: 'dxgi',
						hwnd: sc.hwnd,
						surface: sc.addr,
						width: sc.width,
						height: sc.height,
						rgba: sc.rgba,
					});
				}
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetBuffer': {
				const ppSurface = readArg(cpu, 3);
				if (ppSurface !== 0) mem.writeU32(ppSurface, readArg(cpu, 0));
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'IDXGISwapChain::SetFullscreenState': {
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetFullscreenState': {
				const pFullscreen = readArg(cpu, 1);
				const ppTarget = readArg(cpu, 2);
				if (pFullscreen !== 0) mem.writeU32(pFullscreen, 0);
				if (ppTarget !== 0) mem.writeU32(ppTarget, 0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDXGISwapChain::GetDesc': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const pDesc = readArg(cpu, 1);
				if (sc && pDesc !== 0) {
					mem.zero(pDesc, 60);
					mem.writeU32(pDesc + 0, sc.width);
					mem.writeU32(pDesc + 4, sc.height);
					mem.writeU32(pDesc + 8, 60);
					mem.writeU32(pDesc + 12, 1);
					mem.writeU32(pDesc + 16, sc.format);
					mem.writeU32(pDesc + 28, 1); // SampleDesc.Count
					mem.writeU32(pDesc + 40, 2); // BufferCount
					mem.writeU32(pDesc + 44, sc.hwnd);
					mem.writeU32(pDesc + 48, 1); // Windowed
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGISwapChain::ResizeBuffers': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const width = readArg(cpu, 2);
				const height = readArg(cpu, 3);
				if (sc && width > 0 && height > 0 && width <= 8192 && height <= 8192) {
					sc.width = width;
					sc.height = height;
					sc.rgba = new Uint8Array(width * height * 4);
				}
				returnStdcall(cpu, S_OK, 6);
				return true;
			}
			case 'IDXGISwapChain::ResizeTarget':
			case 'IDXGISwapChain::GetFrameStatistics': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'IDXGISwapChain::GetContainingOutput': {
				returnStdcall(cpu, DXGI_ERROR_NOT_FOUND, 2);
				return true;
			}
			case 'IDXGISwapChain::GetLastPresentCount': {
				const sc = this.dxgiSwapChains.get(readArg(cpu, 0));
				const pCount = readArg(cpu, 1);
				if (pCount !== 0) mem.writeU32(pCount, sc?.presentCount ?? 0);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2a. libEGL.dll (ANGLE / WebGL / WebGPU bridge)
	// =========================================================================
	private getOrCreateEglDisplay(nativeDisplay: number): EglDisplayState {
		for (const dpy of this.eglDisplays.values()) {
			if (dpy.nativeDisplay === (nativeDisplay >>> 0)) return dpy;
		}
		const handle = this.allocHandle();
		const dpy: EglDisplayState = {
			handle,
			nativeDisplay: nativeDisplay >>> 0,
			initialized: false,
		};
		this.eglDisplays.set(handle, dpy);
		return dpy;
	}

	private dispatchEgl(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'eglGetDisplay': {
				const nativeDisplay = readArg(cpu, 0);
				const dpy = this.getOrCreateEglDisplay(nativeDisplay);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, dpy.handle, 1);
				return true;
			}
			case 'eglGetPlatformDisplay':
			case 'eglGetPlatformDisplayEXT': {
				const nativeDisplay = readArg(cpu, 1);
				const dpy = this.getOrCreateEglDisplay(nativeDisplay);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, dpy.handle, 3);
				return true;
			}
			case 'eglInitialize': {
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const pMajor = readArg(cpu, 1);
				const pMinor = readArg(cpu, 2);
				const dpy = this.eglDisplays.get(dpyHandle);
				if (!dpy) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, EGL_FALSE, 3);
					return true;
				}
				dpy.initialized = true;
				if (pMajor !== 0) mem.writeU32(pMajor, 1);
				if (pMinor !== 0) mem.writeU32(pMinor, 5);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 3);
				return true;
			}
			case 'eglGetConfigs': {
				// (dpy, configs, config_size, num_config)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const pConfigs = readArg(cpu, 1);
				const configSize = readArg(cpu, 2) | 0;
				const pNumConfig = readArg(cpu, 3);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (pConfigs !== 0 && configSize >= 1) {
					mem.writeU32(pConfigs, this.eglDefaultConfig);
				}
				if (pNumConfig !== 0) mem.writeU32(pNumConfig, 1);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglChooseConfig': {
				// (dpy, attrib_list, configs, config_size, num_config)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const pConfigs = readArg(cpu, 2);
				const configSize = readArg(cpu, 3) | 0;
				const pNumConfig = readArg(cpu, 4);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, EGL_FALSE, 5);
					return true;
				}
				if (pConfigs !== 0 && configSize >= 1) {
					mem.writeU32(pConfigs, this.eglDefaultConfig);
				}
				if (pNumConfig !== 0) mem.writeU32(pNumConfig, 1);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 5);
				return true;
			}
			case 'eglGetConfigAttrib': {
				// (dpy, config, attribute, value)
				const attribute = readArg(cpu, 2) >>> 0;
				const pValue = readArg(cpu, 3);
				let val = 0;
				switch (attribute) {
					case EGL_BUFFER_SIZE:
						val = 32;
						break;
					case EGL_RED_SIZE:
					case EGL_GREEN_SIZE:
					case EGL_BLUE_SIZE:
					case EGL_ALPHA_SIZE:
						val = 8;
						break;
					case EGL_DEPTH_SIZE:
						val = 24;
						break;
					case EGL_STENCIL_SIZE:
						val = 8;
						break;
					case EGL_CONFIG_ID:
						val = 1;
						break;
					case EGL_SURFACE_TYPE:
						val = EGL_WINDOW_BIT | EGL_PBUFFER_BIT;
						break;
					case EGL_RENDERABLE_TYPE:
					case EGL_CONFORMANT:
						val = EGL_OPENGL_ES2_BIT | EGL_OPENGL_ES3_BIT;
						break;
					case EGL_MAX_PBUFFER_WIDTH:
					case EGL_MAX_PBUFFER_HEIGHT:
						val = 4096;
						break;
					case EGL_NATIVE_VISUAL_ID:
					case EGL_SAMPLES:
					case EGL_SAMPLE_BUFFERS:
					default:
						val = 0;
						break;
				}
				if (pValue !== 0) mem.writeU32(pValue, val >>> 0);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglCreateWindowSurface': {
				// (dpy, config, win, attrib_list)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const hwnd = readArg(cpu, 2) >>> 0;
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const winSize = this.getWindowSize?.(hwnd);
				const width = Math.max(1, winSize?.width ?? this.defaultWidth);
				const height = Math.max(1, winSize?.height ?? this.defaultHeight);
				const handle = this.allocHandle();
				this.eglSurfaces.set(handle, {
					handle,
					display: dpyHandle,
					hwnd,
					isPbuffer: false,
					width,
					height,
					rgba: new Uint8Array(width * height * 4),
				});
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, handle, 4);
				return true;
			}
			case 'eglCreatePbufferSurface': {
				// (dpy, config, attrib_list)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const attribPtr = readArg(cpu, 2);
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, 0, 3);
					return true;
				}
				let width = this.defaultWidth;
				let height = this.defaultHeight;
				if (attribPtr !== 0) {
					for (let i = 0; i < 64; i++) {
						const k = mem.readU32(attribPtr + i * 8);
						if (k === EGL_NONE) break;
						const v = mem.readU32(attribPtr + i * 8 + 4);
						if (k === EGL_WIDTH && v > 0 && v <= 8192) width = v;
						if (k === EGL_HEIGHT && v > 0 && v <= 8192) height = v;
					}
				}
				const handle = this.allocHandle();
				this.eglSurfaces.set(handle, {
					handle,
					display: dpyHandle,
					hwnd: 0,
					isPbuffer: true,
					width,
					height,
					rgba: new Uint8Array(width * height * 4),
				});
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, handle, 3);
				return true;
			}
			case 'eglCreateContext': {
				// (dpy, config, share_context, attrib_list)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, 0, 4);
					return true;
				}
				const handle = this.allocHandle();
				this.eglContexts.set(handle, {
					handle,
					display: dpyHandle,
					clearColor: [0, 0, 0, 0],
					viewport: [0, 0, 0, 0],
					glError: GL_NO_ERROR,
				});
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, handle, 4);
				return true;
			}
			case 'eglMakeCurrent': {
				// (dpy, draw, read, ctx)
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const draw = readArg(cpu, 1) >>> 0;
				const read = readArg(cpu, 2) >>> 0;
				const ctxHandle = readArg(cpu, 3) >>> 0;
				if (!this.eglDisplays.has(dpyHandle)) {
					this.eglLastError = EGL_BAD_DISPLAY;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (ctxHandle !== 0 && !this.eglContexts.has(ctxHandle)) {
					this.eglLastError = EGL_BAD_CONTEXT;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				if (draw !== 0 && !this.eglSurfaces.has(draw)) {
					this.eglLastError = EGL_BAD_SURFACE;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				this.eglCurrentDisplay = dpyHandle;
				this.eglCurrentDrawSurface = draw;
				this.eglCurrentReadSurface = read;
				this.eglCurrentContext = ctxHandle;
				const ctx = this.eglContexts.get(ctxHandle);
				const surf = this.eglSurfaces.get(draw);
				if (ctx && surf && ctx.viewport[2] === 0 && ctx.viewport[3] === 0) {
					ctx.viewport = [0, 0, surf.width, surf.height];
				}
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglSwapBuffers': {
				// (dpy, surface)
				const surfHandle = readArg(cpu, 1) >>> 0;
				const surf = this.eglSurfaces.get(surfHandle) ?? this.eglSurfaces.get(this.eglCurrentDrawSurface);
				if (!surf) {
					this.eglLastError = EGL_BAD_SURFACE;
					returnStdcall(cpu, EGL_FALSE, 2);
					return true;
				}
				this.emitPresent({
					api: 'egl',
					hwnd: surf.hwnd,
					surface: surf.handle,
					width: surf.width,
					height: surf.height,
					rgba: surf.rgba,
				});
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglGetProcAddress': {
				const pName = readArg(cpu, 0);
				if (pName === 0) {
					returnStdcall(cpu, 0, 1);
					return true;
				}
				const procName = mem.readCString(pName, 256);
				const targetDll = procName.startsWith('egl') ? 'libEGL.dll' : 'libGLESv2.dll';
				const entry = this.imports.register(targetDll, procName);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, entry.thunkAddr, 1);
				return true;
			}
			case 'eglQueryString': {
				const name = readArg(cpu, 1) >>> 0;
				let text = '';
				switch (name) {
					case EGL_CLIENT_APIS:
						text = 'OpenGL_ES';
						break;
					case EGL_VENDOR:
						text = 'vibeOS ANGLE (WebGPU/WebGL Bridge)';
						break;
					case EGL_VERSION:
						text = '1.5 (ANGLE vibeOS)';
						break;
					case EGL_EXTENSIONS:
						text =
							'EGL_KHR_create_context EGL_KHR_surfaceless_context EGL_EXT_platform_base EGL_ANGLE_platform_angle';
						break;
					default:
						text = '';
						break;
				}
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, this.getStaticStringA(mem, text), 2);
				return true;
			}
			case 'eglGetError': {
				const err = this.eglLastError;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, err, 0);
				return true;
			}
			case 'eglDestroySurface': {
				const surfHandle = readArg(cpu, 1) >>> 0;
				this.eglSurfaces.delete(surfHandle);
				if (this.eglCurrentDrawSurface === surfHandle) this.eglCurrentDrawSurface = 0;
				if (this.eglCurrentReadSurface === surfHandle) this.eglCurrentReadSurface = 0;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglDestroyContext': {
				const ctxHandle = readArg(cpu, 1) >>> 0;
				this.eglContexts.delete(ctxHandle);
				if (this.eglCurrentContext === ctxHandle) this.eglCurrentContext = 0;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglTerminate': {
				const dpyHandle = readArg(cpu, 0) >>> 0;
				const dpy = this.eglDisplays.get(dpyHandle);
				if (dpy) dpy.initialized = false;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 1);
				return true;
			}
			case 'eglBindAPI': {
				this.eglCurrentApi = readArg(cpu, 0) >>> 0;
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 1);
				return true;
			}
			case 'eglQueryAPI': {
				returnStdcall(cpu, this.eglCurrentApi, 0);
				return true;
			}
			case 'eglSwapInterval': {
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 2);
				return true;
			}
			case 'eglQuerySurface': {
				const surf = this.eglSurfaces.get(readArg(cpu, 1) >>> 0);
				const attr = readArg(cpu, 2) >>> 0;
				const pVal = readArg(cpu, 3);
				if (!surf) {
					this.eglLastError = EGL_BAD_SURFACE;
					returnStdcall(cpu, EGL_FALSE, 4);
					return true;
				}
				let val = 0;
				if (attr === EGL_WIDTH) val = surf.width;
				else if (attr === EGL_HEIGHT) val = surf.height;
				if (pVal !== 0) mem.writeU32(pVal, val >>> 0);
				this.eglLastError = EGL_SUCCESS;
				returnStdcall(cpu, EGL_TRUE, 4);
				return true;
			}
			case 'eglGetCurrentContext': {
				returnStdcall(cpu, this.eglCurrentContext, 0);
				return true;
			}
			case 'eglGetCurrentDisplay': {
				returnStdcall(cpu, this.eglCurrentDisplay, 0);
				return true;
			}
			case 'eglGetCurrentSurface': {
				const which = readArg(cpu, 0) >>> 0;
				const h = which === EGL_READ ? this.eglCurrentReadSurface : this.eglCurrentDrawSurface;
				returnStdcall(cpu, h, 1);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 2b. libGLESv2.dll
	// =========================================================================
	private dispatchGlesv2(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'glGetString': {
				const name = readArg(cpu, 0) >>> 0;
				let text = '';
				switch (name) {
					case GL_VENDOR:
						text = 'Google Inc. (vibeOS WebGPU)';
						break;
					case GL_RENDERER:
						text = 'ANGLE (vibeOS WebGPU/ANGLE 3D Adapter, OpenGL ES 3.0)';
						break;
					case GL_VERSION:
						text = 'OpenGL ES 3.0 (ANGLE vibeOS)';
						break;
					case GL_SHADING_LANGUAGE_VERSION:
						text = 'OpenGL ES GLSL ES 3.00';
						break;
					case GL_EXTENSIONS:
						text = 'GL_OES_texture_float GL_OES_element_index_uint GL_EXT_color_buffer_float';
						break;
					default:
						text = '';
						break;
				}
				returnStdcall(cpu, this.getStaticStringA(mem, text), 1);
				return true;
			}
			case 'glGetIntegerv': {
				const pname = readArg(cpu, 0) >>> 0;
				const pData = readArg(cpu, 1);
				if (pData !== 0) {
					const ctx = this.eglContexts.get(this.eglCurrentContext);
					switch (pname) {
						case GL_VIEWPORT: {
							const vp = ctx?.viewport ?? [0, 0, this.defaultWidth, this.defaultHeight];
							mem.writeU32(pData + 0, vp[0] | 0);
							mem.writeU32(pData + 4, vp[1] | 0);
							mem.writeU32(pData + 8, vp[2] | 0);
							mem.writeU32(pData + 12, vp[3] | 0);
							break;
						}
						case GL_MAX_VIEWPORT_DIMS:
							mem.writeU32(pData + 0, 8192);
							mem.writeU32(pData + 4, 8192);
							break;
						case GL_MAX_TEXTURE_SIZE:
						case GL_MAX_RENDERBUFFER_SIZE:
							mem.writeU32(pData, 8192);
							break;
						case GL_MAX_VERTEX_ATTRIBS:
						case GL_MAX_TEXTURE_IMAGE_UNITS:
							mem.writeU32(pData, 16);
							break;
						case GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS:
							mem.writeU32(pData, 32);
							break;
						case GL_MAJOR_VERSION:
							mem.writeU32(pData, 3);
							break;
						case GL_MINOR_VERSION:
							mem.writeU32(pData, 0);
							break;
						case GL_RED_BITS:
						case GL_GREEN_BITS:
						case GL_BLUE_BITS:
						case GL_ALPHA_BITS:
						case GL_STENCIL_BITS:
							mem.writeU32(pData, 8);
							break;
						case GL_DEPTH_BITS:
							mem.writeU32(pData, 24);
							break;
						default:
							mem.writeU32(pData, 0);
							break;
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glViewport': {
				const x = readArg(cpu, 0) | 0;
				const y = readArg(cpu, 1) | 0;
				const width = Math.max(0, readArg(cpu, 2) | 0);
				const height = Math.max(0, readArg(cpu, 3) | 0);
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.viewport = [x, y, width, height];
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClearColor': {
				const r = clampByte(bitsToF32(readArg(cpu, 0)));
				const g = clampByte(bitsToF32(readArg(cpu, 1)));
				const b = clampByte(bitsToF32(readArg(cpu, 2)));
				const a = clampByte(bitsToF32(readArg(cpu, 3)));
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				if (ctx) {
					ctx.clearColor = [r, g, b, a];
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glClear': {
				const mask = readArg(cpu, 0) >>> 0;
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const surf = this.eglSurfaces.get(this.eglCurrentDrawSurface);
				if (ctx && surf && (mask & GL_COLOR_BUFFER_BIT) !== 0) {
					const [r, g, b, a] = ctx.clearColor;
					const buf = surf.rgba;
					for (let i = 0; i < buf.length; i += 4) {
						buf[i] = r;
						buf[i + 1] = g;
						buf[i + 2] = b;
						buf[i + 3] = a;
					}
				}
				returnStdcall(cpu, 0, 1);
				return true;
			}
			case 'glFlush':
			case 'glFinish': {
				returnStdcall(cpu, 0, 0);
				return true;
			}
			case 'glGetError': {
				const ctx = this.eglContexts.get(this.eglCurrentContext);
				const err = ctx ? ctx.glError : GL_NO_ERROR;
				if (ctx) ctx.glError = GL_NO_ERROR;
				returnStdcall(cpu, err, 0);
				return true;
			}
			case 'glGenFramebuffers':
			case 'glGenRenderbuffers':
			case 'glGenTextures':
			case 'glGenBuffers':
			case 'glGenVertexArrays':
			case 'glGenQueries':
			case 'glGenSamplers': {
				const n = Math.max(0, readArg(cpu, 0) | 0);
				const ids = readArg(cpu, 1) >>> 0;
				if (ids !== 0) {
					for (let i = 0; i < n; i++) {
						mem.writeU32(ids + i * 4, this.nextGlObjectId++);
					}
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCreateShader': {
				returnStdcall(cpu, this.nextGlObjectId++, 1);
				return true;
			}
			case 'glCreateProgram': {
				returnStdcall(cpu, this.nextGlObjectId++, 0);
				return true;
			}
			case 'glGetShaderiv':
			case 'glGetProgramiv': {
				const pname = readArg(cpu, 1) >>> 0;
				const params = readArg(cpu, 2) >>> 0;
				if (params !== 0) {
					// GL_COMPILE_STATUS (0x8b81), GL_LINK_STATUS (0x8b82), GL_VALIDATE_STATUS (0x8b83)
					const val = pname === 0x8b81 || pname === 0x8b82 || pname === 0x8b83 ? 1 : 0;
					mem.writeU32(params, val);
				}
				returnStdcall(cpu, 0, 3);
				return true;
			}
			case 'glGetShaderInfoLog':
			case 'glGetProgramInfoLog': {
				const maxLen = readArg(cpu, 1) | 0;
				const lengthPtr = readArg(cpu, 2) >>> 0;
				const infoLog = readArg(cpu, 3) >>> 0;
				if (lengthPtr !== 0) mem.writeU32(lengthPtr, 0);
				if (infoLog !== 0 && maxLen > 0) mem.writeU8(infoLog, 0);
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGetAttribLocation':
			case 'glGetUniformLocation': {
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glCheckFramebufferStatus': {
				returnStdcall(cpu, 0x8cd5 /* GL_FRAMEBUFFER_COMPLETE */, 1);
				return true;
			}
			case 'glGetShaderPrecisionFormat': {
				const rangePtr = readArg(cpu, 2) >>> 0;
				const precPtr = readArg(cpu, 3) >>> 0;
				if (rangePtr !== 0) {
					mem.writeU32(rangePtr, 127);
					mem.writeU32(rangePtr + 4, 127);
				}
				if (precPtr !== 0) {
					mem.writeU32(precPtr, 23);
				}
				returnStdcall(cpu, 0, 4);
				return true;
			}
			case 'glGetBooleanv': {
				const dataPtr = readArg(cpu, 1) >>> 0;
				if (dataPtr !== 0) mem.writeU8(dataPtr, 0);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetFloatv': {
				const pname = readArg(cpu, 0) >>> 0;
				const dataPtr = readArg(cpu, 1) >>> 0;
				if (dataPtr !== 0) {
					// GL_LINE_WIDTH (0x0b21)
					const val = pname === 0x0b21 ? 0x3f80_0000 : 0;
					mem.writeU32(dataPtr, val);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'glGetStringi': {
				returnStdcall(cpu, this.getStaticStringA(mem, ''), 2);
				return true;
			}
			case 'glIsBuffer':
			case 'glIsFramebuffer':
			case 'glIsProgram':
			case 'glIsRenderbuffer':
			case 'glIsShader':
			case 'glIsTexture':
			case 'glIsVertexArray': {
				const id = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, id !== 0 ? 1 : 0, 1);
				return true;
			}
			default: {
				const gles2Arity: Record<string, number> = {
					glActiveTexture: 1, glAttachShader: 2, glBindAttribLocation: 3,
					glBindBuffer: 2, glBindFramebuffer: 2, glBindRenderbuffer: 2, glBindTexture: 2,
					glBindVertexArray: 1, glBlendColor: 4, glBlendEquation: 1, glBlendEquationSeparate: 2,
					glBlendFunc: 2, glBlendFuncSeparate: 4, glBufferData: 4, glBufferSubData: 4,
					glCheckFramebufferStatus: 1, glClear: 1, glClearColor: 4, glClearDepthf: 1,
					glClearStencil: 1, glColorMask: 4, glCompileShader: 1,
					glCompressedTexImage2D: 8, glCompressedTexSubImage2D: 9,
					glCopyTexImage2D: 8, glCopyTexSubImage2D: 8,
					glCreateProgram: 0, glCreateShader: 1, glCullFace: 1,
					glDeleteBuffers: 2, glDeleteFramebuffers: 2, glDeleteProgram: 1,
					glDeleteRenderbuffers: 2, glDeleteShader: 1, glDeleteTextures: 2,
					glDeleteVertexArrays: 2, glDepthFunc: 1, glDepthMask: 1, glDepthRangef: 2,
					glDetachShader: 2, glDisable: 1, glDisableVertexAttribArray: 1,
					glDrawArrays: 3, glDrawArraysInstanced: 4, glDrawBuffers: 2,
					glDrawElements: 4, glDrawElementsInstanced: 5,
					glEnable: 1, glEnableVertexAttribArray: 1, glFinish: 0, glFlush: 0,
					glFramebufferRenderbuffer: 4, glFramebufferTexture2D: 5, glFrontFace: 1,
					glGenBuffers: 2, glGenerateMipmap: 1, glGenFramebuffers: 2, glGenQueries: 2,
					glGenRenderbuffers: 2, glGenSamplers: 2, glGenTextures: 2, glGenVertexArrays: 2,
					glGetActiveAttrib: 7, glGetActiveUniform: 7, glGetAttachedShaders: 4,
					glGetAttribLocation: 2, glGetBooleanv: 2, glGetBufferParameteriv: 3,
					glGetError: 0, glGetFloatv: 2, glGetFramebufferAttachmentParameteriv: 4,
					glGetIntegerv: 2, glGetProgramiv: 3, glGetProgramInfoLog: 4,
					glGetRenderbufferParameteriv: 3, glGetShaderiv: 3, glGetShaderInfoLog: 4,
					glGetShaderPrecisionFormat: 4, glGetShaderSource: 4, glGetString: 1, glGetStringi: 2,
					glGetTexParameterfv: 3, glGetTexParameteriv: 3, glGetUniformfv: 3, glGetUniformiv: 3,
					glGetUniformLocation: 2, glGetVertexAttribfv: 3, glGetVertexAttribiv: 3,
					glGetVertexAttribPointerv: 3, glHint: 2, glIsBuffer: 1, glIsEnabled: 1,
					glIsFramebuffer: 1, glIsProgram: 1, glIsRenderbuffer: 1, glIsShader: 1,
					glIsTexture: 1, glIsVertexArray: 1, glLineWidth: 1, glLinkProgram: 1,
					glMapBufferRange: 4, glPixelStorei: 2, glPolygonOffset: 2,
					glReadBuffer: 1, glReadPixels: 7, glReleaseShaderCompiler: 0,
					glRenderbufferStorage: 4, glRenderbufferStorageMultisample: 5,
					glSampleCoverage: 2, glScissor: 4, glShaderBinary: 5, glShaderSource: 4,
					glStencilFunc: 3, glStencilFuncSeparate: 4, glStencilMask: 1, glStencilMaskSeparate: 2,
					glStencilOp: 3, glStencilOpSeparate: 4,
					glTexImage2D: 9, glTexImage3D: 10, glTexParameterf: 3, glTexParameterfv: 3,
					glTexParameteri: 3, glTexParameteriv: 3, glTexStorage2D: 5,
					glTexSubImage2D: 9, glTexSubImage3D: 11,
					glUniform1f: 2, glUniform1fv: 3, glUniform1i: 2, glUniform1iv: 3,
					glUniform2f: 3, glUniform2fv: 3, glUniform2i: 3, glUniform2iv: 3,
					glUniform3f: 4, glUniform3fv: 3, glUniform3i: 4, glUniform3iv: 3,
					glUniform4f: 5, glUniform4fv: 3, glUniform4i: 5, glUniform4iv: 3,
					glUniformMatrix2fv: 4, glUniformMatrix3fv: 4, glUniformMatrix4fv: 4,
					glUnmapBuffer: 1, glUseProgram: 1, glValidateProgram: 1,
					glVertexAttrib1f: 2, glVertexAttrib1fv: 2, glVertexAttrib2f: 3, glVertexAttrib2fv: 2,
					glVertexAttrib3f: 4, glVertexAttrib3fv: 2, glVertexAttrib4f: 5, glVertexAttrib4fv: 2,
					glVertexAttribDivisor: 2, glVertexAttribPointer: 6, glViewport: 4,
					glBlitFramebuffer: 10, glBindSampler: 2, glSamplerParameteri: 3, glSamplerParameterf: 3,
					glDeleteQueries: 2, glDeleteSamplers: 2, glBeginQuery: 2, glEndQuery: 1,
					glGetQueryObjectuiv: 3, glInvalidateFramebuffer: 3,
				};
				if (fn in gles2Arity) {
					returnStdcall(cpu, 0, gles2Arity[fn]);
					return true;
				}
				return false;
			}
		}
	}

	// =========================================================================
	// 3a. d2d1.dll
	// =========================================================================
	private ensureD2d1Vtable(mem: GuestMemory): number {
		const methods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'ReloadSystemMetrics',
			'GetDesktopDpi',
			'CreateRectangleGeometry',
			'CreateRoundedRectangleGeometry',
			'CreateEllipseGeometry',
			'CreateGeometryGroup',
			'CreateTransformedGeometry',
			'CreatePathGeometry',
			'CreateStrokeStyle',
			'CreateDrawingStateBlock',
			'CreateWicBitmapRenderTarget',
			'CreateHwndRenderTarget',
			'CreateDxgiSurfaceRenderTarget',
			'CreateDCRenderTarget',
		];
		return this.registerComVtable(mem, 'd2d1.dll', 'ID2D1Factory', methods);
	}

	private dispatchD2d1(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'D2D1CreateFactory': {
				// (factoryType, riid, pFactoryOptions, ppIFactory)
				const ppFactory = readArg(cpu, 3);
				const vtable = this.ensureD2d1Vtable(mem);
				const addr = this.allocComObject(mem, vtable);
				this.d2dFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'ID2D1Factory::QueryInterface': {
				const self = readArg(cpu, 0);
				const ppv = readArg(cpu, 2);
				if (ppv !== 0) mem.writeU32(ppv, self);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'ID2D1Factory::AddRef': {
				const obj = this.d2dFactories.get(readArg(cpu, 0));
				returnStdcall(cpu, obj ? ++obj.refCount : 2, 1);
				return true;
			}
			case 'ID2D1Factory::Release': {
				const obj = this.d2dFactories.get(readArg(cpu, 0));
				returnStdcall(cpu, obj ? Math.max(0, --obj.refCount) : 0, 1);
				return true;
			}
			case 'ID2D1Factory::ReloadSystemMetrics': {
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'ID2D1Factory::GetDesktopDpi': {
				// (this, float* dpiX, float* dpiY)
				const pDpiX = readArg(cpu, 1);
				const pDpiY = readArg(cpu, 2);
				if (pDpiX !== 0) mem.writeF32(pDpiX, 96.0);
				if (pDpiY !== 0) mem.writeF32(pDpiY, 96.0);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 3b. dwrite.dll
	// =========================================================================
	private ensureDwriteVtables(mem: GuestMemory): {
		factory: number;
		fontCollection: number;
	} {
		const factoryMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetSystemFontCollection',
			'CreateCustomFontCollection',
			'RegisterFontCollectionLoader',
			'UnregisterFontCollectionLoader',
			'CreateFontFileReference',
			'CreateCustomFontFileReference',
			'CreateFontFace',
			'CreateRenderingParams',
			'CreateMonitorRenderingParams',
			'CreateCustomRenderingParams',
			'RegisterFontFileLoader',
			'UnregisterFontFileLoader',
			'CreateTextFormat',
			'CreateTypography',
			'GetGdiInterop',
			'CreateTextLayout',
			'CreateGdiCompatibleTextLayout',
			'CreateEllipsisTrimmingSign',
			'CreateTextAnalyzer',
			'CreateNumberSubstitution',
			'CreateGlyphRunAnalysis',
		];
		const fontCollectionMethods = [
			'QueryInterface',
			'AddRef',
			'Release',
			'GetFontFamilyCount',
			'GetFontFamily',
			'FindFamilyName',
			'GetFontFromFontFace',
		];
		return {
			factory: this.registerComVtable(mem, 'dwrite.dll', 'IDWriteFactory', factoryMethods),
			fontCollection: this.registerComVtable(
				mem,
				'dwrite.dll',
				'IDWriteFontCollection',
				fontCollectionMethods,
			),
		};
	}

	private dispatchDwrite(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'DWriteCreateFactory': {
				// (factoryType, iid, factory)
				const ppFactory = readArg(cpu, 2);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.factory);
				this.dwriteFactories.set(addr, { addr, refCount: 1 });
				if (ppFactory !== 0) mem.writeU32(ppFactory, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFactory::QueryInterface':
			case 'IDWriteFontCollection::QueryInterface': {
				const self = readArg(cpu, 0);
				const riid = readArg(cpu, 1) >>> 0;
				const ppv = readArg(cpu, 2);
				// Only succeed for IUnknown or the base v1 interface; return E_NOINTERFACE
				// for IDWriteFactory1/2/3/4/5 so callers (e.g. Skia) do not invoke vtable
				// slots beyond the v1 vtable.
				let matches = false;
				if (riid !== 0) {
					const d1 = mem.readU32(riid) >>> 0;
					const d2 = mem.readU16(riid + 4);
					const d3 = mem.readU16(riid + 6);
					const isIUnknown = d1 === 0x00000000 && d2 === 0x0000 && d3 === 0x0000;
					const isFactory1 = d1 === 0xb859ee5a && d2 === 0xd838 && d3 === 0x4b5b;
					const isFontColl = d1 === 0xa84cee02 && d2 === 0x3eea && d3 === 0x4eee;
					matches =
						isIUnknown ||
						(fn === 'IDWriteFactory::QueryInterface' && isFactory1) ||
						(fn === 'IDWriteFontCollection::QueryInterface' && isFontColl);
				}
				if (matches) {
					if (ppv !== 0) mem.writeU32(ppv, self);
					returnStdcall(cpu, S_OK, 3);
				} else {
					if (ppv !== 0) mem.writeU32(ppv, 0);
					returnStdcall(cpu, 0x80004002 /* E_NOINTERFACE */, 3);
				}
				return true;
			}
			case 'IDWriteFactory::AddRef':
			case 'IDWriteFontCollection::AddRef': {
				const self = readArg(cpu, 0);
				const obj = this.dwriteFactories.get(self) ?? this.dwriteFontCollections.get(self);
				returnStdcall(cpu, obj ? ++obj.refCount : 2, 1);
				return true;
			}
			case 'IDWriteFactory::Release':
			case 'IDWriteFontCollection::Release': {
				const self = readArg(cpu, 0);
				const obj = this.dwriteFactories.get(self) ?? this.dwriteFontCollections.get(self);
				returnStdcall(cpu, obj ? Math.max(0, --obj.refCount) : 0, 1);
				return true;
			}
			case 'IDWriteFactory::GetGdiInterop': {
				// (this, IDWriteGdiInterop **gdiInterop)
				const ppInterop = readArg(cpu, 1);
				if (ppInterop !== 0) mem.writeU32(ppInterop, 0);
				returnStdcall(cpu, 0x80004001 /* E_NOTIMPL */, 2);
				return true;
			}
			case 'IDWriteFactory::GetSystemFontCollection': {
				// (this, IDWriteFontCollection **fontCollection, BOOL checkForUpdates)
				const ppCollection = readArg(cpu, 1);
				const vt = this.ensureDwriteVtables(mem);
				const addr = this.allocComObject(mem, vt.fontCollection);
				this.dwriteFontCollections.set(addr, { addr, refCount: 1 });
				if (ppCollection !== 0) mem.writeU32(ppCollection, addr);
				returnStdcall(cpu, S_OK, 3);
				return true;
			}
			case 'IDWriteFontCollection::GetFontFamilyCount': {
				returnStdcall(cpu, 1, 1);
				return true;
			}
			case 'IDWriteFontCollection::FindFamilyName': {
				const pIndex = readArg(cpu, 2);
				const pExists = readArg(cpu, 3);
				if (pIndex !== 0) mem.writeU32(pIndex, 0);
				if (pExists !== 0) mem.writeU32(pExists, 1);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 4. dwmapi.dll
	// =========================================================================
	private dispatchDwmapi(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'DwmIsCompositionEnabled': {
				const pfEnabled = readArg(cpu, 0);
				if (pfEnabled !== 0) mem.writeU32(pfEnabled, 1);
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'DwmExtendFrameIntoClientArea': {
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'DwmFlush': {
				returnStdcall(cpu, S_OK, 0);
				return true;
			}
			case 'DwmSetWindowAttribute': {
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'DwmGetWindowAttribute': {
				const pvAttr = readArg(cpu, 2);
				const cbAttr = readArg(cpu, 3) >>> 0;
				if (pvAttr !== 0 && cbAttr > 0 && cbAttr <= 4096) {
					mem.zero(pvAttr, cbAttr);
				}
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'DwmGetCompositionTimingInfo': {
				const pTimingInfo = readArg(cpu, 1);
				if (pTimingInfo !== 0) {
					const cbSize = mem.readU32(pTimingInfo);
					const total = cbSize >= 24 && cbSize <= 512 ? cbSize : 292;
					if (total > 4) mem.zero(pTimingInfo + 4, total - 4);
					mem.writeU32(pTimingInfo + 4, 60); // rateRefresh.uiNumerator
					mem.writeU32(pTimingInfo + 8, 1); // rateRefresh.uiDenominator
					if (total >= 24) {
						mem.writeU32(pTimingInfo + 16, 60); // rateCompose.uiNumerator
						mem.writeU32(pTimingInfo + 20, 1); // rateCompose.uiDenominator
					}
				}
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 5. shcore.dll
	// =========================================================================
	private dispatchShcore(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'SetProcessDpiAwareness': {
				this.processDpiAwareness = readArg(cpu, 0) >>> 0;
				returnStdcall(cpu, S_OK, 1);
				return true;
			}
			case 'GetProcessDpiAwareness': {
				const pValue = readArg(cpu, 1);
				if (pValue !== 0) mem.writeU32(pValue, this.processDpiAwareness);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			case 'GetDpiForMonitor': {
				// (hmonitor, dpiType, dpiX, dpiY)
				const pDpiX = readArg(cpu, 2);
				const pDpiY = readArg(cpu, 3);
				if (pDpiX !== 0) mem.writeU32(pDpiX, 96);
				if (pDpiY !== 0) mem.writeU32(pDpiY, 96);
				returnStdcall(cpu, S_OK, 4);
				return true;
			}
			case 'GetScaleFactorForMonitor': {
				const pScale = readArg(cpu, 1);
				if (pScale !== 0) mem.writeU32(pScale, 100);
				returnStdcall(cpu, S_OK, 2);
				return true;
			}
			default:
				return false;
		}
	}

	// =========================================================================
	// 6. vulkan-1.dll
	// =========================================================================
	private dispatchVulkan(
		fn: string,
		cpu: X86Cpu,
		mem: GuestMemory,
		readArg: ReadArgFn,
		returnStdcall: ReturnStdcallFn,
	): boolean {
		switch (fn) {
			case 'vkGetInstanceProcAddr': {
				// (VkInstance instance, const char* pName)
				const pName = readArg(cpu, 1);
				if (pName === 0) {
					returnStdcall(cpu, 0, 2);
					return true;
				}
				const procName = mem.readCString(pName, 256);
				const entry = this.imports.register('vulkan-1.dll', procName);
				returnStdcall(cpu, entry.thunkAddr, 2);
				return true;
			}
			case 'vkCreateInstance': {
				// (pCreateInfo, pAllocator, pInstance)
				const pInstance = readArg(cpu, 2);
				const handle = this.allocHandle();
				this.vkInstances.add(handle);
				if (pInstance !== 0) mem.writeU32(pInstance, handle);
				returnStdcall(cpu, VK_SUCCESS, 3);
				return true;
			}
			case 'vkDestroyInstance': {
				const instance = readArg(cpu, 0) >>> 0;
				this.vkInstances.delete(instance);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'vkEnumeratePhysicalDevices': {
				// (instance, pPhysicalDeviceCount, pPhysicalDevices)
				const pCount = readArg(cpu, 1);
				const pDevices = readArg(cpu, 2);
				if (pCount === 0) {
					returnStdcall(cpu, E_INVALIDARG, 3);
					return true;
				}
				if (pDevices === 0) {
					mem.writeU32(pCount, 1);
					returnStdcall(cpu, VK_SUCCESS, 3);
					return true;
				}
				const capacity = mem.readU32(pCount);
				if (capacity < 1) {
					mem.writeU32(pCount, 0);
					returnStdcall(cpu, VK_INCOMPLETE, 3);
					return true;
				}
				mem.writeU32(pDevices, this.vkPhysicalDevice);
				mem.writeU32(pCount, 1);
				returnStdcall(cpu, VK_SUCCESS, 3);
				return true;
			}
			case 'vkGetPhysicalDeviceProperties': {
				// (physicalDevice, pProperties)
				const pProps = readArg(cpu, 1);
				if (pProps !== 0) {
					mem.zero(pProps, 824);
					mem.writeU32(pProps + 0, VK_API_VERSION_1_3);
					mem.writeU32(pProps + 4, 1); // driverVersion
					mem.writeU32(pProps + 8, 0x1414); // vendorID
					mem.writeU32(pProps + 12, 0x0001); // deviceID
					mem.writeU32(pProps + 16, VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU);
					mem.writeCString(pProps + 20, 'vibeOS WebGPU Vulkan 1.3 Bridge', 256);
				}
				returnStdcall(cpu, 0, 2);
				return true;
			}
			case 'vkCreateDevice': {
				// (physicalDevice, pCreateInfo, pAllocator, pDevice)
				const pDevice = readArg(cpu, 3);
				const handle = this.allocHandle();
				this.vkDevices.add(handle);
				if (pDevice !== 0) mem.writeU32(pDevice, handle);
				returnStdcall(cpu, VK_SUCCESS, 4);
				return true;
			}
			case 'vkDestroyDevice': {
				const device = readArg(cpu, 0) >>> 0;
				this.vkDevices.delete(device);
				returnStdcall(cpu, 0, 2);
				return true;
			}
			default:
				return false;
		}
	}
}
