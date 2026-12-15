import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { CommercialObjectKindName } from './publication-draft-api';
import { readCommercialVersionNumbering } from './commercial-version-api';
import { versionNumberingOf, type VersionNumbering, type VersionNumberingAnswer } from './version-numbering';

/** 编号停止输入这么久才去排：逐字排会把每个半截编号都问一遍。 */
const settleMs = 350;

/** 问服务端「这个编号下一版叫什么」。读不出来答 failed，不抛。 */
export type VersionNumberingRead = (objectId: string) => Promise<VersionNumberingAnswer['result']>;

/**
 * 给眼下这个编号排版本号。编号一改就重排（停手 settleMs 之后才问）；`paused` 为真时不问——流程走过预览之后载荷已经钉住，
 * 这时换号会让后面几步绑着的那一份对不上，所以由流程在表单解锁时调 `renumber` 再排。
 *
 * 问谁由 `read` 定：商业对象与价卡各有各的读口，排法在服务端是同一个。`scope` 是 `read` 背后那个范围的名字（商业对象的
 * 类别、价卡），它变了才算换了问法——`read` 自己每次渲染都是新函数，不能拿它当依赖。
 */
export function useNumberedVersion(
  scope: string,
  objectId: string,
  read: VersionNumberingRead,
  paused: MutableRefObject<boolean>,
): { numbering: VersionNumbering; renumber: () => void } {
  const id = objectId.trim();
  const [answer, setAnswer] = useState<VersionNumberingAnswer | null>(null);
  const [epoch, setEpoch] = useState(0);
  const reader = useRef(read);
  reader.current = read;

  useEffect(() => {
    if (id === '' || paused.current) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void reader.current(id).then((result) => {
        if (!cancelled) setAnswer({ objectId: id, result });
      });
    }, settleMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scope, id, epoch, paused]);

  const renumber = useCallback(() => setEpoch((current) => current + 1), []);
  // 答复没变就交回同一个对象：用它的页面拿它当依赖，不必自己拆字段比。
  const numbering = useMemo(() => versionNumberingOf(id, answer), [id, answer]);
  return { numbering, renumber };
}

/** 给一个商业对象排版本号（readCommercialVersionNumbering）。 */
export function useVersionNumbering(
  kind: CommercialObjectKindName,
  objectId: string,
  paused: MutableRefObject<boolean>,
): { numbering: VersionNumbering; renumber: () => void } {
  return useNumberedVersion(
    kind,
    objectId,
    async (id) => {
      const result = await readCommercialVersionNumbering(kind, id);
      return result.kind === 'outcome' && result.body.outcome === 'COMMERCIAL_VERSION_NUMBERING_READ'
        ? {
            kind: 'ready',
            nextVersion: result.body.nextVersion,
            replacesPendingDraft: result.body.replacesPendingDraft,
            takenVersions: result.body.takenVersions,
          }
        : { kind: 'failed' };
    },
    paused,
  );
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
