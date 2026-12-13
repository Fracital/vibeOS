#![forbid(unsafe_code)]

//! Wave 139: Zero-dependency `#![forbid(unsafe_code)]` Rust implementation of 16
//! Windows Networking, WebSocket, NLA/NSI, ICMP, SNMP, and ETW Diagnostics DLLs:
//! `httpapi.dll`, `webio.dll`, `websocket.dll`, `nsi.dll`, `netprofm.dll`,
//! `nlaapi.dll`, `wcmapi.dll`, `dot3api.dll`, `eappprxy.dll`, `icmp.dll`,
//! `snmpapi.dll`, `tdh.dll`, `pla.dll`, `wsmsvc.dll`,
//! `ondemandconnroutehelper.dll`, and `winnsi.dll`.

pub mod http_websocket_net;
pub mod snmp_etw_winrm;

pub use http_websocket_net::{
    Dot3InterfaceInfo, ERROR_ALREADY_EXISTS, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER,
    ERROR_NO_MORE_ITEMS, ERROR_NOT_ENOUGH_MEMORY, ERROR_NOT_FOUND, ERROR_SUCCESS, EapSession,
    HTTP_INITIALIZE_CONFIG, HTTP_INITIALIZE_SERVER, HttpApiVersion, HttpApiWebIo, HttpRequest,
    HttpResponse, IP_DEST_HOST_UNREACHABLE, IP_REQ_TIMED_OUT, IP_SUCCESS, IcmpEchoReply,
    NLM_CONNECTIVITY_DISCONNECTED, NLM_CONNECTIVITY_IPV4_INTERNET,
    NLM_CONNECTIVITY_IPV4_LOCALNETWORK, NLM_CONNECTIVITY_IPV4_NOTRAFFIC,
    NLM_CONNECTIVITY_IPV4_SUBNET, NLM_CONNECTIVITY_IPV6_INTERNET,
    NLM_CONNECTIVITY_IPV6_LOCALNETWORK, NLM_CONNECTIVITY_IPV6_NOTRAFFIC,
    NLM_CONNECTIVITY_IPV6_SUBNET, NetStateNsiNla, NlaNetworkLocation, NlmNetworkCategory,
    NlmNetworkProfile, NsiModuleId, NsiStore, WS_RFC6455_GUID, WcmCostType, WcmMediaType,
    WcmProfileInfo, WebIoConnection, WebIoPoolKey, WebIoPoolStats, WebSocketCodec, WebSocketError,
    WebSocketFrame, WebSocketOpcode, WebSocketRole, WebSocketSession,
};
pub use snmp_etw_winrm::{
    AsnAny, AsnObjectIdentifier, PlaDataCollectorSet, PlaDataCollectorSetStatus,
    PlaDataCollectorType, SnmpVarBind, SnmpWinRm, TdhEventPropertyInfo, TdhEventRecord, TdhInType,
    TdhPlaEtw, TdhTraceEventInfo, WsManEnvelope, WsManShell,
};

pub const IMPLEMENTED_DLLS: [&str; 16] = [
    "httpapi.dll",
    "webio.dll",
    "websocket.dll",
    "nsi.dll",
    "netprofm.dll",
    "nlaapi.dll",
    "wcmapi.dll",
    "dot3api.dll",
    "eappprxy.dll",
    "icmp.dll",
    "snmpapi.dll",
    "tdh.dll",
    "pla.dll",
    "wsmsvc.dll",
    "ondemandconnroutehelper.dll",
    "winnsi.dll",
];

/// Unified facade owning all 16 Networking, WebSocket, NLA/NSI, ICMP, SNMP, and ETW DLLs.
#[derive(Debug, Clone, Default)]
pub struct NetWebMgmtSuite {
    pub http_webio: HttpApiWebIo,
    pub websocket: WebSocketCodec,
    pub net_state: NetStateNsiNla,
    pub tdh_pla: TdhPlaEtw,
    pub snmp_winrm: SnmpWinRm,
}

impl NetWebMgmtSuite {
    pub fn new() -> Self {
        Self {
            http_webio: HttpApiWebIo::new(),
            websocket: WebSocketCodec::new(),
            net_state: NetStateNsiNla::new(),
            tdh_pla: TdhPlaEtw::new(),
            snmp_winrm: SnmpWinRm::new(),
        }
    }

