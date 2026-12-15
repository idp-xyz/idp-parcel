import { useState } from 'react';
import { Button, Input } from '@idpxyz/ui-primitives';
import { registerDisplayName, type ServiceProductRecord } from './api';
import type { PredecessorName } from './service-product-succession';

/** 名称登记口的答复读成一句话。done 为真即这一版现在有名称了。 */
export function displayNameNote(outcome: string): { done: boolean; text: string } {
  switch (outcome) {
    case 'SAVED':
      return { done: true, text: '名称已登上。' };
    case 'ALREADY_REGISTERED':
      return { done: true, text: '这一版已经是这个名称。' };
    case 'CONTENT_CONFLICT':
      return { done: false, text: '这一版已经登过另一个名称，没有改。要换叫法，发新版本时填新的名称。' };
    case 'NOT_FOUND':
      return { done: false, text: '册上找不到这一版，名称没有登上。刷新后再试。' };
    default:
      return { done: false, text: `没有登上（${outcome}）。` };
  }
}

/**
 * 详情里「名称」一格。名称不写进内容摘要，是发布成功后记在这一版上的：在发布表单上一路点到发布的，表单替人登；换一位同事
 * 在「审批与发布」里发布的，表单已经不在了，这一版就没有名称——所以这里给已发布而没有名称的版本留一个补登的口。
 * 登了不能改（服务端不覆盖），要换叫法发新版本。
 */
export function ServiceProductNameCell({
  record,
  predecessor,
  onNamed,
}: {
  record: ServiceProductRecord;
  /** 同一产品上一版的名称（service-product-succession.ts）；发新版本多半不改叫法，补登时照它预填。没有为 null。 */
  predecessor: PredecessorName | null;
  /** 有登记册授予的人才给；登上之后叫它重取目录。没有就只读。 */
  onNamed: (() => void) | null;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(predecessor?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ done: boolean; text: string } | null>(null);

  if (record.displayName) return <span className="type-body text-idpxyz-text">{record.displayName}</span>;
  if (note?.done) return <span className="type-body text-idpxyz-text">{note.text}</span>;
  if (onNamed === null) return <span className="type-body text-idpxyz-textMuted">没有登记，各页只显示产品编号。</span>;

  const submit = () => {
    const trimmed = name.trim();
    if (trimmed === '' || busy) return;
    setBusy(true);
    void registerDisplayName(record.objectId, record.version, trimmed).then((answer) => {
      setBusy(false);
      if (answer.kind !== 'outcome') {
        setNote({ done: false, text: answer.kind === 'notGranted' ? '你的账号没有登记册授予，登记不了名称。' : '没有登上，请稍后重试。' });
        return;
      }
      const next = displayNameNote(answer.body.outcome);
      setNote(next);
      if (next.done) {
        setEditing(false);
        onNamed();
      }
    });
  };

  return (
    <div className="flex flex-col gap-1">
      {editing ? (
        <div className="flex items-center gap-2">
          <Input
            aria-label="产品名称"
            value={name}
            disabled={busy}
            className="type-value"
            placeholder="给人看的叫法，如 中新快递"
            onChange={(event) => setName(event.target.value)}
          />
          <Button variant="outline" size="sm" className="shrink-0 type-body" disabled={busy || name.trim() === ''} onClick={submit}>
            {busy ? '登记中…' : '登记名称'}
          </Button>
          <Button variant="ghost" size="sm" className="shrink-0 type-body" disabled={busy} onClick={() => setEditing(false)}>
            取消
          </Button>
        </div>
      ) : (
        <div>
          <button type="button" className="type-body text-idpxyz-accent hover:underline" onClick={() => setEditing(true)}>
            未登记
          </button>
          <p className="mt-0.5 type-caption text-idpxyz-textMuted">
            {predecessor
              ? `上一版 ${predecessor.version} 叫「${predecessor.name}」，名称不随新版本带过来。点「未登记」可以照用；登了不能改，要换叫法发新版本。`
              : '没有名称时各页只显示产品编号。点「未登记」补一个；登了不能改，要换叫法发新版本。'}
          </p>
        </div>
      )}
      {note && !note.done ? <span className="type-body text-idpxyz-danger">{note.text}</span> : null}
    </div>
  );
}
