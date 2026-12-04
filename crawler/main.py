"""
Sardesk — crawler service (Crawl4AI + FastAPI), deployed on Railway/Render.

Endpoints (Bearer = Supabase user JWT verified against Supabase Auth, or CRAWLER_SECRET for system calls).
Every endpoint with a client_id checks, server side, that the user can access that client (database function
wa_can_access_client: owner/admin of the client's organization, or collaborator with the client assigned).
  POST /map    {client_id, url}            → discovers every URL of the site (sitemap + link discovery), no content download
  POST /crawl  {client_id, urls: [...]}    → background job: fetch → markdown → chunk (heading hierarchy + anchors) → embed → Supabase
  POST /recrawl {client_id}                → incremental re-crawl of one client now (same flow as the automatic one)
  POST /recrawl/scheduled                  → called by pg_cron (Bearer CRAWLER_SECRET): inside the night window, re-crawls clients whose frequency is due
  (an internal scheduler does the same every 10 minutes and resumes jobs interrupted by a restart, from the last batch)
  GET  /health

Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OPENAI_API_KEY, CRAWLER_SECRET (optional shared secret), PORT
     optional: CRAWL_CONCURRENCY (4), CRAWL_BATCH_SIZE (40), RECRAWL_TZ (Europe/Rome), RECRAWL_WINDOW (1-6 = 01:00-06:00),
               RECRAWL_SCHEDULER (on|off), MAP_MAX_PAGES (20000)
"""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import os
import sys
from collections import Counter
from types import SimpleNamespace
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qsl, unquote, urlencode, urldefrag, urljoin, urlparse, urlunparse
from xml.etree import ElementTree as ET

import httpx
from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from chunking import CHUNKER_VERSION, chunk_markdown, slugify

logging.basicConfig(level=logging.INFO, stream=sys.stdout, format="%(asctime)s %(levelname)s [crawler] %(message)s", force=True)
log = logging.getLogger("crawler")

_QUOTES = "\"'`"


def env(name: str, default: str = "") -> str:
    """Reads an env var stripping whitespace, newlines and surrounding quotes (common copy/paste mistakes)."""
    v = os.environ.get(name)
    if v is None:
        return default
    v = v.strip()
    while v and (v[0] in _QUOTES or v[-1] in _QUOTES):
        v = v.strip(_QUOTES).strip()
    return v


SUPABASE_URL = env("SUPABASE_URL").rstrip("/")
SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY")
OPENAI_KEY = env("OPENAI_API_KEY")
CRAWLER_SECRET = env("CRAWLER_SECRET")
CONCURRENCY = int(env("CRAWL_CONCURRENCY") or "4")
MAP_MAX_PAGES = int(env("MAP_MAX_PAGES") or "20000")  # safety cap for discovery only (no page limit for crawling)


def log_env_diagnostics() -> None:
    """Logs which variables are configured, never their values (only the OpenAI key prefix and length)."""
    for name in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "OPENAI_API_KEY", "CRAWLER_SECRET", "CRAWL_CONCURRENCY", "MAP_MAX_PAGES", "PORT",
                 "CRAWL_BATCH_SIZE", "RECRAWL_TZ", "RECRAWL_WINDOW", "RECRAWL_SCHEDULER"):
        raw = os.environ.get(name)
        if raw is None:
            log.info("env %s: MISSING", name)
            continue
        cleaned = env(name)
        log.info("env %s: present%s%s", name, "" if cleaned else " but EMPTY",
                 " (cleaned spaces/newlines/quotes)" if cleaned != raw else "")
    if OPENAI_KEY:
        log.info("env OPENAI_API_KEY: prefix=%r length=%d", OPENAI_KEY[:7], len(OPENAI_KEY))
    log.info("config: concurrency=%d map_max_pages=%d", CONCURRENCY, MAP_MAX_PAGES)


log_env_diagnostics()
if not SUPABASE_URL or not SERVICE_KEY:
    raise RuntimeError("SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY sono obbligatorie")

app = FastAPI(title="Sardesk crawler")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

SB_HEADERS = {"apikey": SERVICE_KEY, "Authorization": f"Bearer {SERVICE_KEY}", "Content-Type": "application/json"}


# ----------------------------------------------------------------------------- auth
async def require_auth(authorization: str = Header(default="")):
    """System call (CRAWLER_SECRET) or a valid Supabase user JWT. Client access is checked per endpoint."""
    token = authorization.replace("Bearer ", "").strip()
    if not token:
        raise HTTPException(401, "Token mancante")
    if CRAWLER_SECRET and token == CRAWLER_SECRET:
        return {"service": True}
    async with httpx.AsyncClient(timeout=15) as c:
        r = await c.get(f"{SUPABASE_URL}/auth/v1/user", headers={"apikey": SERVICE_KEY, "Authorization": f"Bearer {token}"})
    if r.status_code != 200 or not r.json().get("id"):
        raise HTTPException(401, "Non autorizzato")
    return {"service": False, "token": token, "id": r.json()["id"]}


async def require_system(auth=Depends(require_auth)):
    """Scheduler only (pg_cron with CRAWLER_SECRET)."""
    if not auth.get("service"):
        raise HTTPException(403, "Riservato al sistema")
    return auth


async def check_client_access(auth: dict, client_id: str) -> None:
    """Asks the database as the calling user (their JWT): owner/admin of the client's org, or collaborator with it assigned."""
    if auth.get("service"):
        return
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", client_id or ""):
        raise HTTPException(400, "client_id non valido")
    async with httpx.AsyncClient(timeout=15) as c:
        r = await c.post(f"{SUPABASE_URL}/rest/v1/rpc/wa_can_access_client",
                         headers={"apikey": SERVICE_KEY, "Authorization": f"Bearer {auth['token']}", "Content-Type": "application/json"},
                         json={"p_client": client_id})
    if r.status_code != 200:
        log.error("access check failed (%s): %s", r.status_code, r.text[:200])
        raise HTTPException(500, "Controllo accessi non disponibile: esegui la migrazione 0006_organizations.sql")
    if r.json() is not True:
        raise HTTPException(403, "Non hai accesso a questo cliente")


# ----------------------------------------------------------------------------- supabase helpers
async def sb(method: str, path: str, *, json: Any = None, params: dict | None = None, prefer: str | None = None) -> Any:
    headers = dict(SB_HEADERS)
    if prefer:
        headers["Prefer"] = prefer
    async with httpx.AsyncClient(timeout=60) as c:
        r = await c.request(method, f"{SUPABASE_URL}/rest/v1/{path}", headers=headers, json=json, params=params)
    if r.status_code >= 300:
        raise RuntimeError(f"Supabase {r.status_code}: {r.text[:300]}")
    return r.json() if r.text else None


async def get_client(client_id: str) -> dict:
    rows = await sb("GET", "wa_clients", params={"id": f"eq.{client_id}", "select": "*"})
    if not rows:
        raise HTTPException(404, "Cliente non trovato")
    return rows[0]


# ----------------------------------------------------------------------------- embeddings
async def embed(texts: list[str]) -> list[list[float]]:
    if not OPENAI_KEY:
        raise RuntimeError("OPENAI_API_KEY mancante")
    out: list[list[float]] = []
    async with httpx.AsyncClient(timeout=120) as c:
        for i in range(0, len(texts), 64):
            batch = [t[:8000] for t in texts[i : i + 64]]
            last_err = ""
            for attempt in range(4):
                r = await c.post(
                    "https://api.openai.com/v1/embeddings",
                    headers={"Authorization": f"Bearer {OPENAI_KEY}"},
                    json={"model": "text-embedding-3-small", "input": batch},
                )
                if r.status_code < 300:
                    out.extend(d["embedding"] for d in r.json()["data"])
                    break
                last_err = openai_error(r)
                log.warning("OpenAI embeddings failed (attempt %d/4): %s", attempt + 1, last_err)
                if r.status_code == 429 or r.status_code >= 500:
                    await asyncio.sleep(2 * (attempt + 1))
                    continue
                raise RuntimeError(last_err)
            else:
                raise RuntimeError(f"Embedding API non disponibile: {last_err}")
    return out


def openai_error(r: httpx.Response) -> str:
    """Readable error from an OpenAI response body (message + code), not just the HTTP status."""
    msg = code = None
    try:
        err = (r.json() or {}).get("error") or {}
        if isinstance(err, dict):
            msg, code = err.get("message"), err.get("code") or err.get("type")
        else:
            msg = str(err)
    except Exception:
        msg = (r.text or "").strip()[:300] or None
    out = f"OpenAI {r.status_code}"
    if code:
        out += f" [{code}]"
    if msg:
        out += f" {str(msg)[:400]}"
    return out


# ----------------------------------------------------------------------------- patterns
def _pattern_re(p: str) -> re.Pattern:
    return re.compile("^" + re.escape(p).replace(r"\*", ".*"), re.I)


