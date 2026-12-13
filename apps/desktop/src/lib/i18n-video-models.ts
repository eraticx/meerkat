/** 视频模型管理界面的提示与分类文案。 */
export const videoModelMessages = {
  视频生成: { en: "Video generation", "zh-CN": "视频生成" },
  文生视频: { en: "Text to video", "zh-CN": "文生视频" },
  PNG首帧: { en: "PNG first frame", "zh-CN": "PNG 首帧" },
  "时长 {min}–{max} 秒": { en: "{min}–{max} seconds", "zh-CN": "时长 {min}–{max} 秒" },
  "首帧画幅由输入图决定。": {
    en: "The first-frame image determines the aspect ratio.",
    "zh-CN": "首帧画幅由输入图决定。",
  },
  "填写 HTTPS 根地址并保留版本前缀。添加模型时可选择视频端点。": {
    en: "Enter the HTTPS API root with its version prefix. Choose the video endpoint when adding a model.",
    "zh-CN": "填写 HTTPS 根地址并保留版本前缀。添加模型时可选择视频端点。",
  },
  参数格式: { en: "Request format", "zh-CN": "参数格式" },
  "标准尺寸（seconds + size）": {
    en: "Pixel size (seconds + size)",
    "zh-CN": "标准尺寸（seconds + size）",
  },
  "分辨率与画幅（duration + resolution + aspect_ratio）": {
    en: "Resolution and ratio (duration + resolution + aspect_ratio)",
    "zh-CN": "分辨率与画幅（duration + resolution + aspect_ratio）",
  },
  "两种格式均使用 /videos。请按上游文档选择参数和可用选项。": {
    en: "Both formats use /videos. Choose the format and options supported by your provider.",
    "zh-CN": "两种格式均使用 /videos。请按上游文档选择参数和可用选项。",
  },
  "时长（秒）": { en: "Duration (seconds)", "zh-CN": "时长（秒）" },
  输出尺寸: { en: "Output size", "zh-CN": "输出尺寸" },
  画幅: { en: "Aspect ratio", "zh-CN": "画幅" },
  "默认{option}": { en: "Default {option}", "zh-CN": "默认{option}" },
  "首帧会自动适配所选输出尺寸。": {
    en: "The first frame is automatically fitted to the selected output size.",
    "zh-CN": "首帧会自动适配所选输出尺寸。",
  },
  "视频服务商需要有效的 HTTPS API 地址和 API Key。": {
    en: "Video providers require a valid HTTPS API URL and an API key.",
    "zh-CN": "视频服务商需要有效的 HTTPS API 地址和 API Key。",
  },
  "请为接口模型 ID 选择 MiniMax H3 内置规格。": {
    en: "Choose a MiniMax H3 preset for this API model ID.",
    "zh-CN": "请为接口模型 ID 选择 MiniMax H3 内置规格。",
  },
};
