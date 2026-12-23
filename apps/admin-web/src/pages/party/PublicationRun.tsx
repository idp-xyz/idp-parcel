import type { ReactNode } from 'react';
import { Check, CircleAlert, LoaderCircle } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { useApprovalEntry } from '../use-operator-grants';
import { approvalRuleMissingWords, readApprovalDutyRule } from './approval-duty-rule';
import { inputClass, linkClass, outline } from './party-workspace-parts';
import { pendingPublicationsHash } from './publication-draft-flow';
import { finished, stageWords, type Job } from './publication-run';
import { useLoaded } from './PublicationFormFields';

export const Footer = ({ children }: { children: ReactNode }) => <div className="sticky bottom-0 z-[1] flex items-center justify-end gap-2 border-t border-idpxyz-border bg-idpxyz-bg py-3">{children}</div>;
export const Wrong = ({ children }: { children: ReactNode }) => <span className="mt-1 block type-body text-idpxyz-danger">{children}</span>;
export const Hint = ({ children }: { children: ReactNode }) => <span className="mt-1 block type-body text-idpxyz-breadcrumb">{children}</span>;
export function Slot({ label, must, issue, as: As = 'label', children }: { label: string; must?: boolean; issue?: string; as?: 'label' | 'div'; children: ReactNode }) {
  return (
    <As className="block min-w-0">
      <span className="mb-1 block type-body text-idpxyz-text">
        {label}
        {must ? <span className="ml-0.5 text-idpxyz-danger">*</span> : null}
      </span>
      {children}
      {issue ? <Wrong>{issue}</Wrong> : null}
    </As>
  );
}
/** 旧版让位要留的凭据。 */
export const Reference = ({ value, issue, placeholder, children, onChange }: { value: string; issue?: string; placeholder: string; children: ReactNode; onChange: (value: string) => void }) => (
  <Slot label="凭什么改" must issue={issue}>
    <input className={inputClass} placeholder={placeholder} value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
    <Hint>{children}</Hint>
  </Slot>
);

/** 自己交的自己批得了没有：批得了才接着批准、发布。规则没读到时照有没有批准权来，批不了服务端会说。 */
export function useSelfApproval() {
  const duty = useLoaded(readApprovalDutyRule, { fresh: true });
  const mayApprove = useApprovalEntry('/commercial-publication-draft-approvals');
  const approval = duty?.kind === 'outcome' ? duty.body : null;
  return {
    settled: duty !== null,
    closes: mayApprove && !(approval && (!approval.registered || approval.rule?.requiresDistinctSubjects)),
    waiting: approval && !approval.registered ? approvalRuleMissingWords : `提交以后${approval?.rule?.requiresDistinctSubjects ? '要换一位同事' : '等有审批权的同事'}批准，批过了再回来发布，才算数。`,
  };
}

/** 提交以后逐份说到哪了；哪一份卡住，写明原因，从那一步接着办。 */
export function RunList<Item>({
  jobs,
  busy,
  toPublish,
  render,
  onRun,
  onBack,
  onClose,
}: {
  jobs: readonly Job<Item>[];
  busy: boolean;
  toPublish: boolean;
  render: (job: Job<Item>, state: ReactNode) => ReactNode;
  onRun: () => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const now = Date.now();
  const unsent = jobs.filter((j) => j.stage === 'ready').length;
  // 卡在别处才办得了的（等别人批、审批稿被改过），再点一次也没用。
  const again = jobs.filter((j) => !j.elsewhere && !finished(j, toPublish, now)).length;
  const away = jobs.filter((j) => j.elsewhere);
  return (
    <div className="space-y-4">
      <ul className="rounded-lg border border-idpxyz-border" aria-label="办到哪了">
        {jobs.map((job) =>
          render(
            job,
            <span role="status" className={'mt-0.5 flex items-start gap-1.5 type-body ' + (job.issue ? 'text-idpxyz-danger' : 'text-idpxyz-text')}>
              {job.busy ? (
                <LoaderCircle aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-idpxyz-breadcrumb" />
              ) : job.issue ? (
                <CircleAlert aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : job.stage !== 'ready' ? (
                <Check aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--ds-status-success-fg)]" />
              ) : null}
              <span className="min-w-0">
                {job.issue && job.stage !== 'ready' ? stageWords({ ...job, busy: false }, now) + '。' : ''}
                {job.issue || stageWords(job, now)}
              </span>
            </span>,
          ),
        )}
      </ul>
      {away.length && !busy ? (
        <a className={linkClass} href={pendingPublicationsHash(away.length === 1 ? away[0].objectId : '')}>
          去「待批准发布」接着办
        </a>
      ) : null}
      <Footer>
        {unsent && !busy ? (
          <Button type="button" variant="outline" className={outline + ' mr-auto'} onClick={onBack}>
            回去改
          </Button>
        ) : null}
        <Button type="button" variant="outline" className={outline} onClick={onClose}>
          {busy ? '停下' : again ? '先这样' : '好了'}
        </Button>
        {again || busy ? (
          <Button type="button" variant="default" className={primaryActionClass + ' type-body'} disabled={busy} onClick={onRun}>
            {busy ? '正在办…' : `再试${again > 1 ? `这 ${again} 项` : '一次'}`}
          </Button>
        ) : null}
      </Footer>
    </div>
  );
}
