# Android APK 构建说明

> 本文件不含任何密码、主密码或密钥。签名密钥口令仅为本地构建用途，与密码本主密码无关。

## 成品

- 已签名可安装的 APK：`release/本地密码本-arm64及兼容-v2.0.0.apk`（约 35 MB，含全部 4 个 ABI）
- 未签名原始产物：`src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk`
- 签名密钥：`android-keystore/pwdvault-local.jks`（**务必妥善保管，丢失后无法用同一身份更新应用**）
- 签名口令：本地自留，**不要提交到仓库**（建议用环境变量或本地未跟踪文件管理）

## 本机构建环境（已就绪）

- Rust 1.100.1，四个 Android target 全装
- JDK 17.0.20.1
- Android SDK：platform 35/36/37、build-tools 35.0.0/36、NDK 27.2.12479018
- VS Build Tools 2022（MSVC v143 + Win11 SDK），提供 host 侧编译所需的 link.exe
- Tauri CLI 2.13.0
- Gradle 9.9.2（已下载到 `~/.gradle/wrapper/dists`）
- `~/.gradle/init.gradle`：全局阿里云 Maven 镜像（加速依赖下载）

## 一键重建命令（PowerShell，需管理员或已装好 MSVC）

```powershell
# 1. 环境变量（每次新终端都要设）
$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
$sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$env:PATH = "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Tools\MSVC\14.44.35207\bin\Hostx64\x64;$cargoBin;$env:PATH"
$env:ANDROID_HOME = $sdk
$env:ANDROID_SDK_ROOT = $sdk
$env:NDK_HOME = "$sdk\ndk\27.2.12479018"
$env:JAVA_HOME = 'D:\Program Files\Java\jdk-17.0.20.1'

# 2. 关键：把含单引号的工具链路径映射成 R: 盘（规避 clang 吞掉单引号的 bug）
subst R: "$env:USERPROFILE\.rustup\toolchains\stable-x86_64-pc-windows-msvc"
$env:RUSTFLAGS = '--sysroot R:\'

# 3. 构建
Set-Location 'D:\2026-12-08-09-02-45\password-vault'
npx tauri android build
```

构建成功后按"签名"一节重新签名即可（签名密钥可复用）。

## 关键踩坑（本机特有，已解决）

1. **PowerShell 5.1 中文脚本闪退**：含中文的 .ps1 若存为 UTF-8 无 BOM，会被按 GBK 解码成乱码导致语法错误、窗口闪退。解决：脚本写成纯 ASCII，或用 UTF-8 with BOM。
2. **MSVC link.exe 缺失**：Android 交叉编译需在 Windows host 上编译 proc-macro，必须有 MSVC 链接器。装 VS Build Tools 2022（C++ workload + Win11 SDK）解决。
3. **用户名含特殊字符（如单引号）导致 clang 找不到 rlib**：链接命令中路径里的引号被 shell 吞掉，导致目录名被截断。解决：`subst R:` 把工具链目录映射到不含特殊字符的盘符 + `RUSTFLAGS='--sysroot R:\'`。
4. **Gradle/依赖下载慢或卡死**：Gradle 分发包改用腾讯云镜像下载；Maven 依赖用 `~/.gradle/init.gradle` 全局指向阿里云镜像。
5. **Kotlin daemon 增量缓存报错**：出现 `Could not close incremental caches` 时 Gradle 会自动回退到"无 daemon"模式继续，属已知警告，不影响产物。

## 安装到手机

1. 把 `release/本地密码本-arm64及兼容-v2.0.0.apk` 传到手机
2. 手机设置 → 安全 → 允许安装未知来源应用
3. 点击 APK 安装（首次会提示"来自未知开发者的应用"，因是自签名，属正常）
4. 安装后按 ANDROID-SETUP.md 的"构建后必须人工验证"清单逐项验证

## 更新应用

必须用**同一个签名密钥**重新签名，否则 Android 会拒绝覆盖安装。密钥就在 `android-keystore/`。
