//! Guest frames in: ARP, IPv4 dispatch, ICMP echo, UDP with the DHCP server and DNS
//! (synthetic answers, the TTL cache, upstream over a Wisp UDP stream).

use std::rc::Rc;

use super::*;

/// parseDnsQuestion: (name, qtype, qclass, end offset) of a single uncompressed question.
fn parse_dns_question(buf: &[u8], off: usize, len: usize) -> Option<(String, u16, u16, usize)> {
	if len < 12 {
		return None;
	}
	if be16(buf, off + 4) != 1 {
		return None;
	}
	let mut p = off + 12;
	let end = off + len;
	let mut labels: Vec<String> = Vec::new();
	let mut safety = 0;
	while p < end && safety < 64 {
		safety += 1;
		let l = buf[p] as usize;
		p += 1;
		if l == 0 {
			break;
		}
		if l & 0xC0 != 0 {
			return None;
		}
		if p + l > end {
			return None;
		}
		labels.push(buf[p..p + l].iter().map(|&b| text::latin1_lower(b)).collect());
		p += l;
	}
	if p + 4 > end {
		return None;
	}
	Some((labels.join("."), be16(buf, p), be16(buf, p + 2), p + 4))
}

fn skip_dns_name(buf: &[u8], mut p: usize, end: usize) -> Option<usize> {
	let mut safety = 0;
	while p < end && safety < 128 {
		safety += 1;
		let b = buf[p];
		if b == 0 {
			return Some(p + 1);
		}
		if b & 0xC0 == 0xC0 {
			return if p + 2 <= end { Some(p + 2) } else { None };
		}
		p += 1 + b as usize;
	}
	None
}

/// extractDnsMinTtl: the smallest answer TTL clamped to 1..300 s, 0 when nothing to cache.
fn extract_dns_min_ttl(buf: &[u8]) -> u32 {
	let len = buf.len();
	if len < 12 {
		return 0;
	}
	if be16(buf, 2) & 0x0F != 0 {
		return 0;
	}
	let qd = be16(buf, 4);
	let an = be16(buf, 6);
	if an == 0 {
		return 0;
	}
	let end = len;
	let mut p = 12;
	for _ in 0..qd {
		match skip_dns_name(buf, p, end) {
			Some(n) if n + 4 <= end => p = n + 4,
			_ => return 0,
		}
	}
	let mut min = MAX_DNS_TTL_SEC;
	let mut found = false;
	for _ in 0..an {
		let Some(n) = skip_dns_name(buf, p, end) else { break };
		if n + 10 > end {
			break;
		}
		let ttl = be32(buf, n + 4);
		let rdlen = be16(buf, n + 8) as usize;
		p = n + 10 + rdlen;
		if p > end {
			break;
		}
		if ttl > 0 && ttl < min {
			min = ttl;
		}
		found = true;
	}
	if found { min.clamp(1, MAX_DNS_TTL_SEC) } else { 0 }
}

impl WispNetworkStack {
	/// An Ethernet frame the guest transmitted (Ne2000Nic.onTxFrame).
	pub fn handle_guest_frame(&mut self, nic: &mut dyn GuestNic, frame: &[u8], now: f64) {
		self.begin(now);
		// the TS unhooks onTxFrame on close, so frames stop reaching the stack
		if !self.closed {
			self.guest_frame(nic, frame);
		}
		self.finish();
	}

	/// The guest freed RX ring space (Ne2000Nic.onRxRingFreed): resume blocked TCP sends.
	pub fn drain_all_tcp_rx(&mut self, nic: &mut dyn GuestNic, now: f64) {
		self.begin(now);
		if !self.closed {
			for h in self.tcp_by_key.values() {
				let c = self.tcp_ref(h);
				if c.snd_sent < c.snd_buf_bytes || (c.fin_queued && !c.fin_sent) {
					self.pump_tcp(nic, h);
				}
			}
		}
		self.finish();
	}

	fn guest_frame(&mut self, nic: &mut dyn GuestNic, frame: &[u8]) {
		if frame.len() < ETH_HDR_LEN {
			return;
		}
		self.st.frames_from_guest += 1;
		self.st.bytes_from_guest += frame.len() as u64;
		self.guest_mac.copy_from_slice(&frame[6..12]);
		match be16(frame, 12) {
			ETH_TYPE_ARP => self.handle_arp(nic, frame),
			ETH_TYPE_IPV4 => self.handle_ipv4(nic, frame),
			_ => {}
		}
	}

