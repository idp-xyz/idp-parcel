import { memo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { readTextFile } from '../pricing/file-text';
import { linkClass } from '../party/party-workspace-parts';
import { decimalShape } from './form-shapes';
import { isBlock, pasteOnto, type Measure, type PasteColumn, type Units } from './grid-paste';

// 一行一样东西的录入表：包裹与货物明细共用。照电子表格的手感来——回车往下、末行回车加一行、Ctrl+D 照上一行，箱单或发票
// 整块粘进来、把 CSV 拖进来都行。几百箱的货件每按一键只重画那一行。

export interface GridColumn<Key extends string> extends PasteColumn<Key> {
  label: string;
  width: number;
  must?: boolean;
  mono?: boolean;
  /** 边打边提示的候选。 */
  list?: string;
}

const cellClass = 'block h-8 w-full bg-idpxyz-inputBg px-2 type-body text-idpxyz-text outline-none placeholder:text-idpxyz-breadcrumb focus:shadow-[inset_0_0_0_1px_var(--idpxyz-accent)]';
const wrongCell = 'shadow-[inset_0_0_0_1px_var(--ds-status-danger-border)]';

interface RowProps<Key extends string> {
  at: number;
  what: string;
  row: Record<Key, string>;
  columns: readonly GridColumn<Key>[];
  /** 这一行各格的错，拼成一串好比较；没有就是空串。 */
  wrong: string;
  only: boolean;
  onCell: (at: number, key: Key, value: string) => void;
  onRemove: (at: number) => void;
}

function Row<Key extends string>({ at, what, row, columns, wrong, only, onCell, onRemove }: RowProps<Key>) {
  const issues: Partial<Record<Key, string>> = wrong ? JSON.parse(wrong) : {};
  return (
    <tr className="group border-t border-idpxyz-border">
      <th scope="row" className="sticky left-0 z-10 bg-idpxyz-editor px-2 text-right type-caption font-normal tabular-nums text-idpxyz-breadcrumb">
        {at + 1}
      </th>
      {columns.map(({ key, label, number, mono, list }) => {
        // 粘进来没看懂的数原样放着，不等到提交就标出来。
        const issue = issues[key] ?? (number && row[key].trim() && !decimalShape(row[key].trim()) ? '要填数字' : undefined);
        return (
          <td key={key} className="border-l border-idpxyz-border p-0">
            <input
              className={`${cellClass} ${number ? 'text-right tabular-nums' : ''} ${mono ? 'font-mono' : ''} ${issue ? wrongCell : ''}`}
              data-row={at}
              data-column={key}
              data-wrong={issues[key] ? '' : undefined}
              aria-label={`第 ${at + 1} ${what}${label}`}
              aria-invalid={issue ? true : undefined}
              title={issue}
              inputMode={number ? 'decimal' : undefined}
              autoComplete="off"
              list={list}
              value={row[key]}
              onChange={(e) => onCell(at, key, e.target.value)}
            />
          </td>
        );
      })}
      <td className="w-8 border-l border-idpxyz-border p-0 text-center">
        <button
          type="button"
          tabIndex={-1}
          disabled={only}
          title={only ? `至少留一${what}` : `去掉这${what}`}
          aria-label={`去掉第 ${at + 1} ${what}`}
          className="inline-flex h-7 w-7 items-center justify-center rounded text-idpxyz-breadcrumb hover:bg-idpxyz-hover hover:text-idpxyz-text disabled:opacity-30"
          onClick={() => onRemove(at)}
        >
          <X aria-hidden className="h-3.5 w-3.5" />
        </button>
      </td>
    </tr>
  );
}
const MemoRow = memo(Row) as typeof Row;

export interface EntryGridProps<Key extends string> {
  label: string;
  /** 一行叫什么：件、箱、行。 */
  what: string;
  columns: readonly GridColumn<Key>[];
  /** 粘贴时认得的全部列；有收着没摆出来的才要给。 */
  known?: readonly PasteColumn<Key>[];
  rows: readonly Record<Key, string>[];
  blank: Record<Key, string>;
  /** 键 `<前缀>.<行>.<列>` 的错。 */
  prefix: string;
  problems: Record<string, string>;
  sides?: readonly [Key, Key, Key];
  /** 这一行还算没填：整张单子粘进来先占这些行。 */
  isFresh: (row: Record<Key, string>) => boolean;
  units: Units;
  words: Record<Measure, string>;
  /** 最后一行也能去掉（货物明细可以一行都不填）。 */
  mayEmpty?: boolean;
  onRows: (change: (rows: readonly Record<Key, string>[]) => Record<Key, string>[]) => void;
  onRemove: (at: number) => void;
  /** 粘好以后的全部行；`dropped` 是去掉了原来的哪几行，`units` 是照单子改了的单位与币种。 */
  onPasted: (rows: Record<Key, string>[], dropped: readonly number[], units: Units) => void;
  tools?: ReactNode;
}

export function EntryGrid<Key extends string>({ label, what, columns, known = columns, rows, blank, prefix, problems, sides, isFresh, units, words, mayEmpty, onRows, onRemove, onPasted, tools }: EntryGridProps<Key>) {
  const table = useRef<HTMLDivElement>(null);
  const [told, setTold] = useState({ said: '', stopped: false });
  const [over, setOver] = useState(false);
  const latest = useRef({ onRows, onRemove });
  latest.current = { onRows, onRemove };
  const onCell = useRef((at: number, key: Key, value: string) => latest.current.onRows((now) => now.map((row, i) => (i === at ? { ...row, [key]: value } : row)))).current;
  const remove = useRef((at: number) => latest.current.onRemove(at)).current;

  const focus = (at: number, key: string) =>
    window.setTimeout(() => {
      const cell = table.current?.querySelector<HTMLInputElement>(`[data-row="${at}"][data-column="${key}"]`);
      cell?.focus();
      cell?.select();
    });

  const stop = (said: string) => setTold({ said, stopped: true });
  const take = (text: string, at: { row: number; key: Key } | null, separator: '\t' | ',') => {
    const pasted = pasteOnto(text, { columns: known, rows, blank, at, sides, isFresh, units, what, words }, separator);
    if ('stop' in pasted) return stop(`没有粘进来：${pasted.stop}`);
    onPasted(pasted.rows, pasted.dropped, pasted.units);
    setTold({ said: pasted.said, stopped: false });
    focus(pasted.first, at?.key ?? columns[0].key);
  };
  const cellAt = (target: EventTarget) => {
    const { row, column } = (target as HTMLElement).dataset;
    return row === undefined || column === undefined ? null : { at: Number(row), key: column as Key };
  };
  const onPaste = (event: ClipboardEvent) => {
    const text = event.clipboardData.getData('text/plain');
    const cell = cellAt(event.target);
    // 单独一格的 40x30x20 只有落在「长」上才拆。
    if (!cell || !(isBlock(text) || (sides && cell.key === sides[0] && /[x×*✕]/i.test(text)))) return;
    event.preventDefault();
    take(text, { row: cell.at, key: cell.key }, '\t');
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const cell = cellAt(event.target);
    if (!cell || event.nativeEvent.isComposing) return;
    const { at, key } = cell;
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (at === rows.length - 1) onRows((now) => [...now, { ...blank }]);
      focus(at + 1, key);
    } else if (event.key === 'ArrowDown' && at < rows.length - 1) {
      event.preventDefault();
      focus(at + 1, key);
    } else if (event.key === 'ArrowUp' && at > 0) {
      event.preventDefault();
      focus(at - 1, key);
    } else if (event.key.toLowerCase() === 'd' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (at > 0) onCell(at, key, rows[at - 1][key]);
    }
  };
  const dropped = async (file: File | undefined) => {
    setOver(false);
    if (!file) return;
    if (/\.xlsx?$/i.test(file.name)) return stop('Excel 文件不能直接拖进来：在 Excel 里选中整块复制，粘到表里；或者另存为 CSV 再拖');
    const text = await readTextFile(file);
    if (text === null) return stop(`${file.name} 读不出来，请另存为 CSV 再拖`);
    take(text, null, text.includes('\t') ? '\t' : ',');
  };

  const wrongs = rows.map((_, at) => {
    const found = columns.flatMap(({ key }) => (problems[`${prefix}.${at}.${key}`] ? [[key, problems[`${prefix}.${at}.${key}`]] as const] : []));
    return found.length ? JSON.stringify(Object.fromEntries(found)) : '';
  });
  const lines = wrongs.flatMap((wrong, at) => (wrong ? [`第 ${at + 1} ${what}：${[...new Set(Object.values(JSON.parse(wrong) as Record<string, string>))].join('、')}`] : []));

  return (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        void dropped(e.dataTransfer.files[0]);
      }}
    >
      <div ref={table} role="group" aria-label={label} className={`max-h-[420px] overflow-auto rounded border ${over ? 'border-idpxyz-accent' : 'border-idpxyz-border'}`} onPaste={onPaste} onKeyDown={onKeyDown}>
        <table className="border-collapse" style={{ minWidth: '100%', width: columns.reduce((sum, column) => sum + column.width, 72) }}>
          <thead className="sticky top-0 z-20 bg-idpxyz-editor">
            <tr>
              <th scope="col" className="sticky left-0 z-30 w-10 bg-idpxyz-editor px-2 py-1.5">
                <span className="sr-only">第几{what}</span>
              </th>
              {columns.map((column) => (
                <th key={column.key} scope="col" style={{ width: column.width }} className={`whitespace-nowrap border-l border-idpxyz-border px-2 py-1.5 type-caption font-normal text-idpxyz-breadcrumb ${column.number ? 'text-right' : 'text-left'}`}>
                  {column.label}
                  {column.must ? <span className="ml-0.5 text-idpxyz-danger">*</span> : null}
                </th>
              ))}
              <th scope="col" className="w-8 border-l border-idpxyz-border">
                <span className="sr-only">去掉</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, at) => (
              <MemoRow key={at} at={at} what={what} row={row} columns={columns} wrong={wrongs[at]} only={rows.length === 1 && !mayEmpty} onCell={onCell} onRemove={remove} />
            ))}
          </tbody>
        </table>
      </div>
      {lines.length ? (
        <ul className="mt-1.5 space-y-0.5 type-body text-idpxyz-danger">
          {lines.slice(0, 5).map((line) => (
            <li key={line} className="type-body">
              {line}
            </li>
          ))}
          {lines.length > 5 ? <li className="type-body">还有 {lines.length - 5} {what}没填好</li> : null}
        </ul>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          className={linkClass}
          onClick={() => {
            onRows((now) => [...now, { ...blank }]);
            focus(rows.length, columns[0].key);
          }}
        >
          <Plus aria-hidden className="h-3.5 w-3.5" />
          加一{what}
        </button>
        {tools}
        <span role="status" className={`type-body ${told.stopped ? 'text-idpxyz-danger' : told.said ? 'text-idpxyz-text' : 'text-idpxyz-breadcrumb'}`}>
          {told.said || '可以从 Excel 整块粘进来，也可以把 CSV 拖到表上'}
        </span>
      </div>
    </div>
  );
}
