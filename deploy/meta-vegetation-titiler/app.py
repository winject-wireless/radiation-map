"""TiTiler for the Meta / WRI CHMv2 canopy height COGs, for the radiation map.

Only /cog/tiles/... and /healthz are served, and only for files in the public
Meta bucket, so this cannot be used to read other URLs. Browsers cannot read the
bucket directly because it sends no CORS headers. nginx adds them here.
"""
import re
from urllib.parse import parse_qsl, urlencode

from fastapi import FastAPI, HTTPException, Query
from rasterio.errors import RasterioIOError
from starlette.responses import JSONResponse
from titiler.core.errors import DEFAULT_STATUS_CODES, add_exception_handlers
from titiler.core.factory import TilerFactory

CHM_FILE = re.compile(
    r"https://dataforgood-fb-data\.s3\.amazonaws\.com/forests/v2/global/"
    r"dinov3_global_chm_v2_ml3_10m_p95/chm/[0-3]{7}\.tif"
)


def meta_canopy_file(url: str = Query(..., description="Meta CHMv2 COG URL")) -> str:
    if not CHM_FILE.fullmatch(url):
        raise HTTPException(status_code=403, detail="Only Meta CHMv2 files are served")
    return url


app = FastAPI(
    title="Meta vegetation TiTiler",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)
cog = TilerFactory(
    path_dependency=meta_canopy_file,
    router_prefix="/cog",
    add_preview=False,
    add_part=False,
    add_viewer=False,
)
# Tiles only, no statistics, previews or metadata.
cog.router.routes = [
    r for r in cog.router.routes if "/{z}/{x}/{y}" in r.path and r.path.startswith("/tiles/")
]
app.include_router(cog.router, prefix="/cog")
add_exception_handlers(app, DEFAULT_STATUS_CODES)


@app.exception_handler(RasterioIOError)
def read_error(request, exc):
    """Open ocean has no file. Answer 404 so nginx can cache it, not a 500."""
    missing = "response code: 404" in str(exc)
    return JSONResponse({"detail": str(exc)}, status_code=404 if missing else 500)


@app.middleware("http")
async def tilesize_to_scale(request, call_next):
    """Older TiTiler servers (titiler.xyz) take tilesize=512, TiTiler 1.x takes scale=2."""
    query = parse_qsl(request.url.query, keep_blank_values=True)
    sizes = [v for k, v in query if k == "tilesize"]
    if sizes:
        if sizes[-1] not in ("256", "512", "1024"):
            return JSONResponse({"detail": "tilesize must be 256, 512 or 1024"}, status_code=400)
        size = int(sizes[-1])
        query = [(k, v) for k, v in query if k not in ("tilesize", "scale")]
        query.append(("scale", str(size // 256)))
        request.scope["query_string"] = urlencode(query).encode()
    return await call_next(request)


@app.get("/healthz")
def healthz():
    return {"ok": True}
