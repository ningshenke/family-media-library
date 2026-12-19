# 第三方组成

## Windows 影音组件

Windows 版使用 [FFmpeg 5.1.11](https://ffmpeg.org/releases/ffmpeg-5.1.11.tar.xz)，按 [GNU LGPL 2.1 或更新版本](https://ffmpeg.org/legal.html) 分发。独立的 reader-video-remux.exe、reader-video-captions.exe 和 reader-audio-guide.exe 按需动态链接 avcodec、avformat、avutil、swresample 和 swscale。音频助手读取已打开文件中的歌词与章节。视频转换使用 Windows Media Foundation 的 H.264 编码器。未编入网络、文件协议、GPL 组件或 FFmpeg 命令行程序。

安装目录 Host 包含可替换的 DLL、完整许可 FFmpeg-LICENSE.txt、未修改的上游源码 ffmpeg-5.1.11.tar.xz 及构建脚本 FFmpeg-build.sh。在 Ubuntu 24.04 的空目录放入源码压缩包和脚本，准备 gcc-mingw-w64-x86-64、binutils-mingw-w64-x86-64、make、nasm、perl、xz-utils 后执行 `bash FFmpeg-build.sh`。脚本调整生成的计时配置以使用 Windows API，输出位于 ffbuild/stage/opt/fml/bin。关闭本机服务后可替换兼容 DLL，允许为调试对这些库的修改进行逆向工程。

Android 目录中的 `gradlew`、`gradlew.bat` 与 `gradle/wrapper/gradle-wrapper.jar` 来自 Gradle 官方 v8.11.1：<https://github.com/gradle/gradle/tree/v8.11.1>，保留原文件声明，Apache License 2.0 正文见 `apps/android/gradle/wrapper/LICENSE.txt`。

Wrapper JAR 的官方 SHA-256 为 `2db75c40782f5e8ba1fc278a5574bab070adccb2d21ca5a6e5ed840888448046`，下载后已实际核对。分发包的官方校验值写入 `gradle-wrapper.properties`，由 Wrapper 下载时执行校验。


本地音频的内嵌歌词和章节时间由独立进程 `reader-audio-guide` 读取。它动态链接下述 Debian FFmpeg 库和 libseccomp，以已打开的音频文件为输入。

本地影片和家庭 NAS 字幕处理使用独立进程 `reader-video-remux` 和 `reader-video-captions`。两者动态链接 Debian Bookworm 提供的 FFmpeg libavformat、libavcodec、libavutil 和 libseccomp。镜像保留各 Debian 包的 `/usr/share/doc/*/copyright`，FFmpeg 发行构建包含 GPL 组件。Rust 服务通过已打开的文件描述符传入原片和输出文件，转封装处理器复制相容的音视频编码流。AC3、E-AC3 可由 libavcodec 解码并编码为 AAC，动态链接的 libswresample 负责采样格式转换和多声道混音。字幕处理器使用 libavcodec 解码 SubRip、ASS/SSA、WebVTT 或 MP4/MOV Timed Text，将文本台词编码为 WebVTT。[FFmpeg 许可](https://ffmpeg.org/legal.html) · [Debian FFmpeg 源码与版权声明](https://sources.debian.org/src/ffmpeg/)

Rust 依赖由 Cargo.lock 固定，Android 插件由 Gradle 配置固定。以下声明适用于各安装包及镜像实际使用的第三方组件。

视频上传的 Web Worker 使用 [js-sha256 0.11.1](https://www.npmjs.com/package/js-sha256/v/0.11.1) 的未压缩浏览器源码，仓库保存该版本的源码与 [MIT 许可证正文](web/vendor/js-sha256/LICENSE.txt)，服务同源提供两者。导入时核对 npm 发布包的 SHA-512 完整性值 `o6WSo/LUvY2uC4j7mO50a2ms7E/EAdbP0swigLV+nzHKTTaYnaLIWJ02VdXrsJX0vGedDESQnLsOekr94ryfjg==`。它在客户端读取用户选中的文件，计算后提交摘要和分片。

0.1.0 的服务端通过 rusqlite 0.38（MIT）静态集成 SQLite，用于账号、索引和进度。RustCrypto argon2 0.5、sha2 0.10 及 rand 0.8 用于密码派生、摘要和随机会话（MIT OR Apache-2.0）。zip 6（MIT）、roxmltree 0.21（MIT OR Apache-2.0）、encoding_rs 0.8（双许可证外含 BSD-3-Clause 部分）负责受限的本地格式解析。具体版本、间接依赖及许可证可通过 `cargo metadata --locked --format-version 1` 核对。0.4.0 使用 tokio-util 0.7（MIT）把本地视频文件异步分块交给 HTTP 响应，客户端负责解码。测试使用的 FFmpeg 可执行文件不随服务镜像或 APK 分发。上述组件在服务进程内运行，解析器只消费当前书籍字节。


封面解码、图像方向和缩略图由 Rust 库 image 0.25.10（MIT OR Apache-2.0）处理，只启用 JPEG、PNG、GIF、WebP 和 BMP。其依赖包括 png 0.18.1、gif 0.14.2 与 image-webp 0.2.5（MIT OR Apache-2.0），zune-jpeg 0.5.15（MIT OR Apache-2.0 OR Zlib）以及 moxcms 0.8.1（BSD-3-Clause OR Apache-2.0）。这些组件在服务进程内处理受限的本地字节。[image-rs/image](https://github.com/image-rs/image)

## ASS 字幕绘制

Docker 镜像使用 Debian 的 libass 0.17.1 绘制 ASS / SSA，使用 Noto Sans CJK 作为缺字与默认字体。影片附件字体只在当前受限转换进程内使用。libass 主体采用 ISC 许可，Noto CJK 字体采用 SIL Open Font License 1.1。镜像内 `/usr/share/doc/libass9/copyright` 和 `/usr/share/doc/fonts-noto-cjk/copyright` 保留各文件的版权与许可条款。[libass](https://github.com/libass/libass) · [Noto CJK](https://github.com/notofonts/noto-cjk)

## Symphonia

音乐索引辅助程序链接未修改的 Symphonia 0.5.5 及相应的格式与元数据 crate，用于读取标签及划分编码音频帧。Symphonia 使用 MPL-2.0 许可证，其源码、许可证和对应版本可从 [Symphonia 0.5.5](https://crates.io/crates/symphonia/0.5.5) 及 [上游项目](https://github.com/pdeljanov/Symphonia) 取得。具体 crate 和校验摘要见 Cargo.lock。
电子书换版使用 Rust crate `aho-corasick` 同时查找多处正文锚点。该组件采用 Unlicense 或 MIT 双许可证，版本锁定在 `Cargo.lock`。[项目与许可证](https://github.com/BurntSushi/aho-corasick)

视频兼容转换通过同一个受限子进程使用 Debian 的 FFmpeg libavcodec 解码，libswscale 缩放并转换像素格式，libx264 编码 H.264。Rust 服务负责选择播放方式、授权、队列和缓存。运行镜像包含相应 Debian 包的版权与许可文件。[FFmpeg 解码和编码接口](https://ffmpeg.org/doxygen/5.1/group__lavc__encdec.html) · [libswscale](https://ffmpeg.org/doxygen/5.1/group__libsws.html)

影片资料使用 Wikidata 提供的 CC0 结构化数据。匹配界面标明资料提供方和对应条目，使用者自行选择采用的字段。[Wikidata 数据使用与接口说明](https://www.wikidata.org/wiki/Wikidata:Data_access)

音乐匹配使用 MusicBrainz 的录音、艺人署名、发行名称、地区、日期与公开标识。匹配页链接到相应录音与发行，家庭实例按需调用查询接口。[MusicBrainz 数据许可](https://musicbrainz.org/doc/About/Data_License) · [接口使用与限流](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting)

Windows 桌面客户端通过 Microsoft WebView2 SDK 连接本机的 WebView2 运行时。MSI 随附 SDK 的加载器、.NET 控件及原始许可。WiX 3.14.1 用于构建安装包。组件版本及下载摘要见 `apps/windows/build.ps1`。[Microsoft WebView2 SDK](https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.4370.26) · [WiX 工具集](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm)

Windows 主机随包提供 Node.js 24.13.0 x64、锁定版本的 PDF.js 及其 Windows 画布组件。Node.js 及其所用组件的许可保存在安装目录 Host/Node-LICENSE.txt，PDF.js 的 Apache-2.0 许可随 PDF 运行资源提供。[Node.js 许可](https://github.com/nodejs/node/blob/v24.13.0/LICENSE) · [PDF.js](https://github.com/mozilla/pdf.js)

## 书目传输

Rust 服务使用 tower-http 0.6.11 的 gzip 中间件压缩较大的书目响应。该组件使用 MIT 许可证。

Copyright (c) 2019-2021 Tower Contributors

Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.

## ICU4X

服务端使用 ICU4X 的 icu_normalizer 2.4.0 规范化检索文字，使用 icu_collator 2.4.1、icu_locale_core 2.4.0 及随附数据按中文和数字顺序排列书库作品。

UNICODE LICENSE V3

COPYRIGHT AND PERMISSION NOTICE

Copyright © 2020-2024 Unicode, Inc.

NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.

Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.

THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.

IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.

Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.

SPDX-License-Identifier: Unicode-3.0

—

Portions of ICU4X may have been adapted from ICU4C and/or ICU4J.
ICU 1.8.1 to ICU 57.1 © 1995-2016 International Business Machines Corporation and others.

## utf16_iter 1.1.0 / write16 1.0.0

MIT License

Copyright Mozilla Foundation

Permission is hereby granted, free of charge, to any
person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the
Software without restriction, including without
limitation the rights to use, copy, modify, merge,
publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software
is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice
shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF
ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT
SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR
IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
