import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useMarkUnsavedInput } from '../../../templates/unsaved-input';
import { useNumberedVersion } from '../../party/use-version-numbering';
import { numberedVersion, type VersionNumbering } from '../../party/version-numbering';
import { Button, ConfirmDialog } from '@idpxyz/ui-primitives';
import { AlertTriangle, Check } from 'lucide-react';
import { confirmDialogFooter } from '../../../components/confirm-dialog-footer';
import { primaryActionClass } from '../../../components/primary-action';
import type { ApiResult } from '../../catalogue-api';
import {
  previewPriceCardWorkbook,
  readPriceCardVersionNumbering,
  submitPriceCardWorkbookDraft,
  type PriceCardDraftRow,
  type PriceCardDraftSubmissionBody,
  type PriceCardImportReading,
  type PriceCardTemplateSpec,
} from '../api';
import { stepOfField } from '../card-form/fields';
import { emptyState, stepOrder, stepTitles, type CardFormState, type StepId } from '../card-form/model';
import { mapProblems, problemCountsByStep, type MappedProblems } from '../card-form/problems';
import { sampleNote, sampleState } from '../card-form/sample';
import { validateAll, validateStep, type Issue } from '../card-form/validate';
import { planVersionIssues } from '../card-form/version-numbering';
import { formToWorkbook, type GeneratedWorkbook } from '../card-form/workbook';
import { sortPriceCardProblems } from '../price-card-import';
import { ChannelProblem } from './ChannelProblem';
import { EditorContext, type FieldError } from './EditorContext';
import { StepBase } from './StepBase';
import { StepBasics } from './StepBasics';
import { StepBounds } from './StepBounds';
import { StepFees } from './StepFees';
import { StepPreview, type PreviewState } from './StepPreview';
import { StepRefs } from './StepRefs';
import { StepWeight } from './StepWeight';
import { useEditorEnv } from './use-editor-env';

/**
 * 本页按这几版模板设计。规格口报出别的版本说明模板进位了，页面不照旧提交（ADR-0349 决定七）。PPT-3 起 card 表收适用服务
 * 产品，PPT-4 起收票级计价重量的聚合方式与进位点，页面都照规格口写（card-form/workbook.ts）。
 */
const knownTemplateVersions: readonly string[] = ['PPT-2', 'PPT-3', 'PPT-4'];

/** 带着内容打开的开场：从一张价卡读回来改的，或者协议、合同里已经写了编号和范围的。平时版本号由系统按价卡编号排，`version` 写了的才照它。 */
export interface PriceCardRevision {
  nonce: number;
  planId: string;
  /** 从哪一版改的；新建的是空串。 */
  fromVersion: string;
  /** 收费内容照哪一张带的，编号与范围不是它的。 */
  like?: string;
  /** 改的是还没批准的那一份，存下还是同一版。 */
  again?: boolean;
  /** 只能是这一版：接着改没批准的那一份，或协议锁定了它。换了价卡编号、这一版已经占住了，就照系统排的。 */
  version?: string;
  state: CardFormState;
}

interface EditorProps {
  /** 存下以后去看那一份，接着批准、发布。 */
  onOpenDrafts: () => void;
  onDraftSaved: (draft: PriceCardDraftRow) => void;
  /** 有没有填了还没存的：页面换成另一张之前要先问。 */
  onUnsaved: (unsaved: boolean) => void;
  onBack: () => void;
}
type Phase = 'idle' | 'previewing' | 'saving';
type Pending = null | 'sample' | 'clear';

const stepIntro: Readonly<Record<StepId, string>> = {
  basics: '先说清这是哪张价卡：谁的、什么方向、用什么币种和单位、从什么时候起生效。',
  base: '选一种价表类型，把每个分区的运费填进表里。',
  weight: '运费按什么重量算：只看实重，还是把体积折算成重量后取较大者，以及重量怎么进位。',
  fees: '基础运费之外的收费，一项一项加：固定金额、满足条件才收的附加费、按比例收的燃油费等。',
  bounds: '给整票合计设最低 / 最高收费（不设就留空），并声明金额怎么取整（必填）。',
  refs: '价卡引用的外部清单：燃油费率序列、分区目录、偏远档位目录。',
  preview: '先检查一遍，通过了再存下；批准并发布以后才按它算。',
};

function signatureOf(generated: GeneratedWorkbook | null): string {
  return generated === null ? '' : JSON.stringify(generated.workbook);
}

