// Copyright (c) 2026 Six Cailloux, LLC. MIT.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
const root=new URL('../',import.meta.url);

test('Pages uses versioned, byte-identical runtime assets and excludes inline media',async()=>{
  const html=await readFile(new URL('docs/index.html',root),'utf8');
  const appMatch=html.match(/<script type="module" src="(assets\/app\.[0-9a-f]{16}\.js)"><\/script>/);
  assert.ok(appMatch,'docs/index.html loads an external content-hashed app module');
  const appJs=await readFile(new URL('docs/'+appMatch[1],root),'utf8');
  const manifest=JSON.parse(await readFile(new URL('docs/assets-manifest.json',root),'utf8'));
  assert.ok(Object.keys(manifest).length>40,'all runtime sound/model/terrain assets are represented');
  // Initial HTML shell stays tiny (~25 KiB) while the content-hashed JS bundle caches immutably.
  assert.ok(Buffer.byteLength(html)<256*1024,'initial HTML shell must stay lightweight');
  assert.ok(!/data:(audio\/mpeg|model\/gltf-binary|image\/png|image\/webp);base64,/.test(html));
  assert.ok(!/data:(audio\/mpeg|model\/gltf-binary|image\/png|image\/webp);base64,/.test(appJs));
  for(const [source,record]of Object.entries(manifest)){
    assert.match(source,/^assets\/[a-z0-9/.-]+$/);
    assert.match(record.url,/^assets\/[a-z0-9/.-]+\.[a-f0-9]{16}\.[a-z0-9]+$/);
    assert.ok(appJs.includes(record.url)||html.includes(record.url),'the copied asset is actually referenced: '+source);
    const original=await readFile(new URL(source,root)),copied=await readFile(new URL('docs/'+record.url,root));
    assert.deepEqual(copied,original,'asset fidelity: '+source);
    assert.equal(record.bytes,original.length);
    assert.equal(record.sha256,createHash('sha256').update(original).digest('hex'));
    assert.ok(record.url.includes(record.sha256.slice(0,16)),'cache version follows actual bytes');
  }
  for(const source of ['assets/caravel-oak-albedo.webp'])
    assert.ok(html.includes(`as="fetch" href="${manifest[source].url}" crossorigin="anonymous"`),'startup model discovery: '+source);
  // People are drawn through the continuum alone: the old crew bodies are neither shipped nor preloaded.
  for(const source of ['assets/crew/sailor.glb','assets/crew/sailor-female.glb','assets/crew/captain.glb','assets/crew/soldier-1550.glb','assets/crew/groom-pack.glb','assets/crew/components-1550.json'])
    assert.equal(manifest[source],undefined,'old crew body shipped: '+source);
  assert.ok(!html.includes(`as="fetch" href="${manifest['assets/wildlife/whale.glb'].url}"`),'inactive wildlife must not preload');
});

test('downloads embed sailing and native forest maps; optional mature buffers use byte-versioned URLs',async()=>{
  const manifest=JSON.parse(await readFile(new URL('docs/assets-manifest.json',root),'utf8'));
  for(const file of ['ocean.html','ocean.min.html']){
    const html=await readFile(new URL(file,root),'utf8');
    for(const mime of ['audio/mpeg','model/gltf-binary','image/webp','image/png'])
      assert.ok(html.includes('data:'+mime+';base64,'),file+' includes '+mime);
    assert.ok(!/href="assets\/[^"\s]+\.[a-f0-9]{16}\./.test(html),'web-only preloads do not leak into offline downloads');
    for(const source of Object.keys(manifest)){
      // Close-up forest geometry, wind weight tables, GPU meadow grass streams, the living board and the people's
      // continuum bodies are fetched when wanted: megabytes a downloaded page starts and sails without.
      if(/^assets\/crew\/(continuum|wardrobe)\/[a-z-]+\/|^assets\/crew\/hair-continuum\/.*\.gz$|^assets\/city-continuum\/.*\.gz$|^assets\/mobile-continuum\/crew\/|^assets\/mobile-continuum\/([^/]+-(forest|meadow)|vineyard|city|hair)\/.*\.gz$|^assets\/forest-scenery\/(saba|subtropical|portugal|northern)\/continuum\/.*\.gz$|^assets\/vineyard-continuum\/.*\.(gz|png|webp)$|^assets\/marine-flora\/.*\.(gz|webp)$|^assets\/forest-scenery\/(saba|portugal)\/clusters\/(vertices|indices)\.bin\.gz$|^assets\/forest-scenery\/(saba|subtropical|portugal)\/wind\/weights\.bin\.gz$|\/surfaces\/.*\.gz$|^assets\/boards\/[^/]+\.(world|json)$|^assets\/board\/(game|runtime)\.js$/.test(source)){
        assert.ok(html.includes('https://sixcailloux.com/waterworld/'+manifest[source].url),file+' uses exact optional close-up geometry');continue;
      }
      const bytes=await readFile(new URL(source,root));
      assert.ok(html.includes(';base64,'+bytes.toString('base64')),file+' embeds exact bytes: '+source);
    }
  }
});

// The published page opens on deck by writing boat=1 into a bare address. The game must still know the address was
// bare, or a captain returning to a saved voyage is told the visit is a scene of its own and never asked to continue.
test('the published page keeps word of a bare address before it writes into it, and the game asks by that word',async()=>{
  const html=await readFile(new URL('docs/index.html',root),'utf8');
  const appMatch=html.match(/<script type="module" src="(assets\/app\.[0-9a-f]{16}\.js)"><\/script>/);
  const appJs=appMatch?await readFile(new URL('docs/'+appMatch[1],root),'utf8'):html;
  const kept=html.indexOf('window.oceanOpenedBare=!siteURL.search'),written=html.indexOf('siteURL.searchParams.set("boat","1")'),game=html.indexOf('<script type="module"');
  assert.ok(kept>0&&kept<written,'what the address was is kept before it is written to');
  assert.ok(written<game,'and both come before the game reads the address');
  assert.match(appJs,/window\.oceanOpenedBare\?\?/,'the game asks by it, and by the address itself where the page was not published');
});
