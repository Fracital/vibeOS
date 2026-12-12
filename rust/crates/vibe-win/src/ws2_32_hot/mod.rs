//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the hottest
//! `ws2_32.dll`, `iphlpapi.dll`, and `dnsapi.dll` networking APIs.

#![forbid(unsafe_code)]

pub mod iphlp_dns;
pub mod winsock;

pub use iphlp_dns::{
    AdapterUnicastAddress, DnsHost, DnsRecordData, DnsRecordListHandle, DnsRecordW, FixedInfo,
    IpAdapterAddresses, IpAdapterInfo, IpHlpHost, MibIpForwardRow, MibTcpRow2, MibUdpRow,
    DNS_ERROR_RCODE_NAME_ERROR, DNS_ERROR_RECORD_DOES_NOT_EXIST, DNS_FREE_FLAT,
    DNS_FREE_PARSED_MESSAGE_FIELDS, DNS_FREE_RECORD_LIST, DNS_INFO_NO_RECORDS,
    DNS_QUERY_BYPASS_CACHE, DNS_QUERY_NO_HOSTS_FILE, DNS_QUERY_NO_WIRE_QUERY, DNS_QUERY_STANDARD,
    DNS_QUERY_WIRE_ONLY, DNS_TYPE_A, DNS_TYPE_AAAA, DNS_TYPE_ANY, DNS_TYPE_CNAME, DNS_TYPE_MX,
    DNS_TYPE_PTR, DNS_TYPE_SRV, DNS_TYPE_TXT, ERROR_BUFFER_OVERFLOW, ERROR_INVALID_PARAMETER,
    ERROR_NOT_FOUND, ERROR_NOT_SUPPORTED, ERROR_NO_DATA, GAA_FLAG_INCLUDE_GATEWAYS,
    GAA_FLAG_INCLUDE_PREFIX, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER,
    GAA_FLAG_SKIP_FRIENDLY_NAME, GAA_FLAG_SKIP_MULTICAST, GAA_FLAG_SKIP_UNICAST,
    IF_OPER_STATUS_DOWN, IF_OPER_STATUS_UP, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211,
    IF_TYPE_OTHER, IF_TYPE_SOFTWARE_LOOPBACK, MIB_IPPROTO_LOCAL, MIB_IPPROTO_NETMGMT,
    MIB_IPROUTE_TYPE_DIRECT, MIB_IPROUTE_TYPE_INDIRECT, MIB_TCP_STATE_CLOSED,
    MIB_TCP_STATE_CLOSE_WAIT, MIB_TCP_STATE_CLOSING, MIB_TCP_STATE_DELETE_TCB,
    MIB_TCP_STATE_ESTAB, MIB_TCP_STATE_FIN_WAIT1, MIB_TCP_STATE_FIN_WAIT2,
    MIB_TCP_STATE_LAST_ACK, MIB_TCP_STATE_LISTEN, MIB_TCP_STATE_SYN_RCVD,
    MIB_TCP_STATE_SYN_SENT, MIB_TCP_STATE_TIME_WAIT, NO_ERROR,
};
pub use winsock::{
    format_ipv4, format_ipv6, htonl, htons, inet_ntop, inet_pton, make_word, ntohl, ntohs,
    parse_ipv4, parse_ipv6, AddrInfo, AddrInfoHints, AsyncSelectMessage, AsyncSelectReg,
    EventSelectReg, FdSet, IpAddrBytes, SockAddr, SockOptVal, SocketHandle, TcpSocketSnapshot,
    TimeVal, UdpSocketSnapshot, WinsockHost, WsaData, WsaPollFd, AF_INET, AF_INET6, AF_UNSPEC,
    AI_CANONNAME, AI_NUMERICHOST, AI_NUMERICSERV, AI_PASSIVE, FD_ACCEPT, FD_CLOSE, FD_CONNECT,
    FD_OOB, FD_READ, FD_WRITE, FIONBIO, FIONREAD, INVALID_SOCKET, IPPROTO_ICMP, IPPROTO_IP,
    IPPROTO_IPV6, IPPROTO_TCP, IPPROTO_UDP, IPV6_V6ONLY, MSG_DONTROUTE, MSG_OOB, MSG_PEEK,
    MSG_WAITALL, NI_DGRAM, NI_NAMEREQD, NI_NOFQDN, NI_NUMERICHOST, NI_NUMERICSERV, POLLERR,
    POLLHUP, POLLIN, POLLNVAL, POLLOUT, POLLPRI, POLLRDBAND, POLLRDNORM, POLLWRBAND, POLLWRNORM,
    SD_BOTH, SD_RECEIVE, SD_SEND, SIOCATMARK, SOCKET_ERROR, SOCK_DGRAM, SOCK_RAW, SOCK_STREAM,
    SOL_SOCKET, SOMAXCONN, SO_ACCEPTCONN, SO_BROADCAST, SO_ERROR, SO_KEEPALIVE, SO_LINGER,
    SO_RCVBUF, SO_RCVTIMEO, SO_REUSEADDR, SO_SNDBUF, SO_SNDTIMEO, SO_TYPE, TCP_NODELAY,
    WSAEACCES, WSAEADDRINUSE, WSAEADDRNOTAVAIL, WSAEAFNOSUPPORT, WSAEALREADY, WSAECONNABORTED,
    WSAECONNREFUSED, WSAECONNRESET, WSAEDESTADDRREQ, WSAEFAULT, WSAEHOSTUNREACH, WSAEINPROGRESS,
    WSAEINTR, WSAEINVAL, WSAEISCONN, WSAEMFILE, WSAEMSGSIZE, WSAENETDOWN, WSAENETUNREACH,
    WSAENOBUFS, WSAENOPROTOOPT, WSAENOTCONN, WSAENOTSOCK, WSAEOPNOTSUPP, WSAEPROTONOSUPPORT,
    WSAEPROTOTYPE, WSAESHUTDOWN, WSAESOCKTNOSUPPORT, WSAETIMEDOUT, WSAEWOULDBLOCK,
    WSAHOST_NOT_FOUND, WSANOTINITIALISED, WSANO_DATA, WSANO_RECOVERY, WSASYSNOTREADY,
    WSATRY_AGAIN, WSAVERNOTSUPPORTED, WSA_NO_ERROR,
};

