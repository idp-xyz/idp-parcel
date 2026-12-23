// 「追踪规则」的右栏：一种动态归成哪个状态、一个状态收了哪几种动态、一种异常在四种把握下怎么处理。
import { Milestone, Radio, Siren } from 'lucide-react';
import { labelFor } from '../../vocabulary/status';
import { Frame, Part, type SheetProps } from '../customs/CustomsSheets';
import { Choice } from '../network/network-fields';
import { linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { technicalRows } from '../settlement/ops-ui';
import type { ConflictSignalRuleRecord, MilestoneMappingCatalogueRecord } from './catalogue-api';
import { spanText, type Held } from './rule-draft';
import { Was, WordInput } from './RuleForm';
import { confidencesOf, confidenceWords, factOf, factWords, handlingKey, handlingWords, isSelfReported, mappingOf, outcomes, outcomeWords, signalWords, sourceWords, statuses, teamsOf, type Handling } from './tracking-rules';

const listClass = 'm-0 list-none space-y-1 p-0';

export function FactSheet({ fact, status, was, needed, versions, onPlace, ...rest }: SheetProps & { fact: string; status: string; was?: string; needed: boolean; versions: readonly MilestoneMappingCatalogueRecord[]; onPlace: ((status: string) => void) | null }) {
  const { source, kind } = factOf(fact);
  const past = [...versions].sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom)).map((version) => ({ version, status: mappingOf(version).get(fact) }));
  return (
    <Frame icon={Radio} title={factWords(fact)} intro={`${sourceWords(fact)}报上来的`} {...rest}>
      <Part title="归成哪个状态">
        {onPlace ? (
          <div role="radiogroup" aria-label="归成哪个状态" className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {[...new Set<string>([...statuses, ...(status ? [status] : []), ''])].map((each) => (
              <button
                key={each}
                type="button"
                role="radio"
                aria-checked={each === status}
                className={'truncate rounded border px-2 py-1.5 text-left type-body ' + (each === status ? 'border-idpxyz-accent bg-idpxyz-activeItem font-semibold text-idpxyz-textBright' : 'border-idpxyz-border text-idpxyz-text hover:border-idpxyz-accent')}
                onClick={() => each !== status && onPlace(each)}
              >
                {each ? labelFor(each) : '不归类'}
              </button>
            ))}
          </div>
        ) : (
          <p>{status ? labelFor(status) : '没归类'}</p>
        )}
        {was === undefined ? null : <Was>原来：{was ? labelFor(was) : '没归类'}，登记以后才算数</Was>}
        {status ? null : <p className={needed ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-breadcrumb'}>没归类的，报上来也不改客户看到的状态{needed ? '，货走到哪一步就看不出来了' : ''}。</p>}
      </Part>
      {past.length ? (
        <Part title="各版怎么归的">
          <ul className={listClass}>
            {past.map(({ version, status: then }) => (
              <li key={version.version}>
                {then ? labelFor(then) : '没归类'}
                <span className="ml-2 text-idpxyz-breadcrumb">
                  {version.version}，{spanText(version.effectiveFrom, version.effectiveTo)}
                </span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      <TechnicalDetails rows={technicalRows([{ label: '环节码', value: source }, { label: '动态类型码', value: kind }, { label: '状态码', value: status }])} />
    </Frame>
  );
}

export function StatusSheet({ status, facts, loose, onPlace, onOpen, ...rest }: SheetProps & { status: string; facts: readonly string[]; /** 还没归类的，能加进来的。 */ loose: readonly string[]; onPlace: ((fact: string, status: string) => void) | null; onOpen: (fact: string) => void }) {
  return (
    <Frame icon={Milestone} title={status ? labelFor(status) : '没归类的动态'} intro={status ? '客户看到的物流状态' : '报上来也不改客户看到的状态'} {...rest}>
      <Part title={status ? '报上来哪些动态，就显示这个状态' : '有哪些'}>
        {facts.length ? (
          <ul className={listClass}>
            {facts.map((fact) => (
              <li key={fact}>
                <button type="button" className={linkClass} onClick={() => onOpen(fact)}>
                  {factWords(fact)}
                </button>
                <span className="ml-2 text-idpxyz-breadcrumb">{sourceWords(fact)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">{status ? '还没有。客户不会看到这个状态。' : '都归好了'}</p>
        )}
      </Part>
      {status && onPlace && loose.length ? (
        <Slot label="再归一种进来" as="div">
          <SearchableSelect key={loose.length} ariaLabel="再归一种进来" options={loose.map((fact) => ({ value: fact, label: `${factWords(fact)}（${sourceWords(fact)}）` }))} value="" emptyLabel="选一种动态" onChange={(fact) => fact && onPlace(fact, status)} />
        </Slot>
      ) : null}
      {status ? <TechnicalDetails rows={technicalRows([{ label: '状态码', value: status }])} /> : null}
    </Frame>
  );
}

/** 一种异常：四种把握各怎么处理；系统自己会报的，再看它开着没有。 */
export function SignalSheet({
  signal,
  triage,
  held,
  teamKnown,
  inUse,
  rule,
  focus,
  onHandle,
  ...rest
}: SheetProps & { signal: string; triage: Held<Handling>; held: Held<Handling>; teamKnown: boolean; /** 有一版在用：没定的那几格有人看；一版都没有的，来了不立案。 */ inUse: boolean; rule?: ConflictSignalRuleRecord; /** 点了哪一种把握过来的：光标落在它的团队上。 */ focus?: string; onHandle: ((confidence: string, handling: Handling | null) => void) | null }) {
  const teams = teamsOf(triage);
  return (
    <Frame icon={Siren} title={signalWords(signal)} intro={isSelfReported(signal) ? '系统发现了会自己报' : '由人登记，或外部系统报进来'} {...rest}>
      {isSelfReported(signal) ? (
        <Part title="系统自己报吗">
          <p className={rule ? '' : 'text-[color:var(--ds-status-warning-fg)]'}>
            {rule
              ? `开着，报上来算「${confidenceWords(rule.confidence)}」${rule.signalKind === signal ? '' : `，记成「${signalWords(rule.signalKind)}」`}。`
              : signal === 'SOURCE_FACT_CONFLICT'
                ? '还没开。几方报的动态对不上时，不会有人知道。'
                : '还没开。放行检查拦下的货停在那里，不会有人知道。'}
          </p>
        </Part>
      ) : null}
      {confidencesOf(held, signal).map((confidence) => {
        const key = handlingKey(signal, confidence);
        const now = triage.get(key);
        const before = held.get(key);
        const edited = handlingWords(now) !== handlingWords(before);
        return (
          <Part key={confidence} title={confidenceWords(confidence)}>
            {onHandle ? (
              <span className="block space-y-2">
                <Choice
                  label={`${confidenceWords(confidence)}时怎么处理`}
                  options={outcomes.map((outcome) => ({ value: outcome as string, label: outcomeWords[outcome] }))}
                  value={now?.outcome ?? ''}
                  onChange={(outcome) => onHandle(confidence, { outcome, ...(outcome === 'AUTO_ESTABLISH' && (now?.team || teams[0]) ? { team: now?.team || teams[0] } : {}) })}
                />
                {now?.outcome === 'AUTO_ESTABLISH' ? <WordInput id={`team-${confidence}`} label="案件交给哪个团队" missing="自动立案要写明交给谁" placeholder="如 异常处理组" value={now.team ?? ''} known={teams} autoFocus={focus === confidence} onChange={(team) => onHandle(confidence, { outcome: 'AUTO_ESTABLISH', ...(team ? { team } : {}) })} /> : null}
              </span>
            ) : (
              <p>{handlingWords(now, teamKnown)}</p>
            )}
            {now ? null : <Hint>{inUse ? '没定的，来了先由人看' : '还没有一版在用，来了不会立案'}</Hint>}
            {edited ? <Was>原来：{handlingWords(before, teamKnown)}，登记以后才算数</Was> : null}
          </Part>
        );
      })}
      <TechnicalDetails rows={technicalRows([{ label: '异常码', value: signal }, { label: '自动报的规则', value: rule?.version }])} />
    </Frame>
  );
}
