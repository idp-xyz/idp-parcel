import { useEffect, useState } from 'react';
import { loadSourcingsPinning, sourcingsPinningAgreement, sourcingsPinningBuyPlan, type SourcingPin } from './sourcing-pins';

/**
 * 收尾某一版协议或价卡之前要看见的：渠道择优取数里锁定着这一版的候选。收尾后锁着协议的候选不再参加比价，锁着价卡的候选只能
 * 带着待判断参选；版本留空的随换版，自动认后继，不在此列。只提示，不拦——收尾是商务上的决定，取数要不要跟着改由人定。
 */
export function PinningSourcingsNote({ kind, objectId, version }: { kind: 'agreement' | 'buyPlan'; objectId: string; version: string }) {
  const [pins, setPins] = useState<SourcingPin[] | 'unread' | null>(null);
  useEffect(() => {
    let live = true;
    setPins(null);
    const pick = kind === 'agreement' ? sourcingsPinningAgreement : sourcingsPinningBuyPlan;
    void loadSourcingsPinning((rows) => pick(objectId, version, rows)).then((answer) => {
      if (live) setPins(answer.kind === 'outcome' ? answer.body : 'unread');
    });
    return () => {
      live = false;
    };
  }, [kind, objectId, version]);

  const following = kind === 'agreement' ? '随协议换版' : '随价卡调价';
  if (pins === null) return <p className="mt-1 type-body text-idpxyz-textMuted">正在查渠道择优取数里哪些候选锁定着这一版…</p>;
  if (pins === 'unread') {
    return (
      <p className="mt-1 type-body text-idpxyz-textMuted">
        没查到渠道择优取数，换之前请到渠道择优页「取数登记」核一遍有没有锁定这一版的候选。
      </p>
    );
  }
  if (pins.length === 0) {
    return (
      <p className="mt-1 type-body text-idpxyz-breadcrumb">
        渠道择优取数里没有锁定 {version} 的候选；{following}的候选，换了以后自动按接它的那一版比价。
      </p>
    );
  }
  return (
    <div className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 type-body text-idpxyz-text">
      <p>
        这几个渠道择优候选锁定着 {version}，换了以后
        {kind === 'agreement' ? '它们不再参加比价，由其余渠道里选' : '它们只能带着待判断参选'}
        。要跟着换就到渠道择优页「登记取数」把版本留空（{following}）或锁定接它的那一版：
      </p>
      <ul className="mt-1 list-disc pl-5 font-mono">
        {pins.map((pin) => (
          <li key={`${pin.scope}|${pin.candidate}`}>
            {pin.scope} · {pin.candidate}
          </li>
        ))}
      </ul>
    </div>
  );
}
