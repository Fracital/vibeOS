//! The TCP endpoint the stack plays for every guest connection: SYN handling, the host to
//! guest send buffer with go-back-N retransmission and zero window probes, ACK processing
//! and both directions of close.

use super::*;

impl WispNetworkStack {
	#[allow(clippy::too_many_arguments)]
	pub(super) fn send_tcp_segment(&mut self, nic: &mut dyn GuestNic, src: u32, src_port: u16, dst: u32, dst_port: u16, seq: u32, ack: u32, flags: u8, payload: Option<&[u8]>, include_mss: bool, defer: bool) -> bool {
		let hdr = if include_mss { TCP_HDR_LEN + 4 } else { TCP_HDR_LEN };
		let plen = payload.map_or(0, |p| p.len());
		let tcp_len = hdr + plen;
		let frame_len = ETH_HDR_LEN + IP_HDR_LEN + tcp_len;
		if frame_len > SCRATCH {
			return false;
		}
		let mac = self.guest_mac;
		self.write_eth_ip_header(mac, src, dst, IP_PROTO_TCP, tcp_len);
		let window = self.guest_rx_window(dst_port, src, src_port) as u16;
		let o = ETH_HDR_LEN + IP_HDR_LEN;
		let t = &mut self.tx;
		t[o..o + 2].copy_from_slice(&src_port.to_be_bytes());
		t[o + 2..o + 4].copy_from_slice(&dst_port.to_be_bytes());
		t[o + 4..o + 8].copy_from_slice(&seq.to_be_bytes());
		t[o + 8..o + 12].copy_from_slice(&ack.to_be_bytes());
		t[o + 12] = ((hdr >> 2) << 4) as u8;
		t[o + 13] = flags;
		t[o + 14..o + 16].copy_from_slice(&window.to_be_bytes());
		t[o + 16..o + 20].fill(0);
		if include_mss {
			t[o + 20] = 0x02;
			t[o + 21] = 0x04;
			t[o + 22..o + 24].copy_from_slice(&(TCP_MSS as u16).to_be_bytes());
		}
		if let Some(p) = payload {
			t[o + hdr..o + hdr + plen].copy_from_slice(p);
		}
		let sum = transport_checksum(t, src, dst, IP_PROTO_TCP, o, tcp_len);
		t[o + 16..o + 18].copy_from_slice(&sum.to_be_bytes());
		self.to_guest(nic, frame_len, defer)
	}

	/// sendTcpSegment from the remote end of connection `h` to the guest.
	fn conn_segment(&mut self, nic: &mut dyn GuestNic, h: usize, seq: u32, flags: u8, payload: Option<&[u8]>, defer: bool) -> bool {
		let c = self.tcp_ref(h);
		let (ri, rp, gi, gp, gs) = (c.remote_ip, c.remote_port, c.guest_ip, c.guest_port, c.guest_seq);
		self.send_tcp_segment(nic, ri, rp, gi, gp, seq, gs, flags, payload, false, defer)
	}

	pub(super) fn send_tcp_ack(&mut self, nic: &mut dyn GuestNic, h: usize) {
		let hs = self.tcp_ref(h).host_seq;
		self.conn_segment(nic, h, hs, TCP_FLAG_ACK, None, false);
	}

	pub(super) fn queue_tcp_to_guest(&mut self, nic: &mut dyn GuestNic, h: usize, data: &[u8]) {
		let c = self.tcp(h);
		if c.state == TcpState::Closed || c.fin_queued || data.is_empty() {
			return;
		}
		c.snd_buf.push_back(data.to_vec());
		c.snd_buf_bytes += data.len() as i64;
		c.queued_any_data = true;
		self.pump_tcp(nic, h);
	}

	/// Ends the host to guest direction once queued data is out. A relay refusal before any
	/// data becomes RST so the guest reports "connection refused" instead of an empty page.
	pub(super) fn close_tcp_to_guest(&mut self, nic: &mut dyn GuestNic, h: usize, reset: bool) {
		let c = self.tcp_ref(h);
		if c.state == TcpState::Closed || c.fin_queued {
			return;
		}
		if reset && !c.queued_any_data {
			let hs = c.host_seq;
			self.conn_segment(nic, h, hs, TCP_FLAG_RST | TCP_FLAG_ACK, None, false);
			self.destroy_tcp(h);
			return;
		}
		self.tcp(h).fin_queued = true;
		self.pump_tcp(nic, h);
	}

