import { isOperatorRefusal } from '../auth/access-refusal';
import type { ModuleInfo } from '../navigation';
import { customerVisibilityNotes } from '../components/action-feedback';
import { httpRows } from '../components/states/technical-details';
import type { EmptyAction, TemplateViewState } from '../templates/state-slot';
import type { ApiResult } from './catalogue-api';

interface CatalogueViewOptions {
  module: ModuleInfo;
  endpoint: string;
  emptyTitle: string;
  emptyDescription: string;
  /** 仅在当前操作者能进入相应表单时传入。 */
  emptyAction?: EmptyAction;
  /**
   * 这一问带没带收窄条件（检索词或筛选维下推到已迁 ADR-0144 的读口，catalogue-query 的 catalogueConditionsNarrow）。带着条件答出
   * 零行说的是「这组条件下没有」，不是册为空：仍报 ready，由页面经模板的 emptyRowsNote 说那一句；不带条件的零行才配空态。
   */
  narrowed?: boolean;
}

export function catalogueViewState<Body>(
  answer: ApiResult<Body> | null,
  recordCount: number,
  retry: () => void,
  options: CatalogueViewOptions,
): TemplateViewState {
  if (!answer) {
    // 目录页等的都是一张表，骨架就长成表（手册「Loading」）；列数这里不知道，用骨架件的默认列数。
    return { kind: 'loading', shape: 'table' };
  }
  if (answer.kind === 'outcome') {
    if (recordCount === 0 && !options.narrowed) {
      return {
        kind: 'empty',
        title: options.emptyTitle,
        description: options.emptyDescription,
        ...(options.emptyAction && { action: options.emptyAction }),
      };
    }
    return { kind: 'ready' };
  }
  if (answer.kind === 'unconfigured') {
    return {
      kind: 'unconfigured',
      title: '访问通道尚未配置',
      description: '目录的读取入口当前不可用；这不是“目录为空”。',
      facts: {
        owner: options.module.owner,
        source: options.module.source,
        endpoint: options.endpoint,
        unlock: '配置该上下文的访问通道后重新查询；页面不会用演示数据代替。',
      },
    };
  }
  if (isOperatorRefusal(answer)) {
    // 续办不随册而异，缺省字在状态件里；这里只交找谁（主责上下文）与依据。同样不是「目录为空」。
    return { kind: answer.kind, facts: { owner: options.module.owner, source: options.module.source } };
  }
  if (answer.kind === 'callerProblem') {
    // 看不见那几家客户不是调用出了错：说清缺的是可见范围、找谁加。
    const unseen = customerVisibilityNotes[answer.code];
    if (unseen) return { kind: 'error', title: '在你能看到的客户以外', description: unseen, technical: httpRows(answer.status, answer.code) };
    return {
      kind: 'error',
      title: '调用方式问题',
      // detail 是服务端随 4xx 交回的理由散文（如目录读口说查询参数为何不成立），原样接在问题码说明之后，不查表、不据此分支；
      // 缺席即服务端没给，说明照旧。
      description:
        answer.detail === undefined ? problemNote(answer.code) : `${problemNote(answer.code)} ${answer.detail}`,
      technical: httpRows(answer.status, answer.code),
    };
  }
  if (answer.kind === 'noAnswer') {
    return {
      kind: 'error',
      title: '没有读到数据',
      description: problemNote(answer.code),
      onRetry: retry,
      technical: httpRows(answer.status, answer.code),
    };
  }
  return {
    kind: 'error',
    title: '没有读到数据',
    description: transportNote(answer.message),
    onRetry: retry,
  };
}

/** 断网时各浏览器给的都是一句英文，换成人看得懂的；别的原样交回。 */
export const transportNote = (message: string) => (/^(Failed to fetch|Load failed|NetworkError)/.test(message) ? '没有连上服务，检查网络后再试一次。' : message);

function problemNote(code: string): string {
  switch (code) {
    case 'METHOD_NOT_ALLOWED':
      return '端点不接受当前 HTTP 方法；请检查前端与服务端版本是否一致。';
    case 'MALFORMED_REQUEST':
      return '查询参数不在服务端接受的封闭集合内；请检查前端与服务端版本是否一致。';
    case 'INTAKE_FAILED':
      return '接入面未能形成授权查询作用域；服务端未读取目录。';
    case 'NO_ANSWER_FORMED':
      return '系统这会儿没有答上来，可以稍后再试。';
    default:
      return `服务端问题码：${code}`;
  }
}

// 时刻呈现搬到 moment.ts（呈现时区由装配点配置）；这里保留同名出口，各册页的既有导入不动。
export { formatInstant, formatRange } from './moment';
