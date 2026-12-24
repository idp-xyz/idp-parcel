import { loaderKey, useAnswer } from '../../query/answers';
import { checkAcceptanceOf } from '../party/api';
import { partyAnswersDomain } from '../party/party-writes';
import { everyServiceProduct } from '../party/whole-register';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { productChoicesOf, unusableText } from './usable-products';
import { serviceProductNameOf } from './use-service-product-name';

/** 「服务产品」那一格：新建运单与补充资料共用。选了客户才知道能用哪些产品；没有得选时退回手填，说清缘故。 */
export function ServiceProductField({
  customerAccountId,
  value,
  onChange,
  required,
  error,
  hint,
  blank = '请选择',
}: {
  customerAccountId: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  error?: string;
  hint?: string;
  /** 空着那一项的字：补充资料时空着就是不改。 */
  blank?: string;
}) {
  const { answer } = useAnswer([partyAnswersDomain, 'usable-products', customerAccountId], () => checkAcceptanceOf(customerAccountId), {
    enabled: customerAccountId.trim() !== '',
    fresh: true,
  });
  const products = useAnswer(loaderKey(partyAnswersDomain, everyServiceProduct), everyServiceProduct).answer;
  // 名称没读到时只显编号，不挡着选。
  const nameOf = (id: string) => {
    const name = products?.kind === 'outcome' ? serviceProductNameOf(products.body, id) : null;
    return name ? `${name}（${id}）` : id;
  };
  const choices = productChoicesOf(customerAccountId, answer);
  const said = (more: string) => [hint, more].filter(Boolean).join(' ');

  if (choices.kind === 'type') {
    return (
      <Slot label="服务产品" must={required} issue={error}>
        <input className={inputClass} value={value} data-wrong={error ? '' : undefined} onChange={(event) => onChange(event.target.value)} />
        <Hint>{said(choices.why)}</Hint>
      </Slot>
    );
  }
  const usable = choices.kind === 'pick' ? choices.usable : [];
  const waiting = choices.kind === 'noCustomer' ? '先选客户' : choices.kind === 'reading' ? '正在核对能用哪些产品…' : null;
  const unknown = value !== '' && !usable.includes(value);
  const blocked = choices.kind === 'pick' && choices.unusable.length ? `用不了的：${unusableText(choices.unusable, nameOf)}` : '';
  return (
    <Slot label="服务产品" must={required} issue={error}>
      <select className={inputClass} value={value} disabled={waiting !== null} data-wrong={error ? '' : undefined} onChange={(event) => onChange(event.target.value)}>
        <option value="">{waiting ?? blank}</option>
        {unknown ? <option value={value}>{waiting === null ? `${value}（这个客户用不了）` : value}</option> : null}
        {usable.map((id) => (
          <option key={id} value={id}>
            {nameOf(id)}
          </option>
        ))}
      </select>
      {said(blocked) ? <Hint>{said(blocked)}</Hint> : null}
    </Slot>
  );
}
