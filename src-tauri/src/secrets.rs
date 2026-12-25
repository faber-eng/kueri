//! Password disimpan di Keychain: satu entri untuk database, dan satu lagi untuk SSH kalau dipakai.

use crate::error::AppError;
use keyring::Entry;

const SERVICE: &str = "dev.kueri.desktop";

/// Nama entri untuk password SSH atau passphrase private key.
pub fn ssh_key(connection_id: &str) -> String {
    format!("{connection_id}.ssh")
}

fn entry(connection_id: &str) -> Result<Entry, AppError> {
    Ok(Entry::new(SERVICE, connection_id)?)
}

pub fn get(connection_id: &str) -> Result<Option<String>, AppError> {
    match entry(connection_id)?.get_password() {
        Ok(password) => Ok(Some(password)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(error.into()),
    }
}

pub fn set(connection_id: &str, password: &str) -> Result<(), AppError> {
    if password.is_empty() {
        return delete(connection_id);
    }
    Ok(entry(connection_id)?.set_password(password)?)
}

pub fn delete(connection_id: &str) -> Result<(), AppError> {
    match entry(connection_id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "menulis ke Keychain sungguhan"]
    fn password_tersimpan_di_keychain() {
        let id = format!("tes-{}", uuid::Uuid::new_v4());
        assert_eq!(get(&id).unwrap(), None);
        set(&id, "rahasia").unwrap();
        assert_eq!(get(&id).unwrap().as_deref(), Some("rahasia"));
        delete(&id).unwrap();
        assert_eq!(get(&id).unwrap(), None);
        delete(&id).unwrap();
    }
}
