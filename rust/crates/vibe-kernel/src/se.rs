//! NT Security Reference Monitor (`Se*`) top-level re-export and tests.
//!
//! Provides `Sid`, `Ace`, `Acl`, `SecurityDescriptor`, `AccessToken`,
//! `SecurityImpersonationLevel`, `se_access_check`, `se_single_privilege_check`,
//! and `se_privilege_check`.

pub use crate::nt::se_ps_po::security::*;

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn se_single_privilege_check_enforces_kernel_mode_and_impersonation_level() {
		let user_sid = Sid::from_sddl("S-1-5-21-100-200-300-1001").unwrap();
		let mut admin = AccessToken::administrator(user_sid);

		// SeDebugPrivilege is present on admin token but disabled by default.
		assert!(!se_single_privilege_check(Privilege::SeDebugPrivilege, &admin, false));
		// Kernel mode bypasses privilege checks.
		assert!(se_single_privilege_check(Privilege::SeDebugPrivilege, &admin, true));

		// Enabling the privilege makes user-mode check pass.
		assert!(admin.enable_privilege(Privilege::SeDebugPrivilege));
		assert!(se_single_privilege_check(Privilege::SeDebugPrivilege, &admin, false));

		// Identification-level impersonation token cannot pass privilege checks.
		let id_tok = admin
			.duplicate(
				TokenType::Impersonation(SecurityImpersonationLevel::Identification),
				99,
			)
			.unwrap();
		assert!(!se_single_privilege_check(Privilege::SeDebugPrivilege, &id_tok, false));

		// Impersonation-level token passes.
		let imp_tok = admin
			.duplicate(
				TokenType::Impersonation(SecurityImpersonationLevel::Impersonation),
				100,
			)
			.unwrap();
		assert!(se_single_privilege_check(Privilege::SeDebugPrivilege, &imp_tok, false));

		// Multi-privilege check (any vs all).
		assert!(se_privilege_check(
			&[Privilege::SeDebugPrivilege, Privilege::SeTcbPrivilege],
			false,
			&admin,
			false
		));
		assert!(!se_privilege_check(
			&[Privilege::SeDebugPrivilege, Privilege::SeTcbPrivilege],
			true,
			&admin,
			false
		));
	}
}
