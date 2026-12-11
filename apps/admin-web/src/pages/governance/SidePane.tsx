import type { ReactNode } from 'react';
import { BookOpen, ClipboardCheck, Flag, Layers, Users, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { statusToneSurface } from '../../components/status-tone';
import type { StageReviewRecord } from './api';
import { Instant } from './record-parts';
import { VerdictPill, verdictRemark } from './register-records';
import { useScopeNames } from './ScopeNames';
import { stageLabel } from './stage-review-view';

// 右侧一栏：不管左边翻到哪一册都在的那几样——等人确认的提议、最近的阶段决定，以及谁能办什么、页上几个词各指什么。
// 一块一张卡，卡头一条灰底带图标的标题，与公司主体详情栏里的区块同一个样子。

function SideCard({ icon: Icon, title, action, children }: { icon: LucideIcon; title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="shrink-0 overflow-hidden rounded-lg border border-idpxyz-border bg-idpxyz-sidebar">
      <div className="flex min-h-[40px] items-center gap-2 border-b border-idpxyz-border bg-idpxyz-editor px-3.5 py-1.5">
        <Icon className="h-4 w-4 shrink-0 text-idpxyz-textMuted" aria-hidden />
        <h3 className="min-w-0 flex-1 type-body font-bold text-idpxyz-textBright">{title}</h3>
        {action}
      </div>
      <div className="px-3.5 py-3">{children}</div>
    </section>
  );
}

/** 最近几次阶段决定排成一条时间线，新的在上。阶段写的是评审时所处的阶段：Go 之后走到了哪一阶段册上不另记，这里不替它推。 */
function DecisionTimeline({ reviews }: { reviews: readonly StageReviewRecord[] }) {
  if (reviews.length === 0) {
    return (
      <div>
        <p className="type-body text-idpxyz-text">尚未作出阶段评审决定。</p>
        <p className="mt-1 type-caption leading-5 text-idpxyz-textMuted">每次阶段评审对一个试点范围（连同当时的配置与规则）作出 Go 或 No-Go 的决定，决定登记后列在这里。</p>
      </div>
    );
  }
  return (
    <ol>
      {reviews.map((review, index) => (
        <li key={`${review.objective}:${review.candidateSetId}`} className="relative pb-4 pl-6 last:pb-0">
          {index < reviews.length - 1 ? <span className="absolute bottom-0 left-[5px] top-4 w-px bg-idpxyz-border" aria-hidden /> : null}
          <span className={`absolute left-0 top-[5px] h-[11px] w-[11px] rounded-full ${review.verdict === 'GO' ? statusToneSurface.success : statusToneSurface.danger}`} aria-hidden />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <VerdictPill verdict={review.verdict} />
            <span className="type-body font-bold text-idpxyz-textBright">{verdictRemark(review)}</span>
            <span className="ml-auto type-caption text-idpxyz-textMuted">
              <Instant value={review.decidedAt} />
            </span>
          </div>
          <p className="mt-1 type-body text-idpxyz-text">{stageLabel(review.stage)}阶段评审</p>
          <p className="mt-0.5 break-words type-caption text-idpxyz-textMuted" title="评审目标">
            {review.objective}
          </p>
        </li>
      ))}
    </ol>
  );
}

/**
 * 页上出现过的各个范围：名称、编号与一句说明。范围在各本册上只是一串编号，这里是给它起名、改名的地方——持放行写入授予的人
 * 才有那枚钮（onName 不给就不摆）。
 */
function ScopeList({ scopes, onName }: { scopes: readonly string[]; onName?: (scope: string) => void }) {
  const names = useScopeNames();
  if (scopes.length === 0) {
    return <p className="type-caption leading-5 text-idpxyz-textMuted">还没有范围。第一次放行写入时会建立第一个范围。</p>;
  }
  return (
    <ul className="space-y-2.5">
      {scopes.map((scope) => {
        const named = names.get(scope);
        return (
          <li key={scope} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className={`type-body ${named ? 'text-idpxyz-textBright' : 'text-idpxyz-textMuted'}`}>{named ? named.name : '未起名'}</p>
              <p className="break-all font-mono type-caption text-idpxyz-textMuted">{scope}</p>
              {named && named.note !== '' ? <p className="mt-0.5 type-caption leading-5 text-idpxyz-textMuted">{named.note}</p> : null}
            </div>
            {onName ? (
              <Button type="button" size="sm" variant="ghost" className="shrink-0" onClick={() => onName(scope)}>
                {named ? '改名' : '起名'}
              </Button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

const rules: { rule: string; items: string }[] = [
  { rule: '一人即可完成', items: '登记暂停、放行写入。登记后立即生效。' },
  { rule: '需另一人确认', items: '阶段评审、恢复、接管、改归范围。由一人提议，另一位操作者确认后才登记；提议人不能确认自己的提议。' },
];

const terms: { term: string; meaning: string }[] = [
  { term: '放行', meaning: '系统接受本公司提交的这一项生产写入。未放行的写入提交时会被拒绝。' },
  { term: '准入对照', meaning: '登记某一项写入归入哪个对象范围。' },
  { term: '生产权威区间', meaning: '登记某个对象范围上，一段时间内由谁在生产上写入。对照与区间都在，写入才放行。' },
  { term: '对象范围', meaning: '一组一起放行、一起评审的业务。每个范围有一个编号（系统按它办理，定了不能改）和一个名称（给人看，可以改）。' },
  { term: '范围版本', meaning: '同一个范围的某一版。范围里的业务有增减时另立一版，阶段评审、暂停都针对其中一版。' },
  { term: '保留的偏差', meaning: '随 Go 一并接受、限期关闭的非关键问题。' },
];

function Glossary({ items }: { items: readonly { term: string; meaning: string }[] }) {
  return (
    <dl className="space-y-2.5">
      {items.map((each) => (
        <div key={each.term}>
          <dt className="type-caption font-bold text-idpxyz-text">{each.term}</dt>
          <dd className="mt-0.5 type-caption leading-5 text-idpxyz-textMuted">{each.meaning}</dd>
        </div>
      ))}
    </dl>
  );
}

export function SidePane({
  proposals,
  pendingProposals,
  latestReviews,
  reviewCount,
  onSeeAllReviews,
  scopes,
  onNameScope,
}: {
  proposals: ReactNode;
  pendingProposals: number | null;
  latestReviews: readonly StageReviewRecord[];
  reviewCount: number | null;
  onSeeAllReviews: () => void;
  scopes: readonly string[];
  /** 当前操作者能起名时给出；不给就只列不改。 */
  onNameScope?: (scope: string) => void;
}) {
  return (
    <>
      <SideCard
        icon={ClipboardCheck}
        title={
          <>
            待确认的提议
            {pendingProposals ? <span className="ml-1.5 font-normal tabular-nums text-idpxyz-textMuted">{pendingProposals} 条</span> : null}
          </>
        }
      >
        {proposals}
      </SideCard>
      <SideCard
        icon={Flag}
        title="最近的阶段决定"
        action={
          reviewCount !== null && reviewCount > 0 ? (
            <Button type="button" size="sm" variant="ghost" onClick={onSeeAllReviews}>
              全部 {reviewCount} 条
            </Button>
          ) : null
        }
      >
        <DecisionTimeline reviews={latestReviews.slice(0, 3)} />
      </SideCard>
      <SideCard icon={Layers} title="试点范围">
        <ScopeList scopes={scopes} onName={onNameScope} />
      </SideCard>
      <SideCard icon={Users} title="办理规则">
        <Glossary items={rules.map((each) => ({ term: each.rule, meaning: each.items }))} />
        <p className="mt-2.5 border-t border-idpxyz-border pt-2.5 type-caption leading-5 text-idpxyz-textMuted">以上登记也可以由管理员用命令行工具办理，两种方式登记的是同一本册。</p>
      </SideCard>
      <SideCard icon={BookOpen} title="名词说明">
        <Glossary items={terms} />
      </SideCard>
    </>
  );
}
