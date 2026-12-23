/**
 * Saves every file of a download URL into a folder, with nothing but `sh`,
 * `curl` and the POSIX tools beside them.
 *
 * Four files arrive side by side. Each is written beside its place under a
 * name of its own and moved there once it is complete, so what the folder
 * holds is whole. Running the command again carries on where it stopped, and
 * nothing that is already in the folder is touched. It prints one line for
 * each file and fails unless every one is there.
 *
 * As with the command that uploads, it holds no backslash, no line break and
 * no single quote.
 */
const SAVE_SCRIPT = [
  'u=$1 d=${2:-.}; d=${d%/};',
  // `echo` may read a backslash in a name, and `printf` needs one for a line
  // break, so the break is taken from what `echo` prints.
  'e=$(echo; echo .); e=${e%.}; say() { printf %s "$*$e"; };',
  // save ID PATH: one file, and one line saying what became of it.
  'save() { t=$d/$2 n=0; g=${t%/*}/.$1.; p=$g$$.part; [ -e "$t" ] && { say "kept $2"; return; }; mkdir -p "${t%/*}/" || n=9;',
  // What an earlier run left is copied, not continued in place: that run may
  // still be going, and two of them in one file would garble it.
  'for o in "$g"*.part; do [ -s "$o" ] && [ "$o" != "$p" ] && cp "$o" "$p"; done;',
  'while [ $n -lt 5 ] && : >>"$p"; do curl -fsS --retry 4 -C - -o "$p" "$u/files/$1"; case $? in',
  '0) { [ -e "$t" ] || mv "$p" "$t"; } && rm -f "$g"*.part && say "saved $2" && return; n=9 ;;',
  // An answer that will not change, such as a file that is gone, or a disk
  // that takes no more.
  '22|23) n=9 ;; *) n=$((n+1)); sleep $n ;; esac; done;',
  '[ -s "$p" ] || rm -f "$p"; say "failed $2"; };',
  // A line that broke off is not read: it holds only part of a name.
  'curl -sS --retry 4 -H Accept:text/plain "$u" |',
  // The last line says that the list is complete.
  '{ i=0; while IFS= read -r l; do b=${l#* }; case $l in "file "*) save "${b%% *}" "${b#* }" & i=$((i+1)); [ $((i%4)) -gt 0 ] || wait ;; end) wait; say end ;; esac; done; wait; } |',
  '{ s=0 k=0 x=0 z=; while IFS= read -r l; do case $l in end) z=1; continue ;; saved*) s=$((s+1)) ;; kept*) k=$((k+1)) ;; *) x=$((x+1)) ;; esac; say "$l"; done;',
  '[ $z ] || say "failed: the list of files did not arrive whole; the URL may have expired";',
  'say "$s saved, $k already there, $x failed"; [ $z ] && [ $x = 0 ]; }',
].join(' ')

/** The command for one download URL, with the folder still to be filled in. */
export const downloadCommand = (url: string) =>
  `sh -c '${SAVE_SCRIPT}' flare "${url}" /path/to/folder`
