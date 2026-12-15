#!/usr/bin/env bash
# Rebuild the LGPL shared libraries from pristine sources, outside the source tree.
set -euo pipefail
src=ffmpeg-5.1.11
sha=e64f1d22416723f672da97db6f962d04e778f1826e46992d7ae10314d09ec999
if [[ ! -f $src.tar.xz ]]; then
    curl -fsSL --retry 3 "https://ffmpeg.org/releases/$src.tar.xz" -o "$src.tar.xz"
fi
echo "$sha  $src.tar.xz" | sha256sum -c -
mkdir -p "$src" ffbuild
tar -xf "$src.tar.xz"
cd ffbuild
../"$src"/configure --prefix=/opt/fml --target-os=mingw32 --arch=x86_64 \
    --enable-cross-compile --cross-prefix=x86_64-w64-mingw32- \
    --disable-everything --disable-static --enable-shared --disable-doc --disable-debug \
    --disable-autodetect --disable-programs --disable-avdevice --disable-avfilter \
    --disable-postproc --disable-network --disable-protocols --disable-iconv \
    --enable-w32threads --enable-mediafoundation --disable-pthreads \
    --enable-demuxer=matroska,mov,mp3,wav,flac,ogg --enable-muxer=mp4 \
    --enable-parser=h264,hevc,vp8,vp9,av1,mpeg4video,mpegvideo,aac,ac3,mpegaudio,opus,vorbis,flac,dca \
    --enable-decoder=h264,hevc,vp8,vp9,av1,mpeg4,mpeg2video,mjpeg,jpeg2000,vc1,wmv3 \
    --enable-decoder=aac,mp3,ac3,eac3,opus,vorbis,flac,alac,dca,pcm_s16le,pcm_s24le \
    --enable-decoder=subrip,ass,ssa,webvtt,movtext,dvdsub,dvbsub,pgssub \
    --enable-encoder=aac,h264_mf,webvtt --enable-bsf=aac_adtstoasc,extract_extradata \
    --extra-cflags="-O2" --extra-ldflags="-static-libgcc -Wl,--no-insert-timestamp"
grep -q '^#define CONFIG_H264_MF_ENCODER 1' config_components.h
# Prefer native Windows time APIs to the optional MinGW POSIX runtime.
sed -i -E 's/^(#define HAVE_(CLOCK_GETTIME|NANOSLEEP)) 1$/\1 0/' config.h
make -j8
make DESTDIR="$PWD/stage" install
