// Windows NT Local Security Authority Subsystem (lsass.exe).
// Implements the SID database, access tokens, privileges, LSA policy lookup,
// logonUser, checkTokenMembership, and getTokenInformation.

import { NtStatus, type NtStatusCode } from './types';

export const WellKnownSids = {
	EVERYONE: 'S-1-1-0',
	LOCAL: 'S-1-2-0',
	INTERACTIVE: 'S-1-5-4',
	SERVICE: 'S-1-5-6',
	AUTHENTICATED_USERS: 'S-1-5-11',
	SYSTEM: 'S-1-5-18',
	LOCAL_SERVICE: 'S-1-5-19',
	NETWORK_SERVICE: 'S-1-5-20',
	BUILTIN_DOMAIN: 'S-1-5-32',
	ADMINISTRATORS: 'S-1-5-32-544',
	USERS: 'S-1-5-32-545',
	GUESTS: 'S-1-5-32-546',
	INTEGRITY_UNTRUSTED: 'S-1-16-0',
	INTEGRITY_LOW: 'S-1-16-4096',
	INTEGRITY_MEDIUM: 'S-1-16-8192',
	INTEGRITY_HIGH: 'S-1-16-12288',
	INTEGRITY_SYSTEM: 'S-1-16-16384',
} as const;

export const DEFAULT_MACHINE_DOMAIN_SID = 'S-1-5-21-3623811015-3361044348-30300820';

export const SidNameUse = {
	SidTypeUser: 1,
	SidTypeGroup: 2,
	SidTypeDomain: 3,
	SidTypeAlias: 4,
	SidTypeWellKnownGroup: 5,
	SidTypeDeletedAccount: 6,
	SidTypeInvalid: 7,
	SidTypeUnknown: 8,
} as const;

export type SidNameUseCode = (typeof SidNameUse)[keyof typeof SidNameUse];

export type PrivilegeName =
	| 'SeDebugPrivilege'
	| 'SeShutdownPrivilege'
	| 'SeBackupPrivilege'
	| 'SeRestorePrivilege'
	| 'SeSecurityPrivilege'
	| 'SeTakeOwnershipPrivilege'
	| 'SeLoadDriverPrivilege'
	| 'SeSystemtimePrivilege'
	| 'SeImpersonatePrivilege'
	| 'SeAssignPrimaryTokenPrivilege'
	| 'SeChangeNotifyPrivilege'
	| 'SeIncreaseQuotaPrivilege'
	| 'SeTcbPrivilege';

export const PrivilegeAttributes = {
	SE_PRIVILEGE_DISABLED: 0x00000000,
	SE_PRIVILEGE_ENABLED_BY_DEFAULT: 0x00000001,
	SE_PRIVILEGE_ENABLED: 0x00000002,
} as const;

export const GroupAttributes = {
	SE_GROUP_MANDATORY: 0x00000001,
	SE_GROUP_ENABLED_BY_DEFAULT: 0x00000002,
	SE_GROUP_ENABLED: 0x00000004,
	SE_GROUP_OWNER: 0x00000008,
	SE_GROUP_USE_FOR_DENY_ONLY: 0x00000010,
	SE_GROUP_INTEGRITY: 0x00000020,
	SE_GROUP_INTEGRITY_ENABLED: 0x00000040,
} as const;

export const TokenInformationClass = {
	TokenUser: 1,
	TokenGroups: 2,
	TokenPrivileges: 3,
	TokenOwner: 4,
	TokenPrimaryGroup: 5,
	TokenType: 8,
	TokenElevationType: 18,
	TokenElevation: 20,
	TokenIntegrityLevel: 25,
} as const;

export type TokenInformationClassCode =
	(typeof TokenInformationClass)[keyof typeof TokenInformationClass];

export const LogonType = {
	LOGON32_LOGON_INTERACTIVE: 2,
	LOGON32_LOGON_NETWORK: 3,
	LOGON32_LOGON_BATCH: 4,
	LOGON32_LOGON_SERVICE: 5,
} as const;

export type LogonTypeCode = (typeof LogonType)[keyof typeof LogonType];

