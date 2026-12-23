// 「清关设置」左边那两棵树：哪一国、出口还是进口底下摆口岸、清关方式和回执；网点按归在哪国摆。
import type { PointerEvent } from 'react';
import { Anchor, FileCheck2, Inbox, Package, Warehouse, type LucideIcon } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { countryLabel } from '../refdata-names';
import { dayText } from '../party/party-network';
import { Two } from '../party/party-workspace-parts';
import { Quiet, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from '../party/WorkspaceTree';
import { guardedSteps, shown, stepLabel, type StepEntry, type Versions } from './customs-book';
import { directionLabel, readingCount, sideTitle, standingWords, type CustomsRow, type CustomsShow } from './customs-tree';

// 每一档都按「名称列、行尾、各列加间隔」算过放得下，不横着滚。
const columnsAt = (show: CustomsShow, width: number): TreeColumn[] =>
  show === 'sides'
    ? guardedSteps.map((step) => ({ key: step, header: stepLabel(step), width: width >= 1000 ? 124 : width >= 860 ? 96 : 78 }))
    : [
        { key: 'since', header: '从哪天起', width: width >= 850 ? 160 : 130 },
        { key: 'used', header: '有没有线路经过', width: width >= 850 ? 180 : 130 },
      ];

export const weightText = (step: StepEntry) => (step.weight && !step.weight.notAPrecondition ? `毛重差 ${step.weight.maxDelta} ${step.weight.unit} 以内` : '');
export const dutyText = (step: StepEntry) => (step.duty && !step.duty.notAPrecondition ? '税费对得上' : '');
/** 一步在格子里怎么写。 */
export function stepWords(step: StepEntry): { first: string; second: string; tone: 'plain' | 'quiet' | 'warn' } {
  if (step.state === 'open') return { first: '不用等', second: '', tone: 'quiet' };
  if (step.state === 'release') return { first: '等放行', second: [dutyText(step), weightText(step)].filter(Boolean).join('，'), tone: 'plain' };
  if (step.state === 'partial') return { first: '等放行', second: '规则没定全', tone: step.due ? 'warn' : 'quiet' };
  return step.due ? { first: '没定', second: '', tone: 'warn' } : { first: '', second: '', tone: 'quiet' };
}
/** 还没起用、已经不用了的写一句；在用的不写。 */
export function usableNote(held: Versions<{ appliesFrom: string }>): string {
  if (held.now) return '';
  return held.next ? `${dayText(held.next.appliesFrom)} 起用` : held.all.length ? '不用了' : '还没登';
}

export function CustomsTree({
  show,
  rows,
  width,
  nextOf,
  verdictAt,
  lift,
  ...rest
}: TreeStage & {
  show: CustomsShow;
  rows: readonly CustomsRow[];
  width: number;
  current: string | null;
  selected: string | null;
  nextOf: (row: CustomsRow) => NextStep | null;
  /** 正拖着一个网点压在这一行上。 */
  verdictAt: (key: string) => string | undefined;
  /** 网点拿得起来：放到哪个国家上就归到哪国。 */
  lift: ((node: string) => { start: (event: PointerEvent) => void; held: boolean }) | null;
  onPick: (row: CustomsRow) => void;
  onToggle: (row: CustomsRow) => void;
  onMenu: (row: CustomsRow, x: number, y: number) => void;
}) {
  const Line = ({ icon: Icon, first, second }: { icon: LucideIcon; first: string; second?: string }) => (
    <span className="flex min-w-0 items-center gap-2">
      <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
      <Two first={first} second={second} title={[first, second].filter(Boolean).join('\n')} />
    </span>
  );
  const steps = (held: readonly StepEntry[]) => (column: string) => {
    const step = held.find((entry) => entry.step === column);
    if (!step) return null;
    const words = stepWords(step);
    return (
      <span className="block min-w-0" title={[words.first, words.second].filter(Boolean).join('，') || undefined}>
        <span className={'block truncate type-body ' + (words.tone === 'warn' ? 'text-[color:var(--ds-status-warning-fg)]' : words.tone === 'quiet' ? 'text-idpxyz-breadcrumb' : 'text-idpxyz-text')}>{words.first}</span>
        {words.second ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{words.second}</span> : null}
      </span>
    );
  };
  const Words = ({ text, warn }: { text: string; warn?: string }) => (
    <span className="block truncate type-body text-idpxyz-text" title={[text, warn].filter(Boolean).join('，')}>
      {text}
      {warn ? <span className="text-[color:var(--ds-status-warning-fg)]">{text ? ' · ' : ''}{warn}</span> : null}
    </span>
  );
  const look = (row: CustomsRow): LineLook => {
    const base = { selectable: true, next: nextOf(row) };
    switch (row.kind) {
      case 'side': {
        const state = standingWords(row.side);
        return {
          ...base,
          kind: 'group',
          folds: true,
          name: (
            <b className="block truncate font-semibold text-idpxyz-textBright" title={sideTitle(row.side)}>
              {sideTitle(row.side)}
            </b>
          ),
          words: (
            <span className="flex min-w-0 items-center gap-2" title={state.note || undefined}>
              <StatusPill label={state.label} tone={state.tone} />
              {state.note ? <span className="min-w-0 truncate type-body text-idpxyz-text">{state.note}</span> : null}
            </span>
          ),
        };
      }
      case 'port': {
        const { port, path, side } = row;
        const off = usableNote(port) || (path ? usableNote(path) : '');
        return {
          ...base,
          kind: 'agreement',
          marks: { 'data-past': off === '不用了' ? '' : undefined },
          name: <Line icon={Anchor} first={port.name} second={port.name === port.code ? undefined : port.code} />,
          words: <Words text={path ? `按 ${shown(path).declarationMode} 申报` : ''} warn={off || (path ? '' : `没有${directionLabel(side.direction)}的申报路径`)} />,
        };
      }
      case 'procedure': {
        const { procedure } = row;
        const name = <Line icon={FileCheck2} first={procedure.procedure} second={procedure.jurisdiction || undefined} />;
        if (!procedure.required) {
          const stops = row.side.problems.some((problem) => problem.at === 'procedure:' + procedure.key && problem.kind === 'case');
          return { ...base, kind: 'agreement', name, words: <Words text={procedure.direction === 'IMPORT' ? '不用立清关单，各步都不用等' : '不用立清关单'} warn={stops ? '货到离境还是会停住' : undefined} /> };
        }
        if (procedure.loose) return { ...base, kind: 'agreement', name, words: <Words text="" warn="登了放行规则，还没定要不要立清关单" /> };
        return { ...base, kind: 'agreement', spaced: true, name, cell: steps(procedure.steps) };
      }
      case 'batch':
        return { ...base, kind: 'part', name: <Line icon={Package} first={row.batch.batch} second="这一批另定" />, cell: steps(row.batch.steps) };
      case 'reading': {
        const count = readingCount(row.area);
        const release = row.area.readings.RELEASE_RESULT;
        return {
          ...base,
          kind: 'agreement',
          name: <Line icon={Inbox} first="海关回执" second={row.area.code} />,
          words: <Words text={count === 6 ? '六种回执都定了照哪份说明读' : count ? `六种回执定了 ${count} 种` : ''} warn={release.now ? '' : release.next ? `放行结果的读法 ${dayText(release.next.appliesFrom)} 才起用` : '放行结果还没定照哪份说明读'} />,
        };
      }
      case 'country':
        return {
          ...base,
          selectable: false,
          kind: 'group',
          folds: true,
          marks: { 'data-place': row.key },
          drop: verdictAt(row.key),
          name: <b className="block truncate font-semibold text-idpxyz-textBright">{row.country ? countryLabel(row.country) : '没归到国家'}</b>,
          words: <span className={'block truncate type-body ' + (row.country ? 'text-idpxyz-breadcrumb' : 'text-[color:var(--ds-status-warning-fg)]')}>{row.country ? (row.nodes.length ? `${row.nodes.length} 个网点` : lift ? '还没有网点，可以拖过来' : '还没有网点') : `${row.nodes.length} 个网点，货到了那里认不出在哪国`}</span>,
        };
      case 'node': {
        const { node } = row;
        const written = node.zone.now?.zone;
        return {
          ...base,
          kind: 'agreement',
          marks: { 'data-place': row.key },
          lift: lift?.(node.code),
          name: <Line icon={Warehouse} first={node.name} second={node.name === node.code ? undefined : node.code} />,
          cell: (column) =>
            column === 'since' ? (
              <Two first={node.zone.now ? dayText(node.zone.now.appliesFrom) : ''} second={node.zone.next ? `${dayText(node.zone.next.appliesFrom)} 起归 ${countryLabel(node.zone.next.zone)}` : written && !node.country ? `写的是「${written}」，不是国家码` : ''} />
            ) : (
              <Quiet>{node.used ? '有' : '没有'}</Quiet>
            ),
        };
      }
    }
  };
  return (
    <WorkspaceTree
      {...rest}
      label={show === 'sides' ? '各国清关' : '网点归在哪国'}
      heading={show === 'sides' ? '国家和方向' : '国家和网点'}
      nameWidth={270}
      endWidth={104}
      rows={rows}
      columns={columnsAt(show, width)}
      look={look}
    />
  );
}
