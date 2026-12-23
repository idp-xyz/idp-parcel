import { useMemo, type ComponentProps } from 'react';
import { FileText } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import { localClock, startOfDay } from './agreement-period';
import type { CustomerContractRecord } from './api';
import { contractBook, contractDraftOfPayload, contractDraftOfRecord, newContract } from './contract-book';
import { ContractFields, ContractParty } from './ContractFields';
import type { CustomerContractDraft } from './customer-contract-form';
import type { CustomerCover } from './customer-cover';
import { contractKnownVersions } from './known-versions';
import { partyAnswersDomain } from './party-writes';
import type { PublicationDraftRecord } from './publication-draft-api';
import type { NameDirectory } from './ref-links';
import { openedFrom } from './rule-books';
import { payloadOfDraft, shellOf, unreadDraft } from './rule-form';
import { RulePublishSheet, RuleSheet, type RuleJob } from './RuleSheet';
import { readSigningEvidences } from './signing-evidence';
import { SigningEvidenceSection } from './SigningEvidenceSection';

/** 签合同表单怎么打开。`stored` 是上一版当时交的那份稿，全文照它带；读不到再照册上那一行。 */
export type ContractStart =
  | { on: 'new'; accountId: string; like?: string }
  | { on: 'amend'; record: CustomerContractRecord; stored?: PublicationDraftRecord; renew: boolean }
  | { on: 'revise'; record: PublicationDraftRecord }
  | { on: 'publish'; record: PublicationDraftRecord };

interface Props {
  cover: CustomerCover;
  start: ContractStart;
  names: NameDirectory;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (job: RuleJob, closed?: { left: number }) => void;
}

function openingOf(cover: CustomerCover, start: Exclude<ContractStart, { on: 'publish' }>): { opened: CustomerContractDraft; from?: string; caution?: string } {
  const zone = currentDisplayTimeZone();
  const today = startOfDay(wallTimeOf(new Date(), zone).slice(0, 10));
  const controlOf = (record: CustomerContractRecord) => {
    const line = cover.contracts.get(record.objectId);
    return line?.record?.version === record.version ? line.control : undefined;
  };
  if (start.on === 'revise') {
    const kept = contractDraftOfPayload(payloadOfDraft(start.record), zone);
    return kept ? { opened: kept } : { opened: newContract(shellOf(start.record, zone)), caution: unreadDraft };
  }
  if (start.on === 'amend') {
    const { record, stored, renew } = start;
    const control = controlOf(record);
    const kept = stored?.readable ? contractDraftOfPayload(payloadOfDraft(stored), zone) : null;
    const opened = openedFrom(kept ?? contractDraftOfRecord(record, control), { scope: record.scope, today });
    const ends = record.selectionEndsAt ?? record.effectiveEndsAt;
    return {
      // 续签从旧版到期那一刻接上，中间不断档；已经过了的就从今天起。
      opened: renew && ends && Date.parse(ends) > Date.now() ? { ...opened, effectiveStartsAt: localClock(ends, zone) } : opened,
      from: record.version,
      caution: kept || control ? undefined : '没有读到上一版的「接单前要不要做财务控制」，请重新选。',
    };
  }
  const model = start.like ? cover.contracts.get(start.like)?.record : undefined;
  const blank = newContract({ customerAccount: start.accountId });
  if (!model) return { opened: openedFrom(blank, { scope: '', today }) };
  // 照别的客户那份签：条款照抄，编号和客户是自己的。
  const like = contractDraftOfRecord(model, controlOf(model));
  return {
    opened: openedFrom({ ...like, objectId: '', customerAccount: start.accountId }, { scope: model.scope, today }),
    caution: controlOf(model) ? undefined : `没有读到 ${model.objectId} 的「接单前要不要做财务控制」，请重新选。`,
  };
}

/** 签合同、签新版本、续签、改还没批的稿、发布批过的稿：都在列表旁边的这一张里办。 */
export function ContractSheet({ cover, start, names, onDirty, onClose, onDone }: Props) {
  const contracts = cover.book.records.contracts;
  const known = useMemo(() => contracts && contractKnownVersions({ contracts: [...contracts] }), [contracts]);
  const others = useMemo(() => (contracts ?? []).map((record, i) => ({ version: known![i], draft: contractDraftOfRecord(record) })), [contracts, known]);
  // 要不要签署证据是一条公司规定，只有「某一版的证据」这个读口说得出；问哪一版都一样。
  const rule = useAnswer([partyAnswersDomain, 'signing-evidence', 'requirement'], () => readSigningEvidences('CUSTOMER_CONTRACT', '-', 'v1'));
  const signed = rule.answer?.kind === 'outcome' && rule.answer.body.requiresCustomerContract;
  const shared = { word: '客户合同', names, onDirty, onClose, onDone };
  if (start.on === 'publish') return <ContractPublish {...shared} record={start.record} known={known ?? []} />;
  const { opened, from, caution } = openingOf(cover, start);
  return (
    <RuleSheet
      {...shared}
      {...{ known, others, from, caution, opened }}
      unread={!contracts}
      before={signed ? '登了这一版的签署证据再发布' : undefined}
      book={contractBook}
      icon={FileText}
      title={start.on === 'new' ? '签合同' : start.on === 'revise' ? '改合同稿' : start.renew ? '续签' : '签新版本'}
      revising={start.on === 'revise' ? start.record.version : undefined}
      lead={(form) => <ContractParty cover={cover} {...form} />}
    >
      {(form) => <ContractFields names={names} {...form} />}
    </RuleSheet>
  );
}

/** 发布批过的稿。公司规定合同要有签署证据才能发布的，这一版的证据就地登；没登之前发不出去。 */
export function ContractPublish(props: Omit<ComponentProps<typeof RulePublishSheet>, 'extra' | 'hold'>) {
  const { objectId, version } = props.record;
  const read = useAnswer([partyAnswersDomain, 'signing-evidence', 'CUSTOMER_CONTRACT', objectId, version], () => readSigningEvidences('CUSTOMER_CONTRACT', objectId, version), { fresh: true });
  const body = read.answer?.kind === 'outcome' && read.answer.body.requiresCustomerContract ? read.answer.body : null;
  const lacking = body?.evidences.length === 0;
  return (
    <RulePublishSheet
      {...props}
      hold={lacking ? '先登记这一版的签署证据，再发布。' : undefined}
      extra={
        body ? (
          <section
            aria-label="签署证据"
            onKeyDown={(e) => {
              // 它摆在发布那张表单里面：在格子里按回车不能变成发布。
              if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault();
            }}
          >
            <SigningEvidenceSection kind="CUSTOMER_CONTRACT" {...{ objectId, version }} mayWrite showRequirement={false} />
          </section>
        ) : null
      }
    />
  );
}
