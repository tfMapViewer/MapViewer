import { ui } from '../viewer/site-language.ts';
import { h } from './api.ts';

export function communityAdPreview(): HTMLElement {
  const label = ui('广告', 'Advertisements');
  return h('aside', { class: 'community-ad', 'aria-label': label },
    h('small', {}, label),
    h('div', {}, ui('测试广告位', 'Test ad placement')),
  );
}
