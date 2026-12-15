import { createContext, useContext, useEffect, useState, type MutableRefObject } from 'react';
import type { CommercialObjectKindName } from './publication-draft-api';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { versionNumberingOf, type VersionNumbering, type VersionNumberingAnswer } from './version-numbering';

/** 编号停止输入这么久才去排：逐字排会把每个半截编号都问一遍。 */
const settleMs = 350;

/**
 * 给眼下这个编号排版本号。编号一改就重排（停手 settleMs 之后才问）；`paused` 为真时不问——发布流程走过预览之后载荷
 * 已经钉住，这时换号会让后面几步绑着的那一份对不上，所以由流程在表单解锁时调 `renumber` 再排。
 */
export function useVersionNumbering(
  kind: CommercialObjectKindName,
  objectId: string,
  paused: MutableRefObject<boolean>,
): { numbering: VersionNumbering; renumber: () => void } {
  const id = objectId.trim();
  const [answer, setAnswer] = useState<VersionNumberingAnswer | null>(null);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    if (id === '' || paused.current) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void readCommercialVersionNumbering(kind, id).then((result) => {
        if (cancelled) return;
        setAnswer({
          objectId: id,
          result:
            result.kind === 'outcome' && result.body.outcome === 'COMMERCIAL_VERSION_NUMBERING_READ'
              ? {
                  kind: 'ready',
                  nextVersion: result.body.nextVersion,
                  replacesPendingDraft: result.body.replacesPendingDraft,
                  takenVersions: result.body.takenVersions,
                }
              : { kind: 'failed' },
        });
      });
    }, settleMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [kind, id, epoch, paused]);

  return { numbering: versionNumberingOf(id, answer), renumber: () => setEpoch((current) => current + 1) };
}

/** 发布流程把排号的结果经上下文交给表单里的版本号一格（SystemVersionField），各册表单不必逐个接线。 */
export interface VersionNumberingFace {
  numbering: VersionNumbering;
  renumber: () => void;
  /** 挂在版本号一格上的问题：没排好时本地那一句，或服务端点名这一格时的话。 */
  problems: readonly string[];
}

export const VersionNumberingContext = createContext<VersionNumberingFace | null>(null);

export function useVersionNumberingFace(): VersionNumberingFace | null {
  return useContext(VersionNumberingContext);
}
