import { companyHelp } from './legal-entity-help';
import { useProfileRevisionGuard } from './use-company-profiles';
import { statusToneText } from '../../components/status-tone';
import { LegalEntityProfileContent } from './LegalEntityProfileContent';
import { FieldAnchor, LegalEntityProfileFields } from './LegalEntityProfileFields';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { Building2, Contact, Landmark, Receipt, UserRound, type LucideIcon } from 'lucide-react';
import { ProfileCardColumns, ProfileReadoutCard } from './LegalEntityProfileReadout';
import { firstProfileBasis, profileSectionOrder, profileSections, profileUpdateBasisOf, type ProfileFieldGroupId, type ProfileSectionId } from './legal-entity-profile-sections';
import { isOperatorRefusal } from '../../auth/access-refusal';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote } from '../../components/registration';
import { OperatorRefusalNote, SectionError, TechnicalDetails, httpRows } from '../../components/states';
import { StatusPill } from '../../components/StatusPill';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, formatInstant, wallTimeOf } from '../moment';
import {
  legalEntityProfileOutcomeLabels,
  listRegistrationNumberTypes,
  resolveLegalEntityProfile,
  type LegalEntityProfileContent as ProfileContent,
  type LegalEntityProfileResolutionResponseBody,
  type LegalEntityProfileRevisionRecord,
  type RegistrationNumberTypeListResponseBody,
} from './api';
import { profileRevisionLabel } from './presentation';
import { problemNote } from './presentation';
import { Field, useLoaded } from './PublicationFormFields';
import type { RegistrationNumberTypeNameOf } from './legal-entity-identity';
import { Instant } from './detail-primitives';
import {
  FormGroup,
  WallTimeField,
  useRegistrationForm,
} from './party-registration-fields';
import { compareLegalEntityProfiles } from './legal-entity-profile-history';
import {
  legalEntityProfileDraftBasedOn,
  legalEntityProfileLocalProblems,
  legalEntityProfileMissingFields,
  legalEntityProfilePayloadOf,
  legalEntityProfileStatusOf,
  problemsWithMissing,
  profileComparisonContentOf,
  profileDraftContentOf,
  resolutionInstantOf,
  waitingProfileRevision,
  type LegalEntityProfileDraft,
} from './legal-entity-profile';
import { useMayWriteRegistry } from '../use-operator-grants';
import { useTabViewState } from '../../templates/workspace-view-state';
import { CurrentLegalEntityProfile, useCurrentLegalEntityProfile } from './CurrentLegalEntityProfile';
import { LegalEntityProfileHistory } from './LegalEntityProfileHistory';
import { ChangePreview, LiveChanges, scrollToField, useTypeNameOf, WaitingVersionNote } from './legal-entity-profile-form-parts';
import { useLegalEntityRead } from './legal-entity-reads';
import { transportNote } from '../catalogue-view';

// 公司资料的版本历史与更新表单沿同一条不可覆盖的资料链维护。当前时点摘要由 LegalEntityProfileSummary 负责；判读、折算与载荷
// 在 legal-entity-profile.ts（纯函数，node:test 钉着），这里只摆。
//
// 整张更新表单是对象页的编辑态（票 company-subject-section-edit/03，参考 Fiori 对象页的显示态 / 编辑态）：住在概要分区里，
// 「保存 / 取消」钉在页脚；票 company-subject-ux/04 定的右侧抽屉已撤。页头与本区底部的「更新公司资料」都把人带进那个编辑态
// （地址上的 `?edit=profile`）。编辑态不是模态，「未保存保护」由对象页守：返回列表与表单里的站内链接要离开时先确认。
//
// 调用方按公司主体给 key：换一个主体就整块重挂，表单草稿里钉的主体标识不会停在上一个身上。

const info = moduleInfoById['group-legal-entities'];
const kind = 'legal-entity-profile';
// 编辑态下联系人那一组落到联系人分区（票 company-subject-section-edit/04），其余四组留在概要分区。
// 编辑态的卡与读出卡同一套：同样的次序、标题与图标（LegalEntityProfileContent），人进出编辑态页面不换样子。
const sectionIcons: Record<ProfileSectionId, LucideIcon> = {
  company: Building2,
  representativeAndAddresses: UserRound,
  invoicing: Receipt,
  bankAccounts: Landmark,
  contacts: Contact,
};
// 「这次更新」的三格不在表单里、在保存前的核对那一步：登记册答的问题落在它们身上时要把那一步重新打开。
const contactsOnly = ['contacts'] as const;
// 左右两摞各放哪几张卡，与读出（LegalEntityProfileContent）同一个分法：左边公司是谁，右边钱怎么走。
const leftColumn: readonly ProfileSectionId[] = ['company', 'representativeAndAddresses'];
const rightColumn: readonly ProfileSectionId[] = ['invoicing', 'bankAccounts'];
/** 表单的一格住在对象页的哪一签：联系人那一组在联系人签，其余都在概要签。 */
export type ProfileFormTab = 'summary' | 'contacts';
const formTabOf = (path: string): ProfileFormTab => (path.startsWith('profiles[0].contacts') ? 'contacts' : 'summary');
const commitPaths = ['profiles[0].basis', 'profiles[0].effectiveFrom', 'profiles[0].revision'];
const note = 'mt-1 type-body text-idpxyz-breadcrumb';
// 资料表单收在高级组里的那一格；组里有问题时组一律展开。

