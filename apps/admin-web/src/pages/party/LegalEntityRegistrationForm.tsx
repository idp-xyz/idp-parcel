import { useEffect, useState } from 'react';
import { Button, Card, CardContent, Input } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { RegistrationAnswerNote, RegistrationPanel, type RegistrationPanelState } from '../../components/registration';
import {
  commercialRegistrationEndpoints,
  listBusinessParties,
  partyIdentityOutcomeLabels,
  registerCommercial,
  type BusinessPartyListResponseBody,
  type GroupLegalEntityRecord,
  type RegistrationNumberTypeListResponseBody,
} from './api';
import { identityRevisionLabel, problemNote, registrationSnapshotHints, registrationTitles } from './presentation';
import { Field, Problems, ReferencePickerFor, fieldLabel, useLoaded, rowLabel } from './PublicationFormFields';
import {
  AdvancedGroup,
  FormGroup,
  RevisionField,
  RegistrationNumberHintLine,
  WallTimeField,
  businessPartyPickerOptions,
  useRegistrationForm,
} from './party-registration-fields';
import { advancedGroupOpen } from './registration-form';
import { wallTimeOf } from '../moment';
import { listIdentityRegistrationNumberTypes, useRegistrationNumberTypeCandidates } from './registration-number-type-candidates';
import { businessPartyPayloadOf } from './business-party-form';
import { useRefdataNames } from '../use-refdata-names';
import { listCountryEnablements, type EnablementListResponseBody } from '../reference-data/api';
import { enableCountriesHint, enabledCodesOf, enabledCountryOptions, notEnabledNote } from '../reference-data/enabled-codes';
import {
  activeTypeNames,
  companionPartyIdOf,
  defaultLegalEntityBasis,
  effectiveFromShortcuts,
  emptyLegalEntityDraft,
  identityNumberHintOf,
  identityTypeEmptyNote,
  identityTypeOptions,
  legalEntityDraftUnsaved,
  legalEntityLocalProblems,
  legalEntityPayloadOf,
  partyStepLanded,
  runPairedSave,
  suggestedRevision,
  type LegalEntityDraft,
  type LifetimeNumberDraft,
} from './legal-entity-form';

/**
 * 责任法人身份登记的逐字段表单（票 admin-web-group-legal-entities/02，身份层三格随票 legal-entity-profile/04 加入；
 * ADR-0101 决定八自裁：格少、低频、无矩阵，直接逐字段表单，不走「模板导入 → 草稿 → 批准 → 发布」那条为上百格矩阵设计的路）。壳与共用格在
 * party-registration-fields.tsx（与业务参与方页三份表单同一份），这里只摆本册的格。
 *
 * **本组件不算摘要、不裁任何门、不判领域规则**（伞票 admin-write-faces/07 硬句）：参与方在不在册、届时是否已生效、
 * 修订号连不连续、依据是否为空，一律原样送上去让服务端逐格答。本地只拦编码层的两件（修订号编不进正整数、
 * 生效时刻换不成 RFC 3339），纯函数在 legal-entity-form.ts。
 *
 * **建档一体化**（票 company-subject-ux/02）：公司名称登在往来单位档案上。缺省就填名称、保存时一并建档；这家公司早已是
 * 往来单位时，从名称格下那一句改成从参与方册上选。一并建档时保存串行两步：先打往来单位口、落了再打法人口，次序与停止
 * 条件在 runPairedSave；两步各自原样送、原样示答复，往来单位那一步的答复显在公司名称格下，法人那一步的显在保存钮旁。
 * 第一步落了、第二步没过时，名称与往来单位编码锁住、输入全留着，再保存只发第二步。两步串行是管理台把两次登记串起来，不加后端复合命令（spec「不变的决定」）。
 *
 * **不带租户格**：在线 Intake 从认证结果取租户、只从载荷取行内容（register_party_identity.go 包注释）；表单里摆一格
 * 租户就是让操作者自报。今天端点挂 UnconfiguredIntake{} 必答 403，答案由 RegistrationAnswerNote 与 JSON 签同一份呈现。
 *
 * JSON 快照签降为底部折叠区「高级：导入 JSON」——它是受控批量口的在线镜像（ADR-0101 决定一），不是运营
 * 配置员的主路径，但仍要在：CLI 那份形状能原样粘进来核对，是两口锁到同一登记用例的可见证据。它只镜像法人那一步：
 * 批量口的一项就是一个法人，往来单位在那条路上是另一批。
 *
 * **分组与措辞照读者来**（票 group-legal-entities-uiux/03，用语照 company-subject-ux spec 的统一用语表）：读表单的是运营
 * 配置员，所以格按「公司身份 / 登记 / 高级」分三组，版本号、往来单位编码与更正来源单据这三格平时用不上（前两格有系统
 * 算的值，更正来源单据只在更正那一笔填），收进高级组，更正与换号的做法也只在那里说；端点、「由服务端判」这类实现交代
 * 不进格下。表单开头不摆说明框——要先读四条才能动手的表单，多数人一条也不读。
 */
