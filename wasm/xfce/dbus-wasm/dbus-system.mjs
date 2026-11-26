// The system bus is a separate, session-owned bus, not the host's bus.
// The kernel supplies authenticated connection identities and one-use
// grants for retained guest open-file descriptions. Wire 'h' values are
// indices into the ancillary list, never guest file descriptors.
import { GDBusDaemon } from './gdbus-daemon.mjs';
import { BUS, TYPE, header, readBody } from './dbus-wire.mjs';
import { UDISKS, startUDisks2 } from './udisks2-service.mjs';

export const SYSTEM_ADDRESS = 'wasm:bus=system';
const managerPath = '/org/freedesktop/UDisks2/Manager';
const managerInterface = UDISKS + '.Manager';
const fdLimit = 16;
const serviceIdentity = Symbol('udisks-service');

function fdCall(message) {
	return message.type === TYPE.method_call && !(message.flags & 1) &&
		(header(message, 'destination') === UDISKS || header(message, 'destination')?.startsWith(':')) &&
		header(message, 'path') === managerPath &&
		header(message, 'interface') === managerInterface &&
		header(message, 'member') === 'LoopSetup' &&
		header(message, 'signature') === 'ha{sv}';
}

// Only the session's UDisks service can own a well-known system name.
// Ordinary peers cannot impersonate services, eavesdrop, broadcast or
// send arbitrary messages to one another. Unicast replies must come from
// the service. Policy does not change the session-bus daemon.
function systemPolicy() {
	const privileged = client => client.identity === serviceIdentity;
	return {
		own: (client, name) => privileged(client) && name === UDISKS,
		match: (_client, match) => !match.eavesdrop && (!match.type || match.type === TYPE.signal),
		broadcast: (message, _client, hasDestination) => !hasDestination &&
			message.type === TYPE.signal && !header(message, 'destination') && !header(message, 'fds'),
		send(client, message, daemon) {
			const dest = header(message, 'destination');
			if (dest === BUS) {
				const member = header(message, 'member');
				return message.type === TYPE.method_call && !header(message, 'fds') &&
					!['ReloadConfig', 'UpdateActivationEnvironment'].includes(member) &&
					(client.hello ? member !== 'Hello' : member === 'Hello');
			}
			if (!client.hello) return false;
			if (privileged(client)) {
				if (message.type === TYPE.signal) return !dest || daemon.clients.has(dest);
				return (message.type === TYPE.method_return || message.type === TYPE.error) && daemon.clients.has(dest);
			}
			const owner = daemon.names.get(UDISKS)?.owner?.client;
			return message.type === TYPE.method_call &&
				(dest === UDISKS || (!!owner && dest === owner.id));
		},
	};
}

// Each retained lease is owned by the broker until the authorized service
// claims it. A successful claim transfers ownership to the service
// provider (for LoopSetup, the backing must retain it until detach).
// All unclaimed leases are released on reply, failure, timeout or exit.
export class SystemFdBroker {
	constructor({ timeout = 25000 } = {}) {
		this.timeout = timeout;
		this.pending = new Map();
	}
	find(client, serial) { return this.pending.get(client)?.get(serial); }
	drop(client, serial) {
		const entries = this.pending.get(client), entry = entries?.get(serial);
		if (!entry) return;
		entries.delete(serial);
		if (!entries.size) this.pending.delete(client);
		clearTimeout(entry.timer);
		for (const lease of entry.leases) lease?.release();
	}
	// Dispose only grants owned by this authenticated connection. A
	// foreign token cannot revoke another sender's open description.
	rejectGrants(client, grants) {
		if (!client.identity?.claimGrant) return;
		for (const token of new Set(grants)) {
			if (typeof token !== 'string' || !token.length || token.length > 256) continue;
			try { client.identity.claimGrant(token)?.release(); } catch { /* foreign or expired grant */ }
		}
	}
	receive(client, message, grants) {
		const count = header(message, 'fds');
		// Do not let an arbitrary descriptor-bearing message become a
		// capability transfer. Only the service's exact FD-taking method
		// is supported in this first implementation.
		if (!fdCall(message) || !Number.isInteger(count) || count < 1 ||
			count > fdLimit || count !== grants.length || !client.identity?.claimGrant ||
			this.find(client, message.serial) || new Set(grants).size !== count ||
			grants.some(token => typeof token !== 'string' || !token.length || token.length > 256)) {
			this.rejectGrants(client, grants);
			return false;
		}
		let handle;
		try { [handle] = readBody(message); } catch { this.rejectGrants(client, grants); return false; }
		if (!Number.isInteger(handle) || handle < 0 || handle >= count) {
			this.rejectGrants(client, grants);
			return false;
		}
		const leases = [];
		try {
			for (const token of grants) {
				// claimGrant is bound by the kernel to this connection's
				// identity. It atomically consumes a pre-retained grant.
				const lease = client.identity.claimGrant(token);
				if (!lease || typeof lease.release !== 'function') throw Error('Unknown FD grant');
				leases.push(lease);
			}
		} catch {
			for (const lease of leases) lease.release();
			this.rejectGrants(client, grants);
			return false;
		}
		const entry = { leases, recipient: null, timer: null };
		let entries = this.pending.get(client);
		if (!entries) this.pending.set(client, entries = new Map());
		entries.set(message.serial, entry);
		entry.timer = setTimeout(() => this.drop(client, message.serial), this.timeout);
		entry.timer.unref?.();
		return true;
	}
	deliver(sender, recipient, message) {
		const entry = this.find(sender, message.serial);
		if (!entry || entry.recipient || recipient.identity !== serviceIdentity) return false;
		entry.recipient = recipient;
		return true;
	}
	take(recipient, sender, message, handle) {
		if (recipient?.identity !== serviceIdentity || sender?.closed ||
			header(message, 'sender') !== sender?.id ||
			!Number.isInteger(handle) || handle < 0 || handle >= (header(message, 'fds') ?? 0))
			throw Error('Invalid UNIX file descriptor handle');
		const entry = this.find(sender, message.serial);
		const lease = entry?.recipient === recipient ? entry.leases[handle] : null;
		if (!lease) throw Error('UNIX file descriptor grant is unavailable');
		entry.leases[handle] = null;
		return lease;
	}
	returned(recipient, sender, serial) {
		if (this.find(sender, serial)?.recipient === recipient) this.drop(sender, serial);
	}
	disconnect(client) {
		for (const [sender, entries] of this.pending) {
			for (const [serial, entry] of entries) {
				if (sender === client || entry.recipient === client) this.drop(sender, serial);
			}
		}
	}
}