/// Unified `ws2_32.dll` + `iphlpapi.dll` + `dnsapi.dll` hot networking stack.
#[derive(Debug, Clone)]
pub struct Ws2HotStack {
    pub winsock: WinsockHost,
    pub iphlp: IpHlpHost,
    pub dns: DnsHost,
}

impl Default for Ws2HotStack {
    fn default() -> Self {
        Self::new()
    }
}

impl Ws2HotStack {
    pub fn new() -> Self {
        Self {
            winsock: WinsockHost::new(),
            iphlp: IpHlpHost::new(),
            dns: DnsHost::new(),
        }
    }

    /// `GetTcpTable2` reflecting live sockets in `self.winsock`.
    pub fn get_tcp_table2(&self) -> Result<Vec<MibTcpRow2>, u32> {
        self.iphlp.get_tcp_table2(&self.winsock)
    }

    /// `GetUdpTable` reflecting live sockets in `self.winsock`.
    pub fn get_udp_table(&self) -> Result<Vec<MibUdpRow>, u32> {
        self.iphlp.get_udp_table(&self.winsock)
    }

    /// Resolve a hostname through `self.dns` (hosts + TTL cache + upstream) and
    /// return `getaddrinfo`-compatible `AddrInfo` entries.
    pub fn getaddrinfo_with_dns(
        &mut self,
        node: Option<&str>,
        service: Option<&str>,
        hints: Option<&AddrInfoHints>,
    ) -> Result<Vec<AddrInfo>, i32> {
        if let Some(host) = node
            && !host.is_empty()
            && parse_ipv4(host).is_none()
            && parse_ipv6(host).is_none()
        {
            let h = hints.copied().unwrap_or_default();
            if (h.flags & AI_NUMERICHOST) == 0 {
                let mut resolved = Vec::new();
                if (h.family == AF_UNSPEC || h.family == AF_INET)
                    && let Ok((handle, recs)) =
                        self.dns.dns_query_w(host, DNS_TYPE_A, DNS_QUERY_STANDARD)
                {
                    for rec in recs {
                        if let DnsRecordData::A(v4) = rec.data {
                            resolved.push(IpAddrBytes::V4(v4));
                        }
                    }
                    self.dns.dns_record_list_free(handle, DNS_FREE_RECORD_LIST);
                }
                if (h.family == AF_UNSPEC || h.family == AF_INET6)
                    && let Ok((handle, recs)) =
                        self.dns.dns_query_w(host, DNS_TYPE_AAAA, DNS_QUERY_STANDARD)
                {
                    for rec in recs {
                        if let DnsRecordData::Aaaa(v6) = rec.data {
                            resolved.push(IpAddrBytes::V6(v6));
                        }
                    }
                    self.dns.dns_record_list_free(handle, DNS_FREE_RECORD_LIST);
                }
                if !resolved.is_empty() {
                    self.winsock.register_host(host, resolved);
                }
            }
        }
        self.winsock.getaddrinfo(node, service, hints)
    }

