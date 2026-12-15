#!/usr/bin/env bash
# Run from the project root with the output of libraries.sh as the first argument.
set -euo pipefail
sdk=$(realpath "$1")
out=$2
lib=$sdk/ffbuild/stage/opt/fml
mkdir -p "$out"
cc=(x86_64-w64-mingw32-gcc -std=gnu11 -O2 -Wall -Wextra -Werror -static-libgcc -s
    -Wl,--no-insert-timestamp -D__USE_MINGW_ANSI_STDIO=1
    -Iapps/windows/media -I"$lib/include" -L"$lib/lib" apps/windows/media/limits.c)
"${cc[@]}" components/media/{remux,poster_frame,audio_convert,video_convert,picture_subtitle}.c \
    -lswscale -lswresample -lavformat -lavcodec -lavutil -o "$out/reader-video-remux.exe"
"${cc[@]}" components/media/captions.c -lavformat -lavcodec -lavutil -o "$out/reader-video-captions.exe"
"${cc[@]}" components/media/audio_guide.c -lavformat -lavcodec -lavutil -o "$out/reader-audio-guide.exe"
cp "$lib"/bin/{avcodec-59,avformat-59,avutil-57,swresample-4,swscale-6}.dll "$out/"
cp "$sdk"/ffmpeg-5.1.11.tar.xz "$out/"
cp "$sdk"/ffmpeg-5.1.11/COPYING.LGPLv2.1 "$out/FFmpeg-LICENSE.txt"
cp apps/windows/media/libraries.sh "$out/FFmpeg-build.sh"
