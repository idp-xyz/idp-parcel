import { useId, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button, Input } from '@idpxyz/ui-primitives';
import {
  RegistrationPanel,
  type RegistrationPanelProps,
  type RegistrationPanelState,
  type RegistrationResponseBody,
} from '../../components/registration';
import { statusToneText } from '../../components/status-tone';
import type { ApiResult } from '../catalogue-api';
import { currentDisplayTimeZone, wallTimeStoredOf, wallTimeTextOf } from '../moment';
import {
  commercialRegistrationEndpoints,
  partyIdentityOutcomeLabels,
  registerCommercial,
  type BusinessPartyListResponseBody,
  type CommercialRegistrationKind,
  type CustomerAccountListResponseBody,
  type GroupLegalEntityListResponseBody,
} from './api';
import {
  identityStatusLabels,
  labelOf,
  partyNameUnknownNote,
  problemNote,
  registrationSnapshotHints,
  registrationTitles,
} from './presentation';
import { Field, type PickerOption } from './PublicationFormFields';
import type { RegistrationNumberHint } from './registration-number-hint';
import {
  effectiveDraftOf,
  registrationContentKey,
  registrationDraftUnsaved,
  registrationLanded,
  type RevisionedDraft,
} from './registration-form';
import { registrationGroup, useUnsavedGuard } from './unsaved-guard';

/**
 * 参与方模块各登记表单（票 admin-web-group-legal-entities/02 的法人表单与票 10 的三份）共用的壳与格。各表单各留一份
 * 同形副本就是票 09 / 10 评审点过的 Duplicated Code，所以这里各只有一份：表单壳（草稿、建议值顶格、锁定、提交、
 * 落地回调）、修订号格（建议值 + 「用建议值」复位）、墙钟时刻格（datetime-local + 时区说明）、各册的候选转写、以及
 * 折起来的 JSON 快照镜像区。
 *
 * **本文件不算摘要、不裁任何门**：修订号格只显建议、不拦手填；时刻格只收墙钟原值，换 RFC 3339 在各表单的纯逻辑里；
 * 壳只拦各表单自己报的编码层问题，领域规则一律送上去让服务端答。
 */

/** 一份登记表单要交给壳的：本册的形状与规则全在各自的 *-form.ts，壳不知道任何一格叫什么。 */
export interface RegistrationFormSpec<Draft extends RevisionedDraft> {
  /** 这一口的种类，决定端点。 */
  kind: CommercialRegistrationKind;
  empty: () => Draft;
  /** 修订号建议值：按草稿里的标识到已取回的册上数；闭包持有那份册（页面传进来的或表单自己读的）。 */
  suggestion: (draft: Draft) => number;
  /** 本地能判的编码层问题，按 JSON 路径归组；非空即不送。 */
  localProblems: (draft: Draft, timeZone: string) => Record<string, string[]>;
  payloadOf: (draft: Draft, timeZone: string) => unknown;
  /** 这一口「已落册」的线上名（REGISTERED / DEACTIVATED）；答别的都不算落地。 */
  landedOutcome: string;
  /**
   * 落地回调，页面借它重取读签。逐字段那条路把送出的草稿一并交回；JSON 镜像那条路交 null——快照是未译的 JSON，
   * 壳不解它，分不出送的是什么。
   */
  onLanded: (sent: Draft | null) => void;
  /**
   * 有没提交的输入时是否登记进未保存簿、并让浏览器离开前确认；默认是。草稿由深链预填的表单（身份停用）关掉：预填后人什么都没
   * 填，刷新深链会再预填一次，弹确认只是误报。
   */
  guardUnsaved?: boolean;
}

/**
 * 登记表单的壳：草稿与修订号建议、编码层问题、提交锁定、两条路（逐字段 / JSON 镜像）共用的一次提交。
 * 建议值何时顶进草稿、答什么才算落地，规则在 registration-form.ts（node:test 钉着），这里只接线。
 *
 * `submit` 给 JSON 镜像区，与 `send` 打同一个端点、走同一条落地判据——两条路答落册时都要触发读签重取。
 * `sendVia` 是 `send` 的底：要在本册之前先走别的一步（建档一体化）的表单把流程交进来，壳仍只管锁与本册的答复。
 */
