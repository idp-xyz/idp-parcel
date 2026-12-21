/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 有线下确认流程、打开新单位时预选已确认的租户代码列表，逗号分隔。仍须手工登记批准依据和时间。 */
  readonly VITE_PARTY_CONFIRMED_DEFAULT_TENANTS?: string;
  /** 管理台呈现时区（IANA 名）；未配置按浏览器时区。 */
  readonly VITE_DISPLAY_TIME_ZONE?: string;
}
