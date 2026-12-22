// 单位详情里的卡片从外面取两样：读好的那一份（useBook，工作台与单位详情那张标签各放各的），和动外面那一层的办法（useOuter：
// 选别的单位、打开表单、看一段合作）。单位详情那张标签外面没有列表，后一样取到的是 null，卡片改用那一页自己的入口。
import { createContext, useContext } from 'react';
import type { PanelRelatedTarget } from './business-party-panel-content';
import type { Book, Parties, Purpose, Task } from './party-network';

/** 打开右栏时顺带要它停在哪：第几位联系人、新增哪种联系人、还是代送授权那张卡。每问一次是一个新对象。 */
export interface Asked {
  tab?: 'summary' | 'contacts';
  contact?: number;
  add?: Purpose;
  part?: 'delivery';
  /** 停在「关联」一签的哪一段。 */
  related?: PanelRelatedTarget;
  /** 打开一段合作时直接展开「结束」那张小表。 */
  end?: boolean;
}
export interface Outer {
  /** 右栏里先看和哪家公司的合作。 */
  focus: string;
  ask: Asked | null;
  next: (unitId: string, task: Task, companyId?: string) => void;
  cooperate: (parties: Parties) => void;
  openRelation: (id: string) => void;
  relationMenu: (id: string, x: number, y: number) => void;
  pickCompany: (id: string) => void;
  pickUnit: (id: string) => void;
  deliver: (unitId: string) => void;
  onDirty: (dirty: boolean) => void;
}
export const OuterContext = createContext<Outer | null>(null);
export const useOuter = () => useContext(OuterContext);
export const BookContext = createContext<Book | null>(null);
/** 还没读齐时是 null。 */
export const useBook = () => useContext(BookContext);
