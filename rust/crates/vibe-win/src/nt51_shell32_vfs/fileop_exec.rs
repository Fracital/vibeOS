//! Clean, independent 1:1 Rust implementation of NT 5.1 `shell32`
//! `SHFileOperation` (`copy.c`, `copy.h`) with undo stack, `ShellExecuteEx`
//! (`shlexec.h`, `shlexec2.c`), and `AssocQueryString` (`fassoc.cpp`,
//! `shlwapi.h`).
//!
//! Zero `std::` imports (`core` + `alloc` only) and `#![forbid(unsafe_code)]`.

extern crate alloc;

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use super::bitbucket::BitBucket;
use super::pidl_namespace::{
    canonicalize_fs_path, leaf_name, parent_fs_path, NamespaceNodeKind, Pidl, ShellNamespace,
    SHGDN_FORPARSING,
};

// ---------------------------------------------------------------------------
// SHFileOperation constants (shellapi.h, copy.h)
// ---------------------------------------------------------------------------

pub const FO_MOVE: u32 = 0x0001;
pub const FO_COPY: u32 = 0x0002;
pub const FO_DELETE: u32 = 0x0003;
pub const FO_RENAME: u32 = 0x0004;

pub const FOF_MULTIDESTFILES: u16 = 0x0001;
pub const FOF_CONFIRMMOUSE: u16 = 0x0002;
pub const FOF_SILENT: u16 = 0x0004;
pub const FOF_RENAMEONCOLLISION: u16 = 0x0008;
pub const FOF_NOCONFIRMATION: u16 = 0x0010;
pub const FOF_WANTMAPPINGHANDLE: u16 = 0x0020;
pub const FOF_ALLOWUNDO: u16 = 0x0040;
pub const FOF_FILESONLY: u16 = 0x0080;
pub const FOF_SIMPLEPROGRESS: u16 = 0x0100;
pub const FOF_NOCONFIRMMKDIR: u16 = 0x0200;
pub const FOF_NOERRORUI: u16 = 0x0400;
pub const FOF_NOCOPYSECURITYATTRIBS: u16 = 0x0800;
pub const FOF_NORECURSION: u16 = 0x1000;
pub const FOF_NO_CONNECTED_ELEMENTS: u16 = 0x2000;
pub const FOF_WANTNUKEWARNING: u16 = 0x4000;
pub const FOF_NORECURSEREPARSE: u16 = 0x8000;

/// Exact NT 5.1 `copy.h` `DE_*` error codes.
pub const DE_SUCCESS: u32 = 0x00;
pub const DE_SAMEFILE: u32 = 0x71;
pub const DE_MANYSRC1DEST: u32 = 0x72;
pub const DE_DIFFDIR: u32 = 0x73;
pub const DE_ROOTDIR: u32 = 0x74;
pub const DE_DESTSUBTREE: u32 = 0x76;
pub const DE_WINDOWSFILE: u32 = 0x77;
pub const DE_ACCESSDENIEDSRC: u32 = 0x78;
pub const DE_PATHTODEEP: u32 = 0x79;
pub const DE_MANYDEST: u32 = 0x7A;
pub const DE_INVALIDFILES: u32 = 0x7C;
pub const DE_DESTSAMETREE: u32 = 0x7D;
pub const DE_FLDDESTISFILE: u32 = 0x7E;
pub const DE_COMPRESSEDVOLUME: u32 = 0x7F;
pub const DE_FILEDESTISFLD: u32 = 0x80;
pub const DE_FILENAMETOOLONG: u32 = 0x81;

pub const ERROR_FILE_NOT_FOUND: u32 = 2;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_INVALID_PARAMETER: u32 = 87;

// ---------------------------------------------------------------------------
// ShellExecuteEx & AssocQueryString constants (shellapi.h, shlwapi.h)
// ---------------------------------------------------------------------------

pub const SE_ERR_FNF: u32 = 2;
pub const SE_ERR_PNF: u32 = 3;
pub const SE_ERR_ACCESSDENIED: u32 = 5;
pub const SE_ERR_OOM: u32 = 8;
pub const SE_ERR_SHARE: u32 = 26;
pub const SE_ERR_ASSOCINCOMPLETE: u32 = 27;
pub const SE_ERR_DDETIMEOUT: u32 = 28;
pub const SE_ERR_DDEFAIL: u32 = 29;
pub const SE_ERR_DDEBUSY: u32 = 30;
pub const SE_ERR_NOASSOC: u32 = 31;
pub const SE_ERR_DLLNOTFOUND: u32 = 32;
pub const SE_HINST_SUCCESS: u32 = 42;