export const LsaPolicyAccess = {
	POLICY_VIEW_LOCAL_INFORMATION: 0x0001,
	POLICY_LOOKUP_NAMES: 0x0800,
	POLICY_ALL_ACCESS: 0x000f0fff,
} as const;

export type LsaPolicyHandle = number;
export type TokenHandle = number;

export interface SidAndAttributes {
	sid: string;
	attributes: number;
}

export interface LuidAndAttributes {
	luid: number;
	name: PrivilegeName;
	attributes: number;
}

export interface TokenUser {
	user: SidAndAttributes;
}

export interface TokenGroups {
	groupCount: number;
	groups: SidAndAttributes[];
}

export interface TokenPrivileges {
	privilegeCount: number;
	privileges: LuidAndAttributes[];
}

export interface TokenOwner {
	owner: string;
}

export interface TokenPrimaryGroup {
	primaryGroup: string;
}

export interface TokenElevation {
	tokenIsElevated: boolean;
}

export interface TokenIntegrityLevel {
	label: SidAndAttributes;
}

export type TokenInfoValue =
	| TokenUser
	| TokenGroups
	| TokenPrivileges
	| TokenOwner
	| TokenPrimaryGroup
	| TokenElevation
	| TokenIntegrityLevel
	| { tokenType: 'Primary' | 'Impersonation' }
	| { elevationType: 'Default' | 'Full' | 'Limited' };

export interface AccessToken {
	handle: TokenHandle;
	logonSessionId: string;
	username: string;
	domain: string;
	logonType: LogonTypeCode;
	tokenType: 'Primary' | 'Impersonation';
	user: TokenUser;
	groups: TokenGroups;
	privileges: TokenPrivileges;
	owner: string;
	primaryGroup: string;
	integrityLevel: string;
	elevated: boolean;
	createdAt: number;
}

export interface LsaAccountEntry {
	sid: string;
	name: string;
	domain: string;
	use: SidNameUseCode;
	password: string | null;
	groups: string[];
	privileges: Array<{ name: PrivilegeName; enabled: boolean }>;
	integrityLevel: string;
	elevated: boolean;
}

export interface LsaTranslatedSid {
	query: string;
	sid: string | null;
	domain: string | null;
	use: SidNameUseCode;
}

export interface LsaTranslatedName {
	sid: string;
	name: string | null;
	domain: string | null;
	use: SidNameUseCode;
}

export interface LsaResult<T> {
	ok: boolean;
	status: NtStatusCode;
	value?: T;
}

export interface RegisterUserOptions {
	password?: string;
	isAdmin?: boolean;
	groups?: string[];
	privileges?: Array<{ name: PrivilegeName; enabled: boolean }>;
	rid?: number;
}

export interface LocalSecurityAuthorityOptions {
	machineName?: string;
	machineDomainSid?: string;
	defaultUsername?: string;
	defaultPassword?: string;
}

const PRIVILEGE_LUIDS: Record<PrivilegeName, number> = {
	SeAssignPrimaryTokenPrivilege: 3,
	SeIncreaseQuotaPrivilege: 5,
	SeTcbPrivilege: 7,
	SeSecurityPrivilege: 8,
	SeTakeOwnershipPrivilege: 9,
	SeLoadDriverPrivilege: 10,
	SeSystemtimePrivilege: 12,
	SeBackupPrivilege: 17,
	SeRestorePrivilege: 18,
	SeShutdownPrivilege: 19,
	SeDebugPrivilege: 20,
	SeChangeNotifyPrivilege: 23,
	SeImpersonatePrivilege: 29,
};

function makePrivilegeEntry(name: PrivilegeName, enabled: boolean): LuidAndAttributes {
	return {
		luid: PRIVILEGE_LUIDS[name],
		name,
		attributes: enabled
			? PrivilegeAttributes.SE_PRIVILEGE_ENABLED | PrivilegeAttributes.SE_PRIVILEGE_ENABLED_BY_DEFAULT
			: PrivilegeAttributes.SE_PRIVILEGE_DISABLED,
	};
}

