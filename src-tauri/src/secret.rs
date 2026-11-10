//! Platform-specific at-rest encryption for secrets stored in SQLite
//! (Astro API credentials).
//!
//! - Windows: DPAPI (current-user scope) — see `dpapi.rs`.
//! - macOS:   AES-256-GCM with a random per-install key held in the user's
//!            login Keychain. Blob layout: `nonce (12 bytes) || ciphertext+tag`.
//!
//! In both cases only the same OS user on the same machine can decrypt, so a
//! database copied to another machine will need its Astro credentials re-entered.

#[cfg(windows)]
pub use crate::dpapi::{decrypt, encrypt};

#[cfg(target_os = "macos")]
pub use self::mac::{decrypt, encrypt};

#[cfg(target_os = "macos")]
mod mac {
    use aes_gcm::aead::{Aead, AeadCore, KeyInit, OsRng};
    use aes_gcm::{Aes256Gcm, Key, Nonce};
    use security_framework::passwords::{get_generic_password, set_generic_password};
    use zeroize::Zeroizing;

    const SERVICE: &str = "com.chowhound.jackie-pos";
    const ACCOUNT: &str = "secret-encryption-key";
    const NONCE_LEN: usize = 12;

    /// Load the AES key from the Keychain, creating and storing one on first use.
    fn key() -> Result<Zeroizing<Vec<u8>>, String> {
        if let Ok(existing) = get_generic_password(SERVICE, ACCOUNT) {
            if existing.len() == 32 {
                return Ok(Zeroizing::new(existing));
            }
        }
        let fresh = Aes256Gcm::generate_key(OsRng);
        set_generic_password(SERVICE, ACCOUNT, fresh.as_slice())
            .map_err(|e| format!("Keychain write failed: {e}"))?;
        Ok(Zeroizing::new(fresh.to_vec()))
    }

    fn cipher() -> Result<Aes256Gcm, String> {
        let k = key()?;
        Ok(Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&k)))
    }

    pub fn encrypt(plaintext: &[u8]) -> Result<Vec<u8>, String> {
        let nonce = Aes256Gcm::generate_nonce(&mut OsRng);
        let ct = cipher()?
            .encrypt(&nonce, plaintext)
            .map_err(|_| "Encryption failed".to_string())?;
        let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    pub fn decrypt(blob: &[u8]) -> Result<Vec<u8>, String> {
        if blob.len() < NONCE_LEN {
            return Err("Encrypted value is corrupt".to_string());
        }
        let (nonce, ct) = blob.split_at(NONCE_LEN);
        cipher()?
            .decrypt(Nonce::from_slice(nonce), ct)
            .map_err(|_| {
                "Could not decrypt stored credentials (they may have been saved on \
                 another machine). Please re-enter Astro credentials."
                    .to_string()
            })
    }
}