export function useRegistrationForm<Draft extends RevisionedDraft>(spec: RegistrationFormSpec<Draft>) {
  const [draft, setDraft] = useState<Draft>(spec.empty);
  // 修订号建议随标识变；操作者一改过就不再跟着建议走，直到点「用建议值」复位。
  const [revisionEdited, setRevisionEdited] = useState(false);
  const [state, setState] = useState<RegistrationPanelState>({ kind: 'idle' });
  // 最近一次落册送出的那份草稿的内容键：之后没再动就不算没提交（票 party-commercial-uiux/17）。
  const [landedKey, setLandedKey] = useState<string | null>(null);
  const unsaved = registrationDraftUnsaved(draft, spec.empty(), landedKey);
  useUnsavedGuard(registrationGroup(spec.kind), spec.guardUnsaved !== false && unsaved);

  const timeZone = currentDisplayTimeZone();
  const suggestion = spec.suggestion(draft);
  const effectiveDraft = effectiveDraftOf(draft, revisionEdited, suggestion);
  const problems = spec.localProblems(effectiveDraft, timeZone);
  const locked = state.kind === 'submitting';
  const canSend = Object.keys(problems).length === 0;
  const patch = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));

  const submit = (snapshot: unknown, sent: Draft | null = null) =>
    registerCommercial(spec.kind, snapshot).then((answer) => {
      if (registrationLanded(answer, spec.landedOutcome)) {
        setLandedKey(registrationContentKey(sent ?? draft));
        spec.onLanded(sent);
      }
      return answer;
    });

  /**
   * 把一段表单自定的提交流程交给壳跑：壳只管上锁、把流程交回的本册答复示出来。流程里落本册用交进去的 `submit`
   * （与 JSON 镜像同一个，落地判据与读签重取不分叉）；流程交回 null 即本册这一步没发——锁解开、答复区回到空，前一步
   * 的答复不是本册的答复，由表单自己示。建档一体化（先登记往来单位再登记法人）用它编排两步，壳不知道前一步是什么。
   */
  const sendVia = (
    flow: (sending: Draft, submitDraft: typeof submit) => Promise<ApiResult<RegistrationResponseBody> | null>,
  ) => {
    if (!canSend) return;
    setState({ kind: 'submitting' });
    void flow(effectiveDraft, submit).then((answer) => setState(answer === null ? { kind: 'idle' } : { kind: 'answered', answer }));
  };

  const send = () => sendVia((sending, submitDraft) => submitDraft(spec.payloadOf(sending, timeZone), sending));

  /** RevisionField 要的那几件，表单只需再给路径、问题表与格下那句。 */
  const revisionField = {
    value: effectiveDraft.revision,
    suggestion,
    edited: revisionEdited,
    locked,
    onChange: (revision: string) => {
      setRevisionEdited(true);
      setDraft((current) => ({ ...current, revision }));
    },
    onUseSuggestion: () => setRevisionEdited(false),
  };

  // unsaved 与 landedKey 一并交出：住在地址上的登记视图（业务参与方页）要在「返回列表」前问一句，问的就是这一格；
  // 由深链预填的表单拿 landedKey 对着带预填的基线自己再算一次（IdentityDeactivationForm）。
  return {
    draft,
    effectiveDraft,
    patch,
    problems,
    canSend,
    locked,
    state,
    timeZone,
    submit,
    send,
    sendVia,
    revisionField,
    unsaved,
    landedKey,
  };
}

/**
 * 修订号一格：显示的是「建议值」或操作者改过的值；改过就不再跟着建议走，直到点「用建议值」复位。建议只是省一次
 * 翻册，连续性（登记）或错位（停用）仍由服务端按册面判——这一句就显在格下，不让人把建议读成校验。
 */
export function RevisionField({
  label = '更新序号',
  path,
  problems,
  value,
  suggestion,
  edited,
  locked,
  onChange,
  onUseSuggestion,
  note,
}: {
  /** 一册有两条修订轴时点名是哪一条（法人页的身份 / 资料）；只有一条轴的册用缺省。 */
  label?: string;
  path: string;
  problems: Record<string, string[]>;
  value: string;
  suggestion: number;
  edited: boolean;
  locked: boolean;
  onChange: (value: string) => void;
  onUseSuggestion: () => void;
  note: string;
}) {
  return (
    <Field label={label} path={path} problems={problems}>
      <div className="flex items-center gap-2">
        <Input
          value={value}
          readOnly={locked}
          inputMode="numeric"
          className="font-mono type-value"
          onChange={(event) => onChange(event.target.value)}
        />
        {edited ? (
          <Button variant="outline" size="sm" className="type-body text-idpxyz-breadcrumb" disabled={locked} onClick={onUseSuggestion}>
            用系统算的 {suggestion}
          </Button>
        ) : null}
      </div>
      <span className="block type-body text-idpxyz-breadcrumb mt-1">{note}</span>
    </Field>
  );
}