	pub(super) fn destroy_tcp(&mut self, h: usize) {
		let (key, sid) = {
			let c = self.tcp(h);
			c.state = TcpState::Closed;
			c.rto_timer = None;
			c.snd_buf.clear();
			c.snd_buf_head_off = 0;
			c.snd_buf_bytes = 0;
			(c.key, c.stream_id)
		};
		self.forget(h);
		if self.tcp_by_key.get(&key) == Some(&h) {
			self.tcp_by_key.delete(&key);
		}
		if self.streams_by_id.get(&sid) == Some(&h) {
			self.streams_by_id.delete(&sid);
			self.send_wisp_close(sid, WISP_CLOSE_VOLUNTARY);
		}
	}

	fn read_snd_buf(&self, h: usize, offset: i64, length: usize) -> Vec<u8> {
		let c = self.tcp_ref(h);
		let mut idx = 0;
		let mut off = offset as usize + c.snd_buf_head_off;
		while idx < c.snd_buf.len() && off >= c.snd_buf[idx].len() {
			off -= c.snd_buf[idx].len();
			idx += 1;
		}
		let mut out = vec![0u8; length];
		let mut filled = 0;
		while filled < length && idx < c.snd_buf.len() {
			let chunk = &c.snd_buf[idx];
			let take = (length - filled).min(chunk.len() - off);
			out[filled..filled + take].copy_from_slice(&chunk[off..off + take]);
			filled += take;
			off = 0;
			idx += 1;
		}
		out
	}

	/// Sends as much buffered data as the guest window and the NIC RX ring allow.
	pub(super) fn pump_tcp(&mut self, nic: &mut dyn GuestNic, h: usize) {
		if self.tcp_ref(h).state == TcpState::Closed || self.closed {
			return;
		}
		let mut queued = false;
		loop {
			let c = self.tcp_ref(h);
			if c.snd_sent >= c.snd_buf_bytes {
				break;
			}
			let in_flight = c.host_seq.wrapping_sub(c.snd_una) as i64;
			let room = c.snd_wnd - in_flight;
			if room <= 0 {
				break;
			}
			let seg_len = (c.mss as i64).min(room).min(c.snd_buf_bytes - c.snd_sent);
			let last = c.snd_sent + seg_len >= c.snd_buf_bytes;
			let (sent, hs) = (c.snd_sent, c.host_seq);
			let seg = self.read_snd_buf(h, sent, seg_len as usize);
			let flags = if last { TCP_FLAG_PSH | TCP_FLAG_ACK } else { TCP_FLAG_ACK };
			if !self.conn_segment(nic, h, hs, flags, Some(&seg), true) {
				break;
			}
			let c = self.tcp(h);
			c.host_seq = c.host_seq.wrapping_add(seg_len as u32);
			c.snd_sent += seg_len;
			queued = true;
		}
		if queued {
			nic.flush_rx_irq();
		}
		let c = self.tcp_ref(h);
		if c.fin_queued && !c.fin_sent && c.snd_sent >= c.snd_buf_bytes {
			let hs = c.host_seq;
			if self.conn_segment(nic, h, hs, TCP_FLAG_FIN | TCP_FLAG_ACK, None, false) {
				let c = self.tcp(h);
				c.fin_sent = true;
				c.host_seq = c.host_seq.wrapping_add(1);
			}
		}
		self.arm_tcp_timer(h);
	}

	fn arm_tcp_timer(&mut self, h: usize) {
		let now = self.now;
		let c = self.tcp_ref(h);
		let in_flight = c.host_seq.wrapping_sub(c.snd_una);
		let blocked = c.snd_sent < c.snd_buf_bytes || (c.fin_queued && !c.fin_sent);
		if in_flight == 0 && !blocked {
			if self.tcp_ref(h).rto_timer.is_some() {
				self.tcp(h).rto_timer = None;
				self.forget(h);
			}
			return;
		}
		if c.rto_timer.is_some() {
			return;
		}
		let due = now + c.rto_ms;
		let seq = self.next_timer_seq();
		self.tcp(h).rto_timer = Some((due, seq));
	}

