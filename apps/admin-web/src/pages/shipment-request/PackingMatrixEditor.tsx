import { useState } from 'react';
import { GripVertical } from 'lucide-react';
import { nonBlankGoodsLineIndexes, type GoodsLineForm } from './goods-form';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { decimalShape } from './form-shapes';
import {
  fillSameEachBox,
  leftToPack,
  packingCell,
  packingCheckOf,
  packingProblemsOf,
  sharedOut,
  withPackingCell,
  type PackingMatrix,
} from './packing-form';

// 装箱矩阵：一箱一行、一种货一列，格里填这一箱装了多少。新建运单与补充资料共用。每列底下写还剩多少没装，把「还剩」拖到哪一箱
// 就全放进哪一箱，点一下就平均分到还空着的各箱。
//
// 格的问题随填随显，不等提交：矩阵大，滚到第 27 箱才发现一格填错，比提交后对着一句话去找省事。

const cellClass = 'h-7 w-[72px] rounded border bg-idpxyz-inputBg px-1.5 text-right type-body text-idpxyz-text tabular-nums outline-none focus:border-idpxyz-accent';

function lineNameOf(line: GoodsLineForm, index: number): string {
  return line.descriptionZh.trim() || line.descriptionEn.trim() || line.sku.trim() || `第 ${index + 1} 行`;
}

