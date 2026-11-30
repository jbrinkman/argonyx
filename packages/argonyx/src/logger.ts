import pino, { type Logger } from "pino";

export type { Logger };

export interface LogContext {
  project_id?: string;
  run_id?: string;
  step_id?: string;
}

function createRootLogger(): Logger {
  const level = process.env.LOG_LEVEL ?? "info";
  if (process.env.NODE_ENV === "development") {
    return pino({
      level,
      transport: { target: "pino-pretty", options: { destination: 2 } },
    });
  }
  return pino({ level }, pino.destination(2));
}

export const rootLogger: Logger = createRootLogger();

export function childLogger(context: LogContext): Logger {
  return rootLogger.child(context);
}
