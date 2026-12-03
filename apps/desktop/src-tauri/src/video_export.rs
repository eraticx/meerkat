use std::path::Path;

/// Exports saved MP4 bytes to the absolute path selected in the native save dialog.
/// Empty files, files larger than 128 MiB, and filesystem failures reject export.
#[tauri::command]
pub(crate) async fn save_generated_video(path: String, bytes: Vec<u8>) -> Result<(), String> {
    if !Path::new(&path).is_absolute() || bytes.is_empty() || bytes.len() > 128 * 1024 * 1024 {
        return Err("视频导出参数无效。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(path, bytes).map_err(|_| "视频保存失败，请检查目标文件权限。".to_string())
    })
    .await
    .map_err(|_| "视频保存任务中断。".to_string())?
}
