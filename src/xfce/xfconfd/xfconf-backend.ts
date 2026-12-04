// xfconf 4.21.2, xfconfd/xfconf-backend.c and common/xfconf-errors.c.
// Release tarball SHA256 99aa4366e909ba7b9f746aba48b610b9e9d2933aeb283c7fa5f37a7c3dc7a3a6.
// GPL-2.0-only, copyright 2007-2009 Brian Tarricone.
// GObject interface wrappers become typed calls to the per-channel XML backend.

export class XfconfError extends Error {
	constructor(code: string, message: string) {
		super(message);
		this.name = 'org.xfce.Xfconf.Error.' + code;
	}
}

export function internalError(): XfconfError {
	return new XfconfError('InternalError', 'An internal error occurred; this is probably a bug');
}

export function channelIsValid(channel: string, allowEmpty = false): void {
	if (!channel) {
		if (!allowEmpty) throw internalError();
		throw new XfconfError('InvalidChannel', 'Channel name cannot be an empty string');
	}
	if (!/^[A-Za-z0-9_{}|,\[\].:-]+$/.test(channel)) {
		throw new XfconfError('InvalidChannel', "Channel names can only include the ASCII characters A-Z, a-z, 0-9, '{', '}', '|', ']', '[', ':', ',', '.', '_', and '-'");
	}
}

export function propertyIsValid(property: string, root = false, allowEmpty = false): void {
	if (root && (property === '/' || property === '')) return;
	if (!property && !allowEmpty) throw internalError();
	if (!property.startsWith('/')) throw new XfconfError('InvalidProperty', "Property names must start with a '/' character");
	if (property === '/') throw new XfconfError('InvalidProperty', "The root element ('/') is not a valid property name");
	for (let i = 1; i < property.length; i++) {
		if (!/[A-Za-z0-9_{}<>|,\[\].:/-]/.test(property[i])) {
			throw new XfconfError('InvalidProperty', "Property names can only include the ASCII characters A-Z, a-z, 0-9, '_', '-', ':', '.', ',', '[', ']', '{', '}', '<' and '>', as well as '/' as a separator");
		}
		if (property[i] === '/' && property[i - 1] === '/') throw new XfconfError('InvalidProperty', "Property names cannot have two or more consecutive '/' characters");
	}
	if (property.endsWith('/')) throw new XfconfError('InvalidProperty', "Property names cannot end with a '/' character");
}

export function missingChannel(channel: string): XfconfError {
	return new XfconfError('ChannelNotFound', 'Channel "' + channel + '" does not exist');
}

export function missingProperty(channel: string, property: string): XfconfError {
	return new XfconfError('PropertyNotFound', 'Property "' + property + '" does not exist on channel "' + channel + '"');
}
