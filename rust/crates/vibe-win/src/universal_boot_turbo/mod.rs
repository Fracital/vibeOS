//! Zero-dependency `#![forbid(unsafe_code)]` Universal Windows Boot Turbo Engine.
//!
//! Accelerates boot across all 12 Windows eras (`Win101` through `Win11`) using:
//! - `ServiceDagScheduler`: phase-respecting topological wave-level parallel service startup
//!   with cycle detection and non-essential service skipping.
//! - `PrefetchWarmEngine`: binary `SCCA` (v17/v23/v26/v30) and `MAM\x04` `.pf` parser,
//!   generator, and 4 KiB hot-page pre-faulter.
//! - `FastHiveIndex`: zero-copy binary `regf` pre-indexed O(1) FNV-1a lookup table across
//!   `SYSTEM`, `SOFTWARE`, `SAM`, `SECURITY`, and `NTUSER.DAT`.
//! - `UniversalBootTurbo`: end-to-end boot pipeline with per-stage microsecond telemetry.

#![forbid(unsafe_code)]

pub mod parallel_dag_boot;

pub use parallel_dag_boot::{
    build_era_services, BootStage, BootStageTelemetry, DagError, DagSchedule, FastHiveIndex,
    HiveError, HiveIndexStats, HiveTotalStats, HotPageRange, PrefetchBuildSpec, PrefetchError,
    PrefetchFile, PrefetchFileMetric, PrefetchVersion, PrefetchWarmEngine, RegValue, RegValueRef,
    RegValueType, RegistryHive, ServiceCategory, ServiceDagScheduler, ServiceDescriptor,
    ServiceStartType, ServiceWave, SkipPolicy, SkipReason, SkippedService, UniversalBootReport,
    UniversalBootTurbo, WindowsEra, WarmReport, HBIN_MAGIC, MAM_MAGIC, PREFETCH_PAGE_SIZE,
    REGF_HEADER_SIZE, REGF_MAGIC, SCCA_MAGIC,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_dag_parallel_waves_and_skip_policy() {
        let mut sched = ServiceDagScheduler::default();
        sched
            .add_services(build_era_services(WindowsEra::Win11))
            .expect("valid Win11 service list");
        // Also add a DemandStart and Disabled service to confirm they are skipped.
        sched
            .add_service(ServiceDescriptor::new(
                "vss",
                "Volume Shadow Copy",
                ServiceStartType::DemandStart,
                ServiceCategory::Storage,
                &["rpcss"],
                90_000,
                false,
            ))
            .unwrap();
        sched
            .add_service(ServiceDescriptor::new(
                "RemoteRegistry",
                "Remote Registry",
                ServiceStartType::Disabled,
                ServiceCategory::Networking,
                &["rpcss"],
                60_000,
                false,
            ))
            .unwrap();

        let plan = sched.schedule().expect("DAG should schedule cleanly");

        // Verify phases are strictly non-decreasing across waves.
        for pair in plan.waves.windows(2) {
            assert!(pair[0].phase <= pair[1].phase);
        }

        // Verify concurrency > 1 (independent services run in parallel waves).
        assert!(plan.max_concurrency >= 3);
        assert!(plan.parallel_critical_path_us < plan.active_serial_us);
        assert!(plan.speedup_ratio > 2.0);
        assert!(plan.parallelism_speedup_ratio > 1.5);

        // Verify hardware wizard, telemetry, diagnostics, update, demand, and disabled were skipped.
        let skipped_names: Vec<&str> = plan
            .skipped_services
            .iter()
            .map(|s| s.name.as_str())
            .collect();
        for expected in [
            "NewDevWizard",
            "DiagTrack",
            "dmwappushservice",
            "DPS",
            "wuauserv",
            "vss",
            "RemoteRegistry",
        ] {
            assert!(
                skipped_names.contains(&expected),
                "expected {expected} to be skipped"
            );
        }

        // Verify dependency ordering: every service appears strictly after all active dependencies.
        let mut wave_of = std::collections::HashMap::new();
        for wave in &plan.waves {
            for svc in &wave.services {
                wave_of.insert(svc.as_str(), wave.wave_index);
            }
        }
        assert!(wave_of["hal"] < wave_of["pci"]);
        assert!(wave_of["pci"] < wave_of["atapi"]);
        assert!(wave_of["atapi"] < wave_of["ntfs"]);
        assert!(wave_of["lsass"] < wave_of["winlogon"]);
        assert!(wave_of["winlogon"] < wave_of["explorer"]);
    }

    #[test]
    fn service_dag_rejects_cycles_and_duplicates() {
        let mut sched = ServiceDagScheduler::default();
        sched
            .add_service(ServiceDescriptor::new(
                "svc_a",
                "Service A",
                ServiceStartType::AutoStart,
                ServiceCategory::CoreKernel,
                &["svc_c"],
                10_000,
                true,
            ))
            .unwrap();
        sched
            .add_service(ServiceDescriptor::new(
                "svc_b",
                "Service B",
                ServiceStartType::AutoStart,
                ServiceCategory::CoreKernel,
                &["svc_a"],
                10_000,
                true,
            ))
            .unwrap();
        sched
            .add_service(ServiceDescriptor::new(
                "svc_c",
                "Service C",
                ServiceStartType::AutoStart,
                ServiceCategory::CoreKernel,
                &["svc_b"],
                10_000,
                true,
            ))
            .unwrap();

        let err = sched.schedule().expect_err("cycle must be rejected");
        match err {
            DagError::CycleDetected { cycle_nodes } => {
                assert_eq!(cycle_nodes, vec!["svc_a", "svc_b", "svc_c"]);
            }
            other => panic!("unexpected error: {other:?}"),
        }

        let dup = sched.add_service(ServiceDescriptor::new(
            "svc_a",
            "Duplicate A",
            ServiceStartType::AutoStart,
            ServiceCategory::CoreKernel,
            &[],
            5_000,
            false,
        ));
        assert_eq!(dup, Err(DagError::DuplicateService("svc_a".to_string())));
    }

    #[test]
    fn prefetch_scca_binary_roundtrip_all_four_versions() {
        let engine = PrefetchWarmEngine::new();
        let versions = [
            PrefetchVersion::V17Xp,
            PrefetchVersion::V23VistaWin7,
            PrefetchVersion::V26Win81,
            PrefetchVersion::V30Win10Win11,
        ];

        for version in versions {
            let spec = PrefetchBuildSpec {
                version,
                executable_name: "EXPLORER.EXE".to_string(),
                executable_path: "\\WINDOWS\\EXPLORER.EXE".to_string(),
                run_count: 42,
                referenced_files: vec![
                    "\\DEVICE\\HARDDISKVOLUME1\\WINDOWS\\SYSTEM32\\NTDLL.DLL".to_string(),
                    "\\DEVICE\\HARDDISKVOLUME1\\WINDOWS\\SYSTEM32\\KERNEL32.DLL".to_string(),
                    "\\DEVICE\\HARDDISKVOLUME1\\WINDOWS\\SYSTEM32\\SHELL32.DLL".to_string(),
                ],
                hot_pages: vec![
                    HotPageRange {
                        file_index: 0,
                        start_page: 0,
                        page_count: 16,
                    },
                    HotPageRange {
                        file_index: 2,
                        start_page: 4,
                        page_count: 12,
                    },
                ],
            };

            let raw = engine.generate_pf(&spec);
            assert_eq!(&raw[4..8], &SCCA_MAGIC);

            let parsed = engine.parse_pf(&raw).expect("valid SCCA .pf");
            assert_eq!(parsed.version, version);
            assert!(!parsed.compressed_mam);
            assert_eq!(parsed.executable_name, "EXPLORER.EXE");
            assert_eq!(
                parsed.prefetch_hash,
                PrefetchWarmEngine::scca_hash(&spec.executable_path, version)
            );
            assert_eq!(parsed.run_count, 42);
            assert_eq!(parsed.referenced_files, spec.referenced_files);
            assert_eq!(parsed.hot_pages, spec.hot_pages);
        }
    }

    #[test]
    fn prefetch_mam_compression_and_hot_page_deduplication() {
        let mut engine = PrefetchWarmEngine::new();
        let spec = PrefetchBuildSpec {
            version: PrefetchVersion::V30Win10Win11,
            executable_name: "DWM.EXE".to_string(),
            executable_path: "\\WINDOWS\\SYSTEM32\\DWM.EXE".to_string(),
            run_count: 7,
            referenced_files: vec![
                "\\VOLUME{01}\\WINDOWS\\SYSTEM32\\NTDLL.DLL".to_string(),
                "\\VOLUME{01}\\WINDOWS\\SYSTEM32\\D3D11.DLL".to_string(),
            ],
            hot_pages: vec![
                HotPageRange {
                    file_index: 0,
                    start_page: 0,
                    page_count: 10,
                },
                HotPageRange {
                    file_index: 1,
                    start_page: 2,
                    page_count: 6,
                },
            ],
        };

        let mam_bytes = engine.generate_mam_pf(&spec);
        assert_eq!(&mam_bytes[0..4], &MAM_MAGIC);

        let parsed = engine.parse_pf(&mam_bytes).expect("valid MAM .pf");
        assert!(parsed.compressed_mam);
        assert_eq!(parsed.version, PrefetchVersion::V30Win10Win11);
        assert_eq!(parsed.executable_name, "DWM.EXE");

        let first = engine.warm_from_pf(&mam_bytes).expect("first warm");
        assert_eq!(first.unique_pages_faulted, 16);
        assert_eq!(first.duplicate_pages_skipped, 0);
        assert_eq!(first.bytes_warmed, 16 * PREFETCH_PAGE_SIZE);
        assert!(engine.is_page_warm("\\volume{01}\\windows\\system32\\ntdll.dll", 0));
        assert!(engine.is_page_warm("\\VOLUME{01}\\WINDOWS\\SYSTEM32\\D3D11.DLL", 7));
        assert!(!engine.is_page_warm("\\VOLUME{01}\\WINDOWS\\SYSTEM32\\D3D11.DLL", 8));

        // Warming the same `.pf` again deduplicates every already-resident page.
        let second = engine.warm_from_pf(&mam_bytes).expect("second warm");
        assert_eq!(second.unique_pages_faulted, 0);
        assert_eq!(second.duplicate_pages_skipped, 16);
        assert_eq!(engine.resident_page_count(), 16);
    }

    #[test]
    fn fast_hive_index_zero_copy_regf_all_five_hives() {
        let mut index = FastHiveIndex::default();

        let sys_buf = FastHiveIndex::build_regf_hive(&[
            (
                "ControlSet001\\Control\\Session Manager",
                "BootExecute",
                RegValue::Sz("autocheck autochk *".to_string()),
            ),
            (
                "ControlSet001\\Services\\Tcpip",
                "Start",
                RegValue::Dword(1),
            ),
        ]);
        let sw_buf = FastHiveIndex::build_regf_hive(&[(
            "Microsoft\\Windows NT\\CurrentVersion",
            "CurrentBuild",
            RegValue::Sz("26100".to_string()),
        )]);
        let sam_buf = FastHiveIndex::build_regf_hive(&[(
            "SAM\\Domains\\Account\\Users\\000001F4",
            "V",
            RegValue::Binary(vec![0xDE, 0xAD, 0xBE, 0xEF, 0x11, 0x22]),
        )]);
        let sec_buf = FastHiveIndex::build_regf_hive(&[(
            "Policy\\Accounts",
            "Flags",
            RegValue::Dword(0x0000_0007),
        )]);
        let ntuser_buf = FastHiveIndex::build_regf_hive(&[(
            "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
            "ShellReady",
            RegValue::Dword(1),
        )]);

        assert!(index.index_regf_hive(RegistryHive::System, sys_buf).is_ok());
        assert!(index.index_regf_hive(RegistryHive::Software, sw_buf).is_ok());
        assert!(index.index_regf_hive(RegistryHive::Sam, sam_buf).is_ok());
        assert!(index.index_regf_hive(RegistryHive::Security, sec_buf).is_ok());
        assert!(index.index_regf_hive(RegistryHive::NtUser, ntuser_buf).is_ok());

        // Case-insensitive and forward-slash normalized O(1) lookups.
        assert_eq!(
            index.get_str(
                RegistryHive::System,
                "controlset001/control/session manager",
                "bootexecute"
            ),
            Some("autocheck autochk *")
        );
        assert_eq!(
            index.get_dword(RegistryHive::System, "ControlSet001\\Services\\Tcpip", "START"),
            Some(1)
        );
        assert_eq!(
            index.get_str(
                RegistryHive::Software,
                "Microsoft\\Windows NT\\CurrentVersion",
                "CurrentBuild"
            ),
            Some("26100")
        );
        let sam_val = index
            .get(
                RegistryHive::Sam,
                "SAM\\Domains\\Account\\Users\\000001F4",
                "V",
            )
            .expect("SAM binary value");
        assert_eq!(sam_val.reg_type, RegValueType::Binary);
        assert_eq!(sam_val.raw, &[0xDE, 0xAD, 0xBE, 0xEF, 0x11, 0x22]);
        assert_eq!(
            index.get_dword(RegistryHive::Security, "Policy\\Accounts", "Flags"),
            Some(7)
        );
        assert_eq!(
            index.get_dword(
                RegistryHive::NtUser,
                "Software\\Microsoft\\Windows\\CurrentVersion\\Run",
                "ShellReady"
            ),
            Some(1)
        );

        let stats = index.stats();
        assert_eq!(stats.hives_loaded, 5);
        assert_eq!(stats.lookup_hits, 6);
        assert_eq!(stats.lookup_misses, 0);
        assert!(stats.tree_traversals_avoided >= 15);

        // Corrupt checksum must be rejected.
        let mut bad_hive = FastHiveIndex::build_regf_hive(&[(
            "TestKey",
            "Val",
            RegValue::Dword(99),
        )]);
        bad_hive[0x1FC] ^= 0xFF;
        assert!(matches!(
            index.index_regf_hive(RegistryHive::System, bad_hive),
            Err(HiveError::InvalidChecksum { .. })
        ));
    }

    #[test]
    fn fast_hive_index_o1_probe_efficiency() {
        let mut index = FastHiveIndex::with_capacity(64);
        for i in 0..400u32 {
            let key = format!("ControlSet001\\Services\\Driver{i:03}\\Parameters");
            index.insert(RegistryHive::System, &key, "Start", RegValue::Dword(i));
        }

        for i in 0..400u32 {
            let key = format!("controlset001\\services\\driver{i:03}\\parameters");
            assert_eq!(index.get_dword(RegistryHive::System, &key, "start"), Some(i));
        }
        assert_eq!(
            index.get_dword(RegistryHive::System, "NoSuchKey", "Missing"),
            None
        );

        let stats = index.stats();
        assert_eq!(stats.lookup_hits, 400);
        assert_eq!(stats.lookup_misses, 1);
        let avg_probes = stats.total_probes as f64 / (stats.lookup_hits + stats.lookup_misses) as f64;
        assert!(avg_probes < 1.6, "expected O(1) probing, got avg {avg_probes:.2}");
    }

    #[test]
    fn universal_boot_turbo_all_twelve_eras_sub_millisecond() {
        let turbo = UniversalBootTurbo::default();
        let reports = turbo.boot_all_eras().expect("all 12 eras must boot");

        assert_eq!(reports.len(), 12);
        assert_eq!(reports[0].era, WindowsEra::Win101);
        assert_eq!(reports[0].shell_executable, "MSDOS.EXE");
        assert_eq!(reports[1].era, WindowsEra::Win31);
        assert_eq!(reports[1].shell_executable, "PROGMAN.EXE");
        assert_eq!(reports[11].era, WindowsEra::Win11);
        assert_eq!(reports[11].shell_executable, "EXPLORER.EXE");

        let mut total_host_us: u64 = 0;
        for r in &reports {
            assert_eq!(r.stages.len(), 6);
            assert_eq!(r.hive_stats.hives_loaded, 5);
            assert_eq!(r.hive_stats.lookup_hits, 5);
            assert!(r.prefetch_report.pf_files_parsed == 2);
            assert!(r.prefetch_report.unique_pages_faulted > 0);
            assert!(r.prefetch_report.duplicate_pages_skipped > 0);
            assert!(r.dag_schedule.total_scheduled >= 8);
            assert!(r.dag_schedule.speedup_ratio > 1.5);
            assert!(r.overall_speedup_ratio > 2.5);
            assert!(r.turbo_boot_us < r.baseline_boot_us);
            total_host_us += r.host_total_us;
        }

        // Average host execution time per era is sub-millisecond (< 1000 us) even in debug builds.
        let avg_host_us = total_host_us / (reports.len() as u64);
        assert!(
            avg_host_us < 1_000,
            "expected sub-millisecond average boot per era, got {avg_host_us} us"
        );
    }

    #[test]
    fn prefetch_rejects_corrupt_inputs() {
        let engine = PrefetchWarmEngine::new();
        assert_eq!(engine.parse_pf(&[0u8; 4]), Err(PrefetchError::TooShort));

        let mut bad_magic = vec![0u8; 256];
        bad_magic[0..4].copy_from_slice(&17u32.to_le_bytes());
        bad_magic[4..8].copy_from_slice(b"NOPE");
        assert_eq!(
            engine.parse_pf(&bad_magic),
            Err(PrefetchError::InvalidMagic(*b"NOPE"))
        );

        let mut bad_ver = vec![0u8; 256];
        bad_ver[0..4].copy_from_slice(&99u32.to_le_bytes());
        bad_ver[4..8].copy_from_slice(&SCCA_MAGIC);
        assert_eq!(
            engine.parse_pf(&bad_ver),
            Err(PrefetchError::UnsupportedVersion(99))
        );
    }
}