/**
 * 墙钟时刻一格：按操作者本地时刻填，送出时由纯逻辑换成 RFC 3339 UTC。格下那句只说按哪个时区填，免得有人按 UTC 填；
 * 换成什么格式送是实现，读表单的运营配置员用不上（票 group-legal-entities-uiux/03）。
 */
export function WallTimeField({
  label,
  path,
  problems,
  value,
  locked,
  timeZone,
  onChange,
  note,
  shortcuts,
  plain = false,
}: {
  label: string;
  path: string;
  problems: Record<string, string[]>;
  value: string;
  locked: boolean;
  timeZone: string;
  onChange: (value: string) => void;
  /** 时区那句之前再加的一句；不给就只显时区那句。`plain` 时这句单独留，不再跟时区那句。 */
  note?: string;
  /** 格下的快捷填：点一下把这个墙钟填进格里（「现在」「今年 1 月 1 日」）。只读时不摆。 */
  shortcuts?: readonly { label: string; value: string }[];
  /**
   * 文本格，空态是 `yyyy-mm-dd hh:mm:ss`。`datetime-local` 的空态跟浏览器区域走，英文系统画成月/日/年。
   * 库存仍是带 T 的墙钟。
   */
  plain?: boolean;
}) {
  return (
    <Field label={label} path={path} problems={problems}>
      <Input
        type={plain ? 'text' : 'datetime-local'}
        step={plain ? undefined : 1}
        placeholder={plain ? 'yyyy-mm-dd hh:mm:ss' : undefined}
        value={plain ? wallTimeTextOf(value) : value}
        readOnly={locked}
        className="font-mono type-value"
        onChange={(event) => onChange(plain ? wallTimeStoredOf(event.target.value) : event.target.value)}
      />
      {plain ? (
        note ? <span className="block type-body text-idpxyz-breadcrumb mt-1">{note}</span> : null
      ) : (
        <span className="block type-body text-idpxyz-breadcrumb mt-1">
          {note ? `${note} ` : ''}按本地时刻（{timeZone}）填。
        </span>
      )}
      {shortcuts && !locked ? (
        <span className="mt-1 flex flex-wrap items-center gap-2 type-body text-idpxyz-breadcrumb">
          快捷填：
          {shortcuts.map((shortcut) => (
            <button
              key={shortcut.label}
              type="button"
              className="rounded border border-idpxyz-border px-2 py-0.5 text-idpxyz-text hover:border-idpxyz-accent hover:text-idpxyz-accent"
              onClick={() => onChange(shortcut.value)}
            >
              {shortcut.label}
            </button>
          ))}
        </span>
      ) : null}
    </Field>
  );
}

const hintToneClass: Record<RegistrationNumberHint['tone'], string> = {
  muted: 'text-idpxyz-breadcrumb',
  good: statusToneText.success,
  warn: statusToneText.warning,
  bad: statusToneText.danger,
};

/** 号格底下那一行：这一类号该长什么样、填的对不对得上（registrationNumberHintOf、bank-account-hints.ts）。 */
export function RegistrationNumberHintLine({ hint }: { hint: RegistrationNumberHint | null }) {
  if (hint === null) return null;
  return (
    <span role={hint.tone === 'bad' ? 'alert' : undefined} className={`mt-1 block type-body ${hintToneClass[hint.tone]}`}>
      {hint.text}
    </span>
  );
}

// 各册的候选转写：显名称 · 标识 · 状态，不按状态过滤——表单不裁，届时是否已生效由服务端判；状态摆出来只是让人看。
// 法人与客户账户的「名称」在参与方册上转写而来，转不到（悬空引用）时如实写出、不补占位（partyNameUnknownNote）。

export function businessPartyPickerOptions(body: BusinessPartyListResponseBody): PickerOption[] {
  return body.parties.map((party) => ({
    value: party.partyId,
    label: `${party.partyName} · ${party.partyId} · ${labelOf(identityStatusLabels, party.status)}`,
  }));
}

