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
import {
  commercialPolicyLoaders,
  commercialRegistrationEndpoints,
  declarationLandingLabels,
  publicationOutcomeLabels,
  registerCommercial,
  type CommercialPolicyKind,
  type CommercialPolicyListResponseBody,
} from './api';
import { CitingPriceCards } from './CitingPriceCards';
import { hasSheet, RuleBookView, sheetKinds, type SheetKind } from './RuleBookView';
import { policiesHash, policiesRegisterOf, policiesTabOf, policyObjectKindOf, publishTargetOf, type PoliciesTab } from './commercial-policies-address';
import { commercialVersionReadbackEndpointNote, readCommercialVersion, readVersionOf } from './commercial-version-api';
import { withStatusBadge } from './detail-primitives';
import { policyKnownVersions } from './known-versions';
import { partyAnswersDomain } from './party-writes';
import { policyColumns, policyKindHasVersionStatus, rowsOf, type PolicyRow, type PolicySource } from './policy-rows';
import { policyClosureTarget, PolicyRegisters } from './PolicyRegisters';
import { policyKindLabels, problemNote, registrationSnapshotHints, registrationTitles } from './presentation';
import type { NameDirectory } from './ref-links';
import { useCommercialNameDirectory, withRefLinks } from './RefLink';
import { useRegisterList } from './register-list';
import { RegisterView } from './RegisterView';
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

/** 表单在列表旁边填的几册。 */
const inPlace = (register: CommercialPolicyKind) => register === 'SETTLEMENT_POLICY' || hasSheet(register);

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
 * 商业规则：左边是九本册的目录，右边是选中的那一本。结算政策照客户与合同排，有自己的工作台（SettlementWorkspace）；有自己版本的其余
 * 六册是列表加右栏表单（RuleBookView）。对象地址 `#/commercial-policies/<objectId>/<version>?register=<册>` 是一版自己的整页。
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
 * 各册的表单都在列表旁的右栏里填；`?tab=publish` 是旧地址，进来就在列表旁打开那一册的表单，只有随别的册发布的两本才用整页说清去哪发。
 * JSON 发布（`?tab=json`）是受控批量口的在线镜像，不是配置员的主路径，标「高级」，进去压一条历史，返回时退掉；换册只替换地址（usePoliciesPlace）。
 */
function RuleBooks({ directory }: { directory: NameDirectory }) {
  const { mayWrite: mayRegister, settled } = useRegistryWriteGrant();
  // 连册都不能看的（只管接入的人），写的入口一个也不留。
  const { mayRead } = useOperationsReadGrant();
  const mayWrite = mayRegister && mayRead;
  const [placedTab, register, replace] = usePoliciesPlace();
  const [search, setSearch] = useAddressKeyword();
  // 没有登记写授予的人拿着视图地址进来，落回册的列表；授予答出来以后把那个键也清掉。
  const tab = placedTab === 'registers' || !mayWrite || (placedTab === 'publish' && inPlace(register)) ? 'registers' : placedTab;
  useEffect(() => {
    if (placedTab !== 'registers' && settled && !mayWrite) replace('registers', register);
  }, [placedTab, settled, mayWrite]);
  // 在列表旁边填表单的几册没有单独的发布页：旧地址进来就在列表旁打开那张表单。
  const [asked, setAsked] = useState(0);
  const askedFor = useRef<CommercialPolicyKind | null>(null);
  // 换走就算办过了：那一册收起再打开会重新挂载，留着会把取消掉的表单又弹出来。
  useEffect(() => {
    if (askedFor.current !== register) askedFor.current = null;
  }, [register]);
  useEffect(() => {
    if (!mayWrite || placedTab !== 'publish' || !inPlace(register)) return;
    replace('registers', register);
    askedFor.current = register;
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

  // JSON 发布的快照框报上来的「有没提交的输入」：记进登记簿（刷新、关页也会被拦）。
  const [jsonUnsaved, setJsonUnsaved] = useState(false);
  useUnsavedGuard(registrationGroup('publication-json'), tab === 'json' && jsonUnsaved);
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const leave = (unsaved: boolean, then: () => void) => (unsaved ? setAsking(() => then) : then());
  const back = () =>
    leave(tab === 'json' && jsonUnsaved, () => {
      // 进来以后在目录上换过册的，后退会落到原来那一本，改成落到眼前这本的列表。
      if (openedBook.current !== register) pushed.forget();
      if (!pushed.back()) replace('registers', register);
    });
  const pick = (book: CommercialPolicyKind) =>
    leave(tab === 'json' && jsonUnsaved, () => {
      // 换册清掉检索词：上一本册的词留着会把新册筛空，读起来像新册没有内容。
      if (book !== register) setSearch('');
      replace('registers', book);
    });

  // 随别的册发布的两本：按钮直接写明去哪写，一步就到。
  const follow =
    register === 'AS_OF_POLICY'
      ? { label: '去接单规则包里写', go: () => replace('publish', 'ACCEPTANCE_RULE_PACKAGE') }
      : {
          label: '去客户合同里写',
          go: () => {
            window.location.hash = '#/party-contracts';
          },
        };

  const settling = tab === 'registers' && register === 'SETTLEMENT_POLICY';
  // 右栏里填表单的几本：填着换了册的留着不丢，没填的换走就收。
  const sheeted = tab === 'registers' && hasSheet(register) ? register : null;
  const [opened, setOpened] = useState<readonly SheetKind[]>([]);
  const stay = opened.filter((kind) => kind === sheeted || hasUnsavedDraft(publicationGroup(sheetKinds[kind])));
  if (sheeted && !stay.includes(sheeted)) stay.push(sheeted);
  if (stay.length !== opened.length || stay.some((kind, i) => kind !== opened[i])) setOpened(stay);
  const [visited, setVisited] = useState(false);
  if (settling && !visited) setVisited(true);

  return (
    <div className="rb-page bg-idpxyz-editor">
      <div className="rb-split">
        <RuleBookNav value={register} json={tab === 'json'} onChange={pick} onJson={mayWrite ? () => tab !== 'json' && openView('json', register) : undefined} />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {visited ? <SettlementWorkspace active={settling} mayWrite={mayWrite} directory={directory} asked={askedFor.current === 'SETTLEMENT_POLICY' ? asked : 0} phrase={search} onPhrase={setSearch} /> : null}
          {stay.map((kind) => (
            <RuleBookView key={kind} kind={kind} active={kind === sheeted} mayWrite={mayWrite} directory={directory} asked={kind === askedFor.current ? asked : 0} search={kind === sheeted ? search : ''} onSearch={setSearch} />
          ))}
          {tab === 'registers' && !settling && !sheeted ? (
            <PolicyRegisters
              key={register}
              kind={register}
              reloadKey={reloadKey}
              directory={directory}
              search={search}
              onSearch={setSearch}
              openLabel={follow.label}
              onOpenPublish={follow.go}
            />
          ) : null}
          {tab === 'publish' ? (
            <RegisterView title="发布新版本" subtitle={policyKindLabels[register]} onBack={back}>
              {publishTargetOf(register).kind === 'with-rule-package' ? (
                <WhereToPublish
                  text="接受判断时点策略没有自己的版本，随接单规则包一起发布：在接单规则包的「各项判断按哪个时点算」里写。"
                  action={follow.label}
                  onAction={follow.go}
                />
              ) : (
                <WhereToPublish
                  text="接受前财务控制是客户合同上按费用范围的约定，随合同一起发布：在客户与合同页的「签订合同」里填写。控制具体怎么做，在「接受前财务控制策略」这本册发布。"
                  action={follow.label}
                  onAction={follow.go}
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
