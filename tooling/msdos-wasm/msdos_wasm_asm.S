# Native WebAssembly (wasm32) replacements for MS-DOS 16-bit x86 / BIOS / far-pointer helpers.
# Assembled directly with: clang-19 --target=wasm32-unknown-unknown -c msdos_wasm_asm.S

	.text
	.file	"msdos_wasm_asm.S"

	# __msdos_mk_fp(seg, off) -> linear 32-bit pseudo-address ((seg << 4) + (off & 0xffff))
	.section	.text.__msdos_mk_fp,"",@
	.globl	__msdos_mk_fp
	.type	__msdos_mk_fp,@function
__msdos_mk_fp:
	.functype	__msdos_mk_fp (i32, i32) -> (i32)
	local.get	0
	i32.const	0xffff
	i32.and
	i32.const	4
	i32.shl
	local.get	1
	i32.const	0xffff
	i32.and
	i32.add
	end_function

	# __msdos_fp_seg(ptr) -> (ptr >> 4) & 0xffff
	.section	.text.__msdos_fp_seg,"",@
	.globl	__msdos_fp_seg
	.type	__msdos_fp_seg,@function
__msdos_fp_seg:
	.functype	__msdos_fp_seg (i32) -> (i32)
	local.get	0
	i32.const	4
	i32.shr_u
	i32.const	0xffff
	i32.and
	end_function

	# __msdos_fp_off(ptr) -> ptr & 0x0f
	.section	.text.__msdos_fp_off,"",@
	.globl	__msdos_fp_off
	.type	__msdos_fp_off,@function
__msdos_fp_off:
	.functype	__msdos_fp_off (i32) -> (i32)
	local.get	0
	i32.const	0x0f
	i32.and
	end_function

	# __msdos_pack_far(seg, off) -> (seg << 16) | (off & 0xffff)
	.section	.text.__msdos_pack_far,"",@
	.globl	__msdos_pack_far
	.type	__msdos_pack_far,@function
__msdos_pack_far:
	.functype	__msdos_pack_far (i32, i32) -> (i32)
	local.get	0
	i32.const	16
	i32.shl
	local.get	1
	i32.const	0xffff
	i32.and
	i32.or
	end_function

	# __msdos_get_irq_enabled() -> i32
	.section	.text.__msdos_get_irq_enabled,"",@
	.globl	__msdos_get_irq_enabled
	.type	__msdos_get_irq_enabled,@function
__msdos_get_irq_enabled:
	.functype	__msdos_get_irq_enabled () -> (i32)
	i32.const	0
	i32.load	__msdos_if_flag
	end_function

	# _enable() / sti
	.section	.text._enable,"",@
	.globl	_enable
	.type	_enable,@function
_enable:
	.functype	_enable () -> ()
	i32.const	0
	i32.const	1
	i32.store	__msdos_if_flag
	end_function

	# _disable() / cli
	.section	.text._disable,"",@
	.globl	_disable
	.type	_disable,@function
_disable:
	.functype	_disable () -> ()
	i32.const	0
	i32.const	0
	i32.store	__msdos_if_flag
	end_function

	# __msdos_set_regs_ds(ds), __msdos_get_regs_ds()
	.section	.text.__msdos_set_regs_ds,"",@
	.globl	__msdos_set_regs_ds
	.type	__msdos_set_regs_ds,@function
__msdos_set_regs_ds:
	.functype	__msdos_set_regs_ds (i32) -> ()
	i32.const	0
	local.get	0
	i32.const	0xffff
	i32.and
	i32.store	__msdos_ds_reg
	end_function

	.section	.text.__msdos_get_regs_ds,"",@
	.globl	__msdos_get_regs_ds
	.type	__msdos_get_regs_ds,@function
__msdos_get_regs_ds:
	.functype	__msdos_get_regs_ds () -> (i32)
	i32.const	0
	i32.load	__msdos_ds_reg
	end_function

	# __msdos_set_regs_es(es), __msdos_get_regs_es()
	.section	.text.__msdos_set_regs_es,"",@
	.globl	__msdos_set_regs_es
	.type	__msdos_set_regs_es,@function
__msdos_set_regs_es:
	.functype	__msdos_set_regs_es (i32) -> ()
	i32.const	0
	local.get	0
	i32.const	0xffff
	i32.and
	i32.store	__msdos_es_reg
	end_function

	.section	.text.__msdos_get_regs_es,"",@
	.globl	__msdos_get_regs_es
	.type	__msdos_get_regs_es,@function
