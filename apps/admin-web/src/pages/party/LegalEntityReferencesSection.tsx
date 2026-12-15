import type { ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { OperatorRefusalNote, SectionError, TechnicalDetails, httpRows } from '../../components/states';
import { moduleInfoById } from '../../navigation';
import { commercialPolicyLoaders, listBusinessParties, listSupplierAgreements } from './api';
import { InstantRange, statusBadge } from './detail-primitives';
import {
  creditPoliciesOfLegalEntity,
  partyNameOfAnswer,
  referenceLineText,
  referenceRegisterHash,
  referenceRowHash,
  rulePackagesOfLegalEntity,
  settlementPoliciesOfLegalEntity,
  supplierAgreementsOfLegalEntity,
  versionOrdinalText,
  type LegalEntityReferenceStates,
  type PartyNameOf,
  type ReferenceRowKind,
} from './legal-entity-references';
import { sectionOf, type OverviewSectionState } from './party-overview';
import { commercialStatusLabels, labelOf, policyKindLabels, problemNote, settlementMethodLabels } from './presentation';
import { versionStanding } from './version-period';
import { useRegisterList } from './register-list';

// 公司主体的「关联」签（票 company-subject-ux/03）：这家公司名下的供应商协议、结算政策、信用政策、接单规则包。判读全在
// legal-entity-references.ts，这里只摆。四册在打开对象页 / 详情栏时各取一次，一册未配置或出错只影响那一段；首屏「被引用」
// 一格用的是同一份答案（useLegalEntityReferences 由页面调一次、两处共用），不为指标另读。
// 往来单位册是第五本，只为把行上的供应商与客户标识译成名称（票 company-subject-ux/07）：它读不到不影响任何一段，
// 也不进「被引用」的计数，所以不占段状态、不给重试。

// useRegisterList 按读函数认缓存：带参数的读口取 commercialPolicyLoaders 里那一个，与政策页同一份。
const listSettlementPolicies = commercialPolicyLoaders.SETTLEMENT_POLICY;
const listCreditPolicies = commercialPolicyLoaders.CREDIT_POLICY;
const listRulePackages = commercialPolicyLoaders.ACCEPTANCE_RULE_PACKAGE;

const note = 'type-body text-idpxyz-breadcrumb';

export interface LegalEntityReferences {
  states: LegalEntityReferenceStates;
  retry: Record<keyof LegalEntityReferenceStates, () => void>;
  /** 行上供应商与客户的名称查法；往来单位册没读到就一律查不到，行上显标识。 */
  partyNameOf: PartyNameOf;
}

/** 各册各读一次，按法人标识在已取回的行上关联；换一家公司不重读，只换关联。各册的答案经取数层与册页共用一份缓存。 */
export function useLegalEntityReferences(legalEntityId: string): LegalEntityReferences {
  const agreements = useRegisterList(listSupplierAgreements);
  const settlement = useRegisterList(listSettlementPolicies);
  const credit = useRegisterList(listCreditPolicies);
  const rulePackages = useRegisterList(listRulePackages);
  const parties = useRegisterList(listBusinessParties);
  return {
    partyNameOf: partyNameOfAnswer(parties.answer),
    states: {
      agreements: sectionOf(agreements.answer, (body) => supplierAgreementsOfLegalEntity(legalEntityId, body.agreements)),
      settlement: sectionOf(settlement.answer, (body) =>
        body.kind === 'SETTLEMENT_POLICY' ? settlementPoliciesOfLegalEntity(legalEntityId, body.policies) : null,
      ),
      credit: sectionOf(credit.answer, (body) =>
        body.kind === 'CREDIT_POLICY' ? creditPoliciesOfLegalEntity(legalEntityId, body.policies) : null,
      ),
      rulePackages: sectionOf(rulePackages.answer, (body) =>
        body.kind === 'ACCEPTANCE_RULE_PACKAGE' ? rulePackagesOfLegalEntity(legalEntityId, body.policies) : null,
      ),
    },
    retry: { agreements: agreements.retry, settlement: settlement.retry, credit: credit.retry, rulePackages: rulePackages.retry },
  };
}

function ReferenceBody<Row>({
  state,
  what,
  emptyNote,
  retry,
  renderRow,
}: {
  state: OverviewSectionState<Row>;
  /** 这一段读的是什么，用在读不到时的说明里；读的人是运营，不给端点。 */
  what: string;
  emptyNote: string;
  retry: () => void;
  renderRow: (row: Row) => ReactNode;
}) {
  switch (state.kind) {
    case 'loading':
      return <p className={note}>正在读取…</p>;
    case 'unconfigured':
      return <p className={note}>暂时读不到{what}：接入渠道还没有配置。这不代表没有记录；配置好之后重新打开即可。</p>;
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={state.kind} what={what} className={note} />;
    case 'callerProblem':
      return (
        <div className={note}>
          <p>
            调用方式问题：{problemNote(state.code)}
            {state.detail ? ` ${state.detail}` : ''}
          </p>
          <TechnicalDetails rows={httpRows(state.status, state.code)} />
        </div>
      );
    case 'noAnswer':
      return (
        <SectionError
          title="没有得到答案"
          description={problemNote(state.code)}
          technical={httpRows(state.status, state.code)}
          onRetry={retry}
        />
      );
    case 'transport':
      return <SectionError title="读不到数据" description={state.message} onRetry={retry} />;
    case 'mismatch':
      return (
        <p className={note}>
          读回的数据与所问的{what}对不上，已丢弃；请刷新后再试，仍不对就报障。
          <Button variant="ghost" size="sm" className="ml-2" onClick={retry}>
            重试
          </Button>
        </p>
      );
    case 'answered':
      return state.rows.length === 0 ? (
        <p className={note}>{emptyNote}</p>
      ) : (
        // 一条记录就三四行短字：按 26rem 一格能排几格排几格，不让一条撑满整行（宽屏上一行有一千七百像素）；
        // 窄的地方（详情栏）不足一格时一格到底。
        <ul className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(min(26rem, 100%), 1fr))' }}>
          {state.rows.map(renderRow)}
        </ul>
      );
  }
}

