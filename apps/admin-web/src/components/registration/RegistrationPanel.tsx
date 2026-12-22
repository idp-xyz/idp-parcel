import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Textarea } from '@idpxyz/ui-primitives';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../../pages/catalogue-api';
import { accessRefusalCode, accessRefusalStatus } from '../../auth/access-refusal';
import { GuidedFields } from '../guided-form/GuidedFields';
import {
  buildGuidedPayload,
  carriedGuidedValues,
  carriesContent,
  guidedValuesAfterChange,
  initialGuidedValues,
  type GuidedFormDefinition,
  type GuidedFormValues,
} from '../guided-form/guided-forms';
import { OperatorRefusalNote, TechnicalDetails, httpRows } from '../states';
import { formFieldLabels, outcomeTechnicalRows, notAcceptedWords } from './answer-rows';
import { callerProblemFacing } from '../../pages/party/caller-problem-facing';
import { blockingItemLines, type BlockingItem } from './blocking-items';
import { EntryHiddenNote, useEntryHiddenHint } from './EntryGuard';
import { noticeRegistration } from './registration-landed';
import { useRegistrationLanded } from './registration-refresh';

/**
 * 登记写面的表单区（ADR-0085，票 admin-write-faces/01 切片 01b 首落于计价页；票 02
 * 切片 02a 抽为与上下文无关的共享组件，供各登记册页的「登记」签复用）。
 *
 * **三态如实呈现**是本区存在的理由，不是顺带：
 *
 *   - 403 `ACCESS_CHANNEL_NOT_CONFIGURED` —— 接入渠道未配置。这是今天必然的答复：登记
 *     端点已在装配表里，但挂的是字面量 `UnconfiguredIntake{}`，写准入与其余命令面同等
 *     `PAR-INT-01` 证据（决定一）。它不是接线缺陷，改请求或重试都不会好。
 *     已换上操作者 Intake 的口在这一格还会答需要登录（401）或没有授予（403），各带自己的续办（票
 *     operator-channel/07），同样不是重试能好的事。
 *   - 登记册治理答案 —— 各登记口自己的答案代数（已入册 / 已在册 / 内容冲突 / 受理门
 *     拒绝……），逐格中文由调用页经 `outcomeLabels` 给出。负向答案是**答案不是失败**：
 *     原行不被顶替，续办属登记方或治理裁决。折成一句「提交失败」会让操作者以为重试有用。
 *   - 未决 —— 依赖故障，登记与否未知，可重试。
 *
 * 调用方传入 `form` 时逐格填写、本地先校验，再把装好的对象送进同一个提交函数。运营人员自己登的册都该这样给：快照形状由
 * 产品定、与受控登记 CLI 吃的同一份，渠道接入契约管的是客户渠道的原始载荷，不管这些册。不传 `form` 的口收快照 JSON
 * 原文；传了 `form` 又给 `snapshotFallback` 的，表单底下另有一个折叠的原文框，CLI 那份能原样粘进来。
 *
 * 词表与错误码说明都由调用页传入而不在这里内置：答案代数归各登记口自己的应用结果枚举，
 * 错误码说明归各上下文自己的 presentation——共享的是呈现形状，不是任何一个上下文的词。
 */

/**
 * 登记端点的封闭响应形状：`outcome` 取应用结果枚举原名，与登记 CLI 同源。
 * `refusalReason` 只在受理门拒绝且该登记口的答案代数带指名理由时在场（network-routing
 * 目录登记是首例）；其余登记口缺席，缺席即该口的答案不分理由，不是漏字段。
 */