export function LegalEntityProfileSection({
  legalEntityId,
  collapseCurrentProfile = false,
  version,
  onOpenForm,
}: {
  legalEntityId: string;
  /** 身份版本（legalEntityReadVersion）；资料版本签按它与签上计数同键读（legal-entity-reads.ts）。 */
  version?: string;
  /** 对象页已有当前资料摘要时折叠按日期查询，仍保留历史与未来日期的查看入口。 */
  collapseCurrentProfile?: boolean;
  /** 本区底部「更新公司资料」：把人带进对象页的编辑态；没有写授予时按钮不摆。 */
  onOpenForm?: () => void;
}) {
  const [lookupVisited, setLookupVisited] = useState(false);
  // 没有登记册配置写授予的操作者不摆更新表单与打开它的按钮（ADR-0315）；摆不摆只是呈现，写口照旧在服务端判授予。
  const mayWrite = useMayWriteRegistry();
  // 注册号类型目录读一次，给按日期查询的读出与版本历史（对比表、快照）把监管登记号类型码译成目录译名；读不到按码显。
  // 编辑态自己另读一份——它是导出件，不能指望挂它的人都带目录来。
  const typeNameOf = useTypeNameOf(useLoaded(listRegistrationNumberTypes));
  return (
    <div className="flex flex-col gap-5">
      <section>
        <div>
          <h4 className="type-value font-semibold text-idpxyz-text">资料版本历史</h4>
          <p className="mt-1 type-body leading-4 text-idpxyz-breadcrumb">每次更新保留一个版本，可选择两个版本对比。</p>
        </div>
        <LegalEntityProfileHistory key={legalEntityId} legalEntityId={legalEntityId} typeNameOf={typeNameOf} version={version} />
      </section>
      {collapseCurrentProfile ? (
        <details
          className="border-t border-idpxyz-border pt-4"
          onToggle={(event) => {
            if (event.currentTarget.open) setLookupVisited(true);
          }}
        >
          <summary className="cursor-pointer type-value font-medium text-idpxyz-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-idpxyz-accent">
            查看某个日期的资料
          </summary>
          {lookupVisited ? <CurrentProfile legalEntityId={legalEntityId} typeNameOf={typeNameOf} /> : null}
        </details>
      ) : (
        <section className="border-t border-idpxyz-border pt-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="type-value font-semibold text-idpxyz-text">当前有效资料</h4>
              <p className="mt-1 type-body leading-4 text-idpxyz-breadcrumb">
                开票时按当时生效的那一版资料；可以提前登记未来生效的资料。
              </p>
            </div>
          </div>
          <CurrentProfile legalEntityId={legalEntityId} typeNameOf={typeNameOf} />
        </section>
      )}
      {mayWrite && onOpenForm ? (
        <section className="border-t border-idpxyz-border pt-5">
          <Button className="text-idpxyz-breadcrumb" variant="outline" onClick={onOpenForm}>
            更新公司资料
          </Button>
        </section>
      ) : null}
    </div>
  );
}

/**
 * 对象页的编辑态本体（票 company-subject-section-edit/03）：先把当前生效的那一版与已登记的版本清单读回来，再挂表单——表单打开
 * 即预填当前版（票 company-subject-ux/04「默认基于当前版本」），没有就等它。两份都打开时必现问（`fresh`），不拿缓存那份预填：缓存那份可能
 * 早于别人刚落的一版，拿旧内容保存就把那一版无声改回去。当前资料读不到时不把人堵死：留一个「改为从空白开始」。
 *
 * 「保存 / 取消」与答复不在正文里：经 `footerSlot` 钉进对象页的页脚动作条（DetailPageTemplate 的 footer），槽位还没挂上时
 * 暂摆在正文末尾。分区的改动不走这里：读出卡上就地编（LegalEntityProfileSectionEditor.tsx）。
 */
