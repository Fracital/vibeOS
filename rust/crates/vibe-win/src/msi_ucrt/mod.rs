//! `msi.dll`, `ucrtbase.dll`, `bcryptprimitives.dll`, `taskschd.dll`, and `wevtapi.dll`
//! subsystems for vibeOS.
//!
//! Modules:
//! - [`msi_sql`]: `msi.dll` relational SQL database engine (`MsiDatabase`, `MsiTable`,
//!   `MsiRecord`, `MsiView`) with `SELECT`, `INSERT INTO`, `UPDATE`, `DELETE FROM`,
//!   `CREATE TABLE`, `WHERE`, `ORDER BY`, `?` parameter placeholders, and standard MSI schema.
//! - [`ucrt_bcrypt`]: `ucrtbase.dll` C11 calendar/time (`gmtime`, `localtime`, `mktime`,
//!   `strftime`), `strtod`/`strtoll`, locale tables (`C`, `en-US`, `de-DE`, `fr-FR`, `ja-JP`),
//!   `printf`/math, and `bcryptprimitives.dll` (`ProcessPrng` ChaCha20 CSPRNG and `SymCrypt`).
//! - [`taskschd_wevt`]: `taskschd.dll` COM wrapper and XML Task Definition parser/serializer,
//!   plus `wevtapi.dll` `EvtRender` Windows Event Log XML renderer.

pub mod msi_sql;
pub mod taskschd_wevt;
pub mod ucrt_bcrypt;

pub use msi_sql::{
    MsiColumnDef, MsiColumnType, MsiDatabase, MsiError, MsiRecord, MsiResult, MsiTable, MsiValue,
    MsiView,
};
pub use taskschd_wevt::{
    CalendarSchedule, EVENT_XML_NS, EventCorrelation, EventDataItem, EventExecution, EventLevel,
    EventProvider, EventRecord, EvtQueryHandle, EvtRenderFlag, RegisteredTask, RegistrationInfo,
    RenderingInfo, RepetitionPattern, RunLevel, TASK_XML_NS, TaskAction, TaskDefinition,
    TaskPrincipal, TaskSchdError, TaskService, TaskSettings, TaskState, TaskTrigger, WevtApi,
    WevtError, evt_render, evt_render_values, xml_escape_attr, xml_escape_text,
};
pub use ucrt_bcrypt::{
    CLocale, LOCALE_C, LOCALE_DE_DE, LOCALE_EN_US, LOCALE_FR_FR, LOCALE_JA_JP, Lconv, PrintfArg,
    ProcessPrng, Tm, c_fma, c_frexp, c_hypot, c_ldexp, c_modf, c_printf, gmtime, localtime,
    lookup_locale, mktime, strftime, strftime_with_tz, strtod, strtod_l, strtoll, strtoull,
    symcrypt_chacha20_block, symcrypt_chacha20_xor, symcrypt_equal, symcrypt_hkdf_sha256,
    symcrypt_hmac_sha256, symcrypt_sha256, symcrypt_wipe, timegm,
};

#[cfg(test)]
mod integration_tests {
    use super::msi_sql::*;
    use super::taskschd_wevt::*;
    use super::ucrt_bcrypt::*;

