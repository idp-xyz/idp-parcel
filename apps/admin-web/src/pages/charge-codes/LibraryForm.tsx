import { useState } from 'react';
import { ChevronDown, ChevronRight, LibraryBig, Search } from 'lucide-react';
import { FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { Hint } from '../party/PublicationRun';
import { useTouched } from '../shipment-request/sheet-parts';
import { Note, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { codeJob, jobKeys } from './charge-codes-run';
import { libraryOf, nameIssue, type Code, type LibraryLine } from './charge-codes-words';

// 从行业参考库勾着加：一类一组，整组或逐个勾，名称可以先改。库里的不会自己进册，登过的标出来不能再勾。

export function LibraryForm({ rows, ...sheet }: SheetForm & { /** 打开那一刻册上的。 */ rows: readonly Code[] }) {
  /** 勾着的代码与它要叫的名称。 */
  const { draft, touched, put } = useTouched<{ picked: ReadonlyMap<string, string> }>(() => ({ picked: new Map() }));
  const [typed, setTyped] = useState('');
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const write = useShipmentWrite({ unsaved: touched.current, unit: '个', domain: 'pricing', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const kinds = libraryOf(rows, typed);
  const every = libraryOf(rows).flatMap(({ lines }) => lines);
  // 送过的不再给改：登上的，和没等到答复、说不准登没登上的。
  const landed = new Map(every.flatMap(({ code }) => { const by = write.sent(jobKeys.code(code)); return by ? [[code, by.done] as const] : []; }));
  const refused = new Map(write.results.flatMap(({ key, done, text }) => (done ? [] : [[key, text] as const])));
  const chosen = every.filter(({ code }) => draft.picked.has(code));
  const issueOf = ({ code }: LibraryLine): string | undefined => {
    const name = draft.picked.get(code) ?? '';
    const twin = chosen.find((each) => each.code !== code && draft.picked.get(each.code)?.trim() === name.trim());
    return nameIssue(name, rows, code) ?? (twin ? `和 ${twin.code} 叫一样的名称，换一个分得开的` : undefined);
  };
  const wrong = chosen.filter(issueOf);
  const set = (next: Map<string, string>) => (write.edited(), put({ picked: next }));
  const tick = (lines: readonly LibraryLine[], on: boolean) => {
    const next = new Map(draft.picked);
    for (const { code, name } of lines) if (!landed.has(code)) on ? next.set(code, next.get(code) ?? name) : next.delete(code);
    set(next);
  };
  const send = () => {
    // 有一个名称不对的，收着的那一组也要摊开，才看得见错在哪。
    if (wrong.length) (setTyped(''), setOpened(new Set([...opened, ...libraryOf(rows).flatMap(({ id, lines }) => (lines.some(({ code }) => wrong.some((each) => each.code === code)) ? [id] : []))])));
    void write.write(!chosen.length || wrong.length > 0, chosen.map(({ code }) => codeJob(code, draft.picked.get(code) ?? '')));
  };
  return (
    <FormFrame icon={LibraryBig} title="从行业参考库加" intro="勾本公司要收、要付的，名称可以先改；没勾的不会登" write={write} submit={chosen.length ? `登记 ${chosen.length} 个` : '登记'} onSubmit={send} onClose={sheet.onClose}>
      <label className="relative block">
        <Search aria-hidden className="pointer-events-none absolute left-2.5 top-2 h-4 w-4 text-idpxyz-breadcrumb" />
        <input
          className={`${inputClass} !pl-8`}
          aria-label="搜参考库"
          placeholder="搜名称、代码、英文叫法…"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            // 搜的时候按回车不是要登记。
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
      </label>
      {write.tried && !chosen.length ? <Note>至少勾一个。</Note> : null}
      {kinds.length ? null : <Note>参考库里没有这样的，关上以后用「登一个」自己登。</Note>}
      <ul aria-label="参考库" className="divide-y divide-idpxyz-border">
        {kinds.map(({ id, name, about, lines, held, total }) => {
          const open = !!typed.trim() || opened.has(id);
          const free = lines.filter(({ registered }) => registered === undefined);
          const ticked = free.filter(({ code }) => draft.picked.has(code)).length;
          const Icon = open ? ChevronDown : ChevronRight;
          return (
            <li key={id} className="py-2">
              <div className="flex items-center gap-2 type-body">
                <input
                  type="checkbox"
                  aria-label={`${name}这一类都勾上`}
                  disabled={!free.length}
                  checked={!free.length || ticked === free.length}
                  ref={(box) => {
                    if (box) box.indeterminate = ticked > 0 && ticked < free.length;
                  }}
                  onChange={() => tick(free, ticked < free.length)}
                />
                <button type="button" aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-1.5 text-left" title={about} onClick={() => setOpened((now) => new Set(now.has(id) ? [...now].filter((each) => each !== id) : [...now, id]))}>
                  <Icon aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />
                  <span className="font-semibold text-idpxyz-textBright">{name}</span>
                  <span className="ml-auto shrink-0 text-idpxyz-breadcrumb">{[ticked ? `勾了 ${ticked}` : '', held ? `已有 ${held}` : '', `共 ${total}`].filter(Boolean).join('，')}</span>
                </button>
              </div>
              {open ? (
                <ul aria-label={name} className="mt-1 pl-6">
                  {lines.map((line) => {
                    const { code, name: usual, term, note, registered } = line;
                    const kept = registered !== undefined;
                    const on = draft.picked.has(code);
                    const issue = on && write.tried && !landed.has(code) ? issueOf(line) : undefined;
                    return (
                      <li key={code} className="flex items-start gap-2 py-1.5 type-body">
                        <input type="checkbox" className="mt-1" aria-label={`勾上 ${usual}`} disabled={kept || landed.has(code)} checked={kept || on} onChange={() => tick([line], !on)} />
                        <span className="min-w-0 flex-1">
                          {on && !landed.has(code) ? (
                            <input className={inputClass} aria-label={`${code} 的名称`} value={draft.picked.get(code) ?? ''} data-wrong={issue ? '' : undefined} onChange={(event) => set(new Map(draft.picked).set(code, event.target.value))} />
                          ) : (
                            <span className={kept ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-textBright'}>{landed.has(code) ? draft.picked.get(code) : usual}</span>
                          )}
                          <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">
                            <span className="font-mono">{code}</span>
                            {` · ${term} · ${note}`}
                          </span>
                          {issue ? <span className="block text-idpxyz-danger">{issue}</span> : null}
                          {refused.has(jobKeys.code(code)) ? <span className="block text-idpxyz-danger">{refused.get(jobKeys.code(code))}</span> : null}
                        </span>
                        {kept || landed.has(code) ? <span className="shrink-0 text-idpxyz-breadcrumb">{landed.has(code) ? (landed.get(code) ? '登上了' : '说不准登没登上') : registered === usual || registered === code ? '已有' : `已有，叫「${registered}」`}</span> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      <Hint>代码登了不能改也不能删，名称以后可以改。登上以后接着归进费用项目。</Hint>
    </FormFrame>
  );
}
