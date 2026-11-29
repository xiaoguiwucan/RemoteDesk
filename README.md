# 远程桌面 RemoteDesk

**用 iPhone 远程操作自己的 Windows 电脑。在家走局域网，在外面走你自己的服务器，不经过任何第三方。**

<p align="center">
  <img src="docs/images/phone-home.png" width="260" alt="手机主页">
  &nbsp;
  <img src="docs/images/phone-connecting.png" width="200" alt="正在连接">
  &nbsp;
  <img src="docs/images/phone-settings.png" width="200" alt="手机设置">
</p>

<p align="center"><img src="docs/images/desktop-overview.png" width="820" alt="电脑端总览"></p>

> 截图里的电脑名、手机名、IP 地址都是演示用的假数据。

---

## 目录

- [它能做什么](#它能做什么)
- [工作原理](#工作原理)
- [需要准备什么](#需要准备什么)
- [下载](#下载)
- [快速开始](#快速开始)
- [电脑端界面](#电脑端界面)
- [端口说明](#端口说明)
- [常见问题](#常见问题)
- [安全与隐私](#安全与隐私)
- [仓库结构](#仓库结构)
- [自己编译](#自己编译)
- [开源许可与致谢](#开源许可与致谢)

## 它能做什么

**手机 App（iPhone）**

- **扫码添加电脑**：电脑端显示二维码，手机相机一扫，自动添加、配对、连接，不用记 IP 和配对码。
- **自动选线路**：在家用局域网，出门自动换成外网中转，打开 App 点“连接”就行。
- **画面贴合手机**：电脑会多出一块和手机屏幕一样比例的虚拟屏，远程画面就在这块屏上，不会有黑边或缩成一小块。横竖屏切换不用重连。
- **三种操作方式**：
  - **触控**：手指直接点；
  - **指针**：像笔记本触控板一样移动鼠标；
  - **观看**：只看不动，防误触。
- **手势和工具**：
  - 三指左右滑动切换电脑上的窗口，三指轻点呼出键盘；
  - 悬浮球里有快捷键、窗口 Dock、放大镜等工具。
- **断线不丢会话**：网络断一下，回来 1～2 秒接着用，电脑上打开的东西都还在。
- **后台保持连接**：切到别的 App 时连接不断，回来马上就有画面；保持多久可以在设置里选（关 / 5 分钟 / 30 分钟 / 一直）。
- **画中画小窗**：远程画面变成系统悬浮小窗，一边看电脑一边用别的 App；远程中上滑回主屏幕可以自动变成小窗。
- **传文件、同步剪贴板**：手机和电脑互相发文件，复制的文字两边通用。
- **安全**：
  - 可以开启面容 ID 解锁 App；
  - 公网 IP 默认打码显示。

**电脑端（Windows）**

- **总览**：手机能不能连、正在怎么连（局域网 / 外网中转）、画面参数、今天的远程记录，一眼看清。
- **一键配置外网中转**：填服务器 IP 和密码，自动装好中转服务器，自动连上，并检查端口有没有放行。
- **设备管理**：每台手机可以单独开关权限（观看、操作、剪贴板、传文件、运行命令等），可以改名、断开、取消配对。
- **文件互传**：手机发来的文件放在桌面“来自手机”文件夹；拖文件进窗口，手机就能接收。
- **贴心的细节**：
  - 远程结束后电脑自动恢复原来的屏幕和窗口位置；
  - 有手机请求配对或发来文件时，托盘会提醒；
  - 远程服务和外网中转都是开机自动运行的，不登录 Windows 手机也能连。

## 工作原理

```
                   在家：局域网直连
   ┌──────────┐ ─────────────────────────────────────────▶ ┌──────────────────────┐
   │  iPhone  │                                            │    Windows 电脑       │
   │ 远程桌面 │      在外面：            ┌──────────────┐   │  远程桌面电脑端       │
   │   App    │ ───── 4G/5G ──────────▶ │ 你的云服务器 │ ◀─│  + 远程服务（Apollo） │
   └──────────┘                          │ （frp 中转） │   │  + 中转客户端（frpc） │
                                         └──────────────┘   └──────────────────────┘
                                         只转发，不保存        电脑主动连上服务器，
                                         画面和文件            家里路由器不用开端口
```

- **手机 App** 基于 [Moonlight](https://github.com/moonlight-stream/moonlight-ios) 修改：重新设计了界面，加了扫码、手势、Dock、文件互传等功能。
- **远程服务** 基于 [Apollo](https://github.com/ClassicOldSong/Apollo)（Sunshine 的分支）修改：负责采集画面、硬件编码、虚拟显示器。
- **外网中转** 用开源的 [frp](https://github.com/fatedier/frp)：电脑主动连到你的服务器，手机再连服务器。所以家里的路由器不需要公网 IP，也不用开端口。

## 需要准备什么

| 设备 | 要求 | 说明 |
|---|---|---|
| Windows 电脑 | Windows 10 / 11（64 位） | NVIDIA、AMD、Intel 显卡都可以，核显也行 |
| iPhone | iOS 15 及以上 | 没有上架 App Store，需要自己签名安装 |
| 苹果开发者证书 | `.p12` 证书 + `.mobileprovision` 描述文件 | 用来给 App 签名 |
| Linux 云服务器（可选） | 有公网 IP，1 核 1G 就够 | 只在外面用（4G/5G）才需要；阿里云、腾讯云、华为云、海外 VPS 都行，系统推荐 Ubuntu |

服务器的带宽决定在外面的画质：每台手机同时用大约需要 10～30 Mbps。按流量计费的服务器要注意流量消耗。

## 下载

到 [**Releases**](../../releases/latest) 下载。文件名格式是 `RemoteDesk-版本号-平台-架构-类型`，各版本的改动见 [更新日志](CHANGELOG.md)。

| 文件（以 1.0.2 为例） | 是什么 | 用在哪 |
|---|---|---|
| `RemoteDesk-1.0.2-full.zip` | **完整发布包（推荐）**：下面所有文件、源码补丁和《部署说明》 | 下载这一个就够了 |
| `RemoteDesk-1.0.2-windows-x64-setup.exe` | 电脑端安装包，已包含远程服务 | Windows 10 / 11 64 位 |
| `RemoteDesk-1.0.2-ios-arm64-unsigned.ipa` | 手机 App，未签名 | iPhone，iOS 15+，要用自己的证书签名 |
| `RemoteDesk-1.0.2-server-linux.sh` | 中转服务器脚本 | Linux 服务器，x86_64 / ARM64 通用；一般不用单独下载，电脑端“一键配置”会自动上传 |

## 快速开始

先下载完整发布包 `RemoteDesk-<版本>-full.zip` 并解压。详细步骤和截图见 **[部署说明](docs/部署说明.md)**。

### 第 1 步：安装电脑端

1. 运行 `2-电脑端\RemoteDesk-1.0.2-windows-x64-setup.exe`。
   - Windows 提示“已保护你的电脑”时，点“**更多信息 → 仍要运行**”（安装包没有购买代码签名证书）。
2. 安装时会自动装好远程服务。如果弹出“是否安装此设备软件”（虚拟显示器驱动），点“**安装**”。
3. 装完会自动打开电脑端，按总览页的“**快速开始**”设置一个管理账号。

### 第 2 步：一键配置外网中转（只在外面用才需要）

1. 打开电脑端左侧的“**外网中转**”页。
2. 填写服务器公网 IP、用户名（一般是 `root`）、密码，点“**一键配置**”，中间弹出管理员确认时点“是”。
3. 第一次配置时，云服务器一般会挡住连接。页面会列出要放行的端口：
   - 到云控制台的“**安全组**”里添加入方向规则，TCP 和 UDP 各一条，端口直接复制页面上的；
   - 放行后点“**放行好了，重新检查**”。

<p align="center">
  <img src="docs/images/desktop-relay.png" width="420" alt="一键配置服务器">
  &nbsp;
  <img src="docs/images/desktop-relay-ports.png" width="420" alt="放行端口提示">
</p>

- 服务器密码只用这一次，不会保存。
- 一台服务器可以给好几台电脑用：每台电脑点一次“一键配置”，编号会自动分开。
- 不想把密码填进电脑端，也可以自己登录服务器运行脚本，见部署说明的附录。

### 第 3 步：给手机 App 签名并安装

压缩包里的 `RemoteDesk-1.0.2-ios-arm64-unsigned.ipa` 是未签名的，要用你自己的证书签名。

**在 Mac 上**用附带的脚本：

```bash
bash resign-ipa.sh -c 你的证书.p12 -p 你的描述文件.mobileprovision
```

- 运行时会问证书密码，不会显示也不会保存。签好后得到 `RemoteDesk-1.0.2-ios-arm64-signed.ipa`。
- 用 Xcode（窗口 → 设备与模拟器，把 ipa 拖进去）、Apple Configurator 或爱思助手装到手机上。
- 在 Windows 上也可以用爱思助手的“IPA 签名”或 Sideloadly 签名安装。
- 普通的开发证书加描述文件就能签，手机的 UDID 要在描述文件里。

### 第 4 步：扫码添加电脑

1. 电脑端打开“**设备与配对**”，点“**显示二维码**”。
2. 用 iPhone 相机，或 App 里的“添加电脑 → 扫码添加”，扫一下。
3. 手机会自动添加这台电脑、完成配对并开始连接。二维码 3 分钟内有效，只能用一次。

<p align="center"><img src="docs/images/desktop-devices.png" width="700" alt="扫码添加手机"></p>

## 电脑端界面

| 文件互传 | 设置 |
|---|---|
| <img src="docs/images/desktop-files.png" alt="文件互传"> | <img src="docs/images/desktop-settings.png" alt="设置"> |

手机横屏时的主页：

<p align="center"><img src="docs/images/phone-home-landscape.png" width="600" alt="横屏主页"></p>

## 端口说明

- 中转服务器上，电脑连接用端口 **31641**（TCP + UDP）。
- 每台电脑占一组端口。第 N 台电脑的基准端口 B = 31644 + 100 ×（N − 1），用到：
  - **TCP**：B−5、B、B+21
  - **UDP**：B+9～B+11

| | TCP | UDP |
|---|---|---|
| 电脑连服务器 | 31641 | 31641 |
| 第 1 台电脑 | 31639、31644、31665 | 31653-31655 |
| 第 2 台电脑 | 31739、31744、31765 | 31753-31755 |

“一键配置”会把要放行的端口直接列出来，照着复制即可。

## 常见问题

**一键配置提示“登录失败”**
用户名或密码不对。到云控制台核对用户名，有的服务器默认用户是 `ubuntu`；也可以在控制台重置密码。

**提示“连不上服务器的 SSH”**
IP 填错了，或者安全组没放行 22 端口。

**电脑连上了服务器，但手机在外面连不上**
安全组没放行全部端口，TCP 和 UDP 都要放行。放行后点“放行好了，重新检查”。

**手机扫码提示“二维码已过期或已经用过了”**
在电脑端点“换一个二维码”再扫。

**公司或酒店网络下连不上外网中转**
有的网络封了 UDP。在电脑端“外网中转 → 连接选项”里，把连接方式改成 TCP。

**电脑开着 Clash 之类的全局代理**
在“外网中转 → 连接选项”里打开“绕过本机代理直连服务器”。

更多问题见 [部署说明 · 常见问题](docs/部署说明.md#常见问题)。

## 安全与隐私

- **不经过第三方**：没有作者的服务器，也没有统计和上报。画面、文件只在你的手机、你的电脑和你的服务器之间传。
- **配对才能连**：只有配对过的手机能连接。每台手机的权限可以单独关闭，也可以随时取消配对。
- **中转口令**：只保存在你的服务器和电脑上。电脑上的配置文件只有管理员能读，口令不出现在命令行和日志里。
- **服务器密码**：一键配置时填的密码只用于那一次登录，不保存。
- **App 锁**：可以开启面容 ID 解锁，防止别人拿你的手机操作电脑。
- **日志不外传**：手机 App 的日志只留在手机上。

## 仓库结构

| 目录 | 内容 |
|---|---|
| `desktop/` | 电脑端（Electron），以及安装程序脚本和远程服务的安装、配置脚本 |
| `desktop/tools/` | `quic-relay.cpp`：绕过本机代理时用的 UDP 转发器 |
| `server/` | `remotedesk-server.sh`：中转服务器安装脚本。一键配置就是自动上传并运行它；装好后服务器上可以直接用 `remotedesk-server status / code / uninstall` |
| `ios/` | `resign-ipa.sh`：在 Mac 上用自己的证书签名 IPA |
| `patches/` | 手机 App（moonlight-ios）和远程服务（Apollo）的修改补丁，以及还原和编译方法 |
| `docs/` | 部署说明、截图 |

## 自己编译

**电脑端安装包**（Windows，Node.js 20+）：

```bash
cd desktop
npm install
npm run dist        # 输出 dist/RemoteDesk-<版本>-windows-x64-setup.exe
```

仓库里不放二进制文件。打包前要准备下面这些，路径可以用环境变量改，见 `desktop/scripts/prepare-resources.js`：

- `desktop/resources/relay/frpc.exe`：[frp](https://github.com/fatedier/frp/releases) 0.71.1 的 Windows 客户端。
- `desktop/resources/relay/remotedesk-quic-relay.exe`：由 `desktop/tools/quic-relay.cpp` 编译，编译命令写在文件开头。
- 远程服务：
  - 官方 Apollo 0.4.6 安装器（环境变量 `APOLLO_INSTALLER`）；
  - 按 `patches/` 编译出的 `sunshine.exe` 和网页文件（`APOLLO_BUILD`）；
  - `remotedesk-helper.exe`（`APOLLO_TOOLS`）。
- 一键配置用的服务器文件：把 frp 0.71.1 的 `linux_amd64`、`linux_arm64` 压缩包和 frp 的 LICENSE（改名为 `frp-LICENSE.txt`）放进 `server/`，再把环境变量 `SERVER_DIR` 指向 `server/`。

**手机 App 和远程服务**：见 [patches/README.md](patches/README.md)。

## 开源许可与致谢

本仓库以 [GPLv3](LICENSE) 发布。感谢这些开源项目：

- [Moonlight for iOS](https://github.com/moonlight-stream/moonlight-ios)（GPLv3）：手机 App 的基础。
- [Apollo](https://github.com/ClassicOldSong/Apollo) / [Sunshine](https://github.com/LizardByte/Sunshine)（GPLv3）：远程服务的基础。
- [frp](https://github.com/fatedier/frp)（Apache-2.0）：外网中转。
