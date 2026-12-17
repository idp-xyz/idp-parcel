import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { currentDisplayTimeZone } from '../../pages/moment';
import { instantFromWallTime, instantNowText, instantWallTime } from './instant-input';

// 时刻一格：日期时间选择器加一枚「此刻」。人按页面显示的时区选，交给表单的仍是带时区的写法——原先这一格是一行文本，
// 要人照「2026-11-24T08:00:00Z」的样子手写，那是把报文格式推给了填表的人。运营决定签与仓配动作两份表单共用这一件。
//
// 填截止时间的那些格给 future：截止必须晚于现在，「此刻」按下去只会换来一句被拦。

export function InstantInput({
  id,
  value,
  onChange,
  future = false,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  future?: boolean;
}) {
  const timeZone = currentDisplayTimeZone();
  // 用键盘改年份时，浏览器逐位交回「0002 年」这样的半截值，换不成时刻。这时表单那一格记为空（未填全，提交会被拦），框里
  // 仍留着人正在敲的那一截——不留的话受控输入会被清空，年份永远敲不完。
  const [typing, setTyping] = useState<string | null>(null);
  return (
    <div className="flex gap-1.5">
      <Input
        id={id}
        type="datetime-local"
        step={1}
        className="min-w-0 flex-1"
        value={value === '' && typing !== null ? typing : instantWallTime(value, timeZone)}
        onChange={(event) => {
          const next = instantFromWallTime(event.target.value, timeZone);
          setTyping(next === '' && event.target.value !== '' ? event.target.value : null);
          onChange(next);
        }}
      />
      {future ? null : (
        <Button
          type="button"
          variant="outline"
          className="shrink-0 whitespace-nowrap"
          onClick={() => {
            setTyping(null);
            onChange(instantNowText());
          }}
        >
          此刻
        </Button>
      )}
    </div>
  );
}
