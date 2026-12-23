// 右栏里看的几样：一个客户账户、它的接单依据，和一份还没发布的合同稿。发布过的一版合同看 ContractVersionPanel。
import { ExternalLink, FileClock, Users, WalletCards } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import type { WorkbenchColumn } from '../../templates';
import { formatInstant } from '../catalogue-view';
import type { OperatorNames } from '../operator-access/operator-names';
import { accountPill, contractPill, contractWaiting, signedBy, untilOf, type AccountNode, type ContractLine, type CustomerCover } from './customer-cover';
import { CheckList } from './BasisCheck';
import type { BasisRow } from './BasisRegister';
import { newDeliveryHash, relationshipsOfPartyHash } from './business-parties-address';
import { DetailRow } from './detail-primitives';
import { dayText } from './party-network';
import { CopyText, linkClass, Sheet } from './party-workspace-parts';
import { draftPill, pendingPublicationsHash } from './publication-draft-flow';
import type { PublicationDraftRecord } from './publication-draft-api';
import type { NameDirectory } from './ref-links';
import { registrantLabel, registrationLine } from './registrant';
import { resolutionKeyHistory, resolutionKeyStanding, resolutionKeyVersionLabel } from './resolution-key-form';
import { payloadOfDraft } from './rule-form';
import { RuleFacts } from './RuleSheet';
import { VersionDetailPanel } from './VersionDetailPanel';
import type { NextStep } from './WorkspaceTree';

const heading = 'min-w-0 flex-1 type-section font-semibold text-idpxyz-textBright';
/** 右栏里能办的几件；只看的人一件都不给。 */
export interface AccountActs {
  sign: () => void;
  basis: () => void;
  fix: () => void;
}

