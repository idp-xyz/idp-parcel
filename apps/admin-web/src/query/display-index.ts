import { useLayoutEffect, useState } from 'react';

// 非 React 格式化函数也会同步读取这些词典。先切换同步索引，再通知依赖它渲染的组件，
// 避免币种晚于金额到达时仍按上次的最小单位显示。
export function useDisplayIndex<T>(next: T, empty: T, publish: (index: T) => void): T {
  const [visible, setVisible] = useState(empty);
  useLayoutEffect(() => {
    publish(next);
    setVisible(next);
  }, [next, publish]);
  return visible;
}
