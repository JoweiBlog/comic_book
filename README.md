# 光帧 AI

一个只在本机运行的 NestJS 视频创作页。写一段描述，或选图片、视频，点击「一键成片」。页面会显示分析和生成进度，完成后可以播放、下载。

![创作页面](docs/preview.webp)

## 本地运行

1. 使用 Node.js 22.13 或更高版本。首次安装依赖运行 `npm ci`。视频抽帧需要 `ffmpeg` 和 `ffprobe`。Windows 可用 `winget install --id Gyan.FFmpeg -e` 安装。程序优先使用 `FFMPEG_BIN_DIR` 指定的目录，其次检查 WinGet 用户安装目录，最后使用 PATH。
2. 如果没有 `.env.local`，先从 `.env.example` 复制一份。设置 `ANALYSIS_PROVIDER=qianwen`，填写北京地域的 `QIANWEN_API_KEY` 即可同时分析素材和生成视频。请勿提交密钥。
3. 运行 `npm start`，打开 [本地创作页](http://127.0.0.1:3000)。开发时也可以用 `npm run start:dev`。修改配置后重启服务。

默认生成 4 秒、720P、16:9 的 MP4。HappyWan 支持选择 2、4、8、12 秒，兼容视频网关从 4 秒起。想验证连通性，可以选 2 秒、480P 做小样。实际模型调用会计费。

## 模型配置

| 环节 | 默认配置 | 说明 |
| --- | --- | --- |
| 千问分析 | `ANALYSIS_PROVIDER=qianwen`，`QIANWEN_ANALYSIS_MODEL=qwen3.5-flash` | [视觉模型](https://platform.qianwenai.com/docs/models/qwen3-5-flash)接收描述、图片与视频抽帧。分析和视频使用同一地域和密钥，分析地址自动将视频接口末尾的 `/api/v1` 替换为 `/compatible-mode/v1`。 |
| 可选的 OpenAI 或 New API 分析 | `ANALYSIS_PROVIDER=openai` | 在 `OPENAI_BASE_URL` 填发放密钥的平台提供的接口地址。以 `/v1/chat/completions` 结尾时使用 [Chat Completions](https://docs.newapi.pro/en/docs/api/ai-model/chat/openai/createchatcompletion)，以 `/v1` 或 `/v1/responses` 结尾时使用 [Responses](https://docs.newapi.pro/en/docs/api/ai-model/chat/openai/createresponse)。`OPENAI_MODEL` 应为该平台开通的视觉模型。优先读取 `CODEX_API_KEY`，留空时读取 `OPENAI_API_KEY`。 |
| 官方视频接口 | `QIANWEN_API_FORMAT=happywan`，`QIANWEN_MODEL=happywan` | 默认使用千问 AI 平台北京地域。需使用该地域的密钥并开通 [HappyWan](https://platform.qianwenai.com/docs/api-reference/video-generation/happywan-video/create-task)。如使用阿里云百炼，请把 `QIANWEN_BASE_URL` 改为[业务空间专属地址](https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)，保留末尾的 `/api/v1`。 |
| 可选的 OpenAI 兼容视频网关 | `QIANWEN_API_FORMAT=openai` | 同时设置网关的 `QIANWEN_BASE_URL`（通常以 `/v1` 结尾）、模型名和密钥。网关须支持 JSON 格式的 `POST /videos`、`GET /videos/{id}`，成功后返回视频直链或支持 `GET /videos/{id}/content`。仅支持聊天接口的网关无法生成视频。 |
| New API 视频接口 | `QIANWEN_API_FORMAT=newapi` | 通过 New API 的 `POST /v1/video/generations` 创建任务、`GET /v1/video/generations/{task_id}` 查询进度并下载 `url`。复用分析用的 `OPENAI_BASE_URL` 网关地址（会去掉 `/chat/completions` 或 `/responses` 后缀）和 `CODEX_API_KEY`，把 `QIANWEN_MODEL` 设为网关提供的视频模型名。只发送单张参考图（首位素材或视频首帧），其余素材由分析提示词表达。 |

使用 APIcodex 时，设置 `ANALYSIS_PROVIDER=openai`、`OPENAI_BASE_URL=https://apicodex.cn/v1/chat/completions` 和 `OPENAI_MODEL=gpt-5.4`。将该平台的密钥填到 `CODEX_API_KEY`。视频生成仍使用 `QIANWEN_API_KEY`。要改回千问分析，只需将 `ANALYSIS_PROVIDER` 设为 `qianwen` 后重启服务。

## 素材与数据

- 每次可上传 4 个素材，其中最多 1 段视频。图片支持 JPG、PNG、WebP，单张不超过 10 MB，单边 240–8000 像素。视频支持 MP4、MOV，H.264 或 H.265，2–45 秒，24–60 帧/秒，单边 240–4096 像素，不超过 50 MB。
- 分析模型接收文字、图片和按时间顺序抽取的 4 帧画面，不分析音轨。默认模式将原始参考素材交给 HappyWan。视频和大于 2 MB 的图片会使用[临时存储](https://docs.qwencloud.com/api-reference/more/upload-file-get-temporary-url)，小图片使用 Base64。兼容网关模式只传第一份素材的图片或抽帧作为 `input_reference.image_url`，其余信息由提示词表达。
- 创作记录保存在本机 SQLite 数据库 `data/videos.sqlite` 的 `video_jobs` 表中。Node.js 自带 SQLite，首次运行自动建表。每条记录包含创建时间、标题（描述的前 100 个字符）、生成参数、任务状态、远端任务编号、本地视频路径和错误信息。请一起备份 `data/videos.sqlite` 和 `outputs/`。
- 成片先下载到临时文件，完成后保存为 `outputs/<本地任务编号>.mp4`。刷新页面或重启服务后会显示最近的成片，点击「创作记录」可查看其他作品。启动时会补录旧版生成的、本地任务编号命名的 MP4。
- 服务一次接受一个新任务。拿到远端任务编号后，重启服务会继续查询未完成的任务。如果网络中断导致查询或下载失败，可点击「继续查询」取回原任务。提交时中断且未收到编号，请先到视频平台核对，以免重复付费。分析时中断需要重新提交素材。

## 接口与测试

- `POST /api/videos` 接收 `multipart/form-data`，参数为 `prompt`、可重复的 `files`、`ratio`、`duration`、`resolution`。文本与素材至少提供一个，成功返回 HTTP 202 和本地任务 `id`。
- `GET /api/videos/options` 返回分析服务与视频接口类型，不包含密钥。
- `GET /api/videos` 按创建时间倒序返回本机创作记录。
- `GET /api/videos/{id}` 返回 `status`，提交成功后提供远端任务编号 `providerTaskId`，完成时提供 `videoUrl`，失败时提供 `error`。
- `POST /api/videos/{id}/resume` 用于恢复 `canResume=true` 的记录，仅查询已提交的任务和下载原成片。
- `npm test` 编译项目并启动本地模拟接口，使用 FFmpeg 生成测试素材。无需真实密钥，不调用付费接口。