def allowed_by_rules(url: str, include: list[str], exclude: list[str]) -> bool:
    path = urlparse(url).path or "/"

    def match(p: str) -> bool:
        return bool(_pattern_re(p).match(path if p.startswith("/") else url))

    if any(match(p) for p in exclude):
        return False
    if include and not any(match(p) for p in include):
        return False
    return True


SKIP_EXT = re.compile(r"\.(png|jpe?g|gif|svg|webp|ico|css|js|mjs|json|xml|zip|rar|7z|gz|mp4|mp3|wav|avi|mov|woff2?|ttf|eot|pdf|docx?|xlsx?|pptx?)(\?.*)?$", re.I)
# never pages at all: dropped silently
SKIP_PATH = re.compile(r"/(wp-json|cdn-cgi)(/|$)", re.I)

# Service / tracking / account pages: excluded by default (mapping, crawl, re-crawl) and shown in the dashboard with the
# reason. An include rule that matches the URL forces it back in; a URL picked by hand in "Scopri & crawla" is crawled.
SERVICE_PARAMS = {
    "action": "azione di servizio (?action=)", "endpoint": "endpoint tecnico (?endpoint=)", "view_in_browser": "newsletter vista nel browser",
    "mailpoet_page": "pagina di MailPoet (newsletter)", "mailpoet_router": "pagina di MailPoet (newsletter)", "replytocom": "risposta ai commenti",
    "s": "ricerca interna del sito", "preview": "anteprima di bozza", "preview_id": "anteprima di bozza", "share": "link di condivisione",
    "print": "versione da stampare", "add-to-cart": "aggiunta al carrello", "add_to_cart": "aggiunta al carrello", "wc-ajax": "chiamata tecnica WooCommerce",
    "doing_wp_cron": "processo tecnico WordPress", "unapproved": "commento non approvato", "moderation-hash": "commento non approvato",
}
SERVICE_PATH = [
    (re.compile(r"/(wp-login\.php|wp-admin|xmlrpc\.php)(/|$)", re.I), "accesso / amministrazione WordPress"),
    (re.compile(r"/(feed|rss|atom)(/|$)|/comments/feed(/|$)", re.I), "feed RSS"),
    (re.compile(r"/(cart|carrello|basket|warenkorb|panier)(/|$)", re.I), "carrello"),
    (re.compile(r"/(checkout|cassa|kasse|commande)(/|$)", re.I), "pagamento (checkout)"),
    (re.compile(r"/(my-account|mio-account|il-mio-account|account|mon-compte|mein-konto)(/|$)", re.I), "area account"),
    (re.compile(r"/(login|logout|signin|sign-in|accedi|registrati|register|lost-password|password-dimenticata)(/|$)", re.I), "pagina di accesso"),
    (re.compile(r"/(trackback|embed)/?$", re.I), "pagina tecnica WordPress"),
    (re.compile(r"/(print|stampa)(/|$)", re.I), "versione da stampare"),
    (re.compile(r"/(view-in-browser|view_in_browser|mailpoet)(/|$)", re.I), "newsletter vista nel browser"),
]


def auto_exclusion(url: str) -> str | None:
    """Why a URL is a service / tracking page excluded by default (None = a normal page)."""
    try:
        p = urlparse(url)
    except Exception:
        return None
    for k, _ in parse_qsl(p.query, keep_blank_values=True):
        reason = SERVICE_PARAMS.get(k.lower())
        if reason:
            return reason
    for rx, reason in SERVICE_PATH:
        if rx.search(p.path or "/"):
            return reason
    return None


def forced_by_rules(url: str, include: list[str]) -> bool:
    """An explicit include rule matching the URL overrides the automatic exclusions."""
    path = urlparse(url).path or "/"
    return any(_pattern_re(p).match(path if p.startswith("/") else url) for p in include or [])


def excluded_reason(url: str, include: list[str]) -> str | None:
    r = auto_exclusion(url)
    return None if r is None or forced_by_rules(url, include) else r


# tracking / session params that never change the content of a page
TRACKING_PARAM = re.compile(
    r"^(utm_\w*|_gl|_ga|_gac|_hsenc|_hsmi|__hs\w*|hsctatracking|gclid|gclsrc|dclid|gbraid|wbraid|fbclid|msclkid|yclid|"
    r"mc_cid|mc_eid|igshid|srsltid|_kx|ref|ref_src|referrer|sessionid|phpsessid|jsessionid|replytocom)$",
    re.I,
)
# characters that never appear in a clean URL (spaces, quotes, broken HTML like `/" target=`)
DIRTY_URL = re.compile(r"[\s\"'<>{}|\\^`]")
# "www.site.it/fr/offres" or "site.it/page" written without scheme
DOMAIN_LIKE = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?::\d+)?(?:[/?#]|$)", re.I)
HAS_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)


def _bare_host(h: str | None) -> str:
    return (h or "").lower().split(":")[0].removeprefix("www.")


def normalize(url: str, base: str, site: str | None = None) -> str | None:
    """Cleans a URL found in a sitemap/href/canonical. With `site`, same-site URLs get the site's scheme+host
    (so http/https and www/non-www variants collapse into one URL)."""
    try:
        raw = (url or "").strip()
        if not raw or DIRTY_URL.search(raw):
            return None
        # "www.hotel.it/fr/offres" in an href is an absolute URL written without scheme, not a relative path
        if not raw.startswith(("/", ".", "?", "#")) and not raw.lower().startswith(("http://", "https://")):
            host_part = re.split(r"[/?#]", raw, maxsplit=1)[0].lower()
            site_host = _bare_host(urlparse(site or base).hostname)
            if DOMAIN_LIKE.match(raw) and (host_part.startswith("www.") or _bare_host(host_part) == site_host):
                raw = "https://" + raw
            elif HAS_SCHEME.match(raw) and not raw.lower().startswith(("http:", "https:")):
                return None  # mailto:, tel:, javascript:, data:, …
        u, _ = urldefrag(urljoin(base, raw))
        p = urlparse(u)
        if p.scheme not in ("http", "https") or not p.hostname:
            return None
        if DIRTY_URL.search(unquote(p.path)) or DIRTY_URL.search(unquote(p.query)):
            return None  # encoded spaces/quotes: "%20target=" and similar garbage
        if SKIP_EXT.search(p.path) or SKIP_PATH.search(p.path):
            return None
        scheme, host = p.scheme, p.hostname.lower()
        port = f":{p.port}" if p.port and p.port not in (80, 443) else ""
        if site and same_site(u, site):
            sp = urlparse(site)
            scheme, host, port = sp.scheme or scheme, (sp.hostname or host).lower(), f":{sp.port}" if sp.port and sp.port not in (80, 443) else ""
        q = urlencode(sorted((k, v) for k, v in parse_qsl(p.query, keep_blank_values=False) if not TRACKING_PARAM.match(k)), doseq=True)
        path = re.sub(r"/{2,}", "/", p.path or "/")
        if path != "/":
            path = path.rstrip("/") or "/"
        return urlunparse((scheme, host + port, path, "", q, ""))
    except Exception:
        return None


def same_site(u: str, root: str) -> bool:
    return _bare_host(urlparse(u).hostname) == _bare_host(urlparse(root).hostname)


def canonical_url(html: str, page_url: str) -> str | None:
    """Same-site <link rel="canonical"> of a page, normalized; None if missing or unusable."""
    if not html:
        return None
    try:
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html, "html.parser")
        for link in soup.find_all("link", href=True):
            rel = link.get("rel") or []
            rel = rel if isinstance(rel, list) else str(rel).split()
            if "canonical" not in [r.lower() for r in rel]:
                continue
            c = normalize(link["href"], page_url, site=page_url)
            if not c or not same_site(c, page_url):
                return None
            # misconfigured sites point every page's canonical to the homepage: ignore that
            if urlparse(c).path in ("", "/") and urlparse(page_url).path not in ("", "/"):
                return None
            return c
    except Exception:
        return None
    return None


NOT_FOUND_TITLE = re.compile(
    r"\b404\b|not\s+found|page\s+introuvable|introuvable|non\s+trouv[ée]e|pagina\s+non\s+(?:trovata|esistente|disponibile)|"
    r"nicht\s+gefunden|seite\s+existiert\s+nicht|p[áa]gina\s+no\s+encontrada|no\s+encontrad[ao]|niet\s+gevonden|error\s+404",
    re.I,
)
NOT_FOUND_BODY = re.compile(
    r"\b(?:error|errore|fehler|erreur)\s*404\b|\b404\b\s*[-–:|]?\s*(?:page|pagina|seite|not|non|nicht)|page\s+not\s+found|"
    r"the\s+page\s+you\s+(?:are|were)\s+looking\s+for|pagina\s+non\s+(?:trovata|esistente)|la\s+pagina\s+(?:che\s+)?(?:stai\s+)?cerca\w*\s+non|"
    r"seite\s+(?:wurde\s+)?nicht\s+gefunden|page\s+introuvable|page\s+non\s+trouv[ée]e|p[áa]gina\s+no\s+encontrada",
    re.I,
)


