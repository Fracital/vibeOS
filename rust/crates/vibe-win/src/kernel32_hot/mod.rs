//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the hottest
//! `kernel32.dll`, `kernelbase.dll`, and `ntdll.dll` base runtime APIs
//! (heap, virtual memory, synchronization, TLS/FLS, module loader + resources,
//! file I/O + Win32 globbing, clocks, environment, errors, and code pages).

#![forbid(unsafe_code)]

pub mod heap_vmem_sync;
pub mod loader_fs_time;

pub use heap_vmem_sync::{
    CsId, FiberId, GuestPtr, HeapHandle, MemoryBasicInformation, ProcessHeap, SrwLockId,
    SyncHandle, SyncPrimitives, ThreadId, VirtualMemoryManager, ALLOCATION_GRANULARITY,
    CURRENT_PROCESS_HANDLE, FLS_OUT_OF_INDEXES, HEAP_CREATE_ENABLE_EXECUTE,
    HEAP_GENERATE_EXCEPTIONS, HEAP_GROWABLE, HEAP_NO_SERIALIZE, HEAP_REALLOC_IN_PLACE_ONLY,
    HEAP_ZERO_MEMORY, INFINITE, INVALID_HEAP_HANDLE, MAXIMUM_WAIT_OBJECTS, MAX_FLS_SLOTS,
    MAX_TLS_SLOTS, MEM_COMMIT, MEM_DECOMMIT, MEM_FREE, MEM_IMAGE, MEM_MAPPED, MEM_PRIVATE,
    MEM_RELEASE, MEM_RESERVE, MEM_RESET, MEM_TOP_DOWN, PAGE_EXECUTE, PAGE_EXECUTE_READ,
    PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_NOACCESS, PAGE_NOCACHE,
    PAGE_READONLY, PAGE_READWRITE, PAGE_SIZE, PAGE_WRITECOMBINE, PAGE_WRITECOPY,
    TLS_OUT_OF_INDEXES, WAIT_ABANDONED, WAIT_FAILED, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
pub use loader_fs_time::{
    file_time_to_system_time, win32_wildcard_match, DllDirCookie, FileHandle, FileIoHost, FileTime,
    FindHandle, HGlobal, HModule, HResource, ModuleExport, ModuleImage, ModuleLoader,
    ModuleResource, ProcLookup, ResourceId, SystemTime, TimeEnvHost, Win32FileAttributeData,
    Win32FindDataW, CP_ACP, CP_OEMCP, CP_UTF8, CREATE_ALWAYS, CREATE_NEW, ERROR_ACCESS_DENIED,
    ERROR_ALREADY_EXISTS, ERROR_DIR_NOT_EMPTY, ERROR_ENVVAR_NOT_FOUND, ERROR_FILE_EXISTS,
    ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER,
    ERROR_MOD_NOT_FOUND, ERROR_NOT_ENOUGH_MEMORY, ERROR_NO_MORE_FILES,
    ERROR_NO_UNICODE_TRANSLATION, ERROR_PATH_NOT_FOUND, ERROR_PROC_NOT_FOUND,
    ERROR_SHARING_VIOLATION, ERROR_SUCCESS, FILE_ATTRIBUTE_ARCHIVE, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_SYSTEM,
    FILE_ATTRIBUTE_TEMPORARY, FILE_BEGIN, FILE_CURRENT, FILE_END, FORMAT_MESSAGE_FROM_SYSTEM,
    FORMAT_MESSAGE_IGNORE_INSERTS, GENERIC_ALL, GENERIC_EXECUTE, GENERIC_READ, GENERIC_WRITE,
    INVALID_FILE_ATTRIBUTES, LOAD_IGNORE_CODE_AUTHZ_LEVEL, LOAD_LIBRARY_AS_DATAFILE,
    LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE, LOAD_LIBRARY_AS_IMAGE_RESOURCE,
    LOAD_LIBRARY_SEARCH_APPLICATION_DIR, LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
    LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
    LOAD_LIBRARY_SEARCH_USER_DIRS, LOAD_WITH_ALTERED_SEARCH_PATH, MB_ERR_INVALID_CHARS,
    MOVEFILE_COPY_ALLOWED, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, OPEN_ALWAYS,
    OPEN_EXISTING, RT_BITMAP, RT_CURSOR, RT_DIALOG, RT_GROUP_ICON, RT_ICON, RT_MANIFEST, RT_MENU,
    RT_MESSAGETABLE, RT_RCDATA, RT_STRING, RT_VERSION, TRUNCATE_EXISTING, WC_ERR_INVALID_CHARS,
};

/// Unified `kernel32.dll` + `kernelbase.dll` + `ntdll.dll` base runtime combining
/// heap, virtual memory, synchronization, module loader, virtual filesystem,
/// clocks, environment variables, `LastError`, and code-page conversion.
#[derive(Debug, Clone)]
pub struct Kernel32HotRuntime {
    pub heap: ProcessHeap,
    pub vmem: VirtualMemoryManager,
    pub sync: SyncPrimitives,
    pub loader: ModuleLoader,
    pub fs: FileIoHost,
    pub time_env: TimeEnvHost,
}

impl Default for Kernel32HotRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl Kernel32HotRuntime {
    pub fn new() -> Self {
        Self {
            heap: ProcessHeap::new(),
            vmem: VirtualMemoryManager::new(),
            sync: SyncPrimitives::new(),
            loader: ModuleLoader::new(),
            fs: FileIoHost::new(),
            time_env: TimeEnvHost::new(),
        }
    }

    /// Opens or creates a file via `CreateFileW` and updates the thread's `LastError`
    /// (`ERROR_ALREADY_EXISTS` when opening an existing file with `CREATE_ALWAYS`/`OPEN_ALWAYS`).
    pub fn create_file_w(
        &mut self,
        thread_id: ThreadId,
        path: &str,
        desired_access: u32,
        creation_disposition: u32,
        flags_and_attrs: u32,
    ) -> Option<FileHandle> {
        let now = self
            .time_env
            .get_system_time_precise_as_file_time()
            .to_u64();
        self.fs.set_timestamp(now);
        match self
            .fs
            .create_file_w(path, desired_access, creation_disposition, flags_and_attrs)
        {
            Ok((handle, existed)) => {
                if existed
                    && (creation_disposition == CREATE_ALWAYS
                        || creation_disposition == OPEN_ALWAYS)
                {
                    self.time_env.set_last_error(thread_id, ERROR_ALREADY_EXISTS);
                } else {
                    self.time_env.set_last_error(thread_id, ERROR_SUCCESS);
                }
                Some(handle)
            }
            Err(err) => {
                self.time_env.set_last_error(thread_id, err);
                None
            }
        }
    }

    /// Loads a DLL via `LoadLibraryExW` and updates the thread's `LastError`.
    pub fn load_library_ex_w(
        &mut self,
        thread_id: ThreadId,
        name: &str,
        flags: u32,
    ) -> Option<HModule> {
        match self.loader.load_library_ex_w(name, flags) {
            Some(h) => {
                self.time_env.set_last_error(thread_id, ERROR_SUCCESS);
                Some(h)
            }
            None => {
                self.time_env.set_last_error(thread_id, ERROR_MOD_NOT_FOUND);
                None
            }
        }
    }

    /// Resolves an export via `GetProcAddress` and updates the thread's `LastError`.
    pub fn get_proc_address(
        &mut self,
        thread_id: ThreadId,
        module: HModule,
        lookup: ProcLookup<'_>,
    ) -> Option<u64> {
        match self.loader.get_proc_address(module, lookup) {
            Some(addr) => {
                self.time_env.set_last_error(thread_id, ERROR_SUCCESS);
                Some(addr)
            }
            None => {
                self.time_env.set_last_error(thread_id, ERROR_PROC_NOT_FOUND);
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_process_heap_lifecycle_and_size_class_reuse() {
        let mut heap = ProcessHeap::new();
        let proc_h = heap.get_process_heap();
        assert_ne!(proc_h, INVALID_HEAP_HANDLE);
        // Default process heap cannot be destroyed.
        assert!(!heap.heap_destroy(proc_h));

        // Private heap with fixed max size.
        let priv_h = heap.heap_create(0, 0, 1024);
        assert_ne!(priv_h, INVALID_HEAP_HANDLE);

        // Allocate via RtlAllocateHeap and write dirty bytes.
        let p1 = heap.rtl_allocate_heap(priv_h, HEAP_ZERO_MEMORY, 40);
        assert_ne!(p1, 0);
        assert_eq!(heap.heap_size(priv_h, 0, p1), Some(40));
        assert!(heap.write_memory(priv_h, p1, &[0xAA; 40]));
        assert!(heap.heap_validate(priv_h, 0, p1));
        assert!(heap.heap_validate(priv_h, 0, 0));

        // Free and reallocate same size class -> O(1) reuse of exact same address.
        assert!(heap.rtl_free_heap(priv_h, 0, p1));
        assert!(!heap.rtl_free_heap(priv_h, 0, p1)); // double-free fails
        let p2 = heap.heap_alloc(priv_h, HEAP_ZERO_MEMORY, 44);
        assert_eq!(p2, p1, "size-class free list should reuse block in O(1)");
        assert_eq!(heap.read_memory(priv_h, p2, 44), Some(&[0u8; 44][..]));

        // HeapReAlloc in-place within same 48-byte size class, then relocating above it.
        assert!(heap.write_memory(priv_h, p2, &[0x55; 44]));
        let p3 = heap.heap_realloc(priv_h, HEAP_REALLOC_IN_PLACE_ONLY | HEAP_ZERO_MEMORY, p2, 48);
        assert_eq!(p3, p2);
        assert_eq!(heap.read_memory(priv_h, p3, 48).unwrap()[44..48], [0; 4]);
        // In-place beyond capacity must fail.
        assert_eq!(
            heap.heap_realloc(priv_h, HEAP_REALLOC_IN_PLACE_ONLY, p3, 128),
            0
        );
        // Relocating realloc succeeds and preserves existing bytes.
        let p4 = heap.heap_realloc(priv_h, HEAP_ZERO_MEMORY, p3, 128);
        assert_ne!(p4, 0);
        assert_ne!(p4, p3);
        let mem = heap.read_memory(priv_h, p4, 128).unwrap();
        assert_eq!(&mem[..44], &[0x55; 44]);
        assert_eq!(&mem[44..128], &[0u8; 84]);
        assert!(heap.heap_validate(priv_h, 0, 0));

        // Exceeding maximum_size returns NULL.
        assert_eq!(heap.heap_alloc(priv_h, 0, 2048), 0);
        assert!(heap.heap_destroy(priv_h));
        assert!(!heap.heap_validate(priv_h, 0, 0));
    }

    #[test]
    fn test_virtual_memory_reserve_commit_protect_query_free() {
        let mut vm = VirtualMemoryManager::new();

        // Reserve 128 KiB without committing.
        let base = vm
            .virtual_alloc(0, 128 * 1024, MEM_RESERVE, PAGE_READWRITE)
            .expect("reserve");
        assert_eq!(base % ALLOCATION_GRANULARITY, 0);

        let mbi = vm.virtual_query(base);
        assert_eq!(mbi.base_address, base);
        assert_eq!(mbi.allocation_base, base);
        assert_eq!(mbi.region_size, 128 * 1024);
        assert_eq!(mbi.state, MEM_RESERVE);
        assert_eq!(mbi.protect, 0);
        assert_eq!(mbi.mem_type, MEM_PRIVATE);

        // Commit first 2 pages (8 KiB).
        let c = vm
            .virtual_alloc(base, 2 * PAGE_SIZE, MEM_COMMIT, PAGE_READWRITE)
            .expect("commit");
        assert_eq!(c, base);
        assert!(vm.write_bytes(base + 16, b"vibeOS-vmem"));
        assert_eq!(vm.read_bytes(base + 16, 11).unwrap(), b"vibeOS-vmem");

        // Change page 0 to PAGE_READONLY; writes must now fail while reads succeed.
        let old_prot = vm
            .virtual_protect(base, PAGE_SIZE, PAGE_READONLY)
            .expect("protect");
        assert_eq!(old_prot, PAGE_READWRITE);
        assert!(!vm.write_bytes(base + 16, b"fail"));
        assert_eq!(vm.read_bytes(base + 16, 11).unwrap(), b"vibeOS-vmem");

        // VirtualQuery must split into 3 distinct regions: 4K RO, 4K RW, 120K RESERVED.
        let q0 = vm.virtual_query(base);
        assert_eq!((q0.region_size, q0.state, q0.protect), (PAGE_SIZE, MEM_COMMIT, PAGE_READONLY));
        let q1 = vm.virtual_query(base + PAGE_SIZE);
        assert_eq!((q1.region_size, q1.state, q1.protect), (PAGE_SIZE, MEM_COMMIT, PAGE_READWRITE));
        let q2 = vm.virtual_query(base + 2 * PAGE_SIZE);
        assert_eq!((q2.region_size, q2.state, q2.protect), (128 * 1024 - 2 * PAGE_SIZE, MEM_RESERVE, 0));

        // Decommit page 0, then release the full reservation.
        assert!(vm.virtual_free(base, PAGE_SIZE, MEM_DECOMMIT));
        assert_eq!(vm.virtual_query(base).state, MEM_RESERVE);
        assert!(!vm.virtual_free(base, PAGE_SIZE, MEM_RELEASE)); // size must be 0 for MEM_RELEASE
        assert!(vm.virtual_free(base, 0, MEM_RELEASE));
        assert_eq!(vm.virtual_query(base).state, MEM_FREE);

        // MEM_TOP_DOWN allocates near the top of user address space.
        let hi = vm
            .virtual_alloc(0, PAGE_SIZE, MEM_RESERVE | MEM_COMMIT | MEM_TOP_DOWN, PAGE_READWRITE)
            .expect("top-down");
        assert!(hi > 0x7000_0000_0000);
    }

    #[test]
    fn test_sync_primitives_cs_srw_wait_tls_fls() {
        let mut sync = SyncPrimitives::new();

        // Critical Section: recursive on thread 1, contended on thread 2.
        let cs = sync.initialize_critical_section_and_spin_count(4000);
        assert_eq!(sync.critical_section_spin_count(cs), Some(4000));
        assert!(sync.enter_critical_section(cs, 1));
        assert!(sync.try_enter_critical_section(cs, 1));
        assert!(!sync.try_enter_critical_section(cs, 2));
        assert!(sync.leave_critical_section(cs, 1));
        assert!(!sync.try_enter_critical_section(cs, 2));
        assert!(sync.leave_critical_section(cs, 1));
        assert!(sync.try_enter_critical_section(cs, 2));
        assert!(sync.delete_critical_section(cs));

        // SRWLock: multiple shared readers allowed, exclusive blocks both.
        let srw = sync.initialize_srw_lock();
        assert!(sync.acquire_srw_lock_shared(srw));
        assert!(sync.acquire_srw_lock_shared(srw));
        assert!(!sync.acquire_srw_lock_exclusive(srw, 1));
        assert!(sync.release_srw_lock_shared(srw));
        assert!(sync.release_srw_lock_shared(srw));
        assert!(sync.acquire_srw_lock_exclusive(srw, 1));
        assert!(!sync.acquire_srw_lock_shared(srw));
        assert!(sync.release_srw_lock_exclusive(srw, 1));

        // Event (auto-reset), Mutex, Semaphore + WaitForMultipleObjects atomicity.
        let (ev_auto, existed) = sync.create_event_w(false, false, Some("Global\\Ev1"));
        assert!(!existed);
        let (ev_dup, existed2) = sync.create_event_w(false, false, Some("Global\\Ev1"));
        assert!(existed2 && ev_dup == ev_auto);
        let (mtx, _) = sync.create_mutex_w(false, 1, None);
        let (sem, _) = sync.create_semaphore_w(1, 2, None).unwrap();

        // wait_all must NOT consume mtx or sem while ev_auto is unsignaled!
        assert_eq!(
            sync.wait_for_multiple_objects(&[ev_auto, mtx, sem], true, 1, 0),
            WAIT_TIMEOUT
        );
        // Set event -> wait_all now succeeds atomically.
        assert!(sync.set_event(ev_auto));
        assert_eq!(
            sync.wait_for_multiple_objects(&[ev_auto, mtx, sem], true, 1, 0),
            WAIT_OBJECT_0
        );
        // Auto-reset event is now unsignaled, semaphore count is 0, mutex owned by thread 1.
        assert_eq!(sync.wait_for_single_object(ev_auto, 1, 0), WAIT_TIMEOUT);
        assert_eq!(sync.wait_for_single_object(sem, 1, 0), WAIT_TIMEOUT);
        assert_eq!(sync.wait_for_single_object(mtx, 2, 0), WAIT_TIMEOUT);
        assert!(sync.release_mutex(mtx, 1));
        assert_eq!(sync.release_semaphore(sem, 2), Some(0));
        assert_eq!(sync.release_semaphore(sem, 1), None); // exceeds max 2

        // wait_any returns WAIT_OBJECT_0 + index of first signaled object.
        assert_eq!(
            sync.wait_for_multiple_objects(&[ev_auto, mtx, sem], false, 2, 0),
            WAIT_OBJECT_0 + 1
        );

        // TLS & FLS
        let tls_idx = sync.tls_alloc();
        assert_ne!(tls_idx, TLS_OUT_OF_INDEXES);
        assert_eq!(sync.tls_get_value(1, tls_idx), Some(0));
        assert!(sync.tls_set_value(1, tls_idx, 0xDEAD_BEEF));
        assert_eq!(sync.tls_get_value(1, tls_idx), Some(0xDEAD_BEEF));
        assert_eq!(sync.tls_get_value(2, tls_idx), Some(0));
        assert!(sync.tls_free(tls_idx));
        assert_eq!(sync.tls_get_value(1, tls_idx), None);

        let fls_idx = sync.fls_alloc(Some(0xCAFE));
        assert_ne!(fls_idx, FLS_OUT_OF_INDEXES);
        assert!(sync.fls_set_value(10, fls_idx, 0x1234));
        assert_eq!(sync.fls_get_value(10, fls_idx), Some(0x1234));
        let cbs = sync.fls_free(fls_idx).unwrap();
        assert_eq!(cbs, vec![(0xCAFE, 0x1234)]);
    }

    #[test]
    fn test_module_loader_exports_forwarders_and_resources() {
        let mut loader = ModuleLoader::new();

        loader.register_image(ModuleImage {
            file_name: "ntdll.dll".to_string(),
            full_path: "C:\\Windows\\System32\\ntdll.dll".to_string(),
            base_address: 0x7FF0_0000_0000,
            exports: vec![ModuleExport {
                name: Some("RtlAllocateHeap".to_string()),
                ordinal: 42,
                address: 0x7FF0_0001_2340,
                forwarder: None,
            }],
            resources: Vec::new(),
            pinned: true,
        });

        let custom_dir = loader.add_dll_directory("C:\\CustomDlls");
        loader.register_image(ModuleImage {
            file_name: "kernel32.dll".to_string(),
            full_path: "C:\\CustomDlls\\kernel32.dll".to_string(),
            base_address: 0x7FF1_0000_0000,
            exports: vec![
                ModuleExport {
                    name: Some("HeapAlloc".to_string()),
                    ordinal: 100,
                    address: 0,
                    forwarder: Some("NTDLL.RtlAllocateHeap".to_string()),
                },
                ModuleExport {
                    name: None,
                    ordinal: 7,
                    address: 0x7FF1_0000_7777,
                    forwarder: None,
                },
            ],
            resources: vec![ModuleResource {
                res_type: ResourceId::Int(RT_RCDATA),
                res_name: ResourceId::Name("CONFIG".to_string()),
                lang_id: 0x0409,
                data: b"{\"mode\":\"fast\"}".to_vec(),
            }],
            pinned: false,
        });

        let h_nt = loader
            .load_library_ex_w("NTDLL", LOAD_LIBRARY_SEARCH_SYSTEM32)
            .expect("load ntdll");
        let h_k32 = loader
            .load_library_ex_w("kernel32", LOAD_LIBRARY_SEARCH_USER_DIRS)
            .expect("load kernel32 from user dir");
        assert_eq!(loader.get_module_handle_w(Some("KERNEL32.DLL")), Some(h_k32));
        assert_eq!(
            loader.get_module_file_name_w(Some(h_k32)).as_deref(),
            Some("C:\\CustomDlls\\kernel32.dll")
        );

        // Forwarded export resolves through NTDLL, ordinal export resolves directly.
        assert_eq!(
            loader.get_proc_address(h_k32, ProcLookup::ByName("HeapAlloc")),
            Some(0x7FF0_0001_2340)
        );
        // Export names are case-sensitive in Win32.
        assert_eq!(
            loader.get_proc_address(h_k32, ProcLookup::ByName("heapalloc")),
            None
        );
        assert_eq!(
            loader.get_proc_address(h_k32, ProcLookup::ByOrdinal(7)),
            Some(0x7FF1_0000_7777)
        );

        // Resource lookup pipeline.
        let r_info = loader
            .find_resource_w(
                Some(h_k32),
                &ResourceId::Name("config".to_string()),
                &ResourceId::Int(RT_RCDATA),
            )
            .expect("find resource");
        assert_eq!(loader.sizeof_resource(Some(h_k32), r_info), 15);
        let r_global = loader.load_resource(Some(h_k32), r_info).expect("load resource");
        assert_eq!(loader.lock_resource(r_global), Some(&b"{\"mode\":\"fast\"}"[..]));

        // Refcounting & FreeLibrary.
        assert_eq!(loader.load_library_ex_w("kernel32.dll", 0), Some(h_k32));
        assert!(loader.free_library(h_k32));
        assert_eq!(loader.get_module_handle_w(Some("kernel32")), Some(h_k32));
        assert!(loader.free_library(h_k32));
        assert_eq!(loader.get_module_handle_w(Some("kernel32")), None);

        // Pinned module remains loaded even after FreeLibrary.
        assert!(loader.free_library(h_nt));
        assert_eq!(loader.get_module_handle_w(Some("ntdll")), Some(h_nt));
        assert!(loader.remove_dll_directory(custom_dir));
    }

    #[test]
    fn test_file_io_dispositions_seek_glob_move_delete() {
        let mut fs = FileIoHost::new();
        assert!(fs.get_temp_path_w().ends_with('\\'));
        assert_eq!(
            fs.get_full_path_name_w("C:\\Windows\\System32\\..\\explorer.exe"),
            "C:\\Windows\\explorer.exe"
        );

        fs.create_directory_w("C:\\Work").unwrap();
        assert_eq!(fs.create_directory_w("C:\\Work"), Err(ERROR_ALREADY_EXISTS));

        // CREATE_NEW succeeds once, fails second time with ERROR_FILE_EXISTS.
        let (h, existed) = fs
            .create_file_w("C:\\Work\\alpha.txt", GENERIC_READ | GENERIC_WRITE, CREATE_NEW, 0)
            .unwrap();
        assert!(!existed);
        assert_eq!(
            fs.create_file_w("C:\\Work\\ALPHA.TXT", GENERIC_WRITE, CREATE_NEW, 0),
            Err(ERROR_FILE_EXISTS)
        );
        assert_eq!(fs.write_file(h, b"Hello, Win32!").unwrap(), 13);
        assert_eq!(fs.get_file_size_ex(h).unwrap(), 13);
        assert_eq!(fs.set_file_pointer_ex(h, 7, FILE_BEGIN).unwrap(), 7);
        let mut buf = [0u8; 6];
        assert_eq!(fs.read_file(h, &mut buf).unwrap(), 6);
        assert_eq!(&buf, b"Win32!");
        assert!(fs.close_file(h));

        // TRUNCATE_EXISTING clears file content.
        let (h2, _) = fs
            .create_file_w("C:\\Work\\alpha.txt", GENERIC_WRITE, TRUNCATE_EXISTING, 0)
            .unwrap();
        assert_eq!(fs.get_file_size_ex(h2).unwrap(), 0);
        assert_eq!(fs.write_file(h2, b"new").unwrap(), 3);
        assert!(fs.close_file(h2));

        // Create additional files for Win32 globbing.
        for name in ["beta1.log", "beta2.log", "gamma.dat"] {
            let (fh, _) = fs
                .create_file_w(&format!("C:\\Work\\{name}"), GENERIC_WRITE, CREATE_ALWAYS, 0)
                .unwrap();
            fs.close_file(fh);
        }

        let (find_h, first) = fs.find_first_file_w("C:\\Work\\beta?.log").unwrap();
        let mut found = vec![first.file_name];
        while let Some(next) = fs.find_next_file_w(find_h).unwrap() {
            found.push(next.file_name);
        }
        assert!(fs.find_close(find_h));
        assert_eq!(found, vec!["beta1.log", "beta2.log"]);

        // MoveFileExW and GetFileAttributesExW.
        fs.move_file_ex_w("C:\\Work\\gamma.dat", "C:\\Work\\delta.dat", 0)
            .unwrap();
        let attrs = fs.get_file_attributes_ex_w("C:\\Work\\delta.dat").unwrap();
        assert_eq!(attrs.file_attributes, FILE_ATTRIBUTE_NORMAL);
        fs.delete_file_w("C:\\Work\\delta.dat").unwrap();
        assert_eq!(
            fs.get_file_attributes_ex_w("C:\\Work\\delta.dat"),
            Err(ERROR_FILE_NOT_FOUND)
        );
    }

    #[test]
    fn test_time_env_errors_and_code_pages() {
        let mut te = TimeEnvHost::new();

        let t0 = te.get_tick_count64();
        let q0 = te.query_performance_counter();
        let freq = te.query_performance_frequency();
        assert_eq!(freq, 10_000_000);

        te.advance_time_us(5_000); // 5 ms (less than 15.625 ms quantum)
        assert_eq!(te.get_tick_count64(), t0 + 5);
        assert_eq!(te.query_performance_counter(), q0 + 50_000);

        let coarse = te.get_system_time_as_file_time().to_u64();
        let precise = te.get_system_time_precise_as_file_time().to_u64();
        assert!(precise >= coarse);
        assert_eq!(precise - coarse, 50_000);

        // Leap day check: 2024-02-29T13:45:30.250Z.
        // Unix timestamp for 2024-02-29T13:45:30Z is 1709214330.
        let leap_ticks = 116_444_736_000_000_000u64 + 1_709_214_330 * 10_000_000 + 2_500_000;
        te.set_system_file_time(leap_ticks);
        te.set_timezone_offset_minutes(-120); // UTC-2 -> 11:45:30.250
        let local = te.get_local_time();
        assert_eq!(local.year, 2024);
        assert_eq!(local.month, 2);
        assert_eq!(local.day, 29);
        assert_eq!(local.day_of_week, 4); // Thursday
        assert_eq!(local.hour, 11);
        assert_eq!(local.minute, 45);
        assert_eq!(local.second, 30);
        assert_eq!(local.milliseconds, 250);

        // Environment expansion (case-insensitive, unknown preserved).
        assert!(te.set_environment_variable_w("APP_HOME", Some("C:\\Apps\\Vibe")));
        assert_eq!(
            te.expand_environment_strings_w("%app_home%\\bin;%UNKNOWN_VAR%"),
            "C:\\Apps\\Vibe\\bin;%UNKNOWN_VAR%"
        );
        assert!(te.set_environment_variable_w("APP_HOME", None));
        assert_eq!(te.get_environment_variable_w("APP_HOME"), None);

        // Per-thread LastError + FormatMessageW.
        te.set_last_error(1, ERROR_FILE_NOT_FOUND);
        te.set_last_error(2, ERROR_ACCESS_DENIED);
        assert_eq!(te.get_last_error(1), ERROR_FILE_NOT_FOUND);
        assert_eq!(te.get_last_error(2), ERROR_ACCESS_DENIED);
        assert!(te
            .format_message_w(FORMAT_MESSAGE_FROM_SYSTEM, ERROR_FILE_NOT_FOUND)
            .unwrap()
            .contains("cannot find the file"));

        // CP_UTF8 roundtrip (including surrogate pair for U+1F680).
        let utf8_src = "Hi \u{1F680}!";
        let wide = te
            .multi_byte_to_wide_char(CP_UTF8, MB_ERR_INVALID_CHARS, utf8_src.as_bytes())
            .unwrap();
        let (back, used_def) = te
            .wide_char_to_multi_byte(CP_UTF8, WC_ERR_INVALID_CHARS, &wide, None)
            .unwrap();
        assert!(!used_def);
        assert_eq!(back, utf8_src.as_bytes());
        assert_eq!(
            te.multi_byte_to_wide_char(CP_UTF8, MB_ERR_INVALID_CHARS, &[0xFF, 0xFE]),
            Err(ERROR_NO_UNICODE_TRANSLATION)
        );

        // CP_ACP (Windows-1252): 0x80 = Euro sign U+20AC.
        let acp_w = te.multi_byte_to_wide_char(CP_ACP, 0, &[0x80, b'5']).unwrap();
        assert_eq!(acp_w, vec![0x20AC, b'5' as u16]);
        let (acp_b, used) = te
            .wide_char_to_multi_byte(CP_ACP, 0, &[0x20AC, 0x2603], Some(b'?'))
            .unwrap();
        assert!(used);
        assert_eq!(acp_b, vec![0x80, b'?']);

        // CP_OEMCP (CP437): 0xDA = box-drawing light down and right U+250C.
        let oem_w = te.multi_byte_to_wide_char(CP_OEMCP, 0, &[0xDA, 0xC4]).unwrap();
        assert_eq!(oem_w, vec![0x250C, 0x2500]);
        let (oem_b, used_oem) = te.wide_char_to_multi_byte(CP_OEMCP, 0, &oem_w, None).unwrap();
        assert!(!used_oem);
        assert_eq!(oem_b, vec![0xDA, 0xC4]);
    }

    #[test]
    fn test_kernel32_hot_runtime_end_to_end_process_startup() {
        let mut rt = Kernel32HotRuntime::new();
        let tid = 1001;

        // 1. Load main executable and verify GetModuleHandleW(None).
        let exe = rt.loader.load_main_module(ModuleImage {
            file_name: "demo.exe".to_string(),
            full_path: "C:\\App\\demo.exe".to_string(),
            base_address: 0x0040_0000,
            exports: Vec::new(),
            resources: vec![ModuleResource {
                res_type: ResourceId::Int(RT_MANIFEST),
                res_name: ResourceId::Int(1),
                lang_id: 0x0409,
                data: b"<assembly/>".to_vec(),
            }],
            pinned: true,
        });
        assert_eq!(rt.loader.get_module_handle_w(None), Some(exe));
        let manifest_h = rt
            .loader
            .find_resource_w(None, &ResourceId::Int(1), &ResourceId::Int(RT_MANIFEST))
            .unwrap();
        let manifest_g = rt.loader.load_resource(None, manifest_h).unwrap();
        assert_eq!(rt.loader.lock_resource(manifest_g), Some(&b"<assembly/>"[..]));

        // 2. Missing DLL sets ERROR_MOD_NOT_FOUND.
        assert_eq!(rt.load_library_ex_w(tid, "missing.dll", 0), None);
        assert_eq!(rt.time_env.get_last_error(tid), ERROR_MOD_NOT_FOUND);

        // 3. Allocate heap buffer + virtual page, write expanded %TEMP% file.
        let pheap = rt.heap.get_process_heap();
        let buf_ptr = rt.heap.heap_alloc(pheap, HEAP_ZERO_MEMORY, 64);
        assert!(rt.heap.write_memory(pheap, buf_ptr, b"startup-ok"));
        let log_path = rt
            .time_env
            .expand_environment_strings_w("%TEMP%\\startup.log");
        let fh = rt
            .create_file_w(tid, &log_path, GENERIC_READ | GENERIC_WRITE, CREATE_ALWAYS, 0)
            .unwrap();
        assert_eq!(rt.time_env.get_last_error(tid), ERROR_SUCCESS);

        let payload = rt.heap.read_memory(pheap, buf_ptr, 10).unwrap().to_vec();
        rt.fs.write_file(fh, &payload).unwrap();
        rt.fs.close_file(fh);

        // Re-opening with OPEN_ALWAYS sets ERROR_ALREADY_EXISTS.
        let fh2 = rt
            .create_file_w(tid, &log_path, GENERIC_READ, OPEN_ALWAYS, 0)
            .unwrap();
        assert_eq!(rt.time_env.get_last_error(tid), ERROR_ALREADY_EXISTS);
        let mut read_back = [0u8; 10];
        assert_eq!(rt.fs.read_file(fh2, &mut read_back).unwrap(), 10);
        assert_eq!(&read_back, b"startup-ok");
        rt.fs.close_file(fh2);
        assert!(rt.heap.heap_free(pheap, 0, buf_ptr));
    }

    #[test]
    fn test_win32_wildcard_edge_cases() {
        assert!(win32_wildcard_match("*.*", "Makefile"));
        assert!(win32_wildcard_match("*.DLL", "kernel32.dll"));
        assert!(win32_wildcard_match("a?c*", "abctest"));
        assert!(win32_wildcard_match("foo???", "foo1"));
        assert!(!win32_wildcard_match("*.exe", "kernel32.dll"));
    }
}
