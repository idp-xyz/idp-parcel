import { useMemo } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../../components/primary-action';
import { TechnicalDetails } from '../../../components/states';
import { aggregationLabels, priceCardPurposeLabels, priceDirectionLabels } from '../../../vocabulary/price-card';
import type { ApiResult } from '../../catalogue-api';
import type { PriceCardDraftSubmissionBody, PriceCardImportReading, PriceCardProblem, PriceCardWorkbook } from '../api';
import { workbookServiceProducts, workbookToDocument } from '../card-form/document';
import type { Issue } from '../card-form/validate';
import { unlocatedWords, type LocatedProblem, type MappedProblems } from '../card-form/problems';
import { parsePriceCardContent, type PriceCardContentView } from '../price-card-content';
import { PriceCardViewSections } from '../price-card-parts';
import { priceCardDraftStatusLabels, priceCardPreviewOutcomeLabels, uncataloguedChargeCodesText } from '../price-card-import';
import { SectionTitle, hintClass } from './controls';
import { ChannelProblem } from './ChannelProblem';
import { stepTitles } from '../card-form/model';
import { stepOfField } from '../card-form/fields';
import { useCommercialNameDirectory } from '../../party/RefLink';
import { CurrencyLabel } from '../../refdata-labels';
import { servedProductsLabel, servedProductsText } from '../service-products';
import { PriceCardOverlapNotice } from '../PriceCardOverlapNotice';

/** 存下的结果，用运营听得懂的话。 */
const draftOutcomeText: Record<string, string> = {
  DRAFT_SUBMITTED: '存下了，等有审批权限的同事批准。',
  DRAFT_REPLAYED: '一模一样的已经存过，没有重复存。',
  DRAFT_REVISED: '这一版还没批准，已换成这一份。',
  CONTENT_FIXED: '这一版已经批准，内容不能再改，这次没有保存。系统已经排到下一个版本号，请再检查一次后存下。',
  DRAFT_WITHDRAWN: '这一版已经撤下，版本号不再使用，这次没有保存。系统已经排到下一个版本号，请再检查一次后存下。',
  NOT_ACCEPTED: '没有保存：这份内容连价卡编号和版本都读不出来。',
};

export type PreviewState = {
  /** 预览时那一份内容的指纹；与眼前的内容不同说明预览之后又改过。 */
  signature: string;
  answer: ApiResult<PriceCardImportReading>;
  mapped: MappedProblems;
  workbook: PriceCardWorkbook;
};

function localView(workbook: PriceCardWorkbook): PriceCardContentView | null {
  try {
    return parsePriceCardContent(workbookToDocument(workbook));
  } catch {
    return null;
  }
}

/** 说不到具体格子的问题：中文留作话，夹带的英文原文折叠。 */
function UnlocatedLine({ problem }: { problem: PriceCardProblem }) {
  const words = unlocatedWords(problem);
  return (
    <li className="rounded border border-idpxyz-border px-3 py-2 type-body text-[color:var(--ds-status-danger-fg)]">
      {words.text}
      {words.original ? (
        <details className="ml-1 inline-block align-top text-idpxyz-breadcrumb">
          <summary className="cursor-pointer select-none">原话</summary>
          <span className="font-mono break-all">{words.original}</span>
        </details>
      ) : null}
    </li>
  );
}