export function legalEntityPickerOptions(body: GroupLegalEntityListResponseBody): PickerOption[] {
  return body.entities.map((entity) => ({
    value: entity.legalEntityId,
    label:
      `${entity.partyNameKnown ? entity.partyName : partyNameUnknownNote} · ${entity.legalEntityId} · ` +
      labelOf(identityStatusLabels, entity.status),
  }));
}

export function customerAccountPickerOptions(body: CustomerAccountListResponseBody): PickerOption[] {
  return body.accounts.map((account) => ({
    value: account.accountId,
    label:
      `${account.customerPartyNameKnown ? account.customerPartyName : partyNameUnknownNote} · ${account.accountId} · ` +
      labelOf(identityStatusLabels, account.status),
  }));
}

/**
 * JSON 快照签降成的折叠区（票 10 第 4 条，做法同票 02）：受控批量口的在线镜像（ADR-0101 决定一），不是运营配置员
 * 的主路径，但仍要在——CLI 那份形状能原样粘进来核对，是两口锁到同一登记用例的可见证据。提示句取 registrationSnapshotHints
 * 里票 08 改过的那份（已写明不带 tenantId）。`submit` 与逐字段表单共用同一个：两条路答 REGISTERED / DEACTIVATED 时
 * 都要触发读签重取。
 */
export function SnapshotJsonDetails({
  kind,
  submit,
}: {
  kind: CommercialRegistrationKind;
  submit: RegistrationPanelProps['submit'];
}) {
  return (
    <details className="rounded border border-idpxyz-border">
      <summary className="cursor-pointer select-none px-4 py-2 type-value text-idpxyz-breadcrumb">
        高级：粘贴登记快照 JSON
      </summary>
      <RegistrationPanel
        moduleId="business-parties"
        title={registrationTitles[kind]}
        endpoint={`POST ${commercialRegistrationEndpoints[kind]}`}
        snapshotHint={registrationSnapshotHints[kind]}
        submit={submit}
        outcomeLabels={partyIdentityOutcomeLabels}
        problemNote={problemNote}
      />
    </details>
  );
}

/**
 * 表单里的一组格：组名、一句说明、两列格。组只管排版，不管哪格必填——必填由格名上的「*」说。格子那一层带一个钩子类
 * `form-group-grid`，自己不带任何样式：要在宽处换列数的表单在自己的样式表里按它改（合作关系登记表单）。
 */
export function FormGroup({
  title,
  description,
  titleHidden = false,
  children,
}: {
  title: string;
  description?: string;
  /** 外面的容器已经用同一个标题当了卡头时给：这里不再画一遍标题，只留说明；组仍以这个标题为读屏名。 */
  titleHidden?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="flex scroll-mt-28 flex-col gap-3" data-form-group={title} aria-label={titleHidden ? title : undefined}>
      {titleHidden ? (
        description ? <p className="type-body leading-4 text-idpxyz-breadcrumb">{description}</p> : null
      ) : (
        <div>
          <h3 className="type-value font-semibold text-idpxyz-text">{title}</h3>
          {description ? <p className="mt-1 type-body leading-4 text-idpxyz-breadcrumb">{description}</p> : null}
        </div>
      )}
      <div className="form-group-grid grid grid-cols-1 gap-3 md:grid-cols-2">{children}</div>
    </section>
  );
}

/**
 * 「高级」一组：收着时只显一行摘要，说清这一笔会带着什么送出去（修订号取的是建议值还是手填的），不让收起变成看不见。
 * 展开与否由调用方按 registration-form.ts 的 advancedGroupOpen 算好交进来。
 */
export function AdvancedGroup({
  open,
  onToggle,
  summary,
  children,
}: {
  open: boolean;
  onToggle: () => void;
  summary: string;
  children: ReactNode;
}) {
  const bodyId = useId();
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="rounded-md border border-idpxyz-border">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-idpxyz-hover"
      >
        <Chevron className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" aria-hidden="true" />
        <span className="shrink-0 type-value font-semibold text-idpxyz-text">高级</span>
        <span className="min-w-0 truncate type-body leading-4 text-idpxyz-breadcrumb">{summary}</span>
      </button>
      {open ? (
        <div id={bodyId} className="grid grid-cols-1 gap-3 border-t border-idpxyz-border p-3 md:grid-cols-2">
          {children}
        </div>
      ) : null}
    </section>
  );
}
