// SPDX-License-Identifier: Apache-2.0 OR MIT

use std::{fs::File, path::Path};

#[cfg(any(windows, target_os = "macos"))]
use std::io::{Read, Seek};
use tokio::{fs::File as AsyncFile, io::AsyncWriteExt};

use super::{Error, Result, Update};

const IO_BUFFER_SIZE: usize = 64 * 1024;

/// A verified, process-owned temporary package. The OS removes it when the last handle closes.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
pub struct DownloadedPackage(File);

impl Update {
    /// Streams the HTTPS response into a temporary file in `directory` and verifies the
    /// release's Minisign prehashed signature incrementally. The callback receives the size of
    /// each chunk passed to the file writer and the optional content length. Returns a synced
    /// file on success, or an error if download, I/O, or verification fails.
    pub async fn download_to_file(
        &self,
        directory: &Path,
        mut on_chunk: impl FnMut(usize, Option<u64>),
    ) -> Result<DownloadedPackage> {
        if !cfg!(any(windows, target_os = "macos")) {
            return Err(Error::UnsupportedOs);
        }

        let (public_key, signature) = self.signing_material()?;
        let mut verifier = public_key.verify_stream(&signature)?;
        let mut response = self.download_response(true).await?;
        let total = response.content_length();

        let directory = directory.to_path_buf();
        let file = tauri::async_runtime::spawn_blocking(move || {
            std::fs::create_dir_all(&directory)?;
            tempfile::tempfile_in(&directory)
        })
        .await??;
        let mut file = AsyncFile::from_std(file);
        file.set_max_buf_size(IO_BUFFER_SIZE);

        while let Some(chunk) = response.chunk().await? {
            file.write_all(&chunk).await?;
            verifier.update(&chunk);
            on_chunk(chunk.len(), total);
        }
        file.flush().await?;
        verifier.finalize()?;
        self.verify_version(&signature)?;
        file.sync_data().await?;

        Ok(DownloadedPackage(file.into_std().await))
    }

    /// Re-verifies a temporary package before installing it. Supports macOS `.app.tar.gz` and
    /// Windows NSIS `.exe`. On Windows, a successful launch exits the application.
    pub fn install_from_file(&self, package: &mut DownloadedPackage) -> Result<()> {
        #[cfg(target_os = "macos")]
        {
            self.verify_file(&mut package.0)?;
            self.install_bundle(&mut package.0)
        }
        #[cfg(windows)]
        {
            self.install_nsis_file(&mut package.0)
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = package;
            Err(Error::UnsupportedOs)
        }
    }

    /// Verifies the file using a fixed-size read buffer and rewinds it for the installer.
    #[cfg(any(windows, target_os = "macos"))]
    fn verify_file(&self, file: &mut File) -> Result<()> {
        let (public_key, signature) = self.signing_material()?;
        let mut verifier = public_key.verify_stream(&signature)?;
        let mut buffer = [0; IO_BUFFER_SIZE];
        file.rewind()?;
        loop {
            let count = file.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            verifier.update(&buffer[..count]);
        }
        verifier.finalize()?;
        self.verify_version(&signature)?;
        file.rewind()?;
        Ok(())
    }

    /// Stages a named executable for ShellExecute and verifies it while holding a read-only lock.
    #[cfg(windows)]
    fn install_nsis_file(&self, file: &mut File) -> Result<()> {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;

        let directory = tempfile::Builder::new()
            .prefix("meerkat-updater-")
            .tempdir()?;
        let path = directory.path().join("installer.exe");
        file.rewind()?;
        std::io::copy(file, &mut File::create_new(&path)?)?;

        // Pin the verified executable against replacement or writes until ShellExecute opens it.
        let mut executable = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(&path)?;
        self.verify_file(&mut executable)?;
        let mut header = [0; 2];
        executable.read_exact(&mut header)?;
        if !infer::app::is_exe(&header) {
            return Err(Error::InvalidUpdaterFormat);
        }

        // On successful launch the process exits without dropping the staging directory, as in
        // the upstream updater, so the installer can still use its executable on disk.
        self.launch_windows_installer(&super::WindowsUpdaterType::nsis(path, None))
    }
}
