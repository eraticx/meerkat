/** Copy for provider categories, shared connections and per-model endpoint configuration. */
export const modelEndpointMessages = {
  "映射模型 ID…": { en: "Map a model ID…", "zh-CN": "映射模型 ID…" },
  "接口模型 ID": { en: "API model ID", "zh-CN": "接口模型 ID" },
  "填写服务商提供的模型 ID 或别名": {
    en: "Enter the model ID or alias provided by your service",
    "zh-CN": "填写服务商提供的模型 ID 或别名",
  },
  "该 ID 将作为请求中的 model 参数发送，可使用服务商配置的别名。": {
    en: "This ID is sent as the model parameter in API requests. You can use an alias configured by your service.",
    "zh-CN": "该 ID 将作为请求中的 model 参数发送，可使用服务商配置的别名。",
  },
  采用的模型规格: { en: "Model specification to use", "zh-CN": "采用的模型规格" },
  请选择模型规格: { en: "Select a model specification", "zh-CN": "请选择模型规格" },
  "请求的 model 参数使用上方 ID；所选规格决定能力和输出参数限制。": {
    en: "Requests use the API model ID above. The selected specification defines capabilities and output parameter limits.",
    "zh-CN": "请求的 model 参数使用上方 ID；所选规格决定能力和输出参数限制。",
  },
  "请为接口模型 ID 选择内置模型规格后保存。": {
    en: "Select a built-in specification for the API model ID before saving.",
    "zh-CN": "请为接口模型 ID 选择内置模型规格后保存。",
  },
  模型规格: { en: "Model specification", "zh-CN": "模型规格" },
  支持能力: { en: "Supported capabilities", "zh-CN": "支持能力" },
  输出规格: { en: "Output options", "zh-CN": "输出规格" },
  清晰度: { en: "Quality", "zh-CN": "清晰度" },
  超高: { en: "Extra high", "zh-CN": "超高" },
  最高: { en: "Maximum", "zh-CN": "最高" },
  "能力与默认输出规格来自内置模型资料。": {
    en: "Capabilities and default output options are based on the built-in model specification.",
    "zh-CN": "能力与默认输出规格来自内置模型资料。",
  },
  已保存的画布尺寸: { en: "Saved canvas sizes", "zh-CN": "已保存的画布尺寸" },
  "保存后将使用此处展示的模型默认能力。": {
    en: "Saving will apply the default model capabilities shown here.",
    "zh-CN": "保存后将使用此处展示的模型默认能力。",
  },
  "图片模型规格与服务商或模型不匹配。": {
    en: "The image specification does not match the service provider or model.",
    "zh-CN": "图片模型规格与服务商或模型不匹配。",
  },
  "OpenAI 图片模型请直接提交模型 ID。": {
    en: "Enter the model ID directly for an OpenAI image model.",
    "zh-CN": "OpenAI 图片模型请直接提交模型 ID。",
  },
  "所选图片模型不支持声明的能力。": {
    en: "The selected image model does not support the declared capabilities.",
    "zh-CN": "所选图片模型不支持声明的能力。",
  },
  "已有模型关联了原服务商规格，请先解除关联或新建提供商。": {
    en: "An existing model is linked to the previous service provider's specification. Unlink it first or create a new provider.",
    "zh-CN": "已有模型关联了原服务商规格，请先解除关联或新建提供商。",
  },
  提供商类型: { en: "Provider type", "zh-CN": "提供商类型" },
  服务商: { en: "Service provider", "zh-CN": "服务商" },
  请选择服务商: { en: "Select a service provider", "zh-CN": "请选择服务商" },
  未选择服务商: { en: "No service provider selected", "zh-CN": "未选择服务商" },
  "服务商沿用提供商设置。": {
    en: "The service provider is inherited from the provider settings.",
    "zh-CN": "服务商沿用提供商设置。",
  },
  "请在提供商设置中选择图片服务商。": {
    en: "Select an image service provider in the provider settings.",
    "zh-CN": "请在提供商设置中选择图片服务商。",
  },
  "例如：{modelId}": { en: "e.g. {modelId}", "zh-CN": "例如：{modelId}" },
  "点击模型 ID 新增模型，服务商沿用提供商设置。": {
    en: "Click a model ID to add it. The service provider is inherited from the provider settings.",
    "zh-CN": "点击模型 ID 新增模型，服务商沿用提供商设置。",
  },
  文本模型: { en: "Text model", "zh-CN": "文本模型" },
  视频模型: { en: "Video model", "zh-CN": "视频模型" },
  "提供商类型创建后不可修改，需要其他类型时请新建提供商。": {
    en: "The provider type cannot be changed after creation. Create another provider for a different type.",
    "zh-CN": "提供商类型创建后不可修改，需要其他类型时请新建提供商。",
  },
  "模型端点与提供商的模型类型不匹配。": {
    en: "The model endpoint does not match the provider's model type.",
    "zh-CN": "模型端点与提供商的模型类型不匹配。",
  },
  端点类型: { en: "Endpoint type", "zh-CN": "端点类型" },
  "OpenAI-compatible Images": { en: "OpenAI-compatible Images", "zh-CN": "OpenAI 兼容图片接口" },
  "OpenAI-compatible Videos": { en: "OpenAI-compatible Videos", "zh-CN": "OpenAI 兼容视频接口" },
  "文生图 / 图生图": { en: "Text to image / Image to image", "zh-CN": "文生图 / 图生图" },
  "文生图 / 图生图 / 图片编辑": {
    en: "Text to image / Image to image / Image edit",
    "zh-CN": "文生图 / 图生图 / 图片编辑",
  },
  "此模型采用 OpenAI 兼容规格，实际能力和输出选项以服务商为准。": {
    en: "This model uses OpenAI-compatible specifications. The provider determines which capabilities and output options are available.",
    "zh-CN": "此模型采用 OpenAI 兼容规格，实际能力和输出选项以服务商为准。",
  },
  "请输入有效的像素宽高，例如 1536×864。": {
    en: "Enter valid pixel dimensions, such as 1536×864.",
    "zh-CN": "请输入有效的像素宽高，例如 1536×864。",
  },
  "最多可配置 32 个像素尺寸。": {
    en: "You can configure up to 32 pixel sizes.",
    "zh-CN": "最多可配置 32 个像素尺寸。",
  },
  "请移除重复的像素尺寸。": {
    en: "Remove duplicate pixel sizes.",
    "zh-CN": "请移除重复的像素尺寸。",
  },
  "图片尺寸不符合模型要求。": {
    en: "The image size does not meet this model's requirements.",
    "zh-CN": "图片尺寸不符合模型要求。",
  },
  "图片尺寸不能超过 8000 万像素。": {
    en: "The image size cannot exceed 80 million pixels.",
    "zh-CN": "图片尺寸不能超过 8000 万像素。",
  },
  "宽高须为 16 的倍数，单边最大 3840 像素，宽高比须在 1:3 到 3:1 之间，总像素数须在 655,360 到 8,294,400 之间。":
    {
      en: "Width and height must be multiples of 16, with a maximum edge of 3840 pixels, an aspect ratio from 1:3 to 3:1, and a total pixel count from 655,360 to 8,294,400.",
      "zh-CN":
        "宽高须为 16 的倍数，单边最大 3840 像素，宽高比须在 1:3 到 3:1 之间，总像素数须在 655,360 到 8,294,400 之间。",
    },
  "Agnes 仅支持原生比例和档位对应的像素尺寸，例如 1024×1024 或 1312×736。": {
    en: "Use pixel sizes matching Agnes aspect ratios and resolution tiers, such as 1024×1024 or 1312×736.",
    "zh-CN": "Agnes 仅支持原生比例和档位对应的像素尺寸，例如 1024×1024 或 1312×736。",
  },
  "已有模型的像素尺寸与新服务商不兼容，请先调整尺寸。": {
    en: "Existing model sizes are incompatible with the new image service. Adjust the sizes first.",
    "zh-CN": "已有模型的像素尺寸与新服务商不兼容，请先调整尺寸。",
  },
  分辨率: { en: "Resolution", "zh-CN": "分辨率" },
  输出分辨率: { en: "Output resolution", "zh-CN": "输出分辨率" },
  "默认（1K）": { en: "Default (1K)", "zh-CN": "默认（1K）" },
  "当前模型不支持图片编辑，请选择支持图片编辑的模型。": {
    en: "This model does not support image editing. Choose a model with image editing enabled.",
    "zh-CN": "当前模型不支持图片编辑，请选择支持图片编辑的模型。",
  },
  "当前模型不支持所选画面比例，请重新选择。": {
    en: "This model does not support the selected aspect ratio. Choose another ratio.",
    "zh-CN": "当前模型不支持所选画面比例，请重新选择。",
  },
  "当前模型不支持所选分辨率，请重新选择。": {
    en: "This model does not support the selected resolution. Choose another resolution.",
    "zh-CN": "当前模型不支持所选分辨率，请重新选择。",
  },
  "填写 API 根地址，添加模型时只能选择当前提供商类型的端点。需要不同类型、地址或密钥时，请分别创建提供商。":
    {
      en: "Enter the API root. Models can only use endpoints matching this provider type. Create separate providers for different types, URLs or keys.",
      "zh-CN":
        "填写 API 根地址，添加模型时只能选择当前提供商类型的端点。需要不同类型、地址或密钥时，请分别创建提供商。",
    },
  "此端点类型需要提供商配置 API Key。": {
    en: "This endpoint type requires an API key on the provider.",
    "zh-CN": "此端点类型需要提供商配置 API Key。",
  },
  文生图: { en: "Text to image", "zh-CN": "文生图" },
  图生图: { en: "Image to image", "zh-CN": "图生图" },
  图片编辑: { en: "Image edit", "zh-CN": "图片编辑" },
  "请至少选择一项图片能力。": {
    en: "Select at least one image capability.",
    "zh-CN": "请至少选择一项图片能力。",
  },
  "当前模型不支持专用图片编辑，请选择支持图片编辑的模型。": {
    en: "This model does not support the dedicated image editing API. Choose a model with image editing enabled.",
    "zh-CN": "当前模型不支持专用图片编辑，请选择支持图片编辑的模型。",
  },
  "当前模型不支持参考图，请选择支持图生图或图片编辑的模型。": {
    en: "This model does not accept source images. Choose a model with image-to-image or image editing enabled.",
    "zh-CN": "当前模型不支持参考图，请选择支持图生图或图片编辑的模型。",
  },
  "当前模型需要来源图片，请先上传参考图或原图。": {
    en: "This model needs a source image. Upload a reference or an original image first.",
    "zh-CN": "当前模型需要来源图片，请先上传参考图或原图。",
  },
  "无法加载模型配置，请重试。": {
    en: "Unable to load model settings. Please retry.",
    "zh-CN": "无法加载模型配置，请重试。",
  },
  "正在加载模型配置…": {
    en: "Loading model settings…",
    "zh-CN": "正在加载模型配置…",
  },
  "点击模型 ID 新增模型，并选择对应的端点类型": {
    en: "Click a model ID to add it, then choose its endpoint type",
    "zh-CN": "点击模型 ID 新增模型，并选择对应的端点类型",
  },
  "通过标准 /models 接口获取模型 ID；不支持时可手动新增。": {
    en: "Fetch IDs through the standard /models endpoint. Add models manually if unsupported.",
    "zh-CN": "通过标准 /models 接口获取模型 ID；不支持时可手动新增。",
  },
  "{status} · {count} 个模型 · {credential}": {
    en: "{status} · {count} models · {credential}",
    "zh-CN": "{status} · {count} 个模型 · {credential}",
  },
  "同一提供商下不能配置端点类型和模型 ID 均相同的模型。": {
    en: "A provider cannot contain models with the same endpoint type and model ID.",
    "zh-CN": "同一提供商下不能配置端点类型和模型 ID 均相同的模型。",
  },
};