export class LocalSecurityAuthority {
	readonly machineName: string;
	readonly machineDomainSid: string;
	readonly interactiveUserSid: string;
	private readonly accountsBySid = new Map<string, LsaAccountEntry>();
	private readonly accountsByName = new Map<string, LsaAccountEntry>();
	private readonly policyHandles = new Map<LsaPolicyHandle, number>();
	private readonly tokens = new Map<TokenHandle, AccessToken>();
	private nextPolicyHandle: LsaPolicyHandle = 0x200;
	private nextTokenHandle: TokenHandle = 0x400;
	private nextLogonSession = 0x10000;
	private nextUserRid = 1001;

	constructor(options: LocalSecurityAuthorityOptions = {}) {
		this.machineName = (options.machineName ?? 'VIBEOS-PC').toUpperCase();
		this.machineDomainSid = options.machineDomainSid ?? DEFAULT_MACHINE_DOMAIN_SID;
		this.interactiveUserSid = `${this.machineDomainSid}-1000`;
		this.seedWellKnownAccounts(options.defaultUsername ?? 'user', options.defaultPassword ?? '');
	}

	private indexAccount(entry: LsaAccountEntry): void {
		this.accountsBySid.set(entry.sid.toUpperCase(), entry);
		this.accountsByName.set(entry.name.toLowerCase(), entry);
		if (entry.domain) {
			this.accountsByName.set(`${entry.domain}\\${entry.name}`.toLowerCase(), entry);
		}
	}

