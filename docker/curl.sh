#!/bin/sh
# Builds a small curl for Flare's image and writes it to a folder, with its
# licence. Flare doesn't run curl; health checks and commands that people wrote
# for earlier images do. This one speaks HTTP and HTTPS. For everything else,
# Debian's package brings 16 MB of libraries. The Dockerfile runs this in
# debian:trixie-slim and copies the folder into the image.
#
#   curl.sh OUT
#
# The source is Debian's own package, as in ffmpeg.sh.
set -eu
export DEBIAN_FRONTEND=noninteractive

out=$1
work=$(mktemp -d)
# apt downloads the source as a user of its own.
chmod 755 "$work"
cd "$work"

sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources
apt-get update
apt-get install -y --no-install-recommends \
  dpkg-dev gcc libc6-dev libssl-dev make perl zlib1g-dev
apt-get source curl
cd curl-*/

# Debian's flags for hardened programs, and none of curl's optional parts.
eval "$(DEB_BUILD_MAINT_OPTIONS=hardening=+all dpkg-buildflags --export=sh)"
export CFLAGS="$CFLAGS -g0 -ffunction-sections -fdata-sections"
export LDFLAGS="$LDFLAGS -Wl,--gc-sections"
./configure --quiet --disable-shared --with-openssl \
  --with-ca-bundle=/etc/ssl/certs/ca-certificates.crt \
  --with-ca-path=/etc/ssl/certs \
  --without-brotli --without-libidn2 --without-libpsl --without-libssh2 \
  --without-nghttp2 --without-zstd \
  --disable-dependency-tracking --disable-dict --disable-docs --disable-file \
  --disable-ftp --disable-gopher --disable-imap --disable-ipfs --disable-ldap \
  --disable-manual --disable-mqtt --disable-pop3 --disable-rtsp --disable-smb \
  --disable-smtp --disable-telnet --disable-tftp --disable-websockets
make --silent -j"$(nproc)" -C lib
make --silent -j"$(nproc)" -C src

mkdir -p "$out/usr/bin" "$out/usr/share/doc/curl" "$out/var/lib/dpkg/status.d"
strip -o "$out/usr/bin/curl" src/curl
cp debian/copyright "$out/usr/share/doc/curl/"

# Security scanners read here which version of Debian's source this is.
cat > "$out/var/lib/dpkg/status.d/curl" << EOF
Package: curl
Status: install ok installed
Architecture: $(dpkg --print-architecture)
Version: $(dpkg-parsechangelog --show-field Version)
Description: Debian's curl, built for HTTP and HTTPS only
EOF

"$out/usr/bin/curl" --version
