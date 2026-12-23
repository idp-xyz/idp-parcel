// 「补名称和形态」：发布的时候没一并登上的（旧的服务端、换人录的稿），登上才能卖。两样各登各的，头一样登上了、后一样没成，再试只补后一样。
import { useState, type FormEvent } from 'react';
import { PencilLine } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import type { ChannelCover } from './channel-cover';
import { outline, Sheet } from './party-workspace-parts';
import { formStep, nameStep } from './product-form';
import { FormCards, NameSlot } from './ProductForm';
import { Footer } from './PublicationRun';
import { predecessorFormOf } from './service-product-succession';
import { registrationGroup } from './unsaved-guard';
import { useSheetForm } from './WorkspaceFrame';

export function ProductFixForm({
  cover,
  productKey,
  onDirty,
  onClose,
  onDone,
}: {
  cover: ChannelCover;
  productKey: string;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (productKey: string, said: string, next: string) => void;
}) {
  const [line] = useState(() => cover.byProduct.get(productKey));
  const record = line?.record;
  const [opened] = useState(() => {
    const before = record && predecessorFormOf(record, cover.products.flatMap((p) => p.record ?? []));
    return { name: line && line.name !== line.objectId ? line.name : '', form: before?.form ?? '', from: before ? before.version : '' };
  });
  const [draft, setDraft] = useState({ name: opened.name, form: opened.form });
  const [need, setNeed] = useState({ name: !line?.named, form: !line?.form });
  const [tried, setTried] = useState(false);
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const unsaved = busy || (need.name && draft.name !== opened.name) || (need.form && draft.form !== opened.form);
  const { form, live, point, finish } = useSheetForm(registrationGroup('service-product-form'), { unsaved, running: busy, onDirty });

  const title = need.name && need.form ? '补名称和形态' : need.name ? '补名称' : '登服务形态';
  if (!line || !record || (line.named && line.form))
    return (
      <Sheet icon={PencilLine} title={title} intro="" onClose={onClose}>
        <p className="type-body text-idpxyz-text">这一版的名称和服务形态都登上了，不用再补。</p>
      </Sheet>
    );
  const blank = { name: need.name && !draft.name.trim(), form: need.form && !draft.form };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    setIssue('');
    if (blank.name || blank.form) return point();
    setBusy(true);
    const at = { objectId: line.objectId, version: line.version, startedAt: '' };
    const steps = [...(need.name ? [['name', nameStep(draft.name)] as const] : []), ...(need.form ? [['form', formStep(draft.form, line.scope)] as const] : [])];
    for (const [key, step] of steps) {
      const stopped = await step.run(at);
      if (!live.current) return;
      if (stopped) {
        setBusy(false);
        return setIssue(stopped);
      }
      setNeed((before) => ({ ...before, [key]: false }));
    }
    setBusy(false);
    finish();
    const name = draft.name.trim() || line.name;
    const channels = (line.form || draft.form) === 'LABEL_CHANNEL_SERVICE' && !line.links.length;
    onDone(productKey, `${name} ${line.version} 补好了`, channels ? '接着给它设能走的渠道，才出得了面单' : '下单就能选它了');
  };
  return (
    <Sheet icon={PencilLine} title={title} intro={[line.name === line.objectId ? '' : line.name, `${line.objectId} ${line.version}`].filter(Boolean).join(' · ')} onClose={onClose}>
      <form ref={form} className="space-y-4" noValidate onSubmit={(e) => void save(e)}>
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          {need.name ? <NameSlot value={draft.name} issue={tried && blank.name ? '写一个给人看的名称' : undefined} onChange={(name) => setDraft({ ...draft, name })} /> : null}
          {need.form ? <FormCards value={draft.form} issue={tried && blank.form ? '选一种' : undefined} onChange={(value) => setDraft({ ...draft, form: value })} /> : null}
        </fieldset>
        <p className="type-body text-idpxyz-breadcrumb">
          {need.form && opened.from && draft.form === opened.form ? `形态照 ${opened.from} 选好了，核对以后登。` : ''}
          登了不能改，要换就再出一版。
        </p>
        <Footer>
          {issue ? (
            <span role="alert" className="min-w-0 flex-1 type-body text-idpxyz-danger">
              {issue}
            </span>
          ) : null}
          <Button type="button" variant="outline" className={outline} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="default" className={primaryActionClass + ' type-body'} disabled={busy}>
            {busy ? '正在登…' : issue ? '再试一次' : '登上'}
          </Button>
        </Footer>
      </form>
    </Sheet>
  );
}