	private seedWellKnownAccounts(defaultUsername: string, defaultPassword: string): void {
		const defaultGroups: LsaAccountEntry[] = [
			{
				sid: WellKnownSids.EVERYONE,
				name: 'Everyone',
				domain: '',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_MEDIUM,
				elevated: false,
			},
			{
				sid: WellKnownSids.INTERACTIVE,
				name: 'INTERACTIVE',
				domain: 'NT AUTHORITY',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_MEDIUM,
				elevated: false,
			},
			{
				sid: WellKnownSids.SERVICE,
				name: 'SERVICE',
				domain: 'NT AUTHORITY',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_HIGH,
				elevated: false,
			},
			{
				sid: WellKnownSids.AUTHENTICATED_USERS,
				name: 'Authenticated Users',
				domain: 'NT AUTHORITY',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_MEDIUM,
				elevated: false,
			},
			{
				sid: WellKnownSids.SYSTEM,
				name: 'SYSTEM',
				domain: 'NT AUTHORITY',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [
					WellKnownSids.ADMINISTRATORS,
					WellKnownSids.AUTHENTICATED_USERS,
					WellKnownSids.EVERYONE,
				],
				privileges: [
					{ name: 'SeDebugPrivilege', enabled: true },
					{ name: 'SeShutdownPrivilege', enabled: true },
					{ name: 'SeBackupPrivilege', enabled: true },
					{ name: 'SeRestorePrivilege', enabled: true },
					{ name: 'SeSecurityPrivilege', enabled: true },
					{ name: 'SeTakeOwnershipPrivilege', enabled: true },
					{ name: 'SeLoadDriverPrivilege', enabled: true },
					{ name: 'SeSystemtimePrivilege', enabled: true },
					{ name: 'SeImpersonatePrivilege', enabled: true },
					{ name: 'SeAssignPrimaryTokenPrivilege', enabled: true },
					{ name: 'SeChangeNotifyPrivilege', enabled: true },
					{ name: 'SeIncreaseQuotaPrivilege', enabled: true },
					{ name: 'SeTcbPrivilege', enabled: true },
				],
				integrityLevel: WellKnownSids.INTEGRITY_SYSTEM,
				elevated: true,
			},
			{
				sid: WellKnownSids.LOCAL_SERVICE,
				name: 'LOCAL SERVICE',
				domain: 'NT AUTHORITY',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [
					WellKnownSids.USERS,
					WellKnownSids.SERVICE,
					WellKnownSids.AUTHENTICATED_USERS,
					WellKnownSids.EVERYONE,
				],
				privileges: [
					{ name: 'SeChangeNotifyPrivilege', enabled: true },
					{ name: 'SeImpersonatePrivilege', enabled: true },
					{ name: 'SeShutdownPrivilege', enabled: false },
				],
				integrityLevel: WellKnownSids.INTEGRITY_SYSTEM,
				elevated: false,
			},
			{
				sid: WellKnownSids.NETWORK_SERVICE,
				name: 'NETWORK SERVICE',
				domain: 'NT AUTHORITY',
				use: SidNameUse.SidTypeWellKnownGroup,
				password: null,
				groups: [
					WellKnownSids.USERS,
					WellKnownSids.SERVICE,
					WellKnownSids.AUTHENTICATED_USERS,
					WellKnownSids.EVERYONE,
				],
				privileges: [
					{ name: 'SeChangeNotifyPrivilege', enabled: true },
					{ name: 'SeImpersonatePrivilege', enabled: true },
					{ name: 'SeAssignPrimaryTokenPrivilege', enabled: false },
				],
				integrityLevel: WellKnownSids.INTEGRITY_SYSTEM,
				elevated: false,
			},
			{
				sid: WellKnownSids.ADMINISTRATORS,
				name: 'Administrators',
				domain: 'BUILTIN',
				use: SidNameUse.SidTypeAlias,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_HIGH,
				elevated: true,
			},
			{
				sid: WellKnownSids.USERS,
				name: 'Users',
				domain: 'BUILTIN',
				use: SidNameUse.SidTypeAlias,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_MEDIUM,
				elevated: false,
			},
			{
				sid: WellKnownSids.GUESTS,
				name: 'Guests',
				domain: 'BUILTIN',
				use: SidNameUse.SidTypeAlias,
				password: null,
				groups: [],
				privileges: [],
				integrityLevel: WellKnownSids.INTEGRITY_LOW,
				elevated: false,
			},
			{
				sid: `${this.machineDomainSid}-500`,
				name: 'Administrator',
				domain: this.machineName,
				use: SidNameUse.SidTypeUser,
				password: '',
				groups: [
					WellKnownSids.ADMINISTRATORS,
					WellKnownSids.USERS,
					WellKnownSids.INTERACTIVE,
					WellKnownSids.AUTHENTICATED_USERS,
					WellKnownSids.EVERYONE,
				],
				privileges: [
					{ name: 'SeDebugPrivilege', enabled: true },
					{ name: 'SeShutdownPrivilege', enabled: true },
					{ name: 'SeBackupPrivilege', enabled: true },
					{ name: 'SeRestorePrivilege', enabled: true },
					{ name: 'SeSecurityPrivilege', enabled: true },
					{ name: 'SeTakeOwnershipPrivilege', enabled: true },
					{ name: 'SeLoadDriverPrivilege', enabled: true },
					{ name: 'SeChangeNotifyPrivilege', enabled: true },
				],
				integrityLevel: WellKnownSids.INTEGRITY_HIGH,
				elevated: true,
			},
			{
				sid: `${this.machineDomainSid}-501`,
				name: 'Guest',
				domain: this.machineName,
				use: SidNameUse.SidTypeUser,
				password: '',
				groups: [WellKnownSids.GUESTS, WellKnownSids.EVERYONE],
				privileges: [{ name: 'SeChangeNotifyPrivilege', enabled: true }],
				integrityLevel: WellKnownSids.INTEGRITY_LOW,
				elevated: false,
			},
		];

		for (const entry of defaultGroups) {
			this.indexAccount(entry);
		}

		// Also register LocalSystem / LocalService / NetworkService compact aliases.
		const systemEntry = this.accountsBySid.get(WellKnownSids.SYSTEM);
		const localSvcEntry = this.accountsBySid.get(WellKnownSids.LOCAL_SERVICE);
		const netSvcEntry = this.accountsBySid.get(WellKnownSids.NETWORK_SERVICE);
		if (systemEntry) this.accountsByName.set('localsystem', systemEntry);
		if (localSvcEntry) {
			this.accountsByName.set('localservice', localSvcEntry);
			this.accountsByName.set('nt authority\\localservice', localSvcEntry);
		}
		if (netSvcEntry) {
			this.accountsByName.set('networkservice', netSvcEntry);
			this.accountsByName.set('nt authority\\networkservice', netSvcEntry);
		}

		this.registerUser(defaultUsername, {
			password: defaultPassword,
			isAdmin: true,
			rid: 1000,
		});
	}

