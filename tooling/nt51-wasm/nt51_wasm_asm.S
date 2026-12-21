# Native WebAssembly (wasm32) replacements for NT5.1 x86 inline __asm routines.
# Assembled directly with: clang-19 --target=wasm32-unknown-unknown -c nt51_wasm_asm.S

	.text
	.file	"nt51_wasm_asm.S"

	.section	.text.Int64ShllMod32,"",@
	.globl	Int64ShllMod32
	.type	Int64ShllMod32,@function
Int64ShllMod32:
	.functype	Int64ShllMod32 (i64, i32) -> (i64)
	local.get	0
	local.get	1
	i32.const	31
	i32.and
	i64.extend_i32_u
	i64.shl
	end_function

	.section	.text.Int64ShraMod32,"",@
	.globl	Int64ShraMod32
	.type	Int64ShraMod32,@function
Int64ShraMod32:
	.functype	Int64ShraMod32 (i64, i32) -> (i64)
	local.get	0
	local.get	1
	i32.const	31
	i32.and
	i64.extend_i32_u
	i64.shr_s
	end_function

	.section	.text.Int64ShrlMod32,"",@
	.globl	Int64ShrlMod32
	.type	Int64ShrlMod32,@function
Int64ShrlMod32:
	.functype	Int64ShrlMod32 (i64, i32) -> (i64)
	local.get	0
	local.get	1
	i32.const	31
	i32.and
	i64.extend_i32_u
	i64.shr_u
	end_function

	.section	.text.NtCurrentTeb,"",@
	.globl	NtCurrentTeb
	.type	NtCurrentTeb,@function
NtCurrentTeb:
	.functype	NtCurrentTeb () -> (i32)
	i32.const	0
	i32.load	__nt51_teb
	end_function

	.section	.text.NtSetCurrentTeb,"",@
	.globl	NtSetCurrentTeb
	.type	NtSetCurrentTeb,@function
NtSetCurrentTeb:
	.functype	NtSetCurrentTeb (i32) -> ()
	i32.const	0
	local.get	0
	i32.store	__nt51_teb
	end_function

	.section	.text.GetCurrentFiber,"",@
	.globl	GetCurrentFiber
	.type	GetCurrentFiber,@function
GetCurrentFiber:
	.functype	GetCurrentFiber () -> (i32)
	i32.const	0
	i32.load	__nt51_fiber
	end_function

	.section	.text.SetCurrentFiber,"",@
	.globl	SetCurrentFiber
	.type	SetCurrentFiber,@function
SetCurrentFiber:
	.functype	SetCurrentFiber (i32) -> ()
	i32.const	0
	local.get	0
	i32.store	__nt51_fiber
	end_function

	.section	.text.GetFiberData,"",@
	.globl	GetFiberData
	.type	GetFiberData,@function
GetFiberData:
	.functype	GetFiberData () -> (i32)
	i32.const	0
	i32.load	__nt51_fiber
	i32.eqz
	if	i32
		i32.const	0
	else
		i32.const	0
		i32.load	__nt51_fiber
		i32.load	0
	end_if
	end_function

	.section	.text.RtlInterlockedSetBitsDiscardReturn,"",@
	.globl	RtlInterlockedSetBitsDiscardReturn
	.type	RtlInterlockedSetBitsDiscardReturn,@function
RtlInterlockedSetBitsDiscardReturn:
	.functype	RtlInterlockedSetBitsDiscardReturn (i32, i32) -> ()
	local.get	0
	local.get	0
	i32.load	0
	local.get	1
	i32.or
	i32.store	0
	end_function

	.section	.text.RtlInterlockedAndBitsDiscardReturn,"",@
	.globl	RtlInterlockedAndBitsDiscardReturn
	.type	RtlInterlockedAndBitsDiscardReturn,@function
RtlInterlockedAndBitsDiscardReturn:
	.functype	RtlInterlockedAndBitsDiscardReturn (i32, i32) -> ()
	local.get	0
	local.get	0
	i32.load	0
	local.get	1
	i32.and
	i32.store	0
	end_function

	.section	.text.NtGetTickCount,"",@
	.globl	NtGetTickCount
	.type	NtGetTickCount,@function
NtGetTickCount:
	.functype	NtGetTickCount () -> (i32)
	i32.const	0
	i32.load	__nt51_tick_low
	i64.extend_i32_u
	i32.const	0
	i32.load	__nt51_tick_mul
	i64.extend_i32_u
	i64.mul
	i64.const	24
	i64.shr_u
	i32.wrap_i64
	end_function

	.section	.text.NtSetTickCount,"",@
	.globl	NtSetTickCount
	.type	NtSetTickCount,@function
NtSetTickCount:
	.functype	NtSetTickCount (i32, i32) -> ()
	i32.const	0
	local.get	0
	i32.store	__nt51_tick_low
	i32.const	0
	local.get	1
	i32.store	__nt51_tick_mul
	end_function

	.section	.text.CComStdCallThunkHelper,"",@
	.globl	CComStdCallThunkHelper
	.type	CComStdCallThunkHelper,@function
CComStdCallThunkHelper:
	.functype	CComStdCallThunkHelper () -> ()
	end_function

	.section	.data.__nt51_teb,"",@
	.globl	__nt51_teb
	.p2align	2
__nt51_teb:
	.int32	0
	.size	__nt51_teb, 4

	.section	.data.__nt51_fiber,"",@
	.globl	__nt51_fiber
	.p2align	2
__nt51_fiber:
	.int32	0
	.size	__nt51_fiber, 4

	.section	.data.__nt51_tick_low,"",@
	.globl	__nt51_tick_low
	.p2align	2
__nt51_tick_low:
	.int32	0
	.size	__nt51_tick_low, 4

	.section	.data.__nt51_tick_mul,"",@
	.globl	__nt51_tick_mul
	.p2align	2
__nt51_tick_mul:
	.int32	0x0fa00000
	.size	__nt51_tick_mul, 4
