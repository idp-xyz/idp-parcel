import { useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@idpxyz/ui-primitives';
import { GuidedFields } from '../../components/guided-form/GuidedFields';
import {
  buildGuidedPayload,
  guidedValuesAfterChange,
  initialGuidedValues,
  type GuidedFormDefinition,
  type GuidedFormValues,
} from '../../components/guided-form/guided-forms';
import { primaryActionClass } from '../../components/primary-action';
import { statusToneText } from '../../components/status-tone';
import type { ApiResult } from '../catalogue-api';
import type { AnswerView, FormSection } from './registration-forms';
import { AnswerBanner } from './AnswerBanner';

// 暂停与三种提议共用的表单对话框：逐格填、本地先核必填与写法，交上去的报文与受控命令行吃的输入同形。登记册不肯收的（冲突、
// 输入被拒、引用悬空）答复里逐条摆出，人照着改了再交；aside 摆在表单旁边，只供参考。

export function RegistrationFormDialog<Body>({
  title,
  description,
  definition,
  sections,
  prefill,
  verb,
  submit,
  describe,
  aside,
  onClose,
  onAnswered,
}: {
  title: string;
  description: string;
  definition: GuidedFormDefinition;
  /** 各格怎么分组摆；没归进任何一组的格排在最后。 */
  sections: readonly FormSection[];
  prefill?: GuidedFormValues;
  verb: string;
  submit: (payload: Record<string, unknown>) => Promise<ApiResult<Body>>;
  describe: (result: ApiResult<Body>) => AnswerView;
  aside?: ReactNode;
  onClose: () => void;
  onAnswered: () => void;
}) {
  const [values, setValues] = useState<GuidedFormValues>(() => initialGuidedValues(definition.fields, prefill));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [answer, setAnswer] = useState<AnswerView | null>(null);

  const send = async () => {
    const built = buildGuidedPayload(definition, values);
    if (!built.ok) {
      setErrors(built.errors);
      setFormError(built.formError ?? '有内容未填写或格式不对，请查看各栏下方的提示。');
      return;
    }
    setErrors({});
    setFormError(null);
    setPending(true);
    const result = await submit(built.payload);
    setPending(false);
    setAnswer(describe(result));
    if (result.kind === 'outcome') onAnswered();
  };

  const grouped = new Set(sections.flatMap((section) => section.paths));
  const rest = definition.fields.filter((field) => !grouped.has(field.path));
  const groups = [
    ...sections.map((section) => ({ title: section.title, hint: section.hint, fields: definition.fields.filter((field) => section.paths.includes(field.path)) })),
    ...(rest.length > 0 ? [{ title: '其他', hint: undefined, fields: rest }] : []),
  ].filter((group) => group.fields.length > 0);

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      {/* 表单长过一屏时只滚中间那一段：办理按钮钉在底下，不跟着滚出视口。 */}
      <DialogContent size="xl" className="flex max-h-[90vh] flex-col overflow-hidden">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription className="mt-1">{description}</DialogDescription>
          </div>
          <Button type="button" variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </DialogHeader>
        <DialogBody className="min-h-0 flex-1 space-y-6 overflow-y-auto type-body leading-5 text-idpxyz-text">
          {aside}
          {groups.map((group) => (
            <section key={group.title} className="space-y-3">
              <div className="border-b border-idpxyz-border pb-1.5">
                <h3 className="type-body font-bold text-idpxyz-textBright">{group.title}</h3>
                {group.hint ? <p className="mt-0.5 type-caption leading-5 text-idpxyz-textMuted">{group.hint}</p> : null}
              </div>
              <GuidedFields fields={group.fields} values={values} errors={errors} onChange={(path, next) => setValues((previous) => guidedValuesAfterChange(definition.fields, previous, path, next))} />
            </section>
          ))}
          {formError ? <p className={`type-body ${statusToneText.danger}`}>{formError}</p> : null}
          {answer ? <AnswerBanner view={answer} /> : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            关闭
          </Button>
          <Button type="button" className={primaryActionClass} onClick={() => void send()} disabled={pending}>
            {pending ? `${verb}中…` : verb}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
