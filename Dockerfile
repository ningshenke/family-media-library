# syntax=docker/dockerfile:1
ARG PDF_NODE_IMAGE=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG ASS_VERSION=1:0.17.1-1+deb12u1
ARG CJK_VERSION=1:20220127+repack1-1
ARG AV_VERSION=7:5.1.9-0+deb12u1
FROM ${PDF_NODE_IMAGE} AS pdf-runtime
WORKDIR /opt/reader/pdf
COPY components/pdf/package.json components/pdf/package-lock.json ./
RUN --mount=type=cache,id=reader-rs-pdf-npm,target=/root/.npm \
    npm ci --prefer-offline --omit=dev --ignore-scripts --no-fund --no-audit
COPY components/pdf/extract.mjs ./

FROM rust:1.93-bookworm@sha256:7c4ae649a84014c467d79319bbf17ce2632ae8b8be123ac2fb2ea5be46823f31 AS rust-base

FROM rust-base AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock ./
COPY server ./server
COPY web ./web
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/build/target \
    touch server/src/lib.rs server/src/main.rs && \
    cargo build --locked --release -p reader-rs-server && cp target/release/reader-rs-server target/release/reader-music-inspect /build/

FROM rust-base AS kindle-build
WORKDIR /build
RUN apt-get update && apt-get install -y --no-install-recommends libmobi-dev=0.11+dfsg-1 libseccomp-dev
COPY components/common/reader_limits.h /build/reader_limits.h
COPY components/kindle/extract.c /build/kindle.c
RUN cc -std=c11 -O2 -Wall -Wextra -Werror /build/kindle.c -lmobi -lseccomp -o /build/reader-kindle-extract

FROM rust-base AS media-build
WORKDIR /build
ARG AV_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends libavformat-dev=${AV_VERSION} libseccomp-dev
RUN apt-get install -y --no-install-recommends libswscale-dev=${AV_VERSION}
ARG ASS_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends libass-dev=${ASS_VERSION}
# Use the same Debian build for the image scaler and the headers used by the worker.
RUN apt-get download libswscale6=${AV_VERSION} && mv libswscale6_*.deb /build/libswscale.deb
COPY components/common/reader_limits.h components/media/matroska_input.h components/media/remux.c components/media/poster_frame.c components/media/captions.c components/media/audio_convert.h components/media/audio_convert.c components/media/video_convert.h components/media/video_convert.c components/media/picture_subtitle.h components/media/picture_subtitle.c components/media/subtitle_color.h components/media/styled_subtitle.h components/media/styled_subtitle.c ./
RUN cc -std=c11 -O2 -Wall -Wextra -Werror remux.c poster_frame.c audio_convert.c video_convert.c picture_subtitle.c styled_subtitle.c -lass -lswscale -lswresample -lavformat -lavcodec -lavutil -lseccomp -o reader-video-remux
RUN cc -std=c11 -O2 -Wall -Wextra -Werror captions.c -lavformat -lavcodec -lavutil -lseccomp -o reader-video-captions

COPY components/media/audio_guide.c ./
RUN cc -std=c11 -O2 -Wall -Wextra -Werror audio_guide.c -lavformat -lavutil -lseccomp -o reader-audio-guide

FROM pdf-runtime
ARG AV_VERSION
ARG ASS_VERSION
ARG CJK_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends libmobi0=0.11+dfsg-1 libseccomp2 libass9=${ASS_VERSION} fonts-noto-cjk=${CJK_VERSION} libavformat59=${AV_VERSION} && rm -rf /var/lib/apt/lists/*
RUN --mount=from=media-build,source=/build/libswscale.deb,target=/tmp/libswscale.deb dpkg -i /tmp/libswscale.deb
COPY --from=media-build /build/reader-video-captions /usr/local/bin/reader-video-captions
COPY --from=media-build /build/reader-video-remux /usr/local/bin/reader-video-remux
COPY --from=kindle-build /build/reader-kindle-extract /usr/local/bin/reader-kindle-extract
ENV READER_RS_PDF_DIR=/opt/reader/pdf
RUN groupadd --gid 10001 reader && useradd --uid 10001 --gid 10001 --no-create-home reader
COPY --from=media-build /build/reader-audio-guide /usr/local/bin/reader-audio-guide
COPY --from=build /build/reader-rs-server /build/reader-music-inspect /usr/local/bin/
COPY THIRD_PARTY_NOTICES.md /usr/share/doc/reader-rs/THIRD_PARTY_NOTICES.md
USER 10001:10001
ENV HOST=0.0.0.0 PORT=5890
EXPOSE 5890
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 CMD ["reader-rs-server", "healthcheck"]
ENTRYPOINT ["reader-rs-server"]