function ProblemList({ located, onJump }: { located: readonly LocatedProblem[]; onJump: (fieldId: string) => void }) {
  return (
    <ul className="space-y-1.5">
      {located.map((entry, index) => (
        <li key={`${index}-${entry.field}-${entry.problem.code}`} className="flex flex-wrap items-baseline gap-x-2 rounded border border-idpxyz-border px-3 py-2 type-body">
          <span className="rounded bg-idpxyz-hover px-1.5 py-0.5 text-idpxyz-breadcrumb">{stepTitles[entry.step]}</span>
          <span className="font-medium text-idpxyz-textBright">{entry.where}</span>
          <span className="min-w-0 flex-1 text-[color:var(--ds-status-danger-fg)]">
            {entry.text}
            {entry.original ? (
              <details className="ml-1 inline-block align-top text-idpxyz-breadcrumb">
                <summary className="cursor-pointer select-none">原话</summary>
                <span className="font-mono break-all">{entry.original}</span>
              </details>
            ) : null}
          </span>
          <Button variant="outline" size="sm" onClick={() => onJump(entry.field)}>
            去修改
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function StepPreview({
  localIssues,
  preview,
  fresh,
  workbook,
  phase,
  draft,
  draftSaved,
  onPreview,
  onSave,
  onJump,
  onOpenDrafts,
}: {
  localIssues: readonly Issue[];
  preview: PreviewState | null;
  /** 预览之后没有再改过内容。 */
  fresh: boolean;
  workbook: PriceCardWorkbook | null;
  phase: 'idle' | 'previewing' | 'saving';
  draft: ApiResult<PriceCardDraftSubmissionBody> | null;
  draftSaved: boolean;
  onPreview: () => void;
  onSave: () => void;
  onJump: (fieldId: string) => void;
  onOpenDrafts: () => void;
}) {
  const names = useCommercialNameDirectory();
  const reading = preview?.answer.kind === 'outcome' ? preview.answer.body : null;
  const passed = reading?.outcome === 'VALIDATED';
  const view = useMemo(() => (passed && preview ? localView(preview.workbook) : null), [passed, preview]);
  const content = reading?.content;
  const savable = passed && fresh && !draftSaved;
  // 适用产品念的是送去预览的那份工作簿：服务端读过、预览通过的就是它，不靠预览答复回显这一格。
  const products = content && preview ? servedProductsText(content.direction, workbookServiceProducts(preview.workbook)) : null;

  return (
    <div className="space-y-5">
      {localIssues.length > 0 ? (
        <section aria-label="还没填好的地方">
          <SectionTitle>还有 {localIssues.length} 处没填好</SectionTitle>
          <ul className="space-y-1.5">
            {localIssues.map((issue, index) => (
              <li key={`${index}-${issue.field}`} className="flex flex-wrap items-baseline gap-x-2 rounded border border-idpxyz-border px-3 py-2 type-body">
                <span className="rounded bg-idpxyz-hover px-1.5 py-0.5 text-idpxyz-breadcrumb">{stepTitles[stepOfField(issue.field)]}</span>
                <span className="font-medium text-idpxyz-textBright">{issue.where}</span>
                <span className="min-w-0 flex-1 text-[color:var(--ds-status-danger-fg)]">{issue.text}</span>
                <Button variant="outline" size="sm" onClick={() => onJump(issue.field)}>
                  去修改
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        {/* 主动作随进度换位：没通过之前是「检查」，通过之后是「存下，等批准」。 */}
        <Button
          variant={savable ? 'outline' : 'default'}
          className={savable ? undefined : primaryActionClass}
          onClick={onPreview}
          disabled={phase !== 'idle'}
        >
          {phase === 'previewing' ? '正在检查…' : preview ? '再检查一次' : '检查'}
        </Button>
        <Button variant={savable ? 'default' : 'outline'} className={savable ? primaryActionClass : undefined} onClick={onSave} disabled={phase !== 'idle' || !savable}>
          {phase === 'saving' ? '存下中…' : '存下，等批准'}
        </Button>
        {preview && !fresh ? <span className="type-body text-[color:var(--ds-status-warning-fg)]">检查之后又改过，请再检查一次。</span> : null}
      </div>

      {draft ? (
        <section aria-label="存下的结果">
          {draft.kind !== 'outcome' ? (
            <ChannelProblem answer={draft} what="存下" onRetry={onSave} />
          ) : (
            <div className="rounded border border-idpxyz-border p-3 type-body text-idpxyz-text">
              <p className="font-medium text-idpxyz-textBright">{draftOutcomeText[draft.body.outcome] ?? '已处理。'}</p>
              {draft.body.draft ? (
                <p className="mt-1">
                  <span className="font-mono">{draft.body.draft.plan.id} {draft.body.draft.plan.version}</span> ·{' '}
                  {priceCardDraftStatusLabels[draft.body.draft.status] ?? draft.body.draft.status}
                </p>
              ) : null}
              <PriceCardOverlapNotice overlaps={draft.body.reading.overlaps} direction={draft.body.reading.content?.direction} />
              {draft.body.draft ? (
                <Button variant="outline" size="sm" className="mt-2" onClick={onOpenDrafts}>
                  去看这一份
                </Button>
              ) : null}
            </div>
          )}
        </section>
      ) : null}

      {preview && preview.answer.kind !== 'outcome' ? <ChannelProblem answer={preview.answer} what="检查" onRetry={onPreview} /> : null}

      {reading && !passed ? (
        <section aria-label="检查发现的问题">
          <SectionTitle hint={(preview?.mapped.located.length ?? 0) > 0 ? '问题已经在对应的格子里标红；也可以在这里点「去修改」直达。改完回到这一步再检查一次。' : undefined}>
            {(preview?.mapped.located.length ?? 0) > 0
              ? `检查发现 ${preview?.mapped.located.length ?? 0} 处要改${(preview?.mapped.unlocated.length ?? 0) > 0 ? `，另有 ${preview?.mapped.unlocated.length ?? 0} 处说不到具体格子` : ''}`
              : '没有通过检查'}
          </SectionTitle>
          {preview?.mapped.truncated ? (
            <p role="note" className="mb-2 rounded border border-idpxyz-border border-l-2 border-l-[color:var(--ds-status-warning-fg)] px-3 py-2 type-body text-idpxyz-text">
              {preview.mapped.truncated}
            </p>
          ) : null}
          {preview && preview.mapped.located.length > 0 ? <ProblemList located={preview.mapped.located} onJump={onJump} /> : null}
          {preview && preview.mapped.unlocated.length > 0 ? (
            <ul className="mt-2 space-y-1.5" aria-label="说不到具体格子的问题">
              {preview.mapped.unlocated.map((problem, index) => (
                <UnlocatedLine key={`${index}-${problem.code}`} problem={problem} />
              ))}
            </ul>
          ) : null}
          {reading.outcome === 'NOT_ACCEPTED' && (preview?.mapped.located.length ?? 0) + (preview?.mapped.unlocated.length ?? 0) === 0 ? (
            <p className="type-body text-[color:var(--ds-status-danger-fg)]">这份内容没有被接受，也没有给出具体原因；请看价卡编号和版本是否填好。</p>
          ) : null}
          {reading.outcome !== 'HAS_PROBLEMS' && reading.outcome !== 'NOT_ACCEPTED' && (preview?.mapped.located.length ?? 0) + (preview?.mapped.unlocated.length ?? 0) === 0 ? (
            <p className="type-body text-[color:var(--ds-status-danger-fg)]">
              {priceCardPreviewOutcomeLabels[reading.outcome] ?? reading.outcome}
              {uncataloguedChargeCodesText(reading) ? `。${uncataloguedChargeCodesText(reading)}` : ''}
            </p>
          ) : null}
        </section>
      ) : null}

      {passed && content ? (
        <section aria-label="检查通过">
          <p className="mb-3 rounded border border-idpxyz-border border-l-2 border-l-[color:var(--ds-status-success-fg)] px-3 py-2 type-body text-idpxyz-text">
            检查通过，没有发现问题。
          </p>
          {/* 存下之后上面那一块已经说过同样的话，不再说第二遍。 */}
          {draft?.kind === 'outcome' ? null : (
            <div className="mb-3">
              <PriceCardOverlapNotice overlaps={reading?.overlaps} direction={content.direction} />
            </div>
          )}
          <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-1 type-body text-idpxyz-text">
            <dt className="text-idpxyz-breadcrumb">价卡</dt>
            <dd className="font-mono">
              {reading?.plan?.id} {reading?.plan?.version}
            </dd>
            <dt className="text-idpxyz-breadcrumb">方向 / 用途</dt>
            <dd>
              {priceDirectionLabels[content.direction] ?? content.direction} · {priceCardPurposeLabels[content.purpose] ?? content.purpose} ·{' '}
              {aggregationLabels[content.aggregation] ?? content.aggregation}
            </dd>
            <dt className="text-idpxyz-breadcrumb">业务范围</dt>
            <dd>{names.scopes.get(content.scope) ?? content.scope}</dd>
            {products !== null ? (
              <>
                <dt className="text-idpxyz-breadcrumb">{servedProductsLabel}</dt>
                <dd>{products}</dd>
              </>
            ) : null}
            <dt className="text-idpxyz-breadcrumb">币种与单位</dt>
            <dd>
              <CurrencyLabel code={content.rateTable.currency} /> · {view?.header.weightUnit ?? content.rateTable.weightUnit}
            </dd>
            <dt className="text-idpxyz-breadcrumb">费用项</dt>
            <dd>
              基础运费 1 项，固定金额 {content.fixedCharges} 项，其他附加费 {content.surcharges} 项
            </dd>
          </dl>
          <div className="mt-4">
            <SectionTitle hint="保存后在价格表里看到的就是这个样子。">这张卡会怎么收</SectionTitle>
            {view ? <PriceCardViewSections view={view} /> : <p className={hintClass}>这份内容暂时没法在页面上念出来，但检查已经通过，可以存下。</p>}
          </div>
          <TechnicalDetails
            rows={[
              { label: '内容摘要', value: content.contentDigest },
              { label: '内容格式版本', value: content.canonicalization },
              ...(reading?.sourceFile ? [{ label: '来源标识', value: reading.sourceFile.name }] : []),
            ]}
          />
        </section>
      ) : null}

    </div>
  );
}