    #[test]
    fn end_to_end_msi_install_prng_taskschd_and_wevt_audit() {
        // 1. Generate a random ProductCode GUID using bcryptprimitives!ProcessPrng.
        let mut prng = ProcessPrng::from_entropy(b"vibeos-msi-installer-session");
        let mut guid_bytes = [0u8; 16];
        prng.process_prng(&mut guid_bytes);
        let d1 = u32::from_le_bytes([guid_bytes[0], guid_bytes[1], guid_bytes[2], guid_bytes[3]]);
        let d2 = u16::from_le_bytes([guid_bytes[4], guid_bytes[5]]);
        let d3 = (u16::from_le_bytes([guid_bytes[6], guid_bytes[7]]) & 0x0FFF) | 0x4000;
        let product_code = c_printf(
            "{%08X-%04X-%04X-%02X%02X-%02X%02X%02X%02X%02X%02X}",
            &[
                PrintfArg::Uint(d1 as u64),
                PrintfArg::Uint(d2 as u64),
                PrintfArg::Uint(d3 as u64),
                PrintfArg::Uint(guid_bytes[8] as u64),
                PrintfArg::Uint(guid_bytes[9] as u64),
                PrintfArg::Uint(guid_bytes[10] as u64),
                PrintfArg::Uint(guid_bytes[11] as u64),
                PrintfArg::Uint(guid_bytes[12] as u64),
                PrintfArg::Uint(guid_bytes[13] as u64),
                PrintfArg::Uint(guid_bytes[14] as u64),
                PrintfArg::Uint(guid_bytes[15] as u64),
            ],
            &LOCALE_C,
        );

        // 2. Populate an MSI database via parameterized SQL and query the install sequence.
        let mut db = MsiDatabase::with_standard_schema();
        let mut p = MsiRecord::new(2);
        p.set_string(1, "ProductCode").unwrap();
        p.set_string(2, &product_code).unwrap();
        db.execute_sql(
            "INSERT INTO Property (Property, Value) VALUES (?, ?)",
            Some(&p),
        )
        .unwrap();
        db.set_property("ProductName", "vibeOS Runtime").unwrap();
        db.execute_sql(
            "INSERT INTO InstallExecuteSequence (Action, Condition, Sequence) VALUES ('InstallFinalize', NULL, 6600)",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO InstallExecuteSequence (Action, Condition, Sequence) VALUES ('InstallInitialize', NULL, 1500)",
            None,
        )
        .unwrap();

        let seq = db
            .execute_sql(
                "SELECT Action, Sequence FROM InstallExecuteSequence ORDER BY Sequence ASC",
                None,
            )
            .unwrap();
        assert_eq!(seq.len(), 2);
        assert_eq!(seq[0].get_string(1).as_deref(), Some("InstallInitialize"));
        assert_eq!(seq[1].get_string(1).as_deref(), Some("InstallFinalize"));

        // 3. Format the install timestamp via ucrtbase gmtime + strftime.
        let install_tm = gmtime(1_797_109_200); // 2026-12-12 21:00:00 UTC
        let iso_time = strftime("%Y-%m-%dT%H:%M:%SZ", &install_tm, &LOCALE_C);
        assert_eq!(iso_time, "2026-12-12T21:00:00Z");

        // 4. Register a post-install maintenance task via taskschd.dll XML round-trip.
        let mut task_def = TaskDefinition::default();
        task_def.registration_info.author = Some("MsiInstaller".to_string());
        task_def.registration_info.date = Some(iso_time.clone());
        task_def.triggers.push(TaskTrigger::BootTrigger {
            enabled: true,
            delay: Some("PT1M".to_string()),
            start_boundary: Some(iso_time.clone()),
        });
        task_def.actions.push(TaskAction::Exec {
            id: Some("PostInstallCheck".to_string()),
            command: "C:\\Program Files\\vibeOS\\check.exe".to_string(),
            arguments: Some(format!("--product {product_code}")),
            working_directory: None,
        });
        let task_xml = task_def.to_xml();

        let mut svc = TaskService::new();
        svc.connect(Some("VIBEOS-PC"));
        svc.create_folder("\\vibeOS\\Installer").unwrap();
        svc.register_task_xml("\\vibeOS\\Installer", "PostInstall", &task_xml)
            .unwrap();
        assert_eq!(
            svc.get_task("\\vibeOS\\Installer", "PostInstall")
                .unwrap()
                .definition,
            task_def
        );

        // 5. Log the installation completion in wevtapi.dll and render exact Windows Event XML.
        let mut wevt = WevtApi::new();
        wevt.write_event(EventRecord {
            provider: EventProvider {
                name: "MsiInstaller".to_string(),
                guid: None,
                event_source_name: Some("MsiInstaller".to_string()),
            },
            event_id: 1033,
            qualifiers: None,
            version: 0,
            level: EventLevel::Informational,
            task: 0,
            opcode: 0,
            keywords: 0x8000_0000_0000_00,
            time_created_system_time: iso_time,
            event_record_id: 0,
            correlation: None,
            execution: Some(EventExecution {
                process_id: 1200,
                thread_id: 1204,
            }),
            channel: "Application".to_string(),
            computer: "VIBEOS-PC".to_string(),
            security_user_id: Some("S-1-5-18".to_string()),
            event_data: vec![
                EventDataItem {
                    name: Some("ProductName".to_string()),
                    value: db.get_property("ProductName").unwrap(),
                },
                EventDataItem {
                    name: Some("ProductCode".to_string()),
                    value: product_code.clone(),
                },
            ],
            user_data_xml: None,
            rendering_info: None,
        });

        let mut q = wevt
            .evt_query("Application", "*[System[(EventID=1033)]]")
            .unwrap();
        let events = q.evt_next(5);
        assert_eq!(events.len(), 1);
        let event_xml = evt_render(&events[0], EvtRenderFlag::EventXml).unwrap();
        assert!(event_xml.starts_with(
            "<Event xmlns=\"http://schemas.microsoft.com/win/2004/08/events/event\">"
        ));
        assert!(event_xml.contains(&product_code));
        assert!(event_xml.contains("<Data Name=\"ProductName\">vibeOS Runtime</Data>"));
    }
}
