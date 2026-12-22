import pino, { type Logger } from "pino";

export type { Logger };

export interface LogContext {
  project_id?: string;
  run_id?: string;
  step_id?: string;
}

export interface RootLoggerOptions {
  /** The pino level name, for example `info` or `silent`. */
  level: string;
  /** Human-readable output (pino-pretty) instead of JSON lines. */
  pretty: boolean;
  /** The file descriptor logs go to (2 for stderr). */
  destination: number;
}

/**
 * Builds the process logger from explicit settings. Nothing here reads the environment: the
 * client that owns the process decides the level and format and passes them in.
 */
export function createRootLogger(options: RootLoggerOptions): Logger {
  if (options.pretty) {
    return pino({
      level: options.level,
      transport: { target: "pino-pretty", options: { destination: options.destination } },
    });
  }
  return pino({ level: options.level }, pino.destination(options.destination));
}
