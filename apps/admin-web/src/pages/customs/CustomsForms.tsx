// 「清关设置」的几张登记表单：口岸和申报路径、要不要立清关单、逐步的放行规则、回执读法、辖区管哪些国家、网点归在哪国。
import { useState } from 'react';
import { Anchor, FileCheck2, Globe2, Inbox, Package, Warehouse } from 'lucide-react';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { startNow, type Start } from '../network/network-draft';
import { Choice, FormFrame, ManyField, momentText, readWall, StartField, wrongMark } from '../network/network-fields';
import { countryLabel } from '../refdata-names';
import { labelFor } from '../../vocabulary/status';
import { resultLayers, shown, stepLabel, type CustomsBook, type Direction, type GuardedStep, type JurisdictionEntry, type NodeEntry, type PathEntry, type PortEntry, type ProcedureEntry, type ResultLayer } from './customs-book';
import { asksPayer, blankSteps, caseGuarded, caseIssues, caseSteps, coverageSteps, gateSteps, latest, pathCodeOf, pathFormOf, pathIssues, pathSteps, payerSteps, portDraftOf, portIssues, portSteps, portWrong, readingSteps, startIssue, stepDraftsOf, stepWrong, zoneSteps, type CaseDraft, type CustomsStep, type PathDraft, type PayerChoice, type StepDrafts } from './customs-draft';
import { CountriesField, KnownInput, PayerField, StepsField, useCustomsWrite, type CountryGroupChoice } from './customs-fields';
import { directionLabel, rowKey, sideCountries } from './customs-tree';

export interface CustomsFormProps {
  book: CustomsBook;
  /** 启用着的国家；口岸只能登在这些国家。 */
  enabled: readonly PickerOption[];
  countries: readonly PickerOption[];
  groups: readonly CountryGroupChoice[];
  units: readonly PickerOption[];
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** 登好了：`key` 是左边那一行，`said` 是说给人听的一句。 */
  onDone: (key: string, said: string) => void;
}
const directions = [
  { value: 'EXPORT', label: '出口' },
  { value: 'IMPORT', label: '进口' },
] as const;
const distinct = (values: readonly string[]) => [...new Set(values)].sort();
const modesOf = (book: CustomsBook) => distinct(book.records.paths.map((path) => path.declarationMode));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** 起用时间差在哪；没有要按时间登的就不问。 */
const startTrouble = (start: Start, steps: readonly CustomsStep[]) => {
  const dated = steps.filter((step) => step.versioned && !step.versioned.at);
  return dated.length ? startIssue(start.mode === 'now' ? new Date().toISOString() : readWall(start.at), dated) : undefined;
};
const startHint = (seen?: string) => (seen && Date.parse(seen) > Date.now() ? `排着的那一版 ${momentText(seen)} 起用，新的要在它之后` : undefined);

