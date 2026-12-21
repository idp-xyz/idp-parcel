import { useState } from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle, Textarea } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { OperatorRefusalNote } from '../../components/states';
import { operatorLabel } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import {
  reviewReferenceSeries,
  seriesReviewOutcomeLabels,
  type ReferenceSeriesRecord,
  type SeriesReviewRequest,
} from './api';
import { evidenceGradeLabels, labelOf, problemNote, seriesKindLabels } from './presentation';
import { againstText, periodMomentText, readPeriods, seriesValueText, valueCaution, valueChangeText } from './series-values';

/**
 * 序列版本复核的行动作面板（ADR-0099 决定二；票 pricing-reference-series-operations/04
 * 切片 04b）。
 *
 * **为什么是逐字段表单而不是 JSON 快照口。** [ADR-0101](../../../../docs/adr/0101-operator-facing-registration-payload-shape-is-product-defined.md)
 * 决定一把「载荷形状属渠道接入契约」的适用场景收窄为**客户渠道载荷**，并明定运营操作者面
 * 的形状由产品定义、各册按「登记频次 × 操作者角色 × 载荷结构」自裁；决定八要求每册在自己
 * 的实施票里写明选了哪一形。复核是**低频、两格、治理性质**的动作，逐字段表单是这三条上的
 * 直接读数——它不像价卡那样是上千格的矩阵（那一册按决定二走模板导入）。
 *
 * **表单上没有「复核责任方」这一格，那不是漏做。** 租户的参考复核职责规则比的就是复核
 * 责任方与他在信封里持有的授予（ADR-0262 决定一），从浏览器收一个上去就是自报身份；传输层
 * `ReferenceSeriesReviewIntake` 的注释原话是「从请求内容里铸一个出来就等于把那道门拆了」。
 * 正当出处是 ADR-0100 的 `OperatorEnvelope`，由接入渠道给。今天渠道未配置，所以提交必然
 * 答 403——**页面因此要说「接入渠道未配置」而不是「尚未实现」**：机制在，墙也在，两者
 * 不是一回事。
 *
 * 复核时刻同样不在表单上：复核就是复核责任方此刻作出的确认，时刻取服务端时钟。
 *
 * **要核对的数值就摆在面板里**，连同与上一期、与对照版本的差：复核的人对着来源公告逐期看，不必再去别处找这一版登了什么。
 */

type PanelState =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'answered'; answer: ApiResult<RegistrationResponseBody> };

/** 这一版不用再复核了：记下了，或之后登记的版本已先通过。两种都要让列表重读一遍。 */
function settlesReview(answer: ApiResult<RegistrationResponseBody>): boolean {
  return answer.kind === 'outcome' && (answer.body.outcome === 'RECORDED' || answer.body.outcome === 'SUPERSEDED');
}

export function SeriesReviewPanel({
  target,
  base,
  onReviewed,
  onClose,
}: {
  target: ReferenceSeriesRecord;
  /** 对照版本：更正的是被更正的那一版，其余是它之前最近通过的那一版；第一版没有。 */
  base?: ReferenceSeriesRecord;
  /** 复核落册后回调（目录页借它重取各版本与现行数值：行上的复核状态与在用版本都跟着变）。 */
  onReviewed?: () => void;
  onClose: () => void;
}) {
  const names = useOperatorNames();
  const [decision, setDecision] = useState<SeriesReviewRequest['decision'] | null>(null);
  const [basis, setBasis] = useState('');
  const [state, setState] = useState<PanelState>({ kind: 'idle' });

  // 两件都齐才让提交：结论是封闭两格、依据是硬句（库上 CHECK 与领域构造门各守一道）。
  // 本地拦住空依据不是替服务端判断，是不把一个必然被拒的请求送上去——那个 400/拒绝会与
  // 治理答案挤在同一格里，而两者的续办动作不同。
  const ready = decision !== null && basis.trim() !== '';
  // 记下之后、或这一版已被新版替代之后收起提交键：再按一次只会得到同一句。
  const recorded = state.kind === 'answered' && settlesReview(state.answer);

  const send = () => {
    if (decision === null) return;
    setState({ kind: 'submitting' });
    void reviewReferenceSeries({
      seriesId: target.seriesId,
      seriesVersion: target.seriesVersion,
      decision,
      basis: basis.trim(),
    }).then((answer) => {
      setState({ kind: 'answered', answer });
      if (settlesReview(answer)) onReviewed?.();
    });
  };

  return (
    <Card className="m-4">
      <CardHeader>
        <CardTitle>
          复核 <span className="font-mono type-value">{target.seriesId}</span>
          <span className="type-value text-idpxyz-textMuted">
            {' '}
            {labelOf(seriesKindLabels, target.kind)} · 版本 {target.seriesVersion}
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {/* 复核责任方与授予由接入渠道给，表单不收也不送——从浏览器收一个上去就是自报身份（ADR-0262 决定一）。 */}
        <p className="type-body leading-5 text-idpxyz-textMuted">
          逐期核对下面的数值与来源 <span className="font-mono">{target.sourceIdentifier}</span> 公布的是否一致。通过后，这一版从现在起参与计价；
          退回后，登记人要更正再登一版。
          <br />
          登记人 {operatorLabel(target.registrant, names)}，{periodMomentText(target.registeredAt)} 登记，
          {labelOf(evidenceGradeLabels, target.evidenceGrade)}。贵公司如果规定登记人不能自己复核，请换一位同事来做。
        </p>
        {target.correctionBasis ? (
          <p className="type-body leading-5 text-idpxyz-text">
            更正 {target.priorVersion} 的理由：{target.correctionBasis}
          </p>
        ) : null}

        <PeriodsToCheck target={target} base={base} />

        <div className="flex items-center gap-2">
          <span className="type-body leading-4 text-idpxyz-textMuted">结论</span>
          <Button
            variant={decision === 'APPROVED' ? 'default' : 'outline'}
            onClick={() => setDecision('APPROVED')}
          >
            通过
          </Button>
          <Button
            variant={decision === 'RETURNED' ? 'default' : 'outline'}
            onClick={() => setDecision('RETURNED')}
          >
            退回
          </Button>
        </div>

        <Textarea
          value={basis}
          onChange={(event) => setBasis(event.target.value)}
          placeholder="理由（必填）：例如「已与来源公布的数值逐期核对一致」"
          rows={4}
          className="type-body leading-4"
        />

        <div className="flex items-center gap-3">
          <Button
            variant="default"
            className={primaryActionClass}
            onClick={send}
            disabled={!ready || state.kind === 'submitting' || recorded}
          >
            {state.kind === 'submitting' ? '提交中…' : '提交复核结论'}
          </Button>
          <Button variant="outline" onClick={onClose}>
            返回
          </Button>
          <ReviewAnswerNote state={state} />
        </div>
      </CardContent>
    </Card>
  );
}