export function AccountPanel({
  cover: { book, customers },
  node,
  acts,
  unchecked,
  scopeName,
  productName,
  operatorNames,
  nextOf,
  onContract,
  onBasis,
  onClose,
}: {
  cover: CustomerCover;
  node: AccountNode;
  acts: AccountActs | null;
  /** 服务端没有核对这个读口，或这次没答：不摆核对，说清为什么。 */
  unchecked: boolean;
  scopeName: (scope: string) => string;
  productName: (id: string) => string;
  operatorNames: OperatorNames;
  nextOf: (line: ContractLine) => NextStep | null;
  onContract: (line: ContractLine) => void;
  onBasis: () => void;
  onClose: () => void;
}) {
  const { account, basis } = node;
  const customer = customers.find((c) => c.id === node.customerId);
  const pill = accountPill(node);
  const open = node.state !== 'stopped';
  return (
    <Sheet icon={WalletCards} title={node.key} intro={customer?.name ?? node.customerId} aside={<StatusPill label={pill.label} tone={pill.tone} />} onClose={onClose}>
      <div className="space-y-5 pb-5">
        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className={heading}>合同</h3>
            {acts && open ? (
              <Button size="sm" variant="outline" className="type-body" onClick={acts.sign}>
                签合同
              </Button>
            ) : null}
          </div>
          {node.contracts.length ? (
            <ul className="rounded-lg border border-idpxyz-border">
              {node.contracts.map((line) => {
                const look = contractPill(line);
                const next = nextOf(line);
                return (
                  <li key={line.key} className="sw-list-item !px-3">
                    <span className="min-w-0 flex-1">
                      <button type="button" className="block max-w-full truncate type-value text-idpxyz-accent hover:underline" onClick={() => onContract(line)}>
                        {line.key} {line.record?.version ?? line.draft?.version}
                      </button>
                      <span className="block type-caption leading-4 text-idpxyz-breadcrumb">
                        {[scopeName(line.record?.scope ?? line.draft?.scope ?? ''), line.record ? untilOf(line) : '', line.why || contractWaiting(line)].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <StatusPill label={look.label} tone={look.tone} />
                    {next ? (
                      <button type="button" className="bp-next shrink-0" title={next.title} onClick={next.run}>
                        {next.label}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="type-body text-idpxyz-text">还没签合同，委托接不下来。</p>
          )}
        </section>

        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className={heading}>接单依据</h3>
            {acts && open && basis !== undefined ? (
              <Button size="sm" variant="outline" className="type-body" onClick={acts.basis}>
                {basis ? '修改' : '登记'}
              </Button>
            ) : null}
          </div>
          {basis === undefined ? (
            <p className="type-body text-idpxyz-text">接单依据这会儿没读到，刷新再看。</p>
          ) : basis === null ? (
            <p className="type-body text-idpxyz-text">还没登。没登，系统不知道按哪家公司、哪个范围去找合同和规则。</p>
          ) : (
            <>
              <p className="mb-2 type-body text-idpxyz-text">
                {signedBy(book, node)} 接，范围 {scopeName(basis.version.scope)}
                <button type="button" className={linkClass + ' ml-2'} onClick={onBasis}>
                  {resolutionKeyVersionLabel(basis.version.version)}，看全部
                </button>
              </p>
              {unchecked ? <Unchecked /> : <CheckList {...{ node, productName }} onSign={acts?.sign} />}
            </>
          )}
        </section>

        <section>
          <div className="mb-1 flex items-center gap-2">
            <h3 className={heading}>账户</h3>
            {acts && open ? (
              <Button size="sm" variant="outline" className="type-body" onClick={acts.fix}>
                更正
              </Button>
            ) : null}
          </div>
          <dl>
            <DetailRow label="账户编码">
              <CopyText what="账户编码" value={account.accountId} />
            </DetailRow>
            <DetailRow label="客户">
              <a className={linkClass} href={relationshipsOfPartyHash(node.customerId)}>
                <Users aria-hidden className="h-3.5 w-3.5" />
                {customer?.name ?? node.customerId}
              </a>
            </DetailRow>
            <DetailRow label="生效时间">{formatInstant(account.effectiveFrom)}</DetailRow>
            <DetailRow label="来源单据">{account.basis}</DetailRow>
            {account.deactivatedAt ? (
              <DetailRow label="停用">
                {formatInstant(account.deactivatedAt)}
                {account.deactivationBasis ? `，${account.deactivationBasis}` : ''}
              </DetailRow>
            ) : null}
            <DetailRow label="登记">
              {registrantLabel(account.registeredBy, operatorNames)}，{formatInstant(account.registeredAt)}
              {account.revision > 1 ? `，第 ${account.revision} 次登记` : ''}
            </DetailRow>
          </dl>
          {acts && account.status === 'EFFECTIVE' ? (
            <p className="mt-2">
              <a className={linkClass} href={newDeliveryHash(account.accountId)}>
                <ExternalLink aria-hidden className="h-3.5 w-3.5" />
                登记代送授权
              </a>
            </p>
          ) : null}
        </section>
      </div>
    </Sheet>
  );
}
const Unchecked = () => <p className="type-body text-idpxyz-text">这会儿核不了找不找得齐：没连上，或服务端比页面旧。</p>;

/** 接单依据的一版：各格、历次，和照现在这一版找不找得齐。 */
export function BasisPanel({
  node,
  version,
  columns,
  directory,
  operatorNames,
  unchecked,
  productName,
  onAmend,
  onSign,
  onVersion,
  onClose,
}: {
  node: AccountNode;
  /** 看哪一版；空着是正用着的那一版。 */
  version?: number;
  columns: WorkbenchColumn<BasisRow>[];
  directory: NameDirectory;
  operatorNames: OperatorNames;
  unchecked: boolean;
  productName: (id: string) => string;
  onAmend?: () => void;
  onSign?: () => void;
  onVersion: (version: number) => void;
  onClose: () => void;
}) {
  const { basis } = node;
  if (!basis) return null;
  const { record } = basis;
  const shown = record.versions.find((v) => v.version === version) ?? basis.version;
  const name = directory.parties.get(node.customerId);
  const current = shown.version === basis.version.version;
  return (
    <VersionDetailPanel<BasisRow>
      row={{ record, version: shown }}
      columns={columns.filter((column) => column.key !== 'account' && column.key !== 'version')}
      title={() => ({ objectId: node.key, version: resolutionKeyVersionLabel(shown.version) })}
      subtitle={() => (name ? `${name} 的接单依据` : '接单依据')}
      // 核的是现在用的那一版，看旧版时不摆，免得读成旧版的结果。
      lead={current ? <div className="mb-3">{unchecked ? <Unchecked /> : <CheckList {...{ node, productName, onSign }} />}</div> : undefined}
      status={(row) => resolutionKeyStanding(row.record, row.version)}
      history={(row) => resolutionKeyHistory(row.record, (v) => registrationLine(v.registeredBy, formatInstant(v.registeredAt), operatorNames))}
      currentVersion={() => String(shown.version)}
      onSelectVersion={(next) => onVersion(Number(next))}
      readOnly={!onAmend}
      actions={
        onAmend
          ? () => (
              <Button variant="outline" size="sm" className="type-body" onClick={onAmend}>
                修改
              </Button>
            )
          : undefined
      }
      onClose={onClose}
    />
  );
}

/** 还没发布的一份合同稿：写了什么、走到哪一步。 */
export function DraftPanel({ record, names, next, onRevise, onClose }: { record: PublicationDraftRecord; names: NameDirectory; next: NextStep | null; onRevise?: () => void; onClose: () => void }) {
  const pill = draftPill(record);
  const code = `${record.objectId} ${record.version}`;
  return (
    <Sheet icon={FileClock} title={code} intro="客户合同，还没发布，不算数" aside={<StatusPill label={pill.label} tone={pill.tone} />} onClose={onClose}>
      <div className="space-y-4 pb-5">
        {record.returnReason ? (
          <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
            被退回：{record.returnReason}
          </p>
        ) : null}
        {record.readable ? <RuleFacts payload={payloadOfDraft(record)} {...{ code, names }} yields={[]} /> : <p className="type-body text-idpxyz-text">这份稿的内容没有读出来。</p>}
        <p className="type-body text-idpxyz-breadcrumb">{Date.parse(record.effectiveStartsAt) > Date.now() ? `${dayText(record.effectiveStartsAt)} 起才能发布。` : ''}</p>
        <div className="flex flex-wrap items-center gap-2">
          {next && next.label !== '去审批' ? (
            <Button size="sm" variant="outline" className="type-body" title={next.title} onClick={next.run}>
              {next.label}
            </Button>
          ) : null}
          {onRevise ? (
            <Button size="sm" variant="outline" className="type-body" onClick={onRevise}>
              改这份稿
            </Button>
          ) : null}
          <a className={linkClass} href={pendingPublicationsHash(record.objectId)}>
            看审批进度
          </a>
        </div>
      </div>
    </Sheet>
  );
}
