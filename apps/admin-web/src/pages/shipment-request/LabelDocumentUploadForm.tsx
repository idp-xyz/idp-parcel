import { useState, type FormEvent } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { Field, NoticeCard, Section, inputClass } from './controls';
import { labelTransactionEntryProblemNote, labelTransactionOutcomeLabels } from './label-transaction-entry';
import {
  buildLabelDocumentUploadPayload,
  readFileAsBase64,
  submitLabelDocumentUpload,
  validateLabelDocumentUpload,
  type LabelDocumentUploadDraft,
  type LabelDocumentUploadProblem,
} from './label-document-upload';

const emptyDraft: LabelDocumentUploadDraft = {
  transaction: '',
  parcels: '',
  role: 'LABEL',
  observedAt: '',
  original: '',
  fileName: '',
  fileSize: 0,
};

/**
 * 上传面单文件:操作员把从渠道门户下载的件交进来,本体与载荷记录同一笔落,之后在「面单交易」签的「面单文件」一列能打开、打印。
 * 它不是 JSON 面板——文件得选、得读成 base64,照提示手填不了。需要持有「录入面单渠道结果」的授予。
 */
export function LabelDocumentUploadForm({ onDone }: { onDone?: () => void }) {
  const [draft, setDraft] = useState<LabelDocumentUploadDraft>(emptyDraft);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<LabelDocumentUploadProblem>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ title: string; meta?: string; body?: string } | null>(null);

  const update = (patch: Partial<LabelDocumentUploadDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const found = validateLabelDocumentUpload(draft, new Date());
    setProblem(found);
    if (Object.keys(found).length > 0 || !file) return;
    setBusy(true);
    setNotice(null);
    try {
      const body = await readFileAsBase64(file);
      const answer = await submitLabelDocumentUpload(buildLabelDocumentUploadPayload(draft, body));
      if (answer.kind === 'outcome') {
        const outcome = String((answer.body as { outcome?: string }).outcome ?? '');
        setNotice({ title: labelTransactionOutcomeLabels[outcome] ?? outcome, meta: outcome });
        if (outcome === 'APPLIED') {
          setDraft(emptyDraft);
          setFile(null);
          onDone?.();
        }
      } else if (answer.kind === 'callerProblem' || answer.kind === 'noAnswer') {
        setNotice({ title: '没有记下', meta: answer.code, body: answer.kind === 'callerProblem' && answer.detail ? answer.detail : labelTransactionEntryProblemNote(answer.code) });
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
    <form onSubmit={submit} className="space-y-4 p-4 max-w-3xl" aria-label="上传面单文件">
      <Section title="上传面单文件">
        <p className="type-caption text-idpxyz-textMuted mb-3">
          把从渠道门户下载的面单文件交进来。格式按文件扩展名记(PDF、PNG、ZPL……),覆盖一件记逐件、多件记一批;上传之后在「面单交易」签的「面单文件」一列打开、打印。
          交易要先标成已提交渠道。
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="面单交易" required error={problem.transaction}>
            <input className={inputClass} value={draft.transaction} onChange={(event) => update({ transaction: event.target.value })} placeholder="这笔面单交易的标识" />
          </Field>
          <Field label="名目" required error={problem.role} hint="渠道给这份件的叫法,面单填 LABEL">
            <input className={inputClass} value={draft.role} onChange={(event) => update({ role: event.target.value })} />
          </Field>
          <Field label="覆盖的包裹号" required error={problem.parcels} hint="一行一个或逗号分隔;一件记逐件,多件记一批">
            <textarea className={`${inputClass} min-h-[72px]`} value={draft.parcels} onChange={(event) => update({ parcels: event.target.value })} />
          </Field>
          <Field label="渠道交出的时间" required error={problem.observedAt} hint="不能晚于现在、不能早于标成已提交渠道的时间">
            <input type="datetime-local" className={inputClass} value={draft.observedAt} onChange={(event) => update({ observedAt: event.target.value })} />
          </Field>
          <Field label="所凭原件" required error={problem.original} hint="渠道门户的下单号或存档引用">
            <input className={inputClass} value={draft.original} onChange={(event) => update({ original: event.target.value })} />
          </Field>
          <Field label="文件" required error={problem.fileName} hint="至多 8 MiB">
            <input
              type="file"
              className={inputClass}
              onChange={(event) => {
                const picked = event.target.files?.[0] ?? null;
                setFile(picked);
                update({ fileName: picked?.name ?? '', fileSize: picked?.size ?? 0 });
              }}
            />
          </Field>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button type="submit" disabled={busy}>
            {busy ? '上传中…' : '上传'}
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