def looks_not_found(title: str, md: str, status_code: int | None) -> str | None:
    """Detects real and 'soft' 404 pages (HTTP 200 with a 'page not found' template). Returns a reason or None."""
    if status_code in (404, 410):
        return f"Pagina non trovata (HTTP {status_code})"
    if title and NOT_FOUND_TITLE.search(title):
        return f"Pagina non trovata (titolo: {title[:80]})"
    text = (md or "").strip()
    # only short pages: a long article that merely mentions "404" is not an error page
    if text and len(text.split()) < 250 and NOT_FOUND_BODY.search(text[:1500]):
        return "Pagina non trovata (contenuto da pagina 404)"
    return None


# ----------------------------------------------------------------------------- MAP (discovery)
class MapReq(BaseModel):
    client_id: str
    url: str


async def fetch_sitemap_urls(root: str, client: httpx.AsyncClient) -> set[str]:
    found: set[str] = set()
    candidates = [urljoin(root, "/sitemap.xml"), urljoin(root, "/sitemap_index.xml"), urljoin(root, "/sitemap-index.xml"), urljoin(root, "/wp-sitemap.xml")]
    try:
        r = await client.get(urljoin(root, "/robots.txt"))
        if r.status_code == 200:
            candidates += [l.split(":", 1)[1].strip() for l in r.text.splitlines() if l.lower().startswith("sitemap:")]
    except Exception:
        pass
    seen: set[str] = set()

    async def parse(sm: str, depth: int = 0):
        if sm in seen or depth > 3 or len(found) > MAP_MAX_PAGES:
            return
        seen.add(sm)
        try:
            r = await client.get(sm)
            if r.status_code != 200 or "xml" not in r.headers.get("content-type", "") and not r.text.lstrip().startswith("<?xml"):
                return
            tree = ET.fromstring(r.content)
        except Exception:
            return
        ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9"}
        for loc in tree.findall(".//s:sitemap/s:loc", ns):
            await parse(loc.text.strip(), depth + 1)
        for loc in tree.findall(".//s:url/s:loc", ns):
            u = normalize(loc.text or "", root, site=root)
            if u and same_site(u, root):
                found.add(u)

    for c in candidates:
        await parse(c)
    return found


async def discover_links(root: str, client: httpx.AsyncClient, seed: set[str]) -> set[str]:
    """BFS over internal links (HTML only, HEAD-less). Stops at MAP_MAX_PAGES."""
    from bs4 import BeautifulSoup

    found: set[str] = set(seed)
    queue: list[str] = [normalize(root, root, site=root) or root] + [u for u in seed][:500]
    visited: set[str] = set()
    sem = asyncio.Semaphore(8)

    async def visit(u: str):
        async with sem:
            try:
                r = await client.get(u, follow_redirects=True)
                if r.status_code != 200 or "text/html" not in r.headers.get("content-type", ""):
                    return []
                soup = BeautifulSoup(r.text, "html.parser")
                out = []
                for a in soup.find_all("a", href=True):
                    n = normalize(a["href"], str(r.url), site=root)
                    if n and same_site(n, root):
                        out.append(n)
                return out
            except Exception:
                return []

    while queue and len(found) < MAP_MAX_PAGES:
        batch, queue = queue[:32], queue[32:]
        batch = [u for u in batch if u not in visited]
        visited.update(batch)
        results = await asyncio.gather(*(visit(u) for u in batch))
        for links in results:
            for l in links:
                if l not in found:
                    found.add(l)
                    if not auto_exclusion(l):  # listed (and flagged) but never visited: no ?action=… requests
                        queue.append(l)
    return found


async def map_urls(root: str) -> tuple[str, list[str]]:
    """Discovers every URL of a site (sitemap + internal links). Returns (resolved root, sorted URLs)."""
    root, sitemap = await sitemap_seeds(root)
    async with httpx.AsyncClient(timeout=20, headers={"User-Agent": "WISI-Assistant-Crawler/1.0"}) as c:
        urls = await discover_links(root, c, set(sitemap))
    return root, sorted(urls)


def client_rules(client: dict) -> tuple[list[str], list[str]]:
    return client.get("include_patterns") or [], client.get("exclude_patterns") or []


@app.post("/map")
async def map_site(req: MapReq, auth=Depends(require_auth)):
    await check_client_access(auth, req.client_id)
    client = await get_client(req.client_id)
    await sb("PATCH", "wa_clients", params={"id": f"eq.{req.client_id}"}, json={"status": "mapping"})
    try:
        _, urls = await map_urls(req.url)
        # All URLs are returned; the dashboard shows which ones are excluded by the saved rules
        # (so the admin can see what is being filtered and adjust the rules).
        inc, exc = client_rules(client)
        auto = {u: r for u in urls if (r := excluded_reason(u, inc))}
        return {"urls": urls, "count": len(urls), "excluded": sum(1 for u in urls if not allowed_by_rules(u, inc, exc)),
                "auto_excluded": auto}
    finally:
        prev = client["status"] if client["status"] != "mapping" else "new"
        await sb("PATCH", "wa_clients", params={"id": f"eq.{req.client_id}"}, json={"status": prev})


# ----------------------------------------------------------------------------- CRAWL
class CrawlReq(BaseModel):
    client_id: str
    urls: list[str]


ACTIVE_JOB = "in.(queued,mapping,running)"
# columns added by later migrations (0003, 0015): if one is missing, only that column is dropped from the update
EXT_JOB_FIELDS = {"trigger", "mapped_count", "new_count", "updated_count", "unchanged_count", "removed_count", "summary",
                  "heartbeat_at", "empty_count", "resumed_count", "duration_s"}
EXT_CLIENT_FIELDS = {"last_recrawl_at", "last_recrawl_status", "last_recrawl_error", "last_recrawl_job_id"}

# Long crawls run in batches: after each batch the queue position and the counters are saved (wa_crawl_job_state), so a
# restart of the service (deploy, crash, out of memory) resumes from the last batch instead of starting over or stopping.
BATCH_SIZE = max(5, int(env("CRAWL_BATCH_SIZE") or "40"))
STALE_AFTER = timedelta(minutes=3)   # a job without heartbeat for this long belongs to a process that is gone
MAX_RESUMES = 8
_running_jobs: set[str] = set()      # jobs this process is working on
_tasks: set[asyncio.Task] = set()    # background tasks (kept referenced until they finish)


def spawn(coro) -> None:
    t = asyncio.create_task(coro)
    _tasks.add(t)
    t.add_done_callback(_tasks.discard)
_state_table = True                  # False when migration 0015 is missing (no resume, everything else works)


async def sb_patch_tolerant(table: str, row_id: str, fields: dict, ext: set[str]) -> None:
    fields = dict(fields)
    for _ in range(len(ext) + 1):
        try:
            await sb("PATCH", table, params={"id": f"eq.{row_id}"}, json=fields)
            return
        except RuntimeError as e:
            msg = str(e)
            m = re.search(r"'(\w+)' column", msg)
            col = m.group(1) if m else None
            if col in fields and col in ext:
                log.warning("%s: column %s missing (apply the latest migrations)", table, col)
                fields.pop(col)
            else:
                base = {k: v for k, v in fields.items() if k not in ext}
                if base == fields or ("column" not in msg.lower() and "PGRST204" not in msg):
                    raise
                log.warning("%s: extended columns missing (apply the latest migrations): %s", table, msg[:200])
                fields = base
            if not fields:
                return


async def patch_job(job_id: str, fields: dict) -> None:
    await sb_patch_tolerant("wa_crawl_jobs", job_id, fields, EXT_JOB_FIELDS)


async def patch_client(cid: str, fields: dict) -> None:
    await sb_patch_tolerant("wa_clients", cid, fields, EXT_CLIENT_FIELDS)


async def create_job(cid: str, status: str, total: int, trigger: str) -> dict:
    row = {"client_id": cid, "status": status, "total_count": total, "trigger": trigger}
    try:
        return (await sb("POST", "wa_crawl_jobs", json=row, prefer="return=representation"))[0]
    except RuntimeError as e:
        if "trigger" not in str(e):
            raise
        row.pop("trigger")
        return (await sb("POST", "wa_crawl_jobs", json=row, prefer="return=representation"))[0]


async def sb_all(path: str, params: dict, page: int = 1000) -> list[dict]:
    """Every row (PostgREST returns at most ~1000 rows per request: large sites have more pages than that)."""
    out: list[dict] = []
    while True:
        rows = await sb("GET", path, params={**params, "order": "id", "limit": str(page), "offset": str(len(out))}) or []
        out.extend(rows)
        if not rows:
            return out


async def save_state(job_id: str, plan: dict) -> None:
    global _state_table
    if not _state_table:
        return
    try:
        await sb("POST", "wa_crawl_job_state", params={"on_conflict": "job_id"}, json={"job_id": job_id, "plan": plan, "updated_at": now()},
                 prefer="resolution=merge-duplicates,return=minimal")
    except RuntimeError as e:
        if "wa_crawl_job_state" in str(e) or "PGRST205" in str(e) or "42P01" in str(e):
            _state_table = False
            log.warning("wa_crawl_job_state missing (apply migration 0015_incremental_recrawl.sql): crawls work but cannot resume after a restart")
        else:
            log.warning("could not save crawl state job=%s: %s", job_id, e)


