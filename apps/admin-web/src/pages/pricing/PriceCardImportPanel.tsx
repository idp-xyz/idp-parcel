import { formatInstant } from '../moment';
import { useEffect, useRef, useState } from 'react';
import { Download, FileSpreadsheet, FileUp } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { OperatorRefusalNote } from '../../components/states';
import type { ApiResult } from '../catalogue-api';
import { linkClass, Sheet } from '../party/party-workspace-parts';
import { labelOf, problemNote } from './presentation';
import { priceCardPurposeLabels, priceDirectionLabels } from '../../vocabulary/price-card';
import { TechnicalDetails, httpRows } from '../../components/TechnicalDetails';
import { technicalRows } from '../settlement/ops-ui';
import { servedProductsLabel, servedProductsText } from './service-products';
import { ProblemTable } from './price-card-parts';
import { PriceCardOverlapNotice } from './PriceCardOverlapNotice';
import {
  previewPriceCardImport,
  priceCardTemplateFileName,
  priceCardTemplateHref,
  submitPriceCardDraft,
  type PriceCardDraftRow,
  type PriceCardDraftSubmissionBody,
  type PriceCardImportContent,
  type PriceCardImportReading,
} from './api';
import {
  draftSubmittable,
  priceCardDraftOutcomeLabels,
  priceCardDraftStatusLabels,
  priceCardPreviewOutcomeLabels,
  uncataloguedChargeCodesText,
  sortPriceCardProblems,
} from './price-card-import';

/**
 * 导入做好的 Excel：选好或拖进来就检查，没有问题直接存下等批准；有问题的逐格列出来，也可以先存着，改好再导入一次。
 * 存下的就是检查过的那一份字节，换了文件要重新检查。
 */