	fn handle_arp(&mut self, nic: &mut dyn GuestNic, frame: &[u8]) {
		if frame.len() < ETH_HDR_LEN + 28 {
			return;
		}
		let o = ETH_HDR_LEN;
		if be16(frame, o) != 1 || be16(frame, o + 2) != ETH_TYPE_IPV4 || frame[o + 4] != 6 || frame[o + 5] != 4 || be16(frame, o + 6) != 1 {
			return;
		}
		let target = be32(frame, o + 24);
		if target != GATEWAY_IP && target != DNS_IP {
			return;
		}
		let t = &mut self.tx;
		t[0..6].copy_from_slice(&frame[6..12]);
		t[6..12].copy_from_slice(&GATEWAY_MAC);
		t[12] = 0x08;
		t[13] = 0x06;
		t[14..22].copy_from_slice(&[0x00, 0x01, 0x08, 0x00, 6, 4, 0x00, 0x02]);
		t[22..28].copy_from_slice(&GATEWAY_MAC);
		t[28..32].copy_from_slice(&target.to_be_bytes());
		t[32..38].copy_from_slice(&frame[o + 8..o + 14]);
		t[38..42].copy_from_slice(&frame[o + 14..o + 18]);
		self.to_guest(nic, 42, false);
	}

	fn handle_ipv4(&mut self, nic: &mut dyn GuestNic, frame: &[u8]) {
		if frame.len() < ETH_HDR_LEN + IP_HDR_LEN {
			return;
		}
		let ip = ETH_HDR_LEN;
		if frame[ip] >> 4 != 4 {
			return;
		}
		let ihl = (frame[ip] & 0x0F) as usize * 4;
		if ihl < IP_HDR_LEN || frame.len() < ip + ihl {
			return;
		}
		let total = be16(frame, ip + 2) as usize;
		if total < ihl || ip + total > frame.len() {
			return;
		}
		let proto = frame[ip + 9];
		let src = be32(frame, ip + 12);
		let dst = be32(frame, ip + 16);
		let l4 = ip + ihl;
		let l4_len = total - ihl;
		match proto {
			IP_PROTO_ICMP => self.handle_icmp(nic, frame, src, dst, l4, l4_len),
			IP_PROTO_UDP => self.handle_udp(nic, frame, src, dst, l4, l4_len),
			IP_PROTO_TCP => self.handle_tcp(nic, frame, src, dst, l4, l4_len),
			_ => {}
		}
	}

	pub(super) fn write_eth_ip_header(&mut self, dst_mac: [u8; 6], src: u32, dst: u32, proto: u8, l4_len: usize) {
		let id = (self.next_ip_id & 0xFFFF) as u16;
		self.next_ip_id += 1;
		let t = &mut self.tx;
		t[0..6].copy_from_slice(&dst_mac);
		t[6..12].copy_from_slice(&GATEWAY_MAC);
		t[12] = 0x08;
		t[13] = 0x00;
		let ip = ETH_HDR_LEN;
		t[ip] = 0x45;
		t[ip + 1] = 0;
		t[ip + 2..ip + 4].copy_from_slice(&((IP_HDR_LEN + l4_len) as u16).to_be_bytes());
		t[ip + 4..ip + 6].copy_from_slice(&id.to_be_bytes());
		t[ip + 6..ip + 8].copy_from_slice(&0x4000u16.to_be_bytes());
		t[ip + 8] = 64;
		t[ip + 9] = proto;
		t[ip + 10] = 0;
		t[ip + 11] = 0;
		t[ip + 12..ip + 16].copy_from_slice(&src.to_be_bytes());
		t[ip + 16..ip + 20].copy_from_slice(&dst.to_be_bytes());
		let sum = ipv4_checksum(t, ip, IP_HDR_LEN);
		t[ip + 10..ip + 12].copy_from_slice(&sum.to_be_bytes());
	}

	fn put16(&mut self, o: usize, v: u16) {
		self.tx[o..o + 2].copy_from_slice(&v.to_be_bytes());
	}

	fn put32(&mut self, o: usize, v: u32) {
		self.tx[o..o + 4].copy_from_slice(&v.to_be_bytes());
	}