async def load_state(job_id: str) -> dict | None:
    try:
        rows = await sb("GET", "wa_crawl_job_state", params={"job_id": f"eq.{job_id}", "select": "plan"})
    except RuntimeError:
        return None
    return rows[0]["plan"] if rows else None


async def drop_state(job_id: str) -> None:
    if _state_table:
        with contextlib.suppress(Exception):
            await sb("DELETE", "wa_crawl_job_state", params={"job_id": f"eq.{job_id}"})


def new_plan(trigger: str, urls: list[str], *, prev_status: str, discover: bool = False, root: str | None = None,
             unlinked: set[str] | None = None, probe: list[str] | None = None, indexed_before: int = 0) -> dict:
    """Everything a job needs to continue after a restart. `discover`: links found on crawled pages join the queue
    (re-crawl). `unlinked`: known pages not (yet) seen in the sitemap or in any link. `probe`: fetched only to read
    their links (the home page when the rules exclude it)."""
    return {"v": 1, "trigger": trigger, "discover": discover, "root": root, "queue": list(dict.fromkeys(urls)), "next": 0,
            "unlinked": sorted(unlinked or []), "probe": list(probe or []), "canonical": {}, "gone": [], "counts": {}, "reasons": {},
            "done": 0, "errors": 0, "elapsed": 0.0, "prev_status": prev_status, "indexed_before": indexed_before}


@app.post("/crawl")
async def crawl(req: CrawlReq, bg: BackgroundTasks, auth=Depends(require_auth)):
    await check_client_access(auth, req.client_id)
    client = await get_client(req.client_id)
    urls = sorted({u for u in req.urls if u.startswith("http")})  # never manual content (wisi://…)
    if not urls:
        raise HTTPException(400, "Nessun URL")
    running = await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{req.client_id}", "status": ACTIVE_JOB, "select": "id"})
    if running:
        raise HTTPException(409, "Un crawl è già in corso per questo cliente")
    job = await create_job(req.client_id, "queued", len(urls), "manual")
    plan = new_plan("manual", urls, prev_status=client.get("status") or "new")
    await save_state(job["id"], plan)
    bg.add_task(run_job, client, job["id"], plan)
    return {"job_id": job["id"], "count": len(urls)}


def page_links(html: str, base: str, root: str) -> set[str]:
    """Same-site links of a crawled page (raw HTML, menus included), normalized."""
    out: set[str] = set()
    try:
        from bs4 import BeautifulSoup

        for a in BeautifulSoup(html, "html.parser").find_all("a", href=True):
            n = normalize(a["href"], base, site=root)
            if n and same_site(n, root):
                out.add(n)
    except Exception:
        pass
    return out


async def confirm_gone(url: str, throttle: "Throttle") -> str | None:
    """Second, independent check (plain HTTP, no browser) before a page leaves the knowledge base.
    Returns the confirmation or None when the page actually answers normally (temporary problem)."""
    await asyncio.sleep(2)
    await throttle.wait()
    try:
        async with httpx.AsyncClient(timeout=25, follow_redirects=True, headers={"User-Agent": BROWSER_UA, "Accept-Language": "it,en;q=0.8"}) as c:
            r = await c.get(url)
    except Exception:
        return None
    if r.status_code in (404, 410):
        return f"confermato: HTTP {r.status_code}"
    if r.status_code == 200 and "text/html" in r.headers.get("content-type", ""):
        try:
            from bs4 import BeautifulSoup

            soup = BeautifulSoup(r.text, "html.parser")
            title = soup.title.get_text(strip=True) if soup.title else ""
            text = soup.get_text(" ", strip=True)
        except Exception:
            return None
        if looks_not_found(title, text, None):
            return "confermato da una seconda verifica"
    return None


async def load_existing(cid: str) -> dict[str, dict]:
    base = "id,url,status,enabled,chunk_count,content_hash,error"
    try:
        rows = await sb_all("wa_pages", {"client_id": f"eq.{cid}", "kind": "eq.page", "select": f"{base},last_error"})
    except RuntimeError:
        rows = await sb_all("wa_pages", {"client_id": f"eq.{cid}", "kind": "eq.page", "select": base})  # migration 0010 missing
    return {r["url"]: r for r in rows}


async def run_job(client: dict, job_id: str, plan: dict, *, resumed: bool = False) -> dict:
    """Fetches, cleans, chunks and embeds the queue of `plan`, in batches, saving progress after each batch.
    Only touches site pages (kind='page'), never manual content. Incremental: a page whose extracted content has the
    same fingerprint is not re-chunked nor re-embedded (only its verification date moves). Pages that were indexed and
    now answer 404/410 (confirmed by a second request) are removed from the knowledge base at the end of the job.
    A page that fails keeps its last good content. Returns {status, error, summary}."""
    _running_jobs.add(job_id)
    try:
        return await _run_job(client, job_id, plan, resumed=resumed)
    finally:
        _running_jobs.discard(job_id)


