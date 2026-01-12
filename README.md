## 适用范围

本说明面向（`digital_demo`）项目的本地运行、联调验证与常见排障。文中命令均按你的机器绝对路径编写，可直接复制执行。

---

## 0. 前置条件（建议）

- **Node.js**：建议 `>= 18`（`server.mjs` 使用内置 `fetch`）
- **npm**：与 Node 配套
- **浏览器**：建议 Chrome（语音识别 Web Speech API 兼容性最好）
- **可选：Python / GPU**：仅当你要启用 LiveTalking 数字人服务

---

## 1. 环境变量配置（必做）

项目通过根目录的 `env.local` 读取配置（`server.mjs` 会同时读取 `env.example` 与 `env.local`，并以 `env.local` 覆盖）。

### 1.1 新建/编辑 `env.local`

路径：`./digital_demo/env.local`

建议内容（示例）：

```bash
# ---- Server ----
PORT=8787
HOST=127.0.0.1

# ---- Dify ----
DIFY_API_BASE=https://api.dify.ai
DIFY_API_KEY=replace_me
DIFY_DEFAULT_USER=demo-user

# ---- LiveTalking（可选）----
LIVETALKING_BASE=http://127.0.0.1:8010
```

提示：

- **不要把真实 `DIFY_API_KEY` 提交到公开仓库**
- 如你只验证 UI/ASR，可暂时不配 Dify；但点“发送/对话”会报缺少 Key

---

## 2. 启动方式 A：一键演示（推荐）

该方式只启动 Node 服务端（它会自动托管 `DigitalOrderingTool/build/` 的前端构建产物），适合演示与联调。

### 2.1 启动

打开终端执行：

```bash
cd /digital_demo
npm run dev
```

看到类似输出：

- `Demo server running: http://127.0.0.1:8787`

### 2.2 打开页面

浏览器访问：

- `http://127.0.0.1:8787`

### 2.3 快速自检（推荐）

新开一个终端：

```bash
curl -sS http://127.0.0.1:8787/api/health
```

期望返回：`{"ok":true,...}`

---

## 3. 启动方式 B：前后端分离开发（热更新）

该方式适合前端开发调试：Vite 在 `3000` 提供热更新，API 仍由 Node（8787）提供。

### 3.1 终端 1：启动 API/代理（8787）

```bash
cd ./digital_demo
npm run dev
```

### 3.2 终端 2：启动 Vite 前端（3000）

```bash
cd ./digital_demo/DigitalOrderingTool
npm i
npm run dev
```

浏览器访问：

- `http://localhost:3000`

说明：

- `DigitalOrderingTool/vite.config.ts` 已将 `/api`、`/ordertest` 代理到 `http://127.0.0.1:8787`
- 前端代码里使用 `fetch('/api/...')` 即可同一套代码跑两种模式

---

## 4. 启动方式 C：完整链路（含 LiveTalking 数字人）

当你希望“网页里数字人能实时说话/出视频”时，需要额外启动 LiveTalking（默认 8010）。

### 4.1 启动 LiveTalking（8010）

在终端执行（示例命令，以 LiveTalking 官方参数为准）：

```bash
cd ./digital_demo/LiveTalking
python3 app.py --transport webrtc --model wav2lip --avatar_id my_custom_avatar --listenport 8010
```

说明：

- `my_custom_avatar` 在本仓库路径：`LiveTalking/data/avatars/my_custom_avatar/`
- 若你的环境没有 GPU/依赖未装好，LiveTalking 可能无法启动；此时可先跑不含数字人播报的链路（仍可使用聊天与购物车）

### 4.2 验证 LiveTalking 是否可连

浏览器打开 LiveTalking 自带页面（本机）：

- `http://127.0.0.1:8010/dashboard.html`

能在页面里点 start 并看到视频，说明 LiveTalking 服务基本 OK。

### 4.3 让 Demo 接入 LiveTalking

确保 `env.local` 里配置：

- `LIVETALKING_BASE=http://127.0.0.1:8010`

然后启动 Demo（方式 A 或 B），页面左上角会显示连接状态：

- `LIVE`：已连接
- `连接中…`：协商中
- `未连接`：连接失败（见“排障”）

---

## 5. Dify 联调验证（建议用 curl）

### 5.1 非流式（收集流后返回 JSON）

```bash
curl -sS http://127.0.0.1:8787/api/dify/run \
  -H 'Content-Type: application/json' \
  -d '{"query":"我想点一份牛肉面，不要葱。"}'
```

### 5.2 流式（SSE）

```bash
curl -N http://127.0.0.1:8787/api/dify/stream \
  -H 'Content-Type: application/json' \
  -d '{"query":"给我推荐一个双人套餐，并加入购物车。"}'
```

你会看到 `event: answer` 的增量输出。

---

## 6. 菜单/价格数据验证

```bash
curl -sS http://127.0.0.1:8787/api/menu | head -n 60
```

关注字段：

- `priceMap`：菜名→价格
- `comboDetailsMap`：套餐→说明（包含内容/优惠说明）

---

## 7. 常见提示与排障（高频）

### 7.1 数字人有画面没声音

- 原因：浏览器自动播放策略限制音频
- 处理：点击页面右上角“**点击开启声音**”，或先点一次输入框/按钮再触发播报

### 7.2 麦克风识别不可用

- 优先用 Chrome
- 检查浏览器地址栏麦克风权限是否允许
- 不支持时可直接用文本输入（功能不受影响）

### 7.3 LiveTalking 连接失败

- 先确认 `http://127.0.0.1:8010/dashboard.html` 能否正常播放
- 确认 `env.local` 的 `LIVETALKING_BASE` 指向正确
- 注意端口占用：`8010`/`8787`/`3000`

### 7.4 Dify 报“Missing required env”

- `env.local` 未配置 `DIFY_API_BASE`/`DIFY_API_KEY`，或配置有空格/引号问题

---

## 8. 构建前端（需要时）

当你修改了 `DigitalOrderingTool/` 前端并希望用“方式 A（单端口）”演示最新 UI，可执行构建：

```bash
cd /Users/xuan/Downloads/digital_demo/DigitalOrderingTool
npm run build
```

需要删除之前build的内容或缓存时，可运行指令： rm -rf build

构建产物会输出到：

- `DigitalOrderingTool/build/`

`server.mjs` 会在**每次请求时**优先选择该目录托管（无需重启也能生效，但建议刷新浏览器并注意缓存）。


