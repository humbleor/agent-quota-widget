# Agent Quota

把本机 **Codex、Gemini (Antigravity)、DeepSeek、Grok** 的实时额度同步到 **iPhone** 与 **Android** 桌面小组件，并支持 **免费多用户共享中转（Cloudflare D1）**——只需管理员部署一份，朋友凭邀请码 1 分钟上手，**无需注册 Cloudflare**。

- **无黑框后台同步**：Windows 开机登录即在后台静默运行；额度无变化时自动去重跳过上传（每 30 分钟心跳一次）。
- **多人隔离 & 零账号上云**：所有登录态 100% 留在各自电脑的 Magpie / `agy` 中；云端基于 **Cloudflare D1（免费每天 10 万次写入 / 500 万次读取）** 按哈希密钥完全隔离每个人的数据，不存明文密钥、不存邮箱账号。
- **双端品牌 Logo 四圆环交互**：
  - 点 **Codex / Gemini / Grok**：原地切换可用周期（`5h ↔ 7天`），Android 桌面自带无闪烁圆环展开动画。
  - 点 **DeepSeek**：隐私隐藏 / 显示余额（`¥12.15 ↔ ¥••••`）。
  - 点 **底部时间栏**：立刻从云端手动刷新。

```text
[每个人的电脑（后台静默无黑框）]
  Magpie + agy ──PUT /quota (各自专属 aqw_ 写密钥)──▶ Cloudflare Workers + D1（免费，多人隔离）
                                                            │  GET /quota (各自专属 aqr_ 读密钥)
                                          ┌─────────────────┴─────────────────┐
                                          ▼                                   ▼
                                   iPhone (Scriptable)              Android (通用开源 APK)
```

---

## 朋友使用指南（无需注册 Cloudflare，快速上手）

> **公益共享体验节点（免自建，直接试用）**
> - **中转网址**：`https://agent-quota-relay.humbleor.workers.dev`
> - **邀请码**：`agent-quota-2026`
> - **说明**：该节点由作者免费提供，注册后会生成**仅属于你自己的隔离密钥**，各用户数据完全隔离且不上传任何账号凭据。由于基于 Cloudflare 免费额度（`*.workers.dev` 在国内通常需要代理访问），不保证长期可用，邀请码也可能随时更换（不影响已注册用户）；长期自用或需国内直连，建议按下方「管理员指南」5 分钟免费自建。

### 1. 使用前准备（电脑端安装与安全说明）

在运行同步脚本前，请先在**你自己的 Windows 电脑**上准备好以下环境：