	registerUser(username: string, options: RegisterUserOptions = {}): LsaAccountEntry {
		const isAdmin = options.isAdmin ?? false;
		const rid = options.rid ?? this.nextUserRid++;
		const sid = `${this.machineDomainSid}-${rid}`;
		const groups = options.groups
			? [...options.groups]
			: isAdmin
				? [
						WellKnownSids.ADMINISTRATORS,
						WellKnownSids.USERS,
						WellKnownSids.INTERACTIVE,
						WellKnownSids.AUTHENTICATED_USERS,
						WellKnownSids.EVERYONE,
					]
				: [
						WellKnownSids.USERS,
						WellKnownSids.INTERACTIVE,
						WellKnownSids.AUTHENTICATED_USERS,
						WellKnownSids.EVERYONE,
					];

		const privileges: Array<{ name: PrivilegeName; enabled: boolean }> = options.privileges
			? [...options.privileges]
			: isAdmin
				? [
						{ name: 'SeDebugPrivilege', enabled: false },
						{ name: 'SeShutdownPrivilege', enabled: true },
						{ name: 'SeBackupPrivilege', enabled: false },
						{ name: 'SeRestorePrivilege', enabled: false },
						{ name: 'SeChangeNotifyPrivilege', enabled: true },
					]
				: [
						{ name: 'SeShutdownPrivilege', enabled: true },
						{ name: 'SeChangeNotifyPrivilege', enabled: true },
					];

		const entry: LsaAccountEntry = {
			sid,
			name: username,
			domain: this.machineName,
			use: SidNameUse.SidTypeUser,
			password: options.password ?? '',
			groups,
			privileges,
			integrityLevel: isAdmin ? WellKnownSids.INTEGRITY_HIGH : WellKnownSids.INTEGRITY_MEDIUM,
			elevated: isAdmin,
		};
		this.indexAccount(entry);
		return entry;
	}

	lsaOpenPolicy(
		_systemName: string | null = null,
		desiredAccess: number = LsaPolicyAccess.POLICY_ALL_ACCESS,
	): LsaResult<LsaPolicyHandle> {
		const handle = this.nextPolicyHandle;
		this.nextPolicyHandle += 4;
		this.policyHandles.set(handle, desiredAccess);
		return { ok: true, status: NtStatus.STATUS_SUCCESS, value: handle };
	}

	lsaClose(policyHandle: LsaPolicyHandle): boolean {
		return this.policyHandles.delete(policyHandle);
	}

	lsaLookupNames(
		policyHandle: LsaPolicyHandle,
		names: string[],
	): LsaResult<LsaTranslatedSid[]> {
		const access = this.policyHandles.get(policyHandle);
		if (access == null) {
			return { ok: false, status: NtStatus.STATUS_INVALID_HANDLE };
		}
		if ((access & LsaPolicyAccess.POLICY_LOOKUP_NAMES) === 0) {
			return { ok: false, status: NtStatus.STATUS_ACCESS_DENIED };
		}

		const results: LsaTranslatedSid[] = names.map((raw) => {
			const normalized = raw.trim().toLowerCase();
			const entry = this.accountsByName.get(normalized);
			if (!entry) {
				return {
					query: raw,
					sid: null,
					domain: null,
					use: SidNameUse.SidTypeUnknown,
				};
			}
			return {
				query: raw,
				sid: entry.sid,
				domain: entry.domain,
				use: entry.use,
			};
		});

		const anyFound = results.some((r) => r.sid !== null);
		return {
			ok: anyFound,
			status: anyFound ? NtStatus.STATUS_SUCCESS : NtStatus.STATUS_OBJECT_NAME_NOT_FOUND,
			value: results,
		};
	}

