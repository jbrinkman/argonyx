const HEADER =
  /^(feat|fix|refactor|docs|test|perf|build|ci|chore|style|revert)(\([^()\r\n]+\))?!?: \S.*$/;
const MAX_LINE = 100;

/** A fast, pure Conventional Commit check. The project's own commit-msg hook stays the authority. */
export function validateCommitMessage(message: string): { ok: boolean; findings: string[] } {
  const findings: string[] = [];
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  const header = lines[0] ?? "";
  if (!HEADER.test(header)) {
    findings.push(
      "the header must look like `type(scope): subject` with type one of feat, fix, refactor, docs, test, perf, build, ci, chore, style, revert",
    );
  } else {
    const subject = header.slice(header.indexOf(": ") + 2);
    const first = subject.split(" ")[0] ?? "";
    const acronym =
      first.length > 1 && first[1] === first[1]?.toUpperCase() && /[A-Za-z]/.test(first[1] ?? "");
    if (/^\p{Lu}/u.test(subject) && !acronym) {
      findings.push("the subject must not start with an uppercase letter");
    }
  }
  if (header.length > MAX_LINE) findings.push(`the header is over ${MAX_LINE} characters`);
  if (header.endsWith(".")) findings.push("the header must not end with a period");
  if (lines.length > 1 && (lines[1] ?? "") !== "") {
    findings.push("the body must be separated from the header by a blank line");
  }
  lines.slice(1).forEach((line, i) => {
    if (line.length > MAX_LINE) {
      findings.push(`line ${i + 2} is over ${MAX_LINE} characters`);
    }
  });
  return { ok: findings.length === 0, findings };
}