    /// Advance the deterministic DNS TTL clock by `secs` seconds.
    pub fn advance_time(&mut self, secs: u64) {
        self.dns.advance_time(secs);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tcp_loopback_full_lifecycle() {
        let mut ws = WinsockHost::new();

        // Calling socket before WSAStartup fails with WSANOTINITIALISED.
        assert_eq!(ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP), Err(WSANOTINITIALISED));
        assert_eq!(ws.wsa_get_last_error(), WSANOTINITIALISED);

        // Negotiate Winsock 1.1 and 2.2 (refcounted).
        let d1 = ws.wsa_startup(make_word(1, 1)).expect("WSAStartup 1.1");
        assert_eq!(d1.w_version, make_word(1, 1));
        assert_eq!(d1.w_high_version, make_word(2, 2));

        let d2 = ws.wsa_startup(make_word(2, 2)).expect("WSAStartup 2.2");
        assert_eq!(d2.w_version, make_word(2, 2));

        let listener = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        let bind_addr = SockAddr::v4([127, 0, 0, 1], 8080);
        ws.bind(listener, bind_addr).unwrap();
        assert_eq!(ws.getsockname(listener).unwrap(), bind_addr);
        ws.listen(listener, SOMAXCONN).unwrap();

        let client = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        ws.connect(client, bind_addr).unwrap();

        let (server, peer_addr) = ws.accept(listener).unwrap();
        assert_eq!(peer_addr, ws.getsockname(client).unwrap());
        assert_eq!(ws.getpeername(client).unwrap(), bind_addr);
        assert_eq!(ws.getpeername(server).unwrap(), peer_addr);

        // Bidirectional send/recv + MSG_PEEK
        assert_eq!(ws.send(client, b"GET / HTTP/1.1\r\n", 0).unwrap(), 16);
        assert_eq!(ws.recv(server, 4, MSG_PEEK).unwrap(), b"GET ");
        assert_eq!(ws.recv(server, 64, 0).unwrap(), b"GET / HTTP/1.1\r\n");

        assert_eq!(ws.send(server, b"HTTP/1.1 200 OK\r\n", 0).unwrap(), 17);
        assert_eq!(ws.recv(client, 64, 0).unwrap(), b"HTTP/1.1 200 OK\r\n");

        // Graceful shutdown -> peer sees EOF (0 bytes).
        ws.shutdown(client, SD_SEND).unwrap();
        assert_eq!(ws.send(client, b"after", 0), Err(WSAESHUTDOWN));
        assert_eq!(ws.recv(server, 16, 0).unwrap(), b"");

        ws.closesocket(server).unwrap();
        ws.closesocket(client).unwrap();
        ws.closesocket(listener).unwrap();

        ws.wsa_cleanup().unwrap();
        ws.wsa_cleanup().unwrap();
        assert_eq!(ws.wsa_cleanup(), Err(WSANOTINITIALISED));
    }

