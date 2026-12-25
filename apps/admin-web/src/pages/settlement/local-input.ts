// datetime-local 输入框的值与 RFC 3339 时刻的互换。

/** datetime-local 输入框的值（本地时间，到分）→ RFC 3339（UTC，到秒）。读不出来答 null。 */
export function localInputToInstant(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  return at.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** 把一个时刻写成 datetime-local 输入框要的本地时间（到分）。 */
export function instantToLocalInput(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}
