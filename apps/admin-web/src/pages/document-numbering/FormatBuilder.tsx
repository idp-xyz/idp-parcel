import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { checkAlgorithmWords, contextTokenWord } from '../../vocabulary/document-numbering';
import type { CheckAlgorithm, ContextTokenRecord } from './api';
import {
  cleanFixedText,
  dateTokenOptions,
  formatPartsOf,
  hasCheck,
  hasContext,
  hasSequence,
  MAX_SEQUENCE_DIGITS,
  MIN_SEQUENCE_DIGITS,
  partKindLabel,
  sequenceDigitsOf,
  templateOfParts,
  withPartAdded,
  withPartChanged,
  withPartMoved,
  withPartRemoved,
  type ContextPartToken,
  type DateToken,
  type FormatPart,
} from './format-builder';

// 逐段搭格式：一行一段，从上到下就是号里从左到右。人不用认花括号写法——那是内部写法，只在「直接写格式」里露出。
//
// 校验位用哪种算法不在格式里，记在规则版本上；它在这里与校验位那一段摆在同一行，由表单另存。
//
// 各段记在本件自己的状态里，而不是每次从模板重拆：人把一段固定文字清空准备重填时，那一段在模板里已经不占位置，
// 重拆就会让这一行从眼前消失。外面的模板被别处改了（直接写格式、换回默认）才重拆。

const controlClass =
  'rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1 type-body text-idpxyz-text focus:border-idpxyz-accent focus:outline-none';

/** 可选的校验位算法；不带校验位靠去掉那一段表达，不在这里选。 */
const checkAlgorithmChoices: readonly CheckAlgorithm[] = ['MOD10', 'LUHN', 'MOD11'];

interface PartControlProps {
  part: FormatPart;
  onChange: (next: FormatPart) => void;
  documentType: string;
  checkAlgorithm: CheckAlgorithm;
  onCheckAlgorithmChange: (next: CheckAlgorithm) => void;
}

