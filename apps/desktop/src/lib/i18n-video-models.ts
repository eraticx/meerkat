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
  "标准尺寸（seconds + size）": {
    en: "Pixel size (seconds + size)",
    "zh-CN": "标准尺寸（seconds + size）",
  },
  "时长（秒）": { en: "Duration (seconds)", "zh-CN": "时长（秒）" },
  输出尺寸: { en: "Output size", "zh-CN": "输出尺寸" },
  "手动添加时长和尺寸，是否可用取决于服务商。": {
    en: "Durations and sizes are added manually; availability depends on the provider.",
    "zh-CN": "手动添加时长和尺寸，是否可用取决于服务商。",
  },
  秒数: { en: "Seconds", "zh-CN": "秒数" },
  宽度: { en: "Width", "zh-CN": "宽度" },
  高度: { en: "Height", "zh-CN": "高度" },
  "添加{option}": { en: "Add {option}", "zh-CN": "添加{option}" },
  "删除{option} {value}": { en: "Remove {option} {value}", "zh-CN": "删除{option} {value}" },
  "请输入 1–{max} 的整数秒。": {
    en: "Enter whole seconds between 1 and {max}.",
    "zh-CN": "请输入 1–{max} 的整数秒。",
  },
  "宽高各须为 100–9999 的整数。": {
    en: "Width and height must each be a whole number between 100 and 9999.",
    "zh-CN": "宽高各须为 100–9999 的整数。",
  },
  "该选项已在列表中。": {
    en: "This option is already in the list.",
    "zh-CN": "该选项已在列表中。",
  },
  "最多可配置 {max} 个选项。": {
    en: "At most {max} options can be configured.",
    "zh-CN": "最多可配置 {max} 个选项。",
  },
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
