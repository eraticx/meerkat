//! 平台相关的 Shell 选择、目录保护与受管进程回收。任何错误只返回固定分类。
use super::Result;
use portable_pty::{Child, CommandBuilder, MasterPty, SlavePty};
use std::{io::Read, path::Path};

pub(super) use platform::{reader, Job};

/// 打开已解析的绝对目录，启动前后复核路径；不接受前端指定的可执行文件和环境变量。
pub(super) fn launch(
    slave: &dyn SlavePty,
    directory: &str,
) -> Result<(Box<dyn Child + Send + Sync>, Job)> {
    let requested = Path::new(directory);
    if !requested.is_absolute() {
        return Err("directory");
    }
    let root = dunce::canonicalize(requested).map_err(|_| "directory")?;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        // 保持目录句柄直至 CreateProcessW 返回，禁止此时重命名或移除目录。
        options
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    }
    let handle = options.open(&root).map_err(|_| "directory")?;
    let metadata = handle.metadata().map_err(|_| "directory")?;
    if !metadata.is_dir() {
        return Err("directory");
    }
    let mut cmd = platform::shell(&root)?;
    cmd.cwd(&root);
    let private: Vec<String> = cmd
        .iter_full_env_as_str()
        .filter_map(|(name, _)| {
            let key = name.to_ascii_uppercase();
            (key.starts_with("MEERKAT_")
                || key.starts_with("VITE_MEERKAT_")
                || key.starts_with("TAURI_")
                || key == "OLDPWD")
                .then(|| name.to_owned())
        })
        .collect();
    for key in private {
        cmd.env_remove(key);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if !root.is_dir() {
        return Err("directory");
    }
    let mut child = slave.spawn_command(cmd).map_err(|_| "start")?;
    let job = platform::Job::attach(child.as_ref());
    let unchanged = dunce::canonicalize(requested).is_ok_and(|path| path == root && path.is_dir());
    #[cfg(unix)]
    let unchanged = {
        use std::os::unix::fs::MetadataExt;
        unchanged
            && root.metadata().is_ok_and(|current| {
                current.dev() == metadata.dev() && current.ino() == metadata.ino()
            })
    };
    if !unchanged || job.is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err(if unchanged { "start" } else { "directory" });
    }
    Ok((child, job?))
}

#[cfg(unix)]
mod platform {
    use super::*;
    use std::{
        fs::File,
        io,
        os::fd::{AsRawFd, BorrowedFd},
    };

