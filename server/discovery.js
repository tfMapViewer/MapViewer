const pageSize = 24;
const sitemapSize = 40000;
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function communityPath(page, sort) {
  const query = new URLSearchParams();
  if (sort !== 'new') query.set('sort', sort);
  if (page > 1) query.set('page', String(page));
  return '/community' + (query.size ? '?' + query : '');
}

export function discovery(db, ranking) {
  const count = db.prepare('SELECT count(*) AS n FROM maps WHERE listed = 1');
  const ids = db.prepare('SELECT id FROM maps WHERE listed = 1 ORDER BY id LIMIT ? OFFSET ?');
  const map = db.prepare('SELECT id, listed, title, author, stats FROM maps WHERE id = ?');

  function sitemap(res, path, origin) {
    const pages = Math.max(1, Math.ceil(count.get().n / sitemapSize));
    const shard = path.match(/^\/sitemap-(\d+)\.xml$/);
    const index = pages > 1 && !shard;
    const page = shard ? Number(shard[1]) : 1;
    if (page < 1 || page > pages || (shard && pages === 1)) return false;
    let paths;
    if (index) {
      paths = Array.from({ length: pages }, (_, i) => '/sitemap-' + (i + 1) + '.xml');
    } else {
      paths = page === 1 ? ['/', '/community'] : [];
      for (const row of ids.iterate(sitemapSize, (page - 1) * sitemapSize)) paths.push('/m/' + row.id);
    }
    const root = index ? 'sitemapindex' : 'urlset', tag = index ? 'sitemap' : 'url';
    res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
      paths.map(p => `<${tag}><loc>${escape(origin + p)}</loc></${tag}>`).join('') + `</${root}>`);
    return true;
  }

  function page(res, url, html, origin, english) {
    const text = (zh, en) => english ? en : zh;
    const brand = text('狂热运输3存档查看器', 'Transport Fever 3 Save Viewer');
    let path = url.pathname, title = brand, description = '', section = '', fallback = '', social = '', status = 200;
    if (path === '/') {
      section = 'home';
      description = text('找到《狂热运输3》的存档位置，在浏览器中打开 .sav 文件，查看铁路、公路、车站和产业分布，导出地图或分享链接。', 'Find your Transport Fever 3 save files and open a .sav file in your browser to explore railways, roads, stations, and industries. Export a map image or share a link.');
    } else if (path === '/community') {
      const n = Number(url.searchParams.get('page') ?? 1);
      const requested = url.searchParams.get('sort');
      const sort = requested === 'hot' || requested === 'top' ? requested : 'new';
      const last = Math.max(1, Math.ceil(count.get().n / pageSize));
      if (!Number.isSafeInteger(n) || n < 1 || n > last) status = 404;
      else {
        section = 'community';
        path = communityPath(n, sort);
        title = text('社区地图', 'Community maps') + (sort === 'hot' ? text(' · 热门', ' · Trending') : sort === 'top' ? text(' · 净赞最多', ' · Top rated') : '') + (n > 1 ? text(` · 第${n}页`, ` · Page ${n}`) : '') + ' · ' + brand;
        description = text('浏览玩家公开分享的《狂热运输3》存档地图，打开地图查看城市、产业和交通路网。', 'Browse Transport Fever 3 maps shared by players. Open a map to explore its cities, industries, and transport networks.');
        const links = ranking(sort).all(pageSize, (n - 1) * pageSize).map(row =>
          `<a href="/m/${escape(row.id)}">${escape(row.title)}</a>`);
        const nav = (n > 1 ? `<a class="btn" href="${escape(communityPath(n - 1, sort))}" data-link>${text('上一页', 'Previous page')}</a> ` : '') +
          (n < last ? `<a class="btn" href="${escape(communityPath(n + 1, sort))}" data-link>${text('下一页', 'Next page')}</a>` : '');
        html = html.replace('<div id="board" class="grid"></div>', () =>
          `<div id="board" class="grid">${links.join('') || text('社区还没有地图。', 'No community maps yet.')}</div>`);
        html = html.replace(/(<nav id="board-pages"[^>]*>)(<\/nav>)/, (_, start, end) => start + nav + end);
      }
    } else if (path.startsWith('/m/')) {
      const row = /^\/m\/[A-Za-z0-9]{10}$/.test(path) && map.get(path.slice(3));
      if (!row) status = 404;
      else if (row.listed) {
        const stats = JSON.parse(row.stats);
        title = row.title + ' · ' + brand;
        description = english
          ? `${row.title} — ${stats.cities} ${stats.cities === 1 ? 'city' : 'cities'} and ${stats.industries} ${stats.industries === 1 ? 'industry' : 'industries'}.` + (row.author ? ' By ' + row.author + '.' : '')
          : `${row.title}有 ${stats.cities} 座城市、${stats.industries} 处产业。` + (row.author ? '作者：' + row.author + '。' : '');
        social = `<meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:locale" content="${english ? 'en_US' : 'zh_CN'}"><meta property="og:url" content="${escape(origin + path)}"><meta property="og:image" content="${escape(origin)}/api/maps/${row.id}/thumb?v=2">`;
        fallback = `<h1>${escape(row.title)}</h1><p>${escape(description)}</p><p>${text('启用 JavaScript 可缩放地图、查看路网。', 'Enable JavaScript to zoom in and explore the transport network.')}</p>`;
      }
    }
    if (status === 404) {
      html = html.replace('<main>', '<main data-status="404">');
      title = text('页面不存在 · ', 'Page not found · ') + brand;
      fallback = `<h1>${text('页面不存在', 'Page not found')}</h1><a href="/community">${text('浏览社区地图', 'Browse community maps')}</a>`;
    }
    if (section) html = html.replace(new RegExp('(<section id="' + section + '"[^>]*?) hidden>'), '$1>');
    if (fallback) html = html.replace(/<main[^>]*>/, main =>
      main + '<section class="page scroll-page"><div class="container">' + fallback + '</div></section>');
    let head = `<title>${escape(title)}</title>`;
    if (description) {
      head += `<meta name="description" content="${escape(description)}"><link rel="canonical" href="${escape(origin + path)}">${social}`;
    } else {
      res.setHeader('X-Robots-Tag', 'noindex');
    }
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(html.replace(/<title>[^<]*<\/title>/, () => head));
  }

  return { page, sitemap };
}

export const robots = origin => `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`;