    #[test]
    fn nonblocking_wouldblock_poll_select_and_async_events() {
        let mut ws = WinsockHost::new();
        ws.wsa_startup(make_word(2, 2)).unwrap();

        let listener = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        ws.bind(listener, SockAddr::v4([127, 0, 0, 1], 0)).unwrap();
        let listen_addr = ws.getsockname(listener).unwrap();
        assert!(listen_addr.port() >= 49152);
        ws.listen(listener, 8).unwrap();

        // Enable non-blocking via ioctlsocket(FIONBIO)
        ws.ioctlsocket(listener, FIONBIO, 1).unwrap();
        assert_eq!(ws.accept(listener), Err(WSAEWOULDBLOCK));
        assert_eq!(ws.wsa_get_last_error(), WSAEWOULDBLOCK);

        // Register WSAAsyncSelect on listener for FD_ACCEPT
        ws.wsa_async_select(listener, 0xCAFE, 0x0401, FD_ACCEPT).unwrap();

        let client = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        ws.wsa_event_select(client, 0xBEEF, FD_CONNECT | FD_READ | FD_CLOSE)
            .unwrap();
        ws.connect(client, listen_addr).unwrap();

        let msgs = ws.drain_async_messages();
        assert_eq!(msgs.len(), 1);
        assert_eq!(msgs[0].hwnd, 0xCAFE);
        assert_eq!(msgs[0].event, FD_ACCEPT);

        let client_events = ws.wsa_enum_network_events(client).unwrap();
        assert_ne!(client_events & FD_CONNECT, 0);

        // WSAPoll sees listener readable (pending accept)
        let mut pfds = [WsaPollFd {
            fd: listener,
            events: POLLIN,
            revents: 0,
        }];
        assert_eq!(ws.wsa_poll(&mut pfds, 0).unwrap(), 1);
        assert_ne!(pfds[0].revents & POLLRDNORM, 0);

        let (server, _) = ws.accept(listener).unwrap();
        ws.ioctlsocket(server, FIONBIO, 1).unwrap();
        assert_eq!(ws.recv(server, 32, 0), Err(WSAEWOULDBLOCK));

        ws.send(client, b"ping!", 0).unwrap();
        assert_eq!(ws.ioctlsocket(server, FIONREAD, 0).unwrap(), 5);

        // select sees server readable and client writable
        let mut rfds = FdSet::new();
        rfds.set(server);
        let mut wfds = FdSet::new();
        wfds.set(client);
        assert_eq!(
            ws.select(Some(&mut rfds), Some(&mut wfds), None, Some(TimeVal::default()))
                .unwrap(),
            2
        );
        assert!(rfds.is_set(server));
        assert!(wfds.is_set(client));

        // Close client -> WSAPoll on server reports POLLHUP
        ws.closesocket(client).unwrap();
        let mut spfd = [WsaPollFd {
            fd: server,
            events: POLLIN | POLLOUT,
            revents: 0,
        }];
        ws.wsa_poll(&mut spfd, 0).unwrap();
        assert_ne!(spfd[0].revents & POLLHUP, 0);
        assert_ne!(spfd[0].revents & POLLRDNORM, 0);
    }

