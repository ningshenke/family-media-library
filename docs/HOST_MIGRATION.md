# 把书房搬到新主机

适用于本项目的标准 Docker Compose 挂载布局。工具随公开源码提供，需要 Python 3.10 或更新版本。打包时在拥有原件目录的 Docker 宿主机连接本地引擎运行，恢复时在新宿主机运行。首次启动建议使用与备份来源相同的服务端版本。

| 会带到新书房的内容 | 在新主机上另外处理的内容 |
| --- | --- |
| SQLite 独立快照中的账号、书架、进度、笔记、歌单、媒体资料及授权 | 手机中的离线下载、Android 安装包和签名由设备或管理员保管 |
| 书籍、影片、音乐和有声书目录里的实际文件，包括未入库文件、字幕、歌词、上传暂存、回收站、OPDS 私人原件和空目录 | OpenList 等远端存储中的文件仍由原存储提供，迁移后检查访问权限及网络 |
| 数据目录里的连接配置、本地应用备份及其回执、标准 Compose 使用的模型、TTS 与出站代理设置 | 转码和解析缓存会在使用时生成。新主机需配置适用的局域网地址、Docker 网段、反向代理和防火墙 |

备份包含个人文件、账号数据和连接凭据。使用自己控制的存储或加密磁盘。在 Windows 上，为备份和恢复的父目录设置仅授权账号可读的 NTFS 权限。将打包成功时显示的 SHA-256 回执另行保存。回执覆盖目录清单、配置和全部文件的校验值。此包也保留原有会话，切换主机时请把各设备统一指向选定的实例。

## 在原主机估算空间

在平时启动书房的项目目录运行。先准备一个已有的备份父目录，位于全部书房挂载之外。下例使用 PowerShell。若平时用过 `-p`、`--env-file` 或额外的 `-f` 参数，查找原容器时也要带上相同参数。确认得到的是正在使用的书房。

~~~powershell
$container = docker compose ps -q server
docker inspect --format '{{.Config.Image}} {{.Image}}' $container
$backupParent = Read-Host '备份父目录'
python ops/transfer_library.py estimate --container $container "$backupParent"
~~~

把上面显示的镜像名称和 ID 与源代码版本一同记下，换机时可据此选择首启版本。`bytesByRoot` 和 `estimatedBytes` 以字节计量，`destinationFreeBytes` 是目标磁盘报告的可用字节。估算时书房可以继续运行。管理员另存在挂载目录外的备份和文件需自行转移。文件数、稀疏文件、文件系统分配单位及并发写入会影响实际占用。恢复到独立目录还需要一份原件和数据库的空间。

## 创建可携带的备份

先结束文件整理、其他工具对原件的写入，以及本次不希望中断的播放。用户正在上传的已落盘分片会随任务记录一起保存。工具在容器停止后读取数据库和实际挂载，并在完成前复查文件清单及容器状态。符号链接、Windows 重解析点和在目标文件系统会产生歧义的名字会报错。可据报出的路径单独整理。备份目录必须是新目录。

~~~powershell
$package = Join-Path $backupParent ('family-library-' + (Get-Date -Format yyyyMMdd-HHmmss))
docker stop $container
if ($LASTEXITCODE -ne 0) { throw '书房未正常停止' }
try {
    python ops/transfer_library.py pack --container $container "$package"
    if ($LASTEXITCODE -ne 0) { throw '本次打包未完成' }
} finally {
    docker start $container
    if ($LASTEXITCODE -ne 0) { throw '原书房未重新启动，请检查容器状态和日志' }
}
~~~

Linux 或 NAS 上可用 `docker compose ps -q server` 取得容器 ID，再依次使用 `docker compose stop server`、`python3 ops/transfer_library.py pack --container <容器ID> <新备份目录>` 和 `docker compose start server`。一次打包失败也可以直接重新启动原服务。

将整个备份目录复制到新主机。用另行保存的回执验证收到的副本。以下路径均为占位示例，命令在有本项目源码的目录运行。

~~~sh
python3 ops/transfer_library.py verify "/backup/family-library" --sha256 "<打包时的64位回执>"
~~~

Windows 可将上面命令中的 `python3` 换成 `python`。若校验失败，按报出的文件检查传输，重新取得正确副本。恢复目的地须为独立的新目录。

## 从空目录恢复

目标的父目录须已存在，最后一级目录由工具创建。下列 Linux 示例把服务限制在本机的 5891 端口，适合与现有实例分别检查。使用标准 Linux Docker UID 时给还原的数据树指定 10001:10001，执行者需要相应的设置所有者权限。采用 rootless Docker 或 NAS 用户映射时，使用该映射对应的宿主 UID/GID。

~~~sh
sudo python3 ops/transfer_library.py restore "/backup/family-library" "/srv/recovered-room" --sha256 "<回执>" --owner 10001:10001 --port 5891
~~~

在 Windows 上，可以把备份恢复到另一个盘符。

~~~powershell
python ops/transfer_library.py restore "F:/family-backup" "D:/RecoveredRoom" --sha256 "<回执>" --port 5891
~~~

