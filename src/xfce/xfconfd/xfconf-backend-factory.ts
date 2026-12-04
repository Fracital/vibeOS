// xfconf 4.21.2, xfconfd/xfconf-backend-factory.c.
// GPL-2.0-only, copyright 2007 Brian Tarricone.
// The GType registry becomes a map of constructors. Only the per-channel
// XML backend is built into xfconfd (BUILD_XFCONF_BACKEND_PERCHANNEL_XML).
import { XfconfError } from './xfconf-backend';
import { XfconfBackendPerchannelXml, type BackendOptions, type XfconfFileSystem } from './xfconf-backend-perchannel-xml';

export const perchannelXmlTypeId = 'xfce-perchannel-xml';
type BackendConstructor = (fs: XfconfFileSystem, options: BackendOptions) => XfconfBackendPerchannelXml;

let backends: Map<string, BackendConstructor> | undefined;

function ensureBackends(): Map<string, BackendConstructor> {
	if (!backends) backends = new Map([[perchannelXmlTypeId, (fs, options) => new XfconfBackendPerchannelXml(fs, options)]]);
	return backends;
}

// XFCONF_ERROR code 0 is XFCONF_ERROR_UNKNOWN.
export async function getBackend(type: string, fs: XfconfFileSystem, options: BackendOptions): Promise<XfconfBackendPerchannelXml> {
	const create = ensureBackends().get(type);
	if (!create) throw new XfconfError('Unknown', 'Unable to find Xfconf backend of type "' + type + '"');
	const backend = create(fs, options);
	await backend.initialize();
	return backend;
}

export function knownBackend(type: string): boolean {
	return ensureBackends().has(type);
}

export function cleanup(): void {
	backends = undefined;
}
