// sechost.dll and cryptsp.dll: Windows 7 moved the service control, SID string,
// trace and credential calls into sechost and the CryptoAPI provider calls into
// cryptsp, with advapi32 forwarding to them. Here the work stays in advapi32, so
// a program that imports the new DLLs directly is forwarded back.

import { def, defForward } from './apiCoverageCore';

const SECHOST_FROM_ADVAPI32 = [
	'OpenSCManagerW', 'OpenSCManagerA', 'OpenServiceW', 'OpenServiceA', 'CloseServiceHandle', 'StartServiceW',
	'StartServiceA', 'ControlService', 'ControlServiceExW', 'QueryServiceStatus', 'QueryServiceStatusEx',
	'QueryServiceConfigW', 'QueryServiceConfigA', 'QueryServiceConfig2W', 'QueryServiceConfig2A',
	'ChangeServiceConfigW', 'ChangeServiceConfigA', 'ChangeServiceConfig2W', 'ChangeServiceConfig2A',
	'CreateServiceW', 'CreateServiceA', 'DeleteService', 'EnumServicesStatusExW', 'EnumServicesStatusExA',
	'EnumDependentServicesW', 'EnumServicesStatusW', 'RegisterServiceCtrlHandlerW',
	'RegisterServiceCtrlHandlerExW', 'SetServiceStatus', 'StartServiceCtrlDispatcherW',
	'StartServiceCtrlDispatcherA', 'NotifyServiceStatusChangeW', 'NotifyServiceStatusChangeA',
	'QueryServiceObjectSecurity', 'SetServiceObjectSecurity', 'LockServiceDatabase', 'UnlockServiceDatabase',
	'GetServiceDisplayNameW', 'GetServiceKeyNameW', 'ConvertSidToStringSidW', 'ConvertStringSidToSidW',
	'ConvertSecurityDescriptorToStringSecurityDescriptorW',
	'ConvertStringSecurityDescriptorToSecurityDescriptorW', 'OpenTraceW', 'ProcessTrace', 'CloseTrace',
	'StartTraceW', 'ControlTraceW', 'EnableTraceEx2', 'EnableTraceEx', 'QueryAllTracesW', 'StopTraceW',
	'TraceSetInformation', 'CredReadW', 'CredWriteW', 'CredFree', 'CredDeleteW', 'CredEnumerateW',
	'CredReadDomainCredentialsW', 'CredGetTargetInfoW', 'CredIsMarshaledCredentialW', 'AuditQuerySystemPolicy',
	'AuditFree', 'I_ScSetServiceBitsW',
];
for (const fn of SECHOST_FROM_ADVAPI32) defForward('sechost.dll', fn, 'advapi32.dll', fn);

const CRYPTSP_FROM_ADVAPI32 = [
	'CryptAcquireContextA', 'CryptAcquireContextW', 'CryptReleaseContext', 'CryptCreateHash', 'CryptHashData',
	'CryptGetHashParam', 'CryptDestroyHash', 'CryptGenRandom', 'CryptDeriveKey', 'CryptDestroyKey',
	'CryptEncrypt', 'CryptDecrypt', 'CryptExportKey', 'CryptImportKey', 'CryptGenKey', 'CryptGetKeyParam',
	'CryptSetKeyParam', 'CryptGetProvParam', 'CryptSetProvParam', 'CryptSignHashW', 'CryptVerifySignatureW',
	'CryptDuplicateHash', 'CryptDuplicateKey', 'CryptHashSessionKey', 'CryptContextAddRef',
	'CryptEnumProvidersW', 'CryptGetDefaultProviderW', 'CryptGetUserKey', 'CryptSetHashParam', 'CryptSignHashA',
	'CryptVerifySignatureA', 'CryptEnumProvidersA', 'CryptGetDefaultProviderA', 'SystemFunction036',
];
for (const fn of CRYPTSP_FROM_ADVAPI32) defForward('cryptsp.dll', fn, 'advapi32.dll', fn);

// the Local forms are the advapi32 calls with no system name
for (const [local, full, argc] of [
	['LookupAccountSidLocalW', 'LookupAccountSidW', 6],
	['LookupAccountSidLocalA', 'LookupAccountSidA', 6],
	['LookupAccountNameLocalW', 'LookupAccountNameW', 6],
	['LookupAccountNameLocalA', 'LookupAccountNameA', 6],
] as const) {
	def(['sechost.dll', 'advapi32.dll'], local, argc, async (c) =>
		c.ret(await c.callHle('advapi32.dll', full, [0, ...[0, 1, 2, 3, 4, 5].map((i) => c.arg(i))]))
	);
}
