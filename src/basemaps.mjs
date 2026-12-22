export function basemapStyle(name){
 if(name==='esri-public'){
  return {version:8,glyphs:CONTOUR_GLYPHS,sources:{
    'esri-world':{type:'raster',tiles:['esri-world://{z}/{y}/{x}'],tileSize:256,maxzoom:19,attribution:'<a href="https://goto.arcgisonline.com/maps/World_Imagery">'+ESRI_CREDIT+'</a>'}
  },layers:[{id:'world-imagery',type:'raster',source:'esri-world'}]};
 }
 if(name!=='satellite'){
  if(!['liberty','positron','dark'].includes(name))throw new Error('Unknown basemap');
  return 'https://tiles.openfreemap.org/styles/'+name;
 }
 return {version:8,glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',sources:{'satellite-imagery':{type:'raster',tiles:['https://tiles.mapterhorn.com/imagery/{z}/{x}/{y}.webp'],tileSize:512,maxzoom:13,attribution:'<a href="https://mapterhorn.com/attribution/" target="_blank" rel="noopener">Mapterhorn · Copernicus imagery sources</a>'}},layers:[{id:'satellite-background',type:'background',paint:{'background-color':'#17232a'}},{id:'satellite-imagery',type:'raster',source:'satellite-imagery',paint:{'raster-resampling':'linear'}}]};
}

const WORLD_IMAGERY='https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/';
// Zoom levels up to this one are expected everywhere, so a failure there is a real error.
const WORLD_IMAGERY_BASE_ZOOM=13;
// MapLibre protocol for World Imagery. blankTile=false replaces the "Map data not yet available"
// picture with a 404, but that 404 has no CORS header and reaches the page as a network error.
// Report it as 404 so MapLibre shows the parent tile. In a real outage the parents fail too.
export async function worldImageryTile({url},{signal},fetcher=fetch){
 const path=url.slice('esri-world://'.length);
 const missing=()=>Object.assign(new Error('No imagery at this zoom'),{status:404});
 const deep=Number(path.split('/')[0])>WORLD_IMAGERY_BASE_ZOOM;
 let response;
 try{response=await fetcher(WORLD_IMAGERY+path+'?blankTile=false',{signal})}
 catch(e){if(deep&&!signal.aborted)throw missing();throw e}
 if(response.status===404&&deep)throw missing();
 if(!response.ok)throw new Error('Esri World Imagery HTTP '+response.status);
 return {data:await response.arrayBuffer()};
}

const ESRI_STYLE='https://basemapstyles-api.arcgis.com/arcgis/rest/services/styles/v2/styles/arcgis/imagery/standard';
const ESRI_CREDIT='Powered by Esri · Esri, Vantor, Earthstar Geographics and the GIS User Community';
const CONTOUR_GLYPHS='https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

// The API echoes scoped access tokens into its own resource URLs by default.
export async function loadEsriStyle(key,fetcher=fetch){
 if(!key?.trim())throw new Error('An ArcGIS API key is required.');
 let response;
 try{response=await fetcher(ESRI_STYLE,{headers:{Authorization:'Bearer '+key.trim()},cache:'no-store'})}
 catch{throw new Error('Could not reach ArcGIS. Check your connection.')}
 if(!response.ok)throw new Error('ArcGIS rejected the request (HTTP '+response.status+'). Check the API key, privileges and usage limits.');
 let style;
 try{style=await response.json()}catch{throw new Error('Invalid response from ArcGIS.')}
 if(style?.version!==8||!style.sources||!Array.isArray(style.layers))throw new Error('ArcGIS returned no usable imagery style. Check the API key and Basemaps privilege.');
 const raster=Object.values(style.sources).filter(source=>source.type==='raster');
 if(!raster.length)throw new Error('ArcGIS did not return a raster imagery source.');
 for(const source of raster)source.attribution=[source.attribution,ESRI_CREDIT].filter(Boolean).join(' · ');
 // Imagery Standard has no labels; the existing local DEM contour labels use this font.
 style.glyphs=CONTOUR_GLYPHS;
 return style;
}