    pub(super) fn shell(root: &Path) -> Result<CommandBuilder> {
        // 让 portable-pty 从系统账户获取登录 Shell。目录只作为位置参数，绝不插入脚本。
        let mut cmd = CommandBuilder::new("/bin/sh");
        for key in ["SHELL", "ENV", "BASH_ENV", "CDPATH"] {
            cmd.env_remove(key);
        }
        let shell = cmd.get_shell();
        if !Path::new(&shell).is_absolute() {
            return Err("start");
        }
        cmd.env("SHELL", shell);
        cmd.env("PWD", root);
        if cmd.get_env("LANG").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }
        // CommandBuilder 会在失效目录下回到 HOME。子进程再次进入指定目录，失败时不启动交互 Shell。
        cmd.args([
            "-c",
            "cd -P \"$1\" || exit 126; exec \"$SHELL\" -l",
            "meerkat-terminal",
        ]);
        cmd.arg(root);
        Ok(cmd)
    }

    /// 非阻塞共享描述符可使写入和末屏读取在关闭时有机会检查停止信号。
    pub(in super::super) fn reader(master: &dyn MasterPty) -> Result<Box<dyn Read + Send>> {
        let fd = master.as_raw_fd().ok_or("start")?;
        // SAFETY: 借用期间 master 存活；读线程只持有自己的副本。
        let owned = unsafe { BorrowedFd::borrow_raw(fd) }
            .try_clone_to_owned()
            .map_err(|_| "start")?;
        let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
        if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
            return Err("start");
        }
        Ok(Box::new(Reader(File::from(owned))))
    }

    struct Reader(File);

    impl Read for Reader {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let mut poll = libc::pollfd {
                fd: self.0.as_raw_fd(),
                events: libc::POLLIN,
                revents: 0,
            };
            // SAFETY: 只传递当前对象持有的一个有效描述符。
            if unsafe { libc::poll(&mut poll, 1, 100) } < 0 {
                return Err(io::Error::last_os_error());
            }
            match self.0.read(buf) {
                Err(err) if err.raw_os_error() == Some(libc::EIO) => Ok(0),
                result => result,
            }
        }
    }

    pub(in super::super) struct Job(libc::pid_t);

    impl Job {
        pub(super) fn attach(child: &dyn Child) -> Result<Self> {
            let pid = child.process_id().ok_or("start")? as libc::pid_t;
            if pid <= 1 {
                return Err("start");
            }
            Ok(Self(pid))
        }

        /// portable-pty 通过 setsid 创建独立会话。仅明确关闭时结束前台作业组和 Shell 组。
        pub(in super::super) fn terminate(&self, master: &dyn MasterPty) {
            let foreground = master.process_group_leader();
            // SAFETY: Shell 尚未被 wait 回收，正数群组 ID 来自此 PTY；排除特殊 PID。
            unsafe {
                if let Some(group) = foreground.filter(|group| *group > 1 && *group != self.0) {
                    libc::killpg(group, libc::SIGKILL);
                }
                libc::killpg(self.0, libc::SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{
        ffi::OsString,
        os::windows::{
            ffi::OsStringExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
        },
        path::PathBuf,
    };
    use windows_sys::Win32::System::{JobObjects::*, SystemInformation::GetSystemDirectoryW};

    pub(super) fn shell(_: &Path) -> Result<CommandBuilder> {
        let mut path = [0u16; 512];
        // SAFETY: 系统调用写入容量已明确给出的 UTF-16 缓冲区。
        let len = unsafe { GetSystemDirectoryW(path.as_mut_ptr(), path.len() as u32) } as usize;
        if len == 0 || len >= path.len() {
            return Err("start");
        }
        let system = PathBuf::from(OsString::from_wide(&path[..len]));
        let powershell = system.join(r"WindowsPowerShell\v1.0\powershell.exe");
        let mut cmd = if powershell.is_file() {
            let mut cmd = CommandBuilder::new(powershell);
            cmd.arg("-NoLogo");
            cmd
        } else {
            CommandBuilder::new(system.join("cmd.exe"))
        };
        cmd.env("ComSpec", system.join("cmd.exe"));
        Ok(cmd)
    }

    pub(in super::super) fn reader(master: &dyn MasterPty) -> Result<Box<dyn Read + Send>> {
        master.try_clone_reader().map_err(|_| "start")
    }

    /// 每个 Shell 独占一个 Job。关闭最后的句柄时同时清理仍存活的子进程。
    pub(in super::super) struct Job(OwnedHandle);

    impl Job {
        pub(super) fn attach(child: &dyn Child) -> Result<Self> {
            let process = child.as_raw_handle().ok_or("start")?;
            let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: 不接管 child 的句柄。新 Job 成功创建后由 OwnedHandle 独占并释放。
            unsafe {
                let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if raw.is_null() {
                    return Err("start");
                }
                let job = OwnedHandle::from_raw_handle(raw);
                if SetInformationJobObject(
                    raw,
                    JobObjectExtendedLimitInformation,
                    std::ptr::from_ref(&limits).cast(),
                    std::mem::size_of_val(&limits) as u32,
                ) == 0
                    || AssignProcessToJobObject(raw, process) == 0
                {
                    return Err("start");
                }
                Ok(Self(job))
            }
        }

        pub(in super::super) fn terminate(&self, _: &dyn MasterPty) {
            // SAFETY: Job 句柄由 self 持有。
            unsafe {
                TerminateJobObject(self.0.as_raw_handle(), 1);
            }
        }
    }
}
