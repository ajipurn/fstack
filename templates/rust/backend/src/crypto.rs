//! Provider keys at rest: AES-256-GCM, with the owning row's id as associated data, so a
//! ciphertext copied onto another row does not decrypt. Blob: base64url("v1" + nonce(12) +
//! ciphertext + tag), the layout the default and TypeScript templates use.

use std::path::{Path, PathBuf};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::Context;
use axum::http::StatusCode;
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE_NO_PAD};

use crate::config::{Config, Environment};
use crate::error::ApiError;

const VERSION: &[u8; 2] = b"v1";

pub struct Cipher(Aes256Gcm);

impl Cipher {
    pub fn new(key: &[u8; 32]) -> Self {
        Self(Aes256Gcm::new(key.into()))
    }

    /// APP_ENCRYPTION_KEY, or outside production a key of this checkout's own in
    /// `backend/.data/encryption.key`, written the first time it is needed.
    pub fn from_config(config: &Config) -> anyhow::Result<Self> {
        if let Some(key) = &config.encryption_key {
            return Ok(Self::new(key));
        }
        anyhow::ensure!(
            config.environment != Environment::Production,
            "APP_ENCRYPTION_KEY is required in production"
        );
        let path = local_key_path();
        let key = read_or_create_key(&path).with_context(|| format!("couldn't read or write {}", path.display()))?;
        Ok(Self::new(&key))
    }

    pub fn encrypt(&self, plaintext: &str, owner: &str) -> String {
        let nonce: [u8; 12] = rand::random();
        let sealed = self
            .0
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: owner.as_bytes(),
                },
            )
            .expect("AES-GCM encrypts any message this size");
        let mut blob = Vec::with_capacity(2 + 12 + sealed.len());
        blob.extend_from_slice(VERSION);
        blob.extend_from_slice(&nonce);
        blob.extend_from_slice(&sealed);
        URL_SAFE_NO_PAD.encode(blob)
    }

    pub fn decrypt(&self, blob: &str, owner: &str) -> Result<String, ApiError> {
        let failed = || {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Stored credentials can't be decrypted. Restore the APP_ENCRYPTION_KEY they were saved with.",
            )
        };
        let data = URL_SAFE_NO_PAD
            .decode(blob.trim_end_matches('='))
            .map_err(|_| failed())?;
        if data.len() < 14 || &data[..2] != VERSION {
            return Err(failed());
        }
        let plain = self
            .0
            .decrypt(
                Nonce::from_slice(&data[2..14]),
                Payload {
                    msg: &data[14..],
                    aad: owner.as_bytes(),
                },
            )
            .map_err(|_| failed())?;
        String::from_utf8(plain).map_err(|_| failed())
    }
}

/// A 32-byte key written as hex, base64url or base64 (padding optional).
pub fn parse_key(raw: &str) -> Option<[u8; 32]> {
    let text = raw.trim();
    let hex = (text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| {
            (0..32)
                .map(|i| u8::from_str_radix(&text[i * 2..i * 2 + 2], 16).ok())
                .collect::<Option<Vec<u8>>>()
        })
        .flatten();
    let unpadded = text.trim_end_matches('=');
    hex.or_else(|| URL_SAFE_NO_PAD.decode(unpadded).ok())
        .or_else(|| STANDARD_NO_PAD.decode(unpadded).ok())
        .or_else(|| STANDARD.decode(text).ok())
        .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
}

/// "sk-proj-abc…wxyz" → "sk-••••wxyz": never more than 7 characters of the key.
pub fn hint(value: &str) -> String {
    let text = value.trim();
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= 10 {
        return "••••".into();
    }
    let head: String = chars[..3].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}••••{tail}")
}

/// `backend/.data/encryption.key` from the project root (where `bun run dev` starts the API),
/// `.data/encryption.key` from `backend/` (`cargo run`). Never committed: `.data/` is ignored.
fn local_key_path() -> PathBuf {
    let backend = if Path::new("backend/Cargo.toml").is_file() {
        Path::new("backend")
    } else {
        Path::new(".")
    };
    backend.join(".data").join("encryption.key")
}

/// The key file, private from its first byte (directory 0700, file 0600). When two processes
/// race to create it, the second reads the first one's key.
fn read_or_create_key(path: &Path) -> std::io::Result<[u8; 32]> {
    use std::io::Write;

    if !path.exists() {
        if let Some(dir) = path.parent() {
            let mut builder = std::fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
            builder.create(dir)?;
        }
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        match options.open(path) {
            Ok(mut file) => file.write_all(URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>()).as_bytes())?,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    let raw = std::fs::read_to_string(path)?;
    parse_key(&raw).ok_or_else(|| std::io::Error::other("the file doesn't hold a 32-byte key"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_secret_decrypts_only_on_its_own_row() {
        let cipher = Cipher::new(&[7; 32]);
        let blob = cipher.encrypt(r#"{"api_key":"sk-test"}"#, "row-1");
        assert_eq!(cipher.decrypt(&blob, "row-1").unwrap(), r#"{"api_key":"sk-test"}"#);
        assert!(cipher.decrypt(&blob, "row-2").is_err());
        assert!(Cipher::new(&[8; 32]).decrypt(&blob, "row-1").is_err());
        assert!(cipher.decrypt("not a blob", "row-1").is_err());
    }

    #[test]
    fn blobs_use_the_shared_layout() {
        let blob = Cipher::new(&[1; 32]).encrypt("x", "id");
        let data = URL_SAFE_NO_PAD.decode(blob).unwrap();
        assert_eq!(&data[..2], b"v1");
        // version, nonce, one byte of ciphertext, the 16-byte tag
        assert_eq!(data.len(), 2 + 12 + 1 + 16);
    }

    #[test]
    fn keys_parse_from_hex_and_base64() {
        let key = [0xab_u8; 32];
        assert_eq!(parse_key(&"ab".repeat(32)), Some(key));
        assert_eq!(parse_key(&URL_SAFE_NO_PAD.encode(key)), Some(key));
        assert_eq!(parse_key(&STANDARD.encode(key)), Some(key));
        assert_eq!(parse_key("too short"), None);
    }

    #[test]
    fn hints_show_at_most_seven_characters() {
        assert_eq!(hint("sk-proj-abcdefghijwxyz"), "sk-••••wxyz");
        assert_eq!(hint("short"), "••••");
    }
}
