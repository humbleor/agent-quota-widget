# Agent Quota

把本机 **Codex、Gemini (Antigravity)、DeepSeek、Grok** 的实时额度同步到 **iPhone** 与 **Android** 桌面小组件。

- **无黑框后台同步**：Windows 登录即在后台静默运行，不再常驻命令行窗口。
- **免费云端中转**：通过免费 **Cloudflare Workers + KV** 同步脱敏后的百分比/余额 JSON，同时打通 iPhone 和 Android（也完全保留原 iCloud Drive 方案）。
- **零账号上云**：所有登录态与凭据 100% 留在你本机的 Magpie 与 `agy` 中；云端使用**读写双密钥分离**，手机端只持有只读密钥。
- **双端交互一致（品牌 Logo 深色四圆环）**：
  - 点 **Codex / Gemini / Grok**：原地循环切换可用周期（如 `5h ↔ 7天`）。
  - 点 **DeepSeek**：隐私隐藏 / 显示余额（`¥12.15 ↔ ¥••••`）。
  - 点 **底部时间栏**：立刻从云端手动刷新最新数据。

```text
[Windows 后台静默运行（无黑框）]
  Magpie (Codex/DeepSeek/Grok) + agy (Gemini)
        │  PUT /quota (WRITE_TOKEN)
        ▼
  Cloudflare Workers + KV（免费，24小时在线）
        │  GET /quota (READ_TOKEN，严格只读)
        ├────────────────────────────┐
        ▼                            ▼
  iPhone (Scriptable)      Android (开源小 APK)
```

---

## 第 1 步：免费部署 Cloudflare Workers（约 5 分钟，无需绑卡）

