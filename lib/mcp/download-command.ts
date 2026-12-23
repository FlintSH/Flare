/**
 * Saves every file of a download URL into a folder, with nothing but `sh`,
 * `curl` and the POSIX tools beside them.
 *
 * The list of files is read whole first, then four files arrive side by side.
 * Each is written in a hidden folder and moved into place once it is
 * complete, so what the folder holds is whole. Running the command again
 * carries on where it stopped. It prints one line for each file and fails
 * unless every one is there, also when one of its shells dies before it can
 * say so.
 *
 * A file gets the time it was uploaded, and is known again by that and its
 * size. Whatever else has its name is left alone, and the file is saved beside
 * it with its ID in front: names can shift when a file is deleted in Flare, so
 * a name alone does not say which file this is.
 *
 * As with the command that uploads, it holds no backslash, no line break and
 * no single quote.
 */
const SAVE_SCRIPT = [
  'u=$1; d=${2:-.}; case $d in /*) ;; *) d=./$d ;; esac; d=${d%/};',
  // Two dots side by side never appear in a name Flare lists, so this folder
  // cannot be one of them. What a run writes there ends in the name of its
  // computer, or of its container, and in its number.
  'w=$d/.flare..part; h=$(uname -n); r=$h.$$; l=$w/0.$r; j=0;',
  // `echo` may read a backslash in a name, and `printf` needs one for a line
  // break, so the break is taken from what `echo` prints.
  'e=$(echo; echo .); e=${e%.}; say() { printf %s "$*$e"; };',
  // What runs in the background ignores Ctrl-C, so it is passed on.
  '[ -t 2 ] && trap "kill 0" INT;',
  // Asked of `find`, because `wc` may read the whole file to count it.
  'full() { [ "$(find -H "$1" -type f -size "${s}c" 2>/dev/null)" ]; };',
  'size() { set -- $(ls -ln "$c" 2>/dev/null); echo ${5:-0}; };',
  // Whether the run that left a file there has ended. Of one on another
  // computer only two quiet days say so.
  'old() { [ "$(find "$1" -mtime +1 2>/dev/null)" ]; };',
  'over() { case $1 in *".$h.${1##*.}") ! kill -0 "${1##*.}" 2>/dev/null ;; *) old "$1" ;; esac; };',
  'clear() { for o; do over "$o" && rm -f "$o"; done; };',
  // Whether the file is in its place. Something else there, a link that leads
  // nowhere included, turns that place into the one beside it.
  'there() { [ -e "$t" ] || [ -L "$t" ] || return; full "$t" && TZ=UTC0 touch -t "$m" "$c" && [ ! "$t" -nt "$c" ] && [ ! "$t" -ot "$c" ] ||',
  '{ b=${p##*/}; p=${p%"$b"}"$i $b"; t=$d/$p; [ -e "$t" ]; }; };',
  // The file the loop below read: its ID, size, time and path in i, s, m, p.
  'save() { t=$d/$p; c=$w/$i.$r; n=0 g=0;',
  // Nothing in the list leads out of the folder or into the hidden one.
  'case $i$s$m in *[!A-Za-z0-9._-]*) p= ;; esac; case /$p/ in *..*|*/./*|*//*) say "failed $p"; return ;; esac;',
  'if there; then rm -f "$c"; clear "$w/$i".*; say "kept $p"; return; fi;',
  // What an ended run left is carried on with, and what a running one has so
  // far is copied: two of them in one file would garble it. It may be gone by
  // then, which is nothing to complain about.
  'if mkdir -p "${t%/*}" && true >>"$c"; then o=$w/$(cd "$w" && ls -S -- "$i".* 2>/dev/null | head -n 1); [ "$o" = "$c" ] || if over "$o"; then mv "$o" "$c"; else cp "$o" "$c"; fi 2>/dev/null;',
  '[ -z "$(find "$c" -size "+${s}c")" ] || rm -f "$c"; else n=5; fi;',
  // On its own second try curl throws away what came with the first. After a
  // silence of five minutes the time for one is over, so what came is kept.
  'until full "$c" || [ $n -gt 4 ]; do n=$((n+1)); curl -fsS --retry 4 --retry-max-time 99 -y 300 -C - -o "$c" "$u/files/$i"; case $? in',
  // A whole answer that is not the file, such as the page of a proxy.
  '0) full "$c" || { rm -f "$c"; sleep $n; } ;;',
  // An answer that will not change, such as a file that is gone, or a disk
  // that takes no more; and a proxy that sends no file from its middle.
  '22|23) n=5 ;; 33) rm -f "$c" ;;',
  // Cut off. More of the file than ever before counts as progress.
  '*) a=$(size); if [ $a -gt $g ]; then n=0 g=$a; fi; sleep $((n+1)) ;; esac; done;',
  // Another run may have put it there, or something else of its name. A link
  // never replaces what is there, but not every disk has them.
  'if TZ=UTC0 touch -t "$m" "$c" && full "$c" && { there || ln "$c" "$t" 2>/dev/null || there || mv "$c" "$t"; }; then',
  'rm -f "$c"; clear "$w/$i".*; say "saved $p"; else [ -s "$c" ] || rm -f "$c"; say "failed $p"; fi; };',
  'mkdir -p "$w" || { say "failed: this folder cannot be written to"; exit 1; };',
  // The last line says that the list is complete. Until this run ends, its list
  // keeps another one from clearing the hidden folder away.
  'until mkdir -p "$w" && curl -fsS --retry 4 -y 300 -H Accept:text/plain -o "$l" "$u" && [ "$(tail -n 1 "$l")" = end ]; do j=$((j+1)); [ $j -gt 2 ] || { sleep $j; continue; };',
  'rm -f "$l"; rmdir "$w" 2>/dev/null; say "failed: the list of files did not arrive whole; the URL may have expired"; exit 1; done;',
  'exec <"$l" || exit 1; { j=0; while IFS=/ read -r k i s m p; do [ "$k" = file ] || continue; save & j=$((j+1)); [ $((j%4)) -gt 0 ] || wait; done; wait; } |',
  // Whatever is neither saved nor kept has failed, whether or not a line says so.
  '{ s=0 k=0; while IFS= read -r o; do say "$o"; case $o in saved*) s=$((s+1)) ;; kept*) k=$((k+1)) ;; esac; done;',
  't=$(grep -c "^file/" "$l"); say "$s saved, $k already there, $((t-s-k)) failed"; [ "$t" = $((s+k)) ]; }; j=$?;',
  // Nothing else would clear the start of a file that is no longer listed. Age
  // alone does not tell: a whole file has the time of its upload just before
  // the run that brought it moves it into place.
  'rm -f "$l"; clear "$w"/0.*; for q in "$w"/*; do old "$q" && clear "$q"; done; rmdir "$w" 2>/dev/null; exit $j',
].join(' ')

/** The command for one download URL, with the folder still to be filled in. */
export const downloadCommand = (url: string) =>
  `sh -c '${SAVE_SCRIPT}' flare "${url}" /path/to/folder`

/**
 * One file as the command reads it: its ID, its size in bytes, when it was
 * uploaded, as `touch` takes it, and where it goes. Slashes keep the four
 * apart, so a path keeps the spaces it starts or ends with.
 */
export function listLine(file: {
  id: string
  bytes: number
  uploadedAt: Date
  path: string
}): string {
  const digits = file.uploadedAt.toISOString().replace(/\D/g, '')
  const time = `${digits.slice(0, 12)}.${digits.slice(12, 14)}`
  return `file/${file.id}/${file.bytes}/${time}/${file.path}\n`
}
