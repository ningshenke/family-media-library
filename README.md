# 家庭影视音乐小说库

在自己的电脑、NAS 或 Linux 主机上保存书籍和影音，用浏览器或 Android 手机阅读、观看和收听。Rust 服务管理原件、账号、个人书架、笔记及进度。

## 启动书房

在装有 Docker Compose 的机器上进入项目目录，运行以下命令。

```sh
docker compose up --build -d --wait
docker compose exec server reader-rs-server setup-code
```

在本机打开 <http://127.0.0.1:5890>。首次进入时，使用第二条命令在本机显示的初始化码，自己设置管理员账号和密码。注册策略由管理员在「管理 → 注册与邀请」中设置。

默认存储目录是项目下的 `.runtime/`。可将 `.env.example` 复制成 `.env`，分别配置数据库、书籍、影片、音乐、有声书、备份和缓存路径。Linux 上须预先准备这些目录，容器用户 UID/GID 10001 需要数据库、书籍、影片、备份及缓存目录的写权限，音乐和有声书目录需要读权限。

手机访问时，在本机配置文件中设置 `READER_RS_LAN_IP` 为电脑的局域网 IPv4，运行 `docker compose -f compose.yaml -f compose.lan.yaml up -d --wait`。手机连接同一 Wi-Fi，用电脑的局域网地址和端口 5890 打开书房。公网访问请配置 HTTPS。

## 使用

- **读书**　在「书库」上传中文 TXT、EPUB、无 DRM Kindle、PDF 或 CBZ/ZIP 漫画，或放入书籍目录后扫描。加入「我的书架」后，在另一台设备登录同一账号可接续阅读。阅读页提供按页、章节和全书百分比跳转、搜索定位、主题及朗读。支持下载到离线书房。
- **锁屏听小说**　Android 客户端与服务端均为 0.67.0 或更高版本时，在小说阅读页展开「朗读」，选「Android 系统朗读」和手机已安装的中文音色，点「后台朗读」。锁屏后可用系统媒体控件暂停或继续。「返回原文」回到当前句。应用在朗读中被结束后，可在书架点「回到上次朗读」。从在线阅读页开启时需要连接书房。使用 0.68.0 或更高版本的 Android 应用，可提前下载小说；断网后从「离线书房」打开下载，展开「离线朗读」，选择已安装的离线音色。重新联网后可同步听到的位置。
- **看影片、听音乐**　在「视频」上传或扫描本地影片，可按季选集、跳到指定时间和接续播放。将音乐放入音乐目录，有声书按书名和章节存放，再从对应页面扫描。播放能力取决于封装、编码和设备，部分 MKV 支持转封装和音轨转换。
- **整理个人记录**　在「我的书架 → 我的笔记」按书、类型、精确标签或关键词筛选。选一本书可以写书评。Markdown 可导出书评和摘录，JSON 还含书签位置。「时长统计」可查看个人阅读、观看和收听日历。
- **外部书库**　OPDS 提供目录浏览、搜索和取得原件，个人书架也可提供给兼容 OPDS 的阅读器。
- **备份**　「管理 → 备份与恢复」可创建应用内备份并使用 WebDAV。独立 SQLite 快照和恢复工具位于 `ops/`。共享媒体原件、数据库和部署配置应分别备份，恢复时先写入新目录。

## 构建 Android

准备 JDK 17、Android SDK Platform 36 和对应的构建工具。在项目根目录运行：

```sh
npm ci --ignore-scripts --prefix components/pdf
cd apps/android
./gradlew :app:assembleDebug
```

Windows 使用 `gradlew.bat`。安装 `app/build/outputs/apk/debug/app-debug.apk` 后输入书房根地址。最低支持 Android API 26。包名 `dev.readerrs.app` 和既有客户端协议兼容。签名材料由构建者在本机管理。

## 开发

Rust 工具链见 `rust-toolchain.toml`。使用 `cargo fmt --all --check` 和 `cargo clippy --workspace --locked -- -D warnings` 检查代码，正式运行使用 Docker。第三方组件和许可见 [第三方组成](THIRD_PARTY_NOTICES.md)。源码仓只收录通用配置模板，真实配置、账号、书籍、影音、签名和运行记录保存在版本库外。
