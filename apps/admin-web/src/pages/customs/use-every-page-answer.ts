import { useEffect, useState } from 'react';
import { answerWhileReloading, useReloadOnRegistration } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';

/**
 * 一本伴随册读到末页、取一次，交回答复与重取；被挂到行上的册与申报准备的两册用它，不翻页的待建清关单也用它。load 要是稳定引用
 * （模块级函数）。
 */
export function useEveryPageAnswer<Body>(load: () => Promise<ApiResult<Body>>) {
  const [reloadKey, setReloadKey] = useState(0);
  // 同页登成一笔之后的重读悄悄进行：新答复回来之前照旧交出手上那份，表格不回加载中。
  const [quiet, setQuiet] = useState(false);
  const [loaded, setLoaded] = useState<{ reloadKey: number; answer: ApiResult<Body> } | null>(null);
  useReloadOnRegistration(() => {
    setQuiet(true);
    setReloadKey((value) => value + 1);
  });
  useEffect(() => {
    let cancelled = false;
    void load().then((answer) => {
      if (!cancelled) setLoaded({ reloadKey, answer });
    });
    return () => {
      cancelled = true;
    };
  }, [load, reloadKey]);
  // 按了「重试」时重取期间不留旧答复：人要分得出是没按到还是还没回。
  return {
    answer: answerWhileReloading(loaded, reloadKey, quiet),
    retry: () => {
      setQuiet(false);
      setReloadKey((value) => value + 1);
    },
  };
}
