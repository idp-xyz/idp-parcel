import { StatusPill } from '../../components/StatusPill';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { draftCode, ownBarred, stageLabels, type QueueRow, type Standing } from './approval-queue';
import { dayText, untilText } from './party-network';
import { Two } from './party-workspace-parts';
import { draftPill } from './publication-draft-flow';
import type { PublicationDraftRecord } from './publication-draft-api';
import { publicationKindLabels } from './publication-summary';
import type { NameDirectory } from './ref-links';
import { Pair, toneText, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from './WorkspaceTree';

type ColumnKey = 'scope' | 'period' | 'step';
/** 窄的时候先收有效期，再收业务范围；到哪一步永远在。 */
const columnsAt = (width: number): (TreeColumn & { key: ColumnKey })[] => [
  ...(width >= 700 ? [{ key: 'scope' as const, header: '业务范围', width: width >= 1000 ? 230 : 200 }] : []),
  ...(width >= 880 ? [{ key: 'period' as const, header: '有效期', width: 150 }] : []),
  { key: 'step', header: '到哪一步', width: width >= 1000 ? 260 : width >= 560 ? 200 : 150 },
];

/** 待批的稿按轮到谁分段：等我批的、等我发布的在前，等别人的在后。 */
export function ApprovalTree({
  rows,
  count,
  width,
  names,
  person,
  standing,
  nextOf,
  ...rest
}: TreeStage & {
  rows: readonly QueueRow[];
  /** 一共几份，收着的也算。 */
  count: number;
  width: number;
  names: NameDirectory;
  person: (reference: string) => string;
  standing: Standing;
  current: string | null;
  selected: string | null;
  nextOf: (row: QueueRow) => NextStep | null;
  onPick: (row: QueueRow) => void;
  onToggle: (row: QueueRow) => void;
  onMenu: (row: QueueRow, x: number, y: number) => void;
}) {
  const columns = columnsAt(width);
  const look = (row: QueueRow): LineLook => {
    if (row.kind === 'stage')
      return {
        kind: 'group',
        selectable: false,
        name: (
          <span className="flex min-w-0 items-baseline gap-2">
            <b className="truncate font-semibold text-idpxyz-textBright">{stageLabels[row.stage]}</b>
            <span className="shrink-0 type-body text-idpxyz-breadcrumb">{row.count} 份</span>
          </span>
        ),
        words: null,
        next: null,
      };
    const { draft } = row;
    const { name } = draft.supplierSummary?.profile ?? {};
    const word = publicationKindLabels[draft.kind] ?? draft.kind;
    return {
      kind: 'draft',
      selectable: true,
      name: <Two first={name ?? draftCode(draft)} second={name ? `${word} · ${draftCode(draft)}` : word} title={[word, name, draftCode(draft)].filter(Boolean).join(' ')} />,
      cell: (column) => <Cell {...{ draft, names, person, standing }} stage={row.stage} column={column as ColumnKey} />,
      next: nextOf(row),
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      label="没发布的改动"
      nameWidth={210}
      endWidth={96}
      heading={
        <>
          改的是什么
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 份</span> : null}
        </>
      }
      {...{ rows, columns, look }}
    />
  );
}

function Cell({ draft, stage, column, names, person, standing }: { draft: PublicationDraftRecord; stage: QueueRow['stage']; column: ColumnKey; names: NameDirectory; person: (reference: string) => string; standing: Standing }) {
  if (column === 'scope') {
    const supplier = draft.supplierSummary?.supplier;
    return <Pair first={names.scopes.get(draft.scope) ?? draft.scope} second={supplier ? (names.parties.get(supplier) ?? supplier) : undefined} title={names.scopes.get(draft.scope) ?? draft.scope} />;
  }
  if (column === 'period') return <Pair first={`${dayText(draft.effectiveStartsAt)} 起`} second={untilText(draft.effectiveEndsAt)} />;
  const zone = currentDisplayTimeZone();
  const submitted = `${person(draft.submitter)} 提交`;
  const approved = draft.approver ? `${person(draft.approver)} 批准` : '批准了';
  // 列表里认得出是哪天几点就够，秒和时区在右栏。
  const at = (instant?: string) => (instant ? formatInstant(instant, { timeZone: zone }).slice(0, 16) : undefined);
  switch (stage) {
    case 'approve':
      return <Pair first={submitted} second={at(draft.submittedAt)} />;
    case 'others':
      return ownBarred(draft, standing) ? <Pair first="你提交的，要换一位同事批" second={at(draft.submittedAt)} /> : <Pair first={submitted} second={at(draft.submittedAt)} />;
    case 'revise':
      return <Pair first={<span className={toneText.warn}>退回：{draft.returnReason}</span>} second={submitted} title={draft.returnReason} />;
    case 'day':
      return <Pair first={`${dayText(draft.effectiveStartsAt)} 起才能发布`} second={approved} />;
    case 'unreadable': {
      const pill = draftPill(draft);
      return <StatusPill label={pill.label} tone={pill.tone} />;
    }
    default:
      return <Pair first={approved} second={at(draft.approvedAt)} />;
  }
}
