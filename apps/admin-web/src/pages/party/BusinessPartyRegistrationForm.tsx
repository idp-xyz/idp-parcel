import { useEffect, useState } from 'react';
import { Building2, Receipt } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { moduleInfoById } from '../../navigation';
import { RegistrationAnswerNote } from '../../components/registration';
import { currentDisplayTimeZone } from '../moment';
import {
  listBusinessParties,
  partyIdentityOutcomeLabels,
  registerCommercial,
  type BusinessPartyRecord,
  type PartyRelationshipRecord,
} from './api';
import { labelOf, partyRoleHints, partyRoleLabels, problemNote, type PartyRoleCode } from './presentation';
import { Field, Problems, fieldLabel } from './PublicationFormFields';
import { AdvancedGroup, FormGroup, WallTimeField, useRegistrationForm } from './party-registration-fields';
import { businessPartyLocalProblems, businessPartyPayloadOf, type BusinessPartyDraft } from './business-party-form';
import {
  effectiveOnboardingDraft,
  emptyPartyOnboardingDraft,
  nextPartyCode,
  onboardingDefaultBasis,
  onboardingGapPaths,
  onboardingPartyDraftOf,
  onboardingPlanText,
  onboardingRelationshipDrafts,
  onboardingRoleCodes,
  onboardingSubmitGaps,
  partyCodePrefixOf,
  partyCodeQueryOf,
  runOnboardingSave,
  type OnboardingSaveResult,
  type PartyOnboardingDraft,
} from './business-party-onboarding';
import { partyRelationshipPayloadOf } from './party-relationship-form';
import { wallTimeOf } from './party-relationship-end-form';
import { ProfileReadoutCard } from './LegalEntityProfileReadout';
import { BusinessPartyIdentificationFields } from './BusinessPartyIdentificationFields';
import { BusinessPartySimilarParties } from './BusinessPartySimilarParties';
import './business-party-create.css';

/**
 * 「新增往来单位」表单：一张表单办完「这是我们的新客户 / 新供应商」这一件事——登记这家单位，并登记它对我方公司担任的角色
 * （拆法、编码与关系编号的生成规则、串着发的次序都在 business-party-onboarding.ts）。
 *
 * 主区只问三样：名称、它是我们的什么、对哪家我方公司。编码按角色自动取下一个号、生效时间预填打开表单的这一刻、来源单据不填
 * 就记一句缺省的话，都收在「高级」里看得见、改得了；合作关系缺省保存后立即生效，要另行批准的在「高级」里勾成待确认。
 * 联系人、地址、开票与收款账户是资料，保存后在这家单位的页上补——那是另一本册子，新增时不拦人。
 *
 * 这张表单只登新单位：填的编码已在册时就地说明并指去那家单位的页，不把它当成一笔更新送出去——更正住在那一页上，带着它
 * 已登的内容。
 *
 * **本组件不裁任何门、不判领域规则**（伞票 admin-write-faces/07 硬句）：双方是否生效、角色是否成立、名称与号是否合格，一律
 * 原样送上去让登记册逐格答。单位落册而某一段合作关系没过时表单停在原地：单位那几格锁住，改了再保存只发没落的那几段。
 *
 * 版式：各组是带标题的卡（ProfileReadoutCard）；旁边一栏随名称与编码的输入列出名录里相近的单位（BusinessPartySimilarParties.tsx），
 * 只提醒、不拦保存；「取消」「保存」在底部固定的动作条里。排法在 business-party-create.css。
 */
