import { useRef, useState } from 'react';
import { GripVertical, Plus, TableProperties, Trash2, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { layoutFieldLabels, voucherLayoutTemplates, type LayoutColumn, type LayoutField, type LayoutFile, type VoucherLayout } from '../../vocabulary/voucher-layouts';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import type { LedgerBookDocument } from '../settlement/voucher-api';
import { ReadAgain } from '../shipment-request/label-fields';
import { area, card, PickOne, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Pick } from '../shipment-request/shipment-fields';
import { Blocked, Held, useBookWrite, useCurrencies, type BookForm } from './BookForms';
import { columnSample, columnsFrom, documentOf, layoutDocument, layoutFrom, layoutIssues, layoutsWith, layoutWrong, movedColumns, type LayoutIssues } from './ledger-books-draft';
import { bookJob } from './ledger-books-run';

// 导入文件的版式：照参考或现有的一套起头，再对着财务系统的导入模板改表头、挪列、说清每列放什么。

const fields = Object.entries(layoutFieldLabels) as [LayoutField, string][];

// ── 列 ──

function PasteHeaders({ held, onColumns, onClose }: { held: number; onColumns: (columns: LayoutColumn[]) => void; onClose: () => void }) {
  const [text, setText] = useState('');
  const found = columnsFrom(text);
  const unknown = found.filter(({ field }) => field === 'BLANK').length;
  return (
    <span className={`block ${card}`}>
      <span className="block type-body text-idpxyz-text">打开财务系统的导入模板，把表头那一行选中复制，粘到这里：</span>
      <textarea rows={3} aria-label="模板的表头" className={area} placeholder="凭证日期　凭证字　凭证号　摘要　科目编码　借方金额　贷方金额…" value={text} onChange={(event) => setText(event.target.value)} />
      {found.length ? <span role="status" className="block type-body text-idpxyz-breadcrumb">{`认出 ${found.length} 列${unknown ? `，其中 ${unknown} 列说不准放什么，先留空，排好以后自己选` : ''}`}</span> : null}
      <span className="flex gap-2">
        <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" disabled={!found.length || found.length > 100} title={held ? `现在的 ${held} 列会换掉` : undefined} onClick={() => onColumns(found)}>
          {held ? `换成这 ${found.length} 列` : `排上这 ${found.length} 列`}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          不用了
        </Button>
      </span>
    </span>
  );
}

function Columns({ layout, book, issues, onChange }: { layout: VoucherLayout; book: LedgerBookDocument; issues: Partial<LayoutIssues>; onChange: (columns: LayoutColumn[]) => void }) {
  const { columns } = layout;
  const [pasting, setPasting] = useState(false);
  const [held, setHeld] = useState<number | null>(null);
  // 拖起来以后紧跟着的几下，表还没重画：放在哪一列上照这一份说。
  const lifted = useRef<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const grips = useRef<(HTMLButtonElement | null)[]>([]);
  const change = (at: number, next: Partial<LayoutColumn>) => onChange(columns.map((column, index) => (index === at ? { ...column, ...next } : column)));
  const move = (from: number, to: number) => {
    if (to < 0 || to >= columns.length) return;
    onChange(movedColumns(columns, from, to));
    // 挪完接着按还是这一列。
    requestAnimationFrame(() => grips.current[to]?.focus());
  };
  return (
    <Slot label="文件里的列，从左到右" must as="div" issue={issues.columns}>
      <span className="mb-2 block">
        {pasting ? (
          <PasteHeaders held={columns.length} onColumns={(next) => (onChange(next), setPasting(false))} onClose={() => setPasting(false)} />
        ) : (
          <button type="button" className={linkClass} onClick={() => setPasting(true)}>
            照财务系统的模板粘表头
          </button>
        )}
      </span>
      <ol aria-label="文件里的列" className="space-y-1" data-wrong={issues.columns ? '' : undefined}>
        {columns.map((column, at) => {
          const lacks = issues.headers?.has(at);
          const sample = columnSample(column, layout, book);
          return (
            <li
              key={at}
              className={`grid grid-cols-[1.25rem_1.5rem_minmax(0,1fr)_minmax(0,1fr)_1.5rem] items-start gap-x-2 border-y-2 py-1 ${over !== at || held === null || held === at ? 'border-transparent' : held < at ? 'border-t-transparent border-b-idpxyz-accent' : 'border-b-transparent border-t-idpxyz-accent'} ${held === at ? 'opacity-50' : ''}`}
              onDragOver={(event) => {
                if (lifted.current === null) return;
                event.preventDefault();
                if (over !== at) setOver(at);
              }}
              onDrop={(event) => {
                if (lifted.current === null) return;
                event.preventDefault();
                move(lifted.current, at);
              }}
            >
              <button
                type="button"
                ref={(grip) => {
                  grips.current[at] = grip;
                }}
                draggable
                className="mt-2 cursor-grab text-idpxyz-breadcrumb hover:text-idpxyz-textBright"
                aria-label={`挪第 ${at + 1} 列`}
                title="拖着挪；或者按上下键"
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', column.header);
                  lifted.current = at;
                  setHeld(at);
                }}
                onDragEnd={() => {
                  lifted.current = null;
                  setHeld(null);
                  setOver(null);
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                  event.preventDefault();
                  event.stopPropagation();
                  move(at, event.key === 'ArrowUp' ? at - 1 : at + 1);
                }}
              >
                <GripVertical aria-hidden className="h-4 w-4" />
              </button>
              <span className="mt-1.5 text-right type-body tabular-nums text-idpxyz-breadcrumb">{at + 1}</span>
              <span className="min-w-0">
                <input className={inputClass} aria-label={`第 ${at + 1} 列的表头`} placeholder="表头" value={column.header} data-wrong={lacks ? '' : undefined} onChange={(event) => change(at, { header: event.target.value })} />
                {lacks ? <Wrong>写上表头</Wrong> : null}
              </span>
              <span className="min-w-0">
                <select className={inputClass} aria-label={`第 ${at + 1} 列放什么`} value={column.field} onChange={(event) => change(at, { field: event.target.value as LayoutField })}>
                  {fields.map(([field, label]) => (
                    <option key={field} value={field}>
                      {label}
                    </option>
                  ))}
                </select>
                {column.field === 'CONSTANT' ? (
                  <input className={`${inputClass} mt-1`} aria-label={`第 ${at + 1} 列的固定内容`} placeholder="每行都写的内容" value={column.constant ?? ''} onChange={(event) => change(at, { constant: event.target.value })} />
                ) : sample ? (
                  <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{`如 ${sample}`}</span>
                ) : null}
              </span>
              <button type="button" className="mt-2 text-idpxyz-breadcrumb hover:text-idpxyz-textBright" aria-label={`去掉第 ${at + 1} 列`} title="去掉" onClick={() => onChange(columns.filter((_, index) => index !== at))}>
                <X aria-hidden className="h-4 w-4" />
              </button>
            </li>
          );
        })}
      </ol>
      {columns.length < 100 ? (
        <button type="button" className={`${linkClass} mt-2 inline-flex items-center gap-1`} onClick={() => onChange([...columns, { header: '', field: 'BLANK' }])}>
          <Plus aria-hidden className="h-3.5 w-3.5" />
          加一列
        </button>
      ) : null}
    </Slot>
  );
}

