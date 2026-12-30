export type Messages = Readonly<Record<string, string>>;

// Keep whitespace at sentence boundaries and interpolate once, so a username
// containing a placeholder, a dollar sign or another UI message stays literal.
export function formatMessage(messages: Messages, source: string, args: readonly unknown[]): string {
  if (!source) return source;
  const trimmed = source.trim();
  const key = trimmed.replace(/\s+/g,' ');
  let message = source;
  if (Object.hasOwn(messages,key)) {
    const start = source.indexOf(trimmed);
    message = source.slice(0,start) + messages[key] + source.slice(start+trimmed.length);
  }
  return args.length ? message.replace(/\{(\d+)\}/g,(match,n)=>Number(n)<args.length?String(args[Number(n)]):match) : message;
}