function PartControl({ part, onChange, documentType, checkAlgorithm, onCheckAlgorithmChange }: PartControlProps) {
  if (part.kind === 'context') {
    const word = contextTokenWord(documentType, part.token);
    return (
      <span className="type-body leading-5 text-idpxyz-text">
        {word}代码
        <span className="ml-1.5 text-idpxyz-breadcrumb">
          开立时换成这张单据的{word}的代码，流水也按{word}分开数
        </span>
      </span>
    );
  }
  if (part.kind === 'check') {
    return (
      <span className="flex flex-wrap items-center gap-1.5 type-body">
        <select
          className={controlClass}
          value={checkAlgorithm === 'NONE' ? 'MOD10' : checkAlgorithm}
          aria-label="校验位算法"
          onChange={(event) => onCheckAlgorithmChange(event.target.value as CheckAlgorithm)}
        >
          {checkAlgorithmChoices.map((choice) => (
            <option key={choice} value={choice}>
              {checkAlgorithmWords[choice]}
            </option>
          ))}
        </select>
        <span className="text-idpxyz-breadcrumb">按号里的数字算出的一位</span>
      </span>
    );
  }
  if (part.kind === 'text') {
    return (
      <input
        className={`${controlClass} w-full font-mono`}
        value={part.text}
        spellCheck={false}
        autoComplete="off"
        placeholder="原样出现在号里，如 IDP 或 -"
        aria-label="固定文字"
        onChange={(event) => onChange({ kind: 'text', text: cleanFixedText(event.target.value) })}
      />
    );
  }
  if (part.kind === 'date') {
    return (
      <select
        className={`${controlClass} w-full`}
        value={part.token}
        aria-label="日期部件"
        onChange={(event) => onChange({ kind: 'date', token: event.target.value as DateToken })}
      >
        {dateTokenOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }
  if (part.kind === 'sequence') {
    return (
      <span className="flex flex-wrap items-center gap-1.5 type-body">
        <select
          className={controlClass}
          value={part.scrambled ? 'scrambled' : 'plain'}
          aria-label="流水的出法"
          onChange={(event) => onChange({ ...part, scrambled: event.target.value === 'scrambled' })}
        >
          <option value="plain">按顺序（1、2、3…）</option>
          <option value="scrambled">打乱（看不出先后与单量）</option>
        </select>
        <input
          className={`${controlClass} w-14`}
          type="number"
          min={MIN_SEQUENCE_DIGITS}
          max={MAX_SEQUENCE_DIGITS}
          value={part.digits ?? ''}
          aria-label="流水位数"
          onChange={(event) => onChange({ ...part, digits: sequenceDigitsOf(event.target.value) })}
        />
        <span className="whitespace-nowrap text-idpxyz-breadcrumb">{part.digits === null ? '位（空着即不补零）' : '位，不足补零'}</span>
      </span>
    );
  }
  return (
    <span className="font-mono type-body text-idpxyz-text" title="这一段不是在这里搭出来的，原样保留；要改它请用「直接写格式」">
      {part.raw}
    </span>
  );
}

export function FormatBuilder({
  template,
  onChange,
  documentType,
  contextTokens,
  checkAlgorithm,
  onCheckAlgorithmChange,
}: {
  template: string;
  onChange: (template: string) => void;
  documentType: string;
  /** 这类单据能用的随开立方取值的部件（读口答的）。 */
  contextTokens: readonly ContextTokenRecord[];
  checkAlgorithm: CheckAlgorithm;
  onCheckAlgorithmChange: (next: CheckAlgorithm) => void;
}) {
  const [parts, setParts] = useState<FormatPart[]>(() => formatPartsOf(template));
  // 本件自己交出去的那一份模板。外面的模板与它不同，就是别处改了。
  const emitted = useRef(template);
  useEffect(() => {
    if (template === emitted.current) return;
    emitted.current = template;
    setParts(formatPartsOf(template));
  }, [template]);

  const apply = (next: FormatPart[]) => {
    setParts(next);
    const text = templateOfParts(next);
    emitted.current = text;
    onChange(text);
  };
  const add = (part: FormatPart) => apply(withPartAdded(parts, part));

  const addButton = (label: string, part: FormatPart) => (
    <Button key={label} type="button" size="sm" variant="outline" className="h-6 gap-1 px-2 type-body" onClick={() => add(part)}>
      <Plus className="h-3 w-3" aria-hidden="true" />
      {label}
    </Button>
  );

  return (
    <div className="space-y-2">
      {parts.length === 0 ? (
        <p className="type-body text-idpxyz-breadcrumb">还没有任何一段。从下面加：通常是一段前缀、年月日，再加流水号。</p>
      ) : (
        <ol className="divide-y divide-idpxyz-border rounded border border-idpxyz-border" aria-label="格式的各段，从上到下即号里从左到右">
          {parts.map((part, index) => (
            <li key={index} className="flex items-center gap-2 px-2 py-1.5 type-body">
              <span className="w-16 shrink-0 type-body text-idpxyz-breadcrumb">{partKindLabel(part)}</span>
              <span className="min-w-0 flex-1">
                <PartControl
                  part={part}
                  onChange={(next) => apply(withPartChanged(parts, index, next))}
                  documentType={documentType}
                  checkAlgorithm={checkAlgorithm}
                  onCheckAlgorithmChange={onCheckAlgorithmChange}
                />
              </span>
              <span className="flex shrink-0 items-center">
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6 text-idpxyz-breadcrumb"
                  disabled={index === 0}
                  onClick={() => apply(withPartMoved(parts, index, -1))}
                  aria-label="往前挪"
                  title="往前挪"
                >
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6 text-idpxyz-breadcrumb"
                  disabled={index === parts.length - 1}
                  onClick={() => apply(withPartMoved(parts, index, 1))}
                  aria-label="往后挪"
                  title="往后挪"
                >
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-6 w-6 text-idpxyz-breadcrumb"
                  onClick={() => apply(withPartRemoved(parts, index))}
                  aria-label="去掉这一段"
                  title="去掉这一段"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-1.5 type-body">
        <span className="text-idpxyz-breadcrumb">加一段：</span>
        {addButton('固定文字', { kind: 'text', text: '' })}
        {addButton('年', { kind: 'date', token: 'yyyy' })}
        {addButton('月', { kind: 'date', token: 'mm' })}
        {addButton('日', { kind: 'date', token: 'dd' })}
        {addButton('季度', { kind: 'date', token: 'q' })}
        {/* 开立方的代码每种只带一次；这类单据的开立方给不出的不摆。 */}
        {contextTokens
          .filter((entry) => entry.token === 'le' || entry.token === 'site' || entry.token === 'owner')
          .filter((entry) => !hasContext(parts, entry.token as ContextPartToken))
          .map((entry) => addButton(`${contextTokenWord(documentType, entry.token)}代码`, { kind: 'context', token: entry.token as ContextPartToken }))}
        {/* 一个号只要一段流水：已经有了就不再摆这个钮，要换出法在那一段上换。 */}
        {hasSequence(parts) ? null : addButton('流水号', { kind: 'sequence', scrambled: false, digits: 5 })}
        {hasCheck(parts) ? null : addButton('校验位', { kind: 'check' })}
      </div>
    </div>
  );
}
