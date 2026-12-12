/**
 * IIIF Search API Service Worker
 *
 * Mirador からの検索リクエストをインターセプトし、
 * 静的な検索インデックスを使用してクライアント側で検索を実行します。
 */

// 検索インデックスのキャッシュ
const searchIndexCache = new Map();

/**
 * 検索インデックスを読み込む
 */
async function loadSearchIndex(indexUrl) {
  if (searchIndexCache.has(indexUrl)) {
    return searchIndexCache.get(indexUrl);
  }

  try {
    const response = await fetch(indexUrl);
    if (!response.ok) {
      throw new Error(`Failed to load search index: ${response.status}`);
    }
    const index = await response.json();
    searchIndexCache.set(indexUrl, index);
    return index;
  } catch (error) {
    console.error('Failed to load search index:', error);
    return null;
  }
}

/**
 * 検索を実行
 */
function executeSearch(index, query, motivation) {
  if (!index || !index.entries) {
    return [];
  }

  const normalizedQuery = query.toLowerCase().trim();
  if (!normalizedQuery) {
    return [];
  }

  let entries = index.entries;

  // motivation でフィルタ
  if (motivation) {
    const motivations = motivation.split(',').map(m => m.trim());
    entries = entries.filter(e => motivations.includes(e.motivation));
  }

  // テキスト検索
  const results = entries
    .map(entry => {
      const text = entry.text.toLowerCase();
      const matchIndex = text.indexOf(normalizedQuery);

      if (matchIndex === -1) {
        return null;
      }

      // マッチ前後のコンテキストを取得
      const contextLength = 30;
      const before = entry.text.substring(
        Math.max(0, matchIndex - contextLength),
        matchIndex
      );
      const match = entry.text.substring(matchIndex, matchIndex + query.length);
      const after = entry.text.substring(
        matchIndex + query.length,
        Math.min(entry.text.length, matchIndex + query.length + contextLength)
      );

      return {
        entry,
        before,
        match,
        after
      };
    })
    .filter(result => result !== null);

  return results;
}

/**
 * IIIF Content Search API 形式のレスポンスを生成
 */
function formatSearchResponse(requestUrl, results) {
  const resources = results.map(result => ({
    '@id': result.entry.annotationId,
    '@type': 'oa:Annotation',
    motivation: result.entry.motivation === 'commenting' ? 'sc:painting' : result.entry.motivation,
    resource: {
      '@type': 'cnt:ContentAsText',
      chars: result.entry.text
    },
    on: result.entry.target
  }));

  const hits = results.map(result => ({
    '@type': 'search:Hit',
    annotations: [result.entry.annotationId],
    match: result.match,
    before: result.before,
    after: result.after
  }));

  return {
    '@context': 'http://iiif.io/api/search/1/context.json',
    '@id': requestUrl,
    '@type': 'sc:AnnotationList',
    within: {
      '@type': 'sc:Layer',
      total: results.length
    },
    resources,
    hits
  };
}

/**
 * Fetch イベントをハンドル
 */
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // IIIF 検索リクエストかどうかをチェック
  // パターン: /api/iiif/{siteId}/search/index.json?q=...
  if (url.pathname.includes('/api/iiif/') &&
      url.pathname.includes('/search/index.json') &&
      url.searchParams.has('q')) {

    event.respondWith(handleSearchRequest(event.request, url));
  }
});

/**
 * 検索リクエストを処理
 */
async function handleSearchRequest(request, url) {
  const query = url.searchParams.get('q') || '';
  const motivation = url.searchParams.get('motivation');

  // 検索インデックスのURLを取得（クエリパラメータを除去）
  const indexUrl = `${url.origin}${url.pathname}`;

  try {
    // 検索インデックスを読み込み
    const index = await loadSearchIndex(indexUrl);

    if (!index) {
      return new Response(JSON.stringify({
        '@context': 'http://iiif.io/api/search/1/context.json',
        '@id': request.url,
        '@type': 'sc:AnnotationList',
        within: { '@type': 'sc:Layer', total: 0 },
        resources: [],
        hits: []
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    // 検索を実行
    const results = executeSearch(index, query, motivation);

    // レスポンスを生成
    const responseData = formatSearchResponse(request.url, results);

    return new Response(JSON.stringify(responseData), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      }
    });
  } catch (error) {
    console.error('Search error:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

/**
 * Service Worker インストール
 */
self.addEventListener('install', (event) => {
  console.log('IIIF Search Service Worker installed');
  self.skipWaiting();
});

/**
 * Service Worker アクティベート
 */
self.addEventListener('activate', (event) => {
  console.log('IIIF Search Service Worker activated');
  event.waitUntil(clients.claim());
});
