//! 每个终端有独立的监督线程和输出读取线程，写入和尺寸更新在 Tauri 的阻塞任务池处理。
use super::{process, Result};
use portable_pty::{native_pty_system, MasterPty, PtySize};
use std::{
    io::{ErrorKind, Read, Write},
    sync::{Arc, Condvar, Mutex},
    time::Duration,
};
use tauri::ipc::{Channel, InvokeResponseBody};

#[derive(Default)]
struct Flow {
    bytes: usize,
    packets: usize,
    stopping: bool,
    exited: bool,
}

/// 每个 ID 独占输入、尺寸和输出额度。关闭信号不竞争可能正在阻塞的写锁。
#[derive(Default)]
pub(super) struct Session {
    flow: Mutex<Flow>,
    changed: Condvar,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
}

impl Session {
    pub(super) fn stop(&self) {
        self.flow.lock().unwrap().stopping = true;
        self.changed.notify_all();
    }

    fn stopped(&self) -> bool {
        let flow = self.flow.lock().unwrap();
        flow.stopping || flow.exited
    }

    pub(super) fn resize(&self, size: PtySize) -> Result<()> {
        if self.stopped() {
            return Err("closed");
        }
        self.master
            .lock()
            .unwrap()
            .as_ref()
            .ok_or("closed")?
            .resize(size)
            .map_err(|_| "io")
    }

    pub(super) fn write(&self, mut data: &[u8]) -> Result<()> {
        let mut lock = self.writer.lock().unwrap();
        let writer = lock.as_mut().ok_or("closed")?;
        while !data.is_empty() {
            if self.stopped() {
                return Err("closed");
            }
            match writer.write(data) {
                Ok(0) => return Err("io"),
                Ok(n) => data = &data[n..],
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5))
                }
                Err(_) => return Err("io"),
            }
        }
        Ok(())
    }

    pub(super) fn acknowledge(&self, bytes: usize, packets: usize) -> Result<()> {
        let mut flow = self.flow.lock().unwrap();
        if bytes > flow.bytes || packets > flow.packets {
            return Err("input");
        }
        flow.bytes -= bytes;
        flow.packets -= packets;
        if flow.bytes <= 64 * 1024 && flow.packets <= 64 {
            self.changed.notify_all();
        }
        Ok(())
    }

    /// 同时限制在途字节与小包数量。主动关闭时无需等待前端确认，仍排空 ConPTY 的输出管道。
    fn stream(&self, mut reader: Box<dyn Read + Send>, output: &Channel) -> Result<()> {
        let mut buffer = [0u8; 16 * 1024];
        loop {
            let count = match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => count,
                Err(error) if error.kind() == ErrorKind::Interrupted => continue,
                Err(error) if error.kind() == ErrorKind::WouldBlock => {
                    if self.stopped() {
                        break;
                    }
                    continue;
                }
                Err(error) if error.kind() == ErrorKind::BrokenPipe => break,
                Err(_) => return Err("io"),
            };
            let mut flow = self.flow.lock().unwrap();
            if flow.bytes + count > 256 * 1024 || flow.packets >= 256 {
                flow = self
                    .changed
                    .wait_while(flow, |f| {
                        !f.stopping && (f.bytes > 64 * 1024 || f.packets > 64)
                    })
                    .unwrap();
            }
            if flow.stopping {
                if cfg!(windows) {
                    continue;
                }
                break;
            }
            flow.bytes += count;
            flow.packets += 1;
            drop(flow);
            if output
                .send(InvokeResponseBody::Raw(buffer[..count].to_vec()))
                .is_err()
            {
                self.stop();
            }
        }
        Ok(())
    }

    /// 创建 Shell 后才通知前端允许输入。进程结束后关闭主端并等待输出排空，再由调用方发布退出码。
    pub(super) fn run(
        self: &Arc<Self>,
        directory: String,
        size: PtySize,
        output: &Channel,
        id: &str,
    ) -> Result<u32> {
        if self.stopped() {
            return Err("closed");
        }
        let pair = native_pty_system().openpty(size).map_err(|_| "start")?;
        let reader = process::reader(pair.master.as_ref())?;
        let writer = pair.master.take_writer().map_err(|_| "start")?;
        if self.stopped() {
            return Err("closed");
        }
        let (mut child, job) = process::launch(pair.slave.as_ref(), &directory)?;
        drop(pair.slave);
        *self.writer.lock().unwrap() = Some(writer);
        *self.master.lock().unwrap() = Some(pair.master);
        let ready = serde_json::json!({"ready": id});
        if output
            .send(InvokeResponseBody::Json(ready.to_string()))
            .is_err()
        {
            self.stop();
        }
        let stream = self.clone();
        let output = output.clone();
        let reader = std::thread::Builder::new()
            .name("terminal-output".into())
            .spawn(move || {
                let result = stream.stream(reader, &output);
                if result.is_err() {
                    stream.stop();
                }
                result
            });
        if reader.is_err() {
            self.stop();
        }

        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Err(_) => self.stop(),
                Ok(None) => {}
            }
            let (flow, _) = self
                .changed
                .wait_timeout_while(
                    self.flow.lock().unwrap(),
                    Duration::from_millis(100),
                    |flow| !flow.stopping,
                )
                .unwrap();
            if flow.stopping {
                drop(flow);
                if let Some(master) = self.master.lock().unwrap().as_ref() {
                    job.terminate(master.as_ref());
                }
                let _ = child.kill();
                break child.wait().map_err(|_| "io");
            }
        };
        self.flow.lock().unwrap().exited = true;
        #[cfg(windows)]
        drop(job);
        // 在等待可能被管道阻塞的写入前先关闭伪控制台，读线程仍可处理最后一帧。
        let master = self.master.lock().unwrap().take();
        drop(master);
        self.writer.lock().unwrap().take();
        reader.map_err(|_| "start")?.join().map_err(|_| "io")??;
        Ok(status?.exit_code())
    }
}