/** 逐期列出要核对的数值。旧的几期多半没变，所以有对照版本时把新加的与改过的标出来，眼睛先落在那几行。 */
function PeriodsToCheck({ target, base }: { target: ReferenceSeriesRecord; base?: ReferenceSeriesRecord }) {
  const { rows, removed } = readPeriods(target.periods, base?.periods);
  const cell = 'border-b border-idpxyz-border px-2 py-1.5 align-top';
  const head = `${cell} text-left font-normal text-idpxyz-textMuted`;
  return (
    <div className="overflow-x-auto">
      <table className="w-full max-w-5xl type-body">
        <thead>
          <tr>
            <th className={head}>从</th>
            <th className={head}>到</th>
            <th className={`${head} text-right`}>数值</th>
            <th className={head}>比上一期</th>
            {base ? <th className={head}>和 {base.seriesVersion} 比</th> : null}
            <th className={head}>凭证编号</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const caution = valueCaution(target.kind, row.value, row.previousValue);
            const touched = row.against !== undefined && row.against.kind !== 'SAME';
            return (
              <tr key={row.startsAt} className={touched ? 'bg-idpxyz-hover' : undefined}>
                <td className={`${cell} whitespace-nowrap font-mono`}>{periodMomentText(row.startsAt)}</td>
                <td className={`${cell} whitespace-nowrap font-mono`}>{row.endsAt ? periodMomentText(row.endsAt) : '没有止点'}</td>
                <td className={`${cell} whitespace-nowrap text-right font-mono type-value text-idpxyz-textBright`}>
                  {seriesValueText(target.kind, row.value, target.currency)}
                </td>
                <td className={cell}>
                  {row.previousValue === undefined ? '第一期' : valueChangeText(target.kind, row.value, row.previousValue, target.currency)}
                  {caution ? <span className="block text-idpxyz-danger">{caution}</span> : null}
                </td>
                {base ? <td className={cell}>{againstText(row, target.kind, target.currency)}</td> : null}
                <td className={`${cell} break-all font-mono`}>{row.evidenceRef ?? '没填'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {base && removed.length > 0 ? (
        <p className="mt-2 type-body text-idpxyz-danger">
          {base.seriesVersion} 里有、这一版没有的：
          {removed.map((period) => `${periodMomentText(period.startsAt)} 起的 ${seriesValueText(target.kind, period.value, target.currency)}`).join('、')}
          。这几期的计费会取不到数值。
        </p>
      ) : null}
    </div>
  );
}

function ReviewAnswerNote({ state }: { state: PanelState }) {
  if (state.kind === 'idle' || state.kind === 'submitting') return null;

  const answer = state.answer;
  switch (answer.kind) {
    case 'outcome': {
      const outcome = answer.body.outcome;
      // 未收录的 outcome 原样示出原名：新增一格时宁可显示原名，也不把它归进某个既有中文说法——那会让一种新答案冒充另一种。
      return <p className="type-body leading-4 text-idpxyz-textMuted">{seriesReviewOutcomeLabels[outcome] ?? outcome}</p>;
    }
    case 'unconfigured':
      // 渠道未配置是诚实答案不是尚未实现（ADR-0055）：改请求或重试都不会变，续办在配置接入渠道。
      return (
        <p className="type-body leading-4 text-idpxyz-textMuted">
          访问通道尚未配置，这次复核没有记下；重试也不会变。请管理员先配置访问通道。
        </p>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what="复核" />;
    case 'callerProblem':
      return (
        <p className="type-body leading-4 text-idpxyz-danger">复核没有记下：{problemNote(answer.code)}</p>
      );
    case 'noAnswer':
      return (
        <p className="type-body leading-4 text-idpxyz-danger">
          这次没处理完，复核记没记上还不确定；稍后刷新列表确认，再决定要不要重提。（问题码 {answer.code}）
        </p>
      );
    case 'transport':
      return <p className="type-body leading-4 text-idpxyz-danger">连不上系统，复核没有提交（{answer.message}）；检查网络后重试。</p>;
  }
}