	lsaLookupSids(
		policyHandle: LsaPolicyHandle,
		sids: string[],
	): LsaResult<LsaTranslatedName[]> {
		const access = this.policyHandles.get(policyHandle);
		if (access == null) {
			return { ok: false, status: NtStatus.STATUS_INVALID_HANDLE };
		}
		if ((access & LsaPolicyAccess.POLICY_LOOKUP_NAMES) === 0) {
			return { ok: false, status: NtStatus.STATUS_ACCESS_DENIED };
		}

		const results: LsaTranslatedName[] = sids.map((rawSid) => {
			const entry = this.accountsBySid.get(rawSid.trim().toUpperCase());
			if (!entry) {
				return {
					sid: rawSid,
					name: null,
					domain: null,
					use: SidNameUse.SidTypeUnknown,
				};
			}
			return {
				sid: entry.sid,
				name: entry.name,
				domain: entry.domain,
				use: entry.use,
			};
		});

		const anyFound = results.some((r) => r.name !== null);
		return {
			ok: anyFound,
			status: anyFound ? NtStatus.STATUS_SUCCESS : NtStatus.STATUS_OBJECT_NAME_NOT_FOUND,
			value: results,
		};
	}

	private buildAccessToken(account: LsaAccountEntry, logonType: LogonTypeCode): AccessToken {
		const handle = this.nextTokenHandle;
		this.nextTokenHandle += 4;
		const sessionNum = this.nextLogonSession++;
		const logonSessionId = `0x${sessionNum.toString(16)}`;

		const groupEntries: SidAndAttributes[] = account.groups.map((sid) => {
			const isAdminGroup = sid === WellKnownSids.ADMINISTRATORS;
			return {
				sid,
				attributes:
					GroupAttributes.SE_GROUP_MANDATORY |
					GroupAttributes.SE_GROUP_ENABLED_BY_DEFAULT |
					GroupAttributes.SE_GROUP_ENABLED |
					(isAdminGroup ? GroupAttributes.SE_GROUP_OWNER : 0),
			};
		});

		const privilegeEntries = account.privileges.map((p) => makePrivilegeEntry(p.name, p.enabled));
		const owner = account.groups.includes(WellKnownSids.ADMINISTRATORS)
			? WellKnownSids.ADMINISTRATORS
			: account.sid;
		const primaryGroup = account.groups[0] ?? WellKnownSids.USERS;

		const token: AccessToken = {
			handle,
			logonSessionId,
			username: account.name,
			domain: account.domain || this.machineName,
			logonType,
			tokenType: 'Primary',
			user: {
				user: { sid: account.sid, attributes: 0 },
			},
			groups: {
				groupCount: groupEntries.length,
				groups: groupEntries,
			},
			privileges: {
				privilegeCount: privilegeEntries.length,
				privileges: privilegeEntries,
			},
			owner,
			primaryGroup,
			integrityLevel: account.integrityLevel,
			elevated: account.elevated,
			createdAt: Date.now(),
		};

		this.tokens.set(handle, token);
		return token;
	}