    #[test]
    fn udp_sendto_recvfrom_ipv4_ipv6_and_reuseaddr() {
        let mut ws = WinsockHost::new();
        ws.wsa_startup(make_word(2, 2)).unwrap();

        // IPv4 UDP
        let s1 = ws.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        let addr1 = SockAddr::v4([127, 0, 0, 1], 9999);
        ws.bind(s1, addr1).unwrap();

        // Duplicate bind fails with WSAEADDRINUSE unless SO_REUSEADDR is set on both
        let s_dup = ws.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        assert_eq!(ws.bind(s_dup, addr1), Err(WSAEADDRINUSE));
        ws.setsockopt(s1, SOL_SOCKET, SO_REUSEADDR, SockOptVal::Bool(true))
            .unwrap();
        ws.setsockopt(s_dup, SOL_SOCKET, SO_REUSEADDR, SockOptVal::Bool(true))
            .unwrap();
        ws.bind(s_dup, addr1).unwrap();
        ws.closesocket(s_dup).unwrap();

        let s2 = ws.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        assert_eq!(ws.sendto(s2, b"hello udp", 0, addr1).unwrap(), 9);
        let (msg, from) = ws.recvfrom(s1, 64, 0).unwrap();
        assert_eq!(msg, b"hello udp");
        assert_eq!(from, ws.getsockname(s2).unwrap());

        // IPv6 UDP loopback
        let v6_srv = ws.socket(AF_INET6, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        let v6_addr = SockAddr::v6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 10053);
        ws.bind(v6_srv, v6_addr).unwrap();
        let v6_cli = ws.socket(AF_INET6, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        ws.connect(v6_cli, v6_addr).unwrap();
        ws.send(v6_cli, b"v6-dgram", 0).unwrap();
        let (v6_msg, _) = ws.recvfrom(v6_srv, 64, 0).unwrap();
        assert_eq!(v6_msg, b"v6-dgram");
    }

    #[test]
    fn sockopts_and_error_semantics() {
        let mut ws = WinsockHost::new();
        ws.wsa_startup(make_word(2, 2)).unwrap();

        let s = ws.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        ws.setsockopt(s, IPPROTO_TCP, TCP_NODELAY, SockOptVal::Bool(true))
            .unwrap();
        ws.setsockopt(s, SOL_SOCKET, SO_KEEPALIVE, SockOptVal::Bool(true))
            .unwrap();
        ws.setsockopt(s, SOL_SOCKET, SO_RCVBUF, SockOptVal::U32(131072))
            .unwrap();
        ws.setsockopt(s, SOL_SOCKET, SO_SNDBUF, SockOptVal::U32(131072))
            .unwrap();

        assert_eq!(
            ws.getsockopt(s, IPPROTO_TCP, TCP_NODELAY).unwrap(),
            SockOptVal::Bool(true)
        );
        assert_eq!(
            ws.getsockopt(s, SOL_SOCKET, SO_KEEPALIVE).unwrap(),
            SockOptVal::Bool(true)
        );
        assert_eq!(
            ws.getsockopt(s, SOL_SOCKET, SO_RCVBUF).unwrap(),
            SockOptVal::U32(131072)
        );
        assert_eq!(
            ws.getsockopt(s, SOL_SOCKET, SO_SNDBUF).unwrap(),
            SockOptVal::U32(131072)
        );
        assert_eq!(
            ws.getsockopt(s, SOL_SOCKET, SO_TYPE).unwrap(),
            SockOptVal::Int(SOCK_STREAM)
        );

        // Unconnected send/recv -> WSAENOTCONN
        assert_eq!(ws.send(s, b"x", 0), Err(WSAENOTCONN));
        assert_eq!(ws.recv(s, 8, 0), Err(WSAENOTCONN));

        // Connect to non-listening port -> WSAECONNREFUSED
        assert_eq!(
            ws.connect(s, SockAddr::v4([127, 0, 0, 1], 12345)),
            Err(WSAECONNREFUSED)
        );
        assert_eq!(ws.wsa_get_last_error(), WSAECONNREFUSED);

        // Invalid shutdown mode -> WSAEINVAL
        assert_eq!(ws.shutdown(s, 99), Err(WSAEINVAL));
    }

    #[test]
    fn getaddrinfo_getnameinfo_byte_order_and_inet_pton_ntop() {
        assert_eq!(ntohs(htons(0x1234)), 0x1234);
        assert_eq!(htons(0x0050), 0x0050u16.to_be());
        assert_eq!(ntohl(htonl(0x1234_5678)), 0x1234_5678);

        let v4 = inet_pton(AF_INET, "192.168.1.42").unwrap();
        assert_eq!(v4, IpAddrBytes::V4([192, 168, 1, 42]));
        assert_eq!(inet_ntop(AF_INET, &v4).unwrap(), "192.168.1.42");
        assert_eq!(inet_pton(AF_INET, "999.0.0.1"), Err(WSAEINVAL));

        let v6 = inet_pton(AF_INET6, "2001:0db8:0000:0000::1").unwrap();
        assert_eq!(inet_ntop(AF_INET6, &v6).unwrap(), "2001:db8::1");
        let v6_mapped = inet_pton(AF_INET6, "::ffff:10.0.2.15").unwrap();
        assert_eq!(inet_ntop(AF_INET6, &v6_mapped).unwrap(), "::ffff:10.0.2.15");

        let mut ws = WinsockHost::new();
        let hints = AddrInfoHints {
            flags: AI_CANONNAME,
            family: AF_UNSPEC,
            socktype: SOCK_STREAM,
            protocol: IPPROTO_TCP,
        };
        let list = ws
            .getaddrinfo(Some("localhost"), Some("https"), Some(&hints))
            .unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].addr, SockAddr::v4([127, 0, 0, 1], 443));
        assert_eq!(list[0].canonname.as_deref(), Some("localhost"));
        assert_eq!(
            list[1].addr,
            SockAddr::v6([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 443)
        );

        let (host, svc) = ws.getnameinfo(&list[0].addr, 0).unwrap();
        assert_eq!(host, "localhost");
        assert_eq!(svc, "https");

        let (num_host, num_svc) = ws
            .getnameinfo(&list[0].addr, NI_NUMERICHOST | NI_NUMERICSERV)
            .unwrap();
        assert_eq!(num_host, "127.0.0.1");
        assert_eq!(num_svc, "443");

        ws.freeaddrinfo(list);
    }

