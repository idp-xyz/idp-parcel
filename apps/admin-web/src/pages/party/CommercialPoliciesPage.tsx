import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { RegistrationPanel } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import { useAnswer } from '../../query/answers';
import { ADDRESS_KEYWORD_PARAM, hashWithQueryValue } from '../../templates/address-query';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { catalogueViewState } from '../catalogue-view';
import { useMayWriteRegistry, useOperationsReadGrant, useRegistryWriteGrant } from '../use-operator-grants';
import { acceptanceRulePackageDraftFromRecord } from './acceptance-rule-package-form';
import { AcceptanceRulePackagePublicationForm } from './AcceptanceRulePackagePublicationForm';
import {
  commercialPolicyLoaders,
  commercialRegistrationEndpoints,
  declarationLandingLabels,
  publicationOutcomeLabels,
  registerCommercial,
  type CommercialPolicyKind,
  type CommercialPolicyListResponseBody,
} from './api';
import { authorizationRuleDraftFromRecord } from './authorization-rule-form';
import { AuthorizationRulePublicationForm } from './AuthorizationRulePublicationForm';
import { CitingPriceCards } from './CitingPriceCards';
import { policiesHash, policiesRegisterOf, policiesTabOf, policyObjectKindOf, publishTargetOf, type PoliciesTab } from './commercial-policies-address';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { creditPolicyDraftFromRecord } from './credit-policy-form';
import { CreditPolicyPublicationForm } from './CreditPolicyPublicationForm';
import { customerServiceRuleDraftFromRecord } from './customer-service-rule-form';
import { CustomerServiceRulePublicationForm } from './CustomerServiceRulePublicationForm';
import { withStatusBadge } from './detail-primitives';
import { policyKnownVersions } from './known-versions';
import { newVersionFrom, nextRequest, type NewVersionRequest, type NewVersionStart } from './new-version';
import { partyAnswersDomain } from './party-writes';
import { policyColumns, policyKindHasVersionStatus, rowsOf, type PolicyRow, type PolicySource } from './policy-rows';
import { policyClosureTarget, PolicyRegisters } from './PolicyRegisters';
import { preAcceptanceFinancialControlPolicyDraftFromRecord } from './pre-acceptance-financial-control-policy-form';
import { PreAcceptanceFinancialControlPolicyPublicationForm } from './PreAcceptanceFinancialControlPolicyPublicationForm';
import { policyKindLabels, problemNote, registrationSnapshotHints, registrationTitles } from './presentation';
import { pricePolicyDraftFromRecord } from './price-policy-form';
import { PricePolicyPublicationForm } from './PricePolicyPublicationForm';
import type { NameDirectory } from './ref-links';
import { useCommercialNameDirectory, withRefLinks } from './RefLink';
import { useRegisterList } from './register-list';
import { RegisterView } from './RegisterView';
import { useReplaceDraftGuard } from './ReplaceDraftGuard';
import { RuleBookNav } from './RuleBookNav';
import { SettlementWorkspace } from './SettlementWorkspace';
import { hasUnsavedDraft, publicationGroup, registrationGroup, useUnsavedGuard } from './unsaved-guard';
import { closableKeys, closureKeyOf, type ClosureTarget } from './version-closure';
import { versionHistoryOf } from './version-history';
import { versionObjectHash, versionObjectOf, type VersionObjectAddress } from './version-object-address';
import { VersionClosureDialog } from './VersionClosureDialog';
import { VersionObjectPage } from './VersionObjectPage';

const info = moduleInfoById['commercial-policies'];

/**
 * 一版政策的对象页（票 commercial-version-object-pages/02）：按册与身份读回（新鲜），用这本册的列转写成一行；历史与可收尾判断从
 * 这本册的目录来。没有自己版本的两本册（随所属版本发布的声明）不进这里，地址上是那两本时按「没有这一版」答。
 */
