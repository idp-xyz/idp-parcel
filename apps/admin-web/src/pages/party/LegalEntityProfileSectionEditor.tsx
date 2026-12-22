import { companyHelp } from './legal-entity-help';
import { useProfileRevisionGuard } from './use-company-profiles';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, ConfirmDialog, Input } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote } from '../../components/registration';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, wallTimeOf } from '../moment';
import {
  legalEntityProfileOutcomeLabels,
  listRegistrationNumberTypes,
  type LegalEntityProfileContent as ProfileContent,
  type LegalEntityProfileRevisionRecord,
  type RegistrationNumberTypeListResponseBody,
} from './api';
import { CurrentLegalEntityProfile, useCurrentLegalEntityProfile } from './CurrentLegalEntityProfile';
import { FieldAnchor, LegalEntityProfileFields } from './LegalEntityProfileFields';
import { ChangePreview, scrollToField, useTypeNameOf, WaitingVersionNote } from './legal-entity-profile-form-parts';
import { compareLegalEntityProfiles, type ProfileComparison } from './legal-entity-profile-history';
import {
  legalEntityProfileDraftBasedOn,
  legalEntityProfileLocalProblems,
  legalEntityProfileMissingFields,
  legalEntityProfilePayloadOf,
  legalEntityProfileStatusOf,
  problemsWithMissing,
  profileComparisonContentOf,
  waitingProfileRevision,
  type LegalEntityProfileDraft,
} from './legal-entity-profile';
import { useLegalEntityRead } from './legal-entity-reads';
import {
  draftWithNewRow,
  draftWithSeed,
  profileSectionBasisOf,
  profileSections,
  seedIsBlank,
  splitMissingBySection,
  type ProfileSection,
  type ProfileSectionEditing,
} from './legal-entity-profile-sections';
import { AdvancedGroup, FormGroup, WallTimeField, useRegistrationForm } from './party-registration-fields';
import { problemNote, profileRevisionLabel } from './presentation';
import { Field, useLoaded } from './PublicationFormFields';
import { advancedGroupOpen } from './registration-form';

const info = moduleInfoById['group-legal-entities'];
const kind = 'legal-entity-profile';
const note = 'type-body leading-5 text-idpxyz-breadcrumb';

/**
 * 读出卡里的就地编辑（票 company-subject-section-edit/02，参考 SAP Fiori 对象页的显示态 / 编辑态）：点卡上「编辑」「添加…」，
 * 卡体从读出换成只装这一组格的表单，卡底一行「取消 / 保存」，其余卡照旧是读出。服务端只收整版资料，所以这里仍是
 * 「此刻的当前版 + 这一组的改动」拼成的整版新资料，机制与整张表单（LegalEntityProfileSection.tsx）同一套，只换容器。
 *
 * 先把当前版与版本清单现问回来（`fresh`）再挂表单：缓存那份可能早于别人刚落的一版，拿旧内容预填再保存会把那一版无声改回去。
 * 没有当前版无从「局部」改起，指路整张表单。
 */
