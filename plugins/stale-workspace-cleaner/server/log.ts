const PREFIX = "[stale-workspace-cleaner]";

type Fields = Record<string, unknown>;

function format(event: string, fields: Fields | undefined): string {
  return fields ? `${PREFIX} ${event} ${JSON.stringify(fields)}` : `${PREFIX} ${event}`;
}

export function logInfo(event: string, fields?: Fields): void {
  console.log(format(event, fields));
}

export function logError(event: string, fields?: Fields): void {
  console.error(format(event, fields));
}

export function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
