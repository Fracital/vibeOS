#![forbid(unsafe_code)]

pub mod net_providers;
pub mod sec_crypto_asn1;

pub use net_providers::*;
pub use sec_crypto_asn1::*;

pub const COVERED_DLLS: &[&str] = &[
    "dhcpcsvc.dll",
    "dhcpcsvc6.dll",
    "mswsock.dll",
    "mpr.dll",
    "netlogon.dll",
    "rsaenh.dll",
    "dssenh.dll",
    "msasn1.dll",
    "mspriv.dll",
    "ntmarta.dll",
    "scesrv.dll",
    "netapi32.dll",
    "samlib.dll",
    "schannel.dll",
    "cryptsp.dll",
    "ncrypt.dll",
    "fwpuclnt.dll",
    "rasapi32.dll",
];

#[derive(Debug, Clone)]
pub struct NetSecCoreSuite {
    pub dhcp: DhcpClientSvc,
    pub mswsock: MsWsockExt,
    pub mpr: MprWNet,
    pub netapi: NetApi32Host,
    pub asn1: MsAsn1Codec,
    pub csp: RsaEnhCsp,
    pub netlogon_sec: NetlogonSecHost,
}

impl Default for NetSecCoreSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl NetSecCoreSuite {
    pub fn new() -> Self {
        Self {
            dhcp: DhcpClientSvc::new(),
            mswsock: MsWsockExt::new(),
            mpr: MprWNet::new(),
            netapi: NetApi32Host::new(),
            asn1: MsAsn1Codec::new(),
            csp: RsaEnhCsp::new(),
            netlogon_sec: NetlogonSecHost::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        COVERED_DLLS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_msasn1_der_and_ber_roundtrip() {
        let codec = MsAsn1Codec::new();
        // Build an X.509-like structure exercising INTEGER, OCTET STRING, OID,
        // UTF8String, SEQUENCE, SET, and context-specific tags [0]..[3].
        let doc = Asn1Value::Sequence(vec![
            Asn1Value::context_constructed(0, vec![Asn1Value::from_i64(2)]),
            Asn1Value::from_i64(-129),
            Asn1Value::from_i64(0x0102_0304),
            Asn1Value::ObjectIdentifier(vec![1, 2, 840, 113549, 1, 1, 11]),
            Asn1Value::Utf8String("vibeOS Root CA".to_string()),
            Asn1Value::OctetString(vec![0xDE, 0xAD, 0xBE, 0xEF]),
            Asn1Value::Set(vec![
                Asn1Value::Utf8String("omega".to_string()),
                Asn1Value::Utf8String("alpha".to_string()),
            ]),
            Asn1Value::context_primitive(1, b"tag1-prim".to_vec()),
            Asn1Value::context_constructed(2, vec![Asn1Value::Null, Asn1Value::Boolean(true)]),
            Asn1Value::context_primitive(3, vec![0xAA, 0xBB]),
        ]);

        let der = codec.encode_der(&doc).expect("DER encode failed");
        let decoded = codec.decode_der(&der).expect("DER decode failed");

        // SET is canonically sorted in DER, so alpha precedes zeta
        if let Asn1Value::Sequence(items) = &decoded {
            assert_eq!(items.len(), 10);
            assert_eq!(items[1].as_i64(), Some(-129));
            assert_eq!(items[2].as_i64(), Some(0x0102_0304));
            assert_eq!(
                items[3],
                Asn1Value::ObjectIdentifier(vec![1, 2, 840, 113549, 1, 1, 11])
            );
            assert_eq!(items[4], Asn1Value::Utf8String("vibeOS Root CA".to_string()));
            assert_eq!(
                items[6],
                Asn1Value::Set(vec![
                    Asn1Value::Utf8String("alpha".to_string()),
                    Asn1Value::Utf8String("omega".to_string()),
                ])
            );
            assert_eq!(items[7], Asn1Value::context_primitive(1, b"tag1-prim".to_vec()));
            assert_eq!(
                items[8],
                Asn1Value::context_constructed(2, vec![Asn1Value::Null, Asn1Value::Boolean(true)])
            );
            assert_eq!(items[9], Asn1Value::context_primitive(3, vec![0xAA, 0xBB]));
        } else {
            panic!("Expected top-level SEQUENCE");
        }

        // BER indefinite-length decoding (SEQUENCE with 0x80 length and 0x00 0x00 EOC)
        let ber_indef = vec![
            TAG_SEQUENCE,
            0x80,
            TAG_INTEGER,
            0x01,
            0x2A,
            0xA0,
            0x80,
            TAG_UTF8_STRING,
            0x02,
            b'o',
            b'k',
            0x00,
            0x00,
            0x00,
            0x00,
        ];
        let ber_val = codec.decode_ber(&ber_indef).expect("BER decode failed");
        assert_eq!(
            ber_val,
            Asn1Value::Sequence(vec![
                Asn1Value::from_i64(42),
                Asn1Value::context_constructed(0, vec![Asn1Value::Utf8String("ok".to_string())]),
            ])
        );
        // Strict DER decoder must reject indefinite length
        assert_eq!(
            codec.decode_der(&ber_indef),
            Err(Asn1Error::IndefiniteLengthNotAllowed)
        );
    }

    #[test]
    fn test_dhcpcsvc_v4_and_v6_leases() {
        let mut dhcp = DhcpClientSvc::new();
        let reqs = [
            DhcpParamRequest {
                option_id: OPTION_SUBNET_MASK,
                is_vendor: false,
            },
            DhcpParamRequest {
                option_id: OPTION_DOMAIN_NAME_SERVERS,
                is_vendor: false,
            },
        ];
        let params = dhcp
            .dhcp_request_params("Ethernet0", DhcpVersion::V4, &reqs)
            .expect("DhcpRequestParams v4 failed");
        assert_eq!(params.len(), 2);
        assert_eq!(params[0].data, vec![255, 255, 255, 0]);
        assert_eq!(params[1].data, vec![10, 0, 2, 3]);

        // Advance past T1 and renew
        dhcp.advance_clock(50_000);
        assert_eq!(
            dhcp.get_lease("Ethernet0", DhcpVersion::V4).unwrap().state,
            DhcpLeaseState::Renewing
        );
        let renewed = dhcp
            .dhcp_renew_ip_address_lease("Ethernet0", DhcpVersion::V4)
            .expect("DhcpRenewIpAddressLease failed");
        assert_eq!(renewed.state, DhcpLeaseState::Bound);
        assert_eq!(renewed.renewal_count, 1);

        // Release and verify params fail while released
        dhcp.dhcp_release_ip_address_lease("Ethernet0", DhcpVersion::V4)
            .expect("DhcpReleaseIpAddressLease failed");
        assert_eq!(
            dhcp.dhcp_request_params("Ethernet0", DhcpVersion::V4, &reqs),
            Err(ERROR_NO_NETWORK)
        );

        // Verify DHCPv6 lease still active
        let v6_reqs = [DhcpParamRequest {
            option_id: DHCPV6_OPTION_DOMAIN_LIST,
            is_vendor: false,
        }];
        let v6_params = dhcp
            .dhcp_request_params("Ethernet0", DhcpVersion::V6, &v6_reqs)
            .expect("Dhcpv6RequestParams failed");
        assert_eq!(v6_params[0].data, b"vibeos.local");
    }

    #[test]
    fn test_mswsock_extensions() {
        let mut ws = MsWsockExt::new();
        let server_addr = SockAddr::V4 {
            ip: [127, 0, 0, 1],
            port: 8080,
        };
        let client_addr = SockAddr::V4 {
            ip: [10, 0, 2, 99],
            port: 54321,
        };
        let listen_sock = ws.create_socket(server_addr);
        let accept_sock = ws.create_socket(SockAddr::V4 {
            ip: [0, 0, 0, 0],
            port: 0,
        });
        ws.bind_listen(listen_sock, server_addr).unwrap();
        ws.enqueue_incoming(listen_sock, client_addr, b"GET / HTTP/1.1\r\n".to_vec())
            .unwrap();

        let acc = ws
            .accept_ex(listen_sock, accept_sock, 8, 32, 32)
            .expect("AcceptEx failed");
        assert_eq!(acc.bytes_received, 8);

        let parsed = ws
            .get_accept_ex_sockaddrs(&acc.output_buffer, 8, 32, 32)
            .expect("GetAcceptExSockaddrs failed");
        assert_eq!(parsed.local, server_addr);
        assert_eq!(parsed.remote, client_addr);
        assert_eq!(parsed.initial_data, b"GET / HT");

        // Remaining bytes can be read via WSARecvEx with MSG_PARTIAL when chunked
        let r1 = ws.wsa_recv_ex(accept_sock, 4, 0).unwrap();
        assert_eq!(r1.data, b"TP/1");
        assert_ne!(r1.flags & MSG_PARTIAL, 0);
        let r2 = ws.wsa_recv_ex(accept_sock, 16, 0).unwrap();
        assert_eq!(r2.data, b".1\r\n");
        assert_eq!(r2.flags & MSG_PARTIAL, 0);

        // TransmitFile with head/tail buffers and DisconnectEx
        let bufs = TransmitFileBuffers {
            head: b"HDR:".to_vec(),
            tail: b":END".to_vec(),
        };
        let sent = ws
            .transmit_file(accept_sock, b"BODY", None, Some(&bufs), 0)
            .unwrap();
        assert_eq!(sent, 12);
        assert_eq!(ws.take_sent_data(accept_sock).unwrap(), b"HDR:BODY:END");

        ws.disconnect_ex(accept_sock, TF_REUSE_SOCKET).unwrap();
        assert!(ws.socket_state(accept_sock).unwrap().reusable);

        // ConnectEx with initial send payload
        let out_sock = ws.create_socket(server_addr);
        let written = ws.connect_ex(out_sock, client_addr, b"HELLO").unwrap();
        assert_eq!(written, 5);
        assert_eq!(ws.take_sent_data(out_sock).unwrap(), b"HELLO");
    }

    #[test]
    fn test_mpr_wnet_drives_and_enum() {
        let mut mpr = MprWNet::new();
        let res = NetResourceW {
            scope: 0,
            resource_type: RESOURCETYPE_DISK,
            display_type: RESOURCEDISPLAYTYPE_SHARE,
            usage: RESOURCEUSAGE_CONNECTABLE,
            local_name: Some("z:".to_string()),
            remote_name: "\\\\fileserver\\shared".to_string(),
            comment: Some("Shared drive".to_string()),
            provider: None,
        };
        mpr.wnet_add_connection2_w(res, Some("secret"), Some("DOMAIN\\alice"), CONNECT_UPDATE_PROFILE)
            .expect("WNetAddConnection2W failed");

        assert_eq!(
            mpr.wnet_get_connection_w("Z:").unwrap(),
            "\\\\fileserver\\shared"
        );
        assert_eq!(
            mpr.wnet_get_user_w(Some("Z:")).unwrap(),
            "DOMAIN\\alice"
        );
        assert_eq!(mpr.wnet_get_user_w(None).unwrap(), "VIBEOS-PC\\vibeUser");

        let h = mpr
            .wnet_open_enum_w(RESOURCE_CONNECTED, RESOURCETYPE_DISK, 0)
            .unwrap();
        let batch = mpr.wnet_enum_resource_w(h, 4).unwrap();
        assert_eq!(batch.len(), 1);
        assert_eq!(batch[0].remote_name, "\\\\fileserver\\shared");
        assert_eq!(mpr.wnet_enum_resource_w(h, 4), Err(ERROR_NO_MORE_ITEMS));
        mpr.wnet_close_enum(h).unwrap();

        mpr.wnet_cancel_connection2_w("Z:", CONNECT_UPDATE_PROFILE, true)
            .unwrap();
        assert_eq!(mpr.wnet_get_connection_w("Z:"), Err(ERROR_NOT_CONNECTED));
    }

    #[test]
    fn test_netapi32_rasapi32_and_fwpuclnt() {
        let mut net = NetApi32Host::new();
        let users = net.net_user_enum(FILTER_NORMAL_ACCOUNT).unwrap();
        assert!(users.iter().any(|u| u.name == "Administrator"));
        assert!(users.iter().any(|u| u.name == "vibeUser"));

        let admin = net.net_user_get_info("administrator", 4).unwrap();
        assert_eq!(admin.priv_level, USER_PRIV_ADMIN);
        assert_eq!(net.net_user_get_info("missing", 1), Err(NERR_USER_NOT_FOUND));

        let groups = net.net_local_group_enum().unwrap();
        assert!(groups.iter().any(|g| g.name == "Administrators"));

        let shares = net.net_share_enum().unwrap();
        assert!(shares.iter().any(|s| s.netname == "IPC$"));
        assert!(shares.iter().any(|s| s.netname == "C$"));

        let wksta = net.net_wksta_get_info(100).unwrap();
        assert_eq!(wksta.computer_name, "VIBEOS-PC");
        let srv = net.net_server_get_info(101).unwrap();
        assert_eq!(srv.ver_major, 10);

        let buf = net.net_api_buffer_allocate(128);
        assert_eq!(net.net_api_buffer_free(buf), NERR_SUCCESS);
        assert_eq!(net.net_api_buffer_free(buf), ERROR_INVALID_PARAMETER);

        // rasapi32.dll
        net.ras_add_connection("CorpVPN", "vpn", "WAN Miniport (IKEv2)");
        let conns = net.ras_enum_connections_w().unwrap();
        assert_eq!(conns.len(), 1);
        assert_eq!(conns[0].entry_name, "CorpVPN");

        // fwpuclnt.dll
        let engine = net.fwpm_engine_open0(None, 10, true).unwrap();
        net.fwpm_filter_add0(engine, "AllowHTTPS", "FWPM_LAYER_ALE_AUTH_CONNECT_V4", true)
            .unwrap();
        assert_eq!(net.fwpm_list_filters(engine).unwrap().len(), 1);
        net.fwpm_engine_close0(engine).unwrap();
    }

    #[test]
    fn test_rsaenh_csp_hashes_random_derive_ncrypt_and_schannel() {
        let mut csp = RsaEnhCsp::new();
        let h_prov = csp
            .crypt_acquire_context_w(None, None, PROV_RSA_AES, 0)
            .unwrap();

        // Standard SHA-256("abc") test vector
        let h_sha256 = csp.crypt_create_hash(h_prov, CALG_SHA_256).unwrap();
        csp.crypt_hash_data(h_sha256, b"abc").unwrap();
        let digest256 = csp.crypt_get_hash_param(h_sha256, HP_HASHVAL).unwrap();
        assert_eq!(
            digest256,
            vec![
                0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea, 0x41, 0x41, 0x40, 0xde, 0x5d,
                0xae, 0x22, 0x23, 0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c, 0xb4, 0x10,
                0xff, 0x61, 0xf2, 0x00, 0x15, 0xad
            ]
        );

        // Standard SHA-1("abc") test vector
        let h_sha1 = csp.crypt_create_hash(h_prov, CALG_SHA1).unwrap();
        csp.crypt_hash_data(h_sha1, b"abc").unwrap();
        let digest1 = csp.crypt_get_hash_param(h_sha1, HP_HASHVAL).unwrap();
        assert_eq!(
            digest1,
            vec![
                0xa9, 0x99, 0x3e, 0x36, 0x47, 0x06, 0x81, 0x6a, 0xba, 0x3e, 0x25, 0x71, 0x78,
                0x50, 0xc2, 0x6c, 0x9c, 0xd0, 0xd8, 0x9d
            ]
        );

        // Standard MD5("abc") test vector
        let h_md5 = csp.crypt_create_hash(h_prov, CALG_MD5).unwrap();
        csp.crypt_hash_data(h_md5, b"abc").unwrap();
        let digest_md5 = csp.crypt_get_hash_param(h_md5, HP_HASHVAL).unwrap();
        assert_eq!(
            digest_md5,
            vec![
                0x90, 0x01, 0x50, 0x98, 0x3c, 0xd2, 0x4f, 0xb0, 0xd6, 0x96, 0x3f, 0x7d, 0x28,
                0xe1, 0x7f, 0x72
            ]
        );

        // CryptDeriveKey
        let h_key = csp
            .crypt_derive_key(h_prov, CALG_AES_256, h_sha256, 0)
            .unwrap();
        assert_eq!(csp.get_derived_key(h_key).unwrap().key_bytes.len(), 32);

        // CryptGenRandom produces distinct blocks
        let r1 = csp.crypt_gen_random(h_prov, 32).unwrap();
        let r2 = csp.crypt_gen_random(h_prov, 32).unwrap();
        assert_ne!(r1, r2);

        // ncrypt.dll
        let ksp = csp.ncrypt_open_storage_provider(None).unwrap();
        let pkey = csp
            .ncrypt_create_persisted_key(ksp, "RSA", Some("vibeCertKey"), 0)
            .unwrap();
        csp.ncrypt_finalize_key(pkey).unwrap();
        assert!(csp.ncrypt_get_key_info(pkey).unwrap().finalized);

        // schannel.dll TLS 1.2 + 1.3
        let cred = csp
            .acquire_credentials_handle_w(
                None,
                "Microsoft Unified Security Protocol Provider",
                SECPKG_CRED_OUTBOUND,
                SP_PROT_TLS1_2_CLIENT | SP_PROT_TLS1_3_CLIENT,
            )
            .unwrap();
        assert!(cred.tls12_enabled);
        assert!(cred.tls13_enabled);

        csp.crypt_destroy_hash(h_sha256).unwrap();
        csp.crypt_destroy_hash(h_sha1).unwrap();
        csp.crypt_destroy_hash(h_md5).unwrap();
        csp.crypt_release_context(h_prov).unwrap();
    }

    #[test]
    fn test_ntmarta_named_security_info() {
        let mut sec = NetlogonSecHost::new();
        let sd = sec
            .get_named_security_info_w(
                "C:\\Windows",
                SeObjectType::FileObject,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            )
            .unwrap();
        assert!(!sd.owner_sid.is_empty());
        assert_eq!(sd.dacl.len(), 2);
        assert!(sd.group_sid.is_empty());

        sec.set_named_security_info_w(
            "C:\\ProgramData\\vibeApp",
            SeObjectType::FileObject,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            Some("S-1-5-32-544".to_string()),
            None,
            Some(vec![AceEntry {
                sid: "S-1-5-11".to_string(),
                access_mask: 0x0012_00A9,
                allow: true,
            }]),
            None,
        )
        .unwrap();

        let custom = sec
            .get_named_security_info_w(
                "C:\\ProgramData\\vibeApp",
                SeObjectType::FileObject,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            )
            .unwrap();
        assert_eq!(custom.owner_sid, "S-1-5-32-544");
        assert_eq!(custom.dacl.len(), 1);
        assert_eq!(custom.dacl[0].sid, "S-1-5-11");
    }

    #[test]
    fn test_mspriv_privileges_and_netlogon_scesrv_samlib() {
        let mut sec = NetlogonSecHost::new();

        // mspriv.dll
        assert_eq!(
            sec.lookup_privilege_display_name("SeDebugPrivilege"),
            Some("Debug programs")
        );
        assert_eq!(
            sec.lookup_privilege_display_name("SeShutdownPrivilege"),
            Some("Shut down the system")
        );
        assert_eq!(sec.lookup_privilege_luid("SeDebugPrivilege"), Some(20));
        assert!(sec.list_privileges().len() >= 15);

        // netlogon.dll
        let dc = sec.ds_get_dc_name_w(Some("VIBEOS.LOCAL")).unwrap();
        assert_eq!(dc.dc_name, "\\\\DC01.VIBEOS.LOCAL");
        assert!(sec.net_logon_verify_secure_channel("VIBEOS").unwrap());

        // scesrv.dll
        assert_eq!(sec.sce_get_policy("MinimumPasswordLength"), Some("8"));
        let count = sec
            .sce_configure_system_template(&[
                ("MinimumPasswordLength", "12"),
                ("LockoutBadCount", "3"),
            ])
            .unwrap();
        assert_eq!(count, 2);
        assert_eq!(sec.sce_get_policy("MinimumPasswordLength"), Some("12"));

        // samlib.dll
        let h_srv = sec.sam_connect(None, 0x000F_003F).unwrap();
        let dom_sid = sec.sam_domain_sid().to_string();
        let h_dom = sec.sam_open_domain(h_srv, 0x000F_07FF, &dom_sid).unwrap();
        let h_usr = sec.sam_open_user(h_dom, 0x000F_07FF, 1001).unwrap();
        let info = sec.sam_query_information_user(h_usr).unwrap();
        assert_eq!(info.username, "vibeUser");
        assert_eq!(info.rid, 1001);
        sec.sam_close_handle(h_usr).unwrap();
        sec.sam_close_handle(h_dom).unwrap();
        sec.sam_close_handle(h_srv).unwrap();
    }

    #[test]
    fn test_suite_aggregates_all_18_dlls() {
        let suite = NetSecCoreSuite::new();
        assert_eq!(NetSecCoreSuite::covered_dlls().len(), 18);
        assert!(NetSecCoreSuite::covered_dlls().contains(&"dhcpcsvc.dll"));
        assert!(NetSecCoreSuite::covered_dlls().contains(&"dhcpcsvc6.dll"));
        assert!(NetSecCoreSuite::covered_dlls().contains(&"msasn1.dll"));
        assert!(NetSecCoreSuite::covered_dlls().contains(&"schannel.dll"));
        assert!(NetSecCoreSuite::covered_dlls().contains(&"rasapi32.dll"));
        assert!(suite.dhcp.list_leases().len() >= 2);
    }
}
