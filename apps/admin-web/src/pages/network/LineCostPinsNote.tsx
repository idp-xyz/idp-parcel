import { useEffect, useState } from 'react';
import { loadLinesCostedBy, type LineCostPins } from './line-cost-pins';

/**
 * 收尾一版价卡之前要看见的：哪些线路照这一版取成本。线路不随价卡调价，收尾之后找路比成本仍按旧版算，要换就给线路登新版本。
 * 只提示，不拦；没有这样的线路就不占一行。
 */
export function LineCostPinsNote({ planId, version, successor }: { planId: string; version: string; successor: string }) {
  const [pins, setPins] = useState<LineCostPins | 'unread' | null>(null);
  useEffect(() => {
    let live = true;
    setPins(null);
    void loadLinesCostedBy(planId, version).then((answer) => {
      if (live) setPins(answer.kind === 'outcome' ? answer.body : 'unread');
    });
    return () => {
      live = false;
    };
  }, [planId, version]);

  if (pins === null) return <p className="mt-1 type-body text-idpxyz-textMuted">正在查哪些线路照这一版取成本…</p>;
  if (pins === 'unread') {
    return <p className="mt-1 type-body text-idpxyz-textMuted">没查到线路，收尾前请到网络与网点核一遍有没有照这一版取成本的线路。</p>;
  }
  if (pins.lines.length === 0) {
    return pins.truncated ? (
      <p className="mt-1 type-body text-idpxyz-textMuted">已查的线路里没有照 {version} 取成本的；线路不止一页，后面的没查。</p>
    ) : null;
  }
  return (
    <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 type-body text-idpxyz-text">
      <p>
        这几条线路照 {version} 取成本，收尾后找路比价仍按 {version} 算。要换成 {successor}，到网络与网点给线路登新版本
        {pins.truncated ? '（只查了一页，可能不止这些）' : ''}：
      </p>
      <ul className="mt-1 list-disc pl-5">
        {pins.lines.map((pin) => (
          <li key={`${pin.line}@${pin.version}`}>
            <span className="font-mono">{pin.line}</span> 第 {pin.version} 版，第 {pin.segments.map((segment) => segment + 1).join('、')} 段
          </li>
        ))}
      </ul>
    </div>
  );
}
