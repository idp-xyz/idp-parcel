import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FormatBuilder } from './FormatBuilder';
import { Button } from '@idpxyz/ui-primitives';
import { AlertTriangle } from 'lucide-react';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneBanner, statusToneText } from '../../components/status-tone';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import {
  checkTokenGuide,
  contextTokenGuideOf,
  contextTokenWord,
  resetRuleSentence,
  templateTokenGuide,
} from '../../vocabulary/document-numbering';
import { currentDisplayTimeZone, formatInstant, wallTimeToRfc3339, zoneLabel } from '../moment';
import { previewDocumentNumber, registerRuleVersion, type CheckAlgorithm } from './api';
import { formatPartsOf, templateUsesCheck } from './format-builder';
import {
  contextNoteOf,
  effectiveFromProblem,
  MAX_START_SEQUENCE,
  MIN_START_SEQUENCE,
  nextMonthStartWallTime,
  overlapSourceWords,
  previewViewOf,
  ruleRegistrationAnswerOf,
  startSequenceFrom,
  startSequenceProblem,
  templateProblem,
  wallTimeIn,
  type PreviewView,
  type RegistrationAnswerView,
  type RuleRow,
  type UsedContextWord,
} from './rows';
import { TemplateParts } from './TemplateParts';

// 任务式表单「改用新的编号格式」（ADR-0355 决定五、八）：逐段搭格式、定流水从几数起、填生效时刻，边搭边调预览口看样例号与
// 重叠提示，再登记。
// 花括号写法是内部写法（同一 ADR 决定十一），收在「直接写格式」里给写惯的人用；两处改的是同一份格式。
// 只在持登记册配置写授予（或还不知道有没有）时摆出（ADR-0315），服务端照旧每次判授予。
//
// 本地只拦「没填」「与此刻相同」「时刻写不成」；格式合不合法由预览口答（拒因与登记口同一套码）。预览说登不上时不放提交：
// 那一刻提交必拒，不如让人先看到为什么。预览答不出时照样放提交——登记口自己会判，页面不替它拦。

const fieldClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-body text-idpxyz-text focus:border-idpxyz-accent focus:outline-none';

// 等人停手再预览：每敲一个字就问一次，会把半截格式的拒因闪个不停。
const PREVIEW_DELAY_MS = 350;

/** 一段答复或预览说明：淡底横幅，正文色字，语气只落在描边与图标上。 */
function Note({ tone, children }: { tone: 'success' | 'info' | 'warning'; children: ReactNode }) {
  return (
    <div role="status" className={`rounded border px-3 py-2 type-body leading-5 ${statusToneBanner[tone]}`}>
      {children}
    </div>
  );
}