1. 打开 [dash.cloudflare.com](https://dash.cloudflare.com) 用邮箱免费注册账号。
2. 在本仓库根目录打开 PowerShell，进入 `worker` 目录并登录 Cloudflare（会自动打开浏览器点一下授权）：

```powershell
cd worker
npx wrangler login
```

3. 复制配置模板并创建免费的 KV 存储空间（用来存最新一份额度 JSON）：

```powershell
Copy-Item wrangler.example.toml wrangler.toml
npx wrangler kv namespace create QUOTA_KV
```

   命令行会输出一段包含 `id = "xxxxxxxxxxxxxxxx"` 的内容。打开 `worker/wrangler.toml`（已在 `.gitignore` 中忽略，不会上传到 GitHub），把 `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` 替换成你刚拿到的这串 `id`。

4. 生成两把**不同**的随机强密钥（分别用作电脑写入 `WRITE_TOKEN` 和手机读取 `READ_TOKEN`）：

```powershell
npm run gen-token
npm run gen-token
```

   记下这两串随机字符，然后把它们加密保存到 Cloudflare（不会写进代码仓库）：

```powershell
npx wrangler secret put WRITE_TOKEN
npx wrangler secret put READ_TOKEN
```

5. 一键部署上线：

```powershell
npx wrangler deploy
```

   成功后命令行会打印你的专属网址，例如：
   `https://agent-quota-relay.你的用户名.workers.dev`

   用浏览器打开 `https://你的网址/health`，看到 `{"ok":true}` 即部署成功。

---

## 第 2 步：Windows 一键安装无黑框静默同步

确保电脑已安装 Node.js 22+、运行中的 Magpie（默认 `127.0.0.1:3425`，建议在 Magpie 设置为定时读取额度）以及已登录的 Antigravity CLI（`agy`）。

在仓库根目录执行一键安装脚本：

```powershell
powershell -ExecutionPolicy Bypass -File windows\install-task.ps1
```

按提示粘贴你的 **Cloudflare 网址** 和 **写入密钥 `WRITE_TOKEN`**（输入时自动隐藏），脚本会：
1. 把配置加密/受限保存到当前用户的 `%LOCALAPPDATA%\AgentQuota\config.json`（仅当前 Windows 用户可读，不在代码目录内）；
2. 立刻试跑一次同步，看到 `codex=ok gemini=ok ... cloud=ok` 即连通；
3. 自动注册 Windows 计划任务 `AgentQuotaSync`，以后每次开机登录都会通过 `windows/run-hidden.vbs` **完全无黑框**在后台每 5 分钟同步一次。

如需停止并卸载后台同步：

```powershell
powershell -ExecutionPolicy Bypass -File windows\uninstall-task.ps1
# 如需连同本地配置文件一起删除，加 -PurgeConfig
```

> **仍想继续使用 iCloud Drive？** 完全兼容！你可以继续运行 `node windows/sync.mjs --watch "iCloud Drive 的 AgentQuota 文件夹路径"`，或在 `install-task.ps1` 的可选提示中同时填入 iCloud 文件夹路径。

---

## 第 3 步：在 iPhone 添加小组件（Scriptable）

1. 在 App Store 安装 **Scriptable**（建议使用 iOS 17+ 与最新版 Scriptable 以获得桌面原地点击无跳屏体验）。
2. 在 Scriptable 新建脚本 `AgentQuota`，粘贴 `iphone/AgentQuota.js` 全文。
3. 直接点击运行一次，在弹出的菜单选 **「配置云端网址与读取密码」**，填入你的 Cloudflare 网址和 **`READ_TOKEN`**（自动存入 iOS 钥匙串），保存后即可看到预览。
4. 回到主屏幕长按 → 添加 **Scriptable 中号小组件** → 编辑小组件把 Script 选为 `AgentQuota`。
   - **点 Codex / Gemini / Grok**：切换 `5h ↔ 7天`（循环当前可用周期）。
   - **点 DeepSeek**：隐藏 / 显示余额（`¥12.15 ↔ ¥••••`）。
   - **点底部时间栏**：立刻从云端拉取最新额度。
   - *(仍支持旧的 iCloud Drive `AgentQuota` 文件书签模式，以及小组件 Parameter 预设默认周期如 `codex=weekly gemini=weekly`。)*

---

## 第 4 步：在 Android 手机安装开源小组件 APK

Android 工程位于 `android/`（纯 Kotlin + Jetpack Glance + Android Keystore AES-256-GCM 硬件加密存储，无任何第三方统计，已禁用系统云备份）。

### 方式 A：无需装 Android Studio，用 GitHub Actions 自动打包 APK（推荐）

1. 将本仓库推送到你自己的 GitHub 仓库（公开或私有均可）。
2. 打开 GitHub 仓库页面的 **Actions** → 选中 **Build Android APK** → 点击 **Run workflow**（或推送 `android/` 变更时会自动触发）。
3. 等待 2–3 分钟构建完成，在最下方 **Artifacts** 点击下载 `agent-quota-android-apk`，解压得到 `app-debug.apk` 发到手机安装。

### 方式 B：本地 Android Studio / Gradle 编译

用 Android Studio 打开 `android/` 目录，直接运行或执行 `gradle -p android assembleDebug` 即可在 `android/app/build/outputs/apk/debug/app-debug.apk` 生成安装包。

### 手机端使用

1. 打开 **Agent Quota** App，填入你的 **Cloudflare 网址** 和 **读取密码 `READ_TOKEN`**。
2. 点击 **「保存并立即同步」**，确认上方预览卡片已显示最新数据。
3. 点击 **「添加小组件到桌面」**（或长按手机桌面空白处 → 添加小组件 → 选择 **Agent Quota**）。
4. 后台每 15 分钟自动静默刷新；桌面小组件支持原地点击交互（无需打开 App）：
   - **点 Codex / Gemini / Grok**：循环切换周期（`5h ↔ 7天` 等）。
   - **点 DeepSeek**：隐藏 / 显示余额（`¥12.15 ↔ ¥••••`）。
   - **点底部时间栏**：立刻手动同步最新额度。

---

## 安全设计说明

- **账号零上云**：Cloudflare 只存储脱敏后的额度百分比、余额字符串与重置时间；Worker 端内置白名单校验，自动剥离一切多余字段并限制上传体 ≤ 16 KB。
- **读写分离**：电脑持有 `WRITE_TOKEN`（只写），手机仅持有 `READ_TOKEN`（只读），使用 SHA-256 恒定时间比对；强制 HTTPS + `Authorization: Bearer` 请求头传输（不拼接在 URL 中）。
- **本机加密保存**：iPhone 使用 iOS `Keychain`，Android 使用 `AndroidKeyStore` AES-256-GCM 加密且设置 `allowBackup="false"`，Windows 配置文件仅限当前用户读写。

---

## 本地验证

运行 Worker、Windows 同步器与 iPhone 小组件全部单元测试：

```powershell
node --test
```

参考链接：[Magpie 集成接口](https://github.com/yetone/magpie/blob/main/docs/integrating.md) · [Scriptable 文档](https://scriptable.app/docs/) · [Jetpack Glance 文档](https://developer.android.com/develop/ui/compose/glance)
