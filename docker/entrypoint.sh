#!/bin/sh
# Prepares the folders Flare writes to as root, then turns into the command
# running as nextjs (1001:1001). The command is PID 1 that way and gets docker
# stop's signal itself, so Flare finishes its open requests.

if [ "$(id -u)" != 0 ]; then
  # Started as another user, with `user:` in Compose or `runAsUser` in
  # Kubernetes, who can neither give files away nor become nextjs.
  for dir in /app/uploads /app/tmp; do
    # Tried out, because in a read-only container the permissions still allow it.
    probe=$(mktemp -d "$dir/.probe.XXXXXX" 2> /dev/null) && rmdir "$probe" ||
      echo "User $(id -u) can't write to $dir. Mount a folder there that belongs to this user, or leave out the setting for the user: the container then prepares the folder and runs Flare as user 1001." >&2
  done
  exec "$@"
fi

for dir in /app/uploads /app/tmp; do
  mkdir -p "$dir"
  [ "$(stat -c %u:%g "$dir")" = 1001:1001 ] || chown -R 1001:1001 "$dir"
  # In letters, because busybox's `chmod 775` takes a shared folder's setgid bit.
  case $(stat -c %a "$dir") in *775) ;; *) chmod ug+rwx,o+rx-w "$dir" ;; esac
done

export HOME=/home/nextjs USER=nextjs LOGNAME=nextjs SHELL=/bin/sh
exec setpriv --reuid=1001 --regid=1001 --groups=1001 -- "$@"
