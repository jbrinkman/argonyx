export const REDACTED = "[REDACTED]";

/** Registered values shorter than this are ignored: masking them would mangle ordinary text. */
export const MIN_SECRET_LENGTH = 4;

const KEY = "(?:api[_-]?key|token(?!s\\b)|secret|password)";

const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REDACTED],
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, REDACTED],
  [/(\bAuthorization\s*:\s*)[^\r\n'"]+/gi, `$1${REDACTED}`],
  // JSON style: "Authorization": "value"
  [/("Authorization"\s*:\s*")((?:[^"\\]|\\.)*)(")/gi, `$1${REDACTED}$3`],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED}`],
  // JSON style: "some_token": "value"
  [
    new RegExp(
      `("[^"\\\\\\n]{0,64}${KEY}[^"\\\\\\n]{0,64}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)*)(")`,
      "gi",
    ),
    `$1${REDACTED}$3`,
  ],
  // key=value, optionally quoted
  [
    new RegExp(
      `(\\b[\\w.-]{0,64}${KEY}[\\w.-]{0,64}\\s*=\\s*)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"',;&]+)`,
      "gi",
    ),
    `$1${REDACTED}`,
  ],
  // key: value (YAML, headers such as x-api-key), optionally quoted
  [
    new RegExp(
      `(\\b[\\w.-]{0,64}${KEY}[\\w.-]{0,64}[ \\t]*:[ \\t]*)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s"',;]+)`,
      "gi",
    ),
    `$1${REDACTED}`,
  ],
];

export interface Redactor {
  redact(text: string): string;
  addSecretValue(value: string): void;
  /** Forgets every registered secret value. */
  clear(): void;
}

export function createRedactor(): Redactor {
  const secrets = new Set<string>();
  return {
    addSecretValue(value) {
      if (value.length >= MIN_SECRET_LENGTH) secrets.add(value);
    },
    clear() {
      secrets.clear();
    },
    redact(text) {
      let out = text;
      // Longest first so a secret that contains another registered secret is masked whole.
      for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
        out = out.split(secret).join(REDACTED);
      }
      for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
      return out;
    },
  };
}

const shared = createRedactor();

/** Masks credentials in free text. Applied by the repository to every write that can hold text. */
export const redact = (text: string): string => shared.redact(text);

/** Registers an exact secret value (for example from the environment) to mask wherever it appears. */
export const addSecretValue = (value: string): void => shared.addSecretValue(value);

/** Forgets every value registered with `addSecretValue`. For tests, so one test's secrets don't leak into the next. */
export const resetSharedRedactor = (): void => shared.clear();

/** Redacts every string inside a JSON-like value. Used for export output. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redact(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v);
    return out as T;
  }
  return value;
}