export function PortForm({ port, code, country = '', direction, book, enabled, onDirty, onClose, onDone }: CustomsFormProps & { port?: PortEntry; code?: string; country?: string; direction?: Direction }) {
  // 编码登没登过照打开时的册子查：登到一半断了，册上那一条是自己的。
  const [opened] = useState(book);
  const [base] = useState(port?.all.length ? port : undefined);
  const [initial] = useState(() => ({ ...portDraftOf(port, country, direction), ...(code ? { code } : {}) }));
  const [draft, setDraft] = useState(initial);
  const [start, setStart] = useState<Start>(startNow);
  const write = useCustomsWrite({
    unsaved: !same(draft, initial) || start.mode === 'at',
    onDirty,
    onDone: () => {
      const way = draft.ways.find((w) => w.on);
      const old = (base ?? opened.ports.get(draft.code.trim()))?.paths[0];
      const direction = way?.direction ?? old?.direction ?? 'EXPORT';
      onDone(rowKey('port', `${draft.country} ${direction}`, draft.code.trim(), way ? way.code.trim() || pathCodeOf(draft.code, way.direction) : old?.code), base ? `口岸「${draft.name.trim()}」改好了` : `登好了口岸「${draft.name.trim()}」`);
    },
  });
  const patch = (change: Partial<typeof draft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const patchWay = (way: Direction, change: Partial<PathDraft>) => patch({ ways: draft.ways.map((w) => (w.direction === way ? { ...w, ...change } : w)) });
  const issues = portIssues(draft, opened, !!base);
  const steps = portSteps(draft, base ?? port);
  const late = startTrouble(start, steps);
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const countries = draft.country && !enabled.some((c) => c.value === draft.country) ? [...enabled, { value: draft.country, label: countryLabel(draft.country) }] : enabled;
  return (
    <FormFrame icon={Anchor} title={base ? `改「${base.name}」` : '登口岸'} intro={base ? '改完接着登一版，旧的那一版留着' : '货从哪个口岸出境、入境，在那里怎么申报'} write={write} submit={base ? '登记改动' : '登记口岸'} onClose={onClose} onSubmit={() => void write.write({ wrong: portWrong(issues) || !!late, steps, start })}>
      <Slot label="口岸名称" must issue={see.name}>
        <input className={inputClass} placeholder="如 深圳湾口岸" value={draft.name} data-wrong={wrongMark(see.name)} onChange={(e) => patch({ name: e.target.value })} />
      </Slot>
      <Slot label="在哪个国家" must as="div" issue={see.country}>
        <span className="block" data-wrong={wrongMark(see.country)}>
          <SearchableSelect ariaLabel="在哪个国家" options={countries} value={draft.country} onChange={(value) => patch({ country: value })} />
        </span>
        {see.country ? null : <Hint>只列启用着的国家</Hint>}
      </Slot>
      {base || code ? null : (
        <Slot label="口岸编码" must issue={see.code}>
          <input className={inputClass + ' font-mono'} placeholder="如 CNSZX" value={draft.code} data-wrong={wrongMark(see.code)} onChange={(e) => patch({ code: e.target.value.replace(/\s/g, '') })} />
          {see.code ? null : <Hint>登记以后不能改</Hint>}
        </Slot>
      )}
      <Slot label={base?.paths.length ? '再加一条申报路径' : '在这里怎么申报'} as="div">
        <div className="space-y-2">
          {draft.ways.map((way) => (
            <div key={way.direction} className="space-y-2.5 rounded-lg border border-idpxyz-border px-3 py-2.5 type-body">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={way.on} onChange={(e) => patchWay(way.direction, { on: e.target.checked })} />
                {directionLabel(way.direction)}从这里过
              </label>
              {way.on ? (
                <>
                  <Slot label="申报模式" must issue={see.ways?.[way.direction]?.mode}>
                    <KnownInput id={`modes ${way.direction}`} label={`${directionLabel(way.direction)}申报模式`} known={modesOf(book)} placeholder="如 9610 跨境电商" value={way.mode} wrong={!!see.ways?.[way.direction]?.mode} onChange={(mode) => patchWay(way.direction, { mode })} />
                  </Slot>
                  <Slot label="路径编码" issue={see.ways?.[way.direction]?.code}>
                    <input className={inputClass + ' font-mono'} placeholder={draft.code ? `可空，自动编为 ${pathCodeOf(draft.code, way.direction)}` : '可空，接着口岸编码编'} value={way.code} data-wrong={wrongMark(see.ways?.[way.direction]?.code)} onChange={(e) => patchWay(way.direction, { code: e.target.value.replace(/\s/g, '') })} />
                  </Slot>
                </>
              ) : null}
            </div>
          ))}
        </div>
      </Slot>
      <StartField value={start} issue={write.tried ? late : ''} hint={base ? startHint(latest(base)) : '已经收下、停着等口岸的货按收货那天查：要让它们也走得了，定到收货以前'} onChange={(value) => (write.edited(), setStart(value))} />
    </FormFrame>
  );
}

export function PathForm({ path, port = '', direction = 'EXPORT', book, onDirty, onClose, onDone }: CustomsFormProps & { path?: PathEntry; port?: string; direction?: Direction }) {
  const [opened] = useState(book);
  const [base] = useState(path);
  const [initial] = useState(() => pathFormOf(base, port, direction));
  const [draft, setDraft] = useState(initial);
  const [start, setStart] = useState<Start>(startNow);
  const write = useCustomsWrite({
    unsaved: !same(draft, initial) || start.mode === 'at',
    onDirty,
    onDone: () => onDone(rowKey('port', `${book.ports.get(draft.port)?.country || '?'} ${draft.direction}`, draft.port, draft.code.trim() || pathCodeOf(draft.port, draft.direction)), base ? '申报路径改好了' : '登好了申报路径'),
  });
  const patch = (change: Partial<typeof draft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const issues = pathIssues(draft, opened, !!base);
  const steps = pathSteps(draft, base);
  const late = startTrouble(start, steps);
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const ports = [...book.ports.values()].filter((p) => p.all.length).map((p) => ({ value: p.code, label: p.name === p.code ? p.code : `${p.name}（${p.code}）` }));
  return (
    <FormFrame icon={Anchor} title={base ? '改申报路径' : '登申报路径'} intro={base ? '改完接着登一版，旧的那一版留着' : '经哪个口岸、出口还是进口、按哪种模式申报'} write={write} submit={base ? '登记改动' : '登记路径'} onClose={onClose} onSubmit={() => void write.write({ wrong: Object.keys(issues).length > 0 || !!late, steps, start })}>
      <Slot label="经哪个口岸" must as="div" issue={see.port}>
        <span className="block" data-wrong={wrongMark(see.port)}>
          <SearchableSelect ariaLabel="经哪个口岸" options={ports} value={draft.port} onChange={(value) => patch({ port: value })} />
        </span>
      </Slot>
      <Slot label="方向" as="div">
        <Choice label="方向" options={directions} value={draft.direction} onChange={(value) => patch({ direction: value })} />
      </Slot>
      <Slot label="申报模式" must issue={see.mode}>
        <KnownInput id="modes" label="申报模式" known={modesOf(book)} placeholder="如 9610 跨境电商" value={draft.mode} wrong={!!see.mode} onChange={(mode) => patch({ mode })} />
      </Slot>
      {base ? null : (
        <Slot label="路径编码" issue={see.code}>
          <input className={inputClass + ' font-mono'} placeholder={draft.port ? `可空，自动编为 ${pathCodeOf(draft.port, draft.direction)}` : '可空，接着口岸编码编'} value={draft.code} data-wrong={wrongMark(see.code)} onChange={(e) => patch({ code: e.target.value.replace(/\s/g, '') })} />
        </Slot>
      )}
      <StartField value={start} issue={write.tried ? late : ''} hint={startHint(latest(base))} onChange={(value) => (write.edited(), setStart(value))} />
    </FormFrame>
  );
}

const undatedNote = '登了就不能改：之前按它放过、卡住的货都照着当时那一条。要换规则，用新的清关方式另定一份。';

export function CaseForm({ country = '', direction = 'EXPORT', book, countries, groups, units, onDirty, onClose, onDone }: CustomsFormProps & { country?: string; direction?: Direction }) {
  const [opened] = useState(book);
  const known = [...book.jurisdictions.values()];
  const own = known.filter((area) => area.countries.some((code) => sideCountries({ country }).includes(code)));
  const [initial] = useState<CaseDraft>(() => ({ jurisdiction: own.length === 1 ? own[0].code : '', countries: sideCountries({ country }), direction, procedure: '', required: '', basis: '', steps: blankSteps(), reading: '' }));
  const [draft, setDraft] = useState(initial);
  const [payer, setPayer] = useState<PayerChoice>('');
  const area = book.jurisdictions.get(draft.jurisdiction.trim());
  const covers = area?.all.length ? shown(area).countries : [];
  const write = useCustomsWrite({
    unsaved: !same(draft, initial) || !!payer,
    onDirty,
    onDone: () => {
      const into = (covers.length ? covers : draft.countries).find((code) => sideCountries({ country }).includes(code)) ?? draft.countries[0] ?? '';
      onDone(rowKey('procedure', `${into} ${draft.direction}`, `${draft.direction} ${draft.jurisdiction.trim()} ${draft.procedure.trim()}`), '清关规则登好了');
    },
  });
  const patch = (change: Partial<CaseDraft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const issues = caseIssues(draft, { records: opened.records, jurisdictions: book.jurisdictions });
  // 哪几条要登照打开时的册子拆：登到一半断了，册子会重读，自己刚登上的那几条不能因此从里面掉出去。
  const asking = draft.required === 'yes' && asksPayer(draft.procedure, draft.steps, caseGuarded(draft, book), opened.records);
  const steps = [...caseSteps(draft, opened, (step) => stepLabel(step, draft.direction)), ...payerSteps(draft.procedure, asking ? payer : '')];
  const see: Partial<typeof issues> = write.tried ? issues : {};
  const dated = steps.some((step) => step.versioned);
  const readings = distinct(book.records.readings.map((row) => row.rule));
  const lacking = resultLayers.some((layer) => !area?.readings[layer].all.length);
  return (
    <FormFrame icon={FileCheck2} title={`定${directionLabel(draft.direction)}清关规则`} intro="归哪个海关管、要不要立清关单、货走到哪几步要等放行" write={write} submit="登记规则" onClose={onClose} onSubmit={() => void write.write({ wrong: Object.keys(issues).length > 1 || Object.keys(issues.steps).length > 0, steps, start: startNow })}>
      <Slot label="方向" as="div">
        <Choice label="方向" options={directions} value={draft.direction} onChange={(value) => patch({ direction: value })} />
      </Slot>
      <Slot label="归哪个海关管" must issue={see.jurisdiction}>
        <KnownInput id="jurisdictions" label="归哪个海关管" known={known.map((entry) => entry.code)} placeholder="如 CN-CUSTOMS" value={draft.jurisdiction} wrong={!!see.jurisdiction} onChange={(jurisdiction) => patch({ jurisdiction })} />
        {see.jurisdiction ? null : <Hint>{covers.length ? `管 ${covers.map((code) => countryLabel(code)).join('、')}` : '自己起的编码，登过的能直接选'}</Hint>}
      </Slot>
      {covers.length ? null : (
        <Slot label="它管哪些国家" must as="div" issue={see.countries}>
          <CountriesField chosen={draft.countries} wrong={!!see.countries} {...{ countries, groups }} onChange={(value) => patch({ countries: value })} />
        </Slot>
      )}
      <Slot label="按哪种方式清关" must issue={see.procedure}>
        <KnownInput id="procedures" label="按哪种方式清关" known={distinct(book.records.gates.map((gate) => gate.boundary))} placeholder="如 一般贸易出口" value={draft.procedure} wrong={!!see.procedure} onChange={(procedure) => patch({ procedure })} />
      </Slot>
      <Slot label="要不要立清关单" must as="div" issue={see.required}>
        <span className="block" data-wrong={wrongMark(see.required)}>
          <Choice
            label="要不要立清关单"
            options={[
              { value: 'yes', label: '要立' },
              { value: 'no', label: '不用立' },
            ]}
            value={draft.required as 'yes' | 'no'}
            onChange={(required) => patch({ required })}
          />
        </span>
        {draft.required === 'no' && draft.direction === 'EXPORT' ? (
          <span role="status" className="mt-1 block type-caption leading-5 text-[color:var(--ds-status-warning-fg)]">
            没有清关单的货，出境时到「离境」那一步还是会停住。不用报关也要让它走，就选「要立」，下面各步都定「不用等」
          </span>
        ) : null}
      </Slot>
      <Slot label="依据" must issue={see.basis}>
        <input className={inputClass} placeholder="如 海关总署公告 2018 年第 194 号" value={draft.basis} data-wrong={wrongMark(see.basis)} onChange={(e) => patch({ basis: e.target.value })} />
      </Slot>
      {draft.required === 'yes' ? (
        <>
          <Slot label="货走到哪几步要等海关放行" as="div">
            <StepsField steps={caseGuarded(draft, book)} direction={draft.direction} held={[...book.procedures.values()].find((entry) => entry.procedure === draft.procedure.trim())?.steps ?? []} drafts={draft.steps} units={units} tried={write.tried} onChange={(value) => patch({ steps: value })} />
            <Hint>没定的那一步，货走到那里会停住；可以先登别的，定了再补</Hint>
          </Slot>
          {asking ? <PayerField value={payer} onChange={(value) => (write.edited(), setPayer(value))} /> : null}
          {lacking ? (
            <Slot label="海关回执照哪份说明读">
              <KnownInput id="readings" label="海关回执照哪份说明读" known={readings} placeholder="说明的编号或名称" value={draft.reading} onChange={(reading) => patch({ reading })} />
              <Hint>六种回执先都照这一份，登好后能逐种改；没定时海关的放行结果收不进来</Hint>
            </Slot>
          ) : null}
        </>
      ) : null}
      {dated ? <Hint>登上就算。{[steps.some((step) => step.kind === 'jurisdiction-coverage') && '管哪些国家', steps.some((step) => step.kind === 'interpretation-rule') && '回执怎么读'].filter(Boolean).join('、')}{opened.since ? `从 ${momentText(opened.since)} 有网点那天算起，已经走过的货也照它认` : '从现在算起'}</Hint> : null}
      <Hint>{undatedNote}</Hint>
    </FormFrame>
  );
}

/** 补上没定的几步，或者给某一批另定一份。 */
export function StepsForm({ procedure, step, batch, book, units, onDirty, onClose, onDone, side }: CustomsFormProps & { procedure: ProcedureEntry; step?: GuardedStep; batch?: string | true; side: string }) {
  const [base] = useState(procedure);
  const [name, setName] = useState(typeof batch === 'string' ? batch : '');
  const other = batch !== undefined;
  const held = other ? (book.procedures.get(base.key)?.batches.find((b) => b.batch === name.trim())?.steps ?? []) : base.steps;
  const [initial] = useState<StepDrafts>(() => stepDraftsOf(other ? held : base.steps));
  const [drafts, setDrafts] = useState(initial);
  const [payer, setPayer] = useState<PayerChoice>('');
  const [records] = useState(book.records);
  const write = useCustomsWrite({
    unsaved: !same(drafts, initial) || !!payer || (batch === true && !!name.trim()),
    onDirty,
    onDone: () => onDone(other ? rowKey('batch', side, base.key, name.trim()) : rowKey('procedure', side, base.key), '放行规则登好了'),
  });
  const due = base.steps.filter((entry) => entry.due).map((entry) => entry.step);
  const steps = (due.length ? due : base.steps.map((entry) => entry.step)).filter((s) => !step || s === step || other);
  const asking = asksPayer(base.procedure, drafts, steps, records);
  const rows = [
    ...steps.flatMap((s) => gateSteps(base.procedure, s, drafts[s], held.find((entry) => entry.step === s), stepLabel(s, base.direction), other ? name.trim() : undefined)),
    ...payerSteps(base.procedure, asking ? payer : ''),
  ];
  const wrong = steps.some((s) => stepWrong(drafts[s]) && held.find((entry) => entry.step === s)?.state !== 'release');
  const noName = other && !name.trim();
  return (
    <FormFrame icon={other ? Package : FileCheck2} title={other ? '给一批货另定' : '定等不等放行'} intro={other ? `按「${base.procedure}」清关的某一批，走另一套` : `按「${base.procedure}」清关的货，走到哪几步要等海关放行`} write={write} submit="登记规则" onClose={onClose} onSubmit={() => void write.write({ wrong: wrong || noName, steps: rows, start: startNow })}>
      {batch === true ? (
        <Slot label="哪一批" must issue={write.tried && noName ? '写上报关批次号' : undefined}>
          <input className={inputClass + ' font-mono'} placeholder="报关批次号" value={name} data-wrong={wrongMark(write.tried && noName ? 'x' : undefined)} onChange={(e) => (write.edited(), setName(e.target.value))} />
          <Hint>写明的那几步照这里的，没写的照旧</Hint>
        </Slot>
      ) : null}
      <StepsField steps={steps} direction={base.direction} held={held} drafts={drafts} units={units} tried={write.tried} onChange={(value) => (write.edited(), setDrafts(value))} />
      {asking ? <PayerField value={payer} onChange={(value) => (write.edited(), setPayer(value))} /> : null}
      <Hint>登了就不能改：之前按它放过、卡住的货都照着当时那一条</Hint>
    </FormFrame>
  );
}

export function ReadingForm({ area, side, book, onDirty, onClose, onDone }: CustomsFormProps & { area: JurisdictionEntry; side: string }) {
  const [base] = useState(area);
  const [initial] = useState(() => Object.fromEntries(resultLayers.map((layer) => [layer, base.readings[layer].all.length ? shown(base.readings[layer]).rule : ''])) as Record<ResultLayer, string>);
  const [rules, setRules] = useState(initial);
  const [apart, setApart] = useState(() => new Set(Object.values(initial)).size > 1);
  const [start, setStart] = useState<Start>(startNow);
  const known = distinct(book.records.readings.map((row) => row.rule));
  const steps = readingSteps({ jurisdictions: new Map([[base.code, base]]) }, base.code, rules);
  const write = useCustomsWrite({ unsaved: !same(rules, initial) || start.mode === 'at', onDirty, onDone: () => onDone(rowKey('reading', side, base.code), '回执读法登好了') });
  const late = startTrouble(start, steps);
  const none = Object.values(rules).every((rule) => !rule.trim());
  const patch = (change: Partial<Record<ResultLayer, string>>) => (write.edited(), setRules((now) => ({ ...now, ...change })));
  return (
    <FormFrame icon={Inbox} title="定海关回执怎么读" intro={`${base.code} 回来的结果照哪份说明认`} write={write} submit="登记读法" onClose={onClose} onSubmit={() => void write.write({ wrong: none || !!late, steps, start })}>
      <Slot label="六种回执" as="div">
        <Choice
          label="六种回执"
          options={[
            { value: 'one', label: '照同一份' },
            { value: 'each', label: '分开定' },
          ]}
          value={apart ? 'each' : 'one'}
          onChange={(value) => {
            setApart(value === 'each');
            if (value === 'one') patch(Object.fromEntries(resultLayers.map((layer) => [layer, rules.RELEASE_RESULT || Object.values(rules).find(Boolean) || ''])));
          }}
        />
      </Slot>
      {apart ? (
        resultLayers.map((layer) => (
          <Slot key={layer} label={labelFor(layer)}>
            <KnownInput id={'reading ' + layer} label={labelFor(layer)} known={known} value={rules[layer]} wrong={write.tried && none} onChange={(value) => patch({ [layer]: value })} />
          </Slot>
        ))
      ) : (
        <Slot label="照哪份说明" must issue={write.tried && none ? '写上说明的编号或名称' : undefined}>
          <KnownInput id="reading" label="照哪份说明" known={known} placeholder="说明的编号或名称" value={rules.RELEASE_RESULT} wrong={write.tried && none} onChange={(value) => patch(Object.fromEntries(resultLayers.map((layer) => [layer, value])))} />
        </Slot>
      )}
      <StartField value={start} issue={write.tried ? late : ''} hint="按回执上写的发生时间找，要认得出以前的回执就定早一点" onChange={(value) => (write.edited(), setStart(value))} />
    </FormFrame>
  );
}

export function CoverageForm({ area, side, book, countries, groups, onDirty, onClose, onDone }: CustomsFormProps & { area: JurisdictionEntry; side: string }) {
  const [base] = useState(area);
  // 还没有一版在用的，补的这一版从最早有货走的那天算起，不问时间：规则已经在算了。
  const [since] = useState(base.now ? undefined : book.since);
  const [initial] = useState(() => ({ countries: [...(base.all[0]?.countries ?? [])], basis: base.now ? '' : (base.all[0]?.basis ?? '') }));
  const [draft, setDraft] = useState(initial);
  const [start, setStart] = useState<Start>(startNow);
  const changed = !same([...draft.countries].sort(), [...initial.countries].sort());
  const steps = changed || !base.now ? coverageSteps({ jurisdictions: new Map([[base.code, base]]), since }, base.code, draft.countries, draft.basis) : [];
  const write = useCustomsWrite({ unsaved: !same(draft, initial) || start.mode === 'at', onDirty, onDone: () => onDone(rowKey('reading', side, base.code), '登好了') });
  const patch = (change: Partial<typeof draft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const late = base.now ? startTrouble(start, steps) : undefined;
  const see = write.tried ? { countries: draft.countries.length ? undefined : '至少选一个国家', basis: draft.basis.trim() ? undefined : '写上依据哪份文件或公告' } : {};
  return (
    <FormFrame icon={Globe2} title={base.now ? '改管哪些国家' : '写上管哪些国家'} intro={`${base.code} 的清关规则用在哪几国的货上`} write={write} submit={base.now ? '登记改动' : '登记'} onClose={onClose} onSubmit={() => void write.write({ wrong: !draft.countries.length || !draft.basis.trim() || !!late, steps, start })}>
      <Slot label="管哪些国家" must as="div" issue={see.countries}>
        <CountriesField chosen={draft.countries} wrong={!!see.countries} {...{ countries, groups }} onChange={(value) => patch({ countries: value })} />
      </Slot>
      <Slot label="依据" must issue={see.basis}>
        <input className={inputClass} value={draft.basis} data-wrong={wrongMark(see.basis)} onChange={(e) => patch({ basis: e.target.value })} />
      </Slot>
      {base.now ? (
        <StartField value={start} issue={write.tried ? late : ''} hint={startHint(latest(base))} onChange={(value) => (write.edited(), setStart(value))} />
      ) : (
        <Hint>
          {since ? `从 ${momentText(since)} 有网点那天算起，已经走过的货也认得出` : '从现在算起'}
          {base.next ? `；${momentText(base.next.appliesFrom)} 起换成排着的那一版` : ''}
        </Hint>
      )}
    </FormFrame>
  );
}

export function ZoneForm({ nodes, country = '', book, enabled, countries, onDirty, onClose, onDone }: CustomsFormProps & { nodes: readonly string[]; country?: string }) {
  const [initial] = useState({ nodes: [...nodes], country });
  const [draft, setDraft] = useState(initial);
  const [start, setStart] = useState<Start>(startNow);
  // 打开时各网点归在哪、哪一版在用定下来：登到一半册子会重读，照谁改的不能跟着变。
  const [all] = useState<readonly NodeEntry[]>(book.nodes);
  const picked = all.filter((node) => draft.nodes.includes(node.code));
  const steps = draft.country ? zoneSteps(picked, draft.country) : [];
  const moving = steps.filter((step) => !step.versioned?.at);
  const write = useCustomsWrite({
    unsaved: !same(draft, initial) || start.mode === 'at',
    onDirty,
    onDone: () => onDone(rowKey('node', '', draft.nodes[0]), `${picked.length > 1 ? `${picked.length} 个网点` : `「${picked[0]?.name}」`}归到了${countryLabel(draft.country)}`),
  });
  const patch = (change: Partial<typeof draft>) => (write.edited(), setDraft((now) => ({ ...now, ...change })));
  const late = startTrouble(start, steps);
  const near = [...enabled, ...countries.filter((c) => !enabled.some((e) => e.value === c.value))];
  const see = write.tried ? { nodes: draft.nodes.length ? undefined : '选上网点', country: draft.country ? undefined : '选一个国家' } : {};
  return (
    <FormFrame icon={Warehouse} title="网点归到国家" intro="货到了哪个网点就算进了哪一国，清关单管到哪几步照这个认" write={write} submit="登记" onClose={onClose} onSubmit={() => void write.write({ wrong: !draft.nodes.length || !draft.country || !!late, steps, start })}>
      <Slot label="哪几个网点" must as="div" issue={see.nodes}>
        <span className="block" data-wrong={wrongMark(see.nodes)}>
          <ManyField label="加一个网点" options={all.map((node) => ({ value: node.code, label: node.name === node.code ? node.code : `${node.name}（${node.code}）` }))} chosen={draft.nodes} nameOf={(code) => all.find((node) => node.code === code)?.name ?? code} add="加一个网点" onChange={(value) => patch({ nodes: value })} />
        </span>
      </Slot>
      <Slot label="归到哪个国家" must as="div" issue={see.country}>
        <span className="block" data-wrong={wrongMark(see.country)}>
          <SearchableSelect ariaLabel="归到哪个国家" options={near} value={draft.country} onChange={(value) => patch({ country: value })} />
        </span>
      </Slot>
      {moving.length ? (
        <StartField label="从何时起改" value={start} issue={write.tried ? late : ''} hint="在这之前走过的货仍按原来的国家认" onChange={(value) => (write.edited(), setStart(value))} />
      ) : (
        <Hint>从网点起用那天算起，已经走过的货也认得出在哪国</Hint>
      )}
    </FormFrame>
  );
}
