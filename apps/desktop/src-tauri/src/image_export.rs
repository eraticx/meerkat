use std::path::Path;

/// Writes canonical image bytes to the path explicitly selected in the native save dialog.
/// The command does not decode or re-encode the image; invalid bounds and I/O failures reject export.
#[tauri::command]
pub(crate) async fn save_generated_image(path: String, bytes: Vec<u8>) -> Result<(), String> {
    if !Path::new(&path).is_absolute() || bytes.is_empty() || bytes.len() > 24 * 1024 * 1024 {
        return Err("图片导出参数无效。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(path, bytes).map_err(|_| "图片保存失败，请检查目标文件权限。".to_string())
    })
    .await
    .map_err(|_| "图片保存任务中断。".to_string())?
}