// ── 一套 ──

const files: readonly { value: LayoutFile; label: string }[] = [
  { value: 'XLSX', label: 'Excel' },
  { value: 'CSV', label: 'CSV' },
  { value: 'TXT', label: 'TXT' },
];

/** `at` 是改哪一套；空着是加一套。 */
export function LayoutForm({ row, onRepick, at, ...sheet }: BookForm & { at: number | null }) {
  const held = row.book?.layouts ?? [];
  const { draft, touched, put } = useTouched(() => ({ layout: (at === null ? null : (held[at] ?? null)) as VoucherLayout | null, preferred: at === 0 }));
  const write = useBookWrite(sheet, touched.current);
  const currencies = useCurrencies();
  if (!row.book) return null;
  const book = documentOf(row.book);
  const { layout, preferred } = draft;
  const set = (next: Partial<VoucherLayout>) => layout && (write.edited(), put({ layout: { ...layout, ...next } }));
  const issues = layout ? layoutIssues(layout, held.flatMap(({ name }, index) => (index === at ? [] : [name]))) : null;
  const shown: Partial<LayoutIssues> = write.tried && issues ? issues : {};
  const text = !!layout && layout.file !== 'XLSX';
  const words = layout?.currencyWords ?? [];
  const setWords = (next: { currency: string; word: string }[]) => set({ currencyWords: next });
  const send = () => void write.write(!issues || layoutWrong(issues), layout ? [bookJob(row.id, row.book, { ...book, layouts: layoutsWith(held, at, layoutDocument(layout), preferred && at !== 0) }, at === null ? `版式「${layout.name.trim()}」加上了` : `版式「${layout.name.trim()}」改好了`)] : []);
  return (
    <FormFrame icon={TableProperties} title={at === null ? '加一套版式' : '改版式'} intro={row.name} write={write} submit={row.bad.length || !layout ? null : at === null ? '加上' : '改好了'} onSubmit={send} onClose={sheet.onClose}>
      <Blocked row={row} onRepick={onRepick} />
      {layout ? null : (
        <Pick
          label="照哪一套起头"
          options={[...voucherLayoutTemplates.map(({ id, label, note }) => ({ value: id, first: label, second: note })), ...held.map(({ name, columns }, index) => ({ value: `held/${index}`, first: `现有的「${name}」`, second: `${columns.length} 列，抄一份再改` }))]}
          chosen={[]}
          onChange={([id]) => {
            const source = voucherLayoutTemplates.find((template) => template.id === id)?.layout ?? held[Number(id?.slice('held/'.length))];
            if (source) put({ layout: layoutFrom(source, held) });
          }}
        />
      )}
      {layout ? (
        <Held lost={write.lost}>
          <Line label="版式名称" value={layout.name} issue={shown.name} hint="下载凭证时照它选" onChange={(name) => set({ name })} />
          <Slot label="文件" must as="div">
            <Choice label="文件" options={files} value={layout.file} onChange={(file) => set({ file })} />
          </Slot>
          {text ? (
            <>
              <Slot label="文件编码" must as="div" issue={shown.encoding}>
                <Choice label="文件编码" options={[{ value: 'GB18030', label: 'GB18030（兼容 GBK）' }, { value: 'UTF-8', label: 'UTF-8' }]} value={layout.encoding ?? ''} wrong={!!shown.encoding} onChange={(encoding) => set({ encoding })} />
                <Hint>国内财务系统的文本接口多半认 GB18030；导进去汉字是乱码就换一种</Hint>
              </Slot>
              {layout.file === 'TXT' ? (
                <Slot label="两格之间用什么隔开" must as="div" issue={shown.separator}>
                  <Choice label="两格之间用什么隔开" options={[{ value: 'COMMA', label: '逗号' }, { value: 'TAB', label: '制表符' }]} value={layout.separator ?? ''} wrong={!!shown.separator} onChange={(separator) => set({ separator })} />
                </Slot>
              ) : null}
              <Slot label="第一行先写什么">
                <input className={inputClass} placeholder="没有就空着" value={layout.preamble ?? ''} onChange={(event) => set({ preamble: event.target.value })} />
                <Hint>有的系统认这一行才肯读，如用友 U8 的「填制凭证,V800」</Hint>
              </Slot>
              <label className="flex items-center gap-2 type-body text-idpxyz-text">
                <input type="checkbox" checked={layout.headerless ?? false} onChange={(event) => set({ headerless: event.target.checked })} />
                不写表头那一行
              </label>
            </>
          ) : (
            <Slot label="工作表名" issue={shown.sheet}>
              <input className={inputClass} placeholder="凭证" value={layout.sheet ?? ''} data-wrong={shown.sheet ? '' : undefined} onChange={(event) => set({ sheet: event.target.value })} />
            </Slot>
          )}
          <Slot label="日期怎么写" must as="div">
            <Choice label="日期怎么写" options={[{ value: 'YYYY-MM-DD', label: '2026-12-05' }, { value: 'YYYY/M/D', label: '2026/12/5' }, { value: 'YYYYMMDD', label: '20261205' }]} value={layout.dateFormat} onChange={(dateFormat) => set({ dateFormat })} />
          </Slot>
          <Slot label="分录号从几起" must as="div">
            <Choice label="分录号从几起" options={[{ value: '1', label: '1' }, { value: '0', label: '0' }]} value={layout.entryFromZero ? '0' : '1'} onChange={(from) => set({ entryFromZero: from === '0' })} />
          </Slot>
          <Columns layout={layout} book={book} issues={shown} onChange={(columns) => set({ columns })} />
          <Slot label="币种在财务系统里的叫法" as="div">
            <span className="block space-y-2">
              {words.map((each, index) => {
                const issue = shown.words?.[index];
                const change = (next: Partial<typeof each>) => setWords(words.map((word, position) => (position === index ? { ...word, ...next } : word)));
                return (
                  <div key={index} role="group" aria-label={`币种叫法的第 ${index + 1} 行`} className={card} data-wrong={issue ? '' : undefined}>
                    <PickOne label="币种" empty="选一种币" options={currencies.options} value={each.currency} onChange={(currency) => change({ currency })} />
                    <Line label="写成" value={each.word} placeholder="如 人民币" onChange={(word) => change({ word })} />
                    {issue ? <Wrong>{issue}</Wrong> : null}
                    <button type="button" className={linkClass} aria-label={`去掉币种叫法的第 ${index + 1} 行`} onClick={() => setWords(words.filter((_, position) => position !== index))}>
                      去掉
                    </button>
                  </div>
                );
              })}
              <button type="button" className={`${linkClass} inline-flex items-center gap-1`} onClick={() => setWords([...words, { currency: '', word: '' }])}>
                <Plus aria-hidden className="h-3.5 w-3.5" />
                加一种币的叫法
              </button>
            </span>
            <Hint>没写的照三位代码写，如 CNY</Hint>
          </Slot>
          {currencies.missed ? <ReadAgain what="启用着的币种" retry={currencies.retry} /> : null}
          {held.length && at !== 0 ? (
            <label className="flex items-center gap-2 type-body text-idpxyz-text">
              <input type="checkbox" checked={preferred} onChange={(event) => (write.edited(), put({ preferred: event.target.checked }))} />
              下载凭证时默认用这一套
            </label>
          ) : null}
          <Hint>参考版式按公开资料整理，没有在真的财务系统里导过。对着自己系统的模板改好，先拿一张凭证试导。</Hint>
        </Held>
      ) : null}
    </FormFrame>
  );
}

export function DropLayoutForm({ row, onRepick, at, ...sheet }: BookForm & { at: number }) {
  const write = useBookWrite(sheet, false);
  const gone = row.book?.layouts[at];
  if (!row.book || !gone) return null;
  const book = documentOf(row.book);
  const left = book.layouts.filter((_, index) => index !== at);
  return (
    <FormFrame icon={Trash2} title={`删掉版式「${gone.name}」`} intro={row.name} write={write} submit={row.bad.length ? null : '删掉'} onSubmit={() => void write.write(false, [bookJob(row.id, row.book, { ...book, layouts: left }, `版式「${gone.name}」删掉了`)])} onClose={sheet.onClose}>
      <Blocked row={row} onRepick={onRepick} />
      <Note>{`它的 ${gone.columns.length} 列一起去掉，下载凭证时不能再选它；已经下载的文件不受影响。`}</Note>
      {at === 0 && left[0] ? <Note>{`它是默认的，删掉以后默认用「${left[0].name}」。`}</Note> : null}
    </FormFrame>
  );
}
