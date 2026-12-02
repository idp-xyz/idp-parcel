import { useState, type FormEvent } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { Field, NoticeCard, Section, inputClass } from './controls';
import { readFileAsBase64 } from './label-document-upload';
import { labelManifestOutcomeLabels, labelManifestProblemNote } from './label-manifest-entry';
import {
  buildLabelManifestResultPayload,
  submitLabelManifestResult,
  validateLabelManifestResult,
  type LabelManifestResultDraft,
  type LabelManifestResultProblem,
} from './label-manifest-result';

const emptyDraft: LabelManifestResultDraft = {
  manifest: '',
  accepted: true,
  channelReference: '',
  reason: '',
  observedAt: '',
  original: '',
  fileName: '',
  fileSize: 0,
};

/**
 * 录入清单结果:没有连接器的渠道,在渠道门户出了清单之后照回执录入,受理的可以把下载的清单文件一并交进来——之后在
 * 「交接清单」签能打开、打印。它不是逐格表单面板里的一口:文件得选、得读成 base64。需要持有「录入面单渠道结果」的授予。
 */
export function LabelManifestResultForm() {
  const [draft, setDraft] = useState<LabelManifestResultDraft>(emptyDraft);
  const [file, setFile] = useState<File | null>(null);
  // 换一个 key 让文件框回到没选的样子:受控不了 input[type=file] 的值。
  const [fileKey, setFileKey] = useState(0);
  const [problem, setProblem] = useState<LabelManifestResultProblem>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ title: string; meta?: string; body?: string } | null>(null);

  const update = (patch: Partial<LabelManifestResultDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found = validateLabelManifestResult(draft, new Date());
    setProblem(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setNotice(null);
    try {
      const body = draft.accepted && file ? await readFileAsBase64(file) : null;
      const answer = await submitLabelManifestResult(buildLabelManifestResultPayload(draft, body));
      if (answer.kind === 'outcome') {
        const outcome = String((answer.body as { outcome?: string }).outcome ?? '');
        const refusal = String((answer.body as { refusal?: string }).refusal ?? '');
        setNotice({ title: labelManifestOutcomeLabels[outcome] ?? outcome, meta: outcome, body: refusal || undefined });
        if (outcome === 'APPLIED') {
          setDraft(emptyDraft);
          setFile(null);
          setFileKey((current) => current + 1);
        }
      } else if (answer.kind === 'callerProblem' || answer.kind === 'noAnswer') {
        setNotice({ title: '没有记下', meta: answer.code, body: answer.kind === 'callerProblem' && answer.detail ? answer.detail : labelManifestProblemNote(answer.code) });
      } else if (answer.kind === 'transport') {
        setNotice({ title: '没有送到', body: answer.message });
      } else if (answer.kind === 'notGranted') {
        setNotice({ title: '没有记下', body: '你没有「录入面单渠道结果」的授予。' });
      } else {
        setNotice({ title: '没有记下', body: answer.kind === 'loginRequired' ? '请先登录。' : '接入渠道未配置。' });
      }
    } catch (error) {
      setNotice({ title: '读文件失败', body: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4 p-4 max-w-3xl" aria-label="录入清单结果">
      <Section title="录入清单结果">
        <p className="type-caption text-idpxyz-textMuted mb-3">
          在渠道门户出了清单之后照回执录入。受理的填渠道给的清单号,可以把下载的清单文件一并交进来;未受理的填原因。清单受理之后不会自动
          形成承运商收寄:承运方扫了清单,仍要凭清单号走收寄判断。
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="清单" required error={problem.manifest} hint="在「交接清单」签的清单列里">
            <input className={inputClass} value={draft.manifest} onChange={(event) => update({ manifest: event.target.value })} />
          </Field>
          <Field label="渠道的答复" required>
            <select
              className={inputClass}
              value={draft.accepted ? 'accepted' : 'refused'}
              onChange={(event) => {
                const accepted = event.target.value === 'accepted';
                // 改成未受理时把已选的文件放掉:未受理的清单没有清单文件,文件框也随之收起。
                if (!accepted) setFile(null);
                update(accepted ? { accepted } : { accepted, fileName: '', fileSize: 0 });
              }}
            >
              <option value="accepted">已受理</option>
              <option value="refused">未受理</option>
            </select>
          </Field>
          {draft.accepted ? (
            <Field label="渠道给的清单号" required error={problem.channelReference}>
              <input className={inputClass} value={draft.channelReference} onChange={(event) => update({ channelReference: event.target.value })} />
            </Field>
          ) : (
            <Field label="未受理原因" required error={problem.reason}>
              <input className={inputClass} value={draft.reason} onChange={(event) => update({ reason: event.target.value })} />
            </Field>
          )}
          <Field label="渠道给出结果的时间" required error={problem.observedAt} hint="不能晚于现在">
            <input type="datetime-local" className={inputClass} value={draft.observedAt} onChange={(event) => update({ observedAt: event.target.value })} />
          </Field>
          <Field label="所凭原件" required error={problem.original} hint="渠道门户上的单号或存档引用">
            <input className={inputClass} value={draft.original} onChange={(event) => update({ original: event.target.value })} />
          </Field>
          {draft.accepted ? (
            <Field label="清单文件" error={problem.fileName} hint="可以不带;至多 8 MiB,格式按文件扩展名记">
              <input
                key={fileKey}
                type="file"
                className={inputClass}
                onChange={(event) => {
                  const picked = event.target.files?.[0] ?? null;
                  setFile(picked);
                  update({ fileName: picked?.name ?? '', fileSize: picked?.size ?? 0 });
                }}
              />
            </Field>
          ) : null}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button type="submit" disabled={busy}>
            {busy ? '提交中…' : '录入'}
          </Button>
        </div>
      </Section>
      {notice ? (
        <NoticeCard title={notice.title} meta={notice.meta}>
          {notice.body ? <p className="type-body text-idpxyz-text mt-2">{notice.body}</p> : null}
        </NoticeCard>
      ) : null}
    </form>
  );
}
