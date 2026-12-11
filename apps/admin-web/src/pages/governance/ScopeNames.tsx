import { createContext, useContext, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input } from '@idpxyz/ui-primitives';
import { feedbackFor } from '../../components/action-feedback';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import { nameScope } from './registration-api';
import { scopeNamingOf, type ScopeNameRecord, type ScopeNames } from './scope-names';

// 范围名称在页上的用法：整页读一次名称表放进上下文，各处写范围的地方用 ScopeRef——名称在前、引用跟在后面小一号。
// 用上下文而不逐层传：写范围的地方散在清单、对话框、五本册与提议卡里，传下去每一层都要多一个只为转手的属性。

const ScopeNamesContext = createContext<ScopeNames>(new Map());

export function ScopeNamesProvider({ names, children }: { names: ScopeNames; children: ReactNode }) {
  return <ScopeNamesContext.Provider value={names}>{children}</ScopeNamesContext.Provider>;
}

export function useScopeNames(): ScopeNames {
  return useContext(ScopeNamesContext);
}

/** 一个范围：有名字的先写名字，引用跟在后面；没起名的只有引用。stacked 时引用另起一行（窄格里用）。 */
export function ScopeRef({ value, stacked }: { value: string; stacked?: boolean }) {
  const named = useScopeNames().get(value);
  if (named === undefined) return <span className="break-all font-mono">{value}</span>;
  return (
    <span title={named.note === '' ? undefined : named.note}>
      <span>{named.name}</span>
      <span className={`break-all font-mono type-caption text-idpxyz-textMuted ${stacked ? 'block' : 'ml-2'}`}>{value}</span>
    </span>
  );
}

/** 给一个范围起名或改名。范围引用不能在这里改——它是各本册上认这个范围的那一串。 */
export function ScopeNameDialog({ scope, current, onClose, onNamed }: { scope: string; current?: ScopeNameRecord; onClose: () => void; onNamed: () => void }) {
  const [name, setName] = useState(current?.name ?? '');
  const [note, setNote] = useState(current?.note ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async () => {
    const built = scopeNamingOf({ scope, name, note });
    if ('problem' in built) {
      setProblem(built.problem);
      return;
    }
    setProblem(null);
    setPending(true);
    const answer = await nameScope(built.payload);
    setPending(false);
    if (answer.kind === 'outcome') {
      onNamed();
      onClose();
    } else {
      setProblem(feedbackFor(answer, '保存名称').text);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent size="md">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>{current ? '修改范围名称' : '给范围起名'}</DialogTitle>
            <DialogDescription className="mt-1">名称只是方便辨认，可以随时修改；系统仍按范围编号办理，改名不影响任何已登记的内容。</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-4 type-body leading-5 text-idpxyz-text">
          <div>
            <p className="type-body text-idpxyz-textBright">范围编号</p>
            <p className="mt-1 break-all rounded-md border border-idpxyz-border bg-idpxyz-editor px-3 py-2 font-mono type-value text-idpxyz-text">{scope}</p>
          </div>
          <label className="block">
            <span className="type-body text-idpxyz-textBright">
              名称 <span className={statusToneText.danger}>*</span>
            </span>
            <Input value={name} placeholder="例如：运营决定 第一版" className="mt-1 type-value" onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="block">
            <span className="type-body text-idpxyz-textBright">说明</span>
            <Input value={note} placeholder="例如：调度与客服在管理台上作的全部决定" className="mt-1 type-value" onChange={(event) => setNote(event.target.value)} />
            <span className="mt-1 block type-caption leading-5 text-idpxyz-textMuted">可不填。一句话写明这个范围包含哪些业务，鼠标停在名称上时显示。</span>
          </label>
          {problem ? <p className={`type-body ${statusToneText.danger}`}>{problem}</p> : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="button" className={primaryActionClass} onClick={() => void submit()} disabled={pending}>
            {pending ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
