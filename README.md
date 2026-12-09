# English Learning Studio

> Cross-platform offline-first PWA English learning workbench with custom textbook management, in-app PDF annotation snapshots, audio/video playback, IndexedDB storage, and optional Supabase cloud sync.

## Quick Start

```bash
pnpm install
cp .env.example .env   # Optional: add your own Supabase URL & public anon key
pnpm dev
```

Build for production:

```bash
pnpm build
pnpm test
```

---

# English Learning Studio

个人英语学习工作台。项目在 `~/Projects/English-Learning-Studio`，当前版本 `0.1.1`。以响应式 PWA 为主，适配 Mac 浏览器和 Android/iPad/iPhone 浏览器；同一份 Web 应用可安装到主屏幕。

## 当前能力

- 首页、教材库、单元学习区、学习笔记、设置与云同步界面。
- 内置 Cambridge English Empower 第二版示例目录、原创单页 PDF 和英语听力 WAV，可立即试读/播放。
- 添加自定义教材/单元；导入 PDF、MP3/M4A/WAV/OGG、MP4/MOV/WebM、PNG/JPG/WebP。教材目录、资源 Blob、笔记和进度保存在当前浏览器 IndexedDB。
- PDF 使用应用内阅读器，支持翻页、输入页码、保存阅读进度、在当前页手写标注并保存带标注的 PNG 截图；标注需保存成截图才能留存，翻页或关闭阅读器会清除未保存的标注；原 PDF 不会被修改。仍不支持文字选择或缩放。音频、视频使用浏览器播放器。
- Supabase 邮箱登录/注册、按更新时间合并笔记/进度，并合并不同设备新增的 Unit；截图通过带版本的离线队列上传私有 Storage，同一账号设备只下载本机尚无的截图。
- Service Worker 缓存应用壳，支持安装和离线打开已缓存应用界面。

## 本地运行

需要 Node.js 20+ 和 pnpm。当前 Mac 可直接使用 Codex 附带运行时：

```sh
cd ~/Projects/English-Learning-Studio
./scripts/studio install
./scripts/studio dev
```

`./scripts/studio test` 运行自动化单元测试，并在 PGlite 中执行十份 Supabase migration、迁移重跑和双用户 RLS 隔离检查。`./scripts/studio build` 执行 TypeScript 检查与生产构建。

其他设备或其他 Mac 安装 Node.js/pnpm 后可使用相同命令。

