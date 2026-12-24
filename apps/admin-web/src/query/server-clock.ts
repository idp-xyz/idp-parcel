// 服务端的此刻。渠道那边的时间服务端不收晚于自己一刻的，照浏览器的钟送，钟快一点就登不上。
//
// 每份答复都带着服务端写它的那一刻，只到秒：照它推出来的此刻只会早一点点，不会晚于服务端的钟。

let ahead: number | null = null;

/** 听到一份答复的 `Date` 头。相差不大的取最贴近的那一份；差得多的是哪一头的钟拨过了，照新的。 */
export function hearServerClock(date: string | null, here = Date.now()): void {
  const server = date === null ? NaN : Date.parse(date);
  if (Number.isNaN(server)) return;
  const heard = server - here;
  ahead = ahead === null || Math.abs(heard - ahead) > 5_000 ? heard : Math.max(ahead, heard);
}

/** 还没听到过答复时只有浏览器的钟可用。 */
export const serverNow = (here = Date.now()): Date => new Date(here + (ahead ?? 0));
