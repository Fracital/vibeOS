//! Network and authentication DLLs for vibeOS.
//!
//! Modules:
//! - [`ws2_32`]: `ws2_32.dll` Winsock 2.2 runtime (TCP/UDP loopback and virtual-net queues,
//!   `select`, `WSAPoll`, `WSAEventSelect`, `getaddrinfo`/`gethostbyname`).
//! - [`iphlpapi_netapi`]: `iphlpapi.dll` IP Helper API and `netapi32.dll` LAN Manager queries.
//! - [`secur32`]: `secur32.dll` SSPI (`NTLM`, `Negotiate`, `Schannel`, `Kerberos`), NTLM
//!   Type 1/2/3 wire codec, and `EncryptMessage`/`DecryptMessage` seal/unseal.

pub mod iphlpapi_netapi;
pub mod secur32;
pub mod ws2_32;

pub use iphlpapi_netapi::{
    FixedInfo, IfOperStatus, IpAdapterAddresses, IpAddrKind, IpHlpApi, IpPrefixAddress,
    LocalGroupInfoLevel, LocalGroupRecord, MibIpForwardRow, MibTcpRow2, MibTcpState, MibUdpRow,
    NetApi32, NetApiBufferId, ServerInfoLevel, ShareInfoLevel, ShareRecord, UserInfoLevel,
    UserRecord, WkstaInfoLevel,
};
pub use secur32::{
    AuthIdentity, ContextAttribute, ContextStepResult, CredHandle, CtxtHandle,
    NtlmAuthenticateMessage, NtlmAvPair, NtlmChallengeMessage, NtlmNegotiateMessage,
    SecPkgAttr, SecPkgContextConnectionInfo, SecPkgContextSizes, SecPkgContextStreamSizes,
    SecPkgInfo, SealedMessage, SspiEngine,
};
pub use ws2_32::{
    AddrInfo, AddrInfoHints, HostEnt, SelectResult, SockAddr, SocketHandle, SocketState,
    TcpSocketSnapshot, UdpSocketSnapshot, VirtualNetPacket, WsaData, WsaEventHandle,
    WsaNetworkEvents, WsaPollFd, WsaRuntime,
};

#[cfg(test)]
mod integration_tests {
    use super::iphlpapi_netapi::*;
    use super::secur32::*;
    use super::ws2_32::*;

    #[test]
    fn ntlm_over_winsock_loopback_and_iphlpapi_sync() {
        let mut wsa = WsaRuntime::new();
        wsa.wsa_startup(0x0202).unwrap();
        wsa.set_current_pid(4242);

        // Bind a TCP listener and a UDP socket.
        let srv = wsa.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        wsa.bind(srv, SockAddr::v4([127, 0, 0, 1], 4450)).unwrap();
        wsa.listen(srv, 4).unwrap();

        let udp = wsa.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        wsa.bind(udp, SockAddr::v4([0, 0, 0, 0], 1370)).unwrap();

        let cli = wsa.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        wsa.connect(cli, SockAddr::v4([127, 0, 0, 1], 4450)).unwrap();
        let (acc, _) = wsa.accept(srv).unwrap();

        // Sync live sockets into iphlpapi and verify GetTcpTable2 / GetUdpTable.
        let mut iph = IpHlpApi::new();
        iph.sync_from_wsa(&wsa);
        let tcp_rows = iph.get_tcp_table2(true);
        assert!(tcp_rows.iter().any(|r| r.state == MibTcpState::Listen && r.local_port == 4450));
        assert!(tcp_rows.iter().any(|r| r.state == MibTcpState::Estab && r.owning_pid == 4242));
        let udp_rows = iph.get_udp_table(true);
        assert!(udp_rows.iter().any(|r| r.local_port == 1370));

        // Look up user in netapi32, then authenticate over the loopback TCP socket with SSPI NTLM.
        let mut netapi = NetApi32::new();
        let (buf_id, user_info) = netapi.net_user_get_info(None, "vida", 0).unwrap();
        let username = match user_info {
            UserInfoLevel::Level0 { name } => name,
            _ => unreachable!(),
        };
        assert_eq!(netapi.net_api_buffer_free(buf_id), NERR_SUCCESS);

        let mut sspi = SspiEngine::new();
        let c_cred = sspi
            .acquire_credentials_handle(
                None,
                "Negotiate",
                SECPKG_CRED_OUTBOUND,
                Some(AuthIdentity {
                    user: username,
                    domain: "WORKGROUP".to_string(),
                    password: "vibeos".to_string(),
                }),
            )
            .unwrap();
        let s_cred = sspi
            .acquire_credentials_handle(None, "Negotiate", SECPKG_CRED_INBOUND, None)
            .unwrap();

        // Step 1: Client -> Server (NTLM Type 1)
        let c1 = sspi
            .initialize_security_context(c_cred, None, "cifs/VIBEOS-PC", ISC_REQ_CONFIDENTIALITY, None)
            .unwrap();
        wsa.send(cli, &c1.output_token, 0).unwrap();
        let wire_t1 = wsa.recv(acc, 4096, 0).unwrap();

        // Step 2: Server -> Client (NTLM Type 2)
        let s1 = sspi
            .accept_security_context(s_cred, None, &wire_t1, ISC_REQ_CONFIDENTIALITY)
            .unwrap();
        wsa.send(acc, &s1.output_token, 0).unwrap();
        let wire_t2 = wsa.recv(cli, 4096, 0).unwrap();

        // Step 3: Client -> Server (NTLM Type 3)
        let c2 = sspi
            .initialize_security_context(
                c_cred,
                Some(c1.context),
                "cifs/VIBEOS-PC",
                ISC_REQ_CONFIDENTIALITY,
                Some(&wire_t2),
            )
            .unwrap();
        assert_eq!(c2.status, SEC_E_OK);
        wsa.send(cli, &c2.output_token, 0).unwrap();
        let wire_t3 = wsa.recv(acc, 4096, 0).unwrap();

        let s2 = sspi
            .accept_security_context(
                s_cred,
                Some(s1.context),
                &wire_t3,
                ISC_REQ_CONFIDENTIALITY,
            )
            .unwrap();
        assert_eq!(s2.status, SEC_E_OK);

        // Exchange an SSPI-sealed message over the socket.
        let sealed = sspi
            .encrypt_message(c1.context, 0, b"SMB2 TREE_CONNECT \\\\VIBEOS-PC\\Users")
            .unwrap();
        let mut frame = Vec::new();
        frame.extend_from_slice(&(sealed.signature.len() as u16).to_le_bytes());
        frame.extend_from_slice(&sealed.signature);
        frame.extend_from_slice(&sealed.ciphertext);
        wsa.send(cli, &frame, 0).unwrap();

        let rx = wsa.recv(acc, 4096, 0).unwrap();
        let sig_len = u16::from_le_bytes([rx[0], rx[1]]) as usize;
        let rx_sealed = SealedMessage {
            signature: rx[2..2 + sig_len].to_vec(),
            ciphertext: rx[2 + sig_len..].to_vec(),
            qop: 0,
        };
        let decrypted = sspi.decrypt_message(s1.context, &rx_sealed).unwrap();
        assert_eq!(decrypted, b"SMB2 TREE_CONNECT \\\\VIBEOS-PC\\Users");
    }
}