async def _run_job(client: dict, job_id: str, plan: dict, *, resumed: bool) -> dict:
    from crawl4ai import AsyncWebCrawler, BrowserConfig, CrawlerRunConfig, CacheMode
    from crawl4ai.markdown_generation_strategy import DefaultMarkdownGenerator

    cid = client["id"]
    trigger = plan.get("trigger") or "manual"
    prev_status = plan.get("prev_status") or "new"
    queue: list[str] = plan["queue"]
    queued = set(queue)
    unlinked = set(plan.get("unlinked") or [])
    probe = set(plan.get("probe") or [])
    seen_canonical: dict[str, str] = plan.setdefault("canonical", {})  # canonical URL → first crawled URL in this job
    gone_list: list[dict] = plan.setdefault("gone", [])                  # confirmed 404/410, removed at the end
    counts: Counter[str] = Counter(plan.get("counts") or {})            # new | updated | unchanged | empty | removed | duplicate | orphan
    reasons: Counter[str] = Counter(plan.get("reasons") or {})
    st = {"done": int(plan.get("done") or 0), "errors": int(plan.get("errors") or 0), "url": None, "last": 0.0}
    inc, exc = client_rules(client)
    root = plan.get("root")
    t_run, elapsed0 = time.monotonic(), float(plan.get("elapsed") or 0)

    def elapsed() -> float:
        return elapsed0 + time.monotonic() - t_run

    log.info("crawl %s job=%s client=%s trigger=%s queue=%d next=%d", "RESUME" if resumed else "START", job_id, cid, trigger, len(queue), plan.get("next", 0))
    start = {"status": "running", "total_count": len(queue), "heartbeat_at": now()}
    if not resumed:
        start["started_at"] = now()
    await patch_job(job_id, start)
    await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": "crawling"})
    existing = await load_existing(cid)
    if not plan.get("indexed_before"):
        plan["indexed_before"] = sum(1 for r in existing.values() if r.get("status") == "ok")
    sem = asyncio.Semaphore(CONCURRENCY)

    # Full page markdown, no "pruning" content filter: the filter dropped exactly the useful facts (hour lists, price
    # tables, short FAQ answers) and kept generic prose, so the assistant could only point to the page. Boilerplate is
    # removed structurally instead (tags + selectors below, link-only / repeated / cookie lines in chunking.clean_markdown).
    def make_cfg(expand: bool):
        return CrawlerRunConfig(
            cache_mode=CacheMode.BYPASS,
            markdown_generator=DefaultMarkdownGenerator(),
            excluded_tags=list(EXCLUDED_TAGS),
            excluded_selector=EXCLUDED_SELECTOR,
            js_code=EXPAND_JS if expand else None,  # open accordions / <details> / tabs, never links or forms
            wait_until="load",                       # full load before anything runs or is read
            delay_before_return_html=1.2 if expand else 0.5,  # let the page settle after expanding
            remove_overlay_elements=True,
            page_timeout=45000,
            word_count_threshold=1,                  # keep short lines: "Check-in: 15:00", "Doppia 120 €"
        )

    cfg_expand, cfg_plain = make_cfg(True), make_cfg(False)
    browser_cfg = BrowserConfig(headless=True, verbose=False, text_mode=True)
    throttle = Throttle(client.get("crawl_rps"))
    serial = asyncio.Lock()  # when the site pushes back, one request at a time

    async def fetch(crawler, u: str):
        """Browser fetch with pacing, retries and backoff; navigation errors → read without expanding; repeated
        'blocked' / empty answers → plain HTTP as a last resort. Returns (result, None) or (None, error)."""
        last = "fetch failed"
        cfg = cfg_expand
        for attempt in range(3):
            if attempt:
                await asyncio.sleep(RETRY_BACKOFF[attempt] * throttle.slow)
            async with (serial if throttle.slow > 1 else contextlib.nullcontext()):
                await throttle.wait()
                try:
                    res = await crawler.arun(url=u, config=cfg)
                    err = None if res.success or getattr(res, "status_code", None) in (404, 410) else (res.error_message or "fetch failed")
                except Exception as e:  # noqa: BLE001
                    res, err = None, str(e) or type(e).__name__
            if not err:
                return res, None
            last = err
            if NAVIGATING.search(err):
                log.info("crawl retry job=%s url=%s: page navigated while reading, retrying without expanding", job_id, u)
                cfg = cfg_plain
            elif BLOCKED.search(err):
                throttle.backoff()
                log.info("crawl retry job=%s url=%s: %s → slowing down (x%.0f)", job_id, u, err.splitlines()[0][:120], throttle.slow)
                if attempt >= 1:
                    cfg = cfg_plain
            elif attempt >= 1:
                cfg = cfg_plain
        await throttle.wait()
        res = await http_fallback(u)
        if res:
            log.info("crawl page via HTTP fallback job=%s url=%s (browser: %s)", job_id, u, last.splitlines()[0][:120])
            return res, None
        return None, last

    def summary_text() -> str:
        parts = [f"{counts['new']} nuove", f"{counts['updated']} aggiornate", f"{counts['unchanged']} invariate", f"{counts['removed']} rimosse"]
        if counts["empty"]:
            parts.append(f"{counts['empty']} vuote")
        if counts["orphan"]:
            parts.append(f"{counts['orphan']} non più collegate")
        parts.append(f"{st['errors']} errori")
        return " · ".join(parts)

    def count_fields() -> dict:
        return {"done_count": st["done"], "error_count": st["errors"], "total_count": len(queue),
                "new_count": counts["new"], "updated_count": counts["updated"], "unchanged_count": counts["unchanged"],
                "removed_count": counts["removed"], "empty_count": counts["empty"], "summary": summary_text()}

    async def progress(force: bool = False) -> None:
        """Counters + heartbeat, at most every 3 s (not one write per page)."""
        t = time.monotonic()
        if not force and t - st["last"] < 3:
            return
        st["last"] = t
        try:
            await patch_job(job_id, {**count_fields(), "current_url": st["url"], "heartbeat_at": now()})
        except Exception as e:  # noqa: BLE001
            log.warning("progress update failed job=%s: %s", job_id, e)

    def discover(html: str, base: str, own: set[str]) -> None:
        """Re-crawl: links of this page join the queue (rules + automatic exclusions applied), so the site is mapped
        while it is crawled instead of downloading every page twice."""
        if not plan.get("discover") or not html or not root:
            return
        for link in page_links(html, base, root) - own:
            unlinked.discard(link)
            if link in queued or len(queue) >= MAP_MAX_PAGES:
                continue
            if not allowed_by_rules(link, inc, exc) or excluded_reason(link, inc):
                continue
            queue.append(link)
            queued.add(link)

    async def gone(url: str, title: str, reason: str) -> None:
        """A previously indexed page that disappeared: its chunks leave the knowledge base, the row stays (status 'gone')
        so the dashboard shows what happened; it comes back by itself if the page reappears."""
        page = await upsert_page(cid, url, {"title": title or None, "status": "gone", "enabled": False, "chunk_count": 0, "content_hash": None,
                                            "error": f"Rimossa: sparita dal sito ({reason})"[:300], "last_crawled_at": now()})
        await sb("DELETE", "wa_chunks", params={"page_id": f"eq.{page['id']}"})
        counts["removed"] += 1
        log.info("crawl page REMOVED job=%s url=%s reason=%s", job_id, url, reason)

    async def one(crawler, u: str):
        async with sem:
            try:
                await crawl_one(crawler, u)
            finally:
                await progress()

    async def crawl_one(crawler, u: str):
        prev = existing.get(u)
        was_indexed = bool(prev and (prev.get("status") in ("ok", "pending") or (prev.get("chunk_count") or 0) > 0))
        st["url"] = u
        try:
            res, ferr = await fetch(crawler, u)
            if ferr:
                raise RuntimeError(ferr)
            status_code = getattr(res, "status_code", None)
            md_obj = res.markdown
            # Crawl4AI ≥0.5 returns a MarkdownGenerationResult; older returns str. Always the full markdown.
            md = getattr(md_obj, "raw_markdown", None) or str(md_obj or "")
            title = (res.metadata or {}).get("title") or ""
            final_url = getattr(res, "redirected_url", None) or u
            if u in probe:  # fetched only for its links (excluded by the rules)
                discover(res.html or "", final_url, {u, final_url})
                return
            not_found = looks_not_found(title, md, status_code)
            if not not_found and was_indexed and len(md.split()) < 20:
                # an indexed page that suddenly comes back (almost) empty is a temporary problem, not new content
                raise RuntimeError("Pagina quasi vuota rispetto alla versione indicizzata (possibile blocco temporaneo)")
            if not_found:
                if was_indexed:
                    confirmed = await confirm_gone(u, throttle)
                    if not confirmed:
                        raise RuntimeError(f"{not_found}, ma una seconda verifica non lo conferma: contenuto precedente mantenuto")
                    if not any(g["url"] == u for g in gone_list):
                        gone_list.append({"url": u, "title": title, "reason": f"{not_found}, {confirmed}"})
                    log.info("crawl page GONE (confirmed) job=%s url=%s reason=%s", job_id, u, not_found)
                elif prev and prev.get("status") == "gone":
                    # already removed earlier and still missing: only the verification date moves
                    await sb_patch_tolerant("wa_pages", prev["id"], {"last_crawled_at": now()}, PAGE_EXT_FIELDS)
                else:
                    log.info("crawl page EMPTY job=%s url=%s reason=%s", job_id, u, not_found)
                    await mark_empty(cid, u, title, len(md.split()), not_found)
                    counts["empty"] += 1
                st["done"] += 1
                return
            page_url = canonical_url(res.html or "", final_url) or normalize(final_url, final_url, site=u) or u
            discover(res.html or "", final_url, {u, final_url, page_url})
            if page_url != u:
                log.info("crawl canonical job=%s %s -> %s", job_id, u, page_url)
                # the old row stored under the non-canonical URL is a duplicate: drop it (chunks cascade)
                if prev:
                    await sb("DELETE", "wa_pages", params={"client_id": f"eq.{cid}", "url": f"eq.{u}", "kind": "eq.page"})
                    existing.pop(u, None)
                    counts["removed"] += 1
            if page_url in seen_canonical:
                log.info("crawl duplicate job=%s %s is the same page as %s, skipped", job_id, u, seen_canonical[page_url])
                counts["duplicate"] += 1
                st["done"] += 1
                return
            seen_canonical[page_url] = u
            target = existing.get(page_url)
            outcome = await index_page(cid, page_url, title, md, lambda: extract_anchor_map(res.html or ""), target)
            counts[outcome] += 1
            if target and target.get("status") == "gone" and outcome != "empty":
                # it had disappeared and is back: re-enable it (only pages the crawler itself disabled)
                await upsert_page(cid, page_url, {"enabled": True})
            st["done"] += 1
        except Exception as e:  # noqa: BLE001
            st["errors"] += 1
            reason = (str(e) or type(e).__name__).strip()
            reasons[reason.splitlines()[0][:200]] += 1
            log.warning("crawl page FAILED job=%s url=%s error=%s", job_id, u, reason[:500])
            try:
                if was_indexed:
                    # keep the indexed content and its chunks active: only record the failed attempt
                    await upsert_page(cid, u, {"last_error": reason[:300], "last_failed_at": now()})
                else:
                    await upsert_page(cid, u, {"status": "failed", "error": reason[:300], "last_error": reason[:300], "last_failed_at": now(), "last_crawled_at": now()})
            except Exception as e2:  # noqa: BLE001
                log.error("could not save page error job=%s url=%s: %s", job_id, u, e2)

    async def finish(status: str, error: str | None) -> dict:
        fields = {"status": status, "finished_at": now(), "current_url": None, "error": error[:500] if error else None,
                  "duration_s": int(elapsed()), **count_fields()}
        if plan.get("discover"):
            fields["mapped_count"] = len(queue)
        await patch_job(job_id, fields)
        await drop_state(job_id)
        if trigger != "manual":
            await patch_client(cid, {"last_recrawl_status": status, "last_recrawl_error": error[:500] if error else None})
        return {"status": status, "error": error, "summary": summary_text()}

    restore = "paused" if prev_status == "paused" else "ready"
    try:
        while plan["next"] < len(queue):
            batch = queue[plan["next"]: plan["next"] + BATCH_SIZE]
            # a fresh browser per batch keeps memory flat on sites with thousands of pages
            async with AsyncWebCrawler(config=browser_cfg) as crawler:
                await asyncio.gather(*(one(crawler, u) for u in batch))
            plan.update(next=plan["next"] + len(batch), unlinked=sorted(unlinked), counts=dict(counts), reasons=dict(reasons),
                        done=st["done"], errors=st["errors"], elapsed=elapsed())
            await save_state(job_id, plan)
            await progress(force=True)

        held = None
        if gone_list:
            base = max(1, int(plan.get("indexed_before") or 0))
            if len(gone_list) >= 10 and len(gone_list) > 0.5 * base:
                held = (f"{len(gone_list)} pagine su {base} indicizzate risultano sparite (404/410): troppe per un cambiamento normale del sito, "
                        "nessuna è stata rimossa. Controlla il sito: al prossimo crawl verranno verificate di nuovo.")
                log.error("crawl job=%s: %s", job_id, held)
            else:
                for g in gone_list:
                    await gone(g["url"], g.get("title") or "", g.get("reason") or "404")
        if plan.get("discover"):
            for url in sorted(unlinked):  # still online but no longer in the sitemap nor linked from any page
                if seen_canonical.get(url) == url and not any(g["url"] == url for g in gone_list):
                    counts["orphan"] += 1
                    with contextlib.suppress(Exception):
                        await upsert_page(cid, url, {"error": "Non più collegata dal sito (assente da sitemap e link), ma ancora online"})

        done, errors = st["done"], st["errors"]
        log_end = f"{summary_text()} in {elapsed():.1f}s (batches of {BATCH_SIZE})"
        if errors and done and errors >= done:
            top, n = reasons.most_common(1)[0]
            msg = f"{errors} pagine su {errors + done} non riuscite: il contenuto già indicizzato resta attivo. Motivo principale ({n}/{errors}): {top}"
            log.error("crawl END job=%s status=error (majority failed) %s: %s", job_id, log_end, msg)
            await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore, "last_crawl_at": now()})
            return await finish("error", msg)
        if done == 0 and errors > 0:
            top, n = reasons.most_common(1)[0] if reasons else ("errore sconosciuto", errors)
            msg = f"Tutte le {errors} pagine sono fallite. Motivo principale ({n}/{errors}): {top}"
            log.error("crawl END job=%s status=error done=0 %s: %s", job_id, log_end, msg)
            # the previous content stays active: the client keeps answering; manual crawls of a new client are flagged
            had_content = any((r.get("chunk_count") or 0) > 0 for r in existing.values())
            await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore if had_content or trigger != "manual" else "error"})
            return await finish("error", msg)
        await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore, "last_crawl_at": now()})
        log.info("crawl END job=%s status=%s %s%s", job_id, "error" if held else "done", log_end,
                 f" (top error: {reasons.most_common(1)[0][0]})" if reasons else "")
        return await finish("error" if held else "done", held)
    except Exception as e:  # noqa: BLE001
        msg = (str(e) or type(e).__name__)[:500]
        log.exception("crawl END job=%s status=error (crash) done=%d errors=%d in %.1fs", job_id, st["done"], st["errors"], elapsed())
        with contextlib.suppress(Exception):
            await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": "error" if trigger == "manual" else restore})
        return await finish("error", msg)


