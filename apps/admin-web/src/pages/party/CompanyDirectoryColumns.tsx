import { AlertTriangle, Clock, Copy } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { statusToneText } from '../../components/status-tone';
import type { WorkbenchColumn } from '../../templates';
import { invalidateAnswers } from '../../query/answers';
import { CountryLabel } from '../refdata-labels';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import type { GroupLegalEntityRecord as Company, LegalEntityProfileContent } from './api';
import { CompanyLogoMark } from './CompanyLogoMark';
import { Instant, UnknownPartyName, useCopyToClipboard } from './detail-primitives';
import { identityLayerCellsOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { identityLayerAbsentNote } from './presentation';
import { legalEntityNeedsAttention } from './legal-entity-list';
import { legalEntityReadVersion, useLegalEntityRead } from './legal-entity-reads';
import { canReviseCompanyProfile } from './identity-write-entries';
import { partyAnswersDomain } from './party-writes';
import { groupedAmount } from './legal-entity-profile';
import { lastCompanyChange, type CompanySummary } from './company-directory';
import { LegalEntityProfileReminders } from './LegalEntityProfileReminders';
import type { ProfileEditRequest } from './legal-entity-profile-sections';
import { objectHash, profileEditHash } from './group-legal-entities-address';

function RegistrationCell({ row, typeNameOf }: { row: Company; typeNameOf: RegistrationNumberTypeNameOf }) {
  const cells = identityLayerCellsOf(row, typeNameOf);
  const copy = useCopyToClipboard();
  if (!cells) return <span className="text-idpxyz-breadcrumb">{identityLayerAbsentNote}</span>;
  const country = cells.country && <CountryLabel code={cells.country} />;
  if (!cells.numberCells.length) return country;
  return (
    <div className="min-w-0">
      {cells.numberCells.map(({ number, typeName }, index) => (
        <div key={index}>
          <button type="button" aria-label={'复制注册号 ' + number} title={'复制注册号 ' + number}
            className="inline-flex max-w-full items-center gap-1 font-mono text-idpxyz-text hover:text-idpxyz-accent"
            onClick={event => { event.stopPropagation(); copy('注册号', number); }}>
            <span className="truncate">{number}</span><Copy className="h-3 w-3 shrink-0 text-idpxyz-breadcrumb" aria-hidden />
          </button>
          <div className="truncate type-caption text-idpxyz-breadcrumb" title={cells.numbers}>
            {typeName}{country && <> · {country}</>}
          </div>
        </div>
      ))}
    </div>
  );
}

function LatestChange({ row, operator }: { row: Company; operator?: boolean }) {
  const version = legalEntityReadVersion(row);
  const { answer: identity } = useLegalEntityRead('identityRevisions', row.legalEntityId, version);
  const { answer: profile } = useLegalEntityRead('profileRevisions', row.legalEntityId, version);
  if (!identity || !profile) return <>…</>;
  if (identity.kind !== 'outcome' || profile.kind !== 'outcome' ||
    identity.body.legalEntityId !== row.legalEntityId || profile.body.legalEntityId !== row.legalEntityId) return <>无法读取</>;
  const last = lastCompanyChange([...identity.body.revisions, ...profile.body.revisions], row.legalEntityId);
  if (!last) return <>—</>;
  return operator ? <Operator id={last.registeredBy} /> : <Instant value={last.registeredAt} />;
}

function Operator({ id }: { id?: string }) {
  return <>{operatorLabel(id, useOperatorNames()) ?? '—'}</>;
}

const editInvoice = (row: Company) => { window.location.hash = profileEditHash(objectHash(row.legalEntityId), true); };
type DirectoryOptions = {
  lookup: (row: Company) => CompanySummary;
  typeNameOf: RegistrationNumberTypeNameOf;
  mayWrite: boolean;
  showTasks: (id: string) => void;
  parentName: (id: string) => string;
};

function placeholder(cell: CompanySummary['cell']) {
  return cell.kind === 'pending' ? '…' : cell.kind === 'unavailable' ? '无法判断' : '—';
}

function InvoiceCell({ row, summary, mayWrite }: { row: Company; summary: CompanySummary; mayWrite: boolean }) {
  const { cell } = summary;
  if (cell.kind === 'pending') return <>…</>;
  if (cell.kind === 'unavailable') return (
    <button type="button" className="text-idpxyz-accent" onClick={event => {
      event.stopPropagation();
      invalidateAnswers([partyAnswersDomain, 'legal-entity', row.legalEntityId]);
    }}>无法判断 · 重试</button>
  );
  const { label, description, tone } = cell.status;
  if (mayWrite && canReviseCompanyProfile(row) && summary.invoiceMissing) {
    return <button type="button" title={description} className={statusToneText.warning + ' text-left hover:underline'}
      onClick={event => { event.stopPropagation(); editInvoice(row); }}>{label}</button>;
  }
  return <span title={description} className={tone === 'warn' ? statusToneText.warning : 'text-idpxyz-text'}>{label}</span>;
}

export function companyDirectoryColumns({ lookup, typeNameOf, mayWrite, showTasks, parentName }: DirectoryOptions): WorkbenchColumn<Company>[] {
  const optional = (key: string, header: string, render: (row: Company) => React.ReactNode): WorkbenchColumn<Company> =>
    ({ key, header, render, defaultHidden: true, hideWhenDetailOpen: true, width: '164px' });
  const detail = (key: string, header: string, text: (profile: LegalEntityProfileContent) => string | undefined) =>
    optional(key, header, row => {
      const { profile, cell } = lookup(row);
      return profile ? text(profile) || '—' : placeholder(cell);
    });
  return [
    {
      key: 'party', header: '公司主体', width: '284px',
      render: row => {
        const profile = lookup(row).profile;
        const name = row.partyNameKnown ? row.partyName : undefined;
        const common = profile?.companyFacts?.commonName;
        return (
          <div className="flex min-w-0 items-center gap-2">
            <CompanyLogoMark logo={profile?.logo} name={name} />
            <div className="min-w-0">
              <div className="truncate type-section font-semibold leading-5 text-idpxyz-textBright" title={name}>{name || <UnknownPartyName />}</div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 type-body leading-4 text-idpxyz-breadcrumb">
                {common && common !== name && <><span title={common} className="truncate">{common}</span><span>·</span></>}
                <span className="shrink-0 font-mono">{row.legalEntityId}</span>
              </div>
            </div>
            {legalEntityNeedsAttention(row) && <AlertTriangle className={'h-3 w-3 shrink-0 ' + statusToneText.warning} aria-label="主体信息待补" />}
          </div>
        );
      },
    },
    { key: 'identity-layer', header: '注册地与注册号', minListWidth: 720, width: '202px',
      render: row => <RegistrationCell row={row} typeNameOf={typeNameOf} /> },
    {
      key: 'status', header: '主体状态', width: '100px',
      render: row => (
        <div className="flex flex-col items-start gap-1">
          <StatusPill code={row.status} />
          {row.deactivatedAt && <span className="type-caption text-idpxyz-breadcrumb">自 <Instant value={row.deactivatedAt} precision="day" /></span>}
        </div>
      ),
    },
    { key: 'profile-status', header: '开票资料', width: '108px',
      render: row => <InvoiceCell row={row} summary={lookup(row)} mayWrite={mayWrite} /> },
    {
      key: 'banks', header: '收款账户', width: '108px', minListWidth: 900,
      render: row => {
        const { cell, bankCount, currencies } = lookup(row);
        if (bankCount === null) return placeholder(cell);
        if (!bankCount) return <span className="text-idpxyz-breadcrumb">未登记</span>;
        return <span title={currencies.join('、')}>已登记 {bankCount} 个</span>;
      },
    },
    {
      key: 'maintenance', header: '资料维护', width: '128px', minListWidth: 500,
      render: row => {
        const { maintenance, count, expired, cell } = lookup(row);
        if (cell.kind !== 'status') return placeholder(cell);
        if (!count) return <span className="text-idpxyz-breadcrumb">{maintenance}</span>;
        return (
          <button type="button" className={'text-left hover:underline ' + (expired ? 'text-idpxyz-danger' : statusToneText.warning)}
            aria-label={row.legalEntityId + ' 资料维护 ' + count + ' 项'} onClick={event => {
              event.stopPropagation();
              showTasks(row.legalEntityId);
            }}>
            <span className="block">{maintenance}</span>
            {count > 1 && <span className="block type-caption text-idpxyz-breadcrumb">共 {count} 项待处理</span>}
          </button>
        );
      },
    },
    { key: 'effective-from', header: '生效日期', sortKey: 'effective-from', minListWidth: 1020, width: '130px',
      render: row => (
        <span className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
          {row.status === 'REGISTERED' && <Clock className={'h-3 w-3 ' + statusToneText.warning} aria-label="尚未生效" />}
          <Instant value={row.effectiveFrom} precision="day" />
        </span>
      ) },
    detail('representative', '法定代表人或负责人', p => p.representative?.name),
    detail('english-name', '英文名称', p => p.companyFacts?.englishName),
    detail('city', '注册城市', p => p.registeredAddress.city),
    detail('incorporation', '成立日期', p => p.companyFacts?.incorporationDate),
    detail('capital', '注册资本', p => {
      const capital = p.companyFacts?.registeredCapital;
      return capital && groupedAmount(capital.amount) + ' ' + capital.currency;
    }),
    detail('parent', '上级公司', p => {
      const id = p.companyFacts?.parentLegalEntityId;
      return id && parentName(id);
    }),
    optional('currencies', '收款账户币种', row => {
      const summary = lookup(row);
      if (summary.cell.kind !== 'status') return placeholder(summary.cell);
      return summary.currencies.join('、') || '—';
    }),
    optional('updated', '最近更新时间', row => <LatestChange row={row} />),
    optional('operator', '最近操作人', row => <LatestChange row={row} operator />),
    { ...optional('registered-at', '登记时间', row => <Instant value={row.registeredAt} />), sortKey: 'registered-at' },
  ];
}

export function CompanyMaintenanceDialog({ row, summary, typeNameOf, mayWrite, close, edit }: {
  row: Company; summary: CompanySummary; typeNameOf: RegistrationNumberTypeNameOf; mayWrite: boolean;
  close: () => void; edit: (request: ProfileEditRequest) => void;
}) {
  const writable = mayWrite && canReviseCompanyProfile(row);
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent size="lg" className="max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <div>
            <DialogTitle>资料维护</DialogTitle>
            <DialogDescription>{row.partyName || row.legalEntityId}</DialogDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={close}>关闭</Button>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {summary.invoiceMissing && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-idpxyz-border px-3 py-2 type-body">
              <span>{summary.cell.kind === 'status' && summary.cell.status.description}</span>
              {writable && <Button size="sm" variant="outline" onClick={() => { close(); editInvoice(row); }}>完善开票资料</Button>}
            </div>
          )}
          {summary.profile && <LegalEntityProfileReminders content={summary.profile} typeNameOf={typeNameOf} onEdit={writable ? edit : undefined} />}
          {!summary.count && <p className="type-body">{summary.cell.kind === 'status' ? '暂无待处理事项' : '暂时无法确认资料状态'}</p>}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