/**
 * 新建价卡：分步向导。运营在表单里逐条加费用项、给每条附加费配「什么时候收」，预览通过后存为草稿，再走现有的批准与发布。
 *
 * 表单提交的是一份结构化的价卡内容，服务端对它与对上传的 Excel 模板读法相同（ADR-0349）；表与列、可选值都取自模板规格口，
 * 页面不抄一份。预览返回的问题按「行号 → 表单控件」的映射标回格子里，映射不到的放总清单。
 *
 * 离开保护：页面切到别的签时表单内容留着（签的内容不卸载）；载入示例或清空重填会覆盖已填的内容，先确认；刷新与关页
 * 由浏览器自己拦。价卡详情的「改出新版」用读回的工作簿开场，提交仍走预览与草稿。
 *
 * 版本号由系统排、不由人填：`state` 里那一格不作数，送出去的内容、校验与各步看到的都是顶上了系统排的号的那一份。
 */
export function PriceCardEditorPanel({
  onOpenDrafts,
  onDraftSaved,
  onUnsaved,
  onBack,
  opening = null,
}: EditorProps & { opening?: PriceCardRevision | null }) {
  const { spec: specAnswer, env, reload } = useEditorEnv();
  const back = (
    <Button variant="outline" size="sm" onClick={onBack}>
      返回价格表
    </Button>
  );
  if (specAnswer === null) {
    return <div className="flex-1 space-y-4 p-6 type-value text-idpxyz-breadcrumb">{back}<p>正在读取填写规则…</p></div>;
  }
  if (specAnswer.kind !== 'outcome') {
    return (
      <div className="flex-1 space-y-4 overflow-auto p-6">
        {back}
        <ChannelProblem answer={specAnswer} what="读取填写规则" onRetry={reload} />
      </div>
    );
  }
  if (!knownTemplateVersions.includes(specAnswer.body.templateVersion)) {
    return (
      <div className="flex-1 space-y-4 overflow-auto p-6 type-value text-idpxyz-text">
        {back}
        <p className="font-medium text-idpxyz-textBright">填写规则已经升级到 {specAnswer.body.templateVersion}</p>
        <p className="type-body text-idpxyz-breadcrumb">这个页面按旧规则做的，接着填可能漏掉新增的内容。请刷新页面；还看到这句，请先导入 Excel，并联系管理员升级页面。</p>
      </div>
    );
  }
  return <Editor spec={specAnswer.body} env={env} {...{ onOpenDrafts, onDraftSaved, onUnsaved, onBack, opening }} />;
}