	fn handle_icmp(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, dst: u32, l4: usize, l4_len: usize) {
		if l4_len < 8 || (dst != GATEWAY_IP && dst != DNS_IP) || frame[l4] != 8 {
			return;
		}
		let copy = l4_len.min(SCRATCH - (ETH_HDR_LEN + IP_HDR_LEN));
		let mac = self.guest_mac;
		self.write_eth_ip_header(mac, dst, src, IP_PROTO_ICMP, copy);
		let o = ETH_HDR_LEN + IP_HDR_LEN;
		self.tx[o..o + copy].copy_from_slice(&frame[l4..l4 + copy]);
		self.tx[o..o + 4].fill(0);
		let sum = checksum_finish(checksum_accum(&self.tx, o, copy, 0));
		self.put16(o + 2, sum);
		self.to_guest(nic, o + copy, false);
	}

	/// Ends a UDP header at ETH+IP: ports, length, checksum (0 sent as 0xFFFF).
	fn finish_udp(&mut self, src: u32, src_port: u16, dst: u32, dst_port: u16, udp_len: usize) {
		let o = ETH_HDR_LEN + IP_HDR_LEN;
		self.put16(o, src_port);
		self.put16(o + 2, dst_port);
		self.put16(o + 4, udp_len as u16);
		self.put16(o + 6, 0);
		let mut sum = transport_checksum(&self.tx, src, dst, IP_PROTO_UDP, o, udp_len);
		if sum == 0 {
			sum = 0xFFFF;
		}
		self.put16(o + 6, sum);
	}

	pub(super) fn send_udp_packet(&mut self, nic: &mut dyn GuestNic, src: u32, src_port: u16, dst: u32, dst_port: u16, payload: &[u8], dst_mac: [u8; 6]) {
		let udp_len = UDP_HDR_LEN + payload.len();
		let total = ETH_HDR_LEN + IP_HDR_LEN + udp_len;
		if total > SCRATCH {
			return;
		}
		self.write_eth_ip_header(dst_mac, src, dst, IP_PROTO_UDP, udp_len);
		let p = ETH_HDR_LEN + IP_HDR_LEN + UDP_HDR_LEN;
		self.tx[p..p + payload.len()].copy_from_slice(payload);
		self.finish_udp(src, src_port, dst, dst_port, udp_len);
		self.to_guest(nic, total, false);
	}

	fn handle_udp(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, dst: u32, l4: usize, l4_len: usize) {
		if l4_len < UDP_HDR_LEN {
			return;
		}
		let src_port = be16(frame, l4);
		let dst_port = be16(frame, l4 + 2);
		let udp_len = be16(frame, l4 + 4) as usize;
		if udp_len < UDP_HDR_LEN || udp_len > l4_len {
			return;
		}
		let data = l4 + UDP_HDR_LEN;
		let data_len = udp_len - UDP_HDR_LEN;
		if dst_port == 67 {
			self.handle_dhcp(nic, frame, data, data_len);
			return;
		}
		if dst_port == 53 {
			self.handle_dns(nic, frame, src, src_port, dst, data, data_len);
			return;
		}
		let Some(host) = self.relay_host_for(dst) else { return };
		if dst == GATEWAY_IP || dst == DNS_IP {
			return;
		}
		self.forward_udp_over_wisp(nic, frame, src, src_port, dst, dst_port, &host, data, data_len, false, None);
	}

	fn handle_dhcp(&mut self, nic: &mut dyn GuestNic, frame: &[u8], off: usize, len: usize) {
		if len < 240 || frame[off] != 1 {
			return;
		}
		if frame[off + 236..off + 240] != [99, 130, 83, 99] {
			return;
		}
		let mut msg_type = 0;
		let mut p = off + 240;
		let end = off + len;
		while p < end {
			let opt = frame[p];
			p += 1;
			if opt == 0 {
				continue;
			}
			if opt == 255 || p >= end {
				break;
			}
			let ol = frame[p] as usize;
			p += 1;
			if p + ol > end {
				break;
			}
			if opt == 53 && ol >= 1 {
				msg_type = frame[p];
			}
			p += ol;
		}
		let reply = match msg_type {
			1 => 2,
			3 => 5,
			_ => return,
		};
		let udp_off = ETH_HDR_LEN + IP_HDR_LEN;
		let d = udp_off + UDP_HDR_LEN;
		let dhcp_len = 240 + 34;
		self.tx[d..d + dhcp_len].fill(0);
		self.tx[d..d + 4].copy_from_slice(&[2, 1, 6, 0]);
		self.tx[d + 4..d + 8].copy_from_slice(&frame[off + 4..off + 8]);
		self.tx[d + 10..d + 12].copy_from_slice(&frame[off + 10..off + 12]);
		self.put32(d + 16, GUEST_IP);
		self.put32(d + 20, GATEWAY_IP);
		self.tx[d + 28..d + 34].copy_from_slice(&frame[off + 28..off + 34]);
		self.tx[d + 236..d + 240].copy_from_slice(&[99, 130, 83, 99]);
		let mut o = d + 240;
		for (code, val) in [(54u8, GATEWAY_IP), (51, 86400), (1, SUBNET_MASK), (3, GATEWAY_IP), (6, DNS_IP)] {
			if code == 54 {
				self.tx[o..o + 3].copy_from_slice(&[53, 1, reply]);
				o += 3;
			}
			self.tx[o] = code;
			self.tx[o + 1] = 4;
			self.put32(o + 2, val);
			o += 6;
		}
		self.tx[o] = 255;
		let udp_len = UDP_HDR_LEN + dhcp_len;
		self.write_eth_ip_header(BROADCAST_MAC, GATEWAY_IP, 0xFFFF_FFFF, IP_PROTO_UDP, udp_len);
		self.finish_udp(GATEWAY_IP, 67, 0xFFFF_FFFF, 68, udp_len);
		self.to_guest(nic, ETH_HDR_LEN + IP_HDR_LEN + udp_len, false);
	}