1. **安装并登录 [Magpie](https://github.com/yetone/magpie)（用于读取 Codex / DeepSeek / Grok 额度）**：
   - 请从官方 GitHub 仓库下载正版 Magpie，在本机登录你要监控的 Agent 账号，并保持 Magpie 运行（默认提供本机接口 `127.0.0.1:3425`）。
2. **（可选）安装并登录 Antigravity CLI（`agy`，用于读取 Gemini 额度）**：
   - 如需同步 Gemini 额度，请在本机登录 `agy`（在终端运行 `agy usage` 有正常输出即可）；不监控 Gemini 可跳过，不影响其他平台。
3. **安装 [Node.js 22+](https://nodejs.org/)**：
   - 后台同步脚本需要 Node.js 22+（建议使用 22.18+ 或 24 LTS，以支持 `--use-env-proxy` 自动走代理）。

> **账号安全说明（为什么不会因使用中转/小组件被盗号？）**
> - **零账号凭据上云**：所有 Agent 账号只登录并保存在你自己电脑的 Magpie / `agy` 中。同步脚本仅从本机读取**剩余额度百分比、DeepSeek 余额数字与重置时间**上传（中转服务端同样会按白名单字段过滤），**全程不读取、不上传、不存储任何密码、Cookie、Session、API Key 或邮箱**。
> - **隔离保护**：即使使用共享中转，或手机端读取密码（`aqr_...`）不慎泄露，对方最多只能看到额度数字，无法登录或盗用你的任何 Agent 账号。（注：仍请从官方渠道下载正版 Magpie 并保证本机系统安全。）

### 2. 电脑端开启无黑框静默同步
准备好上面的环境并拿到管理员给你的 **中转网址** 和 **邀请码** 后，下载或克隆本仓库，在仓库根目录打开 PowerShell 运行：

```powershell
powershell -ExecutionPolicy Bypass -File windows\install-task.ps1
```

按提示输入管理员给你的 **中转网址** 和 **邀请码**：
- 脚本会自动向中转服务申请一对**只属于你自己的**隔离密钥，并自动注册开机静默后台同步（运行在 Windows 离屏隐藏桌面 `AgentQuotaHidden`，彻底屏蔽 `agy.exe` 周期性后台自检弹窗）；
- Windows 11 用户在安装末尾会看到可选提示：将「默认终端应用程序」设为「Windows 控制台主机」以防止系统 DCOM 委派弹出 Windows Terminal（不影响手动打开 Windows Terminal，随时可在 Windows Terminal → 设置 → 启动 中改回）；
- 安装结束时屏幕会高亮打印你的 **手机端读取密码（`aqr_...`）**，把它复制到手机即可。

### 3. Android 手机添加小组件
1. 直接从 GitHub Releases 下载最新通用安装包（**免登录 GitHub、无需解压**）：
   https://github.com/humbleor/agent-quota-widget/releases/latest
2. 安装后打开 **Agent Quota**，填入管理员给的 **中转网址** 和你的 **读取密码（`aqr_...`）**，点 **「保存并立即同步」**。
3. 在手机桌面双指捏合 / 长按空白处 → **小组件 / 窗口小工具 / 安卓小部件** → 找到 **Agent Quota** 拖到桌面。

### 4. iPhone 添加小组件（Scriptable）
1. 在 App Store 安装 **Scriptable**（建议使用 iOS 17+ 与最新版 Scriptable）。
2. 复制最新脚本全文：
   https://raw.githubusercontent.com/humbleor/agent-quota-widget/main/iphone/AgentQuota.js
3. 在 Scriptable 新建脚本 `AgentQuota` 粘贴保存，点击右下角 **▶ 运行** → 选 **「配置云端网址与读取密码」** → 填入 **中转网址** 与你的 **读取密码（`aqr_...`）**（加密存入 iOS 钥匙串）。
4. 回到主屏幕添加 **Scriptable 中号小组件**，编辑小组件将 Script 选为 `AgentQuota`。

---

## 管理员指南：部署免费 Cloudflare D1 多用户中转（约 5 分钟）

> **老用户（已部署 KV 单人版）平滑升级说明**：直接按下面创建 D1、初始化表并设置 `INVITE_CODE` 后重新 `npx wrangler deploy` 即可。**你之前配置在自己电脑和手机里的 `WRITE_TOKEN` / `READ_TOKEN` 完全兼容，无需重新配置！**

1. 在 [dash.cloudflare.com](https://dash.cloudflare.com) 免费注册账号（无需绑卡）。
2. 进入 `worker` 目录并登录：

```powershell
cd worker
npx wrangler login
```

3. 创建免费的 Cloudflare D1 数据库（每天免费 10 万次写入 / 500 万次读取，足够几百人使用）：

```powershell
npx wrangler d1 create agent-quota-db
```

   命令行会输出 `database_id = "xxxxxxxx-xxxx-..."`。
   如果是全新部署，先复制模板 `Copy-Item wrangler.example.toml wrangler.toml`；然后打开 `worker/wrangler.toml`（已被 `.gitignore` 忽略，不会上传到 GitHub），确保包含如下配置并填好你的 `database_id`：

```toml
[[d1_databases]]
binding = "QUOTA_DB"
database_name = "agent-quota-db"
database_id = "替换成你的 database_id"
```

4. 初始化远程数据库表结构：

```powershell
npx wrangler d1 execute agent-quota-db --remote --file=schema.sql
```

5. 设置给朋友自助配对用的**邀请码**（随时可以重设新邀请码，不影响已注册的朋友）：

```powershell
npx wrangler secret put INVITE_CODE
```

   *(可选：若需保留你自己的管理员固定密钥，可继续保留/设置 `WRITE_TOKEN` 和 `READ_TOKEN`，可用 `npm run gen-token` 生成。)*

6. 一键部署上线：

```powershell
npx wrangler deploy
```

   打开 `https://你的网址/health`，看到 `{"ok":true,"mode":"d1"}` 即升级/部署成功！

> **想让国内手机不开代理直连？** 在 Cloudflare 后台 → **Workers & Pages** → 点进 `agent-quota-relay` → **Settings → Domains & Routes → Add → Custom Domain**，绑定一个你自己的子域名（如 `quota.你的域名.com`）即可实现国内免代理直连。

---

## 发布新版通用 Android APK 到 GitHub Releases

推送一个 `v` 开头的版本标签即可触发 GitHub Actions 自动跑单测、编译并发布到 Releases 页面：

```powershell
git tag v1.0.1
git push origin v1.0.1
```

也可以直接在 GitHub 仓库的 **Actions → Build Android APK → Run workflow** 中填写 `release_tag`（如 `v1.0.1`）手动发布。

---

## 其他说明

- **卸载 Windows 静默后台同步**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File windows\uninstall-task.ps1
  # 连同本机配置文件一并删除请加 -PurgeConfig
  ```
- **仍需使用旧版 iCloud Drive 模式？** 完全兼容，执行 `node windows/sync.mjs --watch "iCloud 文件夹路径"` 即可。
- **本地运行全部单元测试**：
  ```powershell
  node --test
  ```

参考链接：[Magpie 集成接口](https://github.com/yetone/magpie/blob/main/docs/integrating.md) · [Cloudflare D1 文档](https://developers.cloudflare.com/d1/) · [Scriptable 文档](https://scriptable.app/docs/)
