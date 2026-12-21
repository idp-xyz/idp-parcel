import { useEffect, useState, type ReactNode } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Input, Textarea } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { accessRefusalHeadline, isOperatorRefusal } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { OperatorRefusalNote } from '../../components/states';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import {
  listQuoteBasisCandidates,
  previewReferenceSeries,
  registerReferenceSeriesPayload,
  registrationOutcomeLabels,
  type QuoteBasisCandidate,
  type QuoteBasisCandidateListResponseBody,
  type SeriesPeriodChangeRecord,
  type SeriesPreviewResponseBody,
} from './api';
import {
  comparisonOutcomeLabels,
  directionLabels,
  evidenceGradeLabels,
  labelOf,
  periodChangeKindLabels,
  previewOutcomeLabels,
  problemNote,
  seriesKindLabels,
} from './presentation';
import {
  draftCautions,
  draftProblems,
  emptySeriesDraft,
  payloadKey,
  payloadOf,
  withPeriodAdded,
  withPeriodEnd,
  withPeriodRemoved,
  withPeriodStart,
  type PeriodDraft,
  type SeriesDraft,
  type SeriesKindDraft,
} from './series-form';
import { currentDisplayTimeZone, zoneLabel } from '../moment';
import { periodMomentText, seriesValueText, valueChangeText } from './series-values';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';

/**
 * 参考序列的逐字段登记表单，带提交前预览（票 pricing-reference-series-operations/08；
 * ADR-0101 决定一、四、八）。
 *
 * **为什么是逐字段表单加一个无持久化的预览，而不是价卡那套草稿册**：本册按决定八自裁，
 * 判据是决定一（登记频次 × 操作者角色 × 载荷结构）的直接读数——低频、操作者是运营配置员、载荷是几到几十期的一维期次表；
 * 它又不像复核那样两格即止（有期次表、证据等级、内容摘要、更正链），盲提 JSON 不行，要一个
 * 先过领域构造门再回摘要的步骤。登记之后的那一道治理是复核（独立动作、已有自己的口，须否换人
 * 由租户的参考复核职责规则说），登记前再立一道批准就是两道门，所以预览**不写库、不进版本清单**。
 *
 * **登记按钮只在「预览过的就是眼前这一份」时可用。** 预览之后再改一格，预览作废、按钮收回——
 * 判据是载荷的稳定键（`payloadKey`），不是摘要：摘要只有服务端算，前端拿不到也不该算。预览
 * 与登记送**同一份**载荷、走服务端同一段解码，预览页上的内容摘要与登记册记下的逐字节相等
 * （决定四）；不然就会长出「预览通过、登记却答内容冲突」这一格，而它与真实的内容冲突不可分辨。
 *
 * **表单上没有的三样，不是漏做**：登记责任方与租户由接入渠道的操作者信封给（ADR-0100），
 * 自报即失效；证据等级与内容摘要由服务端答，前端不裁不算（票 04 红线）；版本引用只带三元、
 * 指纹可选（ADR-0108）——自身引用与口径不带指纹，更正回指带目录透出的前版 `contentDigest`
 * 作指纹，服务端不铸任何令牌（见传输层 `reference_series_payload.go` 文件头）。
 *
 * **更正与登下一期都锁定序列标识与种类**：领域拒绝换序列身份的更正，对照也只在同种类间比得出来；
 * 其余各格可改。页面上没有「编辑」——两样都是另登一个新版本，原版本一字不动。
 */
export interface SeriesRegistrationFormProps {
  /** 初始草稿：新登记给 `emptySeriesDraft()`，更正给 `correctionDraftOf(row)`，登下一期给 `nextPeriodDraftOf(…)`。 */
  initialDraft: SeriesDraft;
  /** 登记册答 `RECORDED` 后回调（目录页借它刷新）。 */
  onRecorded?: () => void;
  /** 有则显示「返回」。从行上打开时用；登记签不用。 */
  onClose?: () => void;
}

type PreviewState =
  | { kind: 'idle' }
  | { kind: 'previewing' }
  | { kind: 'previewed'; key: string; answer: ApiResult<SeriesPreviewResponseBody> };

