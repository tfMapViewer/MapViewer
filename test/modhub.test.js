import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchArchive, modSlug } from '../server/modhub.js';
import { saveFromArchive } from '../dist/node/parser/modhub.js';
import { BlobWriter, TextReader, ZipWriter } from '../dist/node/vendor/zip-2.25.0.min.js';

const link = 'https://mod.io/g/transportfever3/m/ursal';
const listing = {
  game_id: 10640, name_id: 'ursal', tags: [{ name: 'Savegame' }],
  modfile: {
    filename: 'map.zip', filesize: 4,
    download: { binary_url: 'https://g-10640.modapi.io/download' },
  },
};

test('a TF3 profile resolves through the configured API and redirects to the archive', async () => {
  assert.equal(modSlug(link + '/?ref=test'), 'ursal');
  for (const bad of [link.replace('transportfever3', 'other'), link.replace('mod.io', 'example.org'), 'not a url']) {
    assert.throws(() => modSlug(bad), { status: 400 });
  }
  const urls = [];
  const request = async url => {
    urls.push(url);
    if (urls.length === 1) return Response.json({ data: [listing] });
    if (urls.length === 2) return new Response(null, { status: 302, headers: { location: 'https://file.modcdn.io/map.zip' } });
    return new Response('test');
  };
  const result = await fetchArchive(link, { key: 'fixture', host: 'u-123.modapi.io', request });
  assert.equal(urls[0].origin, 'https://u-123.modapi.io');
  assert.equal(urls[0].searchParams.get('name_id'), 'ursal');
  assert.equal(urls[0].searchParams.get('api_key'), 'fixture');
  assert.ok(urls.slice(1).every(url => !url.searchParams.has('api_key')));
  assert.equal(await new Response(result.body).text(), 'test');
});

test('missing, non-map and restricted Mod Hub items return distinct errors', async () => {
  const run = mod => fetchArchive(link, {
    key: 'fixture', request: async () => Response.json({ data: mod ? [mod] : [] }),
  });
  await assert.rejects(fetchArchive(link, {}), { status: 503 });
  await assert.rejects(run(null), { status: 404 });
  await assert.rejects(run({ ...listing, game_id: 123 }), { status: 404 });
  await assert.rejects(run({ ...listing, tags: [{ name: 'Wagon' }] }), { status: 422 });
  await assert.rejects(run({ ...listing, modfile: null }), { status: 403 });
  await assert.rejects(run({ ...listing, modfile: { download: { binary_url: 'https://unrelated.example/map' } } }), { status: 502 });
  await assert.rejects(run({ ...listing, modfile: { ...listing.modfile, filesize: 1024 ** 3 + 1 } }), { status: 413 });
  await assert.rejects(fetchArchive(link, {
    key: 'fixture',
    request: async url => url.search ? Response.json({ data: [listing] }) : new Response(null, { status: 403 }),
  }), { status: 403 });
});

test('ZIP preview selects only the chosen save and preserves its bytes', async () => {
  const options = { useWebWorkers: false };
  const zip = new ZipWriter(new BlobWriter(), options);
  await zip.add('preview.jpg', new TextReader('thumbnail'));
  await zip.add('folder/a.sav', new TextReader('save A'), { level: 0 });
  await zip.add('different/b.SAV', new TextReader('save B'));
  const file = new File([await zip.close()], 'map.zip');
  const selected = await saveFromArchive(file, choices => {
    assert.deepEqual(choices, ['folder/a.sav', 'different/b.SAV']);
    return 1;
  }, () => {});
  assert.equal(selected.name, 'b.SAV');
  assert.equal(await selected.text(), 'save B');

  const empty = new ZipWriter(new BlobWriter(), options);
  await assert.rejects(saveFromArchive(new File([await empty.close()], 'empty.zip'), null, () => {}), /没有 .sav/);
});

test('ZIP preview rejects a save with a mismatched member CRC', async () => {
  const zip = new ZipWriter(new BlobWriter(), { useWebWorkers: false });
  await zip.add('a.sav', new TextReader('member-content'), { level: 0 });
  const bytes = Buffer.from(await (await zip.close()).arrayBuffer());
  const start = bytes.indexOf('member-content');
  assert.ok(start >= 0);
  bytes[start] ^= 1;
  await assert.rejects(saveFromArchive(new File([bytes], 'a.zip'), null, () => {}), /未通过完整性校验/);
});
