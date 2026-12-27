import { logs, SeverityNumber } from "@opentelemetry/api";

// Server only. Writes to stdout and sends the same record over OTLP. The SDK
// attaches the current trace and span IDs to the OTLP record.
function write(level: "INFO" | "ERROR", message: string, error?: unknown) {
  const detail =
    error instanceof Error ? (error.stack ?? error.message) : error;

  const line = JSON.stringify({ level, message, error: detail });
  if (level === "ERROR") console.error(line);
  else console.log(line);

  logs.getLogger("ddotelcaller").emit({
    severityNumber: SeverityNumber[level],
    severityText: level,
    body: message,
    attributes: detail ? { "exception.stacktrace": String(detail) } : {},
  });
}

export const logger = {
  info: (message: string) => write("INFO", message),
  error: (message: string, error?: unknown) => write("ERROR", message, error),
};