	pub(super) fn on_tcp_timeout(&mut self, nic: &mut dyn GuestNic, h: usize) {
		if self.tcp_ref(h).state == TcpState::Closed || self.closed {
			return;
		}
		let c = self.tcp_ref(h);
		let in_flight = c.host_seq.wrapping_sub(c.snd_una);
		if in_flight > 0 {
			self.rewind_tcp(h);
			let c = self.tcp(h);
			c.rto_ms = TCP_RTO_MAX_MS.min(c.rto_ms * 2.0);
		} else if c.snd_wnd == 0 && c.snd_sent < c.snd_buf_bytes {
			// zero window probe: one byte past the window makes the guest re-advertise. SND.NXT
			// stays put, since a guest with a closed window drops the byte and would otherwise
			// see every later segment one byte ahead of what it expects.
			let (sent, hs) = (c.snd_sent, c.host_seq);
			let seg = self.read_snd_buf(h, sent, 1);
			self.conn_segment(nic, h, hs, TCP_FLAG_ACK, Some(&seg), false);
			let c = self.tcp(h);
			c.rto_ms = TCP_RTO_MAX_MS.min(c.rto_ms * 2.0);
			self.arm_tcp_timer(h);
			return;
		}
		self.pump_tcp(nic, h);
	}

	/// Go-back-N: resend everything from the oldest unacknowledged byte.
	fn rewind_tcp(&mut self, h: usize) {
		let c = self.tcp(h);
		c.host_seq = c.snd_una;
		c.snd_sent = 0;
		c.fin_sent = false;
		c.dup_acks = 0;
	}

	fn on_guest_ack(&mut self, nic: &mut dyn GuestNic, h: usize, ack: u32, window: u16, payload_len: usize) {
		let now = self.now;
		let c = self.tcp(h);
		let mut in_flight = c.host_seq.wrapping_sub(c.snd_una) as i64;
		let acked = ack.wrapping_sub(c.snd_una) as i32 as i64;
		let prev_wnd = c.snd_wnd;
		if acked > in_flight && !c.fin_sent && acked - in_flight <= c.snd_buf_bytes - c.snd_sent {
			// the guest kept a zero window probe byte that SND.NXT did not count
			c.snd_sent += acked - in_flight;
			c.host_seq = ack;
			in_flight = acked;
		}
		c.snd_wnd = window as i64;
		if acked > 0 && acked <= in_flight {
			let data_acked = acked.min(c.snd_buf_bytes);
			let mut drop = data_acked as usize;
			while drop > 0 && !c.snd_buf.is_empty() {
				let head_len = c.snd_buf[0].len() - c.snd_buf_head_off;
				if head_len <= drop {
					c.snd_buf.pop_front();
					c.snd_buf_head_off = 0;
					drop -= head_len;
				} else {
					c.snd_buf_head_off += drop;
					drop = 0;
				}
			}
			c.snd_buf_bytes -= data_acked;
			c.snd_sent = (c.snd_sent - data_acked).max(0);
			c.snd_una = ack;
			c.dup_acks = 0;
			c.rto_ms = TCP_RTO_MIN_MS;
			let had_timer = c.rto_timer.take().is_some();
			let done = c.fin_sent && c.snd_una == c.host_seq;
			let guest_fin = c.guest_fin;
			if had_timer {
				self.forget(h);
			}
			if done {
				if guest_fin {
					self.destroy_tcp(h);
				} else {
					// our side is done; keep the entry briefly so the guest's FIN gets an ACK
					self.tcp(h).closed_at_ms = now;
				}
				return;
			}
		} else if acked == 0 && in_flight > 0 && payload_len == 0 && window as i64 == prev_wnd {
			c.dup_acks += 1;
			if c.dup_acks == 3 {
				self.rewind_tcp(h);
			}
		}
		self.pump_tcp(nic, h);
	}

	fn sweep_lingering_tcp(&mut self) {
		let cutoff = self.now - TCP_LINGER_MS;
		for h in self.tcp_by_key.values() {
			let at = self.tcp_ref(h).closed_at_ms;
			if at > 0.0 && at < cutoff {
				self.destroy_tcp(h);
			}
		}
	}