// No registry construction here. The same instance owned by the kernel
// is injected, with real providers for operations the kernel supports.
export function createSystemBus({ registry, providers = {}, guid, onError = console.warn, fdTimeout } = {}) {
	if (!registry) throw TypeError('The session BlockRegistry is required');
	const broker = new SystemFdBroker({ timeout: fdTimeout });
	let service, servicePeer, starting, closed = false;
	const wrappedProviders = { ...providers };
	if (providers.loopSetup) wrappedProviders.loopSetup = async args => {
		const sender = daemon.clients.get(args.sender);
		const lease = broker.take(servicePeer, sender, args.message, args.handle);
		try {
			// The provider consumes the retained open description, not the
			// numeric wire handle. On success it owns the lease lifetime.
			return await providers.loopSetup({ ...args, fdLease: lease });
		} catch (error) { lease.release(); throw error; }
	};
	const daemon = new GDBusDaemon({
		guid, onError, policy: systemPolicy(), fdBroker: broker,
		services: [[UDISKS, ['internal:udisks2']]],
		onActivate: ({ name, id }) => {
			if (!starting) {
				starting = startUDisks2({ router: serviceRouter, registry, providers: wrappedProviders })
					.then(value => {
						if (closed) value.close();
						else service = value;
					}).finally(() => { starting = null; });
			}
			starting.catch(error => daemon.activationFailed(name, id, String(error)));
		},
	});
	function connect(identity) {
		if (closed) return null;
		const channel = new MessageChannel();
		const peer = daemon.accept(channel.port2, () => identity?.close?.(), false, identity);
		if (identity === serviceIdentity) servicePeer = peer;
		return channel.port1;
	}
	const serviceRouter = {
		whenBus: async name => { if (name !== 'system' || closed) throw Error('System bus unavailable'); },
		connect: name => name === 'system' ? connect(serviceIdentity) : null,
	};
	return {
		address: SYSTEM_ADDRESS,
		registry,
		router: {
			whenBus: serviceRouter.whenBus,
			// Only a trusted kernel-side caller may supply guestIdentity.
			// It is never decoded from a guest message or SASL string.
			connect: (name, options) => name === 'system' ? connect(options?.guestIdentity ?? null) : null,
		},
		close() {
			if (closed) return;
			closed = true;
			service?.close();
			daemon.close();
		},
	};
}

// Preserve the existing session Worker's direct connection fast path and
// key namespace. System traffic uses the page relay so the kernel can
// authenticate it and claim the sender's guest FD grant.
export function combineBusRouters(session, system) {
	return {
		whenBus: name => name === 'system' ? system.whenBus(name) : session.whenBus(name),
		connect: (name, options) => name === 'system' ? system.connect(name, options) : session.connect(name, options),
		connectDirect: name => name === 'session' ? session.connectDirect?.(name) ?? null : null,
		disconnect: key => session.disconnect?.(key),
		get jsHelpers() { return session.jsHelpers; },
		set jsHelpers(value) { session.jsHelpers = value; },
	};
}