export function ProfileSectionEditor({ editing, onClose }: { editing: ProfileSectionEditing; onClose: () => void }) {
  const { legalEntityId } = editing;
  const section = profileSections[editing.section];
  const current = useCurrentLegalEntityProfile(legalEntityId, undefined, { fresh: true });
  const revisions = useLegalEntityRead('profileRevisions', legalEntityId, undefined, { fresh: true });
  const typeCatalogue = useLoaded(listRegistrationNumberTypes);
  const known =
    revisions.answer?.kind === 'outcome' && revisions.answer.body.legalEntityId === legalEntityId ? revisions.answer.body.revisions : null;
  const knownFailed = revisions.answer !== null && known === null;
  const answer = current.answer;
  const resolved = answer?.kind === 'outcome' && answer.body.legalEntityId === legalEntityId ? answer.body : null;
  if (answer === null) return <p className={note}>正在读取当前资料，表单会基于它预填…</p>;
  if (resolved === null || !resolved.effectiveRevision) {
    return (
      <div className="flex flex-col items-start gap-3">
        {resolved === null ? (
          <CurrentLegalEntityProfile query={current}>{() => null}</CurrentLegalEntityProfile>
        ) : (
          <p className={note}>
            {legalEntityProfileStatusOf(resolved).label}。请先在「更新公司资料」中登记完整资料。
          </p>
        )}
        <Button variant="outline" size="sm" className="type-body" onClick={onClose}>
          关闭
        </Button>
      </div>
    );
  }
  return (
    <SectionForm
      legalEntityId={legalEntityId}
      section={section}
      addRow={editing.addRow}
      focus={editing.focus}
      seed={editing.seed}
      current={resolved.effectiveRevision}
      known={known}
      knownFailed={knownFailed}
      onRetryKnown={revisions.retry}
      typeCatalogue={typeCatalogue}
      onClose={onClose}
    />
  );
}

/**
 * 分区表单本体。来源单据按这次改动自动写（profileSectionBasisOf），人一改就按人的、可复位；生效时间预填打开时的此刻，与版本号
 * 一起收进高级组。本区的必填缺项点保存时点名并滚到格；别区的（例如改联系人时注册地址还空着）这张卡里没有那一格，列出来
 * 拦下保存、指路整张表单。落册后报一次 toast 并回到读出——读出由写口整域作废后自己重读；写口答了别的留在卡里原样示出。
 */