export interface BusinessPartyRegistrationFormProps {
  /** 页面已取回的参与方列表：填的编码已在册时据它说出是哪一家。没取到传 null。 */
  knownParties: readonly BusinessPartyRecord[] | null;
  /** 页面按类别「我方公司」取回的那一问：「对哪家我方公司」的候选。没取到传 null。 */
  ourCompanies: readonly BusinessPartyRecord[] | null;
  /** 页面已取回的关系列表：生成关系编号时避开已用的。没取到传 null。 */
  knownRelationships: readonly PartyRelationshipRecord[] | null;
  /** 单位与各段合作关系都落册后回调，交回登记成的那一笔单位；页面据它重取并选中刚登的那一行。 */
  onRegistered: (sent: BusinessPartyDraft | null) => void;
  /** 草稿有没有没提交的输入；页面据此决定离开登记视图前要不要先确认。卸载时报 false。 */
  onUnsavedChange?: (unsaved: boolean) => void;
  /** 动作条里的「取消」：离开登记视图。有没提交的输入时要不要先问由页面管，这里只报「人点了取消」。 */
  onCancel: () => void;
}

const info = moduleInfoById['business-parties'];
const advancedPaths = [onboardingGapPaths.partyId, onboardingGapPaths.effectiveFrom, 'businessParties[0].basis'] as const;
const chipClass = (on: boolean, locked: boolean) =>
  `inline-flex items-center gap-2 rounded-md border px-3 py-1.5 type-value ${locked ? '' : 'cursor-pointer'} ${
    on ? 'border-idpxyz-accent bg-idpxyz-activeItem text-idpxyz-textBright' : 'border-idpxyz-border text-idpxyz-text hover:bg-idpxyz-hover'
  }`;