export function PriceCardImportPanel({ file: dropped, onDirty, onClose, onSaved }: { /** 拖到页面上的那一份。 */ file?: File; onDirty: (dirty: boolean, running?: boolean) => void; onClose: () => void; onSaved: (draft: PriceCardDraftRow) => void }) {
  const { addToast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<'idle' | 'previewing' | 'saving'>('idle');
  const [preview, setPreview] = useState<ApiResult<PriceCardImportReading> | null>(null);
  const [draft, setDraft] = useState<ApiResult<PriceCardDraftSubmissionBody> | null>(null);
  const [over, setOver] = useState(false);
  const turn = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const report = useRef(onDirty);
  report.current = onDirty;
  useEffect(() => {
    report.current(file !== null && phase !== 'idle', phase === 'saving');
    return () => report.current(false);
  }, [file, phase]);

  const choose = async (next: File | null | undefined) => {
    if (!next) return;
    const own = (turn.current += 1);
    setFile(next);
    setDraft(null);
    setPreview(null);
    if (!/\.xlsx$/i.test(next.name)) {
      setFile(null);
      return addToast({ type: 'info', title: '要 Excel 文件', message: `${next.name} 不是 .xlsx，请用模板填好再导入` });
    }
    setPhase('previewing');
    const answer = await previewPriceCardImport(next, next.name);
    // 检查途中又换了一份：答的是上一份，不作数。
    if (own !== turn.current) return;
    setPreview(answer);
    setPhase('idle');
  };
  const chooseRef = useRef(choose);
  chooseRef.current = choose;
  useEffect(() => void chooseRef.current(dropped), [dropped]);
  const save = async () => {
    if (!file) return;
    setPhase('saving');
    const answer = await submitPriceCardDraft(file, file.name);
    setPhase('idle');
    if (answer.kind === 'outcome' && answer.body.draft && answer.body.outcome.startsWith('DRAFT_')) return onSaved(answer.body.draft);
    setDraft(answer);
  };
  const passed = preview?.kind === 'outcome' && preview.body.outcome === 'VALIDATED';
  // 毛病不在表格里的（代码没登、币种没启用、没连上），别处办好了照手上这一份再查，不用重新拖。
  const again = preview !== null && !draftSubmittable(preview);
  return (
    <>
      <Sheet icon={FileUp} title="导入价卡" intro="在 Excel 里做好的价卡，拖进来就检查" onClose={onClose}>
        <div className="space-y-4 pb-5">
          <button
            type="button"
            className={'flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-6 type-body ' + (over ? 'border-idpxyz-accent bg-idpxyz-activeItem' : 'border-idpxyz-border hover:border-idpxyz-accent')}
            disabled={phase === 'saving'}
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setOver(false);
              void choose(e.dataTransfer.files[0]);
            }}
          >
            <FileSpreadsheet aria-hidden className="h-5 w-5 text-idpxyz-accent" />
            <span className="max-w-full truncate font-medium text-idpxyz-textBright">{file ? file.name : '把 Excel 拖到这里，或点一下选文件'}</span>
            <span className="text-idpxyz-breadcrumb">{phase === 'previewing' ? '正在检查…' : file ? '换一份就再拖一次' : '.xlsx，一份一张价卡'}</span>
          </button>
          <input ref={input} type="file" className="hidden" aria-label="选择填好的 Excel 文件" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => {
              void choose(e.target.files?.[0]);
              // 改好同名的一份再选，也要算换过。
              e.target.value = '';
            }}
          />
          <a className={linkClass} href={priceCardTemplateHref} download={priceCardTemplateFileName}>
            <Download aria-hidden className="h-3.5 w-3.5" />
            下载空白模板
          </a>
          {preview ? <ReadingAnswer title="检查" answer={preview} labels={priceCardPreviewOutcomeLabels} /> : null}
          {draft ? <DraftAnswer answer={draft} /> : null}
        </div>
      </Sheet>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-idpxyz-border px-5 py-3">
        <Button type="button" variant="outline" size="sm" disabled={phase === 'saving'} onClick={onClose}>
          取消
        </Button>
        <Button type="button" variant="default" size="sm" className={primaryActionClass} disabled={!file || phase !== 'idle' || !preview} onClick={() => void (again ? choose(file) : save())}>
          {phase === 'saving' ? '存下中…' : again ? '再检查一次' : preview && !passed ? '先存着，回头再改' : '存下，等批准'}
        </Button>
      </div>
    </>
  );
}

export function ReadingAnswer({
  title,
  answer,
  labels,
}: {
  title: string;
  answer: ApiResult<PriceCardImportReading>;
  labels: Record<string, string>;
}) {
  if (answer.kind !== 'outcome') {
    return <ChannelNote title={title} answer={answer} />;
  }
  const reading = answer.body;
  return (
    <section role="status" className="flex flex-col gap-2 type-body leading-5">
      <p>
        {title}：{labelOf(labels, reading.outcome)}
      </p>
      {reading.plan ? (
        <p>
          价卡 <span className="font-mono">{reading.plan.id}</span> · 版本 <span className="font-mono">{reading.plan.version}</span>
        </p>
      ) : null}
      {reading.content ? <ContentSummary content={reading.content} /> : null}
      {uncataloguedChargeCodesText(reading) ? (
        <p>
          {uncataloguedChargeCodesText(reading)}
          <a className={`${linkClass} ml-2`} href="#/charge-codes">
            去登记费用代码
          </a>
        </p>
      ) : null}
      <PriceCardOverlapNotice overlaps={reading.overlaps} direction={reading.content?.direction} />
      <ProblemTable problems={sortPriceCardProblems(reading.problems ?? [])} />
      <TechnicalDetails
        rows={technicalRows([
          { label: '结果码', value: reading.outcome },
          { label: '模板版本', value: reading.templateVersion },
          { label: '文件名', value: reading.sourceFile?.name },
          { label: '文件指纹', value: reading.sourceFile?.sha256 },
          { label: '内容摘要', value: reading.content?.contentDigest },
          { label: '规范化版本', value: reading.content?.canonicalization },
          {
            label: '价表',
            value: reading.content ? `${reading.content.rateTable.id}@${reading.content.rateTable.version}` : undefined,
          },
        ])}
      />
    </section>
  );
}