    #[test]
    fn iphlpapi_adapters_routes_notify_and_live_tcp_udp_tables() {
        let mut stack = Ws2HotStack::new();
        stack.winsock.wsa_startup(make_word(2, 2)).unwrap();
        stack.winsock.set_current_pid(4242);

        let adapters = stack
            .iphlp
            .get_adapters_addresses(AF_INET, GAA_FLAG_INCLUDE_GATEWAYS)
            .unwrap();
        assert_eq!(adapters.len(), 2);
        assert_eq!(adapters[1].friendly_name, "Ethernet");
        assert_eq!(adapters[1].gateways, vec![IpAddrBytes::V4([10, 0, 2, 2])]);

        let info = stack.iphlp.get_adapters_info().unwrap();
        assert_eq!(info.len(), 1);
        assert_eq!(info[0].ip_address, "10.0.2.15");
        assert_eq!(info[0].ip_mask, "255.255.255.0");
        assert_eq!(info[0].gateway, "10.0.2.2");

        let params = stack.iphlp.get_network_params().unwrap();
        assert_eq!(params.host_name, "vibeos");
        assert_eq!(params.dns_servers[0], [10, 0, 2, 3]);

        // Longest-prefix route lookup
        let r_ext = stack.iphlp.get_best_route([1, 1, 1, 1], [0; 4]).unwrap();
        assert_eq!(r_ext.next_hop, [10, 0, 2, 2]);
        let r_lan = stack.iphlp.get_best_route([10, 0, 2, 99], [0; 4]).unwrap();
        assert_eq!(r_lan.next_hop, [10, 0, 2, 15]);
        let r_lo = stack.iphlp.get_best_route([127, 0, 0, 5], [0; 4]).unwrap();
        assert_eq!(r_lo.if_index, 1);
        assert!(stack.iphlp.get_ip_forward_table().unwrap().len() >= 3);

        // NotifyAddrChange
        let watch = stack.iphlp.notify_addr_change(Some(0x777)).unwrap();
        assert!(!stack.iphlp.poll_addr_change(watch).unwrap());
        stack.iphlp.trigger_addr_change();
        assert!(stack.iphlp.poll_addr_change(watch).unwrap());
        assert!(!stack.iphlp.poll_addr_change(watch).unwrap());

        // Live GetTcpTable2 + GetUdpTable reflecting WinsockHost sockets
        let srv = stack.winsock.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        stack.winsock.bind(srv, SockAddr::v4([127, 0, 0, 1], 7070)).unwrap();
        stack.winsock.listen(srv, 4).unwrap();
        let cli = stack.winsock.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        stack.winsock.connect(cli, SockAddr::v4([127, 0, 0, 1], 7070)).unwrap();

        let tcp_rows = stack.get_tcp_table2().unwrap();
        assert_eq!(tcp_rows.len(), 3); // listener + client + server peer
        assert!(tcp_rows.iter().any(|r| r.state == MIB_TCP_STATE_LISTEN && r.local_port == 7070));
        assert!(tcp_rows.iter().any(|r| r.state == MIB_TCP_STATE_ESTAB && r.owning_pid == 4242));

        let udp = stack.winsock.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP).unwrap();
        stack.winsock.bind(udp, SockAddr::v4([0, 0, 0, 0], 5353)).unwrap();
        let udp_rows = stack.get_udp_table().unwrap();
        assert_eq!(udp_rows.len(), 1);
        assert_eq!(udp_rows[0].local_port, 5353);
    }

    #[test]
    fn dnsapi_query_types_hosts_and_ttl_cache() {
        let mut dns = DnsHost::new();
        dns.load_hosts_text("10.0.2.50 internal.vibe\n");

        // Built-in localhost + /etc/hosts resolution
        let (h_lo, recs_lo) = dns.dns_query_w("localhost", DNS_TYPE_A, DNS_QUERY_STANDARD).unwrap();
        assert_eq!(recs_lo[0].data, DnsRecordData::A([127, 0, 0, 1]));
        assert!(dns.dns_record_list_free(h_lo, DNS_FREE_RECORD_LIST));

        let (h_v6, recs_v6) = dns.dns_query_w("LOCALHOST.", DNS_TYPE_AAAA, DNS_QUERY_STANDARD).unwrap();
        assert_eq!(
            recs_v6[0].data,
            DnsRecordData::Aaaa([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1])
        );
        assert!(dns.dns_record_list_free(h_v6, DNS_FREE_RECORD_LIST));

        let (h_int, recs_int) = dns
            .dns_query_w("internal.vibe", DNS_TYPE_A, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(recs_int[0].data, DnsRecordData::A([10, 0, 2, 50]));
        assert!(dns.dns_record_list_free(h_int, DNS_FREE_RECORD_LIST));
        assert_eq!(dns.upstream_query_count(), 0);

        // Register upstream A, CNAME, TXT, SRV records with 60s TTL
        dns.register_upstream_records(
            "api.example.com",
            DNS_TYPE_A,
            vec![DnsRecordW {
                name: "api.example.com".to_string(),
                rtype: DNS_TYPE_A,
                ttl: 60,
                data: DnsRecordData::A([93, 184, 216, 34]),
            }],
        );
        dns.register_upstream_records(
            "www.example.com",
            DNS_TYPE_CNAME,
            vec![DnsRecordW {
                name: "www.example.com".to_string(),
                rtype: DNS_TYPE_CNAME,
                ttl: 300,
                data: DnsRecordData::Cname("api.example.com".to_string()),
            }],
        );
        dns.register_upstream_records(
            "example.com",
            DNS_TYPE_TXT,
            vec![DnsRecordW {
                name: "example.com".to_string(),
                rtype: DNS_TYPE_TXT,
                ttl: 120,
                data: DnsRecordData::Txt(vec!["v=spf1 -all".to_string()]),
            }],
        );
        dns.register_upstream_records(
            "_https._tcp.example.com",
            DNS_TYPE_SRV,
            vec![DnsRecordW {
                name: "_https._tcp.example.com".to_string(),
                rtype: DNS_TYPE_SRV,
                ttl: 120,
                data: DnsRecordData::Srv {
                    target: "api.example.com".to_string(),
                    priority: 10,
                    weight: 5,
                    port: 443,
                },
            }],
        );

        // First query hits upstream, caches for 60s.
        let (h1, r1) = dns
            .dns_query_w("api.example.com", DNS_TYPE_A, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(r1[0].ttl, 60);
        assert_eq!(dns.upstream_query_count(), 1);
        assert_eq!(dns.cache_hit_count(), 0);
        assert!(dns.dns_record_list_free(h1, DNS_FREE_RECORD_LIST));

        // Advance 25s -> O(1) cache hit with remaining TTL = 35s.
        dns.advance_time(25);
        let (h2, r2) = dns
            .dns_query_w("api.example.com", DNS_TYPE_A, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(r2[0].ttl, 35);
        assert_eq!(dns.upstream_query_count(), 1);
        assert_eq!(dns.cache_hit_count(), 1);
        assert!(dns.dns_record_list_free(h2, DNS_FREE_RECORD_LIST));

        // DNS_QUERY_BYPASS_CACHE forces upstream hit.
        let (h3, r3) = dns
            .dns_query_w("api.example.com", DNS_TYPE_A, DNS_QUERY_BYPASS_CACHE)
            .unwrap();
        assert_eq!(r3[0].ttl, 60);
        assert_eq!(dns.upstream_query_count(), 2);
        assert!(dns.dns_record_list_free(h3, DNS_FREE_RECORD_LIST));

        // Advance 61s -> TTL expires, re-queries upstream.
        dns.advance_time(61);
        let (h4, _) = dns
            .dns_query_w("api.example.com", DNS_TYPE_A, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(dns.upstream_query_count(), 3);
        assert!(dns.dns_record_list_free(h4, DNS_FREE_RECORD_LIST));

        // DnsFlushResolverCache clears cache -> next query hits upstream.
        assert!(dns.dns_flush_resolver_cache());
        let (h5, _) = dns
            .dns_query_w("api.example.com", DNS_TYPE_A, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(dns.upstream_query_count(), 4);
        assert!(dns.dns_record_list_free(h5, DNS_FREE_RECORD_LIST));

        // CNAME, TXT, SRV queries
        let (hc, rc) = dns
            .dns_query_w("www.example.com", DNS_TYPE_CNAME, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(rc[0].data, DnsRecordData::Cname("api.example.com".to_string()));
        assert!(dns.dns_record_list_free(hc, DNS_FREE_RECORD_LIST));

        let (ht, rt) = dns
            .dns_query_w("example.com", DNS_TYPE_TXT, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(rt[0].data, DnsRecordData::Txt(vec!["v=spf1 -all".to_string()]));
        assert!(dns.dns_record_list_free(ht, DNS_FREE_RECORD_LIST));

        let (hs, rs) = dns
            .dns_query_w("_https._tcp.example.com", DNS_TYPE_SRV, DNS_QUERY_STANDARD)
            .unwrap();
        assert_eq!(
            rs[0].data,
            DnsRecordData::Srv {
                target: "api.example.com".to_string(),
                priority: 10,
                weight: 5,
                port: 443,
            }
        );
        assert!(dns.dns_record_list_free(hs, DNS_FREE_RECORD_LIST));
        assert_eq!(dns.live_record_lists(), 0);
    }

    #[test]
    fn stack_dns_to_getaddrinfo_to_tcp_connect_integration() {
        let mut stack = Ws2HotStack::new();
        stack.winsock.wsa_startup(make_word(2, 2)).unwrap();
        stack.dns.register_upstream_records(
            "svc.local",
            DNS_TYPE_A,
            vec![DnsRecordW {
                name: "svc.local".to_string(),
                rtype: DNS_TYPE_A,
                ttl: 30,
                data: DnsRecordData::A([127, 0, 0, 1]),
            }],
        );

        let srv = stack.winsock.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        stack.winsock.bind(srv, SockAddr::v4([127, 0, 0, 1], 8081)).unwrap();
        stack.winsock.listen(srv, 4).unwrap();

        let hints = AddrInfoHints {
            flags: 0,
            family: AF_INET,
            socktype: SOCK_STREAM,
            protocol: IPPROTO_TCP,
        };
        let addrs = stack
            .getaddrinfo_with_dns(Some("svc.local"), Some("8081"), Some(&hints))
            .unwrap();
        assert_eq!(addrs.len(), 1);
        assert_eq!(addrs[0].addr, SockAddr::v4([127, 0, 0, 1], 8081));

        let cli = stack.winsock.socket(AF_INET, SOCK_STREAM, IPPROTO_TCP).unwrap();
        stack.winsock.connect(cli, addrs[0].addr).unwrap();
        let (acc, _) = stack.winsock.accept(srv).unwrap();
        stack.winsock.send(cli, b"ok", 0).unwrap();
        assert_eq!(stack.winsock.recv(acc, 8, 0).unwrap(), b"ok");
    }
}