# ----------------------------------------------------------------------------- RESUME after a restart
async def resume_interrupted_jobs() -> None:
    """Jobs left 'running' by a process that no longer exists (deploy, crash, out of memory): continue from the last
    saved batch. Jobs without saved state (started before migration 0015, or killed while planning) are closed."""
    try:
        jobs = await sb("GET", "wa_crawl_jobs", params={"status": ACTIVE_JOB, "select": "id,client_id,trigger,status,heartbeat_at,started_at,created_at,resumed_count"}) or []
    except RuntimeError:
        jobs = await sb("GET", "wa_crawl_jobs", params={"status": ACTIVE_JOB, "select": "id,client_id,trigger,status,started_at,created_at"}) or []
    at = datetime.now(timezone.utc)
    for j in jobs:
        if j["id"] in _running_jobs:
            continue
        last = j.get("heartbeat_at") or j.get("started_at") or j.get("created_at")
        try:
            if last and at - datetime.fromisoformat(str(last).replace("Z", "+00:00")) < STALE_AFTER:
                continue
        except ValueError:
            pass
        plan = await load_state(j["id"])
        resumes = int(j.get("resumed_count") or 0)
        if not plan or resumes >= MAX_RESUMES:
            msg = ("Interrotto da un riavvio del crawler prima di poter essere ripreso: avvialo di nuovo" if not plan
                   else f"Interrotto {resumes} volte (il crawler si riavvia durante questo sito): avvialo di nuovo o riduci le pagine")
            log.warning("job %s cannot be resumed: %s", j["id"], msg)
            await patch_job(j["id"], {"status": "error", "finished_at": now(), "current_url": None, "error": msg})
            await drop_state(j["id"])
            with contextlib.suppress(Exception):
                c = await get_client(j["client_id"])
                if c.get("status") in ("crawling", "mapping"):
                    await sb("PATCH", "wa_clients", params={"id": f"eq.{j['client_id']}"}, json={"status": "ready"})
                if j.get("trigger") in ("scheduled", "manual_recrawl"):
                    await patch_client(j["client_id"], {"last_recrawl_status": "error", "last_recrawl_error": msg})
            continue
        try:
            client = await get_client(j["client_id"])
        except Exception:  # noqa: BLE001
            continue
        _running_jobs.add(j["id"])  # claimed now, so the next check does not start it twice
        await patch_job(j["id"], {"resumed_count": resumes + 1, "heartbeat_at": now()})
        log.info("job %s RESUMED from position %d/%d (resume #%d)", j["id"], plan.get("next", 0), len(plan.get("queue") or []), resumes + 1)
        spawn(_resume(client, j["id"], plan, j.get("trigger") == "scheduled"))


async def _resume(client: dict, job_id: str, plan: dict, scheduled: bool) -> None:
    try:
        if scheduled:  # automatic re-crawls run one site at a time
            async with _recrawl_lock:
                await run_job(client, job_id, plan, resumed=True)
        else:
            await run_job(client, job_id, plan, resumed=True)
    except Exception:  # noqa: BLE001
        log.exception("resumed job %s crashed", job_id)
    finally:
        _running_jobs.discard(job_id)


# ----------------------------------------------------------------------------- AUTOMATIC RE-CRAWL
RECRAWL_INTERVAL = {  # small margin so a nightly run at a slightly different time never skips a day
    "daily": timedelta(hours=20),
    "weekly": timedelta(days=7) - timedelta(hours=4),
    "monthly": timedelta(days=30) - timedelta(hours=4),
}
# Automatic re-crawls start only at night in the sites' time zone (outside their peak hours). A crawl that is still
# running when the window closes is not cut: it finishes; clients not started yet wait for the next night.
RECRAWL_TZ = env("RECRAWL_TZ") or "Europe/Rome"
RECRAWL_WINDOW = env("RECRAWL_WINDOW") or "1-6"   # start hour - end hour (local), e.g. "1-6" = 01:00-05:59
RECRAWL_SCHEDULER = (env("RECRAWL_SCHEDULER") or "on").lower() not in ("off", "0", "false", "no")
_recrawl_lock = asyncio.Lock()


def recrawl_window() -> tuple[int, int]:
    try:
        a, b = (int(x) for x in RECRAWL_WINDOW.split("-", 1))
        if 0 <= a <= 23 and 0 <= b <= 24 and a != b:
            return a, b
    except ValueError:
        pass
    return 1, 6


def local_now() -> datetime:
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo(RECRAWL_TZ))
    except Exception:  # noqa: BLE001  (no tz database: fall back to UTC+1)
        return datetime.now(timezone(timedelta(hours=1)))


def in_recrawl_window() -> bool:
    a, b = recrawl_window()
    h = local_now().hour
    return a <= h < b if a < b else (h >= a or h < b)


def recrawl_due(c: dict, at: datetime) -> bool:
    interval = RECRAWL_INTERVAL.get(c.get("recrawl_frequency") or "none")
    if not interval or c.get("status") == "paused" or not c.get("domain"):
        return False
    last = c.get("last_recrawl_at")
    if not last:
        return True
    try:
        return at - datetime.fromisoformat(str(last).replace("Z", "+00:00")) >= interval
    except ValueError:
        return True


async def sitemap_seeds(domain: str) -> tuple[str, list[str]]:
    """Resolves the site's real root (scheme + host after redirects) and reads its sitemaps (a handful of requests)."""
    root = domain if domain.startswith("http") else f"https://{domain}"
    async with httpx.AsyncClient(timeout=20, headers={"User-Agent": "WISI-Assistant-Crawler/1.0"}) as c:
        try:
            r0 = await c.get(root, follow_redirects=True)
            if same_site(str(r0.url), root):
                fu = urlparse(str(r0.url))
                root = f"{fu.scheme}://{fu.netloc}/"
        except Exception:
            pass
        urls = await fetch_sitemap_urls(root, c)
    return root, sorted(urls)