function DraftAnswer({ answer }: { answer: ApiResult<PriceCardDraftSubmissionBody> }) {
  if (answer.kind !== 'outcome') {
    return <ChannelNote title="存下" answer={answer} />;
  }
  const body = answer.body;
  return (
    <section className="flex flex-col gap-2 type-body leading-4">
      <p>存下：{labelOf(priceCardDraftOutcomeLabels, body.outcome)}</p>
      {body.draft ? (
        <p>
          现在是「{labelOf(priceCardDraftStatusLabels, body.draft.status)}」 ·{' '}
          <span className="font-mono">{body.draft.plan.id}</span> 版本 <span className="font-mono">{body.draft.plan.version}</span> ·
          录入于 {formatInstant(body.draft.submittedAt)}
        </p>
      ) : (
        <p className="text-idpxyz-textMuted">这次没有存下。</p>
      )}
      <TechnicalDetails
        rows={technicalRows([
          { label: 'HTTP 状态', value: String(answer.status) },
          { label: '结果码', value: body.outcome },
          { label: '草稿状态码', value: body.draft?.status },
          { label: '录入人', value: body.draft?.submitter },
        ])}
      />
      <ReadingAnswer title="这次检查" answer={{ kind: 'outcome', status: answer.status, body: body.reading }} labels={priceCardPreviewOutcomeLabels} />
    </section>
  );
}

function ContentSummary({ content }: { content: PriceCardImportContent }) {
  const products = servedProductsText(content.direction, content.serviceProducts);
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-idpxyz-textMuted">
      <dt>方向</dt>
      <dd>
        {labelOf(priceDirectionLabels, content.direction)} · {labelOf(priceCardPurposeLabels, content.purpose)}
      </dd>
      <dt>业务范围</dt>
      <dd className="font-mono">{content.scope}</dd>
      {products !== null ? (
        <>
          <dt>{servedProductsLabel}</dt>
          <dd>{products}</dd>
        </>
      ) : null}
      <dt>生效自</dt>
      <dd className="font-mono">{content.startsAt.includes('T') ? formatInstant(content.startsAt) : content.startsAt}</dd>
      <dt>价表</dt>
      <dd>{content.rateTable.rows} 行</dd>
    </dl>
  );
}

function ChannelNote({ title, answer }: { title: string; answer: ApiResult<unknown> }) {
  switch (answer.kind) {
    case 'outcome':
      return null;
    case 'unconfigured':
      return (
        // 渠道未配置是诚实答案（ADR-0055）：改文件或重试都不会变，页面也不拿演示数据顶替。
        <p className="type-body leading-4 text-idpxyz-textMuted">
          {title}：访问通道尚未配置（403），这次没有处理；改文件或重试都不会变，请管理员先配置访问通道。
        </p>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what={title} />;
    case 'callerProblem':
      return (
        <div className="type-body leading-4 text-idpxyz-danger">
          <p>
            {title}没成功：{problemNote(answer.code)}
            {answer.detail ? ` 原因：${answer.detail}` : ''}
          </p>
          <TechnicalDetails rows={httpRows(answer.status, answer.code)} className="mt-1 text-idpxyz-text" />
        </div>
      );
    case 'noAnswer':
      return (
        <div className="type-body leading-4 text-idpxyz-danger">
          <p>
            {title}这次没处理完：{problemNote(answer.code)}
          </p>
          <TechnicalDetails rows={httpRows(answer.status, answer.code)} className="mt-1 text-idpxyz-text" />
        </div>
      );
    case 'transport':
      return (
        <p className="type-body leading-4 text-idpxyz-danger">
          {title}：没有连上服务，检查网络后再试一次。
        </p>
      );
  }
}