export interface RegistrationResponseBody {
  outcome: string;
  refusalReason?: string;
  /**
   * 受理门拒绝的**散文**原因（party-commercial 的身份族与产品渠道族是首例）。
   *
   * 它与 `refusalReason` 分开而不是共用一格：那一格是封闭枚举，逐格有中文词表，缺格
   * 时原名过线仍读得懂；这一格是用例随结果交回的一句话（「修订必须连续：册上最新为
   * 2，收到 5」），没有代数可查表。折进 `refusalReason` 会让散文冒充枚举，而调用侧
   * 一旦对着它分支，用例改一个字就拆掉了。
   *
   * 那为什么不丢掉：登记方拿一个没有指名的 `NOT_ACCEPTED` 什么也补不了——他分不出是
   * 修订跳号、引用悬空还是领域门拒。要可判别的理由代数，得在用例侧立封闭枚举（先例
   * 是网络目录登记的 `CatalogRefusalReason`），不是在传输层按字符串拼。
   */
  cause?: string;
  /**
   * 发布未决的原因（party-commercial 的发布口）。它只随`发布未决`在场，说的是「等批准
   * 角色确认」还是「等正文指名的对象发布」——两者的续办动作不同，靠格分辨不出来。
   *
   * 不与 `cause` 共用一个名：那一格随`未受理`（输入被登记册的引用检查拒绝），这一格的
   * 输入本身没问题。同名会让两种续办动作看起来是一回事。
   */
  pendingCause?: string;
  /**
   * 业务未决的**具名**原因（customs-compliance 的税费付款协作 / 核对两口是首例，票 sa-cc/07）。
   * 它只随 `UNDECIDED` 在场，说的是编排在等谁（「等核定税费或明确无需付款依据」）——那是一个
   * 形成了的业务答案，按 ADR-0022 走 200；依赖故障那种未决不带 outcome、走 5xx，到不了这一格。
   *
   * 不与 `pendingCause` 共用：那一格是散文、原样示出；这一格是封闭枚举原名，逐格有中文词表
   * （`undecidedReasonLabels`），缺格时原名过线。也不与 `refusalReason` 共用：受理门拒绝要改
   * 内容再来，业务未决要等前置到了重发同一份——续办动作相反，同名会让两种动作看起来是一回事。
   */
  undecidedReason?: string;
  /**
   * 已存在、不适用、冲突、未决或未受理各自落在哪一格（transport-fulfillment 的收费发生项登记口是首例）。封闭枚举原名，逐格有中文
   * 词表（`detailLabels`）。只在页面给了词表时示出：别的口的答案体若有同名格，没有词表就不知道它是枚举还是散文。
   */
  detail?: string;
  /** 未受理时请求里不成立的那一格（请求体里的字段名）；缺席即这一口没指名。 */
  field?: string;
  /** 未受理时服务端的原话（settlement-accounting 的人工登记成本口是首例）；缺席即没带。 */
  refusal?: string;
  /** 关闭清关单被挡时挡着的各项（customs-compliance 的关闭口）；缺席即没被挡。 */
  blockingItems?: BlockingItem[];
  /**
   * 随本次发布一并登记的各声明通道落点。
   *
   * **这一栏不能省。** 声明与版本同笔落库，某个通道撞上同键异内容时版本仍可能答
   * `PUBLISHED_EFFECTIVE`——不呈现它，一次半数声明没进去的发布在页面上与全都落定的
   * 发布长得一模一样，而受控 CLI 的 publish 恰恰按这一格抬退出码要商业责任方去看。
   * 两口对同一件事不同答法，本身就是个缺口。
   */
  declarations?: RegistrationDeclarationLanding[];
  /**
   * 页面替这一口把答复整成的逐行说明与去处（出面单答「没有合格的候选」时逐个渠道的出局因由与续办、那条择优决定的链接是首例）。
   * 不是服务端的格：由该口的 submit 在答复回来之后据答复里的结构化内容填上，面板只照列、不解释。缺席即没有。
   */
  pageLines?: string[];
  /**
   * 与 pageLines 同一个来路，说的是这一笔虽然成立、却留下了要人去收拾的事（把一笔收付款往小里更正，已经核销的就多了出来）。
   * 不并进 `outcome` 的中文：「已更正」与「已更正而且有核销要撤」续办不同，折进一句会让后者被读成前者。
   */
  pageWarnings?: string[];
  pageLinks?: { label: string; href: string }[];
}

