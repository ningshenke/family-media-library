#!/usr/bin/env bash
set -euo pipefail
sdk=${1/#\~/$HOME}
out=$2
repo=$PWD
if [[ -n ${3:-} ]]; then
    export PATH="$3/usr/bin:$PATH" LD_LIBRARY_PATH="$3/usr/lib/x86_64-linux-gnu"
fi
mkdir -p "$sdk"
(
    cd "$sdk"
    fingerprint=$(sha256sum < "$repo/apps/windows/media/libraries.sh")
    if [[ ! -f .built || $(cat .built) != "$fingerprint" ]]; then
        bash "$repo/apps/windows/media/libraries.sh"
        echo "$fingerprint" > .built
    fi
    echo "e64f1d22416723f672da97db6f962d04e778f1826e46992d7ae10314d09ec999  ffmpeg-5.1.11.tar.xz" | sha256sum -c -
)
bash apps/windows/media/link.sh "$sdk" "$out"
for f in "$out"/{reader-video-*.exe,reader-audio-guide.exe,*.dll}; do
    x86_64-w64-mingw32-objdump -p "$f" | awk '
        /DLL Name:/ && $3 !~ /^(KERNEL32|msvcrt|bcrypt|ole32|avutil-57|avcodec-59|avformat-59|swresample-4|swscale-6)\.dll$/ {
            print "Unexpected dependency: " $3; error=1
        }
        END {exit error}'
done