export function PackingMatrixEditor({
  lines,
  what = '箱',
  boxNames,
  matrix,
  onChange,
}: {
  lines: GoodsLineForm[];
  /** 一件叫什么：送平台仓的叫箱，别的叫件。 */
  what?: string;
  /** 每箱在左列的叫法，按箱的次序；长度就是箱数。 */
  boxNames: string[];
  matrix: PackingMatrix;
  onChange: (matrix: PackingMatrix) => void;
}) {
  const used = nonBlankGoodsLineIndexes(lines);
  const boxCount = boxNames.length;
  const check = packingCheckOf(lines, matrix, boxCount);
  const problems = packingProblemsOf(lines, matrix, boxCount, check, what);
  /** 正拖着哪一行货的「还剩」，压在哪一箱上。 */
  const [held, setHeld] = useState<{ line: number; box: number | null } | null>(null);

  if (used.length === 0) return <p className="type-body text-idpxyz-breadcrumb">先填货物明细，再分到每{what}。</p>;

  return (
    <div className="space-y-2">
      <QuickFill key={what} lines={lines} what={what} used={used} boxCount={boxCount} onFill={(line, perBox, from, to) => onChange(fillSameEachBox(matrix, line, perBox, from, to))} />
      <div role="group" aria-label="装箱" className="max-h-[420px] w-fit max-w-full overflow-auto rounded border border-idpxyz-border">
        <table className="border-collapse">
          <thead className="sticky top-0 z-20 bg-idpxyz-editor">
            <tr>
              <th scope="col" className="sticky left-0 z-30 bg-idpxyz-editor px-3 py-1.5 text-left type-caption font-normal text-idpxyz-breadcrumb">
                {what}
              </th>
              {used.map((line) => (
                <th key={line} scope="col" title={lineNameOf(lines[line], line)} className="max-w-[160px] truncate px-3 py-1.5 text-right type-caption font-normal text-idpxyz-breadcrumb">
                  {line + 1}. {lineNameOf(lines[line], line)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {boxNames.map((name, box) => (
              <tr
                key={box}
                className={`border-t border-idpxyz-border ${held?.box === box ? 'bg-idpxyz-activeItem' : ''}`}
                onDragOver={(e) => {
                  if (!held) return;
                  e.preventDefault();
                  if (held.box !== box) setHeld({ ...held, box });
                }}
                onDrop={(e) => {
                  if (!held) return;
                  e.preventDefault();
                  onChange(withPackingCell(matrix, box, held.line, leftToPack(lines, matrix, boxCount, held.line, box)));
                  setHeld(null);
                }}
              >
                <th scope="row" className={`sticky left-0 z-10 whitespace-nowrap px-3 py-1 text-left type-body font-normal text-idpxyz-text ${held?.box === box ? 'bg-idpxyz-activeItem' : 'bg-idpxyz-editor'}`}>
                  {name}
                </th>
                {used.map((line) => {
                  const value = packingCell(matrix, box, line);
                  const malformed = value.trim() !== '' && !decimalShape(value.trim());
                  return (
                    <td key={line} className="px-3 py-1 text-right">
                      <input
                        className={`${cellClass} ${malformed ? 'border-[color:var(--ds-status-danger-border)]' : 'border-idpxyz-border'}`}
                        inputMode="decimal"
                        aria-label={`${name} 第 ${line + 1} 行数量`}
                        aria-invalid={malformed || undefined}
                        value={value}
                        onChange={(event) => onChange(withPackingCell(matrix, box, line, event.target.value))}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot className="sticky bottom-0 z-20 bg-idpxyz-editor">
            <tr className="border-t border-idpxyz-border">
              <th scope="row" className="sticky left-0 z-30 bg-idpxyz-editor px-3 py-1.5 text-left type-caption font-normal text-idpxyz-breadcrumb">
                还剩
              </th>
              {check.lines.map(({ line, declared, balanced }) => {
                const left = leftToPack(lines, matrix, boxCount, line);
                return (
                  <td key={line} className="whitespace-nowrap px-3 py-1.5 text-right type-body tabular-nums">
                    {!declared ? (
                      <span className="text-idpxyz-danger">没填数量</span>
                    ) : balanced ? (
                      <span className="text-idpxyz-breadcrumb">装完了</span>
                    ) : left ? (
                      <button
                        type="button"
                        draggable
                        className="inline-flex cursor-grab items-center gap-0.5 rounded border border-idpxyz-border px-1.5 text-idpxyz-text hover:border-idpxyz-accent"
                        title={`拖到哪一${what}就全放进去；点一下平均分到空着的各${what}`}
                        aria-label={`第 ${line + 1} 行还剩 ${left}，平均分到空着的各${what}`}
                        onClick={() => onChange(sharedOut(lines, matrix, boxCount, line))}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', left);
                          setHeld({ line, box: null });
                        }}
                        onDragEnd={() => setHeld(null)}
                      >
                        <GripVertical aria-hidden className="h-3 w-3 text-idpxyz-breadcrumb" />
                        {left}
                      </button>
                    ) : (
                      <span className="text-idpxyz-danger">装多了</span>
                    )}
                  </td>
                );
              })}
            </tr>
          </tfoot>
        </table>
      </div>
      {problems.length > 0 ? (
        <ul className="space-y-0.5 text-idpxyz-danger">
          {problems.map((problem) => (
            <li key={problem} className="type-body">
              {problem}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function QuickFill({ lines, what, used, boxCount, onFill }: { lines: GoodsLineForm[]; what: string; used: number[]; boxCount: number; onFill: (line: number, perBox: string, fromBox: number, toBox: number) => void }) {
  const [line, setLine] = useState<number | null>(null);
  const [perBox, setPerBox] = useState('');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('');
  // 选中的那一行被去掉后回到第一个非空行，不让下拉框显示一行、按钮按另一行。
  const chosen = line !== null && used.includes(line) ? line : used[0];
  const fromBox = Number(from);
  const toBox = to.trim() === '' ? boxCount : Number(to);
  const ready = decimalShape(perBox.trim()) && from.trim() !== '' && Number.isInteger(fromBox) && Number.isInteger(toBox) && fromBox >= 1 && toBox >= fromBox && toBox <= boxCount;
  return (
    <div className="flex flex-wrap items-center gap-1.5 type-body text-idpxyz-breadcrumb">
      每{what}装
      <select className={`${inputClass} !w-auto max-w-[220px]`} aria-label="哪一行货" value={String(chosen)} onChange={(event) => setLine(Number(event.target.value))}>
        {used.map((index) => (
          <option key={index} value={index}>
            {index + 1}. {lineNameOf(lines[index], index)}
          </option>
        ))}
      </select>
      <input className={`${inputClass} !w-[72px]`} inputMode="decimal" aria-label={`每${what}数量`} placeholder="多少" value={perBox} onChange={(event) => setPerBox(event.target.value)} />
      {lines[chosen]?.unit.trim()}，第
      <input className={`${inputClass} !w-[52px]`} inputMode="numeric" aria-label={`从第几${what}`} value={from} onChange={(event) => setFrom(event.target.value)} />到
      <input className={`${inputClass} !w-[52px]`} inputMode="numeric" aria-label={`到第几${what}`} placeholder={String(boxCount)} value={to} onChange={(event) => setTo(event.target.value)} />
      {what}
      <button type="button" disabled={!ready} className={linkClass} onClick={() => onFill(chosen, perBox.trim(), fromBox - 1, toBox - 1)}>
        填上
      </button>
    </div>
  );
}