Mac 打开终端显示的 `http://localhost:5173`。同一 Wi-Fi 下 Android 可用 `http://<Mac局域网IP>:5173` 预览（此 HTTP 地址不具备 PWA 安装和云端 Auth 所需的 HTTPS 安全上下文）。正式跨设备安装需要部署到 HTTPS 静态站点。历史私有站点地址（目前不是本地最新版本）：[https://english-learning-studio-study.my-team-7399.chatgpt.site](https://english-learning-studio-study.my-team-7399.chatgpt.site)。该站点为 Sites 所有者私有地址；先在浏览器登录创建站点的同一 ChatGPT 账号再打开。2026-11-06 的未登录请求返回 401；所有者登录态下的外部设备访问尚未实测。HTTP 仅用于可信网络内的本地预览，请勿在 HTTP 预览中填写账号或密钥；不同地址的浏览器数据互相独立。

### 同一 Wi-Fi 下的临时预览

现有 `dist/` 完整时，在 Mac 终端运行以下命令可启动或复用本机预览，不会重新构建或停止其他服务：

```sh
cd ~/Projects/English-Learning-Studio
python3 scripts/local-preview.py
```

如需同一 Wi-Fi 内的平板预览，改为运行 `python3 scripts/local-preview.py --lan`，并在平板打开命令显示的局域网地址。端口被其他程序占用时脚本会提示，不会结束该程序。该命令不设置开机自启；Mac 重启后可再次运行。启动器测试可用 `python3 tests/integration/local-preview-launcher.py` 执行。

局域网服务允许同网络可达该地址的设备获取应用文件，仅用于可信网络；不要在 HTTP 地址输入云账号或密钥。各设备的 IndexedDB 彼此独立，HTTP 预览不能证明云同步、PWA 安装或设备兼容。网络地址变化后需重新运行并更新地址；HTTPS 部署方式见 `docs/DEPLOYMENT.md`。

## 安装 PWA

先用同一个 ChatGPT 账号打开上方的私有站点地址，然后按设备安装：

应用“设置与同步”页还提供“安装到设备”卡片：支持 `beforeinstallprompt` 的浏览器会显示一键安装按钮；Safari、iOS/iPadOS 及不提供安装事件的浏览器可展开手动步骤。

- **Mac**：Safari 菜单“文件 → 添加到程序坞”；Chrome/Edge 地址栏附近选择“安装应用”。
- **Android 平板**：Chrome/Edge 打开站点，浏览器菜单选择“安装应用”或“添加到主屏幕”。
- **iPhone/iPad**：Safari 分享菜单选择“添加到主屏幕”。

这是浏览器 PWA，不是 APK 或原生 macOS 安装包。当前只验证了本机无头浏览器流程；OPPO Pad 3 Pro、Mac Safari/Chrome 的私有站点登录和安装仍需实机确认。

## 生成静态 HTTPS 部署包

没有已授权的托管账户时，可先在本机生成可上传的静态站点 ZIP：

```sh
./scripts/package-static-site.sh
```

脚本会构建并校验 ZIP，文件保存在被 Git 忽略的 `release/` 目录。将 ZIP 解压后，把其中的文件直接上传到你控制的静态 HTTPS 站点根目录。完整路径检查、Supabase URL 配置和当前私有站点限制见 [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md)。生成包不包含源码或 `.env` 文件。

## 云同步配置

真实云同步不是本地模拟。创建一个专用于本应用的 Supabase 项目并启用 Email Auth。在应用“设置与同步”页点“下载完整初始化 SQL”，即可直接取得与项目 migrations 同步的 SQL 文件；也可在源码目录运行下方命令生成同一文件：

```sh
./scripts/export-supabase-setup.sh > /private/tmp/english-learning-studio-supabase-setup.sql
```

打开生成的文件，将全部内容粘贴到 Supabase SQL Editor 执行。也可以逐一执行 `supabase/migrations/001_study_sync.sql` 至 `010_progress_conditional_writes.sql`。然后在应用“设置与同步”填入 Project URL 与 Publishable/anon Key，注册并登录同一账号；各设备都需输入同一 Project URL 和公开 key（保存在各浏览器本机），再登录同一应用账号；应用在前台联网时每分钟检查更新，也可点“同步”立即拉取。迁移为用户数据表和私有截图 bucket 配置 RLS，并防止较旧的延迟写入覆盖较新云记录。已有云端项目需先备份、更新所有设备至支持条件写入的新版本，再依次执行尚未应用的迁移，直至 `010_progress_conditional_writes.sql`；执行 008 后旧客户端无法写入笔记，执行 010 后旧客户端无法写入进度；不升级数据库时同步会提示需要迁移。截图在其他设备被删除后，已确认且无待处理任务的本地副本会随同步移除；存在待处理任务或无法确认来源的本地文件会保留。若需重新同步保留的文件，可在相应单元资料中选择“保留并重新同步”，应用会将其作为新截图排队；也可先备份。旧版客户端可能在并发上传时留下云存储孤儿，不能视为已彻底清理。网络错误、HTTP 408/429/5xx 及 PostgreSQL 死锁/序列化冲突（40P01/40001）会按 1/3/8 秒间隔重试最多三次；403 等权限错误不自动重试，待同步数据会保留。不要使用 service-role key。

当离线修改与云端的笔记或学习进度不一致时，当前源码会保留本地版本并在对应单元显示云端版本；可先记录需要的内容，再确认使用本地版本同步。完整备份也保留已取得的冲突版本。升级所有客户端并应用 010 后，进度使用条件写入；旧队列没有基线时仍依赖时间戳，自定义授权或特权客户端可能绕过限制，尚未在真实云端验收。

邮箱验证回跳：Supabase Dashboard 的 Auth → URL Configuration 中，将 Site URL 设为上方 HTTPS 站点地址，并把该地址加入 Redirect URLs。应用注册时会把当前页面 origin 作为 `emailRedirectTo`；若要在本机开发环境测试邮箱注册，也需将本机地址加入允许列表。Supabase 要求回跳地址匹配 Redirect URLs allowlist，详见[官方重定向配置](https://supabase.com/docs/guides/auth/redirect-urls)和[邮箱密码注册说明](https://supabase.com/docs/guides/auth/passwords)。

本地或自托管 Vite 构建可将 `.env.example` 复制为 `.env.local` 并填入上述公开值，作为设置页的构建时默认值；已有浏览器本地配置优先。Vite 会把默认值编入公开前端文件，因此只能填写 Project URL 与 publishable/anon key，绝不能填写 service-role key。

导入截图或在 PDF 阅读器点“标注”后保存当前页截图，都会保存在当前 Unit；符合云端限制的 PNG/JPEG/WebP 图片加入待同步队列，登录账号后可自动同步，也可在单元页点“上传云端”。超过 30 MiB 的截图仍保存在本机，但不会加入云端队列。PDF/音频/视频原始文件不自动上传，避免云端存储费用。

## 导入教材

首页/教材库点“添加教材”，在教材卡片添加 Unit；打开单元后选“导入学习资料”。可在每项资料旁点“移除”删除当前单元的导入副本；原文件不被移动或删除。文件保存在当前浏览器配置文件的 IndexedDB；清理站点数据前请导出/备份（可在“设置与同步”下载 ZIP 完整备份；恢复时校验文件并只补入未存在的记录。）

如果旧版产生了同一单元的多条历史笔记，当前界面展示最新记录，完整备份会保留这些记录；请使用更新后的版本恢复。应用不会自动删除这些历史笔记。

当前单个 ZIP 使用普通 ZIP 格式，完整归档接近 4 GiB 时会拒绝生成，不会修改本地资料；暂不支持分卷或 ZIP64。浏览器内存不足也可能使较小备份失败，请保留导入媒体的原始文件。

## 检查

```sh
pnpm test
pnpm build
```

项目全貌、架构、已验证结果和后续交接详见 [`docs/AI_PROJECT_HANDOFF.md`](docs/AI_PROJECT_HANDOFF.md)。

> 更新已有云端项目时，执行 005 后请在所有设备刷新到最新版本；旧版客户端仍使用旧的截图冲突键，无法继续上传截图。迁移前请备份数据库，并先在测试项目验证。