工具逐文件验证内容并核对 SQLite 和外键。最后写出私有的 `recovery.env` 与 `compose.restore.json`，后者包含本机绝对挂载路径及备份内保存的服务设置。中断时留下 `.transfer-incomplete`，可以保留该目录排查并在另一个新目录重试。复制到别的路径时应从备份重新恢复，使生成的挂载指向最终位置。

## 启动并核对新书房

在新主机的项目源码目录运行，显式指定配置文件和新的 Compose 项目名。下方 Linux 命令中的 `/srv/recovered-room` 在 Windows 示例中换为 `D:/RecoveredRoom`。Linux 上私有部署配置仅供恢复操作者读取，运行 Compose 时使用有权限的账号。使用同一套参数可以通过 `ps`、`logs server` 或 `stop server` 操作新书房。

~~~sh
sudo docker compose --env-file "/srv/recovered-room/recovery.env" -p family-restored -f compose.yaml -f "/srv/recovered-room/compose.restore.json" up -d --build --wait
~~~

Windows 示例对应的启动命令如下。

~~~powershell
docker compose --env-file "D:/RecoveredRoom/recovery.env" -p family-restored -f compose.yaml -f "D:/RecoveredRoom/compose.restore.json" up -d --build --wait
~~~

若本机已有对应版本的正式镜像，将 `--build` 换成 `--no-build`。打开所选端口，用原账号登录。找一本有记录的书确认原文、位置和笔记，播放一部影片及一首歌，查看另一个账号的个人书架和进度，测试向新位置上传。核对无误后再切换手机地址。局域网、出站代理及外部服务随主机环境调整。若原主机为 Docker 地址池单独划过网段，应依据新主机的网络重新选择。

需要暂时回到原书房时，停止恢复项目，用原项目及原配置启动之前的服务。两处独立写入会形成不同的进度和资料，切换前请确认要继续使用哪一份。原主机和携带副本可用来再次恢复。

## Android 换地址后接着读

在原来下载过书籍的手机上安装 Android 0.98.1 或更新版本，保留应用数据。在连接页填写新地址，进入书房并用原账号登录。随后按系统返回键，打开「换址后找回旧下载」。

1. 选择书籍下载时的旧地址，点「核对待同步的阅读位置」。首次核对需要新书房在线。手机会检查新书房的实例标识和账号编号，再读取这个账号待同步的书名。
2. 点一本书查看手机和新书房各自的页码、字符位置。选「采用手机位置」可让其他设备接着读。选「保留新书房位置」会在旧下载中保留此前的本机位置。若有设备在核对之后改过进度，重新核对即可。缺少对应下载页或原文已经改变时，手机会保留旧位置。
3. 通过核对后，可以从同一入口点「打开旧地址的离线书房」继续读手机里的原件。下载继续占用原来的存储空间。手机上两个地址的登录都仍有效时，重启应用后也能离线打开。重新登录后需要再连接新书房核对。

旧地址无需重新上线。下载文件和未完成任务仍在手机为旧地址分配的存储空间中。

### 找回离线批注和高亮

Android 0.98.2 配合 0.98.0 或更新的服务端，在同一换址入口提供「核对待同步的批注」。用新地址登录原账号，再选择当初下载时的地址。点一条摘录可查看手机和新书房各自的颜色、标签与批注全文。

- 点「采用手机批注」后，其他设备可在新书房看到选中的版本。点「保留新书房批注」时，有差异的手机批注会作为草稿留在旧下载里。确认过程中另一台设备再次编辑时，重新查看两端内容再选择。
- 在手机上删过的原批注需要单独确认。若新书房已在同一选区另建批注，界面会保留新记录。
- 原文位置变动时，点「在原书中重找摘录」，从带上下文的结果中选择新位置。手机会核对完整摘录，再显示将要保存的页码和字符位置。按新位置保存后，旧下载保留原位置的本机草稿。找不到原文时，仍可在旧下载中查看草稿。

待同步列表按组显示。这里按原书的内容 ID 核对。如果计划换用新版电子书，可先恢复旧版批注，再在书库预览换版迁移。新书房只剩另一个内容 ID 时，旧手机草稿仍可从旧下载查看。

### 找回离线影片、音乐和有声书进度

在 Android 0.98.3 的连接页打开「换址后找回旧下载」，选择原地址，点「核对待同步的影音进度」。新书房须在线，使用搬迁前的数据库，并以原账号登录。

1. 选择一条影片、歌曲或有声书记录。页面显示手机和新书房各自的曲目或章节、播放时间。自有 OpenList 目录还会显示整部作品在新书房的续播项目。
2. 点「采用手机位置」，其他设备下次打开作品就能从所选位置接着播。点「保留新书房位置」，则按新书房记录结束该条同步。点「稍后」可保留待处理记录。
3. 如果另一台设备刚播过这部作品，重新核对后再选择。原件缺失、作品对应关系改变或家庭存储的访问权限被撤回时，手机保留待处理位置，可以在原件或权限恢复后重试。

换址恢复传递的是播放记录，手机上的影音文件继续占用原下载空间。未完成的下载暂时需要在新地址重新选择。