export function ProfileEditMode({
  legalEntityId,
  registrationCountry,
  companyName,
  footerSlot,
  contactsSlot = null,
  changesSlot = null,
  onShowTab,
  onLanded,
  onUnsavedChange,
  onRequestLeave,
}: {
  legalEntityId: string;
  /** 页脚动作条的槽位元素；null 即还没挂上。 */
  registrationCountry?: string;
  companyName?: string;
  footerSlot: HTMLElement | null;
  /** 对象页右栏在编辑态让出来的槽位：表单把「本次修改」摆进去（LiveChanges）；不给就不摆。 */
  changesSlot?: HTMLElement | null;
  /**
   * 联系人签在编辑态让出来的槽位：表单的联系人那一组摆进去——查看时联系人在哪一签，改的时候就在哪一签。
   * null 即没有这个槽位，联系人留在表单里当第五张卡。
   */
  contactsSlot?: HTMLElement | null;
  /** 要人看某一格时调（点保存还缺必填、登记册点了某一格的问题）：那一格可能在人没停着的那一签上，先把签换过去。 */
  onShowTab?: (tab: ProfileFormTab) => void;
  /** 登记册答已落册时调用，带送出的草稿（版本号在里面）。 */
  onLanded: (sent: LegalEntityProfileDraft | null) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  /** 要离开编辑态：null 是取消，字符串是表单里的站内链接要去的地址；有没提交的输入由对象页先问一句。 */
  onRequestLeave: (href: string | null) => void;
}) {
  const current = useCurrentLegalEntityProfile(legalEntityId, undefined, { fresh: true });
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  // 版本清单给版本号建议与「带入版本」；打开时现问（fresh），落册后由写口整域作废（party-writes.ts）再问，不另拧钥匙。
  const revisions = useLegalEntityRead('profileRevisions', legalEntityId, undefined, { fresh: true });
  const known =
    revisions.answer?.kind === 'outcome' && revisions.answer.body.legalEntityId === legalEntityId ? revisions.answer.body.revisions : null;
  const knownFailed = revisions.answer !== null && known === null;
  const [blankFallback, setBlankFallback] = useState(false);
  const renderFooter = (node: ReactNode) => (footerSlot ? createPortal(node, footerSlot) : node);
  const renderContacts = contactsSlot ? (node: ReactNode) => createPortal(node, contactsSlot) : undefined;

  const answer = current.answer;
  const resolved = answer?.kind === 'outcome' && answer.body.legalEntityId === legalEntityId ? answer.body : null;
  if (resolved === null && !blankFallback) {
    return (
      <>
        {answer === null ? (
          <p className="type-body text-idpxyz-breadcrumb">正在读取当前资料，表单会基于它预填…</p>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <CurrentLegalEntityProfile query={current}>{() => null}</CurrentLegalEntityProfile>
            <Button variant="outline" onClick={() => setBlankFallback(true)}>
              改为从空白开始
            </Button>
          </div>
        )}
        {renderFooter(
          <div className="flex justify-end">
            <Button variant="outline" onClick={() => onRequestLeave(null)}>
              取消
            </Button>
          </div>,
        )}
      </>
    );
  }
  const currentContent = resolved?.effectiveRevision ?? null;
  const noCurrentNote =
    resolved === null
      ? '当前资料读不到'
      : currentContent === null
        ? known === null
          ? knownFailed ? '版本清单读取失败，请重试' : '正在核对资料版本'
          : known.length ? '当前没有生效的资料，请先核对已有版本的生效时间' : '还没有登记资料'
        : null;
  return (
    <ProfileRegistrationForm
      legalEntityId={legalEntityId}
      current={currentContent}
      registrationCountry={registrationCountry}
      companyName={companyName}
      noCurrentNote={noCurrentNote}
      known={known}
      knownFailed={knownFailed}
      onRetryKnown={revisions.retry}
      typeCatalogue={typeCatalogue}
      renderFooter={renderFooter}
      renderContacts={renderContacts}
      changesSlot={changesSlot}
      onShowTab={onShowTab}
      onLanded={onLanded}
      onUnsavedChange={onUnsavedChange}
      onRequestLeave={onRequestLeave}
    />
  );
}

/** 表单内容格基于哪一版：当前生效的、空白、或操作者另选的一版。只决定预填，差异预览一律与当前生效版比。 */
type DraftBase = { kind: 'current' } | { kind: 'blank' } | { kind: 'revision'; revision: number };

/** 「改为从空白开始」要把内容格清空而不碰来源单据、生效时间与版本号：取一份空内容折成的那几格。 */
const blankContent: ProfileContent = {
  revision: 0,
  basis: '',
  effectiveFrom: '',
  registeredAddress: { country: '', lines: [] },
  taxRegistrationNumbers: [],
  invoicingRegistered: false,
  contacts: [],
};

/**
 * 登记新版本的逐字段表单。本地提示输入结构、联系人分工（legalEntityProfileLocalProblems）与必填未填
 * （legalEntityProfileMissingFields）；地址国家与身份对不对得上、登记号合不合目录、版本连不连续都由服务端答，答复原样示出。
 *
 * 表单与读出同一副骨架：同样的卡、次序与标题，卡里是可填的格（收款账户与联系人每行平时收成一行摘要，ProfileFormRow）。
 * 「这次更新」的来源单据、生效时间与版本号不在表单里：点「保存」先到核对那一步——有当前生效版时列出与它相比的新增 /
 * 修改 / 移除，第一版没有可比的只说一句——那三格在这一步填，来源单据按改动自动写、生效时间预填打开表单的时刻，再点
 * 「确认保存」才发。
 */
