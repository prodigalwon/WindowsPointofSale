//! Thin safe wrappers around Windows DPAPI.
//!
//! `CryptProtectData`   — encrypts plaintext bytes tied to the current Windows user.
//! `CryptUnprotectData` — decrypts a blob produced by the above.
//!
//! Only the same Windows user account on the same machine can decrypt.
//! Store the returned ciphertext as a BLOB in SQLite.

use std::ffi::c_void;
use std::ptr;

// ---------------------------------------------------------------------------
// Raw FFI declarations
// ---------------------------------------------------------------------------

/// Win32 DATA_BLOB (aka CRYPT_INTEGER_BLOB)
#[repr(C)]
struct DataBlob {
    cb_data: u32,
    pb_data: *mut u8,
}

// CryptProtectData / CryptUnprotectData live in Crypt32.dll
#[link(name = "Crypt32")]
extern "system" {
    fn CryptProtectData(
        p_data_in: *mut DataBlob,
        sz_data_descr: *const u16,   // LPCWSTR — label, pass null
        p_optional_entropy: *mut DataBlob, // null = no extra entropy
        pv_reserved: *mut c_void,    // must be null
        p_prompt_struct: *mut c_void, // null = no UI prompt
        dw_flags: u32,               // 0 = current-user scope
        p_data_out: *mut DataBlob,
    ) -> i32; // BOOL: 0 = failure

    fn CryptUnprotectData(
        p_data_in: *mut DataBlob,
        ppz_data_descr: *mut *mut u16, // null = discard label
        p_optional_entropy: *mut DataBlob,
        pv_reserved: *mut c_void,
        p_prompt_struct: *mut c_void,
        dw_flags: u32,
        p_data_out: *mut DataBlob,
    ) -> i32;
}

// LocalFree is in kernel32.dll, which is always linked on Windows
extern "system" {
    fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Encrypt `plaintext` with DPAPI (current-user scope).
/// Returns the opaque ciphertext blob to be stored in the DB.
pub fn encrypt(plaintext: &[u8]) -> Result<Vec<u8>, String> {
    let mut input = DataBlob {
        cb_data: plaintext.len() as u32,
        pb_data: plaintext.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        cb_data: 0,
        pb_data: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &mut input,
            ptr::null(),     // no description label
            ptr::null_mut(), // no extra entropy
            ptr::null_mut(), // reserved
            ptr::null_mut(), // no UI prompt
            0,               // current-user scope
            &mut output,
        )
    };

    if ok == 0 {
        return Err(format!(
            "CryptProtectData failed: {}",
            std::io::Error::last_os_error()
        ));
    }

    // Copy out before freeing the DPAPI-allocated buffer
    let encrypted = unsafe {
        std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
    };

    // DPAPI allocated this via LocalAlloc; must free with LocalFree
    unsafe { LocalFree(output.pb_data as *mut c_void) };

    Ok(encrypted)
}

/// Decrypt a DPAPI blob produced by [`encrypt`].
/// Returns the original plaintext bytes.
pub fn decrypt(ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    let mut input = DataBlob {
        cb_data: ciphertext.len() as u32,
        pb_data: ciphertext.as_ptr() as *mut u8,
    };
    let mut output = DataBlob {
        cb_data: 0,
        pb_data: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &mut input,
            ptr::null_mut(), // discard description label
            ptr::null_mut(), // no extra entropy
            ptr::null_mut(), // reserved
            ptr::null_mut(), // no UI prompt
            0,
            &mut output,
        )
    };

    if ok == 0 {
        return Err(format!(
            "CryptUnprotectData failed: {}",
            std::io::Error::last_os_error()
        ));
    }

    let plaintext = unsafe {
        std::slice::from_raw_parts(output.pb_data, output.cb_data as usize).to_vec()
    };

    unsafe { LocalFree(output.pb_data as *mut c_void) };

    Ok(plaintext)
}
