import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { useTabReturn } from '../../templates';
import { useMarkUnsavedInput } from '../../templates/unsaved-input';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { usePushedAddress } from '../../templates/use-pushed-address';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { useAnswer } from '../../query/answers';
import { useBoundTenant } from '../use-operator-binding';
import { useMayWriteRegistry } from '../use-operator-grants';
import { listGroupLegalEntities, listRegistrationNumberTypes } from './api';
import { CompanyDirectoryView } from './CompanyDirectoryView';
import { groupLegalEntitiesViewOf, objectHash, profileEditHash, profileEditRequested, registerViewHash } from './group-legal-entities-address';
import { registrationNumberTypeNamesOf, type RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { readCompanyById } from './legal-entity-intake-reads';
import { LegalEntityDetailPage } from './LegalEntityDetailPage';
import { LegalEntityRegistrationForm } from './LegalEntityRegistrationForm';
import { partyAnswersDomain } from './party-writes';
import { useLoaded } from './PublicationFormFields';
import { useRegisterList } from './register-list';

/** 按地址分派：公司一览（对照与列表，CompanyDirectoryView）、登记一家新公司、一家公司的完整详情。 */
export function GroupLegalEntitiesPage() {
  // 页名里的「集团」是 ADR-0003 三级边界的第一级，即本会话绑定的租户（票 group-legal-entities-uiux/11）。答不出就不显，
  // 不拿列表行上的 tenantId 顶：空册时那一格根本没有，有时有、有时没有的页头比不显更让人疑惑。
  const boundTenant = useBoundTenant();
  // 页名下不再写集团标识：一家公司一套系统，租户是谁不必告诉运营；绑定仍读着，壳层顶栏显公司名用它。
  void boundTenant;
  // 没有登记册配置写授予的操作者不摆登记与发布入口（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  const tabReturn = useTabReturn();
  // 渲列表、登记视图还是对象页由地址定：对象地址在壳层是自己的一张标签，本组件在那张标签里渲对象页。
  const [hash, setHash] = useState(() => window.location.hash);
  const { addToast } = useToast();
  const view = groupLegalEntitiesViewOf(hash);
  // 从列表压进登记视图的用后退回列表，不再压一条；刷新、深链、或压完之后地址被别处动过的（切过标签）那时后退一格不一定是
  // 列表，改用替换——判法在 usePushedAddress。
  const pushedRegister = usePushedAddress();
  const [configuring, setConfiguring] = useState(false);
  const [busy, setBusy] = useState(false);
  const [registerUnsaved, setRegisterUnsaved] = useState(false);
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  const register = useRegisterList(listGroupLegalEntities, { enabled: view.kind !== 'object' });
  // 注册号类型目录读一次，给「注册地与注册号」列把类型码译成名。读不到（未配置、拒绝、故障）就按码显，不报错、不挡列表：
  // 译名是锦上添花，号本身在答复里。与资料版本的对比表同一份缓存（useLoaded 按读函数认），再开这一页时译名与表同一帧出来。
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  const types = useMemo(
    () => (typeCatalogue?.kind === 'outcome' ? typeCatalogue.body.registrationNumberTypes : []),
    [typeCatalogue],
  );
  const typeNameOf = useMemo(() => registrationNumberTypeNamesOf(types), [types]);

  useOwnAddressChange(() => setHash(window.location.hash));

  // 刷新与关页时浏览器自己弹确认；只在登记视图且草稿有没提交的输入时挂。
  const guardUnload = view.kind === 'register' && registerUnsaved;
  useMarkUnsavedInput(guardUnload);
  useEffect(() => {
    if (!guardUnload) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [guardUnload]);

  const openRegister = () => pushedRegister.push(registerViewHash(window.location.hash, true));
  const leaveRegister = () => {
    setConfirmingLeave(false);
    if (pushedRegister.back()) return;
    window.location.replace(registerViewHash(window.location.hash, false));
  };
  // 对象页整版资料的编辑态（票 company-subject-section-edit/03）与登记视图同一套历史收口：本次挂载里自己压进去的用后退退出，
  // 刷新或从别的标签直接落在编辑态的用替换——不然保存或取消之后浏览器后退会回到 `?edit=profile`、重新进入编辑态。
  // 退出后还要去别处（返回列表、表单里的站内链接）时一律替换再走：后退是异步的，接着跳转会打架。压完之后地址被别处动过的
  // （切过标签）也替换，判法在 usePushedAddress。
  const pushedProfileEdit = usePushedAddress();
  const enterProfileEdit = () => pushedProfileEdit.push(profileEditHash(window.location.hash, true));
  const exitProfileEdit = (then?: () => void) => {
    if (then === undefined && pushedProfileEdit.back()) return;
    pushedProfileEdit.forget();
    const next = profileEditHash(window.location.hash, false);
    window.location.replace(next);
    // 自己同步记下：紧接着的 `then` 多半把地址换到别的标签名下，hashchange 回调跑到时那次变化已不归本标签，useOwnAddressChange
    // 会把它滤掉，本页的 hash 状态就停在编辑态上、表单一直挂着。
    setHash(next);
    then?.();
  };
  const requestLeaveRegister = () => (registerUnsaved ? setConfirmingLeave(true) : leaveRegister());

  if (view.kind === 'object') {
    return (
      <LegalEntityObjectView
        key={view.legalEntityId}
        legalEntityId={view.legalEntityId}
        typeNameOf={typeNameOf}
        profileEditing={profileEditRequested(hash)}
        onBack={() => tabReturn.returnTo('group-legal-entities')}
        onEnterProfileEdit={enterProfileEdit}
        onExitProfileEdit={exitProfileEdit}
      />
    );
  }

  // 地址里的登记视图可能是别人发来的链接：没有登记写授予时不进，落回列表。
  if (view.kind === 'register' && mayWrite) {
    // 列表没取到（加载中 / 未配置 / 出错）传 null：登记表单那边建议修订号一律为 1，不拿空数组冒充「册上没有」。

    return (
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-idpxyz-editor">
        {!configuring && <div className="flex shrink-0 items-center gap-4 border-b border-idpxyz-border px-6 py-3">
          <Button variant="ghost" size="sm" className="type-body text-idpxyz-breadcrumb" disabled={busy} onClick={requestLeaveRegister}>
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            返回列表
          </Button>
          <div className="min-w-0">
            <h1 className="type-title font-semibold leading-tight text-idpxyz-textBright">新增公司主体</h1>
            <p className="truncate type-body text-idpxyz-breadcrumb">
              登记我方签约、开票和结算主体
            </p>
          </div>
        </div>}
        <LegalEntityRegistrationForm
          onConfiguringChange={setConfiguring}
          onCancel={requestLeaveRegister}
          onBusyChange={setBusy}
          onRegistered={(legalEntityId) => {
            register.retry();
            // 身份登上了，资料还空着：直接进这家公司的资料表单，不让人回列表再找一遍。先把本标签从登记视图替换回列表、再去
            // 对象页（它在壳层是另一张标签）——与 exitProfileEdit「退出后还要去别处时一律替换再走」同一个做法，后退不会回到
            // 一张已经提交过的登记表单。
            if (legalEntityId) {
              addToast({ type: 'success', title: '主体已登记，请完善开票资料并核对生效时间' });
              pushedRegister.forget();
              const list = registerViewHash(window.location.hash, false);
              window.location.replace(list);
              setHash(list);
              window.location.hash = profileEditHash(objectHash(legalEntityId), true);
            }
          }}
          onUnsavedChange={setRegisterUnsaved}
        />
        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={confirmingLeave}
          tone="warning"
          title="离开这一页？"
          message="离开将放弃未保存的修改。"
          confirmLabel="离开"
          cancelLabel="继续填写"
          onConfirm={leaveRegister}
          onCancel={() => setConfirmingLeave(false)}
        />
      </div>
    );
  }

  return <CompanyDirectoryView mayWrite={mayWrite} types={types} typeNameOf={typeNameOf} onOpenRegister={openRegister} />;
}

/**
 * 对象页的那一行。没有按标识的读口：按标识检索法人册（q 覆盖法人标识，包含匹配），从答回的那一页里认标识完全相同的那一行。
 * 不拿不带条件的那一页去认——那一页之外的法人会被说成「没有这个公司主体」。键在参与方域下，写口答到后随整域作废重取。
 */
function LegalEntityObjectView({
  legalEntityId,
  typeNameOf,
  profileEditing,
  onBack,
  onEnterProfileEdit,
  onExitProfileEdit,
}: {
  legalEntityId: string;
  typeNameOf: RegistrationNumberTypeNameOf;
  profileEditing: boolean;
  onBack: () => void;
  onEnterProfileEdit: () => void;
  onExitProfileEdit: (then?: () => void) => void;
}) {
  const lookup = useAnswer([partyAnswersDomain, 'group-legal-entity-by-id', legalEntityId], () =>
    readCompanyById(legalEntityId),
  );
  const row =
    lookup.answer?.kind === 'outcome'
      ? (lookup.answer.body.entities.find((entity) => entity.legalEntityId === legalEntityId) ?? null)
      : null;
  return (
    <LegalEntityDetailPage
      legalEntityId={legalEntityId}
      row={row}
      listAnswer={lookup.answer}
      retry={lookup.retry}
      onBack={onBack}
      typeNameOf={typeNameOf}
      profileEditing={profileEditing}
      onEnterProfileEdit={onEnterProfileEdit}
      onExitProfileEdit={onExitProfileEdit}
    />
  );
}