	#[allow(clippy::too_many_arguments)]
	fn handle_dns(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, src_port: u16, dst: u32, data: usize, data_len: usize) {
		if data_len < 12 {
			return;
		}
		let q = parse_dns_question(frame, data, data_len);
		if let Some((name, qtype, qclass, end)) = &q {
			if self.synthetic_dns && *qclass == 1 && (*qtype == 1 || *qtype == 28) && frame[data + 2] & 0x80 == 0 {
				self.answer_synthetic_dns(nic, frame, src, src_port, dst, data, name, *qtype, *end);
				return;
			}
		}
		let mut cache_key = None;
		if let Some((name, qtype, qclass, _)) = &q {
			if *qclass == 1 && (*qtype == 1 || *qtype == 28 || *qtype == 5) {
				let key = (name.clone(), *qtype);
				let cached = self.get_dns_cache(&key);
				cache_key = Some(key);
				if let Some(c) = cached {
					if c.response.len() >= 12 {
						let udp_len = UDP_HDR_LEN + c.response.len();
						let total = ETH_HDR_LEN + IP_HDR_LEN + udp_len;
						if total <= SCRATCH {
							let mac = self.guest_mac;
							self.write_eth_ip_header(mac, dst, src, IP_PROTO_UDP, udp_len);
							let p = ETH_HDR_LEN + IP_HDR_LEN + UDP_HDR_LEN;
							self.tx[p..p + c.response.len()].copy_from_slice(&c.response);
							self.tx[p] = frame[data];
							self.tx[p + 1] = frame[data + 1];
							self.finish_udp(dst, 53, src, src_port, udp_len);
							self.to_guest(nic, total, false);
							return;
						}
					}
				}
			}
		}
		let upstream = if dst == DNS_IP || dst == GATEWAY_IP { UPSTREAM_DNS_IP_STR.to_string() } else { format_ipv4(dst) };
		self.forward_udp_over_wisp(nic, frame, src, src_port, dst, 53, &upstream, data, data_len, true, cache_key);
	}

	/// A queries get a synthetic address, AAAA no records (the guest stacks are IPv4 only).
	/// Single-label names get NXDOMAIN so IE falls back to its www.<name>.com search.
	#[allow(clippy::too_many_arguments)]
	fn answer_synthetic_dns(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, src_port: u16, dst: u32, data: usize, name: &str, qtype: u16, qend: usize) {
		let qlen = qend - (data + 12);
		let nx = name.is_empty() || !name.contains('.') || name.ends_with(".local");
		let with_answer = !nx && qtype == 1;
		let dns_len = 12 + qlen + if with_answer { 16 } else { 0 };
		let udp_len = UDP_HDR_LEN + dns_len;
		let total = ETH_HDR_LEN + IP_HDR_LEN + udp_len;
		if total > SCRATCH {
			return;
		}
		let ip = if with_answer { self.synthetic_ip_for(name) } else { 0 };
		let mac = self.guest_mac;
		self.write_eth_ip_header(mac, dst, src, IP_PROTO_UDP, udp_len);
		let p = ETH_HDR_LEN + IP_HDR_LEN + UDP_HDR_LEN;
		self.tx[p] = frame[data];
		self.tx[p + 1] = frame[data + 1];
		self.tx[p + 2] = 0x80 | (frame[data + 2] & 0x01);
		self.tx[p + 3] = 0x80 | if nx { 3 } else { 0 };
		self.put16(p + 4, 1);
		self.put16(p + 6, with_answer as u16);
		self.put32(p + 8, 0);
		self.tx[p + 12..p + 12 + qlen].copy_from_slice(&frame[data + 12..qend]);
		if with_answer {
			let a = p + 12 + qlen;
			self.tx[a] = 0xC0;
			self.tx[a + 1] = 0x0C;
			self.put16(a + 2, 1);
			self.put16(a + 4, 1);
			self.put32(a + 6, SYNTHETIC_DNS_TTL_SEC);
			self.put16(a + 10, 4);
			self.put32(a + 12, ip);
		}
		self.finish_udp(dst, 53, src, src_port, udp_len);
		self.to_guest(nic, total, false);
	}

