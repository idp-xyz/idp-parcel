import { Children, isValidElement, type ComponentProps, type ReactNode } from 'react';
import { Tabs, TabsContent } from '@idpxyz/ui-primitives';
import { useTabViewState } from './workspace-view-state';

// 内容有时包在滚动容器里。只匹配本组的页签，已撤下的页签回到默认项。
function hasPanel(children: ReactNode, value: string): boolean {
  return Children.toArray(children).some(child => {
    if (!isValidElement<{ value?: string; children?: ReactNode }>(child)) return false;
    if (child.type === TabsContent) return child.props.value === value;
    return child.type !== Tabs && child.type !== ViewTabs && hasPanel(child.props.children, value);
  });
}

export function ViewTabs({ defaultValue, children, ...props }: ComponentProps<typeof Tabs> & { defaultValue: string }) {
  const [active, setActive] = useTabViewState(`tabs.${defaultValue}`, defaultValue);
  return (
    <Tabs {...props} value={hasPanel(children, active) ? active : defaultValue} onValueChange={setActive}>
      {children}
    </Tabs>
  );
}