export interface LegalEntityRegistrationFormProps {
  /** 已取回的法人列表（给修订号建议用）；列表没取到（未配置 / 出错 / 加载中）传 null，建议一律为 1。 */
  knownEntities: readonly GroupLegalEntityRecord[] | null;
  /**
   * 登记册答 `REGISTERED` 时回调，页面借它重取列表。逐格填的那条路带上刚登记的公司编码，页面据它把人直接带去填公司资料；
   * 导入 JSON 那条路一次可以登几家，不带。
   */
  onRegistered: (legalEntityId?: string) => void;
  /** 草稿有没有没提交的输入（legalEntityDraftUnsaved）；页面据此决定离开登记视图前要不要先确认。卸载时报 false。 */
  onUnsavedChange?: (unsaved: boolean) => void;
}

const info = moduleInfoById['group-legal-entities'];
const partyInfo = moduleInfoById['business-parties'];
const kind = 'legal-entity';
const endpoint = `POST ${commercialRegistrationEndpoints[kind]}`;
// 收在高级组里的两格；组里有问题时组一律展开，问题不被收起藏住。
const advancedPaths = ['legalEntities[0].revision', 'legalEntities[0].identityCorrectionBasis', 'businessParties[0].partyId'];
export function LegalEntityRegistrationForm({
  knownEntities,
  onRegistered,
  onUnsavedChange,
}: LegalEntityRegistrationFormProps) {
  // 最近一次逐字段落册时送出的那份；JSON 镜像那条路落册交 null，与这份草稿无关，不动它。
  const [landedDraft, setLandedDraft] = useState<LegalEntityDraft | null>(null);
  // 往来单位那一步的答复，与法人那一步分开示：两步各自原样示答复，一句里混着两口的答案分不清哪步没过。
  const [partyState, setPartyState] = useState<RegistrationPanelState>({ kind: 'idle' });
  const form = useRegistrationForm<LegalEntityDraft>({
    kind,
    empty: emptyLegalEntityDraft,
    suggestion: (draft) => suggestedRevision(knownEntities, draft.legalEntityId),
    localProblems: legalEntityLocalProblems,
    payloadOf: legalEntityPayloadOf,
    // 答 `REGISTERED`（PartyRegistryOutcome 里 PartyIdentityRegistered 的线上名）才重取列表。
    landedOutcome: 'REGISTERED',
    onLanded: (sent) => {
      if (sent !== null) setLandedDraft(sent);
      onRegistered(sent?.legalEntityId.trim() || undefined);
    },
  });
  const { draft, patch, problems, locked, timeZone } = form;
  const unsaved = legalEntityDraftUnsaved(draft, landedDraft);
  useEffect(() => {
    onUnsavedChange?.(unsaved);
  }, [onUnsavedChange, unsaved]);
  useEffect(() => () => onUnsavedChange?.(false), [onUnsavedChange]);

  // 注册地的选项显国家名：订阅名表，读回时重绘。
  const refdataNames = useRefdataNames();
  // 注册地只列本公司启用着的国家 / 地区（启用范围管住新登记）。每次打开都现问：人常是刚去基础数据启用了一个国家再回来。
  const enabledCountries = useLoaded(listCountryEnablements, { fresh: true });
  // 每一行的类型格共用按注册地收窄的那一问（registration-number-type-candidates.ts）。还没选注册地时类型格交身份层不分国家的
  // 那一问：它答了，按空国家挑出零项，显「先选注册地」那句。
  const identityTypes = useLoaded(listIdentityRegistrationNumberTypes);
  const countryTypes = useRegistrationNumberTypeCandidates('IDENTITY', draft.registrationCountry);
  const typeCandidates = draft.registrationCountry.trim() === '' ? identityTypes : countryTypes;
  const identityTypeRows = typeCandidates?.kind === 'outcome' ? typeCandidates.body.registrationNumberTypes : null;
  const profileTypes = useRegistrationNumberTypeCandidates('PROFILE', draft.registrationCountry);
  const typeEmptyNote = identityTypeEmptyNote(
    draft.registrationCountry,
    profileTypes?.kind === 'outcome' ? activeTypeNames(profileTypes.body.registrationNumberTypes) : null,
  );
  // 参与方册读一次：选已有档案的下拉与一并登记那组的「编码已在册」提示共用这一份。
  const partyCatalogue = useLoaded(listBusinessParties);
  const knownParties = partyCatalogue?.kind === 'outcome' ? partyCatalogue.body.parties : null;

  // 本册的载荷裁空白（legalEntityPayloadOf），在册提示按裁过的标识找，与送出的是同一个对象。
  const identifier = draft.legalEntityId.trim();
  const known = knownEntities?.find((row) => row.legalEntityId === identifier);
  // 列表没取到时说没取到，不说「不在册」：那时每个标识看起来都像首笔，提示会骗人。
  const identifierNote =
    identifier === ''
      ? '公司主体的编码，登记后不变。'
      : known !== undefined
        ? `已在册（${identityRevisionLabel(known.revision)}）：这次保存会形成新的一版。`
        : knownEntities === null
          ? '公司主体列表没取到，提示不了这个编码在不在册。'
          : '列表里没有这个编码：这是首次登记。';

  // 一并登记那一组：第一步落册后锁成「已登记 ✓」，编码与名称都不再改——改了就不是登记成的那份档案。
  const companionRegistered = draft.companionRegisteredPartyId !== '';
  const companionLocked = locked || companionRegistered;
  const companionPartyId = companionPartyIdOf(draft);
  const companionKnown = knownParties?.find((row) => row.partyId === companionPartyId);
  const companionIdNote = companionRegistered
    ? `已登记为往来单位 ${draft.companionRegisteredPartyId}；这次保存只登记公司主体。`
    : companionPartyId === ''
      ? '留空即与公司主体编码相同。'
      : companionKnown !== undefined
        ? `这个编码已登记为「${companionKnown.partyName}」：一并建档只登首笔，要用已有的档案请在公司名称格下点「选已有档案」。`
        : `将登记为往来单位 ${companionPartyId}；留空即与公司主体编码相同。`;

  // 两步串行（runPairedSave）：壳只管锁与法人那一步的答复，往来单位那一步的答复与落册后钉编码由这里接。
  const save = () =>
    form.sendVia(async (sending, submitDraft) => {
      const result = await runPairedSave(sending, {
        party: async (companion) => {
          setPartyState({ kind: 'submitting' });
          const answer = await registerCommercial('business-party', businessPartyPayloadOf(companion, timeZone));
          setPartyState({ kind: 'answered', answer });
          if (partyStepLanded(answer)) patch({ companionRegisteredPartyId: companion.partyId });
          return answer;
        },
        entity: (pinned) => submitDraft(legalEntityPayloadOf(pinned, timeZone), pinned),
      });
      return result.entity;
    });

  // 高级组：null 即操作者还没点过，按 advancedGroupOpen 的缺省走。
  const [advancedChoice, setAdvancedChoice] = useState<boolean | null>(null);

  const setNumberRow = (index: number, change: Partial<LifetimeNumberDraft>) =>
    patch({ lifetimeNumbers: draft.lifetimeNumbers.map((row, at) => (at === index ? { ...row, ...change } : row)) });
  const addNumberRow = () => patch({ lifetimeNumbers: [...draft.lifetimeNumbers, { typeCode: '', number: '' }] });
  const removeNumberRow = (index: number) =>
    patch({ lifetimeNumbers: draft.lifetimeNumbers.filter((_, at) => at !== index) });

  const advancedOpen = advancedGroupOpen(advancedChoice, problems, advancedPaths, known !== undefined);
  const correctionBasis = draft.identityCorrectionBasis.trim();
  const advancedSummary =
    `版本号 ${form.revisionField.value.trim() || '未填'}${form.revisionField.edited ? '（手填）' : '（系统算的）'}` +
    (draft.partyMode === 'together' ? ` · 往来单位编码${draft.companionPartyId.trim() === '' ? '同公司主体' : ` ${draft.companionPartyId.trim()}`}` : '') +
    ` · 更正来源单据${correctionBasis === '' ? '不带' : ` ${correctionBasis}`}`;

  return (
    <div className="flex-1 overflow-auto p-4">
      {/* 一列定宽、贴左：撑满宽屏时一格输入有八百像素宽，两列之间隔得读不成一行；居中则与贴左的页头对不上。卡不再
          另摆标题——页头已经写着「新增公司主体」。 */}
      <div className="flex max-w-[960px] flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-6 pt-5">
          <FormGroup title="公司身份" description="这家公司是谁：名称、编码、注册地、注册号。客户与供应商不在这里登记，去「往来单位」。">
            {/* 公司名称登在往来单位档案上（法人不抄第二份）。缺省就填名称、保存时一并建档；这家公司早已是往来单位的少数情形，
                从格下那一句改成选已有档案。两种来源只占这一格的位置，不摆成并列的两个选项——绝大多数人只走前一种。 */}
            {draft.partyMode === 'together' ? (
              <Field label="公司名称 *" path="businessParties[0].name" problems={problems}>
                <Input
                  value={draft.partyName}
                  readOnly={companionLocked}
                  className="type-value"
                  placeholder="营业执照上的全称"
                  onChange={(event) => patch({ partyName: event.target.value })}
                />
                {companionRegistered ? (
                  <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                    已登记为往来单位 <span className="font-mono">{draft.companionRegisteredPartyId}</span> ✓ 这次保存只登记公司主体。
                  </span>
                ) : (
                  <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                    这家公司已在「往来单位」里登记过？
                    <button
                      type="button"
                      className="ml-1 text-idpxyz-accent hover:underline disabled:opacity-50"
                      disabled={companionLocked}
                      onClick={() => patch({ partyMode: 'existing' })}
                    >
                      选已有档案
                    </button>
                  </span>
                )}
                {partyState.kind === 'answered' ? (
                  <div className="mt-1 flex items-start gap-2">
                    <span className="shrink-0 type-body leading-4 text-idpxyz-textMuted">往来单位这一步：</span>
                    <RegistrationAnswerNote
                      state={partyState}
                      owner={partyInfo.owner}
                      outcomeLabels={partyIdentityOutcomeLabels}
                      problemNote={problemNote}
                    />
                  </div>
                ) : null}
              </Field>
            ) : (
              <div>
                <ReferencePickerFor<BusinessPartyListResponseBody>
                  answer={partyCatalogue}
                  label="公司名称（取自往来单位档案）*"
                  path="legalEntities[0].partyId"
                  problems={problems}
                  value={draft.partyId}
                  locked={locked}
                  onChange={(partyId) => patch({ partyId })}
                  optionsOf={businessPartyPickerOptions}
                  emptyNote="还没有登记任何往来单位。"
                  readFace="往来单位册"
                />
                <span className="mt-1 block type-body text-idpxyz-breadcrumb">
                  列表里没有这家公司？
                  <button
                    type="button"
                    className="ml-1 text-idpxyz-accent hover:underline disabled:opacity-50"
                    disabled={locked}
                    onClick={() => patch({ partyMode: 'together' })}
                  >
                    直接填名称
                  </button>
                </span>
              </div>
            )}

            <Field label="编码 *" path="legalEntities[0].legalEntityId" problems={problems}>
              <Input
                value={draft.legalEntityId}
                readOnly={locked}
                className="font-mono type-value"
                placeholder="如 LE-SHA-01"
                onChange={(event) => patch({ legalEntityId: event.target.value })}
              />
              <span className="block type-body text-idpxyz-breadcrumb mt-1">{identifierNote}</span>
            </Field>

            <ReferencePickerFor<EnablementListResponseBody>
              answer={enabledCountries}
              label="注册地（国家 / 地区）*"
              path="legalEntities[0].registrationCountry"
              problems={problems}
              value={draft.registrationCountry}
              locked={locked}
              onChange={(registrationCountry) => patch({ registrationCountry })}
              optionsOf={(body) => enabledCountryOptions(enabledCodesOf(body.enablements), refdataNames)}
              emptyNote={`本公司还没有启用任何国家 / 地区：${enableCountriesHint}。`}
              readFace="本公司启用的国家 / 地区"
              manualPlaceholder="国家 / 地区码（如 CN、SG）"
              optionsNote={`只列本公司已启用的国家 / 地区；要用别的国家，${enableCountriesHint}。`}
              unknownNote={notEnabledNote}
            />


            <div className="md:col-span-2">
              <p className={fieldLabel}>注册号 *</p>
              <div className="flex flex-col gap-2">
                {draft.lifetimeNumbers.map((row, index) => (
                  <div key={index} className="grid grid-cols-[1fr_1fr_auto] items-start gap-3">
                    <ReferencePickerFor<RegistrationNumberTypeListResponseBody>
                      answer={typeCandidates}
                      label={rowLabel('类型', index, draft.lifetimeNumbers.length)}
                      path={`legalEntities[0].lifetimeRegistrationNumbers[${index}].typeCode`}
                      problems={problems}
                      value={row.typeCode}
                      locked={locked}
                      onChange={(typeCode) => setNumberRow(index, { typeCode })}
                      optionsOf={(body) => identityTypeOptions(body.registrationNumberTypes, draft.registrationCountry)}
                      emptyNote={typeEmptyNote}
                      readFace="注册号类型目录"
                      manualPlaceholder="类型码（如 USCC、UEN）"
                    />
                    <Field
                      label={rowLabel('号码', index, draft.lifetimeNumbers.length)}
                      path={`legalEntities[0].lifetimeRegistrationNumbers[${index}].number`}
                      problems={problems}
                    >
                      <Input
                        value={row.number}
                        readOnly={locked}
                        className="font-mono type-value"
                        placeholder="注册号原样填"
                        onChange={(event) => setNumberRow(index, { number: event.target.value })}
                      />
                      <RegistrationNumberHintLine hint={identityNumberHintOf(identityTypeRows, draft.registrationCountry, row)} />
                    </Field>
                    <Button variant="ghost" className="mt-5 text-idpxyz-breadcrumb" disabled={locked} onClick={() => removeNumberRow(index)}>
                      移除
                    </Button>
                  </div>
                ))}
              </div>
              <Problems lines={problems['legalEntities[0].lifetimeRegistrationNumbers']} />
              <div className="mt-2 flex items-center gap-3">
                <Button className="text-idpxyz-breadcrumb" variant="outline" disabled={locked} onClick={addNumberRow}>
                  添加一个注册号
                </Button>
                <span className="type-body text-idpxyz-breadcrumb">
                  如统一社会信用代码、公司注册编号（CR No.）、EIN；一个公司可按类型登记多个。
                </span>
              </div>
            </div>
          </FormGroup>

          <FormGroup title="登记" description="这次登记依据哪份单据、从什么时候起生效。">
            <Field label="来源单据" path="legalEntities[0].basis" problems={problems}>
              <Input
                value={draft.basis}
                readOnly={locked}
                className="font-mono type-value"
                placeholder="营业执照、董事会决议或审批单号"
                onChange={(event) => patch({ basis: event.target.value })}
              />
              <span className="mt-1 block type-body text-idpxyz-breadcrumb">不填记为「{defaultLegalEntityBasis}」。</span>
            </Field>

            <WallTimeField
              label="生效时间 *"
              path="legalEntities[0].effectiveFrom"
              problems={problems}
              value={draft.effectiveFrom}
              locked={locked}
              timeZone={timeZone}
              onChange={(effectiveFrom) => patch({ effectiveFrom })}
              note="从这一刻起单据上可以用这家公司；要补录今年早些时候的单据，填今年 1 月 1 日。"
              shortcuts={effectiveFromShortcuts(wallTimeOf(new Date(), timeZone))}
            />
          </FormGroup>

          <AdvancedGroup open={advancedOpen} onToggle={() => setAdvancedChoice(!advancedOpen)} summary={advancedSummary}>
            <RevisionField
              label="版本号"
              path="legalEntities[0].revision"
              problems={problems}
              {...form.revisionField}
              note="系统按已登记的记录自动算好，一般不用改。保存时提示版本号对不上，说明列表已过时，刷新后再试。"
            />

            {draft.partyMode === 'together' ? (
              <Field label="往来单位编码" path="businessParties[0].partyId" problems={problems}>
                <Input
                  value={companionRegistered ? draft.companionRegisteredPartyId : draft.companionPartyId}
                  readOnly={companionLocked}
                  className="font-mono type-value"
                  placeholder={identifier === '' ? '缺省与公司主体编码相同' : identifier}
                  onChange={(event) => patch({ companionPartyId: event.target.value })}
                />
                <span className="block type-body text-idpxyz-breadcrumb mt-1">{companionIdNote}</span>
              </Field>
            ) : null}

            <Field label="更正来源单据" path="legalEntities[0].identityCorrectionBasis" problems={problems}>
              <Input
                value={draft.identityCorrectionBasis}
                readOnly={locked}
                className="font-mono type-value"
                placeholder="只在改正注册地或注册号时填"
                onChange={(event) => patch({ identityCorrectionBasis: event.target.value })}
              />
              <span className="block type-body text-idpxyz-breadcrumb mt-1">
                录错了就填同一个编码再保存一次；改正的是注册地或注册号时，在这里写明依据哪份单据。首次登记不填。注册号真的换了是另一家公司：停用旧的、新增一个。
              </span>
            </Field>
          </AdvancedGroup>

          <div className="flex items-start gap-3 border-t border-idpxyz-border pt-4">
            <Button
              variant="default"
              className={primaryActionClass}
              onClick={save}
              disabled={locked || !form.canSend}
            >
              {locked ? '保存中…' : '保存'}
            </Button>
            <RegistrationAnswerNote
              state={form.state}
              owner={info.owner}
              outcomeLabels={partyIdentityOutcomeLabels}
              problemNote={problemNote}
            />
          </div>
        </CardContent>
      </Card>

      {/* 受控批量口的在线镜像，折起来放底部：主路径是上面那几格（ADR-0101 决定一原句）。只镜像法人那一步，理由在组件头注。 */}
      <details className="rounded border border-idpxyz-border">
        <summary className="cursor-pointer select-none px-4 py-2 type-value text-idpxyz-breadcrumb">
          高级：导入 JSON（批量迁移用）
        </summary>
        <RegistrationPanel
          moduleId="group-legal-entities"
          title={registrationTitles[kind]}
          endpoint={endpoint}
          snapshotHint={registrationSnapshotHints[kind]}
          submit={form.submit}
          outcomeLabels={partyIdentityOutcomeLabels}
          problemNote={problemNote}
        />
      </details>
      </div>
    </div>
  );
}