pub const SEE_MASK_CLASSNAME: u32 = 0x0000_0001;
pub const SEE_MASK_CLASSKEY: u32 = 0x0000_0003;
pub const SEE_MASK_IDLIST: u32 = 0x0000_0004;
pub const SEE_MASK_INVOKEIDLIST: u32 = 0x0000_000C;
pub const SEE_MASK_ICON: u32 = 0x0000_0010;
pub const SEE_MASK_HOTKEY: u32 = 0x0000_0020;
pub const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
pub const SEE_MASK_CONNECTNETDRV: u32 = 0x0000_0080;
pub const SEE_MASK_FLAG_DDEWAIT: u32 = 0x0000_0100;
pub const SEE_MASK_DOENVSUBST: u32 = 0x0000_0200;
pub const SEE_MASK_FLAG_NO_UI: u32 = 0x0000_0400;
pub const SEE_MASK_UNICODE: u32 = 0x0000_4000;
pub const SEE_MASK_NO_CONSOLE: u32 = 0x0000_8000;
pub const SEE_MASK_ASYNCOK: u32 = 0x0010_0000;
pub const SEE_MASK_HMONITOR: u32 = 0x0020_0000;
pub const SEE_MASK_NOZONECHECKS: u32 = 0x0080_0000;

pub const SW_HIDE: i32 = 0;
pub const SW_SHOWNORMAL: i32 = 1;
pub const SW_SHOWMINIMIZED: i32 = 2;
pub const SW_SHOWMAXIMIZED: i32 = 3;
pub const SW_SHOW: i32 = 5;

pub const ASSOCF_NONE: u32 = 0x0000_0000;
pub const ASSOCF_INIT_NOREMAPCLSID: u32 = 0x0000_0001;
pub const ASSOCF_INIT_BYEXENAME: u32 = 0x0000_0002;
pub const ASSOCF_INIT_DEFAULTTOSTAR: u32 = 0x0000_0004;
pub const ASSOCF_INIT_DEFAULTTOFOLDER: u32 = 0x0000_0008;
pub const ASSOCF_NOUSERSETTINGS: u32 = 0x0000_0010;
pub const ASSOCF_NOTRUNCATE: u32 = 0x0000_0020;
pub const ASSOCF_VERIFY: u32 = 0x0000_0040;
pub const ASSOCF_REMAPRUNDLL: u32 = 0x0000_0080;
pub const ASSOCF_NOFIXUPS: u32 = 0x0000_0100;
pub const ASSOCF_IGNOREBASECLASS: u32 = 0x0000_0200;

pub const ASSOCSTR_COMMAND: u32 = 1;
pub const ASSOCSTR_EXECUTABLE: u32 = 2;
pub const ASSOCSTR_FRIENDLYDOCNAME: u32 = 3;
pub const ASSOCSTR_FRIENDLYAPPNAME: u32 = 4;
pub const ASSOCSTR_NOOPEN: u32 = 5;
pub const ASSOCSTR_CONTENTTYPE: u32 = 14;
pub const ASSOCSTR_DEFAULTICON: u32 = 15;

// ---------------------------------------------------------------------------
// SHFileOperation types and engine
// ---------------------------------------------------------------------------

/// Rust representation of `SHFILEOPSTRUCTW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShFileOpStruct {
    pub w_func: u32,
    pub from: Vec<String>,
    pub to: Vec<String>,
    pub f_flags: u16,
    pub progress_title: Option<String>,
}

/// Name collision mapping (`SHNAMEMAPPINGW`) populated when
/// `FOF_WANTMAPPINGHANDLE` is set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShNameMapping {
    pub old_path: String,
    pub new_path: String,
}

/// Outcome of `ShellFileOpEngine::sh_file_operation`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShFileOpResult {
    pub error_code: u32,
    pub any_operations_aborted: bool,
    pub name_mappings: Vec<ShNameMapping>,
}

/// A single reversible step recorded on the undo stack.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UndoStep {
    /// Undo a `FO_COPY` by removing the created destination path.
    RemoveCreated { created_path: String },
    /// Undo a `FO_MOVE` or `FO_RENAME` by moving `new_path` back to `old_path`.
    MoveBack { old_path: String, new_path: String },
    /// Undo a recycled `FO_DELETE` by restoring `bucket_index` from `BitBucket`.
    RestoreFromBucket { bucket_index: i32 },
}

/// A batch of steps belonging to one `SHFileOperation` invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UndoRecord {
    pub op_func: u32,
    pub steps: Vec<UndoStep>,
}

/// Stateful `SHFileOperation` engine with NT 5.1 undo stack and deterministic
/// deletion timestamp counter.
#[derive(Debug, Clone)]
pub struct ShellFileOpEngine {
    undo_stack: Vec<UndoRecord>,
    filetime_clock: u64,
}

impl Default for ShellFileOpEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellFileOpEngine {
    pub fn new() -> Self {
        Self {
            undo_stack: Vec::new(),
            // 2001-10-25 00:00:00 UTC in Windows FILETIME ticks (100ns since 1601).
            filetime_clock: 126_484_416_000_000_000,
        }
    }

    /// Sets the current FILETIME used when recycling deleted files.
    pub fn set_filetime_clock(&mut self, filetime: u64) {
        self.filetime_clock = filetime;
    }

    /// Returns the current undo stack depth.
    pub fn undo_depth(&self) -> usize {
        self.undo_stack.len()
    }