function SectionForm({
  legalEntityId,
  section,
  addRow,
  focus,
  seed,
  current,
  known,
  knownFailed,
  onRetryKnown,
  typeCatalogue,
  onClose,
}: {
  legalEntityId: string;
  section: ProfileSection;
  addRow: boolean;
  focus?: ProfileSectionEditing['focus'];
  seed?: ProfileSectionEditing['seed'];
  current: ProfileContent;
  known: LegalEntityProfileRevisionRecord[] | null;
  knownFailed: boolean;
  onRetryKnown: () => void;
  typeCatalogue: ApiResult<RegistrationNumberTypeListResponseBody> | null;
  onClose: () => void;
}) {
  const timeZone = currentDisplayTimeZone();
  // 未保存的基线就是打开时预填进去的那份：只有预填、人什么都没动，不算没提交。生效时间的「此刻」与从「添加」加的空行都算进基线。
  const opening = useMemo((): ReturnType<typeof draftWithSeed> => {
    const timed = { ...legalEntityProfileDraftBasedOn(legalEntityId, current), effectiveFrom: wallTimeOf(new Date(), timeZone) };
    return addRow ? draftWithNewRow(section, timed) : seed && seedIsBlank(seed) ? draftWithSeed(timed, seed) : { draft: timed, focusPath: null };
  }, [legalEntityId, current, section, addRow, seed, timeZone]);
  // 拖过来的联系人、地址放进草稿而不进基线：还没保存，离开前照样要问。
  const [placed] = useState(() => (seed && !seedIsBlank(seed) ? draftWithSeed(opening.draft, seed) : opening));
  const { addToast } = useToast();
  const guard = useProfileRevisionGuard(legalEntityId, known, current?.revision, onRetryKnown);
  const form = useRegistrationForm<LegalEntityProfileDraft>({
    kind,
    empty: () => opening.draft,
    initial: () => placed.draft,
    suggestion: () => guard.revision,
    localProblems: legalEntityProfileLocalProblems,
    payloadOf: legalEntityProfilePayloadOf,
    landedOutcome: 'REGISTERED',
    onLanded: (sent) => {
      addToast({ type: 'success', title: `${section.title}已更新${sent ? `，登记为${profileRevisionLabel(Number(sent.revision))}` : ''}` });
      onClose();
    },
  });
  const { draft, patch, locked } = form;
  const bodyRef = useRef<HTMLDivElement>(null);
  const focusPath = placed.focusPath ?? focus?.path;
  const address = (['officeAddress', 'correspondenceAddress'] as const).find((kind) => focusPath?.startsWith(`profiles[0].${kind}`));
  useEffect(() => {
    if (focusPath) scrollToField(bodyRef.current, focusPath);
  }, [focusPath]);
  const typeNameOf = useTypeNameOf(typeCatalogue);

  const [basisEdited, setBasisEdited] = useState(false);
  const comparison = compareLegalEntityProfiles(current, profileComparisonContentOf(form.effectiveDraft, timeZone), typeNameOf);
  const autoBasis = profileSectionBasisOf(section, comparison);
  // 内容没变就不登新版（票 06）：只改来源单据或生效时间不算改动；打开时替人开好的那一行，动手填之前也不算。
  const changed = form.unsaved && comparison.fields.some((field) => field.kind !== 'unchanged');
  const useAutoBasis = !basisEdited;
  // 将要送的那份：缺项判读、预览、提交都看它；落册簿记（landedKey）仍按草稿本身记。
  const sendingDraft = useAutoBasis ? { ...form.effectiveDraft, basis: autoBasis } : form.effectiveDraft;

  // 必填未填只在点过保存之后才显在格下与按钮旁；之后随输入实时更新，填上一格少一条。
  const [attempted, setAttempted] = useState(false);
  const { inside: missing, outside: outsideMissing } = splitMissingBySection(section, legalEntityProfileMissingFields(sendingDraft));
  const problems = attempted ? problemsWithMissing(form.problems, missing) : form.unsaved ? form.problems : {};
  const [preview, setPreview] = useState<ProfileComparison | null>(null);
  const save = () => {
    if (missing.length > 0) {
      setAttempted(true);
      scrollToField(bodyRef.current, missing[0].path);
      return;
    }
    setPreview(compareLegalEntityProfiles(current, profileComparisonContentOf(sendingDraft, timeZone), typeNameOf));
  };
  const send = () =>
    form.sendVia(async (sending, submitDraft) => {
      if (!await guard.check()) return null;
      return submitDraft(legalEntityProfilePayloadOf(useAutoBasis ? { ...sending, basis: autoBasis } : sending, timeZone), sending);
    });

  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const advancedOpen = advancedGroupOpen(advancedChoice, problems, ['profiles[0].effectiveFrom'], false);
  const advancedSummary = `生效时间 ${draft.effectiveFrom.trim().replace('T', ' ') || '未填'}`;

  // 不是模态：取消、表单里的站内链接要离开时，有没提交的输入先问一句。null 是取消，字符串是要去的地址。
  const [pendingLeave, setPendingLeave] = useState<{ href: string | null } | null>(null);
  const leave = (href: string | null) => {
    setPendingLeave(null);
    onClose();
    if (href !== null) window.location.hash = href;
  };
  const requestLeave = (href: string | null) => (form.unsaved ? setPendingLeave({ href }) : leave(href));

  return (
    <div ref={bodyRef} className="flex flex-col gap-4" role="form" aria-label={`更新${section.title}`}>
      {preview !== null ? (
        <ChangePreview
          comparison={preview}
          current={current}
          nextRevision={form.effectiveDraft.revision}
          effectiveFrom={draft.effectiveFrom}
          timeZone={timeZone}
          basis={sendingDraft.basis}
        />
      ) : (
        <>
          <p className="rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2 type-body leading-5 text-idpxyz-text">
            基于当前生效的 <span className="font-medium">{profileRevisionLabel(current.revision)}</span> 只改「{section.title}」，其余内容原样带着；
            保存后登记为新的一版。
          </p>
          <WaitingVersionNote waiting={waitingProfileRevision(known, current.revision, Date.now())} />
          <LegalEntityProfileFields
            draft={draft}
            patch={patch}
            problems={problems}
            locked={locked}
            onLeave={requestLeave}
            groups={section.groups}
            initialOpenRow={placed.row ?? focus?.row}
            initialOpenAddress={address}
            hideTitleOf={section.groups.length === 1 ? section.groups : undefined}
          />
          <FormGroup title="变更信息">
            <FieldAnchor path="profiles[0].basis">
              <Field label="来源单据 *" help={companyHelp.change} path="profiles[0].basis" problems={problems}>
                <div className="flex items-center gap-2">
                  <Input
                    aria-label="来源单据"
                    value={useAutoBasis ? autoBasis : draft.basis}
                    readOnly={locked}
                    className="font-mono type-value"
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
          </FormGroup>
          <AdvancedGroup open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} summary={advancedSummary}>
            <FieldAnchor path="profiles[0].effectiveFrom">
              <WallTimeField
                label="生效时间 *"
                path="profiles[0].effectiveFrom"
                problems={problems}
                value={draft.effectiveFrom}
                locked={locked}
                timeZone={timeZone}
                help={companyHelp.effectiveTime}
                onChange={(effectiveFrom) => patch({ effectiveFrom })}
              />
            </FieldAnchor>
            {knownFailed ? (
              <Button variant="outline" size="sm" className="type-body" disabled={locked} onClick={onRetryKnown}>
                重试读取版本清单
              </Button>
            ) : null}
          </AdvancedGroup>
        </>
      )}
      {/* 卡底动作条（Fiori 的页脚动作条收进卡里）：左边说话，右边动作、主动作靠右。 */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-t border-idpxyz-border pt-3">
        <div className="min-w-0 flex-1 type-body">
          {attempted && missing.length > 0 ? (
            <p role="alert" className="text-idpxyz-danger">
              待填写 {missing.length} 项 · {missing.map((field) => field.label).join('、')}
            </p>
          ) : null}
          {outsideMissing.length > 0 ? (
            <p role="alert" className="text-idpxyz-danger">
              其他分区待补充项 · {outsideMissing.map((field) => field.label).join('、')}。请在「更新公司资料」中补充。
            </p>
          ) : null}
          {guard.conflict && <p role="alert" className="text-idpxyz-danger">{guard.conflict}</p>}
          <RegistrationAnswerNote state={form.state} owner={info.owner} outcomeLabels={legalEntityProfileOutcomeLabels} problemNote={problemNote} />
          {!changed && preview === null && form.state.kind === 'idle' ? <p className="text-idpxyz-breadcrumb">暂无修改</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {preview !== null ? (
            <>
              <Button variant="outline" size="sm" className="type-body" disabled={locked} onClick={() => setPreview(null)}>
                返回修改
              </Button>
              <Button
                variant="default"
                size="sm"
                className={`${primaryActionClass} type-body`}
                disabled={locked}
                onClick={() => {
                  setPreview(null);
                  send();
                }}
              >
                {locked ? '保存中…' : '确认保存'}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" className="type-body" disabled={locked} onClick={() => requestLeave(null)}>
                取消
              </Button>
              <Button
                variant="default"
                size="sm"
                className={`${primaryActionClass} type-body`}
                onClick={save}
                disabled={locked || known === null || !form.canSend || outsideMissing.length > 0 || !changed}
              >
                {locked ? '保存中…' : '保存'}
              </Button>
            </>
          )}
        </div>
      </div>
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={pendingLeave !== null}
        tone="warning"
        title={pendingLeave?.href ? '离开这一页？' : '放弃修改？'}
        message="离开将放弃未保存的修改。"
        confirmLabel={pendingLeave?.href ? '离开' : '放弃'}
        cancelLabel="继续编辑"
        onConfirm={() => leave(pendingLeave?.href ?? null)}
        onCancel={() => setPendingLeave(null)}
      />
    </div>
  );
}
