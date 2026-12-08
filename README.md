# 本地密码本 · Local Password Vault

一个**纯本地、无账号、无服务器**的个人密码管理工具。主密码解锁，零知识加密，数据只存在你自己的设备上。

支持 **Windows 桌面** 与 **Android 手机**，基于 Tauri 2 + Web Crypto 构建。

[![Release](https://img.shields.io/github/v/release/zwx-cmy/local-password-vault?display_name=tag&label=release)](https://github.com/zwx-cmy/local-password-vault/releases/latest)
[![Download APK](https://img.shields.io/badge/download-APK-green?logo=android&logoColor=white)](https://github.com/zwx-cmy/local-password-vault/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-lightgrey)](#平台支持)

> 这不是一个要取代 1Password / Bitwarden 的产品，而是一个人自己用的密码本：不联云、不注册、不上传，密码离开设备就出不去。

---

## 目录

- [它解决什么问题](#它解决什么问题)
- [功能](#功能)
- [安全设计](#安全设计)
- [平台支持](#平台支持)
- [快速开始](#快速开始)
- [使用指南](#使用指南)
- [备份与迁移](#备份与迁移)
- [从源码构建](#从源码构建)
- [项目结构](#项目结构)
- [已知限制](#已知限制)
- [许可证](#许可证)

---

## 它解决什么问题

市面上的密码管理器大多需要账号体系、云同步、订阅，本质上是把「你所有密码的钥匙」交给第三方托管。对于只想在自己两台设备上管几十条密码的人，这套东西太重，也多了一层不必要信任。

这个项目只做三件事：

1. **在本机加密保存密码**，主密码不落盘、不上传。
2. **能备份、能迁移**，换手机或重装系统后数据还在。
3. **不联网**，没有服务端，没有账号，没有找回流程。

代价也很明确：**主密码丢了，数据就真的没了**。没有「忘记密码」按钮，这不是缺陷，是设计。

---

## 功能

- **主密码解锁**，最短 6 个字符（可在 `js/config.js` 调整）
- **条目管理**：新增、编辑、删除，支持标题/账号/网址/备注
- **搜索**：按标题与账号实时过滤
- **密码显示**：默认隐藏，点击显示 8 秒后自动还原
- **复制**：写入剪贴板后 20 秒自动清空
- **强密码生成器**：8–64 位，四类字符可选，拒绝采样避免取模偏置
- **自动锁定**：闲置 5 分钟锁定；切后台、息屏、失焦立即锁定
- **加密备份**：导出/导入 `.pwvault` 专属容器，可跨设备迁移
- **恢复保护**：导入前先校验，失败不覆盖现有数据；覆盖前留一份临时快照，可撤销一次
- **修改主密码**：用新密钥重新加密整个库
- **免主密码进入**（默认关闭）：开启后本机保存解密能力，冷启动直接进入，带风险提示
- **冷感亚克力玻璃主题**：CSS 变量 + `backdrop-filter`，低端设备自动降级

---

## 安全设计

### 威胁模型

防护目标是：**设备被他人短暂接触、或数据文件被拷走，攻击者拿不到明文密码**。

不防：设备已被植入键盘记录器或恶意软件、系统级内存抓取。这类场景超出本应用能力范围。

### 加密链路

```
主密码 (UTF-8 bytes)
   │
   ├─ Argon2id  m=19456 KiB, t=2, p=1  ──►  masterKey (32 B)
   │                                          │
   │                                    HKDF-SHA256
   │                                    ├─ info="pwdvault/v2/verifier/key" ──► wrapKey
   │                                    └─ info="pwdvault/v2/entry/key"    ──► dataKey
   │
   └─ wrapKey ──AES-256-GCM──► 校验器密文（用于判断主密码是否正确）
      dataKey ──AES-256-GCM──► 每条条目密文（AAD 绑定 version + 条目 ID）
```

- **KDF**：Argon2id，`m=19456 KiB`、`t=2`、`p=1`、`dkLen=32`。旧版 PBKDF2 库仅保留读取与迁移能力。
- **域分离**：`wrapKey` 与 `dataKey` 由 HKDF 从同一 masterKey 派生，用途互不通用；AAD 绑定版本与条目 ID，防止密文跨条目/跨版本替换。
- **对称加密**：AES-256-GCM，每条消息随机 12 字节 IV，128 位认证标签。
- **随机源**：只用 `crypto.getRandomValues`，不使用 `Math.random`。

### 明文边界

| 位置 | 是否出现明文 |
|---|---|
| 磁盘（IndexedDB） | 否，只存密文与 KDF 参数 |
| `.pwvault` 备份文件 | 否，只存加密容器 |
| 网络 | 否，应用不发任何请求 |
| 剪贴板 | 临时（复制时），20 秒后清空 |
| 内存 | 是，解锁期间；锁定后尝试 `fill(0)` 清除字节数组 |
| DOM | 否，密码不写入元素属性，只走内存缓存 |

### 已知的安全取舍

- **免主密码进入**会把可用的 `dataKey` 封装后存在本机。开启后，能读取本机 IndexedDB 的人即可解密，与「零知识」有根本张力。默认关闭，开启需二次确认。
- 修改主密码后会**自动清除免密槽位**，因为旧 `dataKey` 已作废。

---

## 平台支持

| 平台 | 状态 | 说明 |
|---|---|---|
| Windows 10 / 11 | 可用 | Tauri 2 + WebView2；[Releases](https://github.com/zwx-cmy/local-password-vault/releases/latest) 提供 NSIS 安装包，全局快捷键与托盘未做 |
| Android 7.0+（API 24） | 可用 | 四 ABI 合一 APK，含系统文件选择器；[Releases](https://github.com/zwx-cmy/local-password-vault/releases/latest) 提供预编译包 |
| macOS / Linux | 未测试 | Tauri 理论上可构建，仓库未验证 |
| iOS | 不支持 | 未做适配 |

---

## 快速开始

### 方式一：下载预编译安装包（最省事）

到 [Releases](https://github.com/zwx-cmy/local-password-vault/releases/latest) 下载对应平台的文件。

**Android**

- 文件：`local-password-vault-v2.1.1-android.apk`，约 42 MB
- 四合一 APK：arm64-v8a / armeabi-v7a / x86 / x86_64，系统自动选对应架构
- 最低 Android 7.0（API 24）
- 已用 v2 + v3 方案签名，同签名的旧版本可直接覆盖安装

**Windows**

- 文件：`local-password-vault-v2.1.1-windows-x64-setup.exe`，约 2.2 MB
- 64 位安装包，依赖系统 WebView2（Windows 10/11 一般已自带，缺失时安装器会引导安装）
- 体积小是因为复用系统 WebView2，不打包浏览器内核
- **未做代码签名**，首次运行 SmartScreen 会提示「未知发布者」，需点「更多信息 → 仍要运行」

> 每个 Release 都附 SHA-256，下载后可自行校验，命令见该 Release 页面。

### 方式二：自己构建

构建步骤见 [从源码构建](#从源码构建)。

构建产物：

- Windows：`src-tauri/target/release/bundle/nsis/*.exe`
- Android：`src-tauri/gen/android/app/build/outputs/apk/universal/release/*.apk`（需自行签名）

### 方式三：网页版试跑

前端是原生 ES Module，也可以用本地 HTTP 服务直接打开验证界面：

```bash
python -m http.server 8080
# 浏览器访问 http://localhost:8080
```

必须走 `http://localhost`，不能双击 `file://` 打开——ES Module 与 `crypto.subtle` 都要求安全上下文。

网页版没有原生文件选择器，导出走浏览器下载。

---

## 使用指南

### 1. 创建保险库

首次打开会进入创建界面，输入主密码（≥ 6 字符）并确认。

> 主密码不存储在任何地方，只用于派生密钥。**请用密码管理器之外的方式记住它**，比如写在纸上锁进抽屉。

### 2. 添加条目

点击「新增」，填写：

- **标题**（必填）：如「某银行」
- **账号**：登录名或邮箱
- **密码**：可手填，也可点生成器
- **网址**、**备注**：可选

保存后条目以卡片形式展示，默认遮蔽敏感字段。

### 3. 查看与复制

- 点「显示」：明文显示 8 秒后自动还原
- 点「复制」：写入剪贴板，20 秒后自动清空
- 顶部搜索框按标题与账号过滤

### 4. 生成强密码

在条目编辑页或独立生成器中：

- 长度 8–64
- 可选大写、小写、数字、符号
- 生成后可一键复制到条目

### 5. 修改主密码

设置 → 修改主密码 → 填原主密码 + 新主密码 + 确认。

成功后会用新密钥重新加密整个库。注意：

- 修改后**免主密码进入会自动关闭**，需要重新开启
- 修改前导出的 `.pwvault` 仍然可用，但要使用**导出当时的主密码**打开

### 6. 自动锁定

- 闲置 5 分钟自动锁定
- 切换后台 / 息屏 / 窗口失焦立即锁定
- 锁定后内存会话与缓存清空，需重新输入主密码

### 7. 免主密码进入（可选）

设置 → 开启「免主密码进入」。

开启后冷启动直接进入，不再询问主密码。**这会削弱安全性**：本机保存了解密能力，能访问应用数据目录的人可直接解密。开启时会二次确认。

---

## 备份与迁移

这是整个应用里**最需要认真对待**的部分。

### 为什么必须手动备份

应用数据存在系统私有目录，**卸载应用或清除数据会被一起删掉**。没有云同步，也没有自动备份。换手机、重装系统、重置设备之前，必须先导出备份。

### 导出

设置 → 导出备份 → 选择保存位置 → 得到 `vault-backup-YYYY-MM-DD-HH-MM.pwvault`。

- Android 会弹出系统文件选择器，建议保存到「下载」或「文档」这类公共目录，方便卸载后还能找到
- Windows 同理，建议存到非系统盘或网盘同步目录

### `.pwvault` 里有什么

一个带格式标识的容器，内含完整的加密库：

```
{
  "magic": "PWVAULT-BACKUP",
  "containerVersion": 1,
  "createdAt": "...",
  "digest": "<SHA-256>",        // 只用于检测损坏
  "vault": { ... }              // 完整的 Argon2id + AES-GCM 密文库
}
```

- 文件内**没有**主密码，也**没有**任何明文条目
- `digest` 只能发现文件损坏，真正的防篡改由 GCM 认证标签保证
- 打开它需要**导出那一刻的主密码**

### 导入 / 恢复

- 锁屏页「从备份文件恢复」
- 设置 → 导入备份

流程保证：

1. 先校验魔数、容器版本、摘要
2. 再用你输入的主密码完整解密验证
3. **全部通过后才写入**
4. 写入前把当前库存为临时快照，可撤销一次

错误密码、损坏文件、改后缀的普通文件，都会在写入前被拒绝，**不会覆盖你现有的数据**。

### 迁移到新设备

1. 旧设备导出 `.pwvault`，传到新设备
2. 新设备安装应用
3. 锁屏页点「从备份文件恢复」，选择文件 + 输入该备份的主密码
4. 进入后建议立刻重新导出一份，确认数据完整

---

## 从源码构建

### 环境要求

| 依赖 | 版本 |
|---|---|
| Node.js | ≥ 18（开发时用 22.x） |
| Rust | ≥ 1.90 |
| Tauri CLI | 2.13（随 `npm install` 安装） |
| Java JDK | 17（仅 Android） |
| Android SDK | platform 35+、build-tools 35+、NDK 27（仅 Android） |
| MSVC + Windows SDK | 仅 Windows 构建需要 |

### 桌面端

```bash
npm install
npm run dev      # 开发模式，热重载
npm run build    # 打包，产物在 src-tauri/target/release/bundle/
```

### Android

```bash
npm install
npm run tauri android init     # 首次生成 Android 工程
npm run tauri android build    # 构建 universal APK
```

产物为**未签名** APK，安装前需自行签名：

```bash
# 生成密钥（只做一次，务必备份，丢失后无法覆盖更新）
keytool -genkey -v -keystore my-release.jks -keyalg RSA -keysize 2048 \
        -validity 10000 -alias mykey

# 对齐 + 签名
zipalign -p -f 4 app-universal-release-unsigned.apk app-aligned.apk
apksigner sign --ks my-release.jks --out app-release.apk app-aligned.apk
apksigner verify --print-certs app-release.apk
```

> **签名密钥必须自己保管，不要提交到仓库**。同一应用的身份由签名决定，密钥丢了就无法覆盖安装旧版本。

### 关于图标

`src-tauri/icons/` 里放的是 Tauri 默认占位图标（各尺寸合计仅约 20 KB），足以完成构建，但显然不是给这个应用设计的。

想换成自己的图标，准备一张 1024×1024 的 PNG，然后：

```bash
npx tauri icon path/to/your-icon.png
```

它会覆盖生成桌面与 Android 全部尺寸，无需手工裁剪。

---

## 项目结构

```
.
├── index.html              # 唯一页面，所有视图靠 class 切换
├── css/
│   ├── style.css           # 基础样式 + 移动端适配
│   └── theme-acrylic.css   # 冷感亚克力主题覆盖层（可单独移除）
├── js/
│   ├── config.js           # 全部常量：KDF 参数、长度限制、槽位名
│   ├── crypto.js           # Argon2id / HKDF / AES-GCM 封装，纯函数无状态
│   ├── vault.js            # 保险库状态机：创建、解锁、CRUD、改密、迁移、导入导出
│   ├── store.js            # IndexedDB 读写，按槽位分离
│   ├── backup.js           # .pwvault 容器打包与解包
│   ├── fileio.js           # 文件读写适配层：Tauri 原生 / 浏览器降级
│   ├── generator.js        # 密码生成（拒绝采样）
│   ├── ui.js               # DOM 交互层，不碰加密细节
│   └── vendor/             # 第三方库：@noble/hashes、Tauri 插件 JS
├── src-tauri/
│   ├── src/lib.rs          # Rust 入口，只注册 dialog / fs 插件
│   ├── capabilities/       # Tauri 权限声明（最小化）
│   ├── tauri.conf.json     # 窗口、CSP、打包配置
│   └── Cargo.toml
├── tests/
│   ├── crypto.test.html    # 加密原语测试（浏览器打开）
│   └── master-change.test.mjs  # 改主密码校验回归测试（Node）
├── scripts/sync-frontend.mjs   # 把前端拷到 dist/ 供 Tauri 打包
└── *.md                    # 开发档案、构建说明、备份说明
```

### 分层原则

```
ui.js  ──►  vault.js  ──►  crypto.js
  │            │              │
  │            └──► store.js  │
  └──►  fileio.js             └── 无 DOM、无 IO，纯计算
```

- `crypto.js` 不知道「条目」是什么，只管加解密
- `vault.js` 不知道 DOM，只管状态和数据结构
- `ui.js` 不知道密钥怎么派生，只调接口
- Rust 侧没有业务逻辑，只提供文件对话框与文件读写

这条边界是刻意守的：改界面不该碰到加密，改加密不该碰界面。

---

## 已知限制

- **没有找回机制**。主密码遗忘 = 数据永久丢失。这是零知识的必然结果。
- **无云同步**。多设备靠手动导出/导入 `.pwvault`。
- **无密码强度提示**。最短 6 字符是硬下限，弱密码不会被拦截。
- **Android 真机部分交互未回归验证**：系统文件选择器、公共目录保存、`content://` 读写、卸载重装恢复等，代码层已实现，仍建议自行验证。
- **未做安全审计**。加密原语用的是经过验证的库（`@noble/hashes`、Web Crypto），但整体实现未经第三方审计，请自行评估风险。
- **无浏览器扩展、无自动填充**。

---

## 贡献

这是个人自用项目，不承诺路线图和响应时效。欢迎提 Issue 讨论安全问题；涉及加密格式的改动请先开 Issue，不要直接提 PR。

## 许可证

[MIT](LICENSE)

## 免责声明

本软件按「现状」提供。请自行评估是否用于你自己的真实密码，并**务必保留多份加密备份**。作者不对数据丢失承担责任。
