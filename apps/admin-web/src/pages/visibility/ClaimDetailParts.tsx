import type { ReactNode } from 'react';
import { labelFor } from '../../vocabulary/status';
import { hiddenDecisionHint } from '../operator-grants';

// 索赔详情各段共用的几件摆放：一段的标题、收起的动作归谁办、就地拦下的那句话。

const sectionTitle = 'type-section font-semibold text-idpxyz-textBright';
export const card = 'rounded-md border border-idpxyz-border bg-idpxyz-sidebar px-3 py-2.5';

export function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2 pt-3" aria-label={title}>
      <h3 className={sectionTitle}>{title}</h3>
      {children}
    </section>
  );
}

/** 收起的动作归谁办。 */
export function NotYours({ action, decision }: { action: string; decision: string }) {
  return <p>{hiddenDecisionHint(action, `「${labelFor(decision)}」`)}</p>;
}

export function Blocked({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" className="type-caption leading-4 text-idpxyz-textBright">
      {text}
    </p>
  ) : null;
}
