/*
 * Standalone freestanding wasm32 x86 / x86-64 hardware page-table walker and
 * PTE/PDE/PDPTE/PML4E descriptor codec.
 *
 * Supports:
 *   - Legacy 32-bit 2-level paging (4 KiB, optional 4 MiB PSE / PSE-36)
 *   - PAE 3-level paging (4 KiB, 2 MiB, 36..52-bit physical addresses, NX/XD)
 *   - IA-32e / x86-64 4-level paging (4 KiB, 2 MiB, 1 GiB, 48-bit canonical)
 *   - Page-fault (#PF) error code builder and decoder (P/W/U/RSVD/I-D/PK/SS)
 *   - Accessed (A) and Dirty (D) bit writeback after permission checks pass
 *
 * Repository origins and specifications:
 *   - rust/crates/vibe-cpu/src/system.rs (lines 555-735: page_fault, walk)
 *   - src/dos/pae.ts (PAE32 descriptor flags, reserved masks, walkPae32)
 *   - Intel 64 and IA-32 Architectures Software Developer's Manual, Vol. 3A,
 *     Chapter 4 (Paging: 32-bit, PAE, and 4-level paging)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Module version & static buffers ---- */

#define X86_PAGING_VERSION      0x00010000u
#define X86_PG_RAM_CAP          (256u * 1024u)
#define X86_PG_OUT_CAP          4096u
#define X86_PG_RESULT_SIZE      64u
#define X86_PG_MAX_PHYS_DEFAULT 36u
#define X86_PG_MAX_PHYS_LIMIT   52u

static BYTE g_x86_pg_ram[X86_PG_RAM_CAP];
static BYTE g_x86_pg_out[X86_PG_OUT_CAP];

/* Last walk state cached for scalar getters. */
static INT32 g_last_status;
static DWORD g_last_pf_error;
static QWORD g_last_phys_addr;
static QWORD g_last_page_size;
static QWORD g_last_cr2;
static DWORD g_last_levels;
static DWORD g_last_eff_flags;
static DWORD g_last_mode;
static DWORD g_last_is_large;
static DWORD g_last_pat_index;
static QWORD g_last_leaf_entry;

/* ---- Paging modes ---- */

#define X86_PG_MODE_32          0u
#define X86_PG_MODE_PAE         1u
#define X86_PG_MODE_X64         2u

/* ---- Access types ---- */

#define X86_PG_ACC_READ         0u
#define X86_PG_ACC_WRITE        1u
#define X86_PG_ACC_FETCH        2u

/* ---- Paging levels ---- */

#define X86_PG_LVL_PTE          1u
#define X86_PG_LVL_PDE          2u
#define X86_PG_LVL_PDPTE        3u
#define X86_PG_LVL_PML4E        4u

/* ---- Status codes ---- */

#define X86_PG_OK               0
#define X86_PG_ERR_PF           (-1)
#define X86_PG_ERR_GP_CANON     (-2)
#define X86_PG_ERR_BAD_PARAM    (-3)
#define X86_PG_ERR_OOB          (-4)

/* ---- Walk option flags ---- */

#define X86_PG_OPT_USER         (1u << 0)
#define X86_PG_OPT_WP           (1u << 1)
#define X86_PG_OPT_PSE          (1u << 2)
#define X86_PG_OPT_PGE          (1u << 3)
#define X86_PG_OPT_NXE          (1u << 4)
#define X86_PG_OPT_SMEP         (1u << 5)
#define X86_PG_OPT_SMAP         (1u << 6)
#define X86_PG_OPT_PSE36        (1u << 7)
#define X86_PG_OPT_NO_AD        (1u << 8)

/* ---- Hardware PTE/PDE/PDPTE/PML4E flags ---- */

#define X86_PTE_P               (1ULL << 0)
#define X86_PTE_RW              (1ULL << 1)
#define X86_PTE_US              (1ULL << 2)
#define X86_PTE_PWT             (1ULL << 3)
#define X86_PTE_PCD             (1ULL << 4)
#define X86_PTE_A               (1ULL << 5)
#define X86_PTE_D               (1ULL << 6)
#define X86_PTE_PS              (1ULL << 7)   /* Also PAT on 4 KiB PTE */
#define X86_PTE_G               (1ULL << 8)
#define X86_PTE_PAT_LARGE       (1ULL << 12)  /* PAT on 4M/2M/1G leaf */
#define X86_PTE_NX              (1ULL << 63)

/* Normalized 32-bit flag mirror returned by decode helpers. */
#define X86_FL_P                (1u << 0)
#define X86_FL_RW               (1u << 1)
#define X86_FL_US               (1u << 2)
#define X86_FL_PWT              (1u << 3)
#define X86_FL_PCD              (1u << 4)
#define X86_FL_A                (1u << 5)
#define X86_FL_D                (1u << 6)
#define X86_FL_PS               (1u << 7)
#define X86_FL_G                (1u << 8)
#define X86_FL_PAT              (1u << 12)
#define X86_FL_NX               (1u << 15)

/* ---- #PF error code bits ---- */

#define X86_PF_P                (1u << 0)
#define X86_PF_W                (1u << 1)
#define X86_PF_U                (1u << 2)
#define X86_PF_RSVD             (1u << 3)
#define X86_PF_ID               (1u << 4)
#define X86_PF_PK               (1u << 5)
#define X86_PF_SS               (1u << 6)

/* ---- Address masks ---- */

#define X86_ADDR_MASK_64        0x000FFFFFFFFFF000ULL
#define X86_PAE_PDPTE_RSVD_LO   0x00000000000001E6ULL
#define X86_PDE_2M_RSVD_LO      0x00000000001FE000ULL
#define X86_PDPTE_1G_RSVD_LO    0x000000003FFFE000ULL
#define X86_PDE32_4M_PSE36_RSVD 0x00200000u
#define X86_PDE32_4M_STD_RSVD   0x003FE000u