type RegistrationState =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'answered'; answer: ApiResult<RegistrationResponseBody>; registered?: string };

const fieldLabel = 'block type-body text-idpxyz-textMuted mb-1';
const selectClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value ' +
  'text-idpxyz-text focus:outline-none focus:border-idpxyz-accent';

export function SeriesRegistrationForm({ initialDraft, onRecorded, onClose }: SeriesRegistrationFormProps) {
  const [draft, setDraft] = useState<SeriesDraft>(initialDraft);
  const [preview, setPreview] = useState<PreviewState>({ kind: 'idle' });
  const [registration, setRegistration] = useState<RegistrationState>({ kind: 'idle' });

  const correcting = draft.correction !== null;
  const continuing = draft.continues !== undefined;
  const locked = correcting || continuing;
  const problems = draftProblems(draft);
  const cautions = draftCautions(draft);
  const payload = payloadOf(draft);
  const currentKey = payloadKey(payload);
  // 只有键相同的预览才算「预览过眼前这一份」；键不同的留着不显示，免得旧摘要冒充新的。
  const currentPreview = preview.kind === 'previewed' && preview.key === currentKey ? preview.answer : null;
  const previewAccepted =
    currentPreview !== null && currentPreview.kind === 'outcome' && currentPreview.body.outcome === 'PREVIEWED';
  const recorded =
    registration.kind === 'answered' &&
    registration.answer.kind === 'outcome' &&
    registration.answer.body.outcome === 'RECORDED';

  const patch = (change: Partial<SeriesDraft>) => {
    setDraft((current) => ({ ...current, ...change }));
    // 改动后上一次登记答复也不再对应眼前这一份：留着会让人以为改过的这份已入册。
    setRegistration({ kind: 'idle' });
  };
  const patchPeriod = (index: number, change: Partial<PeriodDraft>) => {
    if (change.startsAt !== undefined) patch({ periods: withPeriodStart(draft.periods, index, change.startsAt) });
    else if (change.endsAt !== undefined) patch({ periods: withPeriodEnd(draft.periods, index, change.endsAt) });
    else patch({ periods: draft.periods.map((period, at) => (at === index ? { ...period, ...change } : period)) });
  };

  const runPreview = () => {
    setPreview({ kind: 'previewing' });
    const key = currentKey;
    void previewReferenceSeries(payload).then((answer) => setPreview({ kind: 'previewed', key, answer }));
  };
  const runRegister = () => {
    setRegistration({ kind: 'submitting' });
    void registerReferenceSeriesPayload(payload).then((answer) => {
      if (answer.kind === 'outcome' && answer.body.outcome === 'RECORDED' && !locked) {
        // 登记签上登完一条就清空：留着上一条的期次，下一条只改名称与数值时，多出来的那几期会跟着登进去。
        setDraft(emptySeriesDraft());
        setPreview({ kind: 'idle' });
        setRegistration({ kind: 'answered', answer, registered: `${payload.seriesId} 版本 ${payload.seriesVersion}` });
      } else {
        setRegistration({ kind: 'answered', answer });
      }
      if (answer.kind === 'outcome' && answer.body.outcome === 'RECORDED') onRecorded?.();
    });
  };

  return (
    <Card className="m-4">
      <CardHeader>
        <CardTitle>
          {correcting ? (
            <>
              更正 <span className="font-mono type-value">{draft.seriesId}</span>
              <span className="type-value text-idpxyz-textMuted"> 版本 {draft.correction?.priorVersion}</span>
              <span className="type-value text-idpxyz-textMuted">（另登一个新版本，原版本保持不变）</span>
            </>
          ) : continuing ? (
            <>
              登记下一期 <span className="font-mono type-value">{draft.seriesId}</span>
              <span className="type-value text-idpxyz-textMuted">
                {' '}
                {labelOf(seriesKindLabels, draft.kind)} · 接着在用的 {draft.continues?.version} 登
              </span>
            </>
          ) : (
            '登记汇率或费率'
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {/* 登记人由接入渠道给，表单不收也不送；凭证等级、内容摘要都由后端算，页面只呈现（ADR-0101 决定四）。 */}
        <p className="type-body leading-4 text-idpxyz-textMuted">
          {continuing ? (
            <>
              在用版本的 {draft.continues?.carried} 期已经全部带过来，只要填新一期的数值；旧的最后一期会在新一期开始时结束。
              <br />
            </>
          ) : null}
          填好后先点「预览」核对：系统会检查内容、列出与对照版本的逐期差异，这一步不会保存。预览通过后再点「登记」；
          预览之后改了任何一格，要重新预览。登记后要有人复核通过，这一版才参与计价。
        </p>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className={fieldLabel}>名称 *</span>
            <Input
              value={draft.seriesId}
              readOnly={locked}
              className="font-mono type-value"
              placeholder="如 FX-CNY-SGD，以后每期都登在这个名称下"
              onChange={(event) => patch({ seriesId: event.target.value })}
            />
          </label>
          <label className="block">
            <span className={fieldLabel}>{locked ? '新版本号 *' : '版本号 *'}</span>
            <Input
              value={draft.seriesVersion}
              className="font-mono type-value"
              placeholder={correcting ? `换一个，不能再用 ${draft.correction?.priorVersion ?? ''}` : '如 v1'}
              onChange={(event) => patch({ seriesVersion: event.target.value })}
            />
          </label>
          <div>
            <span className={fieldLabel}>种类 *</span>
            <KindPicker
              value={draft.kind}
              locked={locked}
              onChange={(kind) =>
                patch({
                  kind,
                  quoteBasis: kind === 'EXCHANGE_RATE' ? draft.quoteBasis : null,
                  currency: kind === 'PUBLISHED_AMOUNT' ? draft.currency : '',
                })
              }
            />
          </div>
          <label className="block">
            <span className={fieldLabel}>数据来源 *</span>
            <Input
              value={draft.sourceIdentifier}
              className="font-mono type-value"
              placeholder="数值是谁公布的，如 cfets-daily"
              onChange={(event) => patch({ sourceIdentifier: event.target.value })}
            />
          </label>
        </div>

        {draft.kind === 'EXCHANGE_RATE' ? (
          <QuoteBasisField
            value={draft.quoteBasis}
            onChange={(quoteBasis) => patch({ quoteBasis })}
          />
        ) : null}

        {draft.kind === 'PUBLISHED_AMOUNT' ? (
          <label className="block max-w-xs">
            <span className={fieldLabel}>金额币种 *</span>
            <EnabledCurrencyPicker value={draft.currency} ariaLabel="金额币种" onChange={(currency) => patch({ currency })} />
            <span className="mt-1 block type-body text-idpxyz-breadcrumb">要与用到这条序列的价格表同一个币种。</span>
          </label>
        ) : null}

        <PeriodsEditor
          kind={draft.kind}
          currency={draft.currency}
          periods={draft.periods}
          carried={draft.continues?.carried ?? 0}
          onChange={patchPeriod}
          onAdd={() => patch({ periods: withPeriodAdded(draft.periods) })}
          onRemove={(index) => patch({ periods: withPeriodRemoved(draft.periods, index) })}
        />

        {correcting && draft.correction ? (
          <div className="flex flex-col gap-2">
            <p className="type-body leading-4 text-idpxyz-textMuted">
              这一版登记后会标明是更正 <span className="font-mono">{draft.seriesId}</span> 版本{' '}
              <span className="font-mono">{draft.correction.priorVersion}</span>。请写清为什么更正，复核的同事会看。
            </p>
            <Textarea
              value={draft.correction.basis}
              rows={3}
              className="type-body leading-4"
              placeholder="更正理由（必填）：例如「第 2 期数值录错，按来源公布值改正」"
              onChange={(event) =>
                patch({ correction: draft.correction ? { ...draft.correction, basis: event.target.value } : null })
              }
            />
          </div>
        ) : null}

        <label className="block">
          <span className={fieldLabel}>和哪一版对照（可不填）</span>
          <Input
            value={draft.compareWithVersion}
            className="font-mono type-value max-w-[280px]"
            placeholder={correcting ? '不填就和被更正的那一版比' : '不填就不比对'}
            onChange={(event) => patch({ compareWithVersion: event.target.value })}
          />
        </label>

        {cautions.length > 0 ? (
          <ul className="type-body leading-5 text-idpxyz-danger list-disc ml-4">
            {cautions.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        ) : null}

        {/* 缺的格用平常的字色：刚打开的空表单谁也没填错，一进来就满屏红字等于说人错了。 */}
        {problems.length > 0 && !recorded ? (
          <p className="type-body leading-5 text-idpxyz-textMuted">预览前还差：{problems.join('；')}。</p>
        ) : null}

        <div className="flex items-center gap-3 flex-wrap">
          <Button
            variant="outline"
            onClick={runPreview}
            disabled={problems.length > 0 || preview.kind === 'previewing' || recorded}
          >
            {preview.kind === 'previewing' ? '预览中…' : currentPreview ? '重新预览' : '预览'}
          </Button>
          <Button
            variant="default"
            className={primaryActionClass}
            onClick={runRegister}
            disabled={!previewAccepted || registration.kind === 'submitting' || recorded}
            title={previewAccepted ? undefined : '先预览通过，再登记'}
          >
            {registration.kind === 'submitting' ? '登记中…' : correcting ? '登记更正版本' : '登记'}
          </Button>
          {onClose ? (
            <Button variant="outline" onClick={onClose}>
              返回
            </Button>
          ) : null}
        </div>

        {preview.kind === 'previewed' && currentPreview === null ? (
          <p className="type-body leading-4 text-idpxyz-textMuted">内容改过了，请重新预览。</p>
        ) : null}
        {/* 登记的答复紧跟按钮：逐期比对很长，排在它后面就落到屏幕外了。登上之后预览那句「还没登记」不再成立，一并收起。 */}
        {registration.kind === 'answered' ? (
          <RegistrationNote answer={registration.answer} registered={registration.registered} />
        ) : null}
        {currentPreview && !recorded ? <PreviewNote answer={currentPreview} words={{ kind: draft.kind, currency: draft.currency }} /> : null}
      </CardContent>
    </Card>
  );
}

function KindPicker({
  value,
  locked,
  onChange,
}: {
  value: SeriesKindDraft;
  locked: boolean;
  onChange: (kind: SeriesKindDraft) => void;
}) {
  const kinds: Exclude<SeriesKindDraft, ''>[] = ['FUEL_RATE', 'EXCHANGE_RATE', 'PUBLISHED_AMOUNT'];
  return (
    <div className="flex items-center gap-2">
      {kinds.map((kind) => (
        <Button
          key={kind}
          variant={value === kind ? 'default' : 'outline'}
          disabled={locked && value !== kind}
          onClick={() => onChange(kind)}
        >
          {labelOf(seriesKindLabels, kind)}
        </Button>
      ))}
    </div>
  );
}

/**
 * 汇率口径：一版商业价格政策。选单只列**声明了 fx 口径**的版本——领域不接受未声明口径的裸汇率，
 * 把另一类列出来只是多一个必然被拒的选项。候选读口今天同样在未配置那堵墙前，读不到时退回两格
 * 手填，表单不因此变死。
 */
function QuoteBasisField({
  value,
  onChange,
}: {
  value: SeriesDraft['quoteBasis'];
  onChange: (basis: SeriesDraft['quoteBasis']) => void;
}) {
  const [candidates, setCandidates] = useState<ApiResult<QuoteBasisCandidateListResponseBody> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void listQuoteBasisCandidates().then((answer) => {
      if (!cancelled) setCandidates(answer);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const usable: QuoteBasisCandidate[] =
    candidates?.kind === 'outcome'
      ? candidates.body.policies.filter((policy) => policy.caliberDeclared && policy.caliber?.fx)
      : [];
  const selected = value ? `${value.policyId}@${value.policyVersion}` : '';

  if (candidates?.kind === 'outcome') {
    return (
      <label className="block">
        <span className={fieldLabel}>汇率口径（定了汇率口径的价格政策）*</span>
        <select
          className={selectClass}
          value={selected}
          onChange={(event) => {
            const [policyId, policyVersion] = event.target.value.split('@');
            onChange(policyId && policyVersion ? { policyId, policyVersion } : null);
          }}
        >
          <option value="">请选择</option>
          {usable.map((policy) => (
            <option key={`${policy.objectId}@${policy.version}`} value={`${policy.objectId}@${policy.version}`}>
              {policy.objectId} 版本 {policy.version} · {labelOf(directionLabels, policy.direction)}
            </option>
          ))}
        </select>
        {usable.length === 0 ? (
          <span className="block type-caption text-idpxyz-textMuted mt-1">
            还没有定了汇率口径的价格政策；先到「商业规则」页的价格政策里定好汇率口径，再来登记汇率。
          </span>
        ) : null}
      </label>
    );
  }

  return (
    <div>
      <span className={fieldLabel}>汇率口径（价格政策）*</span>
      <div className="grid grid-cols-2 gap-3">
        <Input
          value={value?.policyId ?? ''}
          className="font-mono type-value"
          placeholder="价格政策编号"
          onChange={(event) => onChange({ policyId: event.target.value, policyVersion: value?.policyVersion ?? '' })}
        />
        <Input
          value={value?.policyVersion ?? ''}
          className="font-mono type-value"
          placeholder="版本，如 v1"
          onChange={(event) => onChange({ policyId: value?.policyId ?? '', policyVersion: event.target.value })}
        />
      </div>
      <span className="block type-caption text-idpxyz-textMuted mt-1">
        {candidates === null
          ? '正在读取价格政策…'
          : candidates.kind === 'unconfigured'
            ? '价格政策列表没读到（访问通道尚未配置），请手填编号与版本；预览时会检查它有没有定汇率口径。'
            : isOperatorRefusal(candidates)
              ? `价格政策列表没读到（${accessRefusalHeadline(candidates.kind)}），请手填编号与版本；预览时会检查它有没有定汇率口径。`
              : '价格政策列表没读到，请手填编号与版本；预览时会检查它有没有定汇率口径。'}
      </span>
    </div>
  );
}

const valuePlaceholders: Record<string, string> = { FUEL_RATE: '如 20.25', EXCHANGE_RATE: '如 7.12', PUBLISHED_AMOUNT: '如 1.5' };

/** 带过来的几期默认收起，只留它的最后一期：新一期接着它，止点要看得见；每周一登的费率一年就有五十多行。 */
function PeriodsEditor({
  kind,
  currency,
  periods,
  carried,
  onChange,
  onAdd,
  onRemove,
}: {
  kind: SeriesKindDraft;
  currency: string;
  periods: PeriodDraft[];
  carried: number;
  onChange: (index: number, change: Partial<PeriodDraft>) => void;
  onAdd: () => void;
  onRemove: (index: number) => void;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const hidden = showsAll ? 0 : Math.max(0, carried - 1);
  const unit = kind === 'FUEL_RATE' ? '%' : kind === 'PUBLISHED_AMOUNT' ? currency : '';
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <span className={fieldLabel}>每期数值 *</span>
        <Button variant="outline" onClick={onAdd}>
          加一期
        </Button>
      </div>
      <p className="type-caption text-idpxyz-textMuted mb-2">
        {kind === 'FUEL_RATE' ? '燃油费率填百分数：20.25 表示 20.25%。' : null}
        日期填 2026-11-01，按 {zoneLabel(currentDisplayTimeZone(), new Date())} 当天零点算；不是零点开始的写成 2026-11-01 08:00。
        只有最后一期的止点可以留空，表示一直用到登了新一期。凭证编号填来源公告或文件的编号，可不填；每期都有凭证，这一版才算「有凭证可查」。
      </p>
      {hidden > 0 ? (
        <button type="button" className="mb-2 type-body text-idpxyz-accent hover:underline" onClick={() => setShowsAll(true)}>
          前面还有 {hidden} 期，原样带过来的，点开看
        </button>
      ) : null}
      <div className="mb-1 grid grid-cols-[4rem_1fr_1fr_150px_1fr_auto] gap-2 type-caption text-idpxyz-textMuted">
        <span />
        <span>从</span>
        <span>到</span>
        <span>数值</span>
        <span>凭证编号</span>
        <span className="invisible">
          <Button variant="outline" tabIndex={-1}>
            删除
          </Button>
        </span>
      </div>
      <div className="flex flex-col gap-2">
        {periods.map((period, index) => index < hidden ? null : (
          <div key={index} className="grid grid-cols-[4rem_1fr_1fr_150px_1fr_auto] gap-2 items-center">
            <span className="whitespace-nowrap type-caption text-idpxyz-textMuted">第 {index + 1} 期</span>
            <Input
              value={period.startsAt}
              className="font-mono type-body"
              aria-label={`第 ${index + 1} 期从`}
              placeholder="2026-11-01"
              onChange={(event) => onChange(index, { startsAt: event.target.value })}
            />
            <Input
              value={period.endsAt}
              className="font-mono type-body"
              aria-label={`第 ${index + 1} 期到`}
              placeholder={index === periods.length - 1 ? '可留空' : '接着下一期'}
              onChange={(event) => onChange(index, { endsAt: event.target.value })}
            />
            <div className="flex items-center gap-1">
              <Input
                value={period.value}
                inputMode="decimal"
                className="font-mono type-body"
                aria-label={`第 ${index + 1} 期数值`}
                placeholder={valuePlaceholders[kind] ?? ''}
                onChange={(event) => onChange(index, { value: event.target.value })}
              />
              {unit ? <span className="shrink-0 type-body text-idpxyz-textMuted">{unit}</span> : null}
            </div>
            <Input
              value={period.evidenceRef}
              className="font-mono type-body"
              aria-label={`第 ${index + 1} 期凭证编号`}
              placeholder="可不填"
              onChange={(event) => onChange(index, { evidenceRef: event.target.value })}
            />
            <Button variant="outline" disabled={periods.length <= 1} onClick={() => onRemove(index)}>
              删除
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

interface ValueWords {
  kind: string;
  currency?: string;
}

function PreviewNote({ answer, words }: { answer: ApiResult<SeriesPreviewResponseBody>; words: ValueWords }) {
  return (
    <AnswerNote
      answer={answer}
      what="预览"
      unconfiguredNote="这次没能预览，重试也不会变；请管理员先配置访问通道。"
    >
      {(body) => <PreviewBody body={body} words={words} />}
    </AnswerNote>
  );
}

function PreviewBody({ body, words }: { body: SeriesPreviewResponseBody; words: ValueWords }) {
  const outcome = body.outcome;
  return (
    <div className="type-body leading-4 text-idpxyz-textMuted flex flex-col gap-1">
      <p>
        {labelOf(previewOutcomeLabels, outcome)}
      </p>
      {outcome === 'PREVIEWED' ? (
        <>
          <p>
            凭证：<strong>{labelOf(evidenceGradeLabels, body.evidenceGrade ?? '')}</strong>
          </p>
          {/* 内容摘要整串显示不截断：它就是登记后列表技术详情里那一格，对账的人要拿它去对。 */}
          <TechnicalDetails
            rows={[
              { label: '内容摘要', value: body.contentDigest ?? '' },
              { label: '规范化版本', value: body.canonicalization ?? '' },
            ]}
          />
          {body.comparison ? <ComparisonBody comparison={body.comparison} words={words} /> : null}
        </>
      ) : null}
    </div>
  );
}

function ComparisonBody({ comparison, words }: { comparison: NonNullable<SeriesPreviewResponseBody['comparison']>; words: ValueWords }) {
  return (
    <div className="mt-1">
      <p>
        {labelOf(comparisonOutcomeLabels, comparison.outcome)}
        {comparison.baseVersion ? (
          <>
            {' '}（对照版本 <span className="font-mono">{comparison.baseVersion}</span>）
          </>
        ) : null}
      </p>
      {comparison.outcome === 'COMPARED' ? (
        comparison.changes.length === 0 ? (
          <p>每一期都和对照版本一样。</p>
        ) : (
          <table className="mt-1 w-full type-caption">
            <thead>
              <tr className="text-left text-idpxyz-textMuted">
                <th className="pr-2 font-normal">从</th>
                <th className="pr-2 font-normal">变化</th>
                <th className="pr-2 font-normal">对照版本</th>
                <th className="pr-2 font-normal">这次登记</th>
              </tr>
            </thead>
            <tbody>
              {comparison.changes.map((change) => (
                <tr key={change.startsAt}>
                  <td className="pr-2 font-mono">{periodMomentText(change.startsAt)}</td>
                  <td className="pr-2">
                    {changeLabel(change)}
                    {change.valueChanged && change.base && change.proposed
                      ? ` ${valueChangeText(words.kind, change.proposed.value, change.base.value, words.currency)}`
                      : ''}
                  </td>
                  <td className="pr-2 font-mono">{periodText(change.base, words)}</td>
                  <td className="pr-2 font-mono">{periodText(change.proposed, words)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : null}
    </div>
  );
}

// CHANGED 时把哪几样变了点出来：只说「有改动」，看的人还得自己逐格比。
function changeLabel(change: SeriesPeriodChangeRecord): string {
  const base = labelOf(periodChangeKindLabels, change.kind);
  if (change.kind !== 'CHANGED') return base;
  const parts = [
    change.valueChanged ? '数值' : null,
    change.endChanged ? '止点' : null,
    change.evidenceChanged ? '凭证' : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? `${base}（${parts.join('、')}）` : base;
}

function periodText(period: SeriesPeriodChangeRecord['base'], words: ValueWords): string {
  if (!period) return '—';
  const end = period.endsAt ? `到 ${periodMomentText(period.endsAt)}` : '没有止点';
  const evidence = period.evidenceRef ? ` · ${period.evidenceRef}` : '';
  return `${seriesValueText(words.kind, period.value, words.currency)}，${end}${evidence}`;
}

function RegistrationNote({ answer, registered }: { answer: ApiResult<RegistrationResponseBody>; registered?: string }) {
  return (
    <AnswerNote
      answer={answer}
      what="登记"
      unconfiguredNote="这次没有登记，重试也不会变；请管理员先配置访问通道。"
    >
      {(body) => (
        <p className="type-body leading-4 text-idpxyz-textMuted">
          {registered ? `${registered}：` : ''}
          {body.outcome === 'RECORDED' ? '已登记，复核通过后才参与计价' : (registrationOutcomeLabels[body.outcome] ?? body.outcome)}
          {registered ? '。表单已清空，可以接着登记下一条。' : ''}
        </p>
      )}
    </AnswerNote>
  );
}

/**
 * 五格判别与本目录其余面板同款（ADR-0022：状态码只答「有没有形成答案」，业务判别在响应体）。
 * 未收录的 outcome 原样示出英文原名：服务端新增一格时宁可显示原名，也不把它归进既有中文说法。
 */
function AnswerNote<Body>({
  answer,
  what,
  unconfiguredNote,
  children,
}: {
  answer: ApiResult<Body>;
  what: string;
  unconfiguredNote: string;
  children: (body: Body) => ReactNode;
}) {
  switch (answer.kind) {
    case 'outcome':
      return <>{children(answer.body)}</>;
    case 'unconfigured':
      return (
        // 渠道未配置是诚实答案不是尚未实现（ADR-0055）：改请求或重试都不会变，续办在配置接入渠道。
        <p className="type-body leading-4 text-idpxyz-textMuted">访问通道尚未配置：{unconfiguredNote}</p>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what={what} />;
    case 'callerProblem':
      return (
        <p className="type-body leading-4 text-idpxyz-danger">
          没能{what}：{problemNote(answer.code)}
        </p>
      );
    case 'noAnswer':
      return (
        <p className="type-body leading-4 text-idpxyz-danger">
          这次{what}没处理完：{problemNote(answer.code)}
        </p>
      );
    case 'transport':
      return <p className="type-body leading-4 text-idpxyz-danger">连不上系统，没能{what}（{answer.message}）；检查网络后重试。</p>;
  }
}