function PolicyObjectPage({ register, objectId, version, directory }: VersionObjectAddress & { register: CommercialPolicyKind; directory: NameDirectory }) {
  const mayWrite = useMayWriteRegistry();
  const objectKind = policyObjectKindOf(register);
  const readback = useAnswer(
    [partyAnswersDomain, 'commercial-version', objectKind ?? '', objectId, version],
    () => readCommercialVersion<CommercialPolicyListResponseBody['policies'][number]>(objectKind ?? 'CREDIT_POLICY', objectId, version),
    { fresh: true, enabled: objectKind !== null },
  );
  const record = readVersionOf(readback.answer);
  // 读回的那一份与这本册的目录行同形：套进目录的行转写，列与引用链接都照目录那一套。
  const body = record ? ({ outcome: 'COMMERCIAL_POLICIES_LISTED', kind: register, policies: [record] } as CommercialPolicyListResponseBody) : null;
  const row = body ? (rowsOf(body, directory)[0] ?? null) : null;
  const list = useRegisterList(commercialPolicyLoaders[register]);
  const listRows = list.answer?.kind === 'outcome' ? rowsOf(list.answer.body, directory) : [];
  const closable = closableKeys(list.answer?.kind === 'outcome' ? policyKnownVersions(list.answer.body) : []);
  const [closing, setClosing] = useState<ClosureTarget | null>(null);
  const pool = listRows.flatMap((candidate) => (candidate.source ? [candidate.source.record] : []));
  const historyPool = row?.source && !listRows.some((candidate) => candidate.key === row.key) ? [...pool, row.source.record] : pool;
  const target = policyClosureTarget(row?.source);
  const refresh = () => {
    readback.retry();
    list.retry();
  };
  // 没有对象页的两本册：不发读回，直接按「没有这一版」显。
  const answer = objectKind === null ? ({ kind: 'outcome', status: 200, body: { outcome: 'COMMERCIAL_VERSION_NOT_FOUND' } } as const) : readback.answer;
  return (
    <>
      <VersionObjectPage<PolicyRow>
        kindLabel={policyKindLabels[register]}
        objectId={objectId}
        version={version}
        row={row}
        columns={withRefLinks(withStatusBadge(policyColumns(register, policyKindHasVersionStatus(register, body))), directory)}
        status={(candidate) => candidate.version?.status}
        technical={(candidate) => [
          { label: '对象标识', value: candidate.version?.objectId ?? '' },
          { label: '版本号', value: candidate.version?.version ?? '' },
          { label: '适用范围', value: candidate.source?.record.scope ?? '' },
        ]}
        history={row?.source ? versionHistoryOf(historyPool, row.source.record) : []}
        onSelectVersion={(next) => {
          window.location.hash = versionObjectHash('commercial-policies', objectId, next, { register });
        }}
        actions={
          target !== null && mayWrite && closable.has(closureKeyOf(target)) ? (
            <Button variant="outline" size="sm" className="type-body" onClick={() => setClosing(target)}>
              收尾…
            </Button>
          ) : undefined
        }
        extraSections={
          register === 'PRICE_POLICY' || register === 'AUTHORIZATION_RULE'
            ? [
                {
                  id: 'citing-price-cards',
                  title: '引用它的价卡',
                  content: <CitingPriceCards register={register} objectId={objectId} version={version} />,
                },
              ]
            : undefined
        }
        viewState={catalogueViewState(answer, row ? 1 : 0, readback.retry, {
          module: info,
          endpoint: commercialVersionReadbackEndpointNote,
          emptyTitle: '没有这一版',
          emptyDescription:
            objectKind === null
              ? `${policyKindLabels[register]}没有自己的版本，随所属版本发布；请到那本册看。`
              : '这个编号与版本号在本公司的这本册上不存在；地址可能抄错，或这一版尚未发布。',
        })}
        onBack={() => {
          window.location.hash = hashWithQueryValue(policiesHash('#/commercial-policies', { tab: 'registers', register }), ADDRESS_KEYWORD_PARAM, objectId);
        }}
      />
      <VersionClosureDialog target={closing} onClose={() => setClosing(null)} onClosed={refresh} />
    </>
  );
}

