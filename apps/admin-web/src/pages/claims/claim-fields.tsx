import { InstantInput } from '../../components/guided-form/InstantInput';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { ReadAgain } from '../shipment-request/label-fields';
import type { GoodsFound } from './claims-books';

// 索赔与追偿几张表单共用的几格：将来的截止时间、照号认货、一格金额、可以不写的一行。

export const FutureField = ({ label, must, value, issue, hint, onChange }: { label: string; must?: boolean; value: string; issue?: string; hint?: string; onChange: (value: string) => void }) => (
  <Slot label={label} must={must} as="div" issue={issue}>
    <span role="group" aria-label={label} className="block" data-wrong={issue ? '' : undefined}>
      <InstantInput future value={value} onChange={onChange} reportIncomplete />
    </span>
    {hint ? <Hint>{hint}</Hint> : null}
  </Slot>
);
/** 写一个运单号或包裹号；认不出的说在下面。 */
export const GoodsField = ({ value, goods, issue, hint, onChange }: { value: string; goods: GoodsFound; issue?: string; hint: string; onChange: (value: string) => void }) => (
  <>
    <Slot label="哪件货" must issue={issue}>
      <input className={inputClass + ' font-mono'} placeholder="运单号、包裹号或客户件号" value={value} data-wrong={issue ? '' : undefined} onChange={(event) => onChange(event.target.value)} />
      <Hint>{goods.reading ? '正在认这个号…' : goods.wrong || hint}</Hint>
    </Slot>
    {goods.failed ? <ReadAgain what="这个号是哪件货" retry={goods.retry} /> : null}
  </>
);
export const AmountSlot = ({ label, value, issue, hint, onChange }: { label: string; value: string; issue?: string; hint?: string; onChange: (value: string) => void }) => (
  <Slot label={label} must issue={issue}>
    <input className={inputClass + ' font-mono'} inputMode="decimal" value={value} data-wrong={issue ? '' : undefined} onChange={(event) => onChange(event.target.value)} />
    {hint ? <Hint>{hint}</Hint> : null}
  </Slot>
);
export const Spare = ({ label, value, hint, placeholder, onChange }: { label: string; value: string; hint?: string; placeholder?: string; onChange: (value: string) => void }) => (
  <Slot label={label}>
    <input className={inputClass} placeholder={placeholder} value={value} onChange={(event) => onChange(event.target.value)} />
    {hint ? <Hint>{hint}</Hint> : null}
  </Slot>
);
export const To = ({ href, children }: { href: string; children: string }) => (
  <a className={linkClass} href={href}>
    {children}
  </a>
);
