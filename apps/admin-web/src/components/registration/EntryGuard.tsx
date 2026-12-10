import type { ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@idpxyz/ui-primitives';
import { entryGateFor, entryGateGrantText, hiddenEntryGateHint, mayCallEntry, type HeldGrants } from '../../pages/operator-grants';
import { capabilityFaceLabels } from '../../pages/operator-access/presentation';
import { useHeldGrants } from '../../pages/use-operator-grants';
import { labelFor } from '../../vocabulary/status';

/**
 * 写入口按端点表收起（ADR-0315）。哪一口要哪一格授予只在服务端的端点表上定义，随授予自查一并答回；这里拿它与本会话持有的比，
 * 明确过不了的入口不摆，原处说这一口只对持哪一种授予的人显示。登记面与运营决定面都经这一处，各页不再各自记「这一口要哪一种」。
 */

function grantLabel(code: string): string {
  return capabilityFaceLabels[code] ?? labelFor(code);
}

/** 这一口对这个人收起时原处的那一句；照摆时是 null。 */
export function entryHiddenHintFor(held: HeldGrants | undefined, endpoint: string, action: string): string | null {
  if (mayCallEntry(held, endpoint)) return null;
  const gate = entryGateFor(held, endpoint);
  return gate === undefined ? null : hiddenEntryGateHint(action, gate, grantLabel);
}

/** 这一口对这个人收起时要的那一格的说法（运营决定说到种类）；照摆时是 null。几口并成一句时用它分组。 */
export function entryHiddenGrantFor(held: HeldGrants | undefined, endpoint: string): string | null {
  if (mayCallEntry(held, endpoint)) return null;
  const gate = entryGateFor(held, endpoint);
  return gate === undefined ? null : entryGateGrantText(gate, grantLabel);
}

/** 同 entryHiddenHintFor，授予自查的答复由钩子取。 */
export function useEntryHiddenHint(endpoint: string, action: string): string | null {
  return entryHiddenHintFor(useHeldGrants(), endpoint, action);
}

/** 不经登记面的自制表单（上传、录入回执这类）套这一层：这一口对这个人收起时换成原处那张卡。 */
export function EntryGuarded({ endpoint, action, children }: { endpoint: string; action: string; children: ReactNode }) {
  const hidden = useEntryHiddenHint(endpoint, action);
  return hidden === null ? <>{children}</> : <EntryHiddenNote title={action} hints={[hidden]} />;
}

/** 收起的入口在原处留的卡：标题仍是这一口的名字，正文说谁能用。 */
export function EntryHiddenNote({ title, hints }: { title: string; hints: readonly string[] }) {
  return (
    <div className="flex-1 overflow-auto p-4">
      <Card>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          {hints.map((hint) => (
            <p key={hint} className="type-body text-idpxyz-breadcrumb">
              {hint}
            </p>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
