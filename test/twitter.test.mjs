import test from 'node:test';
import assert from 'node:assert/strict';
import { getUser, probeOriginals, searchSamples } from '../src/twitter.js';

const env = { X_DIAGNOSIS_PROVIDER: 'blipbird', BLIPBIRD_API_KEY: 'new', TWITTERAPI_KEY: 'old' };

test('diagnosis keeps the profile and sampling queries on one provider', async (t) => {
  const author = { userName: 'demo', followers: 7, statusesCount: 12 };
  const fetch = t.mock.method(globalThis, 'fetch', async (url) =>
    url.pathname.endsWith('/info')
      ? Response.json({ status: 'success', data: author })
      : Response.json({ tweets: [{ id: '1', text: 'words here https://example.org', author }] }));
  const result = await searchSamples(env, 'demo', { minWords: 2 });
  assert.equal(result.samples[0].text, 'words here');
  assert.equal((await getUser(env, 'demo')).statuses, 12);
  assert.equal(await probeOriginals(env, 'demo'), 1);
  assert.equal(fetch.mock.callCount(), 3);
  for (const { arguments: [url, options] } of fetch.mock.calls) {
    assert.equal(url.origin, 'https://api.blipbird.com');
    assert.equal(options.headers['X-API-Key'], 'new');
    assert.equal(options.redirect, 'manual');
  }
  assert.match(fetch.mock.calls[0].arguments[0].searchParams.get('query'), /lang:en/);
  assert.doesNotMatch(fetch.mock.calls[2].arguments[0].searchParams.get('query'), /lang:en/);
});

test('the default stops on 410 and a missing new key never borrows the old one', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'error', code: 'service_discontinued', tweets: [] }, { status: 410 }));
  await assert.rejects(searchSamples({ ...env, X_DIAGNOSIS_PROVIDER: undefined }, 'demo'), /410/);
  await assert.rejects(searchSamples({ ...env, BLIPBIRD_API_KEY: '' }, 'demo'), /missing/);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url.origin, 'https://api.twitterapi.io');
  assert.equal(options.headers['X-API-Key'], 'old');
});

test('a missing user stays distinct from an exhausted balance', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'error', msg: 'user not found' }));
  await assert.rejects(getUser(env, 'demo'), { code: 'notfound' });
  fetch.mock.mockImplementation(async () => Response.json({}, { status: 402 }));
  await assert.rejects(getUser(env, 'demo'), { code: 'upstream' });
  assert.equal(fetch.mock.callCount(), 2);
});

test('a repeated cursor ends sampling before the remaining page budget', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ tweets: [], has_next_page: true, next_cursor: '+/=' }));
  const result = await searchSamples(env, 'demo');
  assert.equal(result.counts.pages, 2);
  assert.equal(fetch.mock.calls[1].arguments[0].searchParams.get('cursor'), '+/=');
});
