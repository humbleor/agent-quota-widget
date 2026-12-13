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

## 朋友使用指南（无需注册 Cloudflare，1 分钟上手）

只要管理员发给你 **中转网址** 和 **邀请码**，且你电脑上已登录 Magpie 和/或 Antigravity CLI（`agy`）：

### 1. 电脑端开启无黑框静默同步
下载或克隆本仓库后，在仓库根目录打开 PowerShell 运行：

```powershell
powershell -ExecutionPolicy Bypass -File windows\install-task.ps1
```

按提示输入管理员给你的 **中转网址** 和 **邀请码**：
- 脚本会自动向中转服务申请一对**只属于你自己的**隔离密钥，并自动注册开机静默后台同步（无黑框窗口）；
- 安装结束时屏幕会高亮打印你的 **手机端读取密码（`aqr_...`）**，把它复制到手机即可。

### 2. Android 手机添加小组件
1. 直接从 GitHub Releases 下载最新通用安装包（**免登录 GitHub、无需解压**）：
   https://github.com/humbleor/agent-quota-widget/releases/latest
2. 安装后打开 **Agent Quota**，填入管理员给的 **中转网址** 和你的 **读取密码（`aqr_...`）**，点 **「保存并立即同步」**。
3. 在手机桌面双指捏合 / 长按空白处 → **小组件 / 窗口小工具 / 安卓小部件** → 找到 **Agent Quota** 拖到桌面。

### 3. iPhone 添加小组件（Scriptable）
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