/**
 * 一册一段：段首一行「供应商协议 4 · 在用 2」可折叠，右侧去那一册的页并带这家公司的标识作检索词。默认展开——
 * 来看「关联」签的人就是来看这几行的。
 */
function Register<Row>({
  title,
  kind,
  moduleId,
  legalEntityId,
  state,
  withInUse,
  children,
}: {
  title: string;
  kind: ReferenceRowKind;
  moduleId: string;
  legalEntityId: string;
  state: OverviewSectionState<Row & { status?: string }>;
  withInUse: boolean;
  children: ReactNode;
}) {
  const target = moduleInfoById[moduleId];
  return (
    <details open className="border-b border-idpxyz-border py-3 last:border-b-0">
      <summary className="flex cursor-pointer select-none items-center gap-4 type-body font-medium text-idpxyz-text">
        <span>{referenceLineText(title, state, withInUse)}</span>
        {target ? (
          <a
            className="font-normal text-idpxyz-accent hover:underline"
            href={referenceRegisterHash(kind, legalEntityId)}
            onClick={(event) => event.stopPropagation()}
          >
            去「{target.title}」
          </a>
        ) : null}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

/** 一行一个版本，整行是链接：去对象所在的页并带它的标识作检索词（机制同参与方全景）。 */
function RowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <li>
      <a
        href={href}
        className="block h-full rounded border border-idpxyz-border px-2.5 py-2 type-body text-idpxyz-text hover:border-idpxyz-accent hover:bg-idpxyz-hover"
      >
        {children}
      </a>
    </li>
  );
}

function Line({ label, children, mono = false }: { label: string; children: ReactNode; mono?: boolean }) {
  return (
    <p className="mt-0.5">
      <span className="text-idpxyz-breadcrumb">{label}：</span>
      <span className={mono ? 'font-mono' : ''}>{children}</span>
    </p>
  );
}

/** 行上一格参与方：译到名称时名称为主、标识进括注；译不到只显标识。名称是帮人认的，不替掉标识——检索与对账用的是标识。 */
function PartyRef({ partyId, nameOf }: { partyId: string | undefined; nameOf: PartyNameOf }) {
  if (!partyId) return <span className="text-idpxyz-breadcrumb">—</span>;
  const name = nameOf(partyId);
  return name ? (
    <>
      <span>{name}</span>
      <span className="font-mono text-idpxyz-breadcrumb">（{partyId}）</span>
    </>
  ) : (
    <span className="font-mono">{partyId}</span>
  );
}

/** 行首：对象标识是对象名、作主键；版本拆成「第 N 版」放状态旁，不再拼成 `标识@v1`。 */
function VersionHead({ objectId, version, children }: { objectId: string; version: string; children?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <span className="min-w-0 break-all font-mono">{objectId}</span>
      <span className="flex shrink-0 items-center gap-2">
        <span className="text-idpxyz-breadcrumb" title={`版本标识 ${version}`}>
          {versionOrdinalText(version)}
        </span>
        {children}
      </span>
    </div>
  );
}

