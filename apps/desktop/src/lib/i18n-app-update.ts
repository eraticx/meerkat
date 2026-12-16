/** 桌面端软件更新检查、下载、验签与安装流程的中英文文案。 */
export const appUpdateMessages = {
  软件更新: { en: "Software updates", "zh-CN": "软件更新" },
  检查中: { en: "Checking", "zh-CN": "检查中" },
  下载中: { en: "Downloading", "zh-CN": "下载中" },
  "下载进度 {percent}%": {
    en: "Downloading {percent}%",
    "zh-CN": "下载进度 {percent}%",
  },
  取消下载: { en: "Cancel download", "zh-CN": "取消下载" },
  正在取消下载: { en: "Canceling download", "zh-CN": "正在取消下载" },
  已取消下载: { en: "Download canceled", "zh-CN": "已取消下载" },
  "新版已下载，可立即更新。": {
    en: "The new version is downloaded and ready to install.",
    "zh-CN": "新版已下载，可立即更新。",
  },
  "无法自动下载新版，可重试或手动下载。": {
    en: "The update could not be downloaded. Retry or download it from GitHub.",
    "zh-CN": "无法自动下载新版，可重试或手动下载。",
  },
  "当前版本未启用自动更新，请前往 GitHub 手动下载。": {
    en: "Automatic updates are not enabled in this build. Please download from GitHub.",
    "zh-CN": "当前版本未启用自动更新，请前往 GitHub 手动下载。",
  },
  "此版本未提供当前系统的自动更新包，请前往 GitHub 手动下载。": {
    en: "No automatic update package is available for this platform. Please download from GitHub.",
    "zh-CN": "此版本未提供当前系统的自动更新包，请前往 GitHub 手动下载。",
  },
  "新版更新包校验失败，可重试或前往 GitHub 手动下载。": {
    en: "Update verification failed. Retry or download from GitHub.",
    "zh-CN": "新版更新包校验失败，可重试或前往 GitHub 手动下载。",
  },
  "已下载新版 {version}，等待安装。": {
    en: "Version {version} is downloaded and ready to install.",
    "zh-CN": "已下载新版 {version}，等待安装。",
  },
  正在安装更新: { en: "Installing update", "zh-CN": "正在安装更新" },
  "安装更新失败，请重试或手动下载。": {
    en: "The update could not be installed. Retry or download it from GitHub.",
    "zh-CN": "安装更新失败，请重试或手动下载。",
  },
  更新: { en: "Update", "zh-CN": "更新" },
  下载更新: { en: "Download update", "zh-CN": "下载更新" },
  立即更新: { en: "Install update", "zh-CN": "立即更新" },
  重试: { en: "Retry", "zh-CN": "重试" },
  已是最新: { en: "Up to date", "zh-CN": "已是最新" },
  检查更新: { en: "Check for updates", "zh-CN": "检查更新" },
  "检查更新失败，请稍后重试。": {
    en: "Update check failed. Please try again later.",
    "zh-CN": "检查更新失败，请稍后重试。",
  },
  "发现新版本 {version}": {
    en: "New version available: {version}",
    "zh-CN": "发现新版本 {version}",
  },
  "前往 GitHub 下载": { en: "Download from GitHub", "zh-CN": "前往 GitHub 下载" },
  稍后再说: { en: "Not now", "zh-CN": "稍后再说" },
  "可前往 GitHub 下载并手动安装新版。": {
    en: "You can download and install the new version from GitHub.",
    "zh-CN": "可前往 GitHub 下载并手动安装新版。",
  },
  "无法打开 GitHub 下载页面。": {
    en: "Could not open the GitHub download page.",
    "zh-CN": "无法打开 GitHub 下载页面。",
  },
} as const;
