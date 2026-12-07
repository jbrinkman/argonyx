/**
 * Blanks every line inside a fenced code block (backtick or tilde, closing fence at least as long
 * as the opener, per CommonMark) and the fence lines themselves, keeping line numbers stable.
 */
export function stripFences(body: string): string[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let open: { ch: string; len: number } | undefined;
  return lines.map((line) => {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open === undefined) {
      if (m) {
        const fence = m[1] as string;
        // A backtick fence's info string may not contain a backtick.
        if (fence[0] === "`" && (m[2] as string).includes("`")) return line;
        open = { ch: fence[0] as string, len: fence.length };
        return "";
      }
      return line;
    }
    const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
    if (close && (close[1] as string)[0] === open.ch && (close[1] as string).length >= open.len) {
      open = undefined;
    }
    return "";
  });
}