    pub fn handles_dll(dll_name: &str) -> bool {
        let lower = dll_name.to_ascii_lowercase();
        IMPLEMENTED_DLLS.iter().any(|&d| d == lower)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn test_rfc6455_websocket_handshake_vector() {
        // RFC 6455 Section 1.3 exact test vector
        let client_key = "dGhlIHNhbXBsZSBub25jZQ==";
        let accept = WebSocketCodec::compute_accept_key(client_key);
        assert_eq!(accept, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");

        let response = WebSocketCodec::build_server_handshake(client_key, Some("chat"));
        assert!(WebSocketCodec::validate_server_handshake(client_key, &response).is_ok());
        assert!(response.contains("Sec-WebSocket-Protocol: chat"));

        let mut codec = WebSocketCodec::new();
        let h_cli = codec.websocket_create_client_handle();
        let h_srv = codec.websocket_create_server_handle();
        assert!(codec.websocket_complete_handshake(h_cli, Some("chat".into())).is_ok());
        assert!(codec.websocket_complete_handshake(h_srv, Some("chat".into())).is_ok());
        assert!(codec.websocket_delete_handle(h_cli));
        assert!(codec.websocket_delete_handle(h_srv));
    }

    #[test]
    fn test_rfc6455_masked_frame_roundtrip_all_lengths() {
        // 7-bit payload (masked text)
        let f7 = WebSocketFrame::text("Hello vibeOS", Some([0x37, 0xFA, 0x21, 0x3D]));
        let wire7 = WebSocketCodec::encode_frame(&f7);
        assert_eq!(wire7[0], 0x81); // FIN | Text
        assert_eq!(wire7[1], 0x80 | 12); // MASK | len=12
        let (dec7, consumed7) = WebSocketCodec::decode_frame(&wire7).unwrap();
        assert_eq!(consumed7, wire7.len());
        assert_eq!(dec7, f7);

        // 16-bit extended payload (300 bytes, masked binary)
        let payload16: Vec<u8> = (0..300u32).map(|i| (i & 0xFF) as u8).collect();
        let f16 = WebSocketFrame::binary(payload16, Some([0xDE, 0xAD, 0xBE, 0xEF]));
        let wire16 = WebSocketCodec::encode_frame(&f16);
        assert_eq!(wire16[0], 0x82); // FIN | Binary
        assert_eq!(wire16[1], 0x80 | 126);
        let (dec16, consumed16) = WebSocketCodec::decode_frame(&wire16).unwrap();
        assert_eq!(consumed16, wire16.len());
        assert_eq!(dec16, f16);

        // 64-bit extended payload (70,000 bytes, masked binary)
        let payload64 = vec![0x5Au8; 70_000];
        let f64 = WebSocketFrame::binary(payload64, Some([0x11, 0x22, 0x33, 0x44]));
        let wire64 = WebSocketCodec::encode_frame(&f64);
        assert_eq!(wire64[1], 0x80 | 127);
        let (dec64, consumed64) = WebSocketCodec::decode_frame(&wire64).unwrap();
        assert_eq!(consumed64, wire64.len());
        assert_eq!(dec64, f64);

        // Control frames: Ping, Pong, Close
        let ping = WebSocketFrame::ping(b"ping!".to_vec(), Some([1, 2, 3, 4]));
        let (dec_ping, _) =
            WebSocketCodec::decode_frame(&WebSocketCodec::encode_frame(&ping)).unwrap();
        assert_eq!(dec_ping.opcode, WebSocketOpcode::Ping);
        assert_eq!(dec_ping.payload, b"ping!");

        let pong = WebSocketFrame::pong(b"ping!".to_vec(), None);
        let (dec_pong, _) =
            WebSocketCodec::decode_frame(&WebSocketCodec::encode_frame(&pong)).unwrap();
        assert_eq!(dec_pong.opcode, WebSocketOpcode::Pong);

        let close = WebSocketFrame::close(1000, "normal", Some([9, 8, 7, 6]));
        let (dec_close, _) =
            WebSocketCodec::decode_frame(&WebSocketCodec::encode_frame(&close)).unwrap();
        assert_eq!(dec_close.opcode, WebSocketOpcode::Close);
        assert_eq!(&dec_close.payload[..2], &1000u16.to_be_bytes());
        assert_eq!(&dec_close.payload[2..], b"normal");
    }

    #[test]
    fn test_httpapi_and_webio_pool() {
        let mut api = HttpApiWebIo::new();
        assert_eq!(
            api.http_initialize(HttpApiVersion::V2, HTTP_INITIALIZE_SERVER),
            ERROR_SUCCESS
        );
        let queue = api.http_create_http_handle().unwrap();
        assert_eq!(
            api.http_add_url(queue, "http://+:8080/vibeos/"),
            ERROR_SUCCESS
        );
        assert_eq!(
            api.http_add_url(queue, "http://+:8080/vibeos/"),
            ERROR_ALREADY_EXISTS
        );

        let mut hdrs = BTreeMap::new();
        hdrs.insert("User-Agent".to_string(), "vibeOS/1.0".to_string());
        let req_id = api
            .http_enqueue_request(queue, "GET", "/vibeos/status", "localhost:8080", hdrs, vec![])
            .unwrap();
        let req = api.http_receive_http_request(queue).unwrap();
        assert_eq!(req.request_id, req_id);
        assert_eq!(req.method, "GET");

        let sent_len = api
            .http_send_http_response(queue, req_id, HttpResponse::ok_text("healthy"))
            .unwrap();
        assert!(sent_len > 20);
        let stored = api.http_get_sent_response(queue, req_id).unwrap();
        assert_eq!(stored.status_code, 200);
        assert_eq!(stored.body, b"healthy");

        // webio.dll HTTP/1.1 connection pool reuse
        assert_eq!(api.web_initialize(), ERROR_SUCCESS);
        let c1 = api.web_acquire_connection("example.com", 443, true).unwrap();
        assert_eq!(c1.requests_served, 1);
        assert_eq!(api.web_release_connection(c1.conn_id, true), ERROR_SUCCESS);

        let c2 = api.web_acquire_connection("EXAMPLE.COM", 443, true).unwrap();
        assert_eq!(c2.conn_id, c1.conn_id);
        assert_eq!(c2.requests_served, 2);
        let stats = api.web_pool_stats();
        assert_eq!(stats.pool_hits, 1);
        assert_eq!(stats.pool_misses, 1);
        assert_eq!(stats.active_connections, 1);
    }

    #[test]
    fn test_netprofm_and_nsi_winnsi() {
        let mut net = NetStateNsiNla::new();
        let conn = net.nlm_get_connectivity();
        assert_ne!(conn & NLM_CONNECTIVITY_IPV4_INTERNET, 0);
        assert!(net.nlm_is_connected_to_internet());
        assert_eq!(net.nlm_get_networks().len(), 1);

        // NSI + WinNSI get/set/enumerate
        let ip = net
            .winnsi_get_all_parameters(NsiStore::Active, NsiModuleId::Ipv4, 1, &[0, 0, 0, 12])
            .unwrap();
        assert_eq!(ip, vec![10, 0, 2, 15]);

        assert_eq!(
            net.nsi_set_parameter(
                NsiStore::Persistent,
                NsiModuleId::Tcp,
                4,
                b"max_syn_retrans".to_vec(),
                vec![2],
            ),
            ERROR_SUCCESS
        );
        let entries = net.nsi_enumerate_objects_all_parameters(
            NsiStore::Persistent,
            NsiModuleId::Tcp,
            4,
        );
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].1, vec![2]);
    }

