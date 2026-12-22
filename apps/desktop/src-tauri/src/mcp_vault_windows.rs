//! Windows credential files contain only DPAPI data protected for the current user and service.

use std::{
    env, fs,
    io::{self, Read, Write},
    mem::size_of,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr::{null, null_mut},
    slice,
};

use windows_sys::Win32::{
    Foundation::{LocalFree, GENERIC_WRITE, INVALID_HANDLE_VALUE},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            SDDL_REVISION_1,
        },
        Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
        GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{CreateFileW, CREATE_NEW, FILE_ATTRIBUTE_NORMAL},
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

const MAX_CIPHER_BYTES: usize = super::MAX_RECORD_BYTES + 16 * 1024;

/// Reads and decrypts only the current user's record for this service. Absence is not an error.
pub(super) fn read(path: &Path, development: bool) -> Result<Option<String>, ()> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            remove_if_present(&path.with_extension("tmp"))?;
            return Ok(None);
        }
        Err(_) => return Err(()),
    };
    let mut ciphertext = Vec::new();
    file.take((MAX_CIPHER_BYTES + 1) as u64)
        .read_to_end(&mut ciphertext)
        .map_err(|_| ())?;
    if ciphertext.is_empty() || ciphertext.len() > MAX_CIPHER_BYTES {
        return Err(());
    }
    let plaintext = crypt(&ciphertext, path, development, false)?;
    if plaintext.len() > super::MAX_RECORD_BYTES {
        return Err(());
    }
    String::from_utf8(plaintext).map(Some).map_err(|_| ())
}

/// Encrypts before writing anything and atomically replaces the current ciphertext in place.
pub(super) fn write(path: &Path, development: bool, record: &[u8]) -> Result<(), ()> {
    let ciphertext = crypt(record, path, development, true)?;
    if ciphertext.len() > MAX_CIPHER_BYTES {
        return Err(());
    }
    let dir = path.parent().ok_or(())?;
    fs::create_dir_all(dir).map_err(|_| ())?;
    let temp = path.with_extension("tmp");
    remove_if_present(&temp)?;
    let mut file = create_user_file(&temp)?;
    let written = file.write_all(&ciphertext).and_then(|_| file.sync_all());
    drop(file);
    let result = written.and_then(|()| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(|_| ())
}

/// Deletes the ciphertext regardless of whether the existing grant is still usable.
pub(super) fn remove(path: &Path, _development: bool) -> Result<(), ()> {
    remove_if_present(&path.with_extension("tmp"))?;
    remove_if_present(path)
}

fn remove_if_present(path: &Path) -> Result<(), ()> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(()),
    }
}

/// Resolves a Backend MeerkatPaths request only within this bridge's fixed user/environment directory.
pub(super) fn location(directory: &str, id: &str, development: bool) -> Result<PathBuf, ()> {
    let profile = env::home_dir().ok_or(())?;
    if !profile.is_absolute() {
        return Err(());
    }
    let root = if development {
        ".meerkat-dev"
    } else {
        ".meerkat"
    };
    let expected = profile.join(root).join("credentials").join("mcp");
    if Path::new(directory) != expected {
        return Err(());
    }
    Ok(expected.join(format!("{id}.bin")))
}

fn crypt(input: &[u8], path: &Path, development: bool, protect: bool) -> Result<Vec<u8>, ()> {
    let input = blob(input)?;
    let app = if development {
        "com.eraticx.meerkat.dev"
    } else {
        "com.eraticx.meerkat"
    };
    let id = path.file_stem().and_then(|name| name.to_str()).ok_or(())?;
    let binding = format!("{app}.mcp-oauth:{id}");
    let entropy = blob(binding.as_bytes())?;
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // DPAPI's input blobs are read-only. The output pointer is allocated by Windows and freed below.
    let success = unsafe {
        if protect {
            CryptProtectData(
                &input,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if success == 0 || output.pbData.is_null() {
        return Err(());
    }
    let bytes = unsafe {
        let bytes = slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        bytes
    };
    Ok(bytes)
}

fn blob(bytes: &[u8]) -> Result<CRYPT_INTEGER_BLOB, ()> {
    Ok(CRYPT_INTEGER_BLOB {
        cbData: bytes.len().try_into().map_err(|_| ())?,
        pbData: bytes.as_ptr().cast_mut(),
    })
}

fn create_user_file(path: &Path) -> Result<fs::File, ()> {
    let sid = current_user_sid()?;
    // Protected DACL: do not inherit broader permissions from the parent directory.
    let descriptor_text: Vec<u16> = format!("D:P(A;;FA;;;{sid})\0").encode_utf16().collect();
    let mut descriptor = null_mut();
    if unsafe {
        ConvertStringSecurityDescriptorToSecurityDescriptorW(
            descriptor_text.as_ptr(),
            SDDL_REVISION_1,
            &mut descriptor,
            null_mut(),
        )
    } == 0
    {
        return Err(());
    }
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    };
    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let handle = unsafe {
        let handle = CreateFileW(
            path.as_ptr(),
            GENERIC_WRITE,
            0,
            &attributes,
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        );
        LocalFree(descriptor);
        handle
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(());
    }
    Ok(unsafe { fs::File::from_raw_handle(handle) })
}

fn current_user_sid() -> Result<String, ()> {
    let mut token = null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(());
    }
    let token = unsafe { OwnedHandle::from_raw_handle(token) };
    let mut required = 0;
    unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            null_mut(),
            0,
            &mut required,
        );
    }
    if required < size_of::<TOKEN_USER>() as u32 {
        return Err(());
    }
    // usize alignment is sufficient for TOKEN_USER and holds its embedded SID for the conversion.
    let mut value = vec![0usize; (required as usize).div_ceil(size_of::<usize>())];
    let ptr = value.as_mut_ptr().cast();
    if unsafe {
        GetTokenInformation(
            token.as_raw_handle(),
            TokenUser,
            ptr,
            required,
            &mut required,
        )
    } == 0
    {
        return Err(());
    }
    let mut raw = null_mut();
    if unsafe { ConvertSidToStringSidW((*ptr.cast::<TOKEN_USER>()).User.Sid, &mut raw) } == 0 {
        return Err(());
    }
    let result = unsafe {
        let length = (0..).take_while(|i| *raw.add(*i) != 0).count();
        let result = String::from_utf16(slice::from_raw_parts(raw, length)).map_err(|_| ());
        LocalFree(raw.cast());
        result
    };
    result
}
