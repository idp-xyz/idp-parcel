import { statusToneBanner } from '../../components/status-tone';
import type { AnswerView } from './registration-forms';

/** 登记动作答复的一块横幅：头一句说结果，下面逐行列冲突、续办引用或被拒的原话。 */
export function AnswerBanner({ view }: { view: AnswerView }) {
  return (
    <div className={`space-y-1 rounded border px-3 py-2 type-body leading-5 ${statusToneBanner[view.tone]}`} role="status">
      <p className="font-semibold">{view.headline}</p>
      {view.lines.map((line) => (
        <p key={line} className="font-mono type-caption break-words">
          {line}
        </p>
      ))}
    </div>
  );
}
