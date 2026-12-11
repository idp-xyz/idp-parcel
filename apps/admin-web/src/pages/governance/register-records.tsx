import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@idpxyz/ui-primitives';
import { PrincipalRef } from '../../components/PrincipalRef';
import { StatusPill } from '../../components/StatusPill';
import { labelFor } from '../../vocabulary/status';
import type { AuthorityIntervalRecord, ResumptionRecord, StageReviewRecord, SuspensionRecord, TakeoverRecord } from './api';
import { Instant, RecordFields, RecordItem, RecordList } from './record-parts';
import { ScopeRef } from './ScopeNames';
import { dispositionLabel, stageLabel, verdictLabel } from './stage-review-view';

// 五本册各自一条登记怎么摆。标题行说「这是什么、现在算不算数」，下面两列是登记的各格；引用与编号等宽、原样，不替它改写。

/** 能力与事实种类是封闭码时经词典译成一线的词；带「/」的是租户自定义引用，不是码，原样显示。 */
function kindLabel(code: string): string {
  return code.includes('/') ? code : labelFor(code);
}

/** 一段区间此刻算不算数：起点没到是「未生效」，终点已过是「已结束」，其余「现行」。 */
function IntervalPill({ fromAt, toAt }: { fromAt: string; toAt?: string }) {
  const now = Date.now();
  if (new Date(fromAt).getTime() > now) return <StatusPill label="未生效" tone="info" />;
  if (toAt !== undefined && new Date(toAt).getTime() <= now) return <StatusPill label="已结束" tone="muted" />;
  return <StatusPill label="现行" tone="good" />;
}

function Period({ fromAt, toAt }: { fromAt: string; toAt?: string }) {
  return (
    <>
      <Instant value={fromAt} /> 起{toAt ? <>，至 <Instant value={toAt} /></> : '，持续有效'}
    </>
  );
}

/** 结论后面那半句：No-Go 说怎么处理，Go 说保留了几件偏差。 */
export function verdictRemark(review: StageReviewRecord): string {
  if (review.disposition) return dispositionLabel(review.disposition);
  return review.deviations.length === 0 ? '无保留偏差' : `保留 ${review.deviations.length} 件偏差`;
}

export function VerdictPill({ verdict }: { verdict: string }) {
  return <StatusPill label={verdictLabel(verdict)} tone={verdict === 'GO' ? 'good' : 'bad'} />;
}

export function StageReviewRecords({ reviews }: { reviews: readonly StageReviewRecord[] }) {
  return (
    <RecordList>
      {reviews.map((review) => (
        <RecordItem
          key={`${review.objective}:${review.candidateSetId}`}
          heading={
            <>
              <VerdictPill verdict={review.verdict} />
              <span className="type-body font-bold text-idpxyz-textBright">{verdictRemark(review)}</span>
              <span className="type-body text-idpxyz-text">{stageLabel(review.stage)}阶段评审</span>
            </>
          }
          aside={
            <>
              决定于 <Instant value={review.decidedAt} />
            </>
          }
        >
          <RecordFields
            fields={[
              // 这几格是人写的话，照正文排；只有范围版本与评审对象编号是要逐字对的串，才用等宽。
              { label: '评审目标', value: review.objective, wide: true },
              { label: '决定人', value: <PrincipalRef value={review.decidedBy} /> },
              { label: '生效时间', value: <Instant value={review.effectiveAt} /> },
              { label: '评审依据的材料', value: review.evidencePack, wide: true },
              { label: '范围版本', value: <ScopeRef value={review.scope} /> },
              { label: '评审对象编号', value: review.candidateSetId, mono: true },
              { label: '评审时的配置', value: review.parameters },
              { label: '规则与合同', value: review.rules },
            ]}
          />
          {review.deviations.length > 0 ? (
            <div className="mt-4">
              <p className="type-caption font-bold text-idpxyz-textBright">保留的偏差</p>
              {review.deviations.map((deviation) => (
                <div key={`${deviation.scope}:${deviation.acceptanceRef}`} className="mt-2 rounded-md bg-idpxyz-editor px-3 py-3">
                  <RecordFields
                    fields={[
                      { label: '哪里没达标', value: deviation.scope },
                      { label: '上线期间怎么防', value: deviation.control },
                      { label: '责任人', value: deviation.owner },
                      { label: '最晚何时解决', value: <Instant value={deviation.closeBy} /> },
                      { label: '仍可能出的问题', value: deviation.residualRisk },
                      { label: '批准依据', value: deviation.acceptanceRef },
                    ]}
                  />
                </div>
              ))}
            </div>
          ) : null}
        </RecordItem>
      ))}
    </RecordList>
  );
}