	#[allow(clippy::too_many_arguments)]
	fn forward_udp_over_wisp(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, src_port: u16, dst: u32, dst_port: u16, host: &str, data: usize, data_len: usize, is_dns: bool, cache_key: Option<(String, u16)>) {
		let key = (src_port, dst, dst_port);
		let now = self.now;
		let h = match self.udp_by_key.get(&key) {
			Some(&h) => {
				let f = self.udp(h);
				f.guest_ip = src;
				f.last_used_ms = now;
				if is_dns && cache_key.is_some() {
					f.pending_dns_key = cache_key;
				}
				h
			}
			None => {
				if self.udp_by_key.len() >= MAX_UDP_FLOWS {
					self.evict_oldest_udp_flow();
				}
				let sid = self.next_stream_id;
				self.next_stream_id += 1;
				let flow = UdpFlow { key, stream_id: sid, guest_ip: src, guest_port: src_port, remote_ip: dst, remote_port: dst_port, is_dns, pending_dns_key: cache_key, wisp_credit: self.initial_buffer_size, wisp_pending: VecDeque::new(), last_used_ms: now };
				let h = self.alloc(Stream::Udp(flow));
				self.udp_by_key.set(key, h);
				self.streams_by_id.set(sid, h);
				self.send_wisp_connect(nic, sid, WISP_STREAM_UDP, dst_port, host);
				h
			}
		};
		self.send_wisp_data(nic, h, &frame[data..data + data_len]);
	}

	fn evict_oldest_udp_flow(&mut self) {
		let mut oldest: Option<usize> = None;
		for h in self.udp_by_key.values() {
			let t = self.udp(h).last_used_ms;
			if oldest.is_none_or(|o| t < self.udp(o).last_used_ms) {
				oldest = Some(h);
			}
		}
		if let Some(h) = oldest {
			let (key, sid) = {
				let f = self.udp(h);
				(f.key, f.stream_id)
			};
			self.udp_by_key.delete(&key);
			self.streams_by_id.delete(&sid);
			self.forget(h);
			self.send_wisp_close(sid, WISP_CLOSE_VOLUNTARY);
		}
	}

	pub(super) fn deliver_udp_payload_from_wisp(&mut self, nic: &mut dyn GuestNic, h: usize, payload: &[u8]) {
		let now = self.now;
		let f = self.udp(h);
		f.last_used_ms = now;
		let pending = if f.is_dns { f.pending_dns_key.take() } else { None };
		let (ri, rp, gi, gp) = (f.remote_ip, f.remote_port, f.guest_ip, f.guest_port);
		if let Some(key) = pending {
			let ttl = extract_dns_min_ttl(payload);
			if ttl > 0 {
				self.put_dns_cache(key, payload.to_vec(), ttl);
			}
		}
		let mac = self.guest_mac;
		self.send_udp_packet(nic, ri, rp, gi, gp, payload, mac);
	}

	fn put_dns_cache(&mut self, key: (String, u16), response: Vec<u8>, ttl: u32) {
		if self.dns_cache.len() >= MAX_DNS_CACHE_ENTRIES {
			if let Some(oldest) = self.dns_cache.first_key() {
				self.dns_cache.delete(&oldest);
			}
		}
		let expires = self.now + ttl as f64 * 1000.0;
		self.dns_cache.set(key, Rc::new(DnsCacheEntry { response, expires_at_ms: expires }));
	}

	fn get_dns_cache(&mut self, key: &(String, u16)) -> Option<Rc<DnsCacheEntry>> {
		let e = self.dns_cache.get(key)?.clone();
		if self.now >= e.expires_at_ms {
			self.dns_cache.delete(key);
			return None;
		}
		Some(e)
	}
}
