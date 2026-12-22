import {test} from 'node:test';
import assert from 'node:assert/strict';
import {basemapStyle,loadEsriStyle} from '../src/basemaps.mjs';
test('Mapterhorn is a separate keyless 10 m raster basemap',()=>{
 const style=basemapStyle('satellite');
 assert.equal(style.sources['satellite-imagery'].maxzoom,13);
 assert.match(style.sources['satellite-imagery'].tiles[0],/tiles\.mapterhorn\.com\/imagery/);
 assert.match(basemapStyle('liberty'),/openfreemap\.org\/styles\/liberty$/);
 assert.throws(()=>basemapStyle('esri'),/Unknown basemap/);
});
test('Esri uses the official authenticated imagery style and preserves provider credits',async()=>{
 const image={type:'raster',tiles:['https://example.com/{z}/{x}/{y}.jpg'],attribution:'Provider credit'};
 const style=await loadEsriStyle('test-key',async(url,options)=>{
  assert.match(url,/basemapstyles-api\.arcgis\.com.*imagery\/standard$/);
  assert.equal(options.headers.Authorization,'Bearer test-key');
  assert.equal(options.cache,'no-store');
  return {ok:true,json:async()=>({version:8,sources:{imagery:image},layers:[{id:'imagery',type:'raster',source:'imagery'}]})};
 });
 assert.match(style.sources.imagery.attribution,/Provider credit.*Powered by Esri/);
 assert.match(style.glyphs,/openfreemap/);
});
test('missing or rejected credentials fail safely',async()=>{
 await assert.rejects(()=>loadEsriStyle(''),/API key is required/);
 await assert.rejects(()=>loadEsriStyle('bad-key',async()=>({ok:false,status:401})),/HTTP 401/);
 await assert.rejects(()=>loadEsriStyle('test-key',async()=>({ok:true,json:async()=>({error:{code:498}})})),/no usable imagery/);
});
