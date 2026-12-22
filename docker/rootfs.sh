#!/bin/sh
# Writes the operating system of Flare's image to a folder: the parts of Debian
# that Flare's programs load, bash with the usual small tools, and nothing else.
# The Dockerfile runs this in debian:trixie-slim and copies the folder into an
# empty image.
#
#   rootfs.sh OUT PATH...
#
# Each PATH is a native program or library of Flare's image, or a folder that
# holds some, at the place it has in the image. The libraries they load come
# from Debian's packages, and the build stops when one is missing: the package
# that has it then goes into the Dockerfile, next to busybox.
set -eu
export LC_ALL=C
umask 022

out=$1
shift
here=$(dirname "$0")
work=$(mktemp -d)

# Copies a file or link to where Debian has it, and then what a link points to.
keep() {
  next=$1
  while [ -n "$next" ]; do
    # /lib is a link to usr/lib, and packages list their files under the latter.
    path=$(realpath "$(dirname "$next")")/$(basename "$next")
    mkdir -p "$out$(dirname "$path")"
    cp -a "$path" "$out$path"
    echo "$path" >> "$work/kept"
    next=$(readlink "$path") || return 0
    case $next in
      /*) ;;
      *) next=$(dirname "$path")/$next ;;
    esac
  done
}

# The layout is Debian's, with /bin a link to usr/bin and so on, so that
# someone can copy all of Debian over the image to install packages in it.
for path in /*; do
  if [ -L "$path" ]; then
    mkdir -p "$out/$(readlink "$path")"
    cp -a "$path" "$out$path"
  fi
done
mkdir -p "$out/dev" "$out/etc" "$out/proc" "$out/run" "$out/sys" \
  "$out/tmp" "$out/usr/local/bin" "$out/var/tmp"
chmod 1777 "$out/tmp" "$out/var/tmp"
mkdir -m 700 "$out/root"
# Flare's home belongs to root: a library that can write there starts to keep
# files in it.
mkdir -p "$out/home/nextjs"

# Every library that Flare's programs name, and those that these name in turn.
# glibc's loader lists them and fails when it can't find one, which stops the
# build.
find "$@" -type f > "$work/found"
perl -ne 'chomp; open F, "<", $_ or die "$_: $!\n";
  print "$_\n" if read(F, $start, 4) && $start eq "\x7fELF"' \
  "$work/found" > "$work/programs"
printf '%s\n' /usr/bin/bash /usr/bin/busybox /usr/bin/setpriv \
  >> "$work/programs"
while read -r program; do
  ld.so --list "$program"
done < "$work/programs" > "$work/listed"
sed -n 's/^.* => \(\/.*\) (0x[0-9a-f]*)$/\1/p' "$work/listed" > "$work/libraries"
# Two that are loaded only by name while running: glibc needs libgcc_s to end a
# thread, and OpenSSL its legacy provider when a configuration asks for the
# ciphers of old certificate files.
lib=$(dirname "$(realpath /lib/*-linux-gnu/libc.so.6)")
printf '%s\n' "$lib/libgcc_s.so.1" "$lib/ossl-modules/legacy.so" \
  >> "$work/libraries"
# The loader itself, at the path programs start it from.
echo /usr/bin/ld.so >> "$work/libraries"
sort -u "$work/libraries" > "$work/needed"
while read -r library; do
  # The others came with Flare's packages and stay where they are.
  case $library in
    /lib* | /usr/*) keep "$library" ;;
  esac
done < "$work/needed"

# Prisma looks for libssl in the folder named after the machine, and Bun says
# arm64 where Debian says aarch64. In a whole Debian it then asks ldconfig.
if [ -d "$out/usr/lib/aarch64-linux-gnu" ]; then
  ln -s aarch64-linux-gnu "$out/usr/lib/arm64-linux-gnu"
fi

# Bash, for the scripts that people wrote for it and for `docker exec`. The
# terminal descriptions are what its keys and its line editing depend on.
keep /usr/bin/bash
keep /etc/bash.bashrc
for terminal in /usr/share/terminfo/*/*; do
  keep "$terminal"
done

# The tools, all of them links to busybox. Those that manage a machine or
# Debian's packages are left out. setpriv is Debian's own, because busybox's
# can't change the user.
keep /usr/bin/busybox
keep /usr/bin/setpriv
busybox --list > "$work/applets"
for tool in \
  [ [[ ash awk base64 basename bc bunzip2 bzcat bzip2 cat chgrp chmod chown \
  chroot clear cmp cp cpio crc32 cut date dc dd df diff dirname dmesg \
  dnsdomainname dos2unix du echo ed egrep env expand expr factor fallocate \
  false fgrep find fold free getopt grep groups gunzip gzip head hexdump \
  hostid hostname id install ionice ip kill killall less link ln logger \
  logname ls lzcat md5sum mkdir mkfifo mknod mktemp more mount mv nc netstat \
  nl nproc nsenter nslookup od paste patch pidof ping ping6 printf ps pwd \
  readlink realpath renice reset rev rm rmdir run-parts sed seq setsid sh \
  sha1sum sha256sum sha3sum sha512sum shred shuf sleep sort stat strings stty \
  su sync sysctl tac tail tar taskset tee telnet test time timeout top touch \
  tr traceroute true truncate ts tty umount uname unexpand uniq unix2dos \
  unlink unlzma unshare unxz unzip uptime usleep uudecode uuencode vi w watch \
  wc wget which who whoami xargs xxd xz xzcat yes zcat; do
  if ! grep -Fqx -- "$tool" "$work/applets"; then
    echo "Debian's busybox has no $tool any more." >&2
    exit 1
  fi
  ln -s busybox "$out/usr/bin/$tool"
done

# nextjs:nodejs is 1001:1001, which existing upload folders belong to.
cat > "$out/etc/passwd" << 'EOF'
root:x:0:0:root:/root:/bin/sh
nobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin
nextjs:x:1001:1001::/home/nextjs:/bin/sh
EOF
cat > "$out/etc/group" << 'EOF'
root:x:0:
nogroup:x:65534:
nodejs:x:1001:
EOF
mkdir -p "$out/usr/sbin"
ln -s ../bin/busybox "$out/usr/sbin/nologin"

# Names come from /etc/hosts, which Docker writes, and then from DNS. Both are
# part of glibc itself. host.conf returns every address a host has there.
cat > "$out/etc/nsswitch.conf" << 'EOF'
passwd: files
group: files
hosts: files dns
EOF
cat > "$out/etc/hosts" << 'EOF'
127.0.0.1 localhost
::1 localhost ip6-localhost ip6-loopback
EOF
keep /etc/host.conf

# Prisma picks its engine by the distribution, and scanners need the version.
keep /etc/os-release
keep /etc/debian_version

# The certificate authorities: all of them in one file, where OpenSSL looks, and
# each in its own, which a database's address can name.
mkdir -p "$out/etc/ssl" "$out/usr/lib/ssl" "$out/usr/share"
cp -a /etc/ssl/certs "$out/etc/ssl/"
cp -a /usr/share/ca-certificates "$out/usr/share/"
keep /etc/ssl/openssl.cnf
for name in cert.pem certs openssl.cnf; do
  cp -a "/usr/lib/ssl/$name" "$out/usr/lib/ssl/"
done

# Time zones for the tools. Bun has its own and only reads TZ. The tables beside
# the zones are for people.
cp -a /usr/share/zoneinfo "$out/usr/share/"
rm "$out"/usr/share/zoneinfo/*.zi "$out"/usr/share/zoneinfo/*.tab \
  "$out"/usr/share/zoneinfo/leap*
echo /usr/share/zoneinfo/Etc/UTC >> "$work/kept"
ln -s /usr/share/zoneinfo/Etc/UTC "$out/etc/localtime"

# The licence of every package that has a file here. No package lists the
# certificates' own file, because it is put together when that one is installed.
sort -u "$work/kept" | xargs dpkg -S > "$work/owners"
{
  echo ca-certificates
  sed 's/: \/.*//' "$work/owners"
} | sort -u > "$work/packages"
mkdir -p "$out/usr/share/doc"
while read -r package; do
  doc=/usr/share/doc/${package%:*}
  # Some packages share the folder of another one.
  [ ! -L "$doc" ] || cp -a "$doc" "$out$doc"
  keep "$doc/copyright"
  grep -o '/usr/share/common-licenses/[A-Za-z0-9.-]*[A-Za-z0-9]' \
    "$doc/copyright" >> "$work/licenses" || :
done < "$work/packages"
sort -u "$work/licenses" > "$work/texts"
while read -r license; do
  keep "$license"
done < "$work/texts"

# Security scanners read here which packages, in which versions, an image has.
mkdir -p "$out/var/lib/dpkg"
xargs dpkg-query --status < "$work/packages" > "$out/var/lib/dpkg/status"

# Flare's own scripts, and its folders as nextjs owns them.
cp "$here/entrypoint.sh" "$out/entrypoint.sh"
cp "$here/bin/healthcheck" "$out/usr/local/bin/"
cp "$here/bin/apt-get" "$out/usr/bin/"
ln -s apt-get "$out/usr/bin/apt"
chmod 755 "$out/entrypoint.sh" "$out/usr/local/bin/healthcheck" \
  "$out/usr/bin/apt-get"
mkdir -p "$out/app/tmp" "$out/app/uploads"
chmod 775 "$out/app/tmp" "$out/app/uploads"
chown -R 1001:1001 "$out/app"