	logonUser(
		username: string,
		domain: string | null,
		password: string,
		logonType: LogonTypeCode = LogonType.LOGON32_LOGON_INTERACTIVE,
	): LsaResult<{ tokenHandle: TokenHandle; token: AccessToken }> {
		const cleanUser = username.trim();
		const cleanDomain = domain?.trim() ?? '';
		const lookupKey =
			cleanDomain && cleanDomain !== '.'
				? `${cleanDomain}\\${cleanUser}`.toLowerCase()
				: cleanUser.toLowerCase();

		const account = this.accountsByName.get(lookupKey) ?? this.accountsByName.get(cleanUser.toLowerCase());
		if (!account || account.use !== SidNameUse.SidTypeUser) {
			return { ok: false, status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}
		if (
			cleanDomain &&
			cleanDomain !== '.' &&
			account.domain.toLowerCase() !== cleanDomain.toLowerCase()
		) {
			return { ok: false, status: NtStatus.STATUS_ACCESS_DENIED };
		}
		if (account.password !== null && account.password !== password) {
			return { ok: false, status: NtStatus.STATUS_ACCESS_DENIED };
		}

		const token = this.buildAccessToken(account, logonType);
		return {
			ok: true,
			status: NtStatus.STATUS_SUCCESS,
			value: { tokenHandle: token.handle, token },
		};
	}

	createServiceToken(
		accountSid: string,
	): LsaResult<{ tokenHandle: TokenHandle; token: AccessToken }> {
		const account = this.accountsBySid.get(accountSid.trim().toUpperCase());
		if (!account) {
			return { ok: false, status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}
		const token = this.buildAccessToken(account, LogonType.LOGON32_LOGON_SERVICE);
		return {
			ok: true,
			status: NtStatus.STATUS_SUCCESS,
			value: { tokenHandle: token.handle, token },
		};
	}

	checkTokenMembership(tokenHandle: TokenHandle, sidToCheck: string): LsaResult<boolean> {
		const token = this.tokens.get(tokenHandle);
		if (!token) {
			return { ok: false, status: NtStatus.STATUS_INVALID_HANDLE };
		}
		const target = sidToCheck.trim().toUpperCase();
		if (token.user.user.sid.toUpperCase() === target) {
			return { ok: true, status: NtStatus.STATUS_SUCCESS, value: true };
		}
		const isMember = token.groups.groups.some(
			(g) =>
				g.sid.toUpperCase() === target &&
				(g.attributes & GroupAttributes.SE_GROUP_ENABLED) !== 0 &&
				(g.attributes & GroupAttributes.SE_GROUP_USE_FOR_DENY_ONLY) === 0,
		);
		return { ok: true, status: NtStatus.STATUS_SUCCESS, value: isMember };
	}

	getTokenInformation(
		tokenHandle: TokenHandle,
		infoClass: TokenInformationClassCode,
	): LsaResult<TokenInfoValue> {
		const token = this.tokens.get(tokenHandle);
		if (!token) {
			return { ok: false, status: NtStatus.STATUS_INVALID_HANDLE };
		}

		switch (infoClass) {
			case TokenInformationClass.TokenUser:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: { user: { ...token.user.user } },
				};
			case TokenInformationClass.TokenGroups:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: {
						groupCount: token.groups.groupCount,
						groups: token.groups.groups.map((g) => ({ ...g })),
					},
				};
			case TokenInformationClass.TokenPrivileges:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: {
						privilegeCount: token.privileges.privilegeCount,
						privileges: token.privileges.privileges.map((p) => ({ ...p })),
					},
				};
			case TokenInformationClass.TokenOwner:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: { owner: token.owner },
				};
			case TokenInformationClass.TokenPrimaryGroup:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: { primaryGroup: token.primaryGroup },
				};
			case TokenInformationClass.TokenType:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: { tokenType: token.tokenType },
				};
			case TokenInformationClass.TokenElevation:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: { tokenIsElevated: token.elevated },
				};
			case TokenInformationClass.TokenElevationType:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: { elevationType: token.elevated ? 'Full' : 'Default' },
				};
			case TokenInformationClass.TokenIntegrityLevel:
				return {
					ok: true,
					status: NtStatus.STATUS_SUCCESS,
					value: {
						label: {
							sid: token.integrityLevel,
							attributes:
								GroupAttributes.SE_GROUP_INTEGRITY | GroupAttributes.SE_GROUP_INTEGRITY_ENABLED,
						},
					},
				};
			default:
				return { ok: false, status: NtStatus.STATUS_INVALID_PARAMETER };
		}
	}

	adjustTokenPrivilege(
		tokenHandle: TokenHandle,
		privilegeName: PrivilegeName,
		enable: boolean,
	): LsaResult<boolean> {
		const token = this.tokens.get(tokenHandle);
		if (!token) {
			return { ok: false, status: NtStatus.STATUS_INVALID_HANDLE };
		}
		const priv = token.privileges.privileges.find((p) => p.name === privilegeName);
		if (!priv) {
			return { ok: false, status: NtStatus.STATUS_OBJECT_NAME_NOT_FOUND };
		}
		priv.attributes = enable
			? priv.attributes | PrivilegeAttributes.SE_PRIVILEGE_ENABLED
			: priv.attributes & ~PrivilegeAttributes.SE_PRIVILEGE_ENABLED;
		return { ok: true, status: NtStatus.STATUS_SUCCESS, value: enable };
	}

	getToken(tokenHandle: TokenHandle): AccessToken | null {
		return this.tokens.get(tokenHandle) ?? null;
	}

	closeToken(tokenHandle: TokenHandle): boolean {
		return this.tokens.delete(tokenHandle);
	}

	listAccounts(): LsaAccountEntry[] {
		return [...this.accountsBySid.values()];
	}
}
