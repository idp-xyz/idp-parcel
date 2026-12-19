import { useBoundTenant } from '../use-operator-binding';
import { useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner } from '../../components/status-tone';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { formatInstant } from '../moment';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { generateScrambleSecret, type DocumentNumberingReadBody } from './api';
import {
  registrantWords,
  scrambleSecretGenerationAnswerOf,
  scrambleSecretPurposeSentence,
  scrambleSecretRules,
  scrambleSecretStateOf,
  type RegistrationAnswerView,
} from './rows';

// 加扰密钥（用户 2026-12-03 定：由本公司在这一页上生成，不再由部署方在实例配置里给）。对话框说三件事：它管什么、此刻有没有、
// 谁在什么时刻生成的；没有时给一个「生成」按钮。密钥由服务端随机出、只存在库里，这里没有输入框，也没有任何地方显示它。
// 生成按钮按登记册配置写授予收起（ADR-0315）；摆不摆只是呈现，生成口照旧在服务端判授予。

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="type-value font-semibold text-idpxyz-textBright">{title}</h3>
      <div className="mt-1.5">{children}</div>
    </section>
  );
}

export function ScrambleSecretDialog({
  open,
  onOpenChange,
  body,
  mayWrite,
  onGenerated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  body: DocumentNumberingReadBody;
  mayWrite: boolean;
  onGenerated: () => void;
}) {
  const state = scrambleSecretStateOf(body);
  const names = useOperatorNames();
  const company = useBoundTenant();
  const [confirming, confirm] = useState(false);
  const [checked, check] = useState(false);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<RegistrationAnswerView | null>(null);

  const generate = async () => {
    setPending(true);
    const next = scrambleSecretGenerationAnswerOf(await generateScrambleSecret());
    setPending(false);
    setAnswer(next);
    confirm(false);
    check(false);
    if (next.landed) onGenerated();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!pending) onOpenChange(open);
      }}
    >
      <DialogContent size="lg" className="max-h-[85vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>高级设置 · 加扰密钥</DialogTitle>
            <DialogDescription className="mt-1">{scrambleSecretPurposeSentence}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" disabled={pending} onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="space-y-4 type-body leading-5 text-idpxyz-text">
          <Section title="此刻">
            {!state.known ? (
              <p className="text-idpxyz-breadcrumb">这一版服务端还答不出加扰密钥的状态；升级之后再来看。</p>
            ) : state.configured ? (
              <p className="flex flex-wrap items-center gap-2">
                <StatusPill label="已生成" tone="good" />
                {state.registeredBy ? (
                  <span className="text-idpxyz-breadcrumb">
                    <span title={state.registeredBy}>{registrantWords(state.registeredBy, names)}</span>
                    {state.registeredAt ? ` 生成于 ${formatInstant(state.registeredAt)}` : ' 生成'}
                  </span>
                ) : null}
              </p>
            ) : (
              <p className="flex flex-wrap items-center gap-2">
                <StatusPill label="未生成" tone="muted" />
                <span className="text-idpxyz-breadcrumb">不用加扰流水就不需要它；各类单据的默认格式都不用。</span>
              </p>
            )}
          </Section>
          <Section title="要知道的">
            <ul className="list-disc space-y-1 pl-5">
              {scrambleSecretRules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </Section>
          {state.known && !state.configured ? (
            mayWrite ? (
              confirming ? (
                <section className="space-y-3 rounded border border-idpxyz-border p-3">
                  <h3 className="font-semibold">确认生成加扰密钥</h3>
                  <p>
                    公司　<strong>{company}</strong>
                  </p>
                  <p>每家公司只能生成一次。生成后不能更换或删除，现有规则不会自动切换为加扰流水。</p>
                  <label className="block">
                    <input type="checkbox" checked={checked} onChange={(e) => check(e.target.checked)} /> 我已核对公司，了解此操作不可撤销
                  </label>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => {
                        confirm(false);
                        check(false);
                      }}
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      className={primaryActionClass}
                      disabled={pending || !checked || !company}
                      onClick={() => void generate()}
                    >
                      {pending ? '生成中…' : '确认生成'}
                    </Button>
                  </div>
                </section>
              ) : (
                <Button size="sm" variant="outline" disabled={!company || pending || !!answer?.landed} onClick={() => confirm(true)}>
                  生成加扰密钥
                </Button>
              )
            ) : (
              <p className="text-idpxyz-breadcrumb">生成加扰密钥要登记册配置写授予，需要时请联系管理员。</p>
            )
          ) : null}
          {answer ? (
            <div role="status" className={`rounded border px-3 py-2 type-body leading-5 ${statusToneBanner[answer.tone]}`}>
              <p>{answer.words}</p>
              <TechnicalDetails className="mt-1" rows={answer.technical} />
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