/* ---- Internal freestanding helpers ---- */

INTERNAL void pg_zero(BYTE *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void pg_wr_u32(BYTE *dst, DWORD val) {
    dst[0] = (BYTE)(val & 0xFFu);
    dst[1] = (BYTE)((val >> 8) & 0xFFu);
    dst[2] = (BYTE)((val >> 16) & 0xFFu);
    dst[3] = (BYTE)((val >> 24) & 0xFFu);
}

INTERNAL DWORD pg_rd_u32(const BYTE *src) {
    return ((DWORD)src[0])
         | ((DWORD)src[1] << 8)
         | ((DWORD)src[2] << 16)
         | ((DWORD)src[3] << 24);
}

INTERNAL void pg_wr_u64(BYTE *dst, QWORD val) {
    pg_wr_u32(dst, (DWORD)(val & 0xFFFFFFFFULL));
    pg_wr_u32(dst + 4, (DWORD)(val >> 32));
}

INTERNAL QWORD pg_rd_u64(const BYTE *src) {
    QWORD lo = (QWORD)pg_rd_u32(src);
    QWORD hi = (QWORD)pg_rd_u32(src + 4);
    return lo | (hi << 32);
}

INTERNAL DWORD pg_clamp_phys_bits(DWORD bits) {
    if (bits == 0u) return X86_PG_MAX_PHYS_DEFAULT;
    if (bits < 32u) return 32u;
    if (bits > X86_PG_MAX_PHYS_LIMIT) return X86_PG_MAX_PHYS_LIMIT;
    return bits;
}

INTERNAL QWORD pg_high_rsvd_mask(DWORD max_phys_bits, BYTE nxe) {
    DWORD bits = pg_clamp_phys_bits(max_phys_bits);
    QWORD phys_limit = (bits >= 64u) ? ~0ULL : ((1ULL << bits) - 1ULL);
    QWORD mask = 0x000FFFFFFFFFFFFFULL & ~phys_limit;
    if (nxe == 0u) {
        mask |= X86_PTE_NX;
    }
    return mask;
}

INTERNAL DWORD pg_build_pf_code(
    BYTE present,
    BYTE access,
    BYTE is_user,
    BYTE rsvd,
    BYTE id_enable,
    BYTE pk,
    BYTE ss
) {
    DWORD code = 0u;
    if (present != 0u) code |= X86_PF_P;
    if (access == X86_PG_ACC_WRITE) code |= X86_PF_W;
    if (is_user != 0u) code |= X86_PF_U;
    if (rsvd != 0u) code |= X86_PF_RSVD;
    if (access == X86_PG_ACC_FETCH && id_enable != 0u) code |= X86_PF_ID;
    if (pk != 0u) code |= X86_PF_PK;
    if (ss != 0u) code |= X86_PF_SS;
    return code;
}

INTERNAL void pg_store_result(void) {
    pg_wr_u32(g_x86_pg_out + 0,  (DWORD)g_last_status);
    pg_wr_u32(g_x86_pg_out + 4,  g_last_pf_error);
    pg_wr_u64(g_x86_pg_out + 8,  g_last_phys_addr);
    pg_wr_u64(g_x86_pg_out + 16, g_last_page_size);
    pg_wr_u64(g_x86_pg_out + 24, g_last_cr2);
    pg_wr_u32(g_x86_pg_out + 32, g_last_levels);
    pg_wr_u32(g_x86_pg_out + 36, g_last_eff_flags);
    pg_wr_u32(g_x86_pg_out + 40, g_last_mode);
    pg_wr_u32(g_x86_pg_out + 44, g_last_is_large);
    pg_wr_u32(g_x86_pg_out + 48, g_last_pat_index);
    pg_wr_u32(g_x86_pg_out + 52, 0u);
    pg_wr_u64(g_x86_pg_out + 56, g_last_leaf_entry);
}

INTERNAL INT32 pg_finish_err(
    INT32 status,
    DWORD mode,
    QWORD cr2,
    DWORD pf_error,
    DWORD levels
) {
    g_last_status = status;
    g_last_pf_error = pf_error;
    g_last_phys_addr = 0ULL;
    g_last_page_size = 0ULL;
    g_last_cr2 = cr2;
    g_last_levels = levels;
    g_last_eff_flags = 0u;
    g_last_mode = mode;
    g_last_is_large = 0u;
    g_last_pat_index = 0u;
    g_last_leaf_entry = 0ULL;
    pg_store_result();
    return status;
}

INTERNAL INT32 pg_finish_pf(
    DWORD mode,
    QWORD va,
    BYTE present,
    BYTE access,
    BYTE is_user,
    BYTE rsvd,
    BYTE id_enable,
    DWORD levels
) {
    DWORD code = pg_build_pf_code(present, access, is_user, rsvd, id_enable, 0u, 0u);
    return pg_finish_err(X86_PG_ERR_PF, mode, va, code, levels);
}

INTERNAL DWORD pg_ram_read32_checked(QWORD phys, DWORD *out) {
    if (phys + 4ULL > (QWORD)X86_PG_RAM_CAP || (phys & 3ULL) != 0ULL) {
        return 0u;
    }
    *out = pg_rd_u32(g_x86_pg_ram + (DWORD)phys);
    return 1u;
}

INTERNAL DWORD pg_ram_read64_checked(QWORD phys, QWORD *out) {
    if (phys + 8ULL > (QWORD)X86_PG_RAM_CAP || (phys & 7ULL) != 0ULL) {
        return 0u;
    }
    *out = pg_rd_u64(g_x86_pg_ram + (DWORD)phys);
    return 1u;
}

INTERNAL void pg_ram_write32_unchecked(QWORD phys, DWORD val) {
    pg_wr_u32(g_x86_pg_ram + (DWORD)phys, val);
}

INTERNAL void pg_ram_write64_unchecked(QWORD phys, QWORD val) {
    pg_wr_u64(g_x86_pg_ram + (DWORD)phys, val);
}

INTERNAL BYTE pg_check_perms(
    BYTE access,
    BYTE is_user,
    BYTE wp,
    BYTE smep,
    BYTE smap,
    BYTE eff_rw,
    BYTE eff_us,
    BYTE eff_nx
) {
    /* User access to supervisor page faults. */
    if (is_user != 0u && eff_us == 0u) return 0u;
    /* Supervisor fetch from user page faults if SMEP is enabled. */
    if (is_user == 0u && eff_us != 0u && access == X86_PG_ACC_FETCH && smep != 0u) return 0u;
    /* Supervisor data access to user page faults if SMAP is enabled. */
    if (is_user == 0u && eff_us != 0u && access != X86_PG_ACC_FETCH && smap != 0u) return 0u;
    /* Write to read-only page faults if user or CR0.WP is set. */
    if (access == X86_PG_ACC_WRITE && eff_rw == 0u && (is_user != 0u || wp != 0u)) return 0u;
    /* Fetch from NX/XD page faults when effective NX is set. */
    if (access == X86_PG_ACC_FETCH && eff_nx != 0u) return 0u;
    return 1u;
}

/* ---- Module info and static buffer exports ---- */

WASM_EXPORT DWORD x86_paging_version(void) {
    return X86_PAGING_VERSION;
}

WASM_EXPORT DWORD x86_paging_ram_ptr(void) {
    return (DWORD)(uintptr_t)g_x86_pg_ram;
}

WASM_EXPORT DWORD x86_paging_ram_size(void) {
    return X86_PG_RAM_CAP;
}

WASM_EXPORT DWORD x86_paging_out_ptr(void) {
    return (DWORD)(uintptr_t)g_x86_pg_out;
}

WASM_EXPORT DWORD x86_paging_out_size(void) {
    return X86_PG_OUT_CAP;
}

WASM_EXPORT void x86_paging_ram_clear(void) {
    pg_zero(g_x86_pg_ram, X86_PG_RAM_CAP);
}

WASM_EXPORT INT32 x86_paging_ram_write32(DWORD offset, DWORD val) {
    if (offset > X86_PG_RAM_CAP - 4u || (offset & 3u) != 0u) return X86_PG_ERR_OOB;
    pg_wr_u32(g_x86_pg_ram + offset, val);
    return X86_PG_OK;
}

WASM_EXPORT DWORD x86_paging_ram_read32(DWORD offset) {
    if (offset > X86_PG_RAM_CAP - 4u || (offset & 3u) != 0u) return 0u;
    return pg_rd_u32(g_x86_pg_ram + offset);
}

WASM_EXPORT INT32 x86_paging_ram_write64(DWORD offset, QWORD val) {
    if (offset > X86_PG_RAM_CAP - 8u || (offset & 7u) != 0u) return X86_PG_ERR_OOB;
    pg_wr_u64(g_x86_pg_ram + offset, val);
    return X86_PG_OK;
}

WASM_EXPORT QWORD x86_paging_ram_read64(DWORD offset) {
    if (offset > X86_PG_RAM_CAP - 8u || (offset & 7u) != 0u) return 0ULL;
    return pg_rd_u64(g_x86_pg_ram + offset);
}

/* ---- Virtual / linear address index splitters ---- */

WASM_EXPORT DWORD x86_pg_split32_pde_idx(DWORD va) {
    return (va >> 22) & 0x3FFu;
}

WASM_EXPORT DWORD x86_pg_split32_pte_idx(DWORD va) {
    return (va >> 12) & 0x3FFu;
}

WASM_EXPORT DWORD x86_pg_split32_off_4k(DWORD va) {
    return va & 0xFFFu;
}

WASM_EXPORT DWORD x86_pg_split32_off_4m(DWORD va) {
    return va & 0x3FFFFFu;
}

WASM_EXPORT DWORD x86_pg_split_pae_pdpt_idx(DWORD va) {
    return (va >> 30) & 0x3u;
}

WASM_EXPORT DWORD x86_pg_split_pae_pd_idx(DWORD va) {
    return (va >> 21) & 0x1FFu;
}

WASM_EXPORT DWORD x86_pg_split_pae_pt_idx(DWORD va) {
    return (va >> 12) & 0x1FFu;
}

WASM_EXPORT DWORD x86_pg_split_pae_off_4k(DWORD va) {
    return va & 0xFFFu;
}

WASM_EXPORT DWORD x86_pg_split_pae_off_2m(DWORD va) {
    return va & 0x1FFFFFu;
}

WASM_EXPORT DWORD x86_pg_split64_pml4_idx(QWORD va) {
    return (DWORD)((va >> 39) & 0x1FFULL);
}

WASM_EXPORT DWORD x86_pg_split64_pdpt_idx(QWORD va) {
    return (DWORD)((va >> 30) & 0x1FFULL);
}

WASM_EXPORT DWORD x86_pg_split64_pd_idx(QWORD va) {
    return (DWORD)((va >> 21) & 0x1FFULL);
}

WASM_EXPORT DWORD x86_pg_split64_pt_idx(QWORD va) {
    return (DWORD)((va >> 12) & 0x1FFULL);
}

WASM_EXPORT DWORD x86_pg_split64_off_4k(QWORD va) {
    return (DWORD)(va & 0xFFFULL);
}

WASM_EXPORT DWORD x86_pg_split64_off_2m(QWORD va) {
    return (DWORD)(va & 0x1FFFFFULL);
}

WASM_EXPORT DWORD x86_pg_split64_off_1g(QWORD va) {
    return (DWORD)(va & 0x3FFFFFFFULL);
}

WASM_EXPORT DWORD x86_pg_is_canonical48(QWORD va) {
    QWORD sign = (va >> 47) & 1ULL;
    QWORD upper = va >> 48;
    if (sign != 0ULL) {
        return (upper == 0xFFFFULL) ? 1u : 0u;
    }
    return (upper == 0ULL) ? 1u : 0u;
}

WASM_EXPORT QWORD x86_pg_canonicalize48(QWORD va) {
    QWORD sign = (va >> 47) & 1ULL;
    if (sign != 0ULL) {
        return va | 0xFFFF000000000000ULL;
    }
    return va & 0x0000FFFFFFFFFFFFULL;
}

/* ---- Descriptor codecs (32-bit and 64-bit PAE/x64) ---- */

WASM_EXPORT DWORD x86_pg_encode32(QWORD phys_addr, DWORD flags, BYTE is_4m, BYTE pse36) {
    DWORD entry = flags & 0x1FFu;
    if (is_4m != 0u) {
        entry |= (DWORD)X86_PTE_PS;
        if ((flags & X86_FL_PAT) != 0u) {
            entry |= (DWORD)X86_PTE_PAT_LARGE;
        }
        entry |= (DWORD)(phys_addr & 0xFFC00000ULL);
        if (pse36 != 0u) {
            /* PSE-36 places physical address bits 39:32 into entry bits 20:13. */
            entry |= (DWORD)((phys_addr >> 19) & 0x001FE000ULL);
        }
    } else {
        entry |= (DWORD)(phys_addr & 0xFFFFF000ULL);
    }
    return entry;
}

WASM_EXPORT DWORD x86_pg_decode32_flags(DWORD entry, BYTE is_4m) {
    DWORD fl = entry & 0x1FFu;
    if (is_4m != 0u) {
        if ((entry & (DWORD)X86_PTE_PAT_LARGE) != 0u) {
            fl |= X86_FL_PAT;
        }
    } else {
        if ((entry & (DWORD)X86_PTE_PS) != 0u) {
            fl |= X86_FL_PAT;
        }
    }
    return fl;
}

WASM_EXPORT QWORD x86_pg_decode32_phys(DWORD entry, BYTE is_4m, BYTE pse36) {
    if (is_4m != 0u) {
        QWORD base = (QWORD)(entry & 0xFFC00000u);
        if (pse36 != 0u) {
            base |= ((QWORD)(entry & 0x001FE000u)) << 19;
        }
        return base;
    }
    return (QWORD)(entry & 0xFFFFF000u);
}

WASM_EXPORT DWORD x86_pg_check_rsvd32(DWORD entry, BYTE is_4m, BYTE pse, BYTE pse36) {
    if ((entry & 1u) == 0u) return 0u;
    if (is_4m != 0u && pse != 0u && (entry & (DWORD)X86_PTE_PS) != 0u) {
        DWORD mask = (pse36 != 0u) ? X86_PDE32_4M_PSE36_RSVD : X86_PDE32_4M_STD_RSVD;
        return ((entry & mask) != 0u) ? 1u : 0u;
    }
    return 0u;
}

WASM_EXPORT QWORD x86_pg_encode64(
    QWORD phys_addr,
    DWORD flags,
    BYTE level,
    BYTE is_large,
    DWORD max_phys_bits
) {
    DWORD bits = pg_clamp_phys_bits(max_phys_bits);
    QWORD phys_mask = X86_ADDR_MASK_64 & ((bits >= 64u) ? ~0ULL : ((1ULL << bits) - 1ULL));
    QWORD entry = (QWORD)(flags & 0x1FFu);

    if ((flags & X86_FL_NX) != 0u) {
        entry |= X86_PTE_NX;
    }

    if (level == X86_PG_LVL_PDPTE && is_large != 0u) {
        entry |= X86_PTE_PS;
        if ((flags & X86_FL_PAT) != 0u) entry |= X86_PTE_PAT_LARGE;
        entry |= (phys_addr & phys_mask & 0x000FFFFFC0000000ULL);
    } else if (level == X86_PG_LVL_PDE && is_large != 0u) {
        entry |= X86_PTE_PS;
        if ((flags & X86_FL_PAT) != 0u) entry |= X86_PTE_PAT_LARGE;
        entry |= (phys_addr & phys_mask & 0x000FFFFFFFE00000ULL);
    } else if (level == X86_PG_LVL_PTE) {
        if ((flags & X86_FL_PAT) != 0u) entry |= X86_PTE_PS;
        entry |= (phys_addr & phys_mask);
    } else {
        entry |= (phys_addr & phys_mask);
    }
    return entry;
}

WASM_EXPORT DWORD x86_pg_decode64_flags(QWORD entry, BYTE is_large_leaf) {
    DWORD fl = (DWORD)(entry & 0x1FFULL);
    if (is_large_leaf != 0u) {
        if ((entry & X86_PTE_PAT_LARGE) != 0ULL) fl |= X86_FL_PAT;
    } else {
        if ((entry & X86_PTE_PS) != 0ULL) fl |= X86_FL_PAT;
    }
    if ((entry & X86_PTE_NX) != 0ULL) {
        fl |= X86_FL_NX;
    }
    return fl;
}

WASM_EXPORT DWORD x86_pg_decode64_nx(QWORD entry) {
    return ((entry & X86_PTE_NX) != 0ULL) ? 1u : 0u;
}

WASM_EXPORT QWORD x86_pg_decode64_phys(
    QWORD entry,
    BYTE level,
    BYTE is_large,
    DWORD max_phys_bits
) {
    DWORD bits = pg_clamp_phys_bits(max_phys_bits);
    QWORD phys_mask = X86_ADDR_MASK_64 & ((bits >= 64u) ? ~0ULL : ((1ULL << bits) - 1ULL));
    if (level == X86_PG_LVL_PDPTE && is_large != 0u) {
        return entry & phys_mask & 0x000FFFFFC0000000ULL;
    }
    if (level == X86_PG_LVL_PDE && is_large != 0u) {
        return entry & phys_mask & 0x000FFFFFFFE00000ULL;
    }
    return entry & phys_mask;
}

WASM_EXPORT DWORD x86_pg_check_rsvd64(
    QWORD entry,
    BYTE mode,
    BYTE level,
    BYTE nxe,
    DWORD max_phys_bits
) {
    QWORD high_rsvd;
    if ((entry & X86_PTE_P) == 0ULL) return 0u;

    /* PAE32 PDPTE has no NX, R/W, U/S, A, or D bits; bit 63 is always reserved. */
    if (mode == X86_PG_MODE_PAE && level == X86_PG_LVL_PDPTE) {
        high_rsvd = pg_high_rsvd_mask(max_phys_bits, 0u);
        if ((entry & X86_PAE_PDPTE_RSVD_LO) != 0ULL) return 1u;
        if ((entry & high_rsvd) != 0ULL) return 1u;
        return 0u;
    }

    high_rsvd = pg_high_rsvd_mask(max_phys_bits, nxe);
    if ((entry & high_rsvd) != 0ULL) return 1u;

    if (level == X86_PG_LVL_PML4E) {
        return ((entry & X86_PTE_PS) != 0ULL) ? 1u : 0u;
    }
    if (level == X86_PG_LVL_PDPTE && (entry & X86_PTE_PS) != 0ULL) {
        return ((entry & X86_PDPTE_1G_RSVD_LO) != 0ULL) ? 1u : 0u;
    }
    if (level == X86_PG_LVL_PDE && (entry & X86_PTE_PS) != 0ULL) {
        return ((entry & X86_PDE_2M_RSVD_LO) != 0ULL) ? 1u : 0u;
    }
    return 0u;
}

WASM_EXPORT INT32 x86_pg_decode64_to_out(
    QWORD entry,
    BYTE mode,
    BYTE level,
    BYTE nxe,
    DWORD max_phys_bits
) {
    BYTE is_large = 0u;
    QWORD phys;
    DWORD fl;
    DWORD rsvd;
    DWORD pat_idx;

    if (level < X86_PG_LVL_PTE || level > X86_PG_LVL_PML4E) return X86_PG_ERR_BAD_PARAM;
    if ((level == X86_PG_LVL_PDPTE || level == X86_PG_LVL_PDE) &&
        !(mode == X86_PG_MODE_PAE && level == X86_PG_LVL_PDPTE) &&
        (entry & X86_PTE_PS) != 0ULL) {
        is_large = 1u;
    }

    phys = x86_pg_decode64_phys(entry, level, is_large, max_phys_bits);
    fl = x86_pg_decode64_flags(entry, is_large);
    rsvd = x86_pg_check_rsvd64(entry, mode, level, nxe, max_phys_bits);
    pat_idx = (((fl & X86_FL_PAT) != 0u) ? 4u : 0u)
            | (((fl & X86_FL_PCD) != 0u) ? 2u : 0u)
            | (((fl & X86_FL_PWT) != 0u) ? 1u : 0u);

    pg_wr_u64(g_x86_pg_out + 0, phys);
    pg_wr_u32(g_x86_pg_out + 8, fl);
    pg_wr_u32(g_x86_pg_out + 12, rsvd);
    pg_wr_u32(g_x86_pg_out + 16, (DWORD)is_large);
    pg_wr_u32(g_x86_pg_out + 20, pat_idx);
    pg_wr_u32(g_x86_pg_out + 24, x86_pg_decode64_nx(entry));
    pg_wr_u32(g_x86_pg_out + 28, (DWORD)level);
    return X86_PG_OK;
}

/* ---- #PF error code builder and decoder ---- */

WASM_EXPORT DWORD x86_pg_pf_build(
    BYTE present,
    BYTE access,
    BYTE is_user,
    BYTE rsvd,
    BYTE id_enable
) {
    return pg_build_pf_code(present, access, is_user, rsvd, id_enable, 0u, 0u);
}

WASM_EXPORT DWORD x86_pg_pf_build_ext(
    BYTE present,
    BYTE access,
    BYTE is_user,
    BYTE rsvd,
    BYTE id_enable,
    BYTE pk,
    BYTE ss
) {
    return pg_build_pf_code(present, access, is_user, rsvd, id_enable, pk, ss);
}

WASM_EXPORT DWORD x86_pg_pf_is_present(DWORD code) {
    return ((code & X86_PF_P) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_is_write(DWORD code) {
    return ((code & X86_PF_W) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_is_user(DWORD code) {
    return ((code & X86_PF_U) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_is_rsvd(DWORD code) {
    return ((code & X86_PF_RSVD) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_is_fetch(DWORD code) {
    return ((code & X86_PF_ID) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_is_pk(DWORD code) {
    return ((code & X86_PF_PK) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_is_ss(DWORD code) {
    return ((code & X86_PF_SS) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD x86_pg_pf_decode_to_out(DWORD code) {
    pg_wr_u32(g_x86_pg_out + 0,  x86_pg_pf_is_present(code));
    pg_wr_u32(g_x86_pg_out + 4,  x86_pg_pf_is_write(code));
    pg_wr_u32(g_x86_pg_out + 8,  x86_pg_pf_is_user(code));
    pg_wr_u32(g_x86_pg_out + 12, x86_pg_pf_is_rsvd(code));
    pg_wr_u32(g_x86_pg_out + 16, x86_pg_pf_is_fetch(code));
    pg_wr_u32(g_x86_pg_out + 20, x86_pg_pf_is_pk(code));
    pg_wr_u32(g_x86_pg_out + 24, x86_pg_pf_is_ss(code));
    return 28u;
}

/* ---- Full hardware page-table walkers ---- */

WASM_EXPORT INT32 x86_pg_walk32(DWORD cr3, DWORD va, BYTE access, DWORD opt_flags) {
    BYTE is_user = ((opt_flags & X86_PG_OPT_USER) != 0u) ? 1u : 0u;
    BYTE wp      = ((opt_flags & X86_PG_OPT_WP) != 0u) ? 1u : 0u;
    BYTE pse     = ((opt_flags & X86_PG_OPT_PSE) != 0u) ? 1u : 0u;
    BYTE pge     = ((opt_flags & X86_PG_OPT_PGE) != 0u) ? 1u : 0u;
    BYTE smep    = ((opt_flags & X86_PG_OPT_SMEP) != 0u) ? 1u : 0u;
    BYTE smap    = ((opt_flags & X86_PG_OPT_SMAP) != 0u) ? 1u : 0u;
    BYTE pse36   = ((opt_flags & X86_PG_OPT_PSE36) != 0u) ? 1u : 0u;
    BYTE no_ad   = ((opt_flags & X86_PG_OPT_NO_AD) != 0u) ? 1u : 0u;
    BYTE id_en   = smep;

    QWORD pde_addr;
    DWORD pde = 0u;
    QWORD pte_addr = 0ULL;
    DWORD pte = 0u;
    BYTE eff_rw = 1u;
    BYTE eff_us = 1u;
    BYTE is_large = 0u;
    DWORD levels = 1u;
    QWORD phys_page;
    QWORD page_size;
    DWORD leaf;
    DWORD eff_fl;
    DWORD pat_idx;

    if (access > X86_PG_ACC_FETCH) {
        return pg_finish_err(X86_PG_ERR_BAD_PARAM, X86_PG_MODE_32, (QWORD)va, 0u, 0u);
    }

    pde_addr = (QWORD)((cr3 & 0xFFFFF000u) | ((va >> 20) & 0xFFCu));
    if (pg_ram_read32_checked(pde_addr, &pde) == 0u) {
        return pg_finish_err(X86_PG_ERR_OOB, X86_PG_MODE_32, (QWORD)va, 0u, 1u);
    }
    if ((pde & 1u) == 0u) {
        return pg_finish_pf(X86_PG_MODE_32, (QWORD)va, 0u, access, is_user, 0u, id_en, 1u);
    }

    eff_rw = (BYTE)(eff_rw & ((pde & 2u) != 0u ? 1u : 0u));
    eff_us = (BYTE)(eff_us & ((pde & 4u) != 0u ? 1u : 0u));

    if ((pde & (DWORD)X86_PTE_PS) != 0u && pse != 0u) {
        if (x86_pg_check_rsvd32(pde, 1u, pse, pse36) != 0u) {
            return pg_finish_pf(X86_PG_MODE_32, (QWORD)va, 1u, access, is_user, 1u, id_en, 1u);
        }
        is_large = 1u;
        phys_page = x86_pg_decode32_phys(pde, 1u, pse36);
        page_size = 1ULL << 22;
        leaf = pde;
    } else {
        levels = 2u;
        pte_addr = (QWORD)((pde & 0xFFFFF000u) | ((va >> 10) & 0xFFCu));
        if (pg_ram_read32_checked(pte_addr, &pte) == 0u) {
            return pg_finish_err(X86_PG_ERR_OOB, X86_PG_MODE_32, (QWORD)va, 0u, 2u);
        }
        if ((pte & 1u) == 0u) {
            return pg_finish_pf(X86_PG_MODE_32, (QWORD)va, 0u, access, is_user, 0u, id_en, 2u);
        }
        eff_rw = (BYTE)(eff_rw & ((pte & 2u) != 0u ? 1u : 0u));
        eff_us = (BYTE)(eff_us & ((pte & 4u) != 0u ? 1u : 0u));
        phys_page = x86_pg_decode32_phys(pte, 0u, 0u);
        page_size = 1ULL << 12;
        leaf = pte;
    }

    if (pg_check_perms(access, is_user, wp, smep, smap, eff_rw, eff_us, 0u) == 0u) {
        return pg_finish_pf(X86_PG_MODE_32, (QWORD)va, 1u, access, is_user, 0u, id_en, levels);
    }

    if (no_ad == 0u) {
        DWORD new_pde = pde | (DWORD)X86_PTE_A;
        if (is_large != 0u && access == X86_PG_ACC_WRITE) {
            new_pde |= (DWORD)X86_PTE_D;
        }
        if (new_pde != pde) {
            pg_ram_write32_unchecked(pde_addr, new_pde);
        }
        if (is_large != 0u) {
            leaf = new_pde;
        } else {
            DWORD new_pte = pte | (DWORD)X86_PTE_A;
            if (access == X86_PG_ACC_WRITE) {
                new_pte |= (DWORD)X86_PTE_D;
            }
            if (new_pte != pte) {
                pg_ram_write32_unchecked(pte_addr, new_pte);
            }
            leaf = new_pte;
        }
    }

    eff_fl = x86_pg_decode32_flags(leaf, is_large);
    eff_fl = (eff_fl & ~(X86_FL_RW | X86_FL_US | X86_FL_G))
           | (eff_rw ? X86_FL_RW : 0u)
           | (eff_us ? X86_FL_US : 0u)
           | ((pge && (leaf & (DWORD)X86_PTE_G)) ? X86_FL_G : 0u);
    pat_idx = (((eff_fl & X86_FL_PAT) != 0u) ? 4u : 0u)
            | (((eff_fl & X86_FL_PCD) != 0u) ? 2u : 0u)
            | (((eff_fl & X86_FL_PWT) != 0u) ? 1u : 0u);

    g_last_status = X86_PG_OK;
    g_last_pf_error = 0u;
    g_last_phys_addr = phys_page | ((QWORD)va & (page_size - 1ULL));
    g_last_page_size = page_size;
    g_last_cr2 = 0ULL;
    g_last_levels = levels;
    g_last_eff_flags = eff_fl;
    g_last_mode = X86_PG_MODE_32;
    g_last_is_large = (DWORD)is_large;
    g_last_pat_index = pat_idx;
    g_last_leaf_entry = (QWORD)leaf;
    pg_store_result();
    return X86_PG_OK;
}

INTERNAL INT32 pg_walk_64_common(
    DWORD mode,
    QWORD cr3,
    QWORD va,
    BYTE access,
    DWORD opt_flags,
    DWORD max_phys_bits
) {
    BYTE is_user = ((opt_flags & X86_PG_OPT_USER) != 0u) ? 1u : 0u;
    BYTE wp      = ((opt_flags & X86_PG_OPT_WP) != 0u) ? 1u : 0u;
    BYTE pge     = ((opt_flags & X86_PG_OPT_PGE) != 0u) ? 1u : 0u;
    BYTE nxe     = ((opt_flags & X86_PG_OPT_NXE) != 0u) ? 1u : 0u;
    BYTE smep    = ((opt_flags & X86_PG_OPT_SMEP) != 0u) ? 1u : 0u;
    BYTE smap    = ((opt_flags & X86_PG_OPT_SMAP) != 0u) ? 1u : 0u;
    BYTE no_ad   = ((opt_flags & X86_PG_OPT_NO_AD) != 0u) ? 1u : 0u;
    BYTE id_en   = (nxe != 0u || smep != 0u) ? 1u : 0u;

    DWORD bits = pg_clamp_phys_bits(max_phys_bits);
    QWORD phys_mask = X86_ADDR_MASK_64 & ((bits >= 64u) ? ~0ULL : ((1ULL << bits) - 1ULL));
    QWORD table;
    DWORD level;
    DWORD levels_walked = 0u;
    QWORD visited_addr[4];
    QWORD visited_ent[4];
    BYTE visited_leaf[4];

    BYTE eff_rw = 1u;
    BYTE eff_us = 1u;
    BYTE eff_nx = 0u;
    BYTE is_large = 0u;
    QWORD phys_page = 0ULL;
    QWORD page_size = 0ULL;
    QWORD leaf = 0ULL;
    DWORD eff_fl;
    DWORD pat_idx;
    DWORD i;

    if (access > X86_PG_ACC_FETCH) {
        return pg_finish_err(X86_PG_ERR_BAD_PARAM, mode, va, 0u, 0u);
    }

    if (mode == X86_PG_MODE_X64) {
        if (x86_pg_is_canonical48(va) == 0u) {
            return pg_finish_err(X86_PG_ERR_GP_CANON, mode, va, 0u, 0u);
        }
        table = cr3 & phys_mask;
        level = 4u;
    } else {
        /* PAE32: 4-entry 64-bit PDPT at CR3 & 0xFFFFFFE0. */
        QWORD pdpte_addr = (QWORD)((cr3 & 0xFFFFFFE0ULL) | (((va >> 30) & 3ULL) << 3));
        QWORD pdpte = 0ULL;
        levels_walked = 1u;
        if (pg_ram_read64_checked(pdpte_addr, &pdpte) == 0u) {
            return pg_finish_err(X86_PG_ERR_OOB, mode, va, 0u, levels_walked);
        }
        if ((pdpte & X86_PTE_P) == 0ULL) {
            return pg_finish_pf(mode, va, 0u, access, is_user, 0u, id_en, levels_walked);
        }
        if (x86_pg_check_rsvd64(pdpte, X86_PG_MODE_PAE, X86_PG_LVL_PDPTE, 0u, bits) != 0u) {
            return pg_finish_pf(mode, va, 1u, access, is_user, 1u, id_en, levels_walked);
        }
        table = pdpte & phys_mask;
        level = 2u;
    }

    for (;;) {
        DWORD shift = 12u + 9u * (level - 1u);
        QWORD idx = (va >> shift) & 0x1FFULL;
        QWORD ea = table | (idx << 3);
        QWORD ent = 0ULL;
        BYTE large = 0u;

        levels_walked++;
        if (pg_ram_read64_checked(ea, &ent) == 0u) {
            return pg_finish_err(X86_PG_ERR_OOB, mode, va, 0u, levels_walked);
        }
        if ((ent & X86_PTE_P) == 0ULL) {
            return pg_finish_pf(mode, va, 0u, access, is_user, 0u, id_en, levels_walked);
        }
        if (x86_pg_check_rsvd64(ent, (BYTE)mode, (BYTE)level, nxe, bits) != 0u) {
            return pg_finish_pf(mode, va, 1u, access, is_user, 1u, id_en, levels_walked);
        }

        if ((level == 2u || level == 3u) && (ent & X86_PTE_PS) != 0ULL) {
            large = 1u;
        }
        eff_rw = (BYTE)(eff_rw & ((ent & X86_PTE_RW) != 0ULL ? 1u : 0u));
        eff_us = (BYTE)(eff_us & ((ent & X86_PTE_US) != 0ULL ? 1u : 0u));
        if (nxe != 0u && (ent & X86_PTE_NX) != 0ULL) {
            eff_nx = 1u;
        }

        visited_addr[levels_walked - 1u] = ea;
        visited_ent[levels_walked - 1u] = ent;
        visited_leaf[levels_walked - 1u] = (BYTE)((large != 0u || level == 1u) ? 1u : 0u);

        if (large != 0u || level == 1u) {
            page_size = 1ULL << shift;
            phys_page = ent & phys_mask & ~(page_size - 1ULL);
            is_large = large;
            leaf = ent;
            break;
        }

        table = ent & phys_mask;
        level--;
    }

    if (pg_check_perms(access, is_user, wp, smep, smap, eff_rw, eff_us, eff_nx) == 0u) {
        return pg_finish_pf(mode, va, 1u, access, is_user, 0u, id_en, levels_walked);
    }

    /* Update A (and D on leaf for writes) after all checks succeed. */
    {
        DWORD start = (mode == X86_PG_MODE_PAE) ? 1u : 0u;
        if (no_ad == 0u) {
            for (i = start; i < levels_walked; i++) {
                QWORD updated = visited_ent[i] | X86_PTE_A;
                if (visited_leaf[i] != 0u && access == X86_PG_ACC_WRITE) {
                    updated |= X86_PTE_D;
                }
                if (updated != visited_ent[i]) {
                    pg_ram_write64_unchecked(visited_addr[i], updated);
                }
                if (visited_leaf[i] != 0u) {
                    leaf = updated;
                }
            }
        }
    }

    eff_fl = x86_pg_decode64_flags(leaf, is_large);
    eff_fl = (eff_fl & ~(X86_FL_RW | X86_FL_US | X86_FL_G | X86_FL_NX))
           | (eff_rw ? X86_FL_RW : 0u)
           | (eff_us ? X86_FL_US : 0u)
           | ((pge && (leaf & X86_PTE_G)) ? X86_FL_G : 0u)
           | (eff_nx ? X86_FL_NX : 0u);
    pat_idx = (((eff_fl & X86_FL_PAT) != 0u) ? 4u : 0u)
            | (((eff_fl & X86_FL_PCD) != 0u) ? 2u : 0u)
            | (((eff_fl & X86_FL_PWT) != 0u) ? 1u : 0u);

    g_last_status = X86_PG_OK;
    g_last_pf_error = 0u;
    g_last_phys_addr = phys_page | (va & (page_size - 1ULL));
    g_last_page_size = page_size;
    g_last_cr2 = 0ULL;
    g_last_levels = levels_walked;
    g_last_eff_flags = eff_fl;
    g_last_mode = mode;
    g_last_is_large = (DWORD)is_large;
    g_last_pat_index = pat_idx;
    g_last_leaf_entry = leaf;
    pg_store_result();
    return X86_PG_OK;
}

WASM_EXPORT INT32 x86_pg_walk_pae(
    QWORD cr3,
    DWORD va,
    BYTE access,
    DWORD opt_flags,
    DWORD max_phys_bits
) {
    return pg_walk_64_common(X86_PG_MODE_PAE, cr3, (QWORD)va, access, opt_flags, max_phys_bits);
}

WASM_EXPORT INT32 x86_pg_walk64(
    QWORD cr3,
    QWORD va,
    BYTE access,
    DWORD opt_flags,
    DWORD max_phys_bits
) {
    return pg_walk_64_common(X86_PG_MODE_X64, cr3, va, access, opt_flags, max_phys_bits);
}

WASM_EXPORT INT32 x86_pg_walk(
    BYTE mode,
    QWORD cr3,
    QWORD va,
    BYTE access,
    DWORD opt_flags,
    DWORD max_phys_bits
) {
    if (mode == X86_PG_MODE_32) {
        return x86_pg_walk32((DWORD)cr3, (DWORD)va, access, opt_flags);
    }
    if (mode == X86_PG_MODE_PAE) {
        return pg_walk_64_common(X86_PG_MODE_PAE, cr3, va & 0xFFFFFFFFULL, access, opt_flags, max_phys_bits);
    }
    if (mode == X86_PG_MODE_X64) {
        return pg_walk_64_common(X86_PG_MODE_X64, cr3, va, access, opt_flags, max_phys_bits);
    }
    return pg_finish_err(X86_PG_ERR_BAD_PARAM, (DWORD)mode, va, 0u, 0u);
}

/* ---- Last walk scalar getters ---- */

WASM_EXPORT INT32 x86_pg_last_status(void)     { return g_last_status; }
WASM_EXPORT DWORD x86_pg_last_pf_error(void)   { return g_last_pf_error; }
WASM_EXPORT QWORD x86_pg_last_phys(void)       { return g_last_phys_addr; }
WASM_EXPORT QWORD x86_pg_last_page_size(void)  { return g_last_page_size; }
WASM_EXPORT QWORD x86_pg_last_cr2(void)        { return g_last_cr2; }
WASM_EXPORT DWORD x86_pg_last_levels(void)     { return g_last_levels; }
WASM_EXPORT DWORD x86_pg_last_eff_flags(void)  { return g_last_eff_flags; }
WASM_EXPORT DWORD x86_pg_last_mode(void)       { return g_last_mode; }
WASM_EXPORT DWORD x86_pg_last_is_large(void)   { return g_last_is_large; }
WASM_EXPORT DWORD x86_pg_last_pat_index(void)  { return g_last_pat_index; }
WASM_EXPORT QWORD x86_pg_last_leaf_entry(void) { return g_last_leaf_entry; }