	pub(super) fn handle_tcp(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, dst: u32, l4: usize, l4_len: usize) {
		if l4_len < TCP_HDR_LEN {
			return;
		}
		let src_port = be16(frame, l4);
		let dst_port = be16(frame, l4 + 2);
		let seq = be32(frame, l4 + 4);
		let ack = be32(frame, l4 + 8);
		let data_offset = ((frame[l4 + 12] >> 4) & 0x0F) as usize * 4;
		if data_offset < TCP_HDR_LEN || data_offset > l4_len {
			return;
		}
		let flags = frame[l4 + 13];
		let window = be16(frame, l4 + 14);
		let payload_off = l4 + data_offset;
		let payload_len = l4_len - data_offset;
		let key = (src_port, dst, dst_port);

		if flags & TCP_FLAG_RST != 0 {
			if let Some(&h) = self.tcp_by_key.get(&key) {
				self.destroy_tcp(h);
			}
			return;
		}
		if flags & TCP_FLAG_SYN != 0 && flags & TCP_FLAG_ACK == 0 {
			self.handle_tcp_syn(nic, frame, src, src_port, dst, dst_port, seq, window, l4, data_offset, key);
			return;
		}
		let Some(&h) = self.tcp_by_key.get(&key) else {
			if flags & TCP_FLAG_FIN != 0 {
				// late FIN for a connection we already finished: ACK it so the guest closes cleanly
				let a = seq.wrapping_add(payload_len as u32).wrapping_add(1);
				self.send_tcp_segment(nic, dst, dst_port, src, src_port, ack, a, TCP_FLAG_ACK, None, false, false);
			} else if flags & TCP_FLAG_ACK != 0 {
				let a = seq.wrapping_add(payload_len as u32);
				self.send_tcp_segment(nic, dst, dst_port, src, src_port, ack, a, TCP_FLAG_RST, None, false, false);
			}
			return;
		};
		if self.tcp_ref(h).state == TcpState::SynRcvd && flags & TCP_FLAG_ACK != 0 {
			self.tcp(h).state = TcpState::Established;
		}
		let mut need_ack = false;
		if payload_len > 0 {
			let c = self.tcp(h);
			let diff = seq.wrapping_sub(c.guest_seq) as i32 as i64;
			if diff <= 0 && -diff < payload_len as i64 {
				let overlap = (-diff) as usize;
				let fresh = payload_len - overlap;
				c.guest_seq = c.guest_seq.wrapping_add(fresh as u32);
				let local = c.proxy.as_ref().is_some_and(|p| p.mode != ProxyMode::Tunnel);
				let data = &frame[payload_off + overlap..payload_off + overlap + fresh];
				if local {
					self.handle_http_proxy_payload(nic, h, data);
				} else {
					self.send_wisp_data(nic, h, data);
				}
			}
			// duplicates and out-of-order segments get a re-ACK of the expected sequence
			need_ack = true;
		}
		if self.tcp_ref(h).state == TcpState::Closed {
			return;
		}
		if flags & TCP_FLAG_ACK != 0 {
			self.on_guest_ack(nic, h, ack, window, payload_len);
			if self.tcp_by_key.get(&key) != Some(&h) {
				return;
			}
		}
		let c = self.tcp_ref(h);
		if flags & TCP_FLAG_FIN != 0 && seq.wrapping_add(payload_len as u32) == c.guest_seq && !c.guest_fin {
			let c = self.tcp(h);
			c.guest_fin = true;
			c.guest_seq = c.guest_seq.wrapping_add(1);
			need_ack = true;
			let proxy_idle = c.proxy.as_ref().is_some_and(|p| p.mode == ProxyMode::Reading);
			let has_proxy = c.proxy.is_some();
			let (sid, fin_done) = (c.stream_id, c.fin_sent && c.snd_una == c.host_seq);
			if fin_done {
				self.send_tcp_ack(nic, h);
				self.destroy_tcp(h);
				return;
			}
			if proxy_idle || (!has_proxy && !self.streams_by_id.has(&sid)) {
				// nothing more can arrive for the guest: close our side too
				self.close_tcp_to_guest(nic, h, false);
			}
		}
		// closeTcpToGuest above may have destroyed the connection
		if need_ack && self.tcp_by_key.get(&key) == Some(&h) {
			self.send_tcp_ack(nic, h);
		}
	}

