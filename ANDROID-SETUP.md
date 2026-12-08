# Android 构建环境安装清单（Windows）

> 本文件不含任何真实密码、主密码或密钥。
> 依据 Tauri 2 官方文档（v2.tauri.app/zh-cn/start/prerequisites/）与本机 2026-12-08 检查结果。

## 本机当前状态

| 组件 | 状态 |
|---|---|
| JDK | ✅ 17.0.20.1（满足要求，Java 17 为推荐版本） |
| Node / npm | ✅ 22.x |
| Tauri CLI | ✅ 2.13.0 |
| Android 图标集 | ✅ 已生成于 `src-tauri/icons/android/` |
| Rust / cargo / rustup | ❌ 缺失 |
| Android Studio / SDK | ❌ 缺失 |
| NDK | ❌ 缺失 |
| adb / sdkmanager | ❌ 缺失 |
| 真机 / 模拟器 | ❌ 无 |

## 安装步骤

### 1. Rust 工具链（同时解锁 Windows 桌面版构建）

从 https://rustup.rs 下载安装器，默认 stable 即可。装完验证：

```powershell
rustc --version
cargo --version
```

### 2. Android Studio

从 https://developer.android.com/studio 下载并安装。安装向导会自带 JDK（JimmyFraser/JBR），
但本机已有 JDK 17，可继续沿用。

### 3. SDK Manager 安装组件

打开 Android Studio → Settings → SDK Manager → SDK Platforms / SDK Tools：

- Android SDK Platform（API 24 及以上，建议装 API 35 或更高）
- Android SDK Platform-Tools（含 adb）
- NDK（Side by side）
- Android SDK Build-Tools
- Android SDK Command-line Tools

### 4. 配置环境变量（PowerShell，用户级）

```powershell
[System.Environment]::SetEnvironmentVariable("JAVA_HOME", "D:\Program Files\Java\jdk-17.0.20.1", "User")
[System.Environment]::SetEnvironmentVariable("ANDROID_HOME", "$env:LocalAppData\Android\Sdk", "User")
$VERSION = Get-ChildItem -Name "$env:LocalAppData\Android\Sdk\ndk"
[System.Environment]::SetEnvironmentVariable("NDK_HOME", "$env:LocalAppData\Android\Sdk\ndk\$VERSION", "User")
```

设置后**重新打开终端**使其生效，验证：

```powershell
echo $env:ANDROID_HOME
adb version
```

### 5. 添加 Rust Android 编译目标

```powershell
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

## 环境就绪后构建

在项目目录 `D:/2026-12-08-09-02-45/password-vault` 下：

```powershell
# 生成 Android 项目骨架（只需一次）
npm run tauri android init

# 调试构建（需真机 USB 调试或模拟器）
npm run tauri android dev

# 发布 APK
npm run tauri android build
```

产物位置：`src-tauri/gen/android/app/build/outputs/apk/`

## 构建后必须人工验证

- 飞行模式下完全可用（确认无任何网络请求）
- 刘海屏 / 手势导航栏安全区无遮挡（依赖 `env(safe-area-inset-*)`）
- 触摸目标可点击、滚动正常
- 返回键：有弹窗时先关弹窗 → 已解锁时锁定 → 锁屏页退出
- 切后台 / 息屏后自动锁定，回到应用为锁屏页
- DevTools / 文件系统中无明文密码
- 导出备份为纯密文 JSON

## 回退

- Android 改动前的完整备份：`D:/2026-12-08-09-02-45/password-vault-backup-pre-android-20261208-094518`
- 删除 `src-tauri/gen/android/` 即可回到桌面版状态（前端适配层保留，对桌面版无害）