    /// Executes an NT 5.1 `SHFileOperation` (`FO_MOVE`, `FO_COPY`, `FO_DELETE`,
    /// `FO_RENAME`) against `ns` and `bb`.
    pub fn sh_file_operation(
        &mut self,
        ns: &mut ShellNamespace,
        bb: &mut BitBucket,
        op: &ShFileOpStruct,
    ) -> ShFileOpResult {
        if op.from.is_empty() {
            return ShFileOpResult {
                error_code: DE_INVALIDFILES,
                any_operations_aborted: true,
                name_mappings: Vec::new(),
            };
        }

        let allow_undo = (op.f_flags & FOF_ALLOWUNDO) != 0;
        let rename_on_collision = (op.f_flags & FOF_RENAMEONCOLLISION) != 0;
        let want_mappings = (op.f_flags & FOF_WANTMAPPINGHANDLE) != 0;
        let multi_dest = (op.f_flags & FOF_MULTIDESTFILES) != 0;
        let no_recursion = (op.f_flags & FOF_NORECURSION) != 0;
        let files_only = (op.f_flags & FOF_FILESONLY) != 0;

        let mut undo_steps: Vec<UndoStep> = Vec::new();
        let mut mappings: Vec<ShNameMapping> = Vec::new();

        match op.w_func {
            FO_DELETE => {
                for raw_src in &op.from {
                    let src = match canonicalize_fs_path(raw_src) {
                        Ok(c) => c,
                        Err(_) => {
                            return ShFileOpResult {
                                error_code: DE_INVALIDFILES,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    };
                    if src.len() <= 3 {
                        return ShFileOpResult {
                            error_code: DE_ROOTDIR,
                            any_operations_aborted: true,
                            name_mappings: mappings,
                        };
                    }
                    let node = match ns.get_node(&src) {
                        Some(n) => n.clone(),
                        None => {
                            return ShFileOpResult {
                                error_code: ERROR_FILE_NOT_FOUND,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    };
                    if files_only && node.kind != NamespaceNodeKind::File {
                        continue;
                    }
                    let removed = match ns.remove_subtree(&src) {
                        Ok(r) => r,
                        Err(_) => {
                            return ShFileOpResult {
                                error_code: ERROR_FILE_NOT_FOUND,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    };
                    if allow_undo {
                        for rnode in removed {
                            let is_dir = rnode.kind != NamespaceNodeKind::File;
                            self.filetime_clock = self.filetime_clock.wrapping_add(10_000_000);
                            if let Ok(rec) = bb.recycle_file(
                                &rnode.parsing_name,
                                rnode.data,
                                is_dir,
                                self.filetime_clock,
                            ) {
                                undo_steps.push(UndoStep::RestoreFromBucket {
                                    bucket_index: rec.info2_entry.i_index,
                                });
                            }
                        }
                    }
                }
            }
            FO_RENAME => {
                if op.from.len() > 1 {
                    return ShFileOpResult {
                        error_code: DE_MANYSRC1DEST,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                if op.to.len() != 1 {
                    return ShFileOpResult {
                        error_code: DE_MANYDEST,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                let src = match canonicalize_fs_path(&op.from[0]) {
                    Ok(c) => c,
                    Err(_) => {
                        return ShFileOpResult {
                            error_code: DE_INVALIDFILES,
                            any_operations_aborted: true,
                            name_mappings: mappings,
                        };
                    }
                };
                let dst = match canonicalize_fs_path(&op.to[0]) {
                    Ok(c) => c,
                    Err(_) => {
                        return ShFileOpResult {
                            error_code: DE_INVALIDFILES,
                            any_operations_aborted: true,
                            name_mappings: mappings,
                        };
                    }
                };
                if parent_fs_path(&src)
                    .map(|p| p.to_ascii_lowercase())
                    != parent_fs_path(&dst).map(|p| p.to_ascii_lowercase())
                {
                    return ShFileOpResult {
                        error_code: DE_DIFFDIR,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                if src.eq_ignore_ascii_case(&dst) {
                    return ShFileOpResult {
                        error_code: DE_SAMEFILE,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                let final_dst = if ns.exists(&dst) {
                    if rename_on_collision {
                        make_unique_name(ns, &dst, false)
                    } else if (op.f_flags & FOF_NOCONFIRMATION) != 0 {
                        let _ = ns.remove_subtree(&dst);
                        dst.clone()
                    } else {
                        return ShFileOpResult {
                            error_code: ERROR_ALREADY_EXISTS,
                            any_operations_aborted: true,
                            name_mappings: mappings,
                        };
                    }
                } else {
                    dst.clone()
                };

                if let Err(code) = move_subtree(ns, &src, &final_dst) {
                    return ShFileOpResult {
                        error_code: code,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                if want_mappings && !final_dst.eq_ignore_ascii_case(&dst) {
                    mappings.push(ShNameMapping {
                        old_path: src.clone(),
                        new_path: final_dst.clone(),
                    });
                }
                if allow_undo {
                    undo_steps.push(UndoStep::MoveBack {
                        old_path: src,
                        new_path: final_dst,
                    });
                }
            }
            FO_COPY | FO_MOVE => {
                if op.to.is_empty() {
                    return ShFileOpResult {
                        error_code: DE_INVALIDFILES,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                if multi_dest && op.to.len() != op.from.len() {
                    return ShFileOpResult {
                        error_code: DE_MANYDEST,
                        any_operations_aborted: true,
                        name_mappings: mappings,
                    };
                }
                let is_move = op.w_func == FO_MOVE;
                for (i, raw_src) in op.from.iter().enumerate() {
                    let src = match canonicalize_fs_path(raw_src) {
                        Ok(c) => c,
                        Err(_) => {
                            return ShFileOpResult {
                                error_code: DE_INVALIDFILES,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    };
                    let src_node = match ns.get_node(&src) {
                        Some(n) => n.clone(),
                        None => {
                            return ShFileOpResult {
                                error_code: ERROR_FILE_NOT_FOUND,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    };
                    if files_only && src_node.kind != NamespaceNodeKind::File {
                        continue;
                    }

                    let raw_to = if multi_dest { &op.to[i] } else { &op.to[0] };
                    let to_canon = match canonicalize_fs_path(raw_to) {
                        Ok(c) => c,
                        Err(_) => {
                            return ShFileOpResult {
                                error_code: DE_INVALIDFILES,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    };

                    // If destination is an existing folder (or multiple sources target a folder),
                    // place the item inside it using its leaf name.
                    let target = if ns.is_folder(&to_canon) || (!multi_dest && op.from.len() > 1) {
                        if !ns.exists(&to_canon) {
                            let _ = ns.create_folder_all(&to_canon);
                        }
                        join_path(&to_canon, leaf_name(&src))
                    } else {
                        to_canon
                    };

                    // Prevent copying/moving a folder into its own subtree.
                    if src_node.kind != NamespaceNodeKind::File && is_subtree_of(&src, &target) {
                        return ShFileOpResult {
                            error_code: DE_DESTSUBTREE,
                            any_operations_aborted: true,
                            name_mappings: mappings,
                        };
                    }

                    let final_target = if src.eq_ignore_ascii_case(&target) {
                        if !is_move && rename_on_collision {
                            make_unique_name(ns, &target, true)
                        } else {
                            return ShFileOpResult {
                                error_code: DE_SAMEFILE,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    } else if ns.exists(&target) {
                        if rename_on_collision {
                            make_unique_name(ns, &target, !is_move)
                        } else if (op.f_flags & FOF_NOCONFIRMATION) != 0 {
                            let _ = ns.remove_subtree(&target);
                            target.clone()
                        } else {
                            return ShFileOpResult {
                                error_code: ERROR_ALREADY_EXISTS,
                                any_operations_aborted: true,
                                name_mappings: mappings,
                            };
                        }
                    } else {
                        target.clone()
                    };

                    let op_res = if is_move {
                        move_subtree(ns, &src, &final_target)
                    } else {
                        copy_subtree(ns, &src, &final_target, !no_recursion)
                    };
                    if let Err(code) = op_res {
                        return ShFileOpResult {
                            error_code: code,
                            any_operations_aborted: true,
                            name_mappings: mappings,
                        };
                    }

                    if want_mappings && !final_target.eq_ignore_ascii_case(&target) {
                        mappings.push(ShNameMapping {
                            old_path: src.clone(),
                            new_path: final_target.clone(),
                        });
                    }
                    if allow_undo {
                        if is_move {
                            undo_steps.push(UndoStep::MoveBack {
                                old_path: src,
                                new_path: final_target,
                            });
                        } else {
                            undo_steps.push(UndoStep::RemoveCreated {
                                created_path: final_target,
                            });
                        }
                    }
                }
            }
            _ => {
                return ShFileOpResult {
                    error_code: ERROR_INVALID_PARAMETER,
                    any_operations_aborted: true,
                    name_mappings: mappings,
                };
            }
        }

        if allow_undo && !undo_steps.is_empty() {
            self.undo_stack.push(UndoRecord {
                op_func: op.w_func,
                steps: undo_steps,
            });
        }

        ShFileOpResult {
            error_code: DE_SUCCESS,
            any_operations_aborted: false,
            name_mappings: mappings,
        }
    }

    /// Pops and reverses the most recent undoable `SHFileOperation`.
    pub fn undo_last(&mut self, ns: &mut ShellNamespace, bb: &mut BitBucket) -> bool {
        let record = match self.undo_stack.pop() {
            Some(r) => r,
            None => return false,
        };
        // Replay steps in reverse order (so directories are restored before files, etc.).
        for step in record.steps.into_iter().rev() {
            match step {
                UndoStep::RemoveCreated { created_path } => {
                    let _ = ns.remove_subtree(&created_path);
                }
                UndoStep::MoveBack { old_path, new_path } => {
                    let _ = move_subtree(ns, &new_path, &old_path);
                }
                UndoStep::RestoreFromBucket { bucket_index } => {
                    if let Ok(restored) = bb.restore_file(bucket_index) {
                        if restored.is_dir {
                            let _ = ns.create_folder_all(&restored.original_path);
                        } else {
                            let _ = ns.create_file(&restored.original_path, restored.data, true);
                        }
                    }
                }
            }
        }
        true
    }
}

fn copy_subtree(
    ns: &mut ShellNamespace,
    src: &str,
    dst: &str,
    recurse: bool,
) -> Result<(), u32> {
    let node = ns.get_node(src).ok_or(ERROR_FILE_NOT_FOUND)?.clone();
    match node.kind {
        NamespaceNodeKind::File => {
            ns.create_file(dst, node.data, true)
                .map_err(|_| DE_INVALIDFILES)?;
            Ok(())
        }
        NamespaceNodeKind::Folder | NamespaceNodeKind::Drive => {
            ns.create_folder_all(dst).map_err(|_| DE_INVALIDFILES)?;
            if recurse {
                let children = ns.list_direct_fs_children(src);
                for child in children {
                    let child_dst = join_path(dst, leaf_name(&child));
                    copy_subtree(ns, &child, &child_dst, true)?;
                }
            }
            Ok(())
        }
        NamespaceNodeKind::VirtualFolder { .. } => Err(DE_INVALIDFILES),
    }
}

fn move_subtree(ns: &mut ShellNamespace, src: &str, dst: &str) -> Result<(), u32> {
    copy_subtree(ns, src, dst, true)?;
    ns.remove_subtree(src).map_err(|_| ERROR_FILE_NOT_FOUND)?;
    Ok(())
}

/// Generates a collision-free name using NT 5.1 Explorer conventions:
/// `"Copy of <name>"`, `"Copy (2) of <name>"`, etc. (for copies) or
/// `"<stem> (2)<ext>"` (for moves/renames).
fn make_unique_name(ns: &ShellNamespace, target: &str, copy_prefix: bool) -> String {
    let parent = parent_fs_path(target).unwrap_or_else(|| String::from("C:\\"));
    let name = leaf_name(target);

    if copy_prefix {
        let first = join_path(&parent, &format!("Copy of {}", name));
        if !ns.exists(&first) {
            return first;
        }
        let mut n = 2u32;
        loop {
            let candidate = join_path(&parent, &format!("Copy ({}) of {}", n, name));
            if !ns.exists(&candidate) {
                return candidate;
            }
            n += 1;
        }
    } else {
        let (stem, ext) = match name.rfind('.') {
            Some(idx) if idx > 0 => (&name[..idx], &name[idx..]),
            _ => (name, ""),
        };
        let mut n = 2u32;
        loop {
            let candidate = join_path(&parent, &format!("{} ({}){}", stem, n, ext));
            if !ns.exists(&candidate) {
                return candidate;
            }
            n += 1;
        }
    }
}

fn join_path(parent: &str, leaf: &str) -> String {
    if parent.ends_with('\\') {
        format!("{}{}", parent, leaf)
    } else {
        format!("{}\\{}", parent, leaf)
    }
}

fn is_subtree_of(parent: &str, candidate: &str) -> bool {
    let p = parent.to_ascii_lowercase();
    let c = candidate.to_ascii_lowercase();
    if p == c {
        return false;
    }
    let prefix = if p.ends_with('\\') { p } else { format!("{}\\", p) };
    c.starts_with(&prefix)
}

// ---------------------------------------------------------------------------
// AssocQueryString & ShellExecuteEx
// ---------------------------------------------------------------------------

/// Association definition for a file extension (e.g. `.txt`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileAssociation {
    pub extension: String,
    pub prog_id: String,
    pub friendly_doc_name: String,
    pub friendly_app_name: String,
    pub content_type: String,
    pub default_icon: String,
    pub direct_exec: bool,
    /// Map of lowercase verb (`"open"`, `"edit"`, `"print"`, `"runas"`) to
    /// `(executable, command_template)`.
    pub verbs: BTreeMap<String, (String, String)>,
}

/// Registry of file associations backing `AssocQueryString` and `ShellExecuteEx`.
#[derive(Debug, Clone)]
pub struct AssocRegistry {
    by_ext: BTreeMap<String, FileAssociation>,
}

impl Default for AssocRegistry {
    fn default() -> Self {
        Self::new_nt51_defaults()
    }
}

impl AssocRegistry {
    /// Builds the standard NT 5.1 Windows XP file association table.
    pub fn new_nt51_defaults() -> Self {
        let mut reg = Self {
            by_ext: BTreeMap::new(),
        };

        reg.register_assoc(
            ".txt",
            "txtfile",
            "Text Document",
            "Notepad",
            "text/plain",
            "C:\\WINDOWS\\system32\\shell32.dll,-152",
            false,
            &[
                ("open", "notepad.exe", "notepad.exe \"%1\""),
                ("edit", "notepad.exe", "notepad.exe \"%1\""),
                ("print", "notepad.exe", "notepad.exe /p \"%1\""),
            ],
        );
        reg.register_assoc(
            ".bmp",
            "Paint.Picture",
            "Bitmap Image",
            "Paint",
            "image/bmp",
            "C:\\WINDOWS\\system32\\mspaint.exe,1",
            false,
            &[
                ("open", "mspaint.exe", "mspaint.exe \"%1\""),
                ("edit", "mspaint.exe", "mspaint.exe \"%1\""),
                ("print", "mspaint.exe", "mspaint.exe /p \"%1\""),
            ],
        );
        reg.register_assoc(
            ".png",
            "pngfile",
            "PNG Image",
            "Paint",
            "image/png",
            "C:\\WINDOWS\\system32\\mspaint.exe,1",
            false,
            &[
                ("open", "mspaint.exe", "mspaint.exe \"%1\""),
                ("edit", "mspaint.exe", "mspaint.exe \"%1\""),
                ("print", "mspaint.exe", "mspaint.exe /p \"%1\""),
            ],
        );
        reg.register_assoc(
            ".bat",
            "batfile",
            "MS-DOS Batch File",
            "Windows Command Processor",
            "text/plain",
            "C:\\WINDOWS\\system32\\shell32.dll,-153",
            false,
            &[
                ("open", "cmd.exe", "cmd.exe /c \"%1\" %*"),
                ("edit", "notepad.exe", "notepad.exe \"%1\""),
                ("print", "notepad.exe", "notepad.exe /p \"%1\""),
                ("runas", "cmd.exe", "cmd.exe /c \"%1\" %*"),
            ],
        );
        reg.register_assoc(
            ".cmd",
            "cmdfile",
            "Windows NT Command Script",
            "Windows Command Processor",
            "text/plain",
            "C:\\WINDOWS\\system32\\shell32.dll,-153",
            false,
            &[
                ("open", "cmd.exe", "cmd.exe /c \"%1\" %*"),
                ("edit", "notepad.exe", "notepad.exe \"%1\""),
                ("print", "notepad.exe", "notepad.exe /p \"%1\""),
                ("runas", "cmd.exe", "cmd.exe /c \"%1\" %*"),
            ],
        );
        reg.register_assoc(
            ".ps1",
            "Microsoft.PowerShellScript.1",
            "Windows PowerShell Script",
            "Windows PowerShell",
            "text/plain",
            "C:\\WINDOWS\\system32\\WindowsPowerShell\\v1.0\\powershell.exe,0",
            false,
            &[
                ("open", "powershell.exe", "powershell.exe -File \"%1\" %*"),
                ("edit", "notepad.exe", "notepad.exe \"%1\""),
                ("runas", "powershell.exe", "powershell.exe -File \"%1\" %*"),
            ],
        );
        reg.register_assoc(
            ".reg",
            "regfile",
            "Registration Entries",
            "Registry Editor",
            "text/plain",
            "C:\\WINDOWS\\regedit.exe,1",
            false,
            &[
                ("open", "regedit.exe", "regedit.exe \"%1\""),
                ("edit", "notepad.exe", "notepad.exe \"%1\""),
                ("print", "notepad.exe", "notepad.exe /p \"%1\""),
                ("runas", "regedit.exe", "regedit.exe \"%1\""),
            ],
        );
        reg.register_assoc(
            ".rtf",
            "rtffile",
            "Rich Text Format",
            "WordPad",
            "application/msword",
            "C:\\Program Files\\Windows NT\\Accessories\\wordpad.exe,1",
            false,
            &[
                ("open", "wordpad.exe", "wordpad.exe \"%1\""),
                ("edit", "wordpad.exe", "wordpad.exe \"%1\""),
                ("print", "wordpad.exe", "wordpad.exe /p \"%1\""),
            ],
        );
        reg.register_assoc(
            ".exe",
            "exefile",
            "Application",
            "Application",
            "application/x-msdownload",
            "%1",
            true,
            &[
                ("open", "%1", "\"%1\" %*"),
                ("runas", "%1", "\"%1\" %*"),
            ],
        );
        reg.register_assoc(
            ".com",
            "comfile",
            "MS-DOS Application",
            "MS-DOS Application",
            "application/x-msdownload",
            "C:\\WINDOWS\\system32\\shell32.dll,2",
            true,
            &[
                ("open", "%1", "\"%1\" %*"),
                ("runas", "%1", "\"%1\" %*"),
            ],
        );

        reg
    }

    #[allow(clippy::too_many_arguments)]
    pub fn register_assoc(
        &mut self,
        ext: &str,
        prog_id: &str,
        friendly_doc_name: &str,
        friendly_app_name: &str,
        content_type: &str,
        default_icon: &str,
        direct_exec: bool,
        verbs: &[(&str, &str, &str)],
    ) {
        let norm_ext = if ext.starts_with('.') {
            ext.to_ascii_lowercase()
        } else {
            format!(".{}", ext.to_ascii_lowercase())
        };
        let mut verb_map = BTreeMap::new();
        for &(v, exe, cmd) in verbs {
            verb_map.insert(v.to_ascii_lowercase(), (exe.to_string(), cmd.to_string()));
        }
        self.by_ext.insert(
            norm_ext.clone(),
            FileAssociation {
                extension: norm_ext,
                prog_id: prog_id.to_string(),
                friendly_doc_name: friendly_doc_name.to_string(),
                friendly_app_name: friendly_app_name.to_string(),
                content_type: content_type.to_string(),
                default_icon: default_icon.to_string(),
                direct_exec,
                verbs: verb_map,
            },
        );
    }

    /// `AssocQueryString`: queries association metadata for an extension
    /// (e.g. `".txt"` or a full path `"C:\\notes.txt"`) or ProgID.
    pub fn assoc_query_string(
        &self,
        _flags: u32,
        str_kind: u32,
        assoc: &str,
        verb: Option<&str>,
    ) -> Result<String, u32> {
        let ext = extract_extension_or_key(assoc);
        let entry = self
            .by_ext
            .get(&ext)
            .or_else(|| {
                self.by_ext
                    .values()
                    .find(|a| a.prog_id.eq_ignore_ascii_case(assoc))
            })
            .ok_or(SE_ERR_NOASSOC)?;

        let verb_key = verb
            .filter(|v| !v.is_empty())
            .unwrap_or("open")
            .to_ascii_lowercase();

        match str_kind {
            ASSOCSTR_COMMAND => entry
                .verbs
                .get(&verb_key)
                .map(|(_, cmd)| cmd.clone())
                .ok_or(SE_ERR_NOASSOC),
            ASSOCSTR_EXECUTABLE => entry
                .verbs
                .get(&verb_key)
                .map(|(exe, _)| exe.clone())
                .ok_or(SE_ERR_NOASSOC),
            ASSOCSTR_FRIENDLYDOCNAME => Ok(entry.friendly_doc_name.clone()),
            ASSOCSTR_FRIENDLYAPPNAME => Ok(entry.friendly_app_name.clone()),
            ASSOCSTR_CONTENTTYPE => Ok(entry.content_type.clone()),
            ASSOCSTR_DEFAULTICON => Ok(entry.default_icon.clone()),
            _ => Err(SE_ERR_ASSOCINCOMPLETE),
        }
    }

    /// Looks up a `FileAssociation` by path or extension.
    pub fn lookup(&self, path_or_ext: &str) -> Option<&FileAssociation> {
        let ext = extract_extension_or_key(path_or_ext);
        self.by_ext.get(&ext)
    }
}

/// Rust representation of `SHELLEXECUTEINFOW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellExecuteInfo {
    pub f_mask: u32,
    pub verb: Option<String>,
    pub file: String,
    pub parameters: Option<String>,
    pub directory: Option<String>,
    pub n_show: i32,
    pub pidl: Option<Pidl>,
    pub class_name: Option<String>,
}

impl Default for ShellExecuteInfo {
    fn default() -> Self {
        Self {
            f_mask: 0,
            verb: None,
            file: String::new(),
            parameters: None,
            directory: None,
            n_show: SW_SHOWNORMAL,
            pidl: None,
            class_name: None,
        }
    }
}

/// Resolved launch action returned by `shell_execute_ex`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellExecuteAction {
    LaunchProcess {
        executable: String,
        command_line: String,
        working_dir: String,
        n_show: i32,
        elevated: bool,
    },
    ShowProperties {
        target: String,
    },
    OpenSearch {
        target_dir: String,
    },
}

/// Outcome of `shell_execute_ex`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellExecuteResult {
    pub succeeded: bool,
    pub h_inst_app: u32,
    pub action: Option<ShellExecuteAction>,
}

/// Executes NT 5.1 `ShellExecuteEx` resolution for verbs `open`, `edit`,
/// `print`, `explore`, `find`, `properties`, and `runas`.
pub fn shell_execute_ex(
    ns: &ShellNamespace,
    assocs: &AssocRegistry,
    info: &ShellExecuteInfo,
) -> ShellExecuteResult {
    // Resolve target path from PIDL when SEE_MASK_IDLIST / SEE_MASK_INVOKEIDLIST is set.
    let use_pidl = (info.f_mask & SEE_MASK_IDLIST) != 0;
    let target = if use_pidl {
        match &info.pidl {
            Some(pidl) => match ns.get_display_name_of(pidl, SHGDN_FORPARSING) {
                Ok(p) => p,
                Err(_) => {
                    return ShellExecuteResult {
                        succeeded: false,
                        h_inst_app: SE_ERR_FNF,
                        action: None,
                    };
                }
            },
            None => {
                return ShellExecuteResult {
                    succeeded: false,
                    h_inst_app: SE_ERR_FNF,
                    action: None,
                };
            }
        }
    } else {
        info.file.trim().to_string()
    };

    if target.is_empty() {
        return ShellExecuteResult {
            succeeded: false,
            h_inst_app: SE_ERR_FNF,
            action: None,
        };
    }

    let verb = info
        .verb
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .unwrap_or("open")
        .to_ascii_lowercase();

    let params = info.parameters.as_deref().unwrap_or("");
    let working_dir = info
        .directory
        .clone()
        .filter(|d| !d.is_empty())
        .or_else(|| {
            canonicalize_fs_path(&target)
                .ok()
                .and_then(|c| parent_fs_path(&c))
        })
        .unwrap_or_else(|| String::from("C:\\"));

    let is_folder = ns.is_folder(&target) || target.starts_with("::");
    let is_elevated = verb == "runas";

    // Handle shell-wide special verbs first.
    match verb.as_str() {
        "properties" => {
            if !ns.exists(&target) && !target.starts_with("::") {
                return ShellExecuteResult {
                    succeeded: false,
                    h_inst_app: SE_ERR_FNF,
                    action: None,
                };
            }
            return ShellExecuteResult {
                succeeded: true,
                h_inst_app: SE_HINST_SUCCESS,
                action: Some(ShellExecuteAction::ShowProperties { target }),
            };
        }
        "find" => {
            if !is_folder {
                return ShellExecuteResult {
                    succeeded: false,
                    h_inst_app: SE_ERR_PNF,
                    action: None,
                };
            }
            return ShellExecuteResult {
                succeeded: true,
                h_inst_app: SE_HINST_SUCCESS,
                action: Some(ShellExecuteAction::OpenSearch { target_dir: target }),
            };
        }
        "explore" => {
            if !is_folder {
                return ShellExecuteResult {
                    succeeded: false,
                    h_inst_app: SE_ERR_PNF,
                    action: None,
                };
            }
            return ShellExecuteResult {
                succeeded: true,
                h_inst_app: SE_HINST_SUCCESS,
                action: Some(ShellExecuteAction::LaunchProcess {
                    executable: String::from("explorer.exe"),
                    command_line: format!("explorer.exe /e,\"{}\"", target),
                    working_dir,
                    n_show: info.n_show,
                    elevated: false,
                }),
            };
        }
        _ => {}
    }

    // Opening a folder launches explorer.exe.
    if is_folder && verb == "open" {
        return ShellExecuteResult {
            succeeded: true,
            h_inst_app: SE_HINST_SUCCESS,
            action: Some(ShellExecuteAction::LaunchProcess {
                executable: String::from("explorer.exe"),
                command_line: format!("explorer.exe \"{}\"", target),
                working_dir,
                n_show: info.n_show,
                elevated: false,
            }),
        };
    }

    // Resolve via explicit class override or extension association.
    let lookup_key = info
        .class_name
        .as_deref()
        .filter(|_| (info.f_mask & SEE_MASK_CLASSNAME) != 0)
        .unwrap_or(&target);

    let assoc = match assocs.lookup(lookup_key).or_else(|| {
        assocs
            .by_ext
            .values()
            .find(|a| a.prog_id.eq_ignore_ascii_case(lookup_key))
    }) {
        Some(a) => a,
        None => {
            return ShellExecuteResult {
                succeeded: false,
                h_inst_app: SE_ERR_NOASSOC,
                action: None,
            };
        }
    };

    let (exe_tpl, cmd_tpl) = match assoc.verbs.get(&verb) {
        Some(pair) => pair,
        None => {
            return ShellExecuteResult {
                succeeded: false,
                h_inst_app: SE_ERR_NOASSOC,
                action: None,
            };
        }
    };

    let executable = if assoc.direct_exec || exe_tpl == "%1" {
        target.clone()
    } else {
        exe_tpl.clone()
    };

    let command_line = expand_command_template(cmd_tpl, &target, params);

    ShellExecuteResult {
        succeeded: true,
        h_inst_app: SE_HINST_SUCCESS,
        action: Some(ShellExecuteAction::LaunchProcess {
            executable,
            command_line,
            working_dir,
            n_show: info.n_show,
            elevated: is_elevated,
        }),
    }
}

fn expand_command_template(template: &str, file: &str, params: &str) -> String {
    let mut out = template.replace("%1", file);
    if out.contains("%*") {
        if params.is_empty() {
            out = out.replace(" %*", "").replace("%*", "");
        } else {
            out = out.replace("%*", params);
        }
    } else if !params.is_empty() {
        out.push(' ');
        out.push_str(params);
    }
    out.trim().to_string()
}

fn extract_extension_or_key(input: &str) -> String {
    let trimmed = input.trim();
    if trimmed.starts_with('.') && !trimmed.contains('\\') && !trimmed.contains('/') {
        return trimmed.to_ascii_lowercase();
    }
    let leaf = match trimmed.rfind(|c| c == '\\' || c == '/') {
        Some(idx) => &trimmed[idx + 1..],
        None => trimmed,
    };
    match leaf.rfind('.') {
        Some(idx) => leaf[idx..].to_ascii_lowercase(),
        None => trimmed.to_ascii_lowercase(),
    }
}