export function AuthorityIntervalTable({ intervals }: { intervals: readonly AuthorityIntervalRecord[] }) {
  return (
    <div className="-mx-4 -mt-2 overflow-x-auto">
      {/* 末尾一列空格吃掉余下的宽度：页占满屏幕，不留它的话五列会被均摊到整屏，登记时间跑到最右边去。 */}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">写入项</TableHead>
            <TableHead>对象范围与写入方</TableHead>
            <TableHead>状态</TableHead>
            <TableHead>生效期间</TableHead>
            <TableHead>登记时间</TableHead>
            <TableHead className="w-full" aria-hidden />
          </TableRow>
        </TableHeader>
        <TableBody>
          {intervals.map((row) => (
            <TableRow key={`${row.objectScope}:${row.capability}:${row.factKind}:${row.fromAt}`}>
              <TableCell className="whitespace-nowrap pl-4">
                <span className="block type-body text-idpxyz-textBright">{kindLabel(row.factKind)}</span>
                <span className="block type-caption text-idpxyz-textMuted">{kindLabel(row.capability)}</span>
              </TableCell>
              <TableCell>
                <span className="block min-w-[300px] max-w-[440px] type-body text-idpxyz-text">
                  <ScopeRef value={row.objectScope} stacked />
                </span>
                <span className="block max-w-[360px] truncate type-caption text-idpxyz-textMuted" title={row.authority}>
                  由 <span className="font-mono">{row.authority}</span> 写入
                </span>
              </TableCell>
              <TableCell>
                <IntervalPill fromAt={row.fromAt} toAt={row.toAt} />
              </TableCell>
              <TableCell className="whitespace-nowrap">
                <span className="block type-body text-idpxyz-text">
                  <Instant value={row.fromAt} /> 起
                </span>
                <span className="block type-caption text-idpxyz-textMuted">{row.toAt ? <>至 <Instant value={row.toAt} /></> : '持续有效'}</span>
              </TableCell>
              <TableCell className="type-body text-idpxyz-text">
                <Instant value={row.insertedAt} />
              </TableCell>
              <TableCell aria-hidden />
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/**
 * 暂停册。一条暂停此刻算不算数要对着「未恢复的暂停」看：在那一份里且生效时间已到的是生效中，没到的是待生效；不在那一份里、
 * 而那一份又是完整的，才说已恢复——那一份只读到第一页时不下这个结论，不标。
 */
export function SuspensionRecords({
  suspensions,
  unresumedIds,
  unresumedComplete,
}: {
  suspensions: readonly SuspensionRecord[];
  unresumedIds: ReadonlySet<string>;
  unresumedComplete: boolean;
}) {
  const now = Date.now();
  return (
    <RecordList>
      {suspensions.map((row) => (
        <RecordItem
          key={row.suspensionId}
          heading={
            <>
              {unresumedIds.has(row.suspensionId) ? (
                new Date(row.effectiveAt).getTime() <= now ? (
                  <StatusPill label="生效中" tone="bad" />
                ) : (
                  <StatusPill label="待生效" tone="info" />
                )
              ) : unresumedComplete ? (
                <StatusPill label="已恢复" tone="muted" />
              ) : null}
              <span className="break-all font-mono type-body font-bold text-idpxyz-textBright">{row.suspensionId}</span>
            </>
          }
          aside={
            <>
              生效于 <Instant value={row.effectiveAt} />
            </>
          }
        >
          <RecordFields
            fields={[
              { label: '范围版本', value: <ScopeRef value={row.scope} /> },
              { label: '执行人', value: <PrincipalRef value={row.executedBy} /> },
              { label: '触发来源', value: row.triggerSource },
              { label: '发生时间', value: <Instant value={row.occurredAt} /> },
              { label: '依据', value: row.basis },
              { label: '证据', value: row.evidence },
              { label: '在途货物', value: row.inTransitNote, wide: true },
            ]}
          />
        </RecordItem>
      ))}
    </RecordList>
  );
}

export function ResumptionRecords({ resumptions }: { resumptions: readonly ResumptionRecord[] }) {
  return (
    <RecordList>
      {resumptions.map((row) => (
        <RecordItem
          key={`${row.suspensionId}:${row.decidedAt}`}
          heading={
            <>
              <span className="type-body text-idpxyz-text">恢复暂停</span>
              <span className="break-all font-mono type-body font-bold text-idpxyz-textBright">{row.suspensionId}</span>
            </>
          }
          aside={
            <>
              生效于 <Instant value={row.effectiveAt} />
            </>
          }
        >
          <RecordFields
            fields={[
              { label: '决定人', value: <PrincipalRef value={row.decidedBy} /> },
              { label: '决定时间', value: <Instant value={row.decidedAt} /> },
              { label: '放行证据', value: row.releaseEvidence },
              { label: '一致性核对', value: row.consistencyCheck },
              { label: '盘点时间', value: <Instant value={row.inventoryTakenAt} /> },
            ]}
          />
        </RecordItem>
      ))}
    </RecordList>
  );
}

export function TakeoverRecords({ takeovers }: { takeovers: readonly TakeoverRecord[] }) {
  return (
    <RecordList>
      {takeovers.map((row) => (
        <RecordItem
          key={`${row.objectScope}:${row.capability}:${row.factKind}:${row.authority}:${row.fromAt}`}
          heading={
            <>
              <IntervalPill fromAt={row.fromAt} toAt={row.toAt} />
              <span className="type-body font-bold text-idpxyz-textBright">{kindLabel(row.factKind)}</span>
              <span className="type-body text-idpxyz-text">{kindLabel(row.capability)}</span>
            </>
          }
          aside={
            <>
              生效于 <Instant value={row.effectiveAt} />
            </>
          }
        >
          <RecordFields
            fields={[
              { label: '对象范围', value: <ScopeRef value={row.objectScope} /> },
              { label: '接手的写入方', value: row.authority, mono: true },
              { label: '生效期间', value: <Period fromAt={row.fromAt} toAt={row.toAt} /> },
              { label: '盘点时间', value: <Instant value={row.inventoryTakenAt} /> },
              { label: '停写证据', value: row.stopEvidence, wide: true },
              { label: '已接受事实', value: row.acceptedFacts, wide: true },
              { label: '外部未决', value: row.pendingExternals, wide: true },
              { label: '实际控制', value: row.actualControl, wide: true },
              { label: '责任', value: row.responsibilities, wide: true },
              { label: '下一步', value: row.nextAction, wide: true },
            ]}
          />
        </RecordItem>
      ))}
    </RecordList>
  );
}
