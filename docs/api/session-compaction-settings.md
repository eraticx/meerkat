# 长会话压缩设置

项目对话和独立对话共用当前运行环境中的一份压缩触发比例。Desktop 入口为“设置 → 模型设置 → 长会话压缩”，与快速模型位于同页，分别加载和保存。页面地址为 `/settings/models`；旧的 `/settings/default-models` 和 `/settings/long-sessions` 地址均跳转到此页面。设置保存到全局 `meerkat.json` 的 `sessionCompaction`，不写入业务数据库或 Session 历史。

## 读写契约

```text
GET /api/session-compaction-settings
PUT /api/session-compaction-settings
```

GET 返回当前设置，PUT 完整替换此设置并返回已保存值，成功均为 `200`。请求和响应使用同一严格对象：

```json
{ "triggerPercent": 80 }
```

`triggerPercent` 必填，接受整数 50–95；小数、字符串、超出范围、缺少字段或多余字段返回 `400 INVALID_REQUEST`。已有全局配置没有 `sessionCompaction` 时默认使用 80%，不改写其他配置。

LocalClient 提供 `getSessionCompactionSettings(signal?)` 与 `updateSessionCompactionSettings(input)`；请求和响应均通过 Protocol schema 校验，错误使用现有 `MeerkatApiError`。

## 应用规则

- Backend 从所选配置模型的 provider/model 身份读取明确配置的 `contextLength`；适配器提供的通用 `contextWindow` 默认值不能代替显式配置。未填写时关闭自动压缩，手动 compact 仍可使用。
- 显式上下文长度为 `C`，全局触发比例为 `P` 时，Pi 的预留量为 `round(C × (100 - P) / 100)`。例如 `C = 128000`、`P = 80` 对应 `reserveTokens = 25600`。
- Pi 继续使用其原有严格大于比较：估算上下文 Token 超过 `contextWindow - reserveTokens` 后，在 Pi 的下一次检查中压缩。界面实时用量百分比保持现有统计口径，可能与触发估算略有差异。
- 每次后续设置读取使用当前全局比例，已经开始的请求或压缩不被取消；切换模型后基于所选模型重新解析。
- Pi 的 `enabled` 与 `keepRecentTokens` 保持其有效值，包括匹配的保留量模型覆盖；全局百分比覆盖 Pi 的 `reserveTokens` 设置。Pi 已关闭自动压缩或 Host 原有续写/失效规则禁止压缩时，不强行启用。
- 不新增摘要专属输出上限，摘要仍受模型和服务商输出约束；不更改原始 Session Entry 历史。

按仓库当前策略，此功能通过源码审查、格式、Lint、类型检查和构建验证；未运行自动化测试、浏览器交互或真实模型压缩验收。
