#![forbid(unsafe_code)]

//! Zero-dependency Rust rewrite of 14 COM+, OLE2, MSXML, Scripting, RPC Name Service,
//! and JET Blue ESE Database DLLs:
//! `clbcatq.dll`, `comsvcs.dll`, `oleacc.dll`, `olepro32.dll`, `oledlg.dll`,
//! `msxml3.dll`, `msxml6.dll`, `scrrun.dll`, `vbscript.dll`, `jscript.dll`,
//! `dispex.dll`, `stdole2.tlb`, `rpcns4.dll`, and `esent.dll`.

pub mod complus_esent;
pub mod msxml_scrrun_script;

pub use complus_esent::{
    AccessibleNode, AccessibleRect, COLOR_BTNFACE, COLOR_HIGHLIGHT, COLOR_WINDOW,
    COLOR_WINDOWTEXT, ComObjectContext, ComPlusActivation, ComPlusApplication, ComPlusComponent,
    ComPlusOleHost, ComPlusTransactionOption, EsentDatabase, JET_BIT_COLUMN_AUTOINCREMENT,
    JET_BIT_COLUMN_NOT_NULL, JET_BIT_INDEX_PRIMARY, JET_BIT_INDEX_UNIQUE, JET_BIT_ROLLBACK_ALL,
    JET_BIT_SEEK_EQ, JET_BIT_SEEK_GE, JET_BIT_SEEK_GT, JET_BIT_SEEK_LE, JET_BIT_SEEK_LT,
    JET_ERR_COLUMN_DUPLICATE, JET_ERR_COLUMN_NOT_FOUND, JET_ERR_DATABASE_DUPLICATE,
    JET_ERR_DATABASE_NOT_FOUND, JET_ERR_INDEX_DUPLICATE, JET_ERR_INDEX_NOT_FOUND,
    JET_ERR_INSTANCE_NAME_IN_USE, JET_ERR_INVALID_INSTANCE, JET_ERR_INVALID_PARAMETER,
    JET_ERR_INVALID_SESID, JET_ERR_KEY_DUPLICATE, JET_ERR_NO_CURRENT_RECORD,
    JET_ERR_NOT_IN_TRANSACTION, JET_ERR_RECORD_NOT_FOUND, JET_ERR_SUCCESS,
    JET_ERR_TABLE_DUPLICATE, JET_ERR_TABLE_NOT_FOUND, JET_ERR_UPDATE_NOT_PREPARED, JET_MOVE_FIRST,
    JET_MOVE_LAST, JET_MOVE_NEXT, JET_MOVE_PREVIOUS, JET_PREP_CANCEL, JET_PREP_INSERT,
    JET_PREP_REPLACE, JetColtyp, JetColumnDef, JetColumnid, JetDbid, JetErr, JetIndexDef,
    JetIndexKeySegment, JetInstance, JetSesid, JetTableid, OBJID_CLIENT, OBJID_MENU,
    OBJID_TITLEBAR, OBJID_WINDOW, OLE_COLOR_SYSCOLOR_MASK, OLEUI_CANCEL, OLEUI_OK, OleFontDesc,
    OlePictureDesc, OlePictureType, OleUiInsertObjectRequest, OleUiInsertObjectResult,
    ROLE_SYSTEM_CLIENT, ROLE_SYSTEM_LIST, ROLE_SYSTEM_MENUBAR, ROLE_SYSTEM_MENUITEM,
    ROLE_SYSTEM_PUSHBUTTON, ROLE_SYSTEM_TEXT, ROLE_SYSTEM_TITLEBAR, ROLE_SYSTEM_WINDOW,
    RPC_S_ENTRY_NOT_FOUND, RPC_S_NO_MORE_BINDINGS, RPC_S_OK, RpcNsBindingEntry,
    STATE_SYSTEM_FOCUSABLE, STATE_SYSTEM_FOCUSED, STATE_SYSTEM_INVISIBLE, STATE_SYSTEM_PRESSED,
    STATE_SYSTEM_SELECTED, STATE_SYSTEM_UNAVAILABLE, StdOleTypeInfo, StdOleTypeLib,
    ThreadingModel, TransactionVote, TypeKind, TypeMemberMeta, get_role_text_w, get_state_text_w,
    ole_translate_color,
};
pub use msxml_scrrun_script::{
    CompareMode, DISPATCH_METHOD, DISPATCH_PROPERTYGET, DISPATCH_PROPERTYPUT, DISPID_STARTENUM,
    DispatchExObject, FDEX_NAME_CASE_INSENSITIVE, FDEX_NAME_CASE_SENSITIVE, FDEX_NAME_ENSURE,
    FileSystemObject, HostObject, IoMode, MsXmlDom, MsXmlVersion, NodeId, ScrRunError,
    ScriptEngineKind, ScriptValue, ScriptingDictionary, ScriptingRuntime, XPathError, XPathValue,
    XmlAttribute, XmlNode, XmlNodeKind, XmlParseError,
};

