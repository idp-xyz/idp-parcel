// 「清关设置」右栏里只看的那几张：一侧还差什么、一个口岸、一种清关方式、一个辖区的回执读法、一个网点归在哪国。
import type { ReactNode } from 'react';
import { Anchor, CircleAlert, FileCheck2, Globe2, Inbox, Warehouse, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { labelFor } from '../../vocabulary/status';
import { rangeText, momentText } from '../network/network-fields';
import type { OperatorNames } from '../operator-access/operator-names';
import { DetailRow } from '../party/detail-primitives';
import { linkClass, Sheet } from '../party/party-workspace-parts';
import { countryLabel } from '../refdata-names';
import { technicalRows } from '../settlement/ops-ui';
import { operatorWords } from '../settlement/supplier-bills';
import { openPaths, resultLayers, shown, stepLabel, type Direction, type JurisdictionEntry, type NodeEntry, type PathEntry, type PortEntry, type Problem, type ProcedureEntry, type SideEntry, type StepEntry } from './customs-book';
import { directionLabel, rowKey, sideTitle, standingWords } from './customs-tree';
import { stepWords, usableNote } from './CustomsTree';

export interface SheetAction {
  label: string;
  title?: string;
  /** 平时该先办的那一枚。 */
  main?: boolean;
  run: () => void;
}
export interface SheetProps {
  actions: readonly SheetAction[];
  onClose: () => void;
}

export function Frame({ icon, title, intro, actions, onClose, children }: SheetProps & { icon: LucideIcon; title: string; intro: ReactNode; children: ReactNode }) {
  return (
    <>
      <Sheet {...{ icon, title, intro, onClose }}>
        <div className="space-y-5 pb-5 type-body text-idpxyz-text">{children}</div>
      </Sheet>
      {actions.length ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-idpxyz-border px-5 py-3">
          {actions.map((a) => (
            <Button key={a.label} type="button" size="sm" variant={a.main ? 'default' : 'outline'} className={a.main ? primaryActionClass : ''} title={a.title} onClick={a.run}>
              {a.label}
            </Button>
          ))}
        </div>
      ) : null}
    </>
  );
}
export const Part = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-2">
    <h3 className="type-value font-semibold text-idpxyz-textBright">{title}</h3>
    {children}
  </section>
);
const Open = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <button type="button" className={linkClass + ' !whitespace-normal text-left'} onClick={onClick}>
    {label}
  </button>
);
/** 登过的各版，在用的标出来；只有一版的不列。 */
function History<Row extends { appliesFrom: string; appliesUntil?: string }>({ rows, now, textOf }: { rows: readonly Row[]; now?: Row; textOf: (row: Row) => string }) {
  if (rows.length < 2) return null;
  return (
    <Part title="登过的各版">
      <ul className="space-y-1.5">
        {rows.map((row) => (
          <li key={row.appliesFrom} className="flex items-start justify-between gap-3">
            <span className="min-w-0">
              {textOf(row)}
              <span className="block text-idpxyz-breadcrumb">{rangeText(row.appliesFrom, row.appliesUntil)}</span>
            </span>
            {row === now ? <StatusPill label="在用" tone="good" /> : null}
          </li>
        ))}
      </ul>
    </Part>
  );
}
function Problems({ problems, fixOf }: { problems: readonly Problem[]; fixOf: (problem: Problem) => { label: string; run: () => void } | null }) {
  return problems.length ? (
    <ul className="space-y-2">
      {problems.map((problem) => {
        const fix = fixOf(problem);
        return (
          <li key={problem.say} role="status" className="flex items-start gap-2 rounded-lg border border-[color:var(--ds-status-warning-border)] px-3 py-2">
            <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-warning-fg)]" />
            <span className="min-w-0 flex-1">{problem.say}</span>
            {fix ? (
              <Button type="button" size="sm" variant="outline" onClick={fix.run}>
                {fix.label}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  ) : null;
}

export function SideSheet({ side, fixOf, onOpen, ...rest }: SheetProps & { side: SideEntry; fixOf: (problem: Problem) => { label: string; run: () => void } | null; onOpen: (key: string) => void }) {
  const state = standingWords(side);
  const open = openPaths(side);
  return (
    <Frame icon={Globe2} title={sideTitle(side)} intro={side.used ? '有在用的线路从这里过' : '现在没有线路从这里过'} {...rest}>
      <StatusPill label={state.label} tone={state.tone} />
      <Problems problems={side.problems} fixOf={fixOf} />
      <Part title="从哪里过关">
        {open.length ? (
          <ul className="space-y-1">
            {open.map((path) => (
              <li key={path.code}>
                <Open label={`${side.ports.find((port) => port.code === path.port)?.name ?? path.port}，按 ${shown(path).declarationMode} 申报`} onClick={() => onOpen(rowKey('port', side.key, path.port, path.code))} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">没有能走的口岸和申报路径</p>
        )}
      </Part>
      <Part title="按哪种方式清关">
        {side.procedures.length ? (
          <ul className="space-y-2">
            {side.procedures.map((entry) => (
              <li key={entry.key}>
                <Open label={entry.procedure} onClick={() => onOpen(rowKey('procedure', side.key, entry.key))} />
                <span className="block text-idpxyz-breadcrumb">{entry.required ? stepsText(entry) : '不用立清关单'}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">还没定要不要立清关单</p>
        )}
      </Part>
    </Frame>
  );
}
const stepsText = ({ steps, direction }: ProcedureEntry) =>
  steps
    .filter((step) => step.due || step.gate)
    .map((step) => `${stepLabel(step.step, direction)}${stepWords(step).first}`)
    .join('，');

export function PortSheet({ port, path, onEditPath, ...rest }: SheetProps & { port: PortEntry; path?: string; onEditPath: ((path: PathEntry) => void) | null }) {
  const note = usableNote(port);
  const paths = [...port.paths].sort((a, b) => Number(b.code === path) - Number(a.code === path));
  return (
    <Frame icon={Anchor} title={port.name} intro={port.all.length ? (port.country ? countryLabel(port.country) : '没写在哪国，经它的货过不了关') : '申报路径写了它，口岸还没登'} {...rest}>
      {note ? <StatusPill label={note} tone={port.next ? 'info' : 'warn'} /> : null}
      <Part title="在这里怎么申报">
        {paths.length ? (
          <ul className="space-y-3">
            {paths.map((entry) => (
              <li key={entry.code} className="flex items-start justify-between gap-3">
                <span className="min-w-0">
                  {directionLabel(entry.direction)}，按 {shown(entry).declarationMode} 申报
                  <span className="block text-idpxyz-breadcrumb">
                    {entry.code}
                    {usableNote(entry) ? `，${usableNote(entry)}` : `，${rangeText(entry.now?.appliesFrom, entry.now?.appliesUntil)}`}
                  </span>
                </span>
                {onEditPath ? (
                  <Button type="button" size="sm" variant="outline" onClick={() => onEditPath(entry)}>
                    改
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-idpxyz-breadcrumb">还没有申报路径，货从这里过不了</p>
        )}
      </Part>
      <History rows={port.all} now={port.now} textOf={(row) => `${row.displayName ?? row.port}，${row.country ? countryLabel(row.country) : '没写国家'}`} />
      <TechnicalDetails title="编码与时间" rows={technicalRows([{ label: '口岸编码', value: port.code }, { label: '从何时起用', value: port.now ? momentText(port.now.appliesFrom) : undefined }])} />
    </Frame>
  );
}

function StepLine({ step, direction }: { step: StepEntry; direction: Direction }) {
  const { duty, weight, gate } = step;
  return (
    <li className="space-y-0.5">
      <b className="font-semibold text-idpxyz-textBright">{stepLabel(step.step, direction)}</b>
      <span className={'ml-2 ' + (stepWords(step).tone === 'warn' ? 'text-[color:var(--ds-status-warning-fg)]' : '')}>{stepWords(step).first || '走不到这一步'}</span>
      {gate && !gate.notGuarded ? (
        <span className="block">
          {duty ? (duty.notAPrecondition ? '不看税费' : `税费要${duty.acceptCoverage.map((code) => labelFor(code, 'duty-coverage')).join('或')}、${duty.acceptDelta.map((code) => labelFor(code)).join('或')}、${duty.acceptValidity.map((code) => labelFor(code)).join('或')}`) : '还没定看不看税费'}
          ；{weight ? (weight.notAPrecondition ? '不比毛重' : `实测和申报的毛重最多差 ${weight.maxDelta} ${weight.unit}`) : '还没定比不比毛重'}
        </span>
      ) : null}
      {gate?.findings.map((finding) => (
        <span key={finding.precondition} className="block">
          {finding.precondition}：{labelFor(finding.state)}
        </span>
      ))}
    </li>
  );
}
const recordsOf = (steps: readonly StepEntry[], direction: Direction, names: OperatorNames, batch = '') =>
  steps.flatMap(({ step, gate, duty, weight }) => {
    const who = (duty ?? weight)?.registeredBy;
    return gate ? [{ label: [batch, stepLabel(step, direction)].filter(Boolean).join(' '), value: [momentText(gate.registeredAt), who ? operatorWords(who, names) : ''].filter(Boolean).join('，') }] : [];
  });
export function ProcedureSheet({ entry, batch, area, payer, names, problems, fixOf, ...rest }: SheetProps & { entry: ProcedureEntry; batch?: string; area?: JurisdictionEntry; payer?: boolean; names: OperatorNames; problems: readonly Problem[]; fixOf: (problem: Problem) => { label: string; run: () => void } | null }) {
  const own = batch ? entry.batches.filter((b) => b.batch === batch) : entry.batches;
  const steps = entry.steps.filter((step) => step.due || step.gate);
  return (
    <Frame icon={FileCheck2} title={entry.procedure} intro={entry.loose ? '登了放行规则，还没定要不要立清关单' : `${directionLabel(entry.direction)}，${entry.required ? '要立清关单' : '不用立清关单'}`} {...rest}>
      <Problems problems={problems} fixOf={fixOf} />
      {entry.loose ? null : (
        <dl className="space-y-2.5">
          <DetailRow label="归哪个海关管">{entry.jurisdiction}</DetailRow>
          <DetailRow label="用在哪些国家">{area?.countries.length ? area.countries.map((code) => countryLabel(code)).join('、') : '没写，每一国都会列出来让人核对'}</DetailRow>
          <DetailRow label="依据">{entry.basis}</DetailRow>
          {payer === undefined ? null : <DetailRow label="付税费的流水">{payer ? '必须写明是谁付的' : '不用写明是谁付的'}</DetailRow>}
        </dl>
      )}
      {entry.required && !batch ? (
        <Part title="货走到哪几步要等放行">
          <ul className="space-y-3">
            {steps.map((step) => (
              <StepLine key={step.step} step={step} direction={entry.direction} />
            ))}
          </ul>
        </Part>
      ) : null}
      {own.map((b) => (
        <Part key={b.batch} title={`${b.batch} 这一批另定`}>
          <ul className="space-y-3">
            {b.steps.map((step) => (
              <StepLine key={step.step} step={step} direction={entry.direction} />
            ))}
          </ul>
        </Part>
      ))}
      <p className="text-idpxyz-breadcrumb">这里登过的都不能改：之前放过、卡住的货都照着当时那一条。</p>
      <TechnicalDetails title="谁什么时候登的" rows={technicalRows([...(batch ? [] : recordsOf(steps, entry.direction, names)), ...own.flatMap((b) => recordsOf(b.steps, entry.direction, names, b.batch))])} />
    </Frame>
  );
}

export function AreaSheet({ area, names, ...rest }: SheetProps & { area: JurisdictionEntry; names: OperatorNames }) {
  const rows = resultLayers.flatMap((layer) => area.readings[layer].all.map((row) => ({ ...row, layer })));
  return (
    <Frame icon={Inbox} title="海关回执" intro={`${area.code} 回来的结果照哪份说明认`} {...rest}>
      <dl className="space-y-2.5">
        {resultLayers.map((layer) => {
          const held = area.readings[layer];
          return (
            <DetailRow key={layer} label={labelFor(layer)}>
              {held.now ? held.now.rule : held.next ? `${held.next.rule}，${usableNote(held)}` : <span className="text-[color:var(--ds-status-warning-fg)]">没定，收不进来</span>}
            </DetailRow>
          );
        })}
      </dl>
      <dl className="space-y-2.5">
        <DetailRow label="管哪些国家">
          {area.countries.length ? area.countries.map((code) => countryLabel(code)).join('、') : '没写'}
          {area.now ? (
            <span className="block text-idpxyz-breadcrumb">
              依据 {area.now.basis}，{momentText(area.now.appliesFrom)} 起{area.now.registeredBy ? `，${operatorWords(area.now.registeredBy, names)}登` : ''}
            </span>
          ) : null}
        </DetailRow>
      </dl>
      <History rows={area.all} now={area.now} textOf={(row) => row.countries.map((code) => countryLabel(code)).join('、')} />
      {rows.length > new Set(rows.map((row) => row.layer)).size ? (
        <Part title="读法登过的各版">
          <ul className="space-y-1.5">
            {rows.map((row) => (
              <li key={row.layer + row.appliesFrom}>
                {labelFor(row.layer)}：{row.rule}
                <span className="block text-idpxyz-breadcrumb">{rangeText(row.appliesFrom, row.appliesUntil)}</span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </Frame>
  );
}

export function NodeSheet({ node, names, ...rest }: SheetProps & { node: NodeEntry; names: OperatorNames }) {
  const { now, next } = node.zone;
  return (
    <Frame icon={Warehouse} title={node.name} intro={node.country ? `归在${countryLabel(node.country)}` : '没归到国家'} {...rest}>
      {node.country ? null : (
        <p role="status" className="text-[color:var(--ds-status-warning-fg)]">
          {now ? `写的是「${now.zone}」，不是国家码，` : ''}货到了这里认不出在哪国，清关单管不管得到这里说不准
        </p>
      )}
      <dl className="space-y-2.5">
        {now ? <DetailRow label="从何时起">{momentText(now.appliesFrom)}</DetailRow> : null}
        {now ? <DetailRow label="谁登的">{now.registeredBy ? operatorWords(now.registeredBy, names) : '没记'}{now.registeredAt ? `，${momentText(now.registeredAt)}` : ''}</DetailRow> : null}
        {next ? <DetailRow label="接下来">{`${momentText(next.appliesFrom)} 起归${countryLabel(next.zone)}`}</DetailRow> : null}
        <DetailRow label="有没有线路经过">{node.used ? '有' : '没有'}</DetailRow>
      </dl>
      <History rows={node.zone.all} now={now} textOf={(row) => countryLabel(row.zone)} />
      <TechnicalDetails title="编码" rows={technicalRows([{ label: '网点编码', value: node.code }])} />
    </Frame>
  );
}
