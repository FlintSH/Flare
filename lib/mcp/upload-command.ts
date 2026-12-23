import { WHOLE_FILE_MAX_BYTES } from '@/lib/uploads/part-size'

/**
 * Sends any number of files and folders of any size to an upload URL, with
 * nothing but `sh`, `curl` and the POSIX tools beside them.
 *
 * A small file goes in one request. A larger one goes in parts, four side by
 * side, each small enough for the proxies the web app works behind, and only
 * the parts Flare is missing, so running the command again carries on where
 * it stopped. A file is known by its path and a checksum of its contents: one
 * that changed in between is another file. It prints one line for each file
 * and fails unless every one arrived, also when one of its shells dies before
 * it can say so.
 *
 * What it sends lies in the folders it was given. A link in one of them is
 * skipped, and so is a name with a line break in it, which would read as the
 * path of another file; both say so.
 *
 * An agent copies this out of a JSON answer, so it holds no backslash and no
 * line break, which JSON would escape, and no single quote, which would end
 * the quotes around it.
 */
const SEND_SCRIPT = [
  // What an answer names is never expanded into file names.
  'u=$1; shift; set -f;',
  // `echo` may read a backslash in a name, and `printf` needs one for a line
  // break, so the break is taken from what `echo` prints.
  'e=$(echo; echo .); e=${e%.}; say() { printf %s "$*$e"; };',
  // What runs in the background ignores Ctrl-C, so it is passed on.
  '[ -t 2 ] && trap "kill 0" INT;',
  // Flare answers in one line. A proxy may answer something else around it.
  'ask() { curl "$@" | grep -E "^(uploaded|failed|parts) " | tail -n 1; };',
  // send FILE NAME: one file, and one line saying what became of it.
  'send() { f=$1 n=$2 t=0 h=-1 r="failed (this file cannot be read)"; k=$(cksum <"$f") && r= s=$((${k#* }));',
  // A silent server is given up on, but not while it puts a large file together.
  'set -- -sS --retry 4 -y $((600+s/9999999)) -H Expect: -H Accept:text/plain --form-string "path=$n" --form-string "size=$s" --form-string "key=$k";',
  // Read from standard input, a file has no name for curl to tell its type by.
  // Saying so lets Flare go by the bytes and by the name in `path`.
  `[ "$r" ] || [ $s -gt ${WHOLE_FILE_MAX_BYTES} ] || r=$(ask "$@" -F "file=@-;filename=file;type=application/octet-stream" "$u" <"$f");`,
  // Without an answer yet: ask which parts to send, send them, ask again. Only
  // more of the file than ever before counts as progress, so this ends.
  'until case $r in uploaded*|failed*) ;; *) [ $t -gt 4 ] && r="failed (it did not get through: try the same command again)" ;; esac; do',
  't=$((t+1)); r=$(ask "$@" "$u/parts"); case $r in uploaded*|failed*) ;; parts*) b=${r#* }; a=${b%% *}; b=${b#* }; z=${b%% *};',
  // What bash computes it also runs, so only digits get there.
  'case $a$z in *[!0-9]*) a=0 z=0 ;; esac; if [ $a -gt $h ]; then t=0 h=$a; fi;',
  // Nothing arrived since the last time: smaller parts may be needed.
  'if [ $t = 1 ]; then set -- "$@" --form-string small=1; fi;',
  'say "$n: $((a*100/s))%" >&2; i=0; for q in ${b#* }; do case ${q##*/} in *[!0-9]*) continue ;; esac;',
  'dd if="$f" bs=$z skip=$((${q##*/}-1)) count=1 2>/dev/null |',
  'curl -fsS --retry 4 -y 300 -H Expect: -H Content-Type:application/octet-stream -X PUT --data-binary @- "$u/parts/$q" >/dev/null &',
  'i=$((i+1)); [ $((i%4)) -gt 0 ] || wait; done; wait ;; *) sleep 5 ;; esac; done; say "$r $n"; };',
  // Everything to send, named from the folder each path is in. A line that
  // starts with a mark in place of a slash says something else: the path that
  // follows, a name with a line break in it, something that cannot be read,
  // and the end. Names are matched as bytes, whatever they are written in.
  '{ for p do case $PWD$p in *"$e"*) say @; say "?" ;; *) say "@$p"; { [ -f "$p" ] || [ -d "$p" ]; } && d=$(CDPATH= cd -- "$(dirname -- "$p")/" && pwd) &&',
  'LC_ALL=C find -H "$d/./$(basename -- "$p")" -name "*$e*" -prune -exec echo "?" ";" -o ! -type d -print || say "!" ;; esac; done; say =; } |',
  // One line about each, and last how many there are.
  '{ i=0 j=0; while IFS= read -r f; do case $f in @*) o=${f#@}; continue ;; =) wait; say "=$j"; break ;; esac; j=$((j+1)); n=${f#*/./};',
  'case $f in "?") say "failed (a line break in a name) $o"; continue ;; "!") say "failed (this file cannot be read) $o"; continue ;; esac;',
  'case $n in */*) if [ -L "$f" ]; then say "skipped (a link) $n"; continue; elif [ -e "$f" ] && [ ! -f "$f" ]; then say "skipped (not a file) $n"; continue; fi ;; esac;',
  'send "$f" "$n" & i=$((i+1)); [ $((i%4)) -gt 0 ] || wait; done; } |',
  '{ n=0 k=0 x=0 t=; while IFS= read -r l; do case $l in =*) t=${l#=}; continue ;; uploaded*) n=$((n+1)) ;; skipped*) k=$((k+1)) ;; *) x=$((x+1)) ;; esac; say "$l"; done;',
  '[ "$t" = $((n+k+x)) ] || { x=$((x+1)); say "failed (not every file was reached: try the same command again)"; };',
  'say "$n uploaded, $k skipped, $x failed"; [ $n -gt 0 ] && [ $x = 0 ]; }',
].join(' ')

/** The command for one upload URL, with the paths still to be filled in. */
export const uploadCommand = (url: string) =>
  `sh -c '${SEND_SCRIPT}' flare "${url}" /path/to/file`

/** Whether a sender reads lines of text, as the command does, rather than JSON. */
export const wantsLine = (request: Request) =>
  request.headers.get('accept')?.trim().toLowerCase() === 'text/plain'

/**
 * One line of text as an answer. It starts on a line of its own: `curl`
 * prints what every try was answered, and an answer from a proxy need not
 * end its last line. Nothing in the text can start another.
 */
export function lineAnswer(
  text: string,
  status = 200,
  headers?: HeadersInit
): Response {
  const line = text.replace(/[\u0000-\u001f\u007f]+/g, ' ')
  const response = new Response(`\n${line}\n`, { status, headers })
  response.headers.set('Content-Type', 'text/plain; charset=utf-8')
  return response
}