export function LegalEntityReferencesSection({
  legalEntityId,
  references,
}: {
  legalEntityId: string;
  references: LegalEntityReferences;
}) {
  const { states, retry, partyNameOf } = references;
  return (
    <div>
      <Register
        title="供应商协议"
        kind="supplier-agreement"
        moduleId="supplier-agreements"
        legalEntityId={legalEntityId}
        state={states.agreements}
        withInUse
      >
        <ReferenceBody
          state={states.agreements}
          what="供应商协议"
          emptyNote="还没有以这家公司为我方主体的供应商协议。"
          retry={retry.agreements}
          renderRow={(row) => (
            <RowLink key={`${row.objectId}@${row.version}`} href={referenceRowHash('supplier-agreement', row.objectId)}>
              <VersionHead objectId={row.objectId} version={row.version}>
                {statusBadge(commercialStatusLabels, versionStanding(row))}
              </VersionHead>
              <Line label="供应商">
                <PartyRef partyId={row.supplier} nameOf={partyNameOf} />
              </Line>
              <Line label="有效区间" mono>
                <InstantRange from={row.effectiveStartsAt} to={row.effectiveEndsAt} />
              </Line>
            </RowLink>
          )}
        />
        {states.agreements.kind === 'answered' ? (
          <p className={`mt-2 ${note}`}>只发布了版本、还没登记正文的协议看不出我方主体，所以不在此列。</p>
        ) : null}
      </Register>

      <Register
        title={policyKindLabels.SETTLEMENT_POLICY}
        kind="settlement-policy"
        moduleId="commercial-policies"
        legalEntityId={legalEntityId}
        state={states.settlement}
        withInUse={false}
      >
        <ReferenceBody
          state={states.settlement}
          what={policyKindLabels.SETTLEMENT_POLICY}
          emptyNote="还没有以这家公司为我方主体的结算政策。"
          retry={retry.settlement}
          renderRow={(row) => (
            <RowLink key={`${row.objectId}@${row.version}`} href={referenceRowHash('settlement-policy', row.objectId)}>
              <VersionHead objectId={row.objectId} version={row.version}>
                <span>{labelOf(settlementMethodLabels, row.method)}</span>
              </VersionHead>
              <Line label="客户">
                <PartyRef partyId={row.counterparty} nameOf={partyNameOf} />
              </Line>
              <Line label="合同" mono>
                {row.contractLabel}
              </Line>
              <Line label="有效区间" mono>
                <InstantRange from={row.effectiveStartsAt} to={row.effectiveEndsAt} />
              </Line>
            </RowLink>
          )}
        />
      </Register>

      <Register
        title={policyKindLabels.CREDIT_POLICY}
        kind="credit-policy"
        moduleId="commercial-policies"
        legalEntityId={legalEntityId}
        state={states.credit}
        withInUse={false}
      >
        <ReferenceBody
          state={states.credit}
          what={policyKindLabels.CREDIT_POLICY}
          emptyNote="还没有以这家公司为授信主体的信用政策。"
          retry={retry.credit}
          renderRow={(row) => (
            <RowLink key={`${row.objectId}@${row.version}`} href={referenceRowHash('credit-policy', row.objectId)}>
              <VersionHead objectId={row.objectId} version={row.version} />
              <Line label="费用类型 · 授权层级" mono>
                {row.chargeType} · {row.authorityLevel}
              </Line>
              <Line label="有效区间" mono>
                <InstantRange from={row.effectiveStartsAt} to={row.effectiveEndsAt} />
              </Line>
            </RowLink>
          )}
        />
      </Register>

      <Register
        title={policyKindLabels.ACCEPTANCE_RULE_PACKAGE}
        kind="rule-package"
        moduleId="commercial-policies"
        legalEntityId={legalEntityId}
        state={states.rulePackages}
        withInUse={false}
      >
        <ReferenceBody
          state={states.rulePackages}
          what={policyKindLabels.ACCEPTANCE_RULE_PACKAGE}
          emptyNote="还没有以这家公司为我方主体的接单规则包。"
          retry={retry.rulePackages}
          renderRow={(row) => (
            <RowLink key={`${row.objectId}@${row.version}`} href={referenceRowHash('rule-package', row.objectId)}>
              <VersionHead objectId={row.objectId} version={row.version} />
              <Line label="服务产品" mono>
                {row.serviceProduct}
              </Line>
              <Line label="合同" mono>
                {row.contract === '' ? '本产品默认' : row.contract}
              </Line>
              <Line label="有效区间" mono>
                <InstantRange from={row.effectiveStartsAt} to={row.effectiveEndsAt} />
              </Line>
            </RowLink>
          )}
        />
      </Register>

      <p className={`mt-3 ${note}`}>
        客户合同与客户账户的记录上没有「我方主体」一格，这里列不出；合同经结算政策与接单规则包的「合同」一格可见。授信余额与运单不在这里显示。
      </p>
    </div>
  );
}