function PreviewPanel({
  view,
  loading,
  row,
  usedContext,
  overlapConfirmed,
  onConfirmOverlap,
  onOpenScrambleSecret,
}: {
  view: PreviewView | null;
  loading: boolean;
  row: RuleRow;
  /** 格式里用到的开立方代码；没带时是空数组。 */
  usedContext: readonly UsedContextWord[];
  overlapConfirmed: boolean;
  onConfirmOverlap: (value: boolean) => void;
  onOpenScrambleSecret?: () => void;
}) {
  if (view === null) {
    return <p className="type-body text-idpxyz-breadcrumb">{loading ? '正在预览…' : '搭出格式就能看到样例号。'}</p>;
  }
  if (view.kind === 'rejected') {
    return (
      <Note tone="warning">
        <p className="font-medium text-idpxyz-textBright">这个格式登记不上</p>
        <p className="mt-0.5">{view.words}</p>
        {/* 缺的是密钥时把生成入口递到手边：生成完规则册重读，这里的预览跟着重问。 */}
        {view.reason === 'SCRAMBLE_SECRET_NOT_CONFIGURED' && onOpenScrambleSecret ? (
          <Button type="button" size="sm" variant="outline" className="mt-1.5 h-7 type-body" onClick={onOpenScrambleSecret}>
            生成加扰密钥
          </Button>
        ) : null}
        <TechnicalDetails className="mt-1.5" rows={[{ label: '拒因码', value: view.reason }]} />
      </Note>
    );
  }
  if (view.kind === 'noZone') {
    return (
      <Note tone="info">
        这个格式可以登记，但单据编号时区未配置，算不出带日期的样例号。{view.reset.sentence ? `${view.reset.sentence}。` : ''}
      </Note>
    );
  }
  if (view.kind === 'failed') {
    return (
      <Note tone="warning">
        <p>{view.words}</p>
        <p className="mt-0.5 text-idpxyz-breadcrumb">预览不影响登记；格式合不合规，提交时登记口照样会判。</p>
        <TechnicalDetails className="mt-1.5" rows={view.technical} />
      </Note>
    );
  }
  const issuerType = row.record.dateTimeZone.source === 'ISSUER_BUSINESS_TIME_ZONE';
  const contextNote = contextNoteOf(usedContext, view.contextRoom);
  return (
    <div className={`space-y-2 ${loading ? 'opacity-60' : ''}`}>
      <div className="rounded border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2">
        <p className="type-caption text-idpxyz-breadcrumb">样例号</p>
        <p className="mt-0.5 break-all font-mono type-title font-semibold text-idpxyz-textBright">{view.sample}</p>
        <p className="mt-1 type-body leading-5 text-idpxyz-text">
          {formatInstant(view.at)} 所在周期开立的第一张{row.type.name}会拿到这个号；日期按{view.zone}算
          {issuerType ? '（实际按开立方的业务时区，这里只示形状）' : ''}。{view.reset.sentence ? `${view.reset.sentence}。` : ''}
        </p>
        {contextNote ? <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">{contextNote}</p> : null}
      </div>
      {view.overlaps.length > 0 ? (
        <Note tone="warning">
          <p className="flex items-center gap-1.5 font-medium text-idpxyz-textBright">
            <AlertTriangle className={`h-3.5 w-3.5 ${statusToneText.warning}`} aria-hidden="true" />
            可能与已用号段重叠
          </p>
          <ul className="mt-1 space-y-1">
            {view.overlaps.map((overlap) => (
              <li key={`${overlap.source}|${overlap.template}|${overlap.effectiveFrom ?? ''}`} className="flex flex-wrap items-center gap-1.5">
                <span>{overlapSourceWords(overlap)}</span>
                <TemplateParts template={overlap.template} documentType={row.code} />
              </li>
            ))}
          </ul>
          <p className="mt-1.5">
            新格式出的号可能和上面这些格式出过的号相同。开立时真撞上已用的号，系统会跳过、取下一个流水，跳过的号成为空号；成片撞上时这一次开立会失败，并提示回到这里改格式。需要号码连续的单据，换格式前请先确认。
          </p>
          <label className="mt-1.5 flex items-center gap-2">
            <input type="checkbox" checked={overlapConfirmed} onChange={(event) => onConfirmOverlap(event.target.checked)} />
            我看过重叠提示，仍要改用这个格式
          </label>
        </Note>
      ) : (
        <p className="type-body text-idpxyz-breadcrumb">没看出与这一类用过的格式重叠。</p>
      )}
    </div>
  );
}

export function NewFormatForm({
  row,
  readAt,
  onRegistered,
  onClose,
  onOpenScrambleSecret,
}: {
  row: RuleRow;
  /** 规则册这一份答复的时刻。册一重读（例如刚登了单据编号时区）预览就要重问，哪怕格式与生效时刻都没动。 */
  readAt: string;
  onRegistered: () => void;
  onClose: () => void;
  /** 打开页头那个加扰密钥对话框；没有登记册配置写授予的人不传。 */
  onOpenScrambleSecret?: () => void;
}) {
  const displayZone = currentDisplayTimeZone();
  const [template, setTemplate] = useState(row.template);
  const [startInput, setStartInput] = useState(String(row.startSequence));
  // 校验位算法只在格式里有校验位那一段时才算数；没有那一段时提交的是不带校验位。先记着上一次选的，加回那一段时不用重选。
  const [chosenAlgorithm, setChosenAlgorithm] = useState<CheckAlgorithm>(row.checkAlgorithm === 'NONE' ? 'MOD10' : row.checkAlgorithm);
  const [wallTime, setWallTime] = useState('');
  const [overlapConfirmed, setOverlapConfirmed] = useState(false);
  const [touched, setTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<RegistrationAnswerView | null>(null);
  const [preview, setPreview] = useState<{ key: string; view: PreviewView } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const requestSeq = useRef(0);

  const effectiveFrom = wallTime.trim() === '' ? null : wallTimeToRfc3339(wallTime, displayZone);
  const checkAlgorithm: CheckAlgorithm = templateUsesCheck(template) ? chosenAlgorithm : 'NONE';
  const startSequence = startSequenceFrom(startInput);
  const previewKey = `${template}|${startSequence ?? ''}|${checkAlgorithm}|${effectiveFrom ?? ''}`;

  useEffect(() => {
    if (template.trim() === '') {
      setPreview(null);
      setPreviewLoading(false);
      return;
    }
    setPreviewLoading(true);
    const seq = ++requestSeq.current;
    const timer = window.setTimeout(() => {
      void previewDocumentNumber({
        documentType: row.code,
        template,
        // 起始流水还没填对时按 1 预览：样例先示出号的形状，那一格自己的提示另说。
        startSequence: startSequence ?? MIN_START_SEQUENCE,
        checkAlgorithm,
        ...(effectiveFrom ? { at: effectiveFrom } : {}),
      }).then((result) => {
        if (seq !== requestSeq.current) return;
        setPreview({ key: previewKey, view: previewViewOf(result, startSequence ?? MIN_START_SEQUENCE) });
        setPreviewLoading(false);
      });
    }, PREVIEW_DELAY_MS);
    return () => window.clearTimeout(timer);
    // previewKey 由格式、起始流水、校验位算法与生效时刻拼成，它们变它才变。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey, row.code, readAt]);

  // 换了格式就要重新确认重叠：确认的是看过的那一份提示。
  useEffect(() => setOverlapConfirmed(false), [previewKey]);

  const view = preview?.view ?? null;
  const fresh = preview?.key === previewKey;
  const problems = {
    template: templateProblem(
      { template, startSequence: startSequence ?? MIN_START_SEQUENCE, checkAlgorithm },
      { template: row.template, startSequence: row.startSequence, checkAlgorithm: row.checkAlgorithm },
    ),
    startSequence: startSequenceProblem(startInput),
    effectiveFrom: effectiveFromProblem(wallTime, effectiveFrom),
  };
  const usedTokens = formatPartsOf(template).flatMap((part) => (part.kind === 'context' ? [part.token] : []));
  const usedContext: UsedContextWord[] = row.contextTokens
    .filter((entry) => usedTokens.some((token) => token === entry.token))
    .map((entry) => ({ word: contextTokenWord(row.code, entry.token), sample: entry.sample }));
  const rejectedNow = fresh && view?.kind === 'rejected';
  const overlapUnconfirmed = fresh && view?.kind === 'sample' && view.overlaps.length > 0 && !overlapConfirmed;

  const changeTemplate = (next: string) => {
    setTemplate(next);
    setAnswer(null);
  };

  const submit = async () => {
    setTouched(true);
    if (problems.template !== null || problems.startSequence !== null || problems.effectiveFrom !== null) return;
    if (effectiveFrom === null || startSequence === null) return;
    if (rejectedNow || overlapUnconfirmed) return;
    setPending(true);
    const result = await registerRuleVersion({ documentType: row.code, template, startSequence, checkAlgorithm, effectiveFrom });
    setPending(false);
    const next = ruleRegistrationAnswerOf(result, row.type);
    setAnswer(next);
    if (next.landed) {
      // 登上了：表单留着答复与刚登的格式，不再拿「与此刻相同」之类的本地检查去红它。
      setTouched(false);
      onRegistered();
    }
  };

  return (
    <form
      className="space-y-3 rounded-md border border-idpxyz-border bg-idpxyz-bg p-3"
      aria-label="改用新的编号格式"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h3 className="type-value font-semibold text-idpxyz-textBright">改用新的编号格式</h3>
        <p className="mt-0.5 type-body leading-5 text-idpxyz-breadcrumb">
          新格式只管生效之后开立的{row.type.name}；已开立的{row.type.numberName}不变。规则只增不改，想换回来就再登一版。
        </p>
      </div>

      <div>
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="type-caption text-idpxyz-textMuted">号由哪几段组成（从上到下即从左到右）</span>
          <span className="flex items-center gap-2 type-body">
            {template !== row.template ? (
              <button type="button" className="text-idpxyz-link hover:underline" onClick={() => changeTemplate(row.template)}>
                还原成此刻的格式
              </button>
            ) : null}
            {template !== row.defaultTemplate && row.template !== row.defaultTemplate ? (
              <button type="button" className="text-idpxyz-link hover:underline" onClick={() => changeTemplate(row.defaultTemplate)}>
                换回产品默认
              </button>
            ) : null}
          </span>
        </div>
        <FormatBuilder
          template={template}
          onChange={changeTemplate}
          documentType={row.code}
          contextTokens={row.contextTokens}
          checkAlgorithm={checkAlgorithm}
          onCheckAlgorithmChange={(next) => {
            setChosenAlgorithm(next);
            setAnswer(null);
          }}
        />
        {touched && problems.template ? <span className={`mt-1 block type-caption ${statusToneText.warning}`}>{problems.template}</span> : null}
      </div>

      <div>
        <p className="mb-1 type-caption text-idpxyz-textMuted">预览（不占号）</p>
        <PreviewPanel
          view={view}
          loading={previewLoading || !fresh}
          row={row}
          usedContext={usedContext}
          overlapConfirmed={overlapConfirmed}
          onConfirmOverlap={setOverlapConfirmed}
          onOpenScrambleSecret={onOpenScrambleSecret}
        />
      </div>

      <details className="type-body">
        <summary className="cursor-pointer select-none text-idpxyz-link">直接写格式</summary>
        <div className="mt-1.5 space-y-1.5 leading-5 text-idpxyz-text">
          <input
            className={`${fieldClass} font-mono`}
            value={template}
            spellCheck={false}
            autoComplete="off"
            aria-label="格式的写法"
            onChange={(event) => changeTemplate(event.target.value)}
            aria-invalid={touched && problems.template !== null}
          />
          <p>与上面逐段搭的是同一份格式，改哪边都行。花括号以外的字原样出现在号里；花括号里写下面这些部件：</p>
          <table className="w-full text-left">
            <thead className="text-idpxyz-breadcrumb">
              <tr>
                <th className="py-0.5 pr-2 font-normal">写法</th>
                <th className="py-0.5 pr-2 font-normal">是什么</th>
                <th className="py-0.5 pr-2 font-normal">例如</th>
              </tr>
            </thead>
            <tbody>
              {[
                ...templateTokenGuide,
                ...row.contextTokens.map((entry) => contextTokenGuideOf(row.code, entry.token, entry.sample)),
                checkTokenGuide,
              ].map((entry) => (
                <tr key={entry.token} className="align-top">
                  <td className="py-0.5 pr-2 font-mono">{entry.token}</td>
                  <td className="py-0.5 pr-2">
                    {entry.label}
                    {entry.note ? <span className="block text-idpxyz-breadcrumb">{entry.note}</span> : null}
                  </td>
                  <td className="py-0.5 pr-2 font-mono">{entry.example}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="type-body leading-5 text-idpxyz-breadcrumb">
        {resetRuleSentence}按月或按日重排的格式要带上年（按日的还要带月），否则下个周期会出与上个周期相同的号。
      </p>

      <div className="block">
        <span className="mb-0.5 block type-caption text-idpxyz-textMuted">流水从几数起</span>
        <input
          className={`${fieldClass} w-40`}
          type="number"
          inputMode="numeric"
          min={MIN_START_SEQUENCE}
          max={MAX_START_SEQUENCE}
          step={1}
          value={startInput}
          onChange={(event) => {
            setStartInput(event.target.value);
            setAnswer(null);
          }}
          aria-label="流水从几数起"
          aria-invalid={touched && problems.startSequence !== null}
        />
        {touched && problems.startSequence ? (
          <span className={`mt-0.5 block type-caption ${statusToneText.warning}`}>{problems.startSequence}</span>
        ) : null}
        <p className="mt-1 type-body leading-5 text-idpxyz-breadcrumb">
          每个周期的第一个号用这个流水，一般就是 1。从旧系统接着编时，填旧系统已用到的流水加 1；新格式生效时本期的流水还没到它就跳到它，
          已经超过就接着数、不回头。只想让接手的这一期接着数、下一期回到 1，就再登一版从下期第一天起、流水从 1 数起的。
        </p>
      </div>

      <div className="block">
        <span className="mb-0.5 block type-caption text-idpxyz-textMuted">
          从什么时候起用（按 {zoneLabel(displayZone, new Date())} 填写）
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            className={`${fieldClass} w-52`}
            type="datetime-local"
            value={wallTime}
            onChange={(event) => {
              setWallTime(event.target.value);
              setAnswer(null);
            }}
            aria-label="从什么时候起用"
            aria-invalid={touched && problems.effectiveFrom !== null}
          />
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 type-body text-idpxyz-link" onClick={() => setWallTime(wallTimeIn(new Date(), displayZone))}>
            现在
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 type-body text-idpxyz-link"
            onClick={() => setWallTime(nextMonthStartWallTime(new Date(), displayZone))}
          >
            下月 1 日零点
          </Button>
        </div>
        {touched && problems.effectiveFrom ? (
          <span className={`mt-0.5 block type-caption ${statusToneText.warning}`}>{problems.effectiveFrom}</span>
        ) : null}
      </div>

      {touched && overlapUnconfirmed ? (
        <p className={`type-body ${statusToneText.warning}`}>先看过重叠提示并勾选确认，再登记。</p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" className={primaryActionClass} disabled={pending || rejectedNow}>
          {pending ? '登记中…' : '登记新格式'}
        </Button>
        <Button type="button" size="sm" variant="ghost" className="text-idpxyz-breadcrumb" onClick={onClose}>
          收起
        </Button>
      </div>
      {answer ? (
        <Note tone={answer.tone}>
          <p>{answer.words}</p>
          <TechnicalDetails className="mt-1" rows={answer.technical} />
        </Note>
      ) : null}
    </form>
  );
}