__msdos_get_regs_es:
	.functype	__msdos_get_regs_es () -> (i32)
	i32.const	0
	i32.load	__msdos_es_reg
	end_function

	# outp(port, val) -> stores low byte in virtual port table (256 slots)
	.section	.text.outp,"",@
	.globl	outp
	.type	outp,@function
outp:
	.functype	outp (i32, i32) -> (i32)
	local.get	0
	i32.const	0xff
	i32.and
	local.get	1
	i32.const	0xff
	i32.and
	i32.store8	__msdos_io_ports
	local.get	1
	i32.const	0xff
	i32.and
	end_function

	# inp(port) -> reads byte from virtual port table
	.section	.text.inp,"",@
	.globl	inp
	.type	inp,@function
inp:
	.functype	inp (i32) -> (i32)
	local.get	0
	i32.const	0xff
	i32.and
	i32.load8_u	__msdos_io_ports
	end_function

	# __msdos_ror8(val, shift)
	.section	.text.__msdos_ror8,"",@
	.globl	__msdos_ror8
	.type	__msdos_ror8,@function
__msdos_ror8:
	.functype	__msdos_ror8 (i32, i32) -> (i32)
	local.get	0
	i32.const	0xff
	i32.and
	local.get	1
	i32.const	7
	i32.and
	i32.shr_u
	local.get	0
	i32.const	0xff
	i32.and
	i32.const	8
	local.get	1
	i32.const	7
	i32.and
	i32.sub
	i32.shl
	i32.or
	i32.const	0xff
	i32.and
	end_function

	# __msdos_rol8(val, shift)
	.section	.text.__msdos_rol8,"",@
	.globl	__msdos_rol8
	.type	__msdos_rol8,@function
__msdos_rol8:
	.functype	__msdos_rol8 (i32, i32) -> (i32)
	local.get	0
	i32.const	0xff
	i32.and
	local.get	1
	i32.const	7
	i32.and
	i32.shl
	local.get	0
	i32.const	0xff
	i32.and
	i32.const	8
	local.get	1
	i32.const	7
	i32.and
	i32.sub
	i32.shr_u
	i32.or
	i32.const	0xff
	i32.and
	end_function

	# __msdos_peekb(addr) / __msdos_pokeb(addr, val)
	.section	.text.__msdos_peekb,"",@
	.globl	__msdos_peekb
	.type	__msdos_peekb,@function
__msdos_peekb:
	.functype	__msdos_peekb (i32) -> (i32)
	local.get	0
	i32.load8_u	0
	end_function

	.section	.text.__msdos_pokeb,"",@
	.globl	__msdos_pokeb
	.type	__msdos_pokeb,@function
__msdos_pokeb:
	.functype	__msdos_pokeb (i32, i32) -> ()
	local.get	0
	local.get	1
	i32.store8	0
	end_function

	# __msdos_get_version() -> 0x0004 (MS-DOS 4.00)
	.section	.text.__msdos_get_version,"",@
	.globl	__msdos_get_version
	.type	__msdos_get_version,@function
__msdos_get_version:
	.functype	__msdos_get_version () -> (i32)
	i32.const	0x0004
	end_function

	# __msdos_muldiv16(a, b, c) -> (a * b) / c (unsigned 32-bit intermediate)
	.section	.text.__msdos_muldiv16,"",@
	.globl	__msdos_muldiv16
	.type	__msdos_muldiv16,@function
__msdos_muldiv16:
	.functype	__msdos_muldiv16 (i32, i32, i32) -> (i32)
	local.get	2
	i32.eqz
	if	i32
		i32.const	0
	else
		local.get	0
		local.get	1
		i32.mul
		local.get	2
		i32.div_u
	end_if
	end_function

	.section	.data.__msdos_if_flag,"",@
	.globl	__msdos_if_flag
	.p2align	2
__msdos_if_flag:
	.int32	1
	.size	__msdos_if_flag, 4

	.section	.data.__msdos_ds_reg,"",@
	.globl	__msdos_ds_reg
	.p2align	2
__msdos_ds_reg:
	.int32	0
	.size	__msdos_ds_reg, 4

	.section	.data.__msdos_es_reg,"",@
	.globl	__msdos_es_reg
	.p2align	2
__msdos_es_reg:
	.int32	0
	.size	__msdos_es_reg, 4

	.section	.bss.__msdos_io_ports,"",@
	.globl	__msdos_io_ports
	.p2align	2
__msdos_io_ports:
	.skip	256
	.size	__msdos_io_ports, 256
