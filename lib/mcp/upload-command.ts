import { WHOLE_FILE_MAX_BYTES } from '@/lib/uploads/part-size'

/**
 * Sends any number of files and folders of any size to an upload URL, with
 * nothing but `sh`, `curl` and the POSIX tools beside them.
 *
 * A small file goes in one request. A larger one goes in parts, four side by
 * side, each small enough for the proxies the web app works behind, and only
 * the parts Flare is missing. So running the command again carries on where
 * it stopped, and answers what is stored already without sending it again. A
 * file is known by its path and a checksum of its contents: one that changed
 * in between is another file. It prints one line for each file and fails
 * unless every one arrived.
 *
 * An agent copies this out of a JSON answer, so it holds no backslash and no
 * line break, which JSON would escape, and no single quote, which would end
 * the quotes around it.
 */
const SEND_SCRIPT = [
  'u=$1; shift;',
  // `echo` may read a backslash in a name, and `printf` needs one for a line
  // break, so the break is taken from what `echo` prints.
  'e=$(echo; echo .); e=${e%.}; say() { printf %s "$*$e"; };',
  // send FILE NAME: one file, and one line saying what became of it.
  'send() { f=$1 n=$2 t=0 l= r="failed (this file cannot be read)"; k=$(cksum <"$f") && r= s=$((${k#* }));',
  'set -- -sS --retry 4 -H Expect: -H Accept:text/plain --form-string "path=$n" --form-string "size=$s" --form-string "key=$k";',
  // Read from standard input, a file has no name for curl to tell its type by.
  // Saying so lets Flare go by the bytes and by the name in `path`.
  `[ "$r" ] || [ $s -gt ${WHOLE_FILE_MAX_BYTES} ] || r=$(curl "$@" -F "file=@-;filename=file;type=application/octet-stream" "$u" <"$f" | tail -n 1);`,
  // Without an answer yet: ask which parts to send, send them, ask again. If
  // nothing arrived in between, say that smaller ones may be needed.
  'until case $r in uploaded*|failed*) ;; *) [ $t -gt 4 ] && r="failed (it did not get through: try the same command again)" ;; esac; do',
  'r=$(curl "$@" "$u/parts" | tail -n 1);',
  'if [ "$r" = "$l" ]; then t=$((t+1)); set -- "$@" --form-string small=1; else t=0; fi;',
  'l=$r p=${r#* } b=${r#* * } i=0; case $r in uploaded*|failed*) ;;',
  'parts*) say "$n: ${p%% *}%" >&2; for q in ${b#* }; do',
  'dd if="$f" bs="${b%% *}" skip=$((${q#*/}-1)) count=1 2>/dev/null |',
  'curl -fsS --retry 4 -H Expect: -H Content-Type:application/octet-stream -X PUT --data-binary @- "$u/parts/$q" &',
  'i=$((i+1)); [ $((i%4)) -gt 0 ] || wait; done; wait ;; *) sleep 5 ;; esac; done; say "$r $n"; };',
  // Every file under every path, named from the path's own folder.
  'for p do d=$(cd "$(dirname -- "$p")" && pwd) && find -H "$d/./$(basename -- "$p")" -type f || say "$p"; done |',
  '{ i=0; while IFS= read -r f; do send "$f" "${f#*/./}" & i=$((i+1)); [ $((i%4)) -gt 0 ] || wait; done; wait; } |',
  '{ n=0 x=0; while IFS= read -r l; do say "$l"; case $l in uploaded*) n=$((n+1)) ;; *) x=$((x+1)) ;; esac; done;',
  'say "$n uploaded, $x failed"; [ $n -gt 0 ] && [ $x = 0 ]; }',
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