export function BusinessPartyRegistrationForm({
  knownParties,
  ourCompanies,
  knownRelationships,
  onRegistered,
  onUnsavedChange,
  onCancel,
}: BusinessPartyRegistrationFormProps) {
  // 生效时间预填打开表单的这一刻。只取一次：空白草稿要是每次渲染都换一个时刻，「有没有没提交的输入」就永远是有。
  const [openedAt] = useState(() => wallTimeOf(new Date().toISOString(), currentDisplayTimeZone()));
  const form = useRegistrationForm<PartyOnboardingDraft>({
    kind: 'business-party',
    empty: () => emptyPartyOnboardingDraft(openedAt),
    // 只登新单位，序号恒为 1。
    suggestion: () => 1,
    localProblems: businessPartyLocalProblems,
    payloadOf: (draft, timeZone) => businessPartyPayloadOf(onboardingPartyDraftOf(draft), timeZone),
    landedOutcome: 'REGISTERED',
    // 落地由下面的 save 在各步都过之后报：壳的这一个只认单位那一步，报早了页面会在合作关系还没登时就离开。
    onLanded: () => undefined,
  });
  const { draft, patch, locked, timeZone, unsaved } = form;
  useEffect(() => {
    onUnsavedChange?.(unsaved);
  }, [onUnsavedChange, unsaved]);
  useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);

  // 建议编码：问登记册这个前缀用到第几号（partyCodeQueryOf）。前缀随角色变，换了就重问；没答出时没有建议值，保存时请人手填。
  const prefix = partyCodePrefixOf(draft.roles);
  const [codeBook, setCodeBook] = useState<{ prefix: string; ids: readonly string[] | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listBusinessParties(partyCodeQueryOf(prefix)).then((answer) => {
      if (cancelled) return;
      setCodeBook({ prefix, ids: answer.kind === 'outcome' ? answer.body.parties.map((row) => row.partyId) : null });
    });
    return () => {
      cancelled = true;
    };
  }, [prefix]);
  const codeIds = codeBook?.prefix === prefix ? codeBook.ids : null;
  const suggestedCode = codeIds === null ? null : nextPartyCode(prefix, [...codeIds, ...(knownParties ?? []).map((row) => row.partyId)]);
  const codePending = codeBook?.prefix !== prefix;

  // 候选只列此刻已生效的我方公司：登记册要求双方在关系开始时都已生效，列出未生效或已停用的只会换来一次拒绝。
  const candidates = (ourCompanies ?? []).filter((row) => row.status === 'EFFECTIVE');
  const candidateIds = candidates.map((row) => row.partyId);
  const filled = effectiveOnboardingDraft(draft, suggestedCode, candidateIds);
  const partyLanded = draft.registeredPartyId !== '';
  const identityLocked = locked || partyLanded;

  // 按原串找而不裁空白：载荷也不裁，" X" 送上去就是另一个身份，这里若裁了就会把它说成「已在册」。
  const taken = partyLanded ? undefined : knownParties?.find((row) => row.partyId === filled.partyId);
  const collision: Record<string, string[]> = taken
    ? { [onboardingGapPaths.partyId]: [`这个编码已登记为「${taken.partyName}」，换一个；要改那家单位，在名录里点开它。`] }
    : {};
  // 必填空格在点过保存之后才进问题表：表单刚打开不先红一片。
  const [attempted, setAttempted] = useState(false);
  const gaps = attempted ? onboardingSubmitGaps(filled, candidateIds.length) : {};
  const problems = { ...form.problems, ...collision, ...gaps };

  // 上一轮停在了哪一步：单位落了而某一段合作关系没过时，答复区前面要说清哪些已经登上、停在哪一段。
  const [stopped, setStopped] = useState<OnboardingSaveResult['stopped']>(null);
  const companyNameOf = (partyId: string) => candidates.find((row) => row.partyId === partyId)?.partyName ?? partyId;
  const finish = (sent: PartyOnboardingDraft) => onRegistered(onboardingPartyDraftOf(sent));
  const save = () => {
    if (Object.keys(onboardingSubmitGaps(filled, candidateIds.length)).length > 0 || taken !== undefined) {
      setAttempted(true);
      return;
    }
    form.sendVia(async () => {
      // 已落的那几段不算「已用」：否则重取了关系册之后再保存，同一段会被拼成 -2、再登一遍。
      const takenRelationshipIds = (knownRelationships ?? [])
        .map((row) => row.relationshipId)
        .filter((id) => !filled.registeredRelationshipIds.includes(id));
      const relationships = onboardingRelationshipDrafts(filled, wallTimeOf(new Date().toISOString(), timeZone), takenRelationshipIds);
      const result = await runOnboardingSave(filled, relationships, {
        party: (party) => registerCommercial('business-party', businessPartyPayloadOf(party, timeZone)),
        relationship: (relationship) => registerCommercial('party-relationship', partyRelationshipPayloadOf(relationship, timeZone)),
      });
      // 落了的步骤记回草稿，编码钉在登记成的那一个上。
      patch({
        registeredPartyId: result.draft.registeredPartyId,
        registeredRelationshipIds: result.draft.registeredRelationshipIds,
        ...(result.draft.registeredPartyId !== '' ? { partyId: result.draft.registeredPartyId } : {}),
      });
      setStopped(result.stopped);
      if (result.stopped === null) finish(result.draft);
      return result.answer;
    });
  };

  const toggleRole = (code: string) =>
    patch({ roles: draft.roles.includes(code) ? draft.roles.filter((role) => role !== code) : [...draft.roles, code] });
  const toggleCompany = (partyId: string) => {
    const chosen = filled.ourCompanies ?? [];
    patch({ ourCompanies: chosen.includes(partyId) ? chosen.filter((id) => id !== partyId) : [...chosen, partyId] });
  };

  // 高级组：null 即操作者还没点过；有问题落在里面的格上时自动展开。
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);
  const advancedOpen = advancedChoice ?? advancedPaths.some((path) => (problems[path]?.length ?? 0) > 0);
  const codeSummary = partyLanded
    ? `编码 ${draft.registeredPartyId}`
    : draft.partyId !== ''
      ? `编码 ${draft.partyId}（手填）`
      : suggestedCode !== null
        ? `编码 ${suggestedCode}（自动）`
        : codePending
          ? '正在取编码'
          : '编码没有取到，请展开填写';
  const advancedSummary = [
    codeSummary,
    draft.effectiveFrom === openedAt ? '此刻生效' : '生效时间已改',
    draft.basis.trim() === '' ? `来源单据记「${onboardingDefaultBasis}」` : `来源单据 ${draft.basis.trim()}`,
    ...(draft.roles.length > 0 && draft.pendingApproval ? ['合作关系先登为待确认'] : []),
  ].join(' · ');

  const stoppedNote =
    stopped?.step === 'relationship'
      ? `单位已登记为 ${draft.registeredPartyId}。它对 ${companyNameOf(stopped.relationship.counterparty)} 担任${labelOf(partyRoleLabels, stopped.relationship.role)}这一段没有登上，原因在下面；改好后再点保存，已登上的不会重登。`
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="business-party-create-body min-h-0 flex-1 overflow-y-auto">
        <div className="business-party-create-wrap">
          <ProfileReadoutCard icon={Building2} title="这家单位">
            <div className="flex flex-col gap-5">
              <FormGroup title="这家单位" titleHidden>
                <div className="md:col-span-2">
                  <Field label="名称 *" path={onboardingGapPaths.name} problems={problems}>
                    <Input
                      value={draft.name}
                      readOnly={identityLocked}
                      className="type-value"
                      placeholder="如 深圳某某跨境电商有限公司"
                      onChange={(event) => patch({ name: event.target.value })}
                    />
                  </Field>
                </div>

                <div className="md:col-span-2" role="group" aria-label="它是我们的">
                  <span className={fieldLabel}>它是我们的</span>
                  <div className="flex flex-wrap gap-2">
                    {onboardingRoleCodes.map((code) => {
                      const on = draft.roles.includes(code);
                      return (
                        <label key={code} className={chipClass(on, locked)}>
                          <input type="checkbox" checked={on} disabled={locked} onChange={() => toggleRole(code)} />
                          {labelOf(partyRoleLabels, code)}
                        </label>
                      );
                    })}
                  </div>
                  <span className="mt-1 block type-body leading-5 text-idpxyz-breadcrumb">
                    可以多选。暂时说不清就不选，先把单位登上，合作关系以后在它的页上再登。
                  </span>
                  {/* 选中的每个角色说一句它是什么意思、登了之后还要办什么（partyRoleHints）。 */}
                  {draft.roles.length > 0 ? (
                    <ul className="mt-1.5 flex flex-col gap-1 type-body leading-5 text-idpxyz-text">
                      {onboardingRoleCodes
                        .filter((code) => draft.roles.includes(code))
                        .map((code) => (
                          <li key={code}>
                            <span className="font-medium">{labelOf(partyRoleLabels, code)}：</span>
                            {partyRoleHints[code as PartyRoleCode]}
                          </li>
                        ))}
                    </ul>
                  ) : null}
                </div>

                {draft.roles.length > 0 ? (
                  <div className="md:col-span-2" role="group" aria-label="对哪家我方公司" data-field-path={onboardingGapPaths.ourCompanies}>
                    <span className={fieldLabel}>对哪家我方公司 *</span>
                    {ourCompanies === null ? (
                      <p className="type-body leading-5 text-idpxyz-breadcrumb">正在读我方公司…</p>
                    ) : candidates.length === 0 ? (
                      <p className="type-body leading-5 text-idpxyz-breadcrumb">还没有已生效的我方公司。</p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {candidates.map((row) => {
                          const on = (filled.ourCompanies ?? []).includes(row.partyId);
                          return (
                            <label key={row.partyId} className={chipClass(on, locked)}>
                              <input type="checkbox" checked={on} disabled={locked} onChange={() => toggleCompany(row.partyId)} />
                              {row.partyName}
                            </label>
                          );
                        })}
                      </div>
                    )}
                    <Problems lines={problems[onboardingGapPaths.ourCompanies]} />
                  </div>
                ) : null}
              </FormGroup>

              <AdvancedGroup open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} summary={advancedSummary}>
                <Field label="编码" path={onboardingGapPaths.partyId} problems={problems}>
                  <Input
                    value={partyLanded ? draft.registeredPartyId : draft.partyId}
                    readOnly={identityLocked}
                    className="font-mono type-value"
                    placeholder={suggestedCode ?? (codePending ? '正在取下一个编码…' : '如 SUP-00001')}
                    onChange={(event) => patch({ partyId: event.target.value })}
                  />
                  <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                    留空就用自动取的下一个号。想用自己的编码规则直接填；登记后不能改，前后不要带空格。
                  </span>
                </Field>

                <WallTimeField
                  label="生效时间"
                  path={onboardingGapPaths.effectiveFrom}
                  problems={problems}
                  value={draft.effectiveFrom}
                  locked={identityLocked}
                  timeZone={timeZone}
                  onChange={(effectiveFrom) => patch({ effectiveFrom })}
                  note="预填的是打开这张表单的时刻；合作关系从同一刻开始。填未来的时间就先显示为待生效。"
                />

                <Field label="来源单据" path="businessParties[0].basis" problems={problems}>
                  <Input
                    value={draft.basis}
                    readOnly={identityLocked}
                    className="font-mono type-value"
                    placeholder={`合同编号、邮件或审批单号；不填记「${onboardingDefaultBasis}」`}
                    onChange={(event) => patch({ basis: event.target.value })}
                  />
                </Field>

                {draft.roles.length > 0 ? (
                  <label className="flex items-start gap-2 type-value text-idpxyz-text">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={draft.pendingApproval}
                      disabled={locked}
                      onChange={(event) => patch({ pendingApproval: event.target.checked })}
                    />
                    <span>
                      合作关系先登为待确认
                      <span className="block type-body leading-5 text-idpxyz-breadcrumb">
                        不勾则保存后立即生效；要等内部批准的勾上，批准后在「合作关系」里确认。
                      </span>
                    </span>
                  </label>
                ) : null}
              </AdvancedGroup>
            </div>
          </ProfileReadoutCard>

          {/* 在文档里紧跟第一张卡：只有一列时它就在人正在填的名称下面；宽处由样式表挪到右边一栏。 */}
          <BusinessPartySimilarParties name={draft.name} partyId={draft.partyId} className="business-party-create-similar" />

          <ProfileReadoutCard icon={Receipt} title="识别信息" extra="选填，以后可以用「更正名称与注册号」补">
            <div className="flex flex-col gap-5">
              <FormGroup
                title="识别信息（选填）"
                titleHidden
                description="注册号用来认出同一家公司有没有被登过两次；外部系统编码用来与财务等系统对上。"
              >
                <BusinessPartyIdentificationFields draft={draft} patch={patch} problems={problems} locked={identityLocked} />
              </FormGroup>
            </div>
          </ProfileReadoutCard>

          <p className="type-body leading-5 text-idpxyz-breadcrumb">
            联系人、地址、开票资料与收款账户不在这里填：保存后会打开这家单位，在它的页上补。
          </p>
        </div>
      </div>

      <footer className="business-party-create-footer shrink-0 border-t border-idpxyz-border bg-idpxyz-bg">
        <div className="business-party-create-footer-inner flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 type-body">
            {stoppedNote ? <p className="leading-5 text-idpxyz-text">{stoppedNote}</p> : null}
            <RegistrationAnswerNote state={form.state} owner={info.owner} outcomeLabels={partyIdentityOutcomeLabels} problemNote={problemNote} />
            {form.state.kind === 'idle' ? <p className="leading-5 text-idpxyz-breadcrumb">{onboardingPlanText(filled, companyNameOf)}</p> : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {partyLanded ? (
              <Button variant="outline" disabled={locked} onClick={() => finish(filled)}>
                先去看这家单位
              </Button>
            ) : (
              <Button variant="outline" disabled={locked} onClick={onCancel}>
                取消
              </Button>
            )}
            <Button variant="default" className={primaryActionClass} onClick={save} disabled={locked || !form.canSend}>
              {locked ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
      </footer>
    </div>
  );
}