/** 一个声明通道的落点。通道名与落点名都取应用枚举原名，不改名也不合并。 */
export interface RegistrationDeclarationLanding {
  channel: string;
  outcome: string;
}

export interface RegistrationPanelProps {
  moduleId: string;
  title: string;
  endpoint: string;
  /** 快照形状的一句话提示，取各自受控登记 CLI 的文档口径。 */
  snapshotHint: string;
  /** 有它时这一口是逐格表单。 */
  form?: GuidedFormDefinition;
  /** 和 form 一起给：表单底下摆一个折叠的「高级：粘贴登记快照 JSON」，这一句是那个原文框的提示。 */
  snapshotFallback?: string;
  /** 列表行为这一口带出的标识，键是这张表单的格名。只带单据标识，不带租户取值。 */
  prefill?: GuidedFormValues;
  /**
   * 摆在逐格表单下面、跟着表单值走的东西：按已填的格列出可挑的单据，挑中的写回表单（update 只改给出的那几格，不算人的输入）。
   * 没有就不摆。
   */
  formCompanion?: (values: GuidedFormValues, update: (patch: GuidedFormValues) => void) => ReactNode;
  /** 摆在逐格表单某一格紧下面的东西，入参是格名、这一格的值与改它的口；改动算人的输入。没有就不摆。 */
  fieldCompanion?: (path: string, value: unknown, onChange: (next: unknown) => void) => ReactNode;
  /** 每次点中列表行加一，用来把标识写进已经打开的表单。 */
  pickNonce?: number;
  submit: (snapshot: unknown) => Promise<ApiResult<RegistrationResponseBody>>;
  /** 该登记口答案代数的逐格中文（outcome 原名 → 中文）；未收录的原样示出英文原名。 */
  outcomeLabels: Record<string, string>;
  /** 受理门拒绝理由的逐格中文；只有答案带 `refusalReason` 的登记口需要给。 */
  refusalReasonLabels?: Record<string, string>;
  /** 业务未决原因的逐格中文；只有答案带 `undecidedReason` 的登记口需要给。 */
  undecidedReasonLabels?: Record<string, string>;
  /** 答案细格的逐格中文；只有答案带 `detail` 枚举的登记口需要给。 */
  detailLabels?: Record<string, string>;
  /**
   * 声明通道落点的逐格中文；只有答案带 `declarations` 的登记口需要给。
   *
   * 单立一张表而不复用 `outcomeLabels`：两套代数有重名格。`CONTENT_CONFLICT` 在版本那
   * 一栏说的是「同键异内容，改内容要发新版本号」，在声明这一栏说的是「同拥有版本携带
   * 不同正文」——续办动作不同。共用一张表，其中一种会顶着另一种的中文显示出来。
   */
  declarationLandingLabels?: Record<string, string>;
  /** problem+json 错误码的中文说明，取该上下文自己的 presentation，不在此处统一措辞。 */
  /** 第二个入参是服务端具名停下的那一格（noAnswer 的 reason），没有即不传。 */
  problemNote: (code: string, reason?: string) => string;
  /**
   * 快照框里有没提交的输入时报真、提交得到答复或清空后报假。面板住在由地址决定的登记视图里时（票
   * commercial-registers-edit-containers/05），页面据此在「返回列表」前问一句；不报就没有守卫，面板自己不管地址。
   */
  onUnsavedChange?: (unsaved: boolean) => void;
  /**
   * 这一笔登记落了（新登或重放，判法在 registration-landed.ts）时调，入参是答复体：页面据此重读同页那本册。未受理、冲突、拒绝、
   * 未决与没答成业务答案的都不调。面板在登记刷新范围里时另会叫范围里的目录读重读，不必再接这一格。
   */
  onRegistered?: (body: RegistrationResponseBody) => void;
}

