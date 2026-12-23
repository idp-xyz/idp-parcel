import { Input } from '@idpxyz/ui-primitives';
import { SearchableSelect, useLoaded } from '../party/PublicationFormFields';
import { useRefdataNames } from '../use-refdata-names';
import { listCurrencyEnablements } from './api';
import { enableCurrenciesHint, enabledCodesFromAnswer, enabledCurrencyOptions, notEnabledNote } from './enabled-codes';

/**
 * 登记表单里的币种格：候选只列本公司启用着的币种（启用范围管住新登记），显「人民币（CNY）」、值是码。每次打开都现问——人常是
 * 刚去「基础数据」启用了再回来。启用范围读不回时退回手填并说明：收不收由服务端判，读不到不等于一个都没启用。
 *
 * 当前值不在启用范围里（照着册上原有的一版改、币种后来停用了）时保留为一项并括注，不悄悄清掉——清掉了人看不出原来是什么。
 * 本件只管输入，不管标签与逐格问题：各表单的格子各有各的壳。
 */
export function EnabledCurrencyPicker({
  value,
  disabled,
  ariaLabel,
  bare = false,
  onChange,
}: {
  value: string;
  disabled?: boolean;
  /** 退回手填时那只输入框的名字；选单由外面的标签命名。 */
  ariaLabel: string;
  /** 一排摆两枚时由外面统一说一遍「只列已启用的」。 */
  bare?: boolean;
  onChange: (currency: string) => void;
}) {
  const names = useRefdataNames();
  const enabled = enabledCodesFromAnswer(useLoaded(listCurrencyEnablements, { fresh: true }));
  if (enabled === null) {
    return (
      <>
        <Input
          aria-label={ariaLabel}
          value={value}
          disabled={disabled}
          className="font-mono type-value"
          placeholder="如 CNY"
          onChange={(event) => onChange(event.target.value.toUpperCase())}
        />
        <span className="mt-1 block type-body text-idpxyz-breadcrumb">本公司启用的币种这会儿读不到：先手填 ISO 4217 三位字母码。</span>
      </>
    );
  }
  return (
    <>
      <SearchableSelect
        options={enabledCurrencyOptions(enabled, names)}
        value={value}
        disabled={disabled}
        onChange={onChange}
        unknownNote={notEnabledNote}
      />
      {bare && enabled.length ? null : (
        <span className="mt-1 block type-body text-idpxyz-breadcrumb">
          {enabled.length === 0 ? `本公司还没有启用任何币种：${enableCurrenciesHint}。` : `只列已启用的；要用别的，${enableCurrenciesHint}。`}
        </span>
      )}
    </>
  );
}