function ProfileRegistrationForm({
  legalEntityId,
  registrationCountry,
  companyName,
  current,
  noCurrentNote,
  known,
  knownFailed,
  onRetryKnown,
  typeCatalogue,
  renderFooter,
  renderContacts,
  changesSlot,
  onShowTab,
  onLanded,
  onUnsavedChange,
  onRequestLeave,
}: {
  changesSlot: HTMLElement | null;
  onShowTab?: (tab: ProfileFormTab) => void;
  /** 联系人那一组摆到哪里去（联系人签的槽位）；不给就留在本表单里当第五张卡。 */
  renderContacts?: (node: ReactNode) => ReactNode;
  legalEntityId: string;
  registrationCountry?: string;
  companyName?: string;
  /** 当前生效的那一版；没有为 null。预填默认基于它，差异预览与它比。 */
  current: ProfileContent | null;
  /** 没有当前生效版时说一句为什么（带开票资料的词）；有就 null。 */
  noCurrentNote: string | null;
  known: LegalEntityProfileRevisionRecord[] | null;
  knownFailed: boolean;
  onRetryKnown: () => void;
  typeCatalogue: ApiResult<RegistrationNumberTypeListResponseBody> | null;
  /** 动作条摆到哪里去（页脚槽位）；ProfileEditMode 给。 */
  renderFooter: (node: ReactNode) => ReactNode;
  onLanded: (sent: LegalEntityProfileDraft | null) => void;
  onUnsavedChange: (unsaved: boolean) => void;
  onRequestLeave: (href: string | null) => void;
}) {
  const [base, setBase] = useState<DraftBase>(current === null ? { kind: 'blank' } : { kind: 'current' });
  const baseContent =
    base.kind === 'current' ? current : base.kind === 'blank' ? null : (known?.find((row) => row.revision === base.revision) ?? null);
  // 未保存的基线就是打开（或改基）时预填进去的那份：只有预填、人什么都没动，不算没提交。生效时间预填打开时的此刻，
  // 与分区就地编辑同一个缺省（LegalEntityProfileSectionEditor），也算进基线。
  const openedAt = useMemo(() => wallTimeOf(new Date(), currentDisplayTimeZone()), []);
  const baseDraft = useMemo(
    () => ({
      ...legalEntityProfileDraftBasedOn(legalEntityId, baseContent), effectiveFrom: openedAt,
      ...(!baseContent && registrationCountry ? { addressCountry: registrationCountry } : {}),
    }),
    [legalEntityId, baseContent, openedAt, registrationCountry],
  );
  const first = current === null && known?.length === 0;
  const optional = useRef<HTMLDetailsElement>(null);
  const guard = useProfileRevisionGuard(legalEntityId, known, current?.revision, onRetryKnown);
  const form = useRegistrationForm<LegalEntityProfileDraft>({
    kind,
    empty: () => baseDraft,
    suggestion: () => guard.revision,
    localProblems: legalEntityProfileLocalProblems,
    payloadOf: legalEntityProfilePayloadOf,
    landedOutcome: 'REGISTERED',
    onLanded,
  });
  const { draft, patch, locked, timeZone } = form;
  useEffect(() => {
    onUnsavedChange(form.unsaved);
  }, [onUnsavedChange, form.unsaved]);
  useEffect(() => () => onUnsavedChange(false), [onUnsavedChange]);

  const switchBase = (next: DraftBase, content: ProfileContent | null) => {
    setBase(next);
    patch({ ...profileDraftContentOf(content ?? blankContent), ...(!content && registrationCountry ? { addressCountry: registrationCountry } : {}) });
  };

  const typeNameOf = useTypeNameOf(typeCatalogue);
  // 与当前生效版比：没变就不登新版（票 06，只改来源单据或生效时间不算），变了的在核对那一步列出来。第一版没有可比的。
  const comparison =
    current === null ? null : compareLegalEntityProfiles(current, profileComparisonContentOf(form.effectiveDraft, timeZone), typeNameOf);
  const changed = comparison === null || comparison.fields.some((field) => field.kind !== 'unchanged');
  // 来源单据按这次改动自动写，人一改就按人的、可复位（做法同分区就地编辑）。
  const [basisEdited, setBasisEdited] = useState(false);
  const autoBasis = comparison === null ? firstProfileBasis : profileUpdateBasisOf(comparison);
  const sendingDraft = basisEdited ? form.effectiveDraft : { ...form.effectiveDraft, basis: autoBasis };

  // 必填未填分两摞：资料内容的在点「保存」时拦、滚到格；「这次更新」那几格在核对那一步点「确认保存」时拦。
  // 都只在点过之后才显在格下，之后随输入实时更新。
  const allMissing = legalEntityProfileMissingFields(sendingDraft);
  const countryMismatch = !!registrationCountry && !!draft.addressCountry && draft.addressCountry !== registrationCountry;
  if (countryMismatch) allMissing.push({ path: 'profiles[0].registeredAddress', label: '注册地址国家 / 地区须与主体注册地一致' });
  const missing = allMissing.filter((field) => !commitPaths.includes(field.path));
  const commitMissing = allMissing.filter((field) => commitPaths.includes(field.path));
  const [attempted, setAttempted] = useState(false);
  const [commitAttempted, setCommitAttempted] = useState(false);
  const problems = problemsWithMissing(form.problems, [...(attempted ? missing : []), ...(commitAttempted ? commitMissing : [])]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  // 登记册答的问题落在「这次更新」那几格上（生效时间早于上一版、版本号对不上）：那几格只在核对框里，把它重新打开。
  const commitRefused = commitPaths.some((path) => (form.problems[path]?.length ?? 0) > 0);
  useEffect(() => {
    if (commitRefused) setConfirming(true);
  }, [commitRefused]);
  // 要人看的那一格可能在另一签上：先换签，晚一帧再滚——那一签要等这次重绘之后才显出来，藏着的格滚不到。
  const showField = (path: string) => {
    if (optional.current) optional.current.open = true;
    onShowTab?.(formTabOf(path));
    requestAnimationFrame(() => scrollToField(bodyRef.current, path));
  };
  // 登记册点了资料内容里某一格的问题：把人带到那一格所在的签。「这次更新」那几格的归核对框（commitRefused）。
  const refusedPath = Object.keys(form.problems).find((path) => (form.problems[path]?.length ?? 0) > 0 && !commitPaths.includes(path));
  useEffect(() => {
    if (refusedPath !== undefined) showField(refusedPath);
    // 只在被点的那一格换了的时候带一次：showField 每次渲染都是新函数。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refusedPath]);
  const save = () => {
    if (missing.length > 0) {
      setAttempted(true);
      showField(missing[0].path);
      return;
    }
    setConfirming(true);
  };
  const confirm = () => {
    if (commitMissing.length > 0) {
      setCommitAttempted(true);
      return;
    }
    setConfirming(false);
    void form.sendVia(async (sending, submitDraft) => {
      if (!await guard.check()) return null;
      return submitDraft(legalEntityProfilePayloadOf(basisEdited ? sending : { ...sending, basis: autoBasis }, timeZone), sending);
    });
  };

  const fieldsOf = (groups: readonly ProfileFieldGroupId[], hideTitle: boolean) => (
    <div className="flex flex-col gap-5">
      <LegalEntityProfileFields
        draft={draft}
        patch={patch}
        problems={problems}
        locked={locked}
        onLeave={onRequestLeave}
        companyName={companyName}
        registrationCountry={registrationCountry}
        groups={groups}
        hideTitleOf={hideTitle ? groups : undefined}
      />
    </div>
  );
  // 联系人签给了槽位时（renderContacts）这里只摆前四张卡，联系人那一组落到联系人签；没有槽位时它是第五张。
  const sections = profileSectionOrder.map((id) => profileSections[id]).filter((section) => section.id !== 'contacts' || !renderContacts);

  const cardsOf = (ids: readonly ProfileSectionId[]) =>
    sections
      .filter((section) => ids.includes(section.id))
      .map((section) => (
        <ProfileReadoutCard key={section.id} icon={sectionIcons[section.id]} title={section.title}>
          {fieldsOf(section.groups, section.groups.length === 1)}
        </ProfileReadoutCard>
      ));

  return (
    <>
      <div ref={bodyRef} className="min-w-0">
            <div className="flex flex-col gap-3">
              {first && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-idpxyz-border pb-3">
                <div>
                  <h3 className="type-value font-semibold text-idpxyz-accent">2　完善开票资料</h3>
                </div>
                <Button size="sm" variant="outline" disabled={locked} onClick={() => onRequestLeave(null)}>稍后完善</Button>
              </div>}
              {!first && <BaseLine
                base={base}
                current={current}
                baseContent={baseContent}
                known={known}
                knownFailed={knownFailed}
                onRetryKnown={onRetryKnown}
                noCurrentNote={noCurrentNote}
                locked={locked}
                onSwitch={switchBase}
              />}
              <WaitingVersionNote waiting={waitingProfileRevision(known, current?.revision, Date.now())} />
              {/* 外层是读出的同名容器：卡按它的宽度排一栏或两栏（legal-entity-profile-readout.css），与读出同一个断点。 */}
              <div className="legal-entity-profile-readout">
                {first ? <div className="flex flex-col gap-3">
                  {cardsOf(['invoicing'])}
                  <ProfileReadoutCard icon={UserRound} title="地址与联系方式">{fieldsOf(['addresses'], true)}</ProfileReadoutCard>
                  <details ref={optional} className="rounded border border-idpxyz-border p-3 type-body">
                    <summary className="cursor-pointer text-idpxyz-breadcrumb">选填 · 公司概况、代表人和收款账户</summary>
                    <div className="mt-3 flex flex-col gap-3">
                      {cardsOf(['company'])}
                      {fieldsOf(['representative'], false)}
                      {cardsOf(['bankAccounts'])}
                    </div>
                  </details>
                  {!renderContacts && cardsOf(['contacts'])}
                </div> : <ProfileCardColumns left={cardsOf(leftColumn)} right={cardsOf(rightColumn)}>
                  {cardsOf(sections.filter((section) => !leftColumn.includes(section.id) && !rightColumn.includes(section.id)).map((section) => section.id))}
                </ProfileCardColumns>}
              </div>
            </div>
      </div>
      {renderContacts ? renderContacts(fieldsOf(contactsOnly, true)) : null}
      {/* 核对是一个框、不占哪一签：表单分住在概要与联系人两签，核对的是两签合起来的这一版。 */}
      <Dialog open={confirming} onOpenChange={(open) => (locked ? undefined : setConfirming(open))}>
        <DialogContent
          className="flex max-h-[90vh] max-w-3xl flex-col overflow-hidden"
          // 焦点落在「确认保存」上：默认会落进第一格（来源单据）并把自动写好的那句全选，像是在催人改它。
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            confirmButtonRef.current?.focus();
          }}
        >
          <DialogHeader>
            <div>
              <DialogTitle>保存前核对</DialogTitle>
              <DialogDescription className="mt-1">确认后登记为新的一版，历次版本都保留。</DialogDescription>
            </div>
          </DialogHeader>
          <DialogBody className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col gap-5">
              {comparison !== null && current !== null ? (
                <ChangePreview
                  comparison={comparison}
                  current={current}
                  nextRevision={form.effectiveDraft.revision}
                  effectiveFrom={draft.effectiveFrom}
                  timeZone={timeZone}
                />
              ) : (
                <div>
                  <h3 className="type-section font-semibold text-idpxyz-textBright">登记公司资料</h3>
                  <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">保存后生成第 {form.effectiveDraft.revision.trim() || '?'} 版。</p>
                </div>
              )}
              {!draft.invoiceTitle.trim() && <p className={'type-body ' + statusToneText.warning} role="status">未填写开票主抬头，本版资料生效后将无法开票。</p>}
              <FormGroup title="变更信息">
                <FieldAnchor path="profiles[0].basis">
                  <Field label="来源单据 *" help={companyHelp.change} path="profiles[0].basis" problems={problems}>
                    <div className="flex items-center gap-2">
                      <Input
                        aria-label="来源单据"
                        value={basisEdited ? draft.basis : autoBasis}
                        readOnly={locked}
                        className="font-mono type-value"
                        placeholder="营业执照、税务登记或审批单号"
                        onChange={(event) => {
                          setBasisEdited(true);
                          patch({ basis: event.target.value });
                        }}
                      />
                      {basisEdited ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="shrink-0 type-body text-idpxyz-breadcrumb"
                          disabled={locked}
                          onClick={() => {
                            setBasisEdited(false);
                            patch({ basis: '' });
                          }}
                        >
                          恢复建议值
                        </Button>
                      ) : null}
                    </div>
                  </Field>
                </FieldAnchor>
                <FieldAnchor path="profiles[0].effectiveFrom">
                  <WallTimeField
                    label="生效时间 *"
                    help={companyHelp.effectiveTime}
                    path="profiles[0].effectiveFrom"
                    problems={problems}
                    value={draft.effectiveFrom}
                    locked={locked}
                    timeZone={timeZone}
                    onChange={(effectiveFrom) => patch({ effectiveFrom })}
                  />
                </FieldAnchor>
              </FormGroup>
            </div>
          </DialogBody>
          <DialogFooter>
            {commitAttempted && commitMissing.length > 0 ? (
              <p role="alert" className="mr-auto type-body text-idpxyz-danger">
                还差：{commitMissing.map((field) => field.label).join('、')}
              </p>
            ) : null}
            <Button variant="outline" disabled={locked} onClick={() => setConfirming(false)}>
              返回修改
            </Button>
            <Button ref={confirmButtonRef} variant="default" className={primaryActionClass} disabled={locked} onClick={confirm}>
              确认保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {changesSlot ? createPortal(<LiveChanges comparison={comparison} missing={missing} />, changesSlot) : null}
      {renderFooter(
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 type-body">
          {/* 还差哪几格必填一直说着：点过保存之前是平常的字，点过之后才标红——没动手就一片红是在催人。 */}
          {changed && missing.length > 0 ? (
            <p role={attempted ? 'alert' : undefined} className={attempted ? 'text-idpxyz-danger' : 'text-idpxyz-breadcrumb'}>
              待填写 {missing.length} 项 · {missing.map((field) => field.label).join('、')}
            </p>
          ) : null}
          <RegistrationAnswerNote
            state={form.state}
            owner={info.owner}
            outcomeLabels={legalEntityProfileOutcomeLabels}
            problemNote={problemNote}
          />
          {guard.conflict && <p role="alert" className="text-idpxyz-danger">{guard.conflict}</p>}
          {!changed && form.state.kind === 'idle' ? <p className="text-idpxyz-breadcrumb">暂无修改</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" disabled={locked} onClick={() => onRequestLeave(null)}>
            取消
          </Button>
          <Button
            variant="default"
            className={primaryActionClass}
            onClick={save}
            disabled={locked || known === null || !form.canSend || !changed}
          >
            {locked ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>,
      )}
    </>
  );
}

/**
 * 表单顶上那一行：内容格基于哪一版、怎么换（票面第 1 项）。只占一行、不画框——它是交代，不是要填的东西；「带入旧版本」
 * 点了才在同一行展开选单，多数人用不到。
 */
function BaseLine({
  base,
  current,
  baseContent,
  known,
  knownFailed,
  onRetryKnown,
  noCurrentNote,
  locked,
  onSwitch,
}: {
  base: DraftBase;
  current: ProfileContent | null;
  baseContent: ProfileContent | null;
  known: LegalEntityProfileRevisionRecord[] | null;
  knownFailed: boolean;
  onRetryKnown: () => void;
  noCurrentNote: string | null;
  locked: boolean;
  onSwitch: (next: DraftBase, content: ProfileContent | null) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [sourceRevision, setSourceRevision] = useState('');
  const options = [...(known ?? [])].sort((a, b) => b.revision - a.revision);
  const source = known?.find((row) => String(row.revision) === sourceRevision) ?? null;
  const link = 'text-idpxyz-accent underline-offset-2 hover:underline disabled:opacity-60';
  const dot = <span className="text-idpxyz-breadcrumb" aria-hidden="true">·</span>;
  const versionOf = (content: ProfileContent) => (
    <>
      <span className="font-medium text-idpxyz-text">{profileRevisionLabel(content.revision)}</span>（
      <Instant value={content.effectiveFrom} precision="day" /> 起生效）
    </>
  );
  // 空白：是第一版，还是当前没有生效版、或人主动改成空白的，各说各的。
  const lead =
    base.kind === 'current' && current !== null ? (
      <>基于 {versionOf(current)}修改，没动的内容原样带着</>
    ) : base.kind === 'revision' && baseContent !== null ? (
      <>已带入 {versionOf(baseContent)}的内容</>
    ) : current !== null ? (
      <>从空白开始。保存后，未填写的原有内容将被清空。</>
    ) : (
      <>{noCurrentNote ?? '请先核对资料版本'}</>
    );
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 type-body leading-6 text-idpxyz-breadcrumb">
      <span>{lead}</span>
      {current !== null && base.kind !== 'current' ? (
        <>
          {dot}
          <button type="button" className={link} disabled={locked} onClick={() => onSwitch({ kind: 'current' }, current)}>
            改回基于{profileRevisionLabel(current.revision)}
          </button>
        </>
      ) : null}
      {base.kind !== 'blank' ? (
        <>
          {dot}
          <button type="button" className={link} disabled={locked} onClick={() => onSwitch({ kind: 'blank' }, null)}>
            改为从空白开始
          </button>
        </>
      ) : null}
      {options.length > 0 && !picking ? (
        <>
          {dot}
          <button type="button" className={link} disabled={locked} onClick={() => setPicking(true)}>
            带入旧版本
          </button>
        </>
      ) : null}
      {picking ? (
        <>
          {dot}
          <select
            aria-label="带入哪一版"
            disabled={locked}
            value={sourceRevision}
            onChange={(event) => setSourceRevision(event.target.value)}
            className="h-7 min-w-0 max-w-full rounded-md border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body text-idpxyz-text"
          >
            <option value="">选择资料版本</option>
            {options.map((row) => (
              <option key={row.revision} value={row.revision}>
                {profileRevisionLabel(row.revision)} · {formatInstant(row.effectiveFrom, { precision: 'day' })} 起生效
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="sm"
            className="type-body"
            disabled={locked || source === null}
            onClick={() => {
              if (source) onSwitch({ kind: 'revision', revision: source.revision }, source);
              setPicking(false);
            }}
          >
            带入
          </Button>
        </>
      ) : null}
      {knownFailed ? (
        <>
          {dot}
          <span>版本清单读取失败</span>
          <Button variant="outline" size="sm" className="type-body" disabled={locked} onClick={onRetryKnown}>
            重试
          </Button>
        </>
      ) : null}
    </p>
  );
}

/**
 * 查某个日期的资料（留空即此刻）。答资料不全照写原因——那是明确的非成功，开立方据此拒开，这里不拿默认值补。
 * 日期可改到未来，看登记了未来生效的那一版到时会不会接上。
 */
function CurrentProfile({
  legalEntityId,
  typeNameOf,
}: {
  legalEntityId: string;
  typeNameOf: RegistrationNumberTypeNameOf;
}) {
  const timeZone = currentDisplayTimeZone();
  const [at, setAt] = useTabViewState('legal-entity.profile-at', '');
  const [answer, setAnswer] = useState<ApiResult<LegalEntityProfileResolutionResponseBody> | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const instant = resolutionInstantOf(at, timeZone, new Date());
  const askable = instant !== null;

  useEffect(() => {
    // 时刻在 effect 里现取：「此刻」每次渲染都不同，放进依赖会一直重取。
    const moment = resolutionInstantOf(at, timeZone, new Date());
    if (moment === null) return;
    let cancelled = false;
    setAnswer(null);
    void resolveLegalEntityProfile(legalEntityId, moment).then((next) => {
      if (!cancelled) setAnswer(next);
    });
    return () => {
      cancelled = true;
    };
  }, [legalEntityId, at, timeZone, reloadKey]);

  const retry = () => setReloadKey((value) => value + 1);
  return (
    <div className="mt-1 flex flex-col gap-2">
      <div className="mt-3 max-w-80 rounded-md border border-idpxyz-border bg-idpxyz-sidebar p-3">
        <WallTimeField
          label="查询日期（留空即此刻）"
          path="at"
          problems={askable ? {} : { at: ['查询日期要是可解析的日期时间'] }}
          value={at}
          locked={false}
          timeZone={timeZone}
          onChange={setAt}
        />
      </div>
      {askable ? <ResolutionAnswer answer={answer} legalEntityId={legalEntityId} retry={retry} typeNameOf={typeNameOf} /> : null}
    </div>
  );
}

function ResolutionAnswer({
  answer,
  legalEntityId,
  retry,
  typeNameOf,
}: {
  answer: ApiResult<LegalEntityProfileResolutionResponseBody> | null;
  legalEntityId: string;
  retry: () => void;
  typeNameOf: RegistrationNumberTypeNameOf;
}) {
  if (answer === null) return <p className={note}>正在读取该日期的公司资料…</p>;
  if (answer.kind === 'unconfigured') {
    return (
      <p className={note}>公司资料读取服务未配置，暂时无法查看。</p>
    );
  }
  if (isOperatorRefusal(answer)) {
    return <OperatorRefusalNote kind={answer.kind} what="公司资料按日期查询" className={note} />;
  }
  if (answer.kind === 'callerProblem') {
    return (
      <div className={note}>
        <p>调用方式问题：{problemNote(answer.code)}</p>
        <TechnicalDetails rows={httpRows(answer.status, answer.code)} />
      </div>
    );
  }
  if (answer.kind === 'noAnswer') {
    return (
      <SectionError
        title="没有得到答案"
        description={problemNote(answer.code)}
        technical={httpRows(answer.status, answer.code)}
        onRetry={retry}
      />
    );
  }
  if (answer.kind === 'transport') {
    return <SectionError title="没有读到数据" description={transportNote(answer.message)} onRetry={retry} />;
  }
  const body = answer.body;
  if (body.legalEntityId !== legalEntityId) {
    return (
      <p className={note}>
        答案回显的公司主体（{body.legalEntityId}）与所问（{legalEntityId}）不符，已丢弃。
      </p>
    );
  }
  const status = legalEntityProfileStatusOf(body);
  const effective = body.effectiveRevision;
  return (
    <div className="type-body">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusPill label={`开票资料：${status.label}`} tone={status.tone} />
        <span className="text-idpxyz-breadcrumb">
          查询日期 <Instant value={body.at} precision="day" />
        </span>
      </div>
      <p className="mt-1 text-idpxyz-breadcrumb">{status.description}</p>
      {effective !== undefined ? (
        <dl className="mt-2 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1">
          <dt className="text-idpxyz-breadcrumb">生效版本</dt>
          <dd>
            {profileRevisionLabel(effective.revision)} · <Instant value={effective.effectiveFrom} precision="day" /> 起生效 · 来源单据{' '}
            <span className="font-mono type-value">{effective.basis}</span>
          </dd>
        </dl>
      ) : null}
      {effective ? <LegalEntityProfileContent content={effective} typeNameOf={typeNameOf} /> : null}
    </div>
  );
}