function Editor({
  spec,
  env,
  onOpenDrafts,
  onDraftSaved,
  onUnsaved,
  onBack,
  opening,
}: EditorProps & {
  spec: PriceCardTemplateSpec;
  env: ReturnType<typeof useEditorEnv>['env'];
  opening: PriceCardRevision | null;
}) {
  // 干净的初始状态只造一次：行与费用项的键每次现造都不同，拿两份各造的比较会一开始就「有改动」。
  const [initial] = useState<CardFormState>(() => emptyState());
  const [state, setState] = useState<CardFormState>(initial);
  const [step, setStep] = useState<StepId>('basics');
  const [reached, setReached] = useState(0);
  const [attempted, setAttempted] = useState<ReadonlySet<StepId>>(() => new Set());
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [draft, setDraft] = useState<ApiResult<PriceCardDraftSubmissionBody> | null>(null);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [cleanState, setCleanState] = useState(() => JSON.stringify(initial));
  const [sampleLoaded, setSampleLoaded] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [revision, setRevision] = useState<PriceCardRevision | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ field: string; nonce: number } | null>(null);
  const appliedOpening = useRef(0);
  const contentRef = useRef<HTMLDivElement>(null);

  const update = useCallback((change: (draftState: CardFormState) => CardFormState) => setState(change), []);

  // 排号从不暂停：存过草稿的那一版还没批准，再排还是它（并说出「会替换」）；批准了或撤下了，就该排到下一个号。
  const numberingNeverPaused = useRef(false);
  const { numbering: ranked, renumber } = useNumberedVersion(
    'price-card',
    state.basics.planId,
    async (planId) => {
      const result = await readPriceCardVersionNumbering(planId);
      return result.kind === 'outcome' && result.body.outcome === 'PRICE_CARD_VERSION_NUMBERING_READ'
        ? { kind: 'ready', nextVersion: result.body.nextVersion, replacesPendingDraft: result.body.replacesPendingDraft, takenVersions: result.body.takenVersions }
        : { kind: 'failed' };
    },
    numberingNeverPaused,
  );
  const pinned = revision?.version && state.basics.planId.trim() === revision.planId && !(ranked.status === 'ready' && ranked.takenVersions.includes(revision.version)) ? revision.version : '';
  const numbering = useMemo<VersionNumbering>(() => (pinned ? { status: 'ready', version: pinned, replacesPendingDraft: false, takenVersions: [] } : ranked), [pinned, ranked]);
  const planVersion = numberedVersion(numbering);
  // 顶上了系统排的号的那一份。有没有改动照 `state` 比：号是系统排的，它变了不算人改了内容。
  const numbered = useMemo<CardFormState>(() => ({ ...state, basics: { ...state.basics, planVersion } }), [state, planVersion]);

  const generated = useMemo(() => formToWorkbook(numbered, spec), [numbered, spec]);
  const signature = useMemo(() => signatureOf(generated), [generated]);
  const stateText = useMemo(() => JSON.stringify(state), [state]);
  const dirty = stateText !== cleanState;

  // 刷新与关页时浏览器自己弹确认；只在有没存下的内容时挂。换标签回来也不按新开页重挂（useMarkUnsavedInput）。
  const unsaved = dirty && savedSignature !== signature;
  useMarkUnsavedInput(unsaved);
  const report = useRef(onUnsaved);
  report.current = onUnsaved;
  useEffect(() => report.current(unsaved), [unsaved]);
  useEffect(() => {
    if (!dirty || savedSignature === signature) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty, savedSignature, signature]);

  // 本地校验只对「点过下一步 / 预览」的步骤亮红，没碰过的步骤不提前吓人。
  const allIssues = useMemo(() => [...validateAll(numbered, spec), ...planVersionIssues(numbering)], [numbered, spec, numbering]);
  const issuesByStep = useMemo(() => {
    const byStep: Partial<Record<StepId, Issue[]>> = {};
    for (const issue of allIssues) (byStep[stepOfField(issue.field)] ??= []).push(issue);
    return byStep;
  }, [allIssues]);

  const errors = useMemo(() => {
    const map = new Map<string, FieldError[]>();
    const push = (id: string, error: FieldError) => map.set(id, [...(map.get(id) ?? []), error]);
    for (const issue of allIssues) {
      if (attempted.has(stepOfField(issue.field))) push(issue.field, { where: issue.where, text: issue.text });
    }
    for (const entry of preview?.mapped.located ?? []) push(entry.field, { where: entry.where, text: entry.text, original: entry.original });
    return map;
  }, [allIssues, attempted, preview]);

  const backendCounts = useMemo(() => problemCountsByStep(preview?.mapped.located ?? []), [preview]);

  // 点问题 / 下一步被拦：切到那一步，等它渲染出来再滚到并聚焦那个控件。
  useEffect(() => {
    if (focusRequest === null) return;
    const target = contentRef.current?.querySelector<HTMLElement>(`[data-field="${focusRequest.field}"]`);
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.focus({ preventScroll: true });
    } else {
      contentRef.current?.scrollTo({ top: 0 });
    }
  }, [focusRequest]);

  // 存下的结果出现在检查结果之后，页面可能已经滚到下面：把结果带进视野。
  useEffect(() => {
    if (draft === null) return;
    contentRef.current?.querySelector('[aria-label="存下的结果"]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [draft]);

  const jump = (fieldId: string) => {
    const target = stepOfField(fieldId);
    setStep(target);
    setReached((value) => Math.max(value, stepOrder.indexOf(target)));
    setFocusRequest((previous) => ({ field: fieldId, nonce: (previous?.nonce ?? 0) + 1 }));
  };

  const go = (target: StepId) => {
    setStep(target);
    contentRef.current?.scrollTo({ top: 0 });
  };

  const index = stepOrder.indexOf(step);
  const next = () => {
    const issues = validateStep(step, numbered, spec);
    if (issues.length > 0) {
      setAttempted((previous) => new Set(previous).add(step));
      jump(issues[0].field);
      return;
    }
    const target = stepOrder[index + 1];
    setReached((value) => Math.max(value, index + 1));
    go(target);
  };

  const applyReading = (answer: ApiResult<PriceCardImportReading>, source: GeneratedWorkbook): PreviewState => {
    const problems = answer.kind === 'outcome' ? sortPriceCardProblems(answer.body.problems ?? []) : [];
    const mapped: MappedProblems = mapProblems(problems, source.origins);
    return { signature: JSON.stringify(source.workbook), answer, mapped, workbook: source.workbook };
  };

  const runPreview = async () => {
    if (allIssues.length > 0) {
      setAttempted(new Set(stepOrder));
      jump(allIssues[0].field);
      return;
    }
    const sent = generated;
    setPhase('previewing');
    setDraft(null);
    const answer = await previewPriceCardWorkbook(sent.workbook);
    const result = applyReading(answer, sent);
    setPreview(result);
    setPhase('idle');
    // 预览发现问题：标红已经随结果出现，直接带到第一个有问题的格子。
    if (answer.kind === 'outcome' && answer.body.outcome !== 'VALIDATED' && result.mapped.located.length > 0) {
      setAttempted(new Set(stepOrder));
      jump(result.mapped.located[0].field);
    }
  };

  const save = async () => {
    if (preview === null || preview.signature !== signature) return;
    setPhase('saving');
    const answer = await submitPriceCardWorkbookDraft(preview.workbook);
    setDraft(answer);
    setPhase('idle');
    // 存过之后这一版的处境变了（多了一份草稿，或被答内容已固定、已撤下），重排一次：号还对就原样，不对就换到下一个。
    renumber();
    if (answer.kind === 'outcome') {
      if (answer.body.draft) {
        setSavedSignature(preview.signature);
        setCleanState(stateText);
        onDraftSaved(answer.body.draft);
      }
      if (answer.body.reading.outcome !== 'VALIDATED') setPreview(applyReading({ kind: 'outcome', status: answer.status, body: answer.body.reading }, generated));
    }
  };

  const load = (next: CardFormState, loadedSample: boolean) => {
    setState(next);
    setStep('basics');
    setReached(loadedSample ? stepOrder.length - 1 : 0);
    setAttempted(new Set());
    setPreview(null);
    setDraft(null);
    setSavedSignature(null);
    setCleanState(JSON.stringify(loadedSample ? emptyState() : next));
    setSampleLoaded(loadedSample);
    setRevision(null);
  };

  // 详情里点「改出新版」时这个签可能已经挂着。nonce 变了才换开场，避免每次渲染把操作者刚改的内容冲掉。
  useEffect(() => {
    if (opening === null || opening.nonce === appliedOpening.current) return;
    appliedOpening.current = opening.nonce;
    load(opening.state, false);
    // 照一张带过来的，各步都有内容，哪一步都能直接去。
    if (opening.fromVersion || opening.like) setReached(stepOrder.length - 1);
    setRevision(opening);
  }, [opening]);

  const confirmPending = () => {
    if (pending === 'sample') load(sampleState(), true);
    if (pending === 'clear') load(emptyState(), false);
    setPending(null);
  };
  const ask = (kind: Exclude<Pending, null>) => (dirty && savedSignature !== signature ? setPending(kind) : load(kind === 'sample' ? sampleState() : emptyState(), kind === 'sample'));

  const fresh = preview !== null && preview.signature === signature;
  const draftSaved = savedSignature !== null && savedSignature === signature;
  // 走到预览这一步时再排一次：表单可能开了很久，这期间别人也许已经在同一版上存了草稿。
  useEffect(() => {
    if (step === 'preview') renumber();
  }, [step, renumber]);

  const versionNote = !pinned ? '' : revision?.again ? '改的就是这一版。' : '协议锁定的是这一版。';
  const ctx = useMemo(() => ({ state: numbered, update, spec, env, errors, numbering, versionNote, renumber }), [numbered, update, spec, env, errors, numbering, versionNote, renumber]);

  const stepBody: Record<StepId, ReactElement> = {
    basics: <StepBasics />,
    base: <StepBase />,
    weight: <StepWeight />,
    fees: <StepFees />,
    bounds: <StepBounds />,
    refs: <StepRefs />,
    preview: (
      <StepPreview
        localIssues={allIssues}
        preview={preview}
        fresh={fresh}
        workbook={generated.workbook}
        phase={phase}
        draft={draft}
        draftSaved={draftSaved}
        onPreview={() => void runPreview()}
        onSave={() => void save()}
        onJump={jump}
        onOpenDrafts={onOpenDrafts}
      />
    ),
  };

  return (
    <EditorContext.Provider value={ctx}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-idpxyz-border px-4 py-2.5">
          <Button variant="outline" size="sm" title="填了的留着，回来接着填" onClick={onBack}>
            返回价格表
          </Button>
          <div className="min-w-0 flex-1">
            <h2 className="type-title font-semibold text-idpxyz-textBright">{revision?.again && pinned ? '改这一份' : revision?.fromVersion ? '改出新版' : '录入价卡'}</h2>
            <p className="type-body text-idpxyz-breadcrumb">
              {revision?.again && pinned
                ? `${revision.planId} ${revision.fromVersion} 还没批准，改好存下还是这一版。`
                : revision?.fromVersion
                  ? `照 ${revision.planId} ${revision.fromVersion} 带出来改，版本号由系统排；检查通过就存下，等批准。`
                  : revision?.like
                    ? `收费内容照 ${revision.like} 带过来，编号和范围已经换好；改完不一样的地方，检查通过就存下，等批准。`
                    : '一步一步填，检查通过就存下，等批准。'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => ask('sample')}>
              从示例开始
            </Button>
            <Button variant="outline" size="sm" onClick={() => ask('clear')} disabled={!dirty && draft === null && preview === null}>
              清空重填
            </Button>
          </div>
        </div>

        {sampleLoaded ? (
          <p role="note" className="shrink-0 border-b border-idpxyz-border bg-idpxyz-sidebar px-4 py-1.5 type-body text-idpxyz-text">
            {sampleNote}逐步看一遍就知道每一格怎么填；要存成自己的价卡，请把标识和数值都改成真实的。
          </p>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav aria-label="填写步骤" className="shrink-0 overflow-x-auto border-b border-idpxyz-border md:w-56 md:overflow-y-auto md:border-b-0 md:border-r">
            <ol className="flex gap-1 p-2 md:block md:space-y-1">
              {stepOrder.map((id, position) => {
                const current = id === step;
                const backend = backendCounts[id] ?? 0;
                const issues = (attempted.has(id) ? (issuesByStep[id]?.length ?? 0) : 0) + backend;
                const reachable = position <= reached;
                const done = position < reached && issues === 0 && (issuesByStep[id]?.length ?? 0) === 0;
                return (
                  <li key={id} className="shrink-0">
                    <button
                      type="button"
                      aria-current={current ? 'step' : undefined}
                      disabled={!reachable}
                      onClick={() => go(id)}
                      className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left type-value focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-idpxyz-accent disabled:cursor-not-allowed disabled:opacity-50 ${
                        current ? 'bg-idpxyz-hover font-medium text-idpxyz-textBright' : 'text-idpxyz-text hover:bg-idpxyz-hover'
                      }`}
                    >
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full type-caption ${
                          issues > 0
                            ? 'bg-[color:var(--ds-status-danger-fg)] text-white'
                            : current
                              ? 'bg-idpxyz-accent text-white'
                              : done
                                ? 'bg-[color:var(--ds-status-success-fg)] text-white'
                                : 'border border-idpxyz-border text-idpxyz-breadcrumb'
                        }`}
                        aria-hidden="true"
                      >
                        {issues > 0 ? <AlertTriangle className="h-3 w-3" /> : done && !current ? <Check className="h-3 w-3" /> : position + 1}
                      </span>
                      <span className="whitespace-nowrap">{stepTitles[id]}</span>
                      {issues > 0 ? <span className="sr-only">，有 {issues} 处要改</span> : null}
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              <div className="mb-4">
                <h3 className="type-section font-semibold text-idpxyz-textBright">
                  {index + 1}. {stepTitles[step]}
                </h3>
                <p className="mt-0.5 type-body text-idpxyz-breadcrumb">{stepIntro[step]}</p>
                {(backendCounts[step] ?? 0) > 0 ? (
                  <p role="alert" className="mt-2 type-body text-[color:var(--ds-status-danger-fg)]">
                    上次检查，这一步有 {backendCounts[step]} 处要改（已标红）。改完回到最后一步再检查一次。
                  </p>
                ) : null}
              </div>
              <div className="max-w-4xl">{stepBody[step]}</div>
            </div>
            <div className="flex shrink-0 items-center justify-between gap-3 border-t border-idpxyz-border px-5 py-2.5">
              <Button variant="outline" onClick={() => go(stepOrder[index - 1])} disabled={index === 0}>
                上一步
              </Button>
              {step === 'preview' ? (
                <span className="type-body text-idpxyz-breadcrumb">
                  {draftSaved ? '已存下' : fresh && preview?.answer.kind === 'outcome' && preview.answer.body.outcome === 'VALIDATED' ? '检查通过，可以存下了' : ''}
                </span>
              ) : (
                <Button variant="default" className={primaryActionClass} onClick={next}>
                  下一步
                </Button>
              )}
            </div>
          </div>
        </div>

        <ConfirmDialog
          renderFooter={confirmDialogFooter}
          open={pending !== null}
          tone="warning"
          title={pending === 'sample' ? '载入示例？' : '清空已填的内容？'}
          message={pending === 'sample' ? '载入示例会覆盖现在已填的内容，且不能恢复。' : '清空后已填的内容不会保留。'}
          confirmLabel={pending === 'sample' ? '载入示例' : '清空'}
          cancelLabel="继续填写"
          onConfirm={confirmPending}
          onCancel={() => setPending(null)}
        />
      </div>
    </EditorContext.Provider>
  );
}
