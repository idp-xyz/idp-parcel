import { useEffect, useState } from 'react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@idpxyz/ui-primitives';
import { RegistrationPanel } from '../../components/registration';
import { useOwnAddressChange } from '../../templates/use-own-address-change';
import { useMayWriteRegistry } from '../use-operator-grants';
import { problemNote } from './presentation';
import { registerReferenceSeries, registrationOutcomeLabels } from './api';
import type { SeriesKey } from './catalogue-filter';
import { SeriesCurrentValues } from './SeriesCurrentValues';
import { SeriesRegistrationForm } from './SeriesRegistrationForm';
import { SeriesTaskPanel, type SeriesTask } from './SeriesTaskPanel';
import { SeriesVersionsTable } from './SeriesVersionsTable';
import { emptySeriesDraft } from './series-form';
import { seriesTabHash, seriesTabOf, type SeriesTab } from './series-address';

const tabPane = 'flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden';

/** 签与地址同步：读自 hash、写回 hash（replaceState，不压后退记录、不触发壳层的 hashchange），做法同 CustomsCasesPage。 */
function useSeriesTab(onAddressChange: () => void): [SeriesTab, (tab: SeriesTab) => void] {
  const [tab, setTab] = useState<SeriesTab>(() => seriesTabOf(window.location.hash));
  useOwnAddressChange(() => {
    // 换到别的工作区标签再回来，地址变化也会到这里，而签没变：那不是要去别处，填了一半的表单要留着。
    const next = seriesTabOf(window.location.hash);
    if (next === tab) return;
    setTab(next);
    onAddressChange();
  });
  return [
    tab,
    (next) => {
      setTab(next);
      const hash = window.location.hash;
      if (hash.startsWith('#/')) window.history.replaceState(window.history.state, '', seriesTabHash(hash, next));
    },
  ];
}

/**
 * 汇率与燃油费率（领域里叫「计价参考序列」）：每一项是一条序列，每登一次是一个版本，数值由外部来源产生、这里只登记（ADR-0013）。
 *
 * 首签按序列答「现在按多少算、旧不旧、该做什么」，各版本是查证与更正用的第二签。从行上开的复核、更正、登下一期与定周期占满整页，
 * 做完回到原来那张表。没有登记册写授予的操作者不摆登记签：写口照旧自己判授予，这里只是呈现（ADR-0315）。
 */
export function ReferenceSeriesPage() {
  const [reloadToken, setReloadToken] = useState(0);
  const requestReload = () => setReloadToken((token) => token + 1);
  const mayWrite = useMayWriteRegistry();
  const [task, setTask] = useState<SeriesTask | null>(null);
  // 「只看这一项」由页面持有：在现行数值那一签上点「各版本」要带到另一签去。
  const [focus, setFocus] = useState<SeriesKey | null>(null);
  // 从别页点进来、要看的是另一签时，收起手里那件事；同一签的留着没做完的表单，面板上有「返回」。
  const [tab, setTab] = useSeriesTab(() => setTask(null));
  useEffect(() => {
    if (!mayWrite && (tab === 'form' || tab === 'import')) setTab('values');
  }, [mayWrite, tab]);

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      {task ? <SeriesTaskPanel task={task} onDone={requestReload} onClose={() => setTask(null)} /> : null}
      <Tabs value={tab} onValueChange={(next) => setTab(next as SeriesTab)} className={`flex-1 flex flex-col overflow-hidden gap-0 ${task ? 'hidden' : ''}`}>
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="values">现行数值</TabsTrigger>
          <TabsTrigger value="versions">各版本</TabsTrigger>
          {/* 运营配置员的主路径是逐字段表单加提交前预览；JSON 快照口是受控批量口的在线镜像，两条路打同一个端点（ADR-0101 决定一）。 */}
          {mayWrite ? <TabsTrigger value="form">登记新的一项</TabsTrigger> : null}
          {mayWrite ? <TabsTrigger value="import">高级：批量导入（JSON）</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="values" className={tabPane}>
          <SeriesCurrentValues
            reloadToken={reloadToken}
            mayWrite={mayWrite}
            onTask={setTask}
            onVersions={(series) => {
              setFocus(series);
              setTab('versions');
            }}
            onRegister={() => setTab('form')}
          />
        </TabsContent>
        <TabsContent value="versions" className={tabPane}>
          <SeriesVersionsTable
            reloadToken={reloadToken}
            mayWrite={mayWrite}
            focus={focus}
            onFocus={setFocus}
            onTask={setTask}
            onRegister={() => setTab('form')}
          />
        </TabsContent>
        {mayWrite ? (
          <TabsContent value="form" className="flex-1 flex flex-col overflow-auto data-[state=inactive]:hidden">
            <SeriesRegistrationForm initialDraft={emptySeriesDraft()} onRecorded={requestReload} />
          </TabsContent>
        ) : null}
        {mayWrite ? (
          <TabsContent value="import" className={tabPane}>
            <RegistrationPanel
              moduleId="reference-series"
              title="批量导入汇率与费率（JSON）"
              endpoint="POST /pricing-reference-series-registrations"
              snapshotHint="给系统对接或一次导入多期数值用：贴入整份 JSON 直接登记，格式与命令行导入工具相同。日常接着登新一期，用「现行数值」里的「登记下一期」更稳妥。"
              submit={registerReferenceSeries}
              outcomeLabels={registrationOutcomeLabels}
              problemNote={problemNote}
              onRegistered={() => requestReload()}
            />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
