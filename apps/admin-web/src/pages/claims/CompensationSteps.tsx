import type { CompensationComputationRecord } from '../settlement/claim-compensation-api';
import {
  compensationRuleText,
  customerVoice,
  freightSteps,
  goodsSteps,
  type CompensationStep,
  type ComputationVoice,
} from '../settlement/claim-compensation-words';
import { useFeeItemNames } from '../settlement/use-fee-item-names';

// 那个数是怎么一步步来的：规则一句话，下面一步一行，右边是走到这一步的金额。核定时与核定之后看的是同一张。

export function StepRows({ steps }: { steps: CompensationStep[] }) {
  return (
    <dl className="divide-y divide-idpxyz-border border-y border-idpxyz-border">
      {steps.map((step, index) => (
        <div key={`${step.label}-${index}`} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="min-w-0 type-body leading-5 text-idpxyz-text">
            {step.label}
            {step.note ? <span className="ml-1.5 break-words type-caption text-idpxyz-breadcrumb">{step.note}</span> : null}
          </dt>
          <dd className="shrink-0 whitespace-nowrap font-mono type-body leading-5 text-idpxyz-textBright">{step.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function CompensationSteps({ computation, voice = customerVoice }: { computation: CompensationComputationRecord; voice?: ComputationVoice }) {
  // 费用项目按目录上的名称显示：名表读回时重绘。
  useFeeItemNames();
  const rule = compensationRuleText(computation);
  const goods = goodsSteps(computation);
  const freight = freightSteps(computation, voice);
  if (!rule) return null;
  return (
    <div className="space-y-2">
      <p className="type-body text-idpxyz-text">{voice.rule}：{rule}。</p>
      {goods.length > 0 ? <StepRows steps={goods} /> : null}
      {freight.length > 0 ? <StepRows steps={freight} /> : null}
    </div>
  );
}