type PanelState =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'malformed'; message: string }
  | { kind: 'answered'; answer: ApiResult<RegistrationResponseBody> };

/** 这一口对这个人明确过不了授予时不摆表单，原处说谁能用；其余照摆，让服务端去答。 */
export function RegistrationPanel(props: RegistrationPanelProps) {
  const hidden = useEntryHiddenHint(props.endpoint, props.title);
  if (hidden !== null) return <EntryHiddenNote title={props.title} hints={[hidden]} />;
  if (props.form && props.snapshotFallback !== undefined) {
    return (
      <div className="flex-1 overflow-auto">
        <RegistrationForm {...props} stacked />
        <details className="mx-4 mb-4 rounded border border-idpxyz-border">
          <summary className="cursor-pointer select-none px-4 py-2 type-value text-idpxyz-breadcrumb">高级：粘贴登记快照 JSON</summary>
          <RegistrationForm
            {...props}
            form={undefined}
            prefill={undefined}
            formCompanion={undefined}
            fieldCompanion={undefined}
            onUnsavedChange={undefined}
            snapshotHint={props.snapshotFallback}
            stacked
          />
        </details>
      </div>
    );
  }
  return <RegistrationForm {...props} />;
}

function RegistrationForm({
  moduleId,
  title,
  endpoint,
  snapshotHint,
  form,
  prefill,
  pickNonce = 0,
  submit,
  outcomeLabels,
  refusalReasonLabels,
  undecidedReasonLabels,
  detailLabels,
  declarationLandingLabels,
  problemNote,
  onUnsavedChange,
  onRegistered,
  formCompanion,
  fieldCompanion,
  stacked = false,
}: RegistrationPanelProps & {
  /** 与折叠的原文框上下叠放时由外层滚动，自己不占满、不另起滚动条。 */
  stacked?: boolean;
}) {
  const info = moduleInfoById[moduleId];
  const [draft, setDraft] = useState('');
  const [values, setValues] = useState<GuidedFormValues>(() => (form ? initialGuidedValues(form.fields, prefill) : {}));
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // 逐格表单本地没过的那一句。不借 malformed：那一格说的是「不是合法 JSON」。
  const [formError, setFormError] = useState<string | null>(null);
  // 逐格表单里人动过、还没提交的输入。列表行带进来的标识不算人的输入。
  const [touched, setTouched] = useState(false);
  const [state, setState] = useState<PanelState>({ kind: 'idle' });
  // 送出去过的那一份：与框里此刻的一样就算提交过（答复原样留在面板里，人看完再走不该被拦）；被拒后改过一字，又是没提交的。
  const [submittedDraft, setSubmittedDraft] = useState<string | null>(null);
  const unsaved = form ? touched : draft.trim() !== '' && draft !== submittedDraft;
  useEffect(() => {
    onUnsavedChange?.(unsaved);
    return () => onUnsavedChange?.(false);
  }, [unsaved]);
  // 列表行又点了一次：只改带出的那几格，人已经填的别的格不动。上一行带过、这一行没带、人也没改过的格清掉，
  // 免得两行的标识拼进同一份决定。
  const carriedBefore = useRef<GuidedFormValues>(form ? carriedGuidedValues(form.fields, prefill) : {});
  useEffect(() => {
    if (!form || pickNonce === 0) return;
    const carried = carriedGuidedValues(form.fields, prefill);
    const before = carriedBefore.current;
    carriedBefore.current = carried;
    setValues((current) => {
      const next = { ...current };
      for (const [path, value] of Object.entries(before)) {
        if (path in carried || next[path] !== value) continue;
        // 行表收成一行空的，与刚打开这张表单时一样；写空串会让必填的行表一行都没有。
        const field = form.fields.find((candidate) => candidate.path === path);
        next[path] = field?.kind === 'rows' ? initialGuidedValues([field])[path] : '';
      }
      return { ...next, ...carried };
    });
    if (Object.keys(carried).length === 0) return;
    // 换了一行，上一行的答复与没填对的提示说的都不是这一行。还在提交的那一笔照等它的答复。
    setState((current) => (current.kind === 'submitting' ? current : { kind: 'idle' }));
    setFieldErrors({});
    setFormError(null);
  }, [pickNonce]);
  const carriedLabels = form ? form.fields.filter((field) => carriesContent(prefill?.[field.path])).map((field) => field.label) : [];
  const landedInScope = useRegistrationLanded();
  // 先把答复摆上再叫重读：重读只换读签那一页，这一句照旧留在面板里。
  const answered = (answer: ApiResult<RegistrationResponseBody>) => {
    setState({ kind: 'answered', answer });
    noticeRegistration(answer, landedInScope, onRegistered);
  };

  const send = () => {
    if (form) {
      const built = buildGuidedPayload(form, values);
      if (!built.ok) {
        setFieldErrors(built.errors);
        // 带进来的格不画输入框，它的错只能在这一句里说。
        const carried = form.fields.find((field) => field.carried && built.errors[field.path]);
        setFormError(carried ? built.errors[carried.path] : (built.formError ?? '还有没填对的格，没有提交。'));
        // 上一次的服务端答复不留在「没有提交」旁边：两句并排，人分不出哪一句说的是这一次。
        setState({ kind: 'idle' });
        return;
      }
      setFieldErrors({});
      setFormError(null);
      setTouched(false);
      setState({ kind: 'submitting' });
      void submit(built.payload).then(answered);
      return;
    }
    let snapshot: unknown;
    try {
      snapshot = JSON.parse(draft);
    } catch (error) {
      // 本地就能判的畸形不送上去：送一份解析不了的载荷，回来的 400 会与服务端的业务
      // 拒绝挤在同一格里，而两者的续办动作不同。
      setState({
        kind: 'malformed',
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    setState({ kind: 'submitting' });
    setSubmittedDraft(draft);
    void submit(snapshot).then(answered);
  };

  return (
    <div className={stacked ? 'p-4' : 'flex-1 overflow-auto p-4'}>
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="type-body leading-4 text-idpxyz-textMuted">
            <p>{snapshotHint}</p>
            <TechnicalDetails
              rows={[
                { label: '提交到', value: endpoint },
                { label: '说明', value: '在线登记口与受控登记命令行消费同一登记用例，答案代数一致。' },
              ]}
            />
          </div>
          {form ? (
            <>
              {carriedLabels.length > 0 ? (
                <p className="type-body leading-4 text-idpxyz-textMuted">
                  列表里点中的那一行带入了：{carriedLabels.join('、')}。带入的格可以改。
                </p>
              ) : null}
              <GuidedFields
                fields={form.fields}
                values={values}
                errors={fieldErrors}
                companion={fieldCompanion}
                onChange={(path, next, system) => {
                  if (!system) setTouched(true);
                  setValues((current) => guidedValuesAfterChange(form.fields, current, path, next));
                }}
              />
              {formCompanion ? formCompanion(values, (patch) => setValues((current) => ({ ...current, ...patch }))) : null}
              {formError ? <p className="type-body leading-4 text-idpxyz-danger">{formError}</p> : null}
            </>
          ) : (
            <Textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="粘贴登记快照 JSON"
              rows={12}
              className="font-mono type-body leading-4"
            />
          )}
          <div className="flex items-center gap-3">
            <Button onClick={send} disabled={state.kind === 'submitting' || (!form && draft.trim() === '')}>
              {state.kind === 'submitting' ? '提交中…' : form ? '提交' : '提交登记'}
            </Button>
            <RegistrationAnswerNote
              state={state}
              owner={info.owner}
              outcomeLabels={outcomeLabels}
              refusalReasonLabels={refusalReasonLabels}
              undecidedReasonLabels={undecidedReasonLabels}
              detailLabels={detailLabels}
              declarationLandingLabels={declarationLandingLabels}
              problemNote={problemNote}
              fieldLabels={formFieldLabels(form)}
            />
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/** 登记面提交后的状态，供逐字段表单与 JSON 签共用同一份答案呈现。 */
export type RegistrationPanelState = PanelState;

export interface RegistrationAnswerNoteProps {
  state: PanelState;
  owner: string;
  outcomeLabels: Record<string, string>;
  refusalReasonLabels?: Record<string, string>;
  undecidedReasonLabels?: Record<string, string>;
  detailLabels?: Record<string, string>;
  declarationLandingLabels?: Record<string, string>;
  /** 第二个入参是服务端具名停下的那一格（noAnswer 的 reason），没有即不传。 */
  problemNote: (code: string, reason?: string) => string;
  /** 登记项路径到格子名字。服务端点名到路径时，页脚用这个名字，不用 JSON 路径。 */
  fieldLabels?: Record<string, string>;
}

/**
 * 登记答案的三态呈现，抬成导出件（票 admin-web-group-legal-entities/02）：ADR-0101 决定八让各册自裁
 * 逐字段表单，而答案代数与 403 未配置那整段说明不随表单形态变——表单与 JSON 签消费同一份呈现，
 * 才不会长出两套「未配置」措辞。
 */
export function RegistrationAnswerNote({
  state,
  owner,
  outcomeLabels,
  refusalReasonLabels,
  undecidedReasonLabels,
  detailLabels,
  declarationLandingLabels,
  problemNote,
  fieldLabels,
}: RegistrationAnswerNoteProps) {
  if (state.kind === 'idle' || state.kind === 'submitting') return null;
  if (state.kind === 'malformed') {
    return <p className="type-body leading-4 text-idpxyz-danger">不是合法 JSON，未提交：{state.message}</p>;
  }

  const answer = state.answer;
  switch (answer.kind) {
    case 'outcome': {
      const outcome = answer.body.outcome;
      const label = outcomeLabels[outcome] ?? outcome;
      // 未收录的 outcome 原样示出：服务端新增一格时，页面宁可显示英文原名，也不把它
      // 归进某个既有中文说法——那会让一种新答案冒充另一种。拒绝理由同一纪律。
      const reason = answer.body.refusalReason;
      // 业务未决的具名原因与拒绝理由同一纪律：查表译中文，未收录原名过线。
      const undecided = answer.body.undecidedReason;
      const detail = detailLabels && answer.body.detail ? (detailLabels[answer.body.detail] ?? answer.body.detail) : undefined;
      // 散文原因与发布未决原因原样示出，不查表也不截断：它们没有代数可查，而截断掉的
      // 往往正是「册上最新为几、收到几」那半句——登记方要改的就是那个数。
      const prose = answer.body.cause ?? answer.body.pendingCause;
      const landings = answer.body.declarations ?? [];
      const blocking = blockingItemLines(answer.body.blockingItems);
      const notAccepted = notAcceptedWords(answer.body, fieldLabels, detail !== undefined);
      return (
        <div className="type-body leading-4 text-idpxyz-textMuted">
          <p>
            登记册答复：{label}
            {reason ? <>；拒绝理由：{refusalReasonLabels?.[reason] ?? reason}</> : null}
            {undecided ? <>；在等：{undecidedReasonLabels?.[undecided] ?? undecided}</> : null}
            {detail ? <>；{detail}</> : null}
          </p>
          <TechnicalDetails rows={outcomeTechnicalRows(outcome, reason, undecided)} />
          {prose ? <p className="mt-1">原因：{prose}</p> : null}
          {notAccepted ? <p className="mt-1">{notAccepted}</p> : null}
          {answer.body.pageLines && answer.body.pageLines.length > 0 ? (
            <ul className="mt-1 ml-4 list-disc">
              {answer.body.pageLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          {answer.body.pageLinks && answer.body.pageLinks.length > 0 ? (
            <p className="mt-1 flex flex-wrap gap-3">
              {answer.body.pageLinks.map((link) => (
                <a key={link.href} className="text-idpxyz-link hover:underline" href={link.href}>
                  {link.label}
                </a>
              ))}
            </p>
          ) : null}
          {(answer.body.pageWarnings ?? []).map((line) => (
            <p key={line} className="mt-1 text-idpxyz-danger">{line}</p>
          ))}
          {blocking.length > 0 ? (
            <div className="mt-1">
              <p>挡着关闭的事项：</p>
              <ul className="mt-0.5 ml-4 list-disc">
                {blocking.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {landings.length > 0 ? (
            <div className="mt-1">
              {/* 声明落点与版本答案分行列出，不折进上面那句：某通道内容冲突时版本
                  仍可能是「已发布已生效」，两者挤在一行会让人只读到前半句。 */}
              <p>随本次发布登记的声明落点：</p>
              <ul className="mt-0.5 ml-4 list-disc">
                {landings.map((landing) => (
                  <li key={landing.channel}>
                    <span className="font-mono">{landing.channel}</span> ——{' '}
                    <span className="font-mono">{landing.outcome}</span>{' '}
                    {declarationLandingLabels?.[landing.outcome] ?? ''}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      );
    }
    case 'unconfigured':
      return (
        <div className="type-body leading-4 text-idpxyz-textMuted">
          <p>
            接入渠道还没有配置，这不是故障：改请求或重试都不会改变结果，要先由配部署的人完成接入配置。配置完成之前，登记仍走受控登记命令行。
          </p>
          <TechnicalDetails
            rows={[
              { label: 'HTTP 状态', value: String(accessRefusalStatus('unconfigured')) },
              { label: '错误码', value: accessRefusalCode('unconfigured') },
              { label: '主责上下文', value: owner },
              {
                label: '依据',
                value:
                  '登记端点已建立并装配，但操作者接入渠道的认证方式尚未登记，服务端按 ADR-0055 如实拒绝；' +
                  '登记参数 PAR-INT-01（实例半边）到位后由装配侧换上真 Intake 即放行。',
              },
            ]}
          />
        </div>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} />;
    case 'callerProblem': {
      // 点名到某一格的退回用格子的名字说；对不上格子的散文（自报租户、未知键）仍原样放在原因里。
      // 原话收进技术详情，不和「常见原因」那一串排在一起。
      const facing = callerProblemFacing(answer.code, answer.detail, problemNote, fieldLabels);
      return (
        <div className="type-body leading-4 text-idpxyz-danger">
          <p>{facing.lead}</p>
          {facing.reason ? <p className="mt-1">原因：{facing.reason}</p> : null}
          <TechnicalDetails
            rows={[
              ...httpRows(answer.status, answer.code),
              ...(facing.technicalDetail === '' ? [] : [{ label: '原因', value: facing.technicalDetail }]),
            ]}
          />
        </div>
      );
    }
    case 'noAnswer':
      // 带着停因码的是服务端具名停下的一格：答案已经形成、没有办，不说「登记与否未知」，也不叫人重试——要先去改那一格。
      if (answer.reason !== undefined) {
        return (
          <div className="type-body leading-4 text-idpxyz-danger">
            <p>{problemNote(answer.code, answer.reason)}</p>
            <TechnicalDetails rows={[...httpRows(answer.status, answer.code), { label: '停在', value: answer.reason }]} />
          </div>
        );
      }
      return (
        <div className="type-body leading-4 text-idpxyz-danger">
          <p>服务端没有形成答案：{problemNote(answer.code)}；登记与否未知，可稍后重试。</p>
          <TechnicalDetails rows={httpRows(answer.status, answer.code)} />
        </div>
      );
    case 'transport':
      return (
        <p className="type-body leading-4 text-idpxyz-danger">请求未到达 parcel-api：{answer.message}</p>
      );
  }
}