async def recrawl_client(cid: str, trigger: str = "scheduled") -> dict:
    """Incremental re-crawl of one client. Seeds = home page + sitemap + pages already known; every crawled page adds
    its internal links to the queue (rules applied), so new pages are found without a separate mapping pass. Unchanged
    pages are not re-embedded, confirmed 404/410 pages are removed. Recorded in wa_crawl_jobs and on the client."""
    client = await get_client(cid)
    await patch_client(cid, {"last_recrawl_at": now(), "last_recrawl_status": "running", "last_recrawl_error": None})
    running = await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{cid}", "status": ACTIVE_JOB, "select": "id"})
    if running:
        job = await create_job(cid, "skipped", 0, trigger)
        msg = "Saltato: un altro crawl era già in corso"
        await patch_job(job["id"], {"finished_at": now(), "error": msg})
        await patch_client(cid, {"last_recrawl_status": "skipped", "last_recrawl_error": msg, "last_recrawl_job_id": job["id"]})
        log.info("recrawl SKIPPED client=%s: %s", cid, msg)
        return {"status": "skipped", "error": msg}

    job = await create_job(cid, "mapping", 0, trigger)
    _running_jobs.add(job["id"])
    t0 = time.time()
    try:
        await patch_job(job["id"], {"started_at": now(), "heartbeat_at": now()})
        await patch_client(cid, {"last_recrawl_job_id": job["id"]})
        log.info("recrawl START client=%s (%s) job=%s trigger=%s domain=%s", cid, client.get("name"), job["id"], trigger, client.get("domain"))
        try:
            inc, exc = client_rules(client)
            root, sitemap = await sitemap_seeds(client["domain"])
            sitemap_ok = [u for u in sitemap if allowed_by_rules(u, inc, exc) and not excluded_reason(u, inc)]
            pages = await sb_all("wa_pages", {"client_id": f"eq.{cid}", "kind": "eq.page", "select": "id,url,status,enabled"})
            for p in pages:  # service pages indexed in the past: switched off with the reason, nothing deleted
                reason = p["url"].startswith("http") and p.get("enabled") and excluded_reason(p["url"], inc)
                if reason:
                    await sb("PATCH", "wa_pages", params={"id": f"eq.{p['id']}"}, json={"enabled": False, "status": "excluded", "error": f"Esclusa automaticamente: {reason}"})
            known = [p for p in pages if p["url"].startswith("http") and allowed_by_rules(p["url"], inc, exc) and not excluded_reason(p["url"], inc)]
            live_known = [p["url"] for p in known if p.get("status") in ("ok", "pending", "empty", "failed")]
            home = normalize(root, root, site=root) or root
            home_allowed = allowed_by_rules(home, inc, exc) and not excluded_reason(home, inc)
            seeds = list(dict.fromkeys([home, *sitemap_ok, *live_known]))
            unlinked = set(live_known) - set(sitemap_ok) - {home}
            plan = new_plan(trigger, seeds, prev_status=client.get("status") or "new", discover=True, root=root, unlinked=unlinked,
                            probe=[] if home_allowed else [home],
                            indexed_before=sum(1 for p in known if p.get("status") == "ok"))
            log.info("recrawl PLAN client=%s root=%s sitemap=%d allowed=%d known=%d seeds=%d", cid, root, len(sitemap), len(sitemap_ok), len(live_known), len(seeds))
            await patch_job(job["id"], {"mapped_count": len(sitemap_ok), "total_count": len(seeds), "heartbeat_at": now()})
            await save_state(job["id"], plan)
            result = await run_job(client, job["id"], plan)
        except Exception as e:  # noqa: BLE001
            msg = (str(e) or type(e).__name__)[:500]
            log.error("recrawl FAILED client=%s job=%s: %s", cid, job["id"], msg)
            await patch_job(job["id"], {"status": "error", "finished_at": now(), "current_url": None, "error": msg})
            await drop_state(job["id"])
            await patch_client(cid, {"last_recrawl_status": "error", "last_recrawl_error": msg})
            result = {"status": "error", "error": msg}
    finally:
        _running_jobs.discard(job["id"])
    log.info("recrawl END client=%s job=%s status=%s in %.1fs %s", cid, job["id"], result["status"], time.time() - t0, result.get("summary") or result.get("error") or "")
    return result


async def run_scheduled_recrawls(ids: list[str]) -> None:
    async with _recrawl_lock:  # one client at a time: a headless browser per site is heavy
        log.info("scheduled recrawl START clients=%d", len(ids))
        outcome: Counter[str] = Counter()
        for cid in ids:
            if not in_recrawl_window():
                outcome["postponed"] += len(ids) - sum(outcome.values())
                log.info("scheduled recrawl: night window closed, remaining clients wait for the next night")
                break
            try:
                outcome[(await recrawl_client(cid, "scheduled"))["status"]] += 1
            except Exception:  # noqa: BLE001
                outcome["error"] += 1
                log.exception("scheduled recrawl crashed client=%s", cid)
        log.info("scheduled recrawl END %s", dict(outcome))


async def start_due_recrawls(source: str) -> dict:
    if not in_recrawl_window():
        a, b = recrawl_window()
        return {"status": "outside_window", "window": f"{a:02d}:00-{b:02d}:00 {RECRAWL_TZ}"}
    if _recrawl_lock.locked():
        return {"status": "already_running"}
    clients = await sb_all("wa_clients", {"recrawl_frequency": "neq.none", "select": "id,name,domain,status,recrawl_frequency,last_recrawl_at"})
    at = datetime.now(timezone.utc)
    due = sorted((c for c in clients if recrawl_due(c, at)), key=lambda c: str(c.get("last_recrawl_at") or ""))  # longest waiting first
    if due:
        log.info("scheduled recrawl (%s): %d clients with frequency, %d due: %s", source, len(clients), len(due), ", ".join(c.get("name") or c["id"] for c in due))
        spawn(run_scheduled_recrawls([c["id"] for c in due]))
    return {"status": "started" if due else "nothing_due", "due": [{"id": c["id"], "name": c.get("name")} for c in due]}


async def scheduler_loop() -> None:
    """Inside the crawler: every minute resumes interrupted jobs; every 10 minutes, during the night window, starts the
    re-crawls that are due. The daily pg_cron call (wa_recrawl) still works and does the same check."""
    await asyncio.sleep(15)
    tick = 0
    while True:
        try:
            await resume_interrupted_jobs()
        except Exception:  # noqa: BLE001
            log.exception("resume check failed")
        if RECRAWL_SCHEDULER and tick % 10 == 0:
            try:
                await start_due_recrawls("internal")
            except Exception:  # noqa: BLE001
                log.exception("scheduled recrawl check failed")
        tick += 1
        await asyncio.sleep(60)


@app.on_event("startup")
async def _start_scheduler() -> None:
    a, b = recrawl_window()
    log.info("scheduler: night window %02d:00-%02d:00 %s, internal scheduler %s, batch size %d", a, b, RECRAWL_TZ, "on" if RECRAWL_SCHEDULER else "off", BATCH_SIZE)
    app.state.scheduler = asyncio.create_task(scheduler_loop())


class RecrawlReq(BaseModel):
    client_id: str


@app.post("/recrawl/scheduled")
async def recrawl_scheduled(_=Depends(require_system)):
    """Called by pg_cron (job wa_recrawl): starts, inside the night window, every client whose frequency is due."""
    out = await start_due_recrawls("pg_cron")
    log.info("scheduled recrawl check (pg_cron): %s", out.get("status"))
    return out


@app.post("/recrawl")
async def recrawl_now(req: RecrawlReq, bg: BackgroundTasks, auth=Depends(require_auth)):
    """'Run now' button: same flow as the automatic re-crawl, for one client (any time of day)."""
    await check_client_access(auth, req.client_id)
    client = await get_client(req.client_id)
    if not client.get("domain"):
        raise HTTPException(400, "Il cliente non ha un sito principale impostato")
    if await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{req.client_id}", "status": ACTIVE_JOB, "select": "id"}):
        raise HTTPException(409, "Un crawl è già in corso per questo cliente")
    bg.add_task(recrawl_client, req.client_id, "manual_recrawl")
    return {"status": "started"}


def extract_anchor_map(html: str) -> dict[str, str]:
    """Maps normalized heading text → real id attribute found in the HTML, so links can point to url#id."""
    out: dict[str, str] = {}
    try:
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html, "html.parser")
        for h in soup.find_all(["h1", "h2", "h3", "h4", "h5", "h6"]):
            text = h.get_text(" ", strip=True)
            if not text:
                continue
            hid = h.get("id") or (h.find(attrs={"id": True}) or {}).get("id") or (h.find_parent(attrs={"id": True}) or {}).get("id")
            if hid:
                out[slugify(text)] = hid
    except Exception:
        pass
    return out


EXTRACT_VERSION = "2"  # full markdown + expanded accordions (see run_crawl)

EXCLUDED_TAGS = ("nav", "footer", "header", "aside", "script", "style", "form", "noscript")
RETRY_BACKOFF = (0, 3, 8)  # seconds before attempt 1, 2, 3 (multiplied when the site pushes back)
NAVIGATING = re.compile(r"navigat|execution context was destroyed|frame was detached|target closed", re.I)
BLOCKED = re.compile(r"anti-?bot|blocked|structural|no <body>|captcha|access denied|forbidden|\b403\b|\b429\b|too many requests", re.I)
BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"


