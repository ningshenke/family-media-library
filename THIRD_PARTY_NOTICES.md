# 第三方组成

Android 目录中的 `gradlew`、`gradlew.bat` 与 `gradle/wrapper/gradle-wrapper.jar` 来自 Gradle 官方 v8.11.1：<https://github.com/gradle/gradle/tree/v8.11.1>，保留原文件声明，Apache License 2.0 正文见 `apps/android/gradle/wrapper/LICENSE.txt`。

Wrapper JAR 的官方 SHA-256 为 `2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046`，下载后已实际核对。分发包的官方校验值写入 `gradle-wrapper.properties`，由 Wrapper 下载时执行校验。


本地音频的内嵌歌词和章节时间由独立进程 `reader-audio-guide` 读取。它动态链接下述 Debian FFmpeg 库和 libseccomp，以已打开的音频文件为输入。

本地 MKV 使用独立进程 `reader-video-remux` 和 `reader-video-captions`。两者动态链接 Debian Bookworm 提供的 FFmpeg libavformat、libavcodec、libavutil 和 libseccomp。镜像保留各 Debian 包的 `/usr/share/doc/*/copyright`，FFmpeg 发行构建包含 GPL 组件。Rust 服务通过已打开的文件描述符传入原片和输出文件，转封装处理器复制相容的音视频编码流。AC3、E-AC3 可由 libavcodec 解码并编码为 AAC，动态链接的 libswresample 负责采样格式转换和多声道混音。字幕处理器使用 libavcodec 解码 SubRip、ASS/SSA 或 WebVTT，将文本台词编码为 WebVTT。[FFmpeg 许可](https://ffmpeg.org/legal.html) · [Debian FFmpeg 源码与版权声明](https://sources.debian.org/src/ffmpeg/)

Rust 依赖由 Cargo.lock 固定，Android 插件由 Gradle 配置固定。未来分发 APK、镜像或其他产物时，按实际依赖和许可证补齐相应声明。本项目目前在本地开发，尚未选择公开分发许可证。

视频上传的 Web Worker 使用 [js-sha256 0.11.1](https://www.npmjs.com/package/js-sha256/v/0.11.1) 的未压缩浏览器源码，仓库保存该版本的源码与 [MIT 许可证正文](web/vendor/js-sha256/LICENSE.txt)，服务同源提供两者。导入时核对 npm 发布包的 SHA-512 完整性值 `o6WSo/LUvY2uC4j7mO50a2ms7E/EAdbP0swigLV+nzHKTTaYnaLIWJ02VdXrsJX0vGedDESQnLsOekr94ryfjg==`。它在客户端读取用户选中的文件，计算后提交摘要和分片。

0.1.0 的服务端通过 rusqlite 0.38（MIT）静态集成 SQLite，用于账号、索引和进度。RustCrypto argon2 0.5、sha2 0.10 及 rand 0.8 用于密码派生、摘要和随机会话（MIT OR Apache-2.0）。zip 6（MIT）、roxmltree 0.21（MIT OR Apache-2.0）、encoding_rs 0.8（双许可证外含 BSD-3-Clause 部分）负责受限的本地格式解析。具体版本、间接依赖及许可证可通过 `cargo metadata --locked --format-version 1` 核对。0.4.0 使用 tokio-util 0.7（MIT）把本地视频文件异步分块交给 HTTP 响应，客户端负责解码。测试使用的 FFmpeg 可执行文件不随服务镜像或 APK 分发。上述组件在服务进程内运行，解析器只消费当前书籍字节；尚未集成第三方插件、Kindle 转换器或转码程序。


封面解码、图像方向和缩略图由 Rust 库 image 0.25.10（MIT OR Apache-2.0）处理，只启用 JPEG、PNG、GIF、WebP 和 BMP。其依赖包括 png 0.18.1、gif 0.14.2 与 image-webp 0.2.5（MIT OR Apache-2.0），zune-jpeg 0.5.15（MIT OR Apache-2.0 OR Zlib）以及 moxcms 0.8.1（BSD-3-Clause OR Apache-2.0）。这些组件在服务进程内处理受限的本地字节。[image-rs/image](https://github.com/image-rs/image)

## 中华典藏和飞卢书源规则

`server/src/diancang.json` 的搜索请求与用于提取书目、书名、作者、链接的表达式，以及简介与正文选择规则，取自 luanmuc 汇集的「中华典藏1」。静态分类、作品标题、作者及章节筛选由本项目按现站页面维护。`server/src/faloo.json` 的搜索地址、分类、书目、简介与正文规则取自同一集合中的「飞卢小说2」。本项目按现站作者元数据、公开目录、完整章名和作品网址调整了预设。来源集合里的其他脚本没有随产品发布。[固定版本](https://github.com/luanmuc/legado-book-sources/blob/c7f9f0df24d146048e1652492f74f6347ed57f77/books.json) · [许可](https://github.com/luanmuc/legado-book-sources/blob/c7f9f0df24d146048e1652492f74f6347ed57f77/LICENSE)

MIT License

Copyright (c) 2026 luanmuc

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Symphonia

音乐索引辅助程序链接未修改的 Symphonia 0.5.5 及相应的格式与元数据 crate，用于读取标签及划分编码音频帧。Symphonia 使用 MPL-2.0 许可证，其源码、许可证和对应版本可从 [Symphonia 0.5.5](https://crates.io/crates/symphonia/0.5.5) 及 [上游项目](https://github.com/pdeljanov/Symphonia) 取得。具体 crate 和校验摘要见 Cargo.lock。
电子书换版使用 Rust crate `aho-corasick` 同时查找多处正文锚点。该组件采用 Unlicense 或 MIT 双许可证，版本锁定在 `Cargo.lock`。[项目与许可证](https://github.com/BurntSushi/aho-corasick)

视频兼容转换通过同一个受限子进程使用 Debian 的 FFmpeg libavcodec 解码，libswscale 缩放并转换像素格式，libx264 编码 H.264。Rust 服务负责选择播放方式、授权、队列和缓存。运行镜像包含相应 Debian 包的版权与许可文件。[FFmpeg 解码和编码接口](https://ffmpeg.org/doxygen/5.1/group__lavc__encdec.html) · [libswscale](https://ffmpeg.org/doxygen/5.1/group__libsws.html)

影片资料使用 Wikidata 提供的 CC0 结构化数据。匹配界面标明资料提供方和对应条目，使用者自行选择采用的字段。[Wikidata 数据使用与接口说明](https://www.wikidata.org/wiki/Wikidata:Data_access)

音乐匹配使用 MusicBrainz 的录音、艺人署名、发行名称、地区、日期与公开标识。匹配页链接到相应录音与发行，家庭实例按需调用查询接口。[MusicBrainz 数据许可](https://musicbrainz.org/doc/About/Data_License) · [接口使用与限流](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting)
