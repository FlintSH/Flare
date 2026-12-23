#!/bin/bash
# Builds the ffmpeg of Flare's image and writes it to a folder, with its
# licences and where its source is. The Dockerfile runs this in
# debian:trixie-slim and copies the folder into the image.
#
#   ffmpeg.sh OUT
#
# Flare asks ffmpeg for single frames of a video, its length and the version
# (lib/files/video-poster.ts, lib/maintenance/health.ts). Debian's package does
# that too, but brings 450 MB of encoders, filters, graphics drivers and speech
# voices along. This has every video decoder and the containers Flare opens.
#
# The source is Debian's own package, which apt checks against Debian's
# signatures. It gets the same security fixes as the binary package, so a new
# image build has them without a version to raise here.
set -euo pipefail

out=$(realpath -m "$1")
work=/ffmpeg-build
mkdir -p "$work"
cd "$work"

tools=(gcc libc6-dev make pkgconf xz-utils patch)
flags=(-fstack-protector-strong -fstack-clash-protection)
configure=()
# The hardening Debian gives its own packages, which differs per processor.
case $(uname -m) in
  x86_64)
    tools+=(nasm)
    flags+=(-fcf-protection)
    configure+=("--x86asmexe=$work/nasm")
    ;;
  aarch64) flags+=(-mbranch-protection=standard) ;;
esac

export DEBIAN_FRONTEND=noninteractive
sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources
apt-get update
apt-get install -y --no-install-recommends "${tools[@]}" \
  libssl-dev libdav1d-dev zlib1g-dev libbz2-dev
apt-get source --download-only ffmpeg

mkdir source
tar -xf ffmpeg_*.orig.tar.xz -C source --strip-components=1 --exclude='*/tests/ref'
tar -xf ffmpeg_*.debian.tar.xz -C source
cd source
# Debian's own changes, when it has any.
if [ -f debian/patches/series ]; then
  while read -r name _; do
    case $name in '' | '#'*) continue ;; esac
    patch -p1 < "debian/patches/$name"
  done < debian/patches/series
fi
version=$(sed -n '1s/^ffmpeg (\([^)]*\)).*/\1/p' debian/changelog)

# nasm expands a file's macros again on every pass, 25 seconds for the slowest.
# Expanding them once and assembling the result takes a fifth of the time and
# gives the same instructions.
cat > "$work/nasm" << 'EOF'
#!/bin/sh
object= previous=
for word; do
  [ "$previous" != -o ] || object=$word
  previous=$word
done
[ -n "$object" ] || exec nasm "$@"
nasm -e "$@" && mv "$object" "$object.asm" &&
  exec nasm -a -f elf64 -o "$object" "$object.asm"
EOF
chmod +x "$work/nasm"

# Every video decoder ffmpeg has of its own, read from its list, without the
# ones that need a graphics card. The five others are listed apart from them.
decoders=$(
  sed '/audio codecs \*\//,$d' libavcodec/allcodecs.c |
    sed -n 's/^extern const FFCodec ff_\(.*\)_decoder;$/\1/p' |
    grep -vE '_(v4l2m2m|qsv|mediacodec|rkmpp|videotoolbox|mmal|cuvid)$' |
    tr '\n' ,
)libdav1d,bintext,xbin,idf,hdr
# ffmpeg looks into every stream before it shows a frame. The size of an MP3
# frame, the channels of FLAC in Ogg and the size of Blu-ray subtitles are only
# known from decoding some. Without these it reads up to 5 MB further, and can
# show the wrong frame of an AVI file that has no index.
decoders+=,mp1float,mp2float,mp3float,flac,pgssub

# FORMATS in lib/files/video-poster.ts, then what those can have inside, which
# Flare never lets ffmpeg open as a file: DV in AVI files from Windows, and the
# formats it tries on MPEG-TS streams that don't say what they are, read from
# its list.
demuxers=mov,matroska,avi,ogg,mpegts,flv,dv,$(
  sed -n '/fmt_id_type\[\] = {/,/{ 0 }/s/^ *{ "\([a-z0-9_]*\)",.*/\1/p' \
    libavformat/demux.c | paste -sd ,
)

# The parsers and extract_extradata are what finds the size and length of an
# MPEG-TS recording. Nothing in ffmpeg's configure says so when they're off.
./configure \
  --prefix=/usr --extra-version="${version##*-}" --toolchain=hardened \
  --disable-everything --disable-autodetect --disable-iconv --disable-debug \
  --disable-doc --disable-avdevice --disable-swresample \
  --disable-programs --enable-ffmpeg \
  --enable-openssl --enable-libdav1d --enable-zlib --enable-bzlib \
  --enable-decoder="$decoders" --enable-demuxer="$demuxers" \
  --enable-parsers --enable-bsf=extract_extradata \
  --enable-protocol=file,pipe,http,https \
  --enable-filter=scale,setsar,crop \
  --enable-encoder=png,rawvideo --enable-muxer=image2pipe,rawvideo \
  --optflags=-O2 \
  --extra-cflags="${flags[*]} -ffunction-sections -fdata-sections -fno-unwind-tables -fno-asynchronous-unwind-tables" \
  --extra-ldflags='-Wl,--gc-sections -Wl,-z,pack-relative-relocs' \
  "${configure[@]}" > "$work/configure.log" || {
  tail -n 40 ffbuild/config.log
  exit 1
}

# configure leaves out what it can't build without failing.
missing=
check() {
  local kind=$1 name
  for name in ${2//,/ }; do
    grep -q "^#define CONFIG_${name^^}_$kind 1\$" config_components.h || missing+=" $name"
  done
}
check DECODER "$decoders"
check DEMUXER "$demuxers,h264"
check PROTOCOL file,pipe,http,https,tcp,tls
check ENCODER png,rawvideo
check MUXER image2pipe,rawvideo
check BSF extract_extradata
if [ -n "$missing" ]; then
  echo "ffmpeg would be built without:$missing"
  exit 1
fi

make -j"$(nproc)" ffmpeg > "$work/make.log" 2>&1 || {
  tail -n 60 "$work/make.log"
  exit 1
}

install -Dm755 ffmpeg "$out/usr/bin/ffmpeg"
strip --strip-all "$out/usr/bin/ffmpeg"

doc=$out/usr/share/doc/ffmpeg
install -Dm644 debian/copyright "$doc/copyright"
install -m644 COPYING.LGPLv2.1 LICENSE.md "$doc"
cat > "$doc/README" << EOF
This ffmpeg was built for Flare from Debian's source package, version
$version, with Debian's changes and none of Flare's. The source:

  https://snapshot.debian.org/package/ffmpeg/${version//:/%3A}/

docker/ffmpeg.sh in https://github.com/FlintSH/Flare builds it, and
"ffmpeg -version" prints the options it was configured with. It has no parts
under the GPL: its licence is the LGPL, version 2.1 or later
(COPYING.LGPLv2.1). LICENSE.md and copyright list the files under other terms.

It is based in part on the work of the Independent JPEG Group.
EOF
chmod 644 "$doc/README"

# Security scanners read here which version of Debian's source this is.
mkdir -p "$out/var/lib/dpkg/status.d"
cat > "$out/var/lib/dpkg/status.d/ffmpeg" << EOF
Package: ffmpeg
Status: install ok installed
Architecture: $(dpkg --print-architecture)
Version: $version
Description: Debian's ffmpeg, built with only the parts Flare uses
EOF

"$out/usr/bin/ffmpeg" -version