	#[allow(clippy::too_many_arguments)]
	fn handle_tcp_syn(&mut self, nic: &mut dyn GuestNic, frame: &[u8], src: u32, src_port: u16, dst: u32, dst_port: u16, seq: u32, window: u16, l4: usize, data_offset: usize, key: FlowKey) {
		if let Some(&old) = self.tcp_by_key.get(&key) {
			let o = self.tcp_ref(old);
			if o.state == TcpState::SynRcvd && o.guest_seq.wrapping_sub(1) == seq {
				// retransmitted SYN: our SYN|ACK was lost, so send it again
				let (hs, gs) = (o.host_seq.wrapping_sub(1), o.guest_seq);
				self.send_tcp_segment(nic, dst, dst_port, src, src_port, hs, gs, TCP_FLAG_SYN | TCP_FLAG_ACK, None, true, false);
				return;
			}
			self.destroy_tcp(old);
		}
		self.sweep_lingering_tcp();

		let mut mss = TCP_MSS;
		let mut p = l4 + TCP_HDR_LEN;
		while p < l4 + data_offset {
			let kind = frame[p];
			if kind == 0 {
				break;
			}
			if kind == 1 {
				p += 1;
				continue;
			}
			// the TS reads past the options (undefined) as a length that fails the check
			let Some(&len) = frame.get(p + 1) else { break };
			if len < 2 {
				break;
			}
			if kind == 2 && len == 4 {
				let v = match (frame.get(p + 2), frame.get(p + 3)) {
					(Some(&a), Some(&b)) => ((a as u32) << 8) | b as u32,
					// undefined << 8 | undefined is 0 in JS
					(Some(&a), None) => (a as u32) << 8,
					_ => 0,
				};
				mss = v.clamp(64, TCP_MSS);
			}
			p += len as usize;
		}

		let is_gateway = dst == GATEWAY_IP || dst == DNS_IP;
		let is_explicit = dst == GATEWAY_IP && dst_port == HTTP_PROXY_PORT;
		let is_intercepted = self.intercept_http && dst_port == 80 && !is_gateway;
		let is_local = is_explicit || is_intercepted || (is_gateway && dst_port == 80);
		let relay_host = if is_local { None } else { self.relay_host_for(dst) };
		let sid = self.next_stream_id;
		self.next_stream_id += 1;
		let init_host_seq = (0x1000_0000u64 + sid * 0x10000) as u32;

		if !is_local && (is_gateway || relay_host.is_none()) {
			// nothing listens on the gateway, and a synthetic address from before a restore has
			// no name behind it any more
			self.send_tcp_segment(nic, dst, dst_port, src, src_port, 0, seq.wrapping_add(1), TCP_FLAG_RST | TCP_FLAG_ACK, None, false, false);
			return;
		}
		let proxy = if is_local {
			Some(HttpProxyState {
				mode: ProxyMode::Reading,
				chunks: Vec::new(),
				buffered_bytes: 0,
				header_end: -1,
				content_length: 0.0,
				method: String::new(),
				target: String::new(),
				headers: Vec::new(),
				intercept_host: if is_intercepted { self.relay_host_for(dst) } else { None },
			})
		} else {
			None
		};
		let conn = TcpConn {
			key,
			stream_id: sid,
			guest_ip: src,
			guest_port: src_port,
			remote_ip: dst,
			remote_port: dst_port,
			guest_seq: seq.wrapping_add(1),
			host_seq: init_host_seq,
			state: TcpState::SynRcvd,
			wisp_credit: self.initial_buffer_size,
			wisp_pending: VecDeque::new(),
			wisp_pending_bytes: 0,
			connect_at_ms: None,
			answered: false,
			snd_una: init_host_seq.wrapping_add(1),
			snd_buf: VecDeque::new(),
			snd_buf_head_off: 0,
			snd_buf_bytes: 0,
			snd_sent: 0,
			snd_wnd: window as i64,
			mss,
			queued_any_data: false,
			fin_queued: false,
			fin_sent: false,
			guest_fin: false,
			dup_acks: 0,
			rto_ms: TCP_RTO_MIN_MS,
			rto_timer: None,
			closed_at_ms: 0.0,
			proxy,
			pending_fetches: 0,
		};
		let h = self.alloc(Stream::Tcp(conn));
		self.tcp_by_key.set(key, h);
		if let (false, Some(host)) = (is_local, relay_host) {
			self.streams_by_id.set(sid, h);
			self.tcp(h).connect_at_ms = Some(self.now);
			self.st.connects_total += 1;
			self.send_wisp_connect(nic, sid, WISP_STREAM_TCP, dst_port, &host);
		}
		let gs = seq.wrapping_add(1);
		self.send_tcp_segment(nic, dst, dst_port, src, src_port, init_host_seq, gs, TCP_FLAG_SYN | TCP_FLAG_ACK, None, true, false);
		let c = self.tcp(h);
		c.host_seq = c.host_seq.wrapping_add(1);
	}
}