    #[test]
    fn test_nla_wcm_dot3_eap_ondemand() {
        let mut net = NetStateNsiNla::new();

        // nlaapi.dll
        let nla_h = net.nla_lookup_service_begin();
        let loc = net.nla_lookup_service_next(nla_h).unwrap();
        assert!(loc.internet_reachable);
        assert_eq!(net.nla_lookup_service_next(nla_h), Err(ERROR_NO_MORE_ITEMS));
        assert_eq!(net.nla_lookup_service_end(nla_h), ERROR_SUCCESS);

        // wcmapi.dll
        assert_eq!(net.wcm_get_profile_list().len(), 1);
        assert_eq!(net.wcm_set_property("roaming", vec![0]), ERROR_SUCCESS);
        assert_eq!(net.wcm_query_property("roaming").unwrap(), vec![0]);

        // dot3api.dll
        let d3 = net.dot3_open_handle();
        let ifs = net.dot3_enum_interfaces(d3).unwrap();
        assert_eq!(ifs.len(), 1);
        assert!(ifs[0].connected);
        assert_eq!(net.dot3_close_handle(d3), ERROR_SUCCESS);

        // eappprxy.dll
        let sess = net.eap_host_peer_begin_session(13); // EAP-TLS
        assert!(!net.eap_host_peer_process_received_packet(sess, &[1, 0, 0, 4]).unwrap());
        assert!(net.eap_host_peer_process_received_packet(sess, &[3, 0, 0, 4]).unwrap());
        assert_eq!(net.eap_host_peer_end_session(sess), ERROR_SUCCESS);

        // ondemandconnroutehelper.dll
        assert_eq!(net.on_demand_get_routing_interface("localhost").unwrap(), 1);
        assert_eq!(
            net.on_demand_get_routing_interface("example.org").unwrap(),
            12
        );
    }