/** 随别的册一起发布的两本没有自己的表单，说清去哪发。 */
function WhereToPublish({ text, action, onAction }: { text: string; action: string; onAction: () => void }) {
  return (
    <div className="m-4 rounded border border-idpxyz-border p-4 flex flex-col items-start gap-3 type-value text-idpxyz-text">
      <p>{text}</p>
      <Button variant="outline" onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}

/**
 * 册 → 那一册的发布表单。发布落定后读面要切到的册由调用方按册名给：价格政策表单发的是发布类别 PRICE_RULE，结果显示在
 * 册名 PRICE_POLICY 那本册（两条分类轴，票 admin-write-faces/14），这里按册名进、按册名回，不经类别码。
 */
function publicationFormOf(
  register: CommercialPolicyKind,
  onPublished: () => void,
  request: NewVersionRequest<PolicySource> | null,
): ReactNode {
  switch (register) {
    case 'CREDIT_POLICY':
      return <CreditPolicyPublicationForm onPublished={onPublished} start={startFor(request, 'CREDIT_POLICY', creditPolicyDraftFromRecord)} />;
    case 'AUTHORIZATION_RULE':
      return (
        <AuthorizationRulePublicationForm
          onPublished={onPublished}
          start={startFor(request, 'AUTHORIZATION_RULE', authorizationRuleDraftFromRecord)}
        />
      );
    case 'PRICE_POLICY':
      return <PricePolicyPublicationForm onPublished={onPublished} start={startFor(request, 'PRICE_POLICY', pricePolicyDraftFromRecord)} />;
    case 'ACCEPTANCE_RULE_PACKAGE':
      return (
        <AcceptanceRulePackagePublicationForm
          onPublished={onPublished}
          start={startFor(request, 'ACCEPTANCE_RULE_PACKAGE', acceptanceRulePackageDraftFromRecord, rulePackageCaution)}
        />
      );
    case 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY':
      return (
        <PreAcceptanceFinancialControlPolicyPublicationForm
          onPublished={onPublished}
          start={startFor(
            request,
            'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
            preAcceptanceFinancialControlPolicyDraftFromRecord,
          )}
        />
      );
    case 'CUSTOMER_SERVICE_RULE':
      return (
        <CustomerServiceRulePublicationForm
          onPublished={onPublished}
          start={startFor(request, 'CUSTOMER_SERVICE_RULE', customerServiceRuleDraftFromRecord)}
        />
      );
    // 结算政策在自己的工作台里定。
    case 'SETTLEMENT_POLICY':
    case 'PRE_ACCEPTANCE_CONTROL':
    case 'AS_OF_POLICY':
      return null;
  }
}

// 接单规则包的读口只带正文与收寄资格、终局规则，不带下面四节声明；它们在发布表单里是「本节留空即未声明」，预填后全是空的。
// 上一版声明过的，新版本不自己补就丢了——读面补不回来（要后端目录行带出），只能提醒。
const rulePackageCaution =
  '读面不带这个规则包的「接受判断时点策略」「接受内容」「面单有效期」「资料修订」四节声明，预填后这四节是空的（留空即未声明）。上一版声明过的，请在新版本里自己补上，否则新版本等于没有这些声明。';

/** 册 → 来源记录的类型；按册名索引，泛型里取记录类型比对联合做 Extract 稳。 */
type PolicyRecordOf = { [S in PolicySource as S['kind']]: S['record'] };

/** 最近一次发起若就是这一册的，还原出该册表单的起点；否则没有（表单从空白起）。 */
function startFor<K extends keyof PolicyRecordOf, Draft>(
  request: NewVersionRequest<PolicySource> | null,
  kind: K,
  draftOf: (record: PolicyRecordOf[K]) => Draft,
  caution?: string,
): NewVersionStart<Draft> | undefined {
  const source = request?.source;
  if (!source || source.kind !== kind) return undefined;
  const record = source.record as PolicyRecordOf[K];
  const identity = record as { objectId: string; version: string };
  return {
    draft: draftOf(record),
    from: newVersionFrom(policyKindLabels[kind], identity.objectId, identity.version),
    caution,
  };
}

/** 签与册的地址同步：读自 hash、写回 hash（replaceState，不压后退记录、不触发壳层的 hashchange），做法同 useAddressKeyword。 */
function usePoliciesPlace(): [PoliciesTab, CommercialPolicyKind, (tab: PoliciesTab, register: CommercialPolicyKind) => void] {
  const [tab, setTab] = useState<PoliciesTab>(() => policiesTabOf(window.location.hash));
  const [register, setRegister] = useState<CommercialPolicyKind>(() => policiesRegisterOf(window.location.hash));

  useOwnAddressChange(() => {
    setTab(policiesTabOf(window.location.hash));
    setRegister(policiesRegisterOf(window.location.hash));
  });

  const place = (nextTab: PoliciesTab, nextRegister: CommercialPolicyKind) => {
    setTab(nextTab);
    setRegister(nextRegister);
    const hash = window.location.hash;
    if (!hash.startsWith('#/')) return;
    window.history.replaceState(window.history.state, '', policiesHash(hash, { tab: nextTab, register: nextRegister }));
  };
  return [tab, register, place];
}

/**
 * 商业规则：左边是九本册的目录，右边是选中的那一本。结算政策照客户与合同排，有自己的工作台（SettlementWorkspace）；其余各册是
 * 列表加整页发布表单。对象地址 `#/commercial-policies/<objectId>/<version>?register=<册>` 是一版自己的整页。
 */
export function CommercialPoliciesPage() {
  const [hash, setHash] = useState(() => window.location.hash);
  useOwnAddressChange(() => setHash(window.location.hash));
  const directory = useCommercialNameDirectory();
  const object = versionObjectOf(hash, 'commercial-policies');
  if (!object) return <RuleBooks directory={directory} />;
  const register = policiesRegisterOf(hash);
  return <PolicyObjectPage key={`${register}:${object.objectId}@${object.version}`} register={register} directory={directory} {...object} />;
}

/**
 * 发布表单与 JSON 发布是由地址决定的整页视图（`?tab=publish` / `?tab=json`），进视图压一条历史，「返回列表」后退或替换；换册只替换
 * 地址（usePoliciesPlace）。发布摆在这里而不另开专页：发布对象里多数类的结果显示在本页的册里，写签跟着读签走。JSON 发布是受控批量
 * 口的在线镜像，不是配置员的主路径，标「高级」。
 */
function RuleBooks({ directory }: { directory: NameDirectory }) {
  const { mayWrite: mayRegister, settled } = useRegistryWriteGrant();
  // 连册都不能看的（只管接入的人），写的入口一个也不留。
  const { mayRead } = useOperationsReadGrant();
  const mayWrite = mayRegister && mayRead;
  const [placedTab, register, replace] = usePoliciesPlace();
  const [search, setSearch] = useAddressKeyword();
  // 没有登记写授予的人拿着视图地址进来，落回册的列表；授予答出来以后把那个键也清掉。
  const tab = placedTab === 'registers' || !mayWrite || (placedTab === 'publish' && register === 'SETTLEMENT_POLICY') ? 'registers' : placedTab;
  useEffect(() => {
    if (placedTab !== 'registers' && settled && !mayWrite) replace('registers', register);
  }, [placedTab, settled, mayWrite]);
  // 结算政策没有单独的发布页：旧地址进来就在工作台上打开那张表单。
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!mayWrite || placedTab !== 'publish' || register !== 'SETTLEMENT_POLICY') return;
    replace('registers', register);
    setAsked((n) => n + 1);
  }, [mayWrite, placedTab, register]);

  const [reloadKey, setReloadKey] = useState(0);
  // 从列表压进视图的用后退回去；刷新、深链、或压完之后地址被别处动过的（切过标签）用替换——判法在 usePushedAddress。
  const pushed = usePushedAddress();
  const openedBook = useRef<CommercialPolicyKind | null>(null);
  const openView = (next: PoliciesTab, book: CommercialPolicyKind) => {
    openedBook.current = book;
    pushed.push(policiesHash(window.location.hash, { tab: next, register: book }));
  };

  // ── 挂着的表单：填了没发布的，换到别的册也不丢，目录上标着「没发布」，点回来接着填 ──
  const filling = tab === 'publish' && publishTargetOf(register).kind === 'form';
  const [kept, setKept] = useState<readonly CommercialPolicyKind[]>([]);
  // 右栏「发新版本」记下是哪一版，那一册的表单据此预填重建。各册各记各的，别的册挂着的表单不跟着重建。
  const [requests, setRequests] = useState<Partial<Record<CommercialPolicyKind, NewVersionRequest<PolicySource>>>>({});
  if (filling && !kept.includes(register)) setKept([...kept, register]);
  const discarded = useRef<CommercialPolicyKind | null>(null);
  useEffect(() => {
    const gone = discarded.current;
    discarded.current = null;
    const stays = (kind: CommercialPolicyKind) => (filling && kind === register) || (kind !== gone && hasUnsavedDraft(publicationGroup(kind)));
    setKept((before) => (before.every(stays) ? before : before.filter(stays)));
    // 收起来的那张下回从空白开始，不再带着上回那一版。
    setRequests((before) => {
      const kinds = Object.keys(before) as CommercialPolicyKind[];
      return kinds.every(stays) ? before : Object.fromEntries(kinds.filter(stays).map((kind) => [kind, before[kind]]));
    });
  }, [filling, register]);

  // JSON 发布的快照框报上来的「有没提交的输入」：记进登记簿（刷新、关页也会被拦）。
  const [jsonUnsaved, setJsonUnsaved] = useState(false);
  useUnsavedGuard(registrationGroup('publication-json'), tab === 'json' && jsonUnsaved);
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const leave = (unsaved: boolean, then: () => void) => (unsaved ? setAsking(() => then) : then());
  const back = () =>
    leave(tab === 'json' ? jsonUnsaved : hasUnsavedDraft(publicationGroup(register)), () => {
      discarded.current = register;
      // 进来以后在目录上换过册的，后退会落到原来那一本，改成落到眼前这本的列表。
      if (openedBook.current !== register) pushed.forget();
      if (!pushed.back()) replace('registers', register);
    });
  const pick = (book: CommercialPolicyKind) =>
    leave(tab === 'json' && jsonUnsaved, () => {
      // 换册清掉检索词：上一本册的词留着会把新册筛空，读起来像新册没有内容。
      if (book !== register) setSearch('');
      replace(book !== 'SETTLEMENT_POLICY' && hasUnsavedDraft(publicationGroup(book)) ? 'publish' : 'registers', book);
    });

  const replaceGuard = useReplaceDraftGuard<PolicySource>(
    (source) => publicationGroup(source.kind),
    (source) => {
      setRequests((before) => ({ ...before, [source.kind]: nextRequest(before[source.kind] ?? null, source) }));
      openView('publish', source.kind);
    },
    '发布新版本',
  );

  const settling = tab === 'registers' && register === 'SETTLEMENT_POLICY';
  const [visited, setVisited] = useState(false);
  if (settling && !visited) setVisited(true);

  return (
    <div className="rb-page bg-idpxyz-editor">
      <div className="rb-split">
        <RuleBookNav value={register} json={tab === 'json'} onChange={pick} onJson={mayWrite ? () => tab !== 'json' && openView('json', register) : undefined} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {visited ? <SettlementWorkspace active={settling} mayWrite={mayWrite} directory={directory} asked={asked} phrase={search} onPhrase={setSearch} /> : null}
          {tab === 'registers' && !settling ? (
            <PolicyRegisters
              key={register}
              kind={register}
              reloadKey={reloadKey}
              directory={directory}
              search={search}
              onSearch={setSearch}
              onStartNewVersion={replaceGuard.start}
              onOpenPublish={() => openView('publish', register)}
            />
          ) : null}
          {kept.map((kind) => (
            // key 带上发起序号：同一册再发起一次基于某版的预填，表单整个重建，不留上一次的预览与草稿。
            <div key={`${kind}:${requests[kind]?.token ?? 0}`} className={filling && kind === register ? 'contents' : 'hidden'}>
              <RegisterView title="发布新版本" subtitle={`${policyKindLabels[kind]}：填好先预览，存为待批准，批准以后发布`} onBack={back}>
                {publicationFormOf(kind, () => setReloadKey((value) => value + 1), requests[kind] ?? null)}
              </RegisterView>
            </div>
          ))}
          {tab === 'publish' && !filling ? (
            <RegisterView title="发布新版本" subtitle={policyKindLabels[register]} onBack={back}>
              {publishTargetOf(register).kind === 'with-rule-package' ? (
                <WhereToPublish
                  text="接受判断时点策略没有自己的版本，随接单规则包一起发布：在接单规则包的发布表单里填写。"
                  action="去发布接单规则包"
                  onAction={() => replace('publish', 'ACCEPTANCE_RULE_PACKAGE')}
                />
              ) : (
                <WhereToPublish
                  text="接受前财务控制是客户合同上按费用范围的约定，随合同一起发布：在客户与合同页的「签订合同」里填写。控制具体怎么做，在「接受前财务控制策略」这本册发布。"
                  action="去客户与合同"
                  onAction={() => {
                    window.location.hash = '#/party-contracts';
                  }}
                />
              )}
            </RegisterView>
          ) : null}
          {tab === 'json' ? (
            <RegisterView title="JSON 发布（高级）" subtitle={registrationSnapshotHints.publication} onBack={back}>
              <RegistrationPanel
                moduleId="commercial-policies"
                title={registrationTitles.publication}
                endpoint={`POST ${commercialRegistrationEndpoints.publication}`}
                snapshotHint={registrationSnapshotHints.publication}
                submit={(snapshot) => registerCommercial('publication', snapshot)}
                outcomeLabels={publicationOutcomeLabels}
                declarationLandingLabels={declarationLandingLabels}
                problemNote={problemNote}
                onUnsavedChange={setJsonUnsaved}
                // 发布了哪一册看快照才知道：落了一笔就让读面重读，回到列表时结果已在。
                onRegistered={() => setReloadKey((value) => value + 1)}
              />
            </RegisterView>
          ) : null}
        </div>
      </div>
      {replaceGuard.dialog}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={asking !== null}
        tone="warning"
        title="离开这一页？"
        message="有内容还没有发布，离开后填写的内容不会保留。"
        confirmLabel="离开"
        cancelLabel="继续填写"
        onConfirm={() => {
          const then = asking;
          setAsking(null);
          then?.();
        }}
        onCancel={() => setAsking(null)}
      />
    </div>
  );
}