pub const COVERED_DLLS: [&str; 14] = [
    "clbcatq.dll",
    "comsvcs.dll",
    "oleacc.dll",
    "olepro32.dll",
    "oledlg.dll",
    "msxml3.dll",
    "msxml6.dll",
    "scrrun.dll",
    "vbscript.dll",
    "jscript.dll",
    "dispex.dll",
    "stdole2.tlb",
    "rpcns4.dll",
    "esent.dll",
];

#[derive(Debug, Clone, Default)]
pub struct ComOleXmlEsentSuite {
    pub xml: MsXmlDom,
    pub scripting: ScriptingRuntime,
    pub complus_ole: ComPlusOleHost,
    pub esent: EsentDatabase,
}

impl ComOleXmlEsentSuite {
    pub fn new() -> Self {
        Self {
            xml: MsXmlDom::new(MsXmlVersion::MsXml6),
            scripting: ScriptingRuntime::new(),
            complus_ole: ComPlusOleHost::new(),
            esent: EsentDatabase::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        &COVERED_DLLS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_msxml_dom_parse_serialize_and_mutation() {
        let mut dom = MsXmlDom::new(MsXmlVersion::MsXml6);
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<!-- configuration -->
<config env="prod">
    <service name="search" enabled="true">Windows &amp; Search</service>
    <script><![CDATA[if (a < b && c > 0) return true;]]></script>
</config>"#;

        dom.load_xml(xml).expect("valid XML must parse");
        let root_elem = dom.document_element().expect("root element");
        assert_eq!(dom.node(root_elem).unwrap().name, "config");
        assert_eq!(dom.get_attribute(root_elem, "env"), Some("prod"));

        let services = dom.get_elements_by_tag_name("service");
        assert_eq!(services.len(), 1);
        assert_eq!(dom.text_content(services[0]), "Windows & Search");

        let scripts = dom.get_elements_by_tag_name("script");
        assert_eq!(scripts.len(), 1);
        assert_eq!(
            dom.text_content(scripts[0]),
            "if (a < b && c > 0) return true;"
        );

        // Mutate DOM and verify serialization roundtrip.
        let added = dom.create_element("flag");
        dom.set_attribute(added, "key", "beta");
        let txt = dom.create_text_node("1 < 2");
        dom.append_child(added, txt);
        dom.append_child(root_elem, added);

        let serialized = dom.to_xml();
        assert!(serialized.contains("Windows &amp; Search"));
        assert!(serialized.contains("<flag key=\"beta\">1 &lt; 2</flag>"));

        let mut dom2 = MsXmlDom::new(MsXmlVersion::MsXml3);
        dom2.load_xml(&serialized).expect("re-parse serialized XML");
        let flags = dom2.get_elements_by_tag_name("flag");
        assert_eq!(flags.len(), 1);
        assert_eq!(dom2.text_content(flags[0]), "1 < 2");
    }

    #[test]
    fn test_msxml_xpath_queries() {
        let mut dom = MsXmlDom::new(MsXmlVersion::MsXml6);
        let xml = r#"<catalog>
            <group id="core">
                <pkg name="esent" arch="x64">JET Blue</pkg>
                <pkg name="msxml6" arch="x64">XML Parser</pkg>
                <pkg name="scrrun" arch="x86">Scripting Runtime</pkg>
            </group>
        </catalog>"#;
        dom.load_xml(xml).unwrap();

        let exact = dom.select_nodes("/catalog/group/pkg").unwrap();
        assert_eq!(exact.len(), 3);

        let filtered = dom.select_nodes("//pkg[@name='esent']").unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(dom.text_content(filtered[0]), "JET Blue");

        let x64_texts = dom
            .select_values("//pkg[@arch='x64']/text()")
            .unwrap();
        assert_eq!(x64_texts, vec!["JET Blue", "XML Parser"]);

        let second = dom.select_single_node("/catalog/group/pkg[2]").unwrap().unwrap();
        assert_eq!(dom.get_attribute(second, "name"), Some("msxml6"));

        let arch_vals = dom.select_values("//pkg[@name='scrrun']/@arch").unwrap();
        assert_eq!(arch_vals, vec!["x86"]);
    }

    #[test]
    fn test_msxml_malformed_xml_error() {
        let mut dom = MsXmlDom::new(MsXmlVersion::MsXml6);
        let err = dom
            .load_xml("<root><child></wrong></root>")
            .expect_err("mismatched tags must fail");
        assert!(err.message.contains("mismatched closing tag"));
        assert!(dom.last_error().is_some());

        let dup = dom
            .load_xml("<root a=\"1\" a=\"2\"/>")
            .expect_err("duplicate attribute must fail");
        assert!(dup.message.contains("duplicate attribute"));
    }

    #[test]
    fn test_scrrun_fso_and_dictionary() {
        let mut fso = FileSystemObject::new();
        assert!(fso.drive_exists("C:"));
        assert!(fso.folder_exists("c:\\windows\\temp"));

        fso.create_folder("C:\\AppData").unwrap();
        let path = FileSystemObject::build_path("C:\\AppData", "notes.txt");
        assert_eq!(path, "C:\\AppData\\notes.txt");
        assert_eq!(FileSystemObject::get_file_name(&path), "notes.txt");
        assert_eq!(FileSystemObject::get_base_name(&path), "notes");
        assert_eq!(FileSystemObject::get_extension_name(&path), "txt");
        assert_eq!(FileSystemObject::get_parent_folder_name(&path), "C:\\AppData");

        fso.create_text_file(&path, false).unwrap();
        fso.write_text_file(&path, "line1\n", IoMode::ForWriting)
            .unwrap();
        fso.write_text_file(&path, "line2", IoMode::ForAppending)
            .unwrap();
        assert_eq!(fso.read_all("c:/appdata/NOTES.TXT").unwrap(), "line1\nline2");

        fso.copy_file(&path, "C:\\AppData\\copy.txt", false).unwrap();
        assert_eq!(fso.list_files("C:\\AppData").len(), 2);
        fso.move_file("C:\\AppData\\copy.txt", "C:\\Windows\\Temp\\moved.txt")
            .unwrap();
        assert!(!fso.file_exists("C:\\AppData\\copy.txt"));
        assert!(fso.file_exists("C:\\Windows\\Temp\\moved.txt"));

        // Dictionary in TextCompare (case-insensitive) mode.
        let mut dict = ScriptingDictionary::new(CompareMode::TextCompare);
        dict.add("Host", ScriptValue::Str("devbox".to_string()))
            .unwrap();
        assert!(dict.exists("HOST"));
        assert_eq!(
            dict.item("host"),
            Some(&ScriptValue::Str("devbox".to_string()))
        );
        assert!(dict.add("host", ScriptValue::Int(1)).is_err());
        dict.set_key("HOST", "ServerName").unwrap();
        assert!(dict.exists("servername"));
        assert_eq!(dict.count(), 1);
        dict.remove("ServerName").unwrap();
        assert_eq!(dict.count(), 0);
    }

    #[test]
    fn test_dispex_dynamic_properties() {
        let mut obj = DispatchExObject::new();
        assert!(obj.get_disp_id("missing", FDEX_NAME_CASE_SENSITIVE).is_none());

        let id1 = obj
            .get_disp_id("Alpha", FDEX_NAME_ENSURE | FDEX_NAME_CASE_SENSITIVE)
            .unwrap();
        let id2 = obj
            .get_disp_id("Beta", FDEX_NAME_ENSURE | FDEX_NAME_CASE_SENSITIVE)
            .unwrap();
        assert_ne!(id1, id2);
        assert_eq!(
            obj.get_disp_id("alpha", FDEX_NAME_CASE_INSENSITIVE),
            Some(id1)
        );
        assert_eq!(obj.get_disp_id("alpha", FDEX_NAME_CASE_SENSITIVE), None);

        obj.invoke_ex(id1, DISPATCH_PROPERTYPUT, &[ScriptValue::Int(42)])
            .unwrap();
        assert_eq!(
            obj.invoke_ex(id1, DISPATCH_PROPERTYGET, &[]).unwrap(),
            ScriptValue::Int(42)
        );

        let first = obj.get_next_disp_id(DISPID_STARTENUM).unwrap();
        assert_eq!(first, id1);
        assert_eq!(obj.get_member_name(first), Some("Alpha"));
        assert_eq!(obj.get_next_disp_id(first), Some(id2));

        assert!(obj.delete_member_by_disp_id(id1));
        assert_eq!(obj.get_next_disp_id(DISPID_STARTENUM), Some(id2));
    }

    #[test]
    fn test_vbscript_and_jscript_engines() {
        let mut rt = ScriptingRuntime::new();

        // VBScript: loop, conditional, function, and CreateObject("Scripting.Dictionary").
        let vbs = r#"
            Dim total
            total = 0
            For i = 1 To 5
                total = total + i
            Next
            Function DoubleIt(n)
                DoubleIt = n * 2
            End Function
            Dim res
            res = DoubleIt(total)
            Set d = CreateObject("Scripting.Dictionary")
            d.Add("sum", res)
            WScript.Echo "VBS:" & d.Item("sum")
        "#;
        rt.exec(ScriptEngineKind::VBScript, vbs).unwrap();
        assert_eq!(rt.get_global_ci("res"), Some(&ScriptValue::Int(30)));
        assert_eq!(rt.output(), &["VBS:30"]);

        // JScript: loop, if/else, function, ActiveXObject, and DispatchEx property assignment.
        rt.clear_output();
        let js = r#"
            function square(x) { return x * x; }
            var acc = 0;
            for (var k = 1; k <= 4; k++) {
                if (k % 2 == 0) {
                    acc = acc + square(k);
                }
            }
            var bag = new ActiveXObject("DispEx.Object");
            bag.answer = acc;
            WScript.Echo("JS:" + bag.answer);
        "#;
        rt.exec(ScriptEngineKind::JScript, js).unwrap();
        assert_eq!(rt.get_global("acc"), Some(&ScriptValue::Int(20)));
        assert_eq!(rt.output(), &["JS:20"]);
    }

    #[test]
    fn test_complus_catalog_comsvcs_and_stdole2() {
        let mut host = ComPlusOleHost::new();
        let app_id = "{11111111-2222-3333-4444-555555555555}";
        host.register_application(ComPlusApplication {
            app_id: app_id.to_string(),
            name: "LedgerApp".to_string(),
            activation: ComPlusActivation::Server,
            roles: vec!["Accountant".to_string()],
        });

        host.register_component(ComPlusComponent {
            clsid: "{AAAA0001-0000-0000-C000-000000000046}".to_string(),
            prog_id: "Ledger.Account".to_string(),
            app_id: app_id.to_string(),
            dll_path: "C:\\Windows\\System32\\ledger.dll".to_string(),
            threading: ThreadingModel::Both,
            transaction: ComPlusTransactionOption::Required,
        })
        .unwrap();

        let comp = host.get_component_by_progid("ledger.account").unwrap();
        assert_eq!(comp.transaction, ComPlusTransactionOption::Required);
        assert_eq!(host.list_components_in_app(app_id).len(), 1);

        // comsvcs.dll CoGetObjectContext voting.
        host.enter_object_context(true, vec!["Accountant".to_string()]);
        {
            let ctx = host.co_get_object_context_mut().unwrap();
            assert!(ctx.in_transaction);
            assert!(ctx.is_caller_in_role("accountant"));
            ctx.set_abort();
            assert_eq!(ctx.get_my_transaction_vote(), TransactionVote::Abort);
        }
        let popped = host.leave_object_context().unwrap();
        assert!(popped.done);
        assert!(!popped.consistent);

        // stdole2.tlb metadata.
        assert!(host.stdole2.get_type_info_count() >= 8);
        let idisp = host
            .stdole2
            .get_type_info_by_guid("{00020400-0000-0000-C000-000000000046}")
            .unwrap();
        assert_eq!(idisp.name, "IDispatch");
        assert_eq!(idisp.members.len(), 4);
    }

    #[test]
    fn test_oleacc_olepro32_oledlg_and_rpcns4() {
        let mut host = ComPlusOleHost::new();

        // oleacc.dll
        let acc_id = host.register_accessible_node(
            0x0001_0040,
            OBJID_CLIENT,
            "OK",
            ROLE_SYSTEM_PUSHBUTTON,
            STATE_SYSTEM_FOCUSED | STATE_SYSTEM_FOCUSABLE,
            AccessibleRect {
                left: 10,
                top: 20,
                width: 80,
                height: 24,
            },
        );
        let node = host
            .accessible_object_from_window(0x0001_0040, OBJID_CLIENT)
            .unwrap();
        assert_eq!(node.name, "OK");
        assert_eq!(get_role_text_w(node.role), "push button");
        assert_eq!(get_state_text_w(node.state), vec!["focused", "focusable"]);

        let lres = host.lresult_from_object(acc_id).unwrap();
        assert_eq!(host.object_from_lresult(lres).unwrap().id, acc_id);

        // olepro32.dll
        assert_eq!(
            ole_translate_color(OLE_COLOR_SYSCOLOR_MASK | COLOR_WINDOW),
            0x00FF_FFFF
        );
        assert_eq!(ole_translate_color(0x0012_3456), 0x0012_3456);
        let font_h = host.ole_create_font_indirect("Segoe UI", 90_000, 400);
        assert_eq!(host.get_font(font_h).unwrap().name, "Segoe UI");
        let pic_h = host.ole_create_picture_indirect(OlePictureType::Bitmap, 64, 64, true);
        assert_eq!(host.get_picture(pic_h).unwrap().pic_type, OlePictureType::Bitmap);

        // oledlg.dll
        let dlg = host.ole_ui_insert_object_w(&OleUiInsertObjectRequest {
            caption: "Insert Object".to_string(),
            default_clsid: Some("{00020906-0000-0000-C000-000000000046}".to_string()),
            create_from_file: false,
            file_path: String::new(),
        });
        assert_eq!(dlg.status, OLEUI_OK);

        // rpcns4.dll
        assert_eq!(
            host.rpc_ns_binding_export_w(RpcNsBindingEntry {
                entry_name: "/.:/Services/Catalog".to_string(),
                interface_uuid: "12345678-1234-1234-1234-1234567890AB".to_string(),
                string_binding: "ncacn_np:[\\pipe\\catalog]".to_string(),
                object_uuids: vec![],
            }),
            RPC_S_OK
        );
        host.rpc_ns_group_mbr_add_w("/.:/Groups/All", "/.:/Services/Catalog");
        let imp = host.rpc_ns_binding_import_begin_w(
            Some("/.:/Groups/All"),
            Some("12345678-1234-1234-1234-1234567890AB"),
        );
        let found = host.rpc_ns_binding_import_next(imp).unwrap();
        assert_eq!(found.string_binding, "ncacn_np:[\\pipe\\catalog]");
        assert_eq!(
            host.rpc_ns_binding_import_next(imp).unwrap_err(),
            RPC_S_NO_MORE_BINDINGS
        );
        assert_eq!(host.rpc_ns_binding_import_done(imp), RPC_S_OK);
    }

    #[test]
    fn test_esent_jet_blue_crud_indexes_and_seek() {
        let mut db = EsentDatabase::new();
        let inst = db.jet_create_instance_w("WinUpdateStore").unwrap();
        assert_eq!(db.jet_init(inst), JET_ERR_SUCCESS);
        let ses = db.jet_begin_session(inst).unwrap();
        let dbid = db
            .jet_create_database_w(ses, "C:\\Windows\\SoftwareDistribution\\DataStore\\DataStore.edb")
            .unwrap();
        let tbl = db.jet_create_table(ses, dbid, "Updates").unwrap();

        let col_id = db
            .jet_add_column(
                ses,
                tbl,
                "UpdateId",
                JetColtyp::Long,
                4,
                JET_BIT_COLUMN_AUTOINCREMENT,
                None,
            )
            .unwrap();
        let col_kb = db
            .jet_add_column(ses, tbl, "KB", JetColtyp::Text, 64, 0, None)
            .unwrap();
        let col_state = db
            .jet_add_column(ses, tbl, "State", JetColtyp::Long, 4, 0, None)
            .unwrap();

        assert_eq!(
            db.jet_create_index(ses, tbl, "PK_Updates", JET_BIT_INDEX_PRIMARY, "+UpdateId\0\0"),
            JET_ERR_SUCCESS
        );
        assert_eq!(
            db.jet_create_index(ses, tbl, "IX_KB", JET_BIT_INDEX_UNIQUE, "+KB\0\0"),
            JET_ERR_SUCCESS
        );

        // Insert 3 rows (auto-increment assigns UpdateId 1, 2, 3).
        for (kb, st) in [("KB500100", 1i32), ("KB500300", 2i32), ("KB500200", 1i32)] {
            assert_eq!(db.jet_prepare_update(ses, tbl, JET_PREP_INSERT), JET_ERR_SUCCESS);
            assert_eq!(db.jet_set_column(ses, tbl, col_kb, kb.as_bytes()), JET_ERR_SUCCESS);
            assert_eq!(
                db.jet_set_column(ses, tbl, col_state, &st.to_le_bytes()),
                JET_ERR_SUCCESS
            );
            assert_eq!(db.jet_update(ses, tbl), JET_ERR_SUCCESS);
        }

        // Verify unique index rejects duplicate KB.
        assert_eq!(db.jet_prepare_update(ses, tbl, JET_PREP_INSERT), JET_ERR_SUCCESS);
        assert_eq!(db.jet_set_column(ses, tbl, col_kb, b"KB500200"), JET_ERR_SUCCESS);
        assert_eq!(db.jet_update(ses, tbl), JET_ERR_KEY_DUPLICATE);

        // Navigate by secondary index IX_KB (sorted lexicographically).
        assert_eq!(db.jet_set_current_index(ses, tbl, Some("IX_KB")), JET_ERR_SUCCESS);
        assert_eq!(db.jet_move(ses, tbl, JET_MOVE_FIRST), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_retrieve_column(ses, tbl, col_kb).unwrap(),
            Some(b"KB500100".to_vec())
        );
        assert_eq!(db.jet_move(ses, tbl, JET_MOVE_NEXT), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_retrieve_column(ses, tbl, col_kb).unwrap(),
            Some(b"KB500200".to_vec())
        );

        // JetSeek exact match on IX_KB and update State column.
        assert_eq!(db.jet_make_key(ses, tbl, b"KB500300", true), JET_ERR_SUCCESS);
        assert_eq!(db.jet_seek(ses, tbl, JET_BIT_SEEK_EQ), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_retrieve_column(ses, tbl, col_id).unwrap(),
            Some(2i32.to_le_bytes().to_vec())
        );

        assert_eq!(db.jet_prepare_update(ses, tbl, JET_PREP_REPLACE), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_set_column(ses, tbl, col_state, &99i32.to_le_bytes()),
            JET_ERR_SUCCESS
        );
        assert_eq!(db.jet_update(ses, tbl), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_retrieve_column(ses, tbl, col_state).unwrap(),
            Some(99i32.to_le_bytes().to_vec())
        );

        assert_eq!(db.jet_close_table(tbl), JET_ERR_SUCCESS);
        assert_eq!(db.jet_close_database(dbid), JET_ERR_SUCCESS);
        assert_eq!(db.jet_end_session(ses), JET_ERR_SUCCESS);
        assert_eq!(db.jet_term(inst), JET_ERR_SUCCESS);
    }

    #[test]
    fn test_esent_nested_transactions_and_rollback() {
        let mut db = EsentDatabase::new();
        let inst = db.jet_create_instance_w("AD_NTDS").unwrap();
        assert_eq!(db.jet_init(inst), JET_ERR_SUCCESS);
        let ses = db.jet_begin_session(inst).unwrap();
        let dbid = db.jet_create_database_w(ses, "C:\\Windows\\NTDS\\ntds.dit").unwrap();
        let tbl = db.jet_create_table(ses, dbid, "datatable").unwrap();
        let col_dnt = db
            .jet_add_column(ses, tbl, "DNT_col", JetColtyp::Long, 4, 0, None)
            .unwrap();
        assert_eq!(
            db.jet_create_index(ses, tbl, "PK_DNT", JET_BIT_INDEX_PRIMARY, "+DNT_col\0\0"),
            JET_ERR_SUCCESS
        );

        // Outer transaction: insert DNT 10.
        assert_eq!(db.jet_begin_transaction(ses), JET_ERR_SUCCESS);
        assert_eq!(db.jet_prepare_update(ses, tbl, JET_PREP_INSERT), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_set_column(ses, tbl, col_dnt, &10i32.to_le_bytes()),
            JET_ERR_SUCCESS
        );
        assert_eq!(db.jet_update(ses, tbl), JET_ERR_SUCCESS);

        // Inner transaction: insert DNT 20, then rollback inner only.
        assert_eq!(db.jet_begin_transaction(ses), JET_ERR_SUCCESS);
        assert_eq!(db.jet_prepare_update(ses, tbl, JET_PREP_INSERT), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_set_column(ses, tbl, col_dnt, &20i32.to_le_bytes()),
            JET_ERR_SUCCESS
        );
        assert_eq!(db.jet_update(ses, tbl), JET_ERR_SUCCESS);
        assert_eq!(db.table_record_count(ses, tbl).unwrap(), 2);

        assert_eq!(db.jet_rollback(ses, 0), JET_ERR_SUCCESS);
        assert_eq!(db.table_record_count(ses, tbl).unwrap(), 1);

        // Commit outer transaction: DNT 10 persists.
        assert_eq!(db.jet_commit_transaction(ses), JET_ERR_SUCCESS);
        assert_eq!(db.table_record_count(ses, tbl).unwrap(), 1);

        // RollbackAll from nested transactions discards both levels.
        assert_eq!(db.jet_begin_transaction(ses), JET_ERR_SUCCESS);
        assert_eq!(db.jet_begin_transaction(ses), JET_ERR_SUCCESS);
        assert_eq!(db.jet_prepare_update(ses, tbl, JET_PREP_INSERT), JET_ERR_SUCCESS);
        assert_eq!(
            db.jet_set_column(ses, tbl, col_dnt, &30i32.to_le_bytes()),
            JET_ERR_SUCCESS
        );
        assert_eq!(db.jet_update(ses, tbl), JET_ERR_SUCCESS);
        assert_eq!(db.table_record_count(ses, tbl).unwrap(), 2);

        assert_eq!(db.jet_rollback(ses, JET_BIT_ROLLBACK_ALL), JET_ERR_SUCCESS);
        assert_eq!(db.table_record_count(ses, tbl).unwrap(), 1);
        assert_eq!(db.jet_rollback(ses, 0), JET_ERR_NOT_IN_TRANSACTION);
    }

    #[test]
    fn test_suite_covers_all_14_dlls() {
        let suite = ComOleXmlEsentSuite::new();
        assert_eq!(ComOleXmlEsentSuite::covered_dlls().len(), 14);
        assert!(ComOleXmlEsentSuite::covered_dlls().contains(&"esent.dll"));
        assert!(ComOleXmlEsentSuite::covered_dlls().contains(&"msxml6.dll"));
        assert!(ComOleXmlEsentSuite::covered_dlls().contains(&"clbcatq.dll"));
        assert!(ComOleXmlEsentSuite::covered_dlls().contains(&"stdole2.tlb"));
        assert_eq!(suite.xml.version, MsXmlVersion::MsXml6);
        assert!(
            suite
                .complus_ole
                .get_application("{02D4B3F1-FD88-11D1-960D-00805FC79235}")
                .is_some()
        );
    }
}