class Throttle:
    """Polite pacing for one site: at most `rps` request starts per second (wa_clients.crawl_rps, default 1),
    slowed down further (x2 … x8) when the site answers with blocks or empty pages."""

    def __init__(self, rps) -> None:
        try:
            rps = float(rps)
        except (TypeError, ValueError):
            rps = 1.0
        self.interval = 1.0 / min(10.0, max(0.1, rps or 1.0))
        self.slow = 1.0
        self._next = 0.0
        self._lock = asyncio.Lock()

    async def wait(self) -> None:
        async with self._lock:
            t = max(time.monotonic(), self._next)
            self._next = t + self.interval * self.slow
        await asyncio.sleep(max(0.0, t - time.monotonic()))

    def backoff(self) -> None:
        self.slow = min(8.0, self.slow * 2)


async def http_fallback(url: str):
    """Last resort without a browser: plain GET + the same cleaning and markdown as the browser path.
    Returns an object shaped like a Crawl4AI result, or None."""
    try:
        async with httpx.AsyncClient(timeout=25, follow_redirects=True, headers={"User-Agent": BROWSER_UA, "Accept-Language": "it,en;q=0.8"}) as c:
            r = await c.get(url)
        if r.status_code != 200 or "text/html" not in r.headers.get("content-type", "") or len(r.text) < 200:
            return None
        import crawl4ai.content_scraping_strategy as css
        from crawl4ai.markdown_generation_strategy import DefaultMarkdownGenerator
        from bs4 import BeautifulSoup

        scraper = getattr(css, "LXMLWebScrapingStrategy", None) or getattr(css, "WebScrapingStrategy")
        scraped = scraper().scrap(str(r.url), r.text, excluded_tags=list(EXCLUDED_TAGS), excluded_selector=EXCLUDED_SELECTOR, word_count_threshold=1)
        cleaned = scraped.cleaned_html if hasattr(scraped, "cleaned_html") else scraped["cleaned_html"]
        md = DefaultMarkdownGenerator().generate_markdown(cleaned, base_url=str(r.url))
        title_tag = BeautifulSoup(r.text[:20000], "html.parser").title
        return SimpleNamespace(success=True, status_code=200, html=r.text, markdown=md, redirected_url=str(r.url),
                               metadata={"title": title_tag.get_text(strip=True) if title_tag else ""})
    except Exception as e:  # noqa: BLE001
        log.info("HTTP fallback failed url=%s: %s", url, e)
        return None

# Boilerplate that is not in <nav>/<footer>/<header>: cookie / consent banners, breadcrumbs, share bars, skip links
EXCLUDED_SELECTOR = ", ".join([
    "[id*='cookie' i]", "[class*='cookie' i]", "[id*='consent' i]", "[class*='consent' i]", "[class*='gdpr' i]",
    "[class*='breadcrumb' i]", "[role='navigation']", "[class*='share' i]", "[class*='social' i]", ".skip-link", "[class*='newsletter' i]",
])

# Opens collapsed content before the HTML is read: <details>, accordion toggles and tabs (buttons only, never links,
# so nothing navigates away). Hidden panels that are already in the DOM are captured anyway; this covers lazy ones.
EXPAND_JS = """
(() => {
  // Safety first: nothing clicked here may leave the page. Links and form submissions are blocked for the
  // duration of the expansion, and only controls that open content in place are touched.
  const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const guard = (e) => { if (e.target.closest && e.target.closest('a[href]')) stop(e); };
  document.addEventListener('click', guard, true);
  document.addEventListener('submit', stop, true);
  const sub = HTMLFormElement.prototype.submit; HTMLFormElement.prototype.submit = function () {};
  try {
    document.querySelectorAll('details:not([open])').forEach(d => { d.open = true; });
    const safe = (el) => !el.closest('a[href], form, nav, header, footer')
      && !el.matches('a, input, [type="submit"], [href], [onclick*="location"], [onclick*="href"], [data-href], [data-url]');
    const toggles = document.querySelectorAll('button[aria-expanded="false"], [role="button"][aria-expanded="false"], [role="tab"][aria-controls]:not([aria-selected="true"])');
    let n = 0;
    toggles.forEach(el => { if (n < 60 && safe(el)) { n++; try { el.click(); } catch (e) {} } });
    // panels already in the DOM but hidden by CSS: make them readable without clicking anything
    document.querySelectorAll('[role="tabpanel"], .collapse:not(.show), .accordion-collapse, [aria-hidden="true"]').forEach(el => {
      if (!el.closest('nav, header, footer') && el.textContent.trim().length > 20) { el.hidden = false; el.style.display = 'block'; el.classList.add('show'); }
    });
  } finally {
    setTimeout(() => {
      document.removeEventListener('click', guard, true);
      document.removeEventListener('submit', stop, true);
      HTMLFormElement.prototype.submit = sub;
    }, 1500);
  }
})();
"""


PAGE_EXT_FIELDS = {"last_error", "last_failed_at"}  # migration 0010


async def upsert_page(cid: str, url: str, fields: dict) -> dict:
    if not url.startswith("http"):  # safety net: manual documents/FAQ/texts (wisi://…) are never written by the crawler
        raise RuntimeError(f"URL non valido per il crawler: {url[:80]}")
    try:
        rows = await sb("POST", "wa_pages", params={"on_conflict": "client_id,url"}, json={"client_id": cid, "url": url, "kind": "page", **fields}, prefer="resolution=merge-duplicates,return=representation")
    except RuntimeError as e:
        base = {k: v for k, v in fields.items() if k not in PAGE_EXT_FIELDS}
        if base == fields or ("column" not in str(e).lower() and "PGRST204" not in str(e)):
            raise
        log.warning("wa_pages: last_error / last_failed_at missing (apply migration 0010_crawl_robustness.sql)")
        if "last_error" in fields and "error" not in base and "status" not in base:
            base["error"] = f"Ultimo tentativo fallito: {fields['last_error']}"[:300]
        rows = await sb("POST", "wa_pages", params={"on_conflict": "client_id,url"}, json={"client_id": cid, "url": url, "kind": "page", **base}, prefer="resolution=merge-duplicates,return=representation")
    return rows[0]


async def mark_empty(cid: str, url: str, title: str, words: int, reason: str | None) -> None:
    """Page with nothing to index (too short, 404…): keep the row for visibility, remove any old chunks."""
    page = await upsert_page(cid, url, {"title": title, "status": "empty", "chunk_count": 0, "word_count": words, "content_hash": None, "error": reason, "last_crawled_at": now()})
    await sb("DELETE", "wa_chunks", params={"page_id": f"eq.{page['id']}"})


async def index_page(cid: str, url: str, title: str, md: str, anchors, prev: dict | None) -> str:
    """Returns the outcome: new | updated | unchanged | empty. `prev` = the page's current row (or None), `anchors` =
    callable returning the heading → id map (only parsed when the page has to be re-chunked)."""
    text = (md or "").strip()
    words = len(text.split())
    if words < 20:
        await mark_empty(cid, url, title, words, None)
        return "empty"
    # the fingerprint includes the extraction/chunking version: new rules re-embed every page once, then only changes
    h = hashlib.sha256(f"{EXTRACT_VERSION}:{CHUNKER_VERSION}:{text}".encode()).hexdigest()[:32]
    if prev and prev.get("content_hash") == h:
        # unchanged: no chunking, no embeddings, no chunk writes; only the verification date moves
        fields: dict = {"last_crawled_at": now()}
        if prev.get("status") != "ok" or prev.get("error") or prev.get("last_error"):
            fields.update(status="ok", error=None, last_error=None)
        await sb_patch_tolerant("wa_pages", prev["id"], fields, PAGE_EXT_FIELDS)
        return "unchanged"

    # an indexed page keeps serving its old chunks until the new ones are ready (no "pending" gap)
    page_id = prev["id"] if prev else (await upsert_page(cid, url, {"title": title, "status": "pending", "error": None}))["id"]
    chunks = chunk_markdown(text, title=title)
    vecs = await embed([c["content"] for c in chunks])
    amap = anchors() if callable(anchors) else (anchors or {})
    rows = []
    for i, (c, v) in enumerate(zip(chunks, vecs)):
        anchor = amap.get(c["anchor"]) if c["anchor"] else None
        rows.append({
            "client_id": cid, "page_id": page_id, "idx": i, "content": c["content"], "url": url,
            "anchor": anchor, "heading_path": c["heading_path"], "title": title, "embedding": v, "token_count": len(c["content"]) // 4,
        })
    await sb("DELETE", "wa_chunks", params={"page_id": f"eq.{page_id}"})
    for i in range(0, len(rows), 50):
        await sb("POST", "wa_chunks", json=rows[i : i + 50])
    await upsert_page(cid, url, {"title": title, "status": "ok", "chunk_count": len(rows), "word_count": words, "content_hash": h, "error": None, "last_error": None, "last_crawled_at": now()})
    return "updated" if prev and prev.get("content_hash") else "new"


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


@app.get("/health")
async def health():
    return {"ok": True, "time": time.time()}