    #[test]
    fn test_icmp_create_and_send_echo() {
        let mut net = NetStateNsiNla::new();
        let h = net.icmp_create_file();

        let reply_lo = net.icmp_send_echo(h, [127, 0, 0, 1], b"vibe-ping", 1000).unwrap();
        assert_eq!(reply_lo.status, IP_SUCCESS);
        assert_eq!(reply_lo.round_trip_time_ms, 0);
        assert_eq!(reply_lo.data, b"vibe-ping");

        let reply_ext = net.icmp_send_echo(h, [1, 1, 1, 1], b"abc", 1000).unwrap();
        assert_eq!(reply_ext.status, IP_SUCCESS);
        assert_eq!(reply_ext.ttl, 64);

        assert_eq!(
            net.icmp_send_echo(h, [0, 0, 0, 0], b"x", 1000),
            Err(IP_DEST_HOST_UNREACHABLE)
        );
        assert!(net.icmp_close_handle(h));
        assert_eq!(
            net.icmp_send_echo(h, [127, 0, 0, 1], b"x", 1000),
            Err(ERROR_INVALID_HANDLE)
        );
    }

    #[test]
    fn test_tdh_etw_event_info_and_format_property() {
        let mut tdh = TdhPlaEtw::new();
        let guid = "{22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716}";
        tdh.tdh_register_manifest_event(TdhTraceEventInfo {
            provider_guid: guid.to_string(),
            event_id: 1,
            version: 0,
            level: 4,
            opcode: 1,
            task_name: "ProcessStart".to_string(),
            opcode_name: "Start".to_string(),
            event_message: "Process started".to_string(),
            properties: vec![
                TdhEventPropertyInfo {
                    name: "ProcessID".to_string(),
                    in_type: TdhInType::UInt32,
                    length: 4,
                },
                TdhEventPropertyInfo {
                    name: "ImageName".to_string(),
                    in_type: TdhInType::UnicodeString,
                    length: 0,
                },
                TdhEventPropertyInfo {
                    name: "Flags".to_string(),
                    in_type: TdhInType::HexInt32,
                    length: 4,
                },
            ],
        });

        let mut payload = Vec::new();
        payload.extend_from_slice(&4242u32.to_le_bytes());
        for u in "cmd.exe\0".encode_utf16() {
            payload.extend_from_slice(&u.to_le_bytes());
        }
        payload.extend_from_slice(&0x00AB_CDEFu32.to_le_bytes());

        let record = TdhEventRecord {
            provider_guid: guid.to_string(),
            event_id: 1,
            version: 0,
            level: 4,
            opcode: 1,
            pid: 4242,
            tid: 100,
            timestamp: 123_456_789,
            user_data: payload,
        };

        let info = tdh.tdh_get_event_information(&record).unwrap();
        assert_eq!(info.task_name, "ProcessStart");
        let formatted = tdh.tdh_format_event(&record).unwrap();
        assert_eq!(
            formatted,
            vec![
                ("ProcessID".to_string(), "4242".to_string()),
                ("ImageName".to_string(), "cmd.exe".to_string()),
                ("Flags".to_string(), "0xABCDEF".to_string()),
            ]
        );
    }

    #[test]
    fn test_pla_data_collector_sets() {
        let mut pla = TdhPlaEtw::new();
        assert_eq!(
            pla.pla_create_collector_set(
                "System\\System Diagnostics",
                PlaDataCollectorType::PerformanceCounter,
                "C:\\PerfLogs\\Admin",
                15,
            ),
            ERROR_SUCCESS
        );
        assert_eq!(
            pla.pla_add_counter(
                "System\\System Diagnostics",
                "\\Processor(_Total)\\% Processor Time"
            ),
            ERROR_SUCCESS
        );
        assert_eq!(
            pla.pla_start_collector_set("System\\System Diagnostics"),
            ERROR_SUCCESS
        );
        let set = pla
            .pla_query_collector_set("System\\System Diagnostics")
            .unwrap();
        assert_eq!(set.status, PlaDataCollectorSetStatus::Running);
        assert_eq!(set.counters.len(), 1);
        assert_eq!(
            pla.pla_stop_collector_set("System\\System Diagnostics"),
            ERROR_SUCCESS
        );
        assert_eq!(
            pla.pla_delete_collector_set("System\\System Diagnostics"),
            ERROR_SUCCESS
        );
    }

