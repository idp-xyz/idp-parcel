import { test } from 'node:test';
import { equal, match } from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CurrentTabContext } from '../../templates/current-tab';
import { EmptyState, NoResults } from './index';

test('空记录随工作区标签选择业务图标，正文直接落在列表底色上', () => {
  const render = (tab: string) => renderToStaticMarkup(createElement(CurrentTabContext.Provider, { value: tab },
    createElement(EmptyState, { title: '还没有物流动态', description: '收寄后可见。' })));
  const html = render('tracking-projection');
  match(html, /lucide-radar/);
  match(html, /还没有物流动态/);
  match(html, /收寄后可见。/);
  equal(/bg-idpxyz-editor|bg-idpxyz-sidebar|border-idpxyz-border|<button/.test(html), false);
  match(render('warehouse-goods/SYN-GOODS-01'), /lucide-package-open/);
});

test('空册只呈现页面实际提供的操作，独立渲染时图标与文案有中文兜底', () => {
  const plain = renderToStaticMarkup(createElement(EmptyState));
  match(plain, /lucide-inbox/);
  match(plain, /暂无记录/);
  equal(plain.includes('<button'), false);
  const editable = renderToStaticMarkup(createElement(EmptyState, {
    title: '还没有价卡',
    action: createElement('button', { type: 'button' }, '新建价卡'),
  }));
  equal(editable.match(/<button/g)?.length, 1);
  match(editable, /新建价卡/);
  equal(editable.includes('清除筛选'), false);
});

test('筛空保留页面给出的原因，只有可清除的条件才给操作', () => {
  const noRows = renderToStaticMarkup(createElement(NoResults, { message: '本页没有匹配的记录' }));
  match(noRows, /本页没有匹配的记录/);
  match(noRows, /lucide-search-x/);
  equal(/暂无记录|清除筛选|<button/.test(noRows), false);
  const filtered = renderToStaticMarkup(createElement(NoResults, { message: '没有匹配的包裹', onClear: () => {} }));
  match(filtered, /<button type="button"[^>]*>清除筛选<\/button>/);
});

test('搜索无结果时可单独清空关键词，保留当前业务范围', () => {
  const search = { value: 'SYN-MISSING', onChange: () => {} };
  const html = renderToStaticMarkup(createElement(NoResults, { message: '没有匹配项', search, onClear: () => {} }));
  match(html, /清空搜索/);
  equal(html.includes('清除筛选'), false);
});

test('没列出来的那一批里有对得上的：去看的那一枚摆在清空前面', () => {
  const search = { value: 'SYN-OLD', onChange: () => {} };
  const html = renderToStaticMarkup(createElement(NoResults, { message: '已结束的里面有', search, elsewhere: { label: '看已结束的', onClick: () => {} } }));
  match(html, /看已结束的<\/button><button[^>]*>清空搜索/);
});