    #[test]
    fn test_snmpapi_oid_and_varbind_and_ber() {
        let sys_descr = SnmpWinRm::snmp_util_a_to_oid("1.3.6.1.2.1.1.1.0").unwrap();
        let copy = SnmpWinRm::snmp_util_oid_cpy(&sys_descr);
        assert_eq!(SnmpWinRm::snmp_util_oid_cmp(&sys_descr, &copy), 0);

        let sys_uptime = SnmpWinRm::snmp_util_a_to_oid("1.3.6.1.2.1.1.3.0").unwrap();
        assert_eq!(SnmpWinRm::snmp_util_oid_cmp(&sys_descr, &sys_uptime), -1);
        assert_eq!(SnmpWinRm::snmp_util_oid_ncmp(&sys_descr, &sys_uptime, 7), 0);

        let mut base = SnmpWinRm::snmp_util_a_to_oid("1.3.6.1").unwrap();
        let suffix = AsnObjectIdentifier::new(vec![4, 1, 311]);
        SnmpWinRm::snmp_util_oid_append(&mut base, &suffix);
        assert_eq!(SnmpWinRm::snmp_util_oid_to_a(&base), "1.3.6.1.4.1.311");

        // BER TLV round-trip (includes multi-byte base-128 arc 311)
        let ber = SnmpWinRm::ber_encode_oid(&base).unwrap();
        assert_eq!(ber[0], 0x06);
        let decoded = SnmpWinRm::ber_decode_oid(&ber).unwrap();
        assert_eq!(decoded, base);

        let vb = SnmpVarBind {
            name: sys_descr,
            value: AsnAny::OctetString(b"vibeOS SNMP Agent".to_vec()),
        };
        let list_copy = SnmpWinRm::snmp_util_var_bind_list_cpy(&[vb.clone()]);
        assert_eq!(list_copy, vec![vb]);
    }

    #[test]
    fn test_wsmsvc_winrm_soap_envelope_and_shell() {
        let soap = r#"<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:w="http://schemas.dmtf.org/wbem/wsman/1/wsman.xsd">
<s:Header>
  <a:To>http://localhost:5985/wsman</a:To>
  <w:ResourceURI>http://schemas.microsoft.com/wbem/wsman/1/windows/shell/cmd</w:ResourceURI>
  <a:Action>http://schemas.xmlsoap.org/ws/2004/09/transfer/Create</a:Action>
  <a:MessageID>uuid:11112222-3333-4444-5555-666677778888</a:MessageID>
  <w:MaxEnvelopeSize>512000</w:MaxEnvelopeSize>
  <w:SelectorSet>
    <w:Selector Name="ShellId">SHELL-00000001</w:Selector>
  </w:SelectorSet>
</s:Header>
<s:Body><rsp:Shell/></s:Body>
</s:Envelope>"#;

        let env = SnmpWinRm::wsman_parse_envelope(soap).unwrap();
        assert_eq!(
            env.action,
            "http://schemas.xmlsoap.org/ws/2004/09/transfer/Create"
        );
        assert_eq!(env.max_envelope_size, 512_000);
        assert_eq!(
            env.selectors.get("ShellId").map(String::as_str),
            Some("SHELL-00000001")
        );

        let resp = SnmpWinRm::wsman_build_response_envelope(
            &env,
            "http://schemas.xmlsoap.org/ws/2004/09/transfer/CreateResponse",
            "<rsp:ShellId>SHELL-00000001</rsp:ShellId>",
        );
        assert!(resp.contains("<a:RelatesTo>uuid:11112222-3333-4444-5555-666677778888</a:RelatesTo>"));

        let mut winrm = SnmpWinRm::new();
        let shell_id = winrm.wsman_create_shell(&env.resource_uri);
        let cmd_id = winrm.wsman_run_command(&shell_id, "whoami").unwrap();
        assert_eq!(cmd_id, "CMD-0001");
        assert_eq!(winrm.wsman_close_shell(&shell_id), ERROR_SUCCESS);
    }

    #[test]
    fn test_suite_covers_all_16_dlls() {
        let suite = NetWebMgmtSuite::new();
        assert_eq!(IMPLEMENTED_DLLS.len(), 16);
        for dll in IMPLEMENTED_DLLS {
            assert!(NetWebMgmtSuite::handles_dll(dll), "missing {dll}");
            assert!(NetWebMgmtSuite::handles_dll(&dll.to_ascii_uppercase()));
        }
        assert!(!NetWebMgmtSuite::handles_dll("nonexistent.dll"));
        assert!(suite.net_state.nlm_is_connected_to_internet());
    }
}
