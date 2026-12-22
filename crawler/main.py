"""
WiSiAgent — crawler service (Crawl4AI + FastAPI), deployed on Railway/Render.

Endpoints (Bearer = Supabase user JWT verified against Supabase Auth, or CRAWLER_SECRET for system calls).
Every endpoint with a client_id checks, server side, that the user can access that client (database function
wa_can_access_client: owner/admin of the client's organization, or collaborator with the client assigned).
  POST /map/start {client_id, url}         → mapping in the background: sitemaps first, links only for what they miss, no content download
  GET  /map/status?client_id=…             → live progress (found, queued, elapsed); the URLs when it is over
  POST /map/stop | /map/continue {client_id} → stop it / go on after a stop or the time limit (POST /map waits for the result)
  POST /crawl  {client_id, urls: [...]}    → background job: fetch → markdown → chunk (heading hierarchy + anchors) → embed → Supabase
  POST /recrawl {client_id}                → incremental re-crawl of one client now (same flow as the automatic one)
  POST /recrawl/scheduled                  → called by pg_cron (Bearer CRAWLER_SECRET): inside the night window, re-crawls clients whose frequency is due
  (an internal scheduler does the same every 10 minutes and resumes jobs interrupted by a restart, from the last batch)
  GET  /health

Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OPENAI_API_KEY, CRAWLER_SECRET (optional shared secret), PORT
     optional: CRAWL_CONCURRENCY (4), CRAWL_BATCH_SIZE (40), RECRAWL_TZ (Europe/Rome), RECRAWL_WINDOW (1-6 = 01:00-06:00),
               RECRAWL_SCHEDULER (on|off), MAP_MAX_PAGES (20000),
               MAP_MAX_SECONDS (180 = time limit of one mapping round, then it pauses and can continue)
"""
from __future__ import annotations

import asyncio
import contextlib
import gzip
import hashlib
import logging
import os
import sys
from collections import Counter, deque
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
from dates import page_dates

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
                 "CRAWL_BATCH_SIZE", "RECRAWL_TZ", "RECRAWL_WINDOW", "RECRAWL_SCHEDULER", "MAP_MAX_SECONDS"):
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

app = FastAPI(title="WiSiAgent crawler")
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

# Automatic exclusions: service pages and pages without content of their own. Applied while mapping (never requested,
# their links never followed), crawling and re-crawling. Grouped in rules the dashboard lists in "Regole include/exclude"
# (same ids as src/lib/crawlRules.js): each rule can be switched off per client (wa_clients.auto_exclude_off). An include
# rule that matches the URL forces it back in; a URL picked by hand in "Scopri & crawla" is crawled anyway.
def _rx(p: str) -> re.Pattern:
    return re.compile(p, re.I)


AUTO_RULES: list[dict] = [
    {"id": "shop_account", "label": "Carrello, checkout, account e accesso",
     "params": {"add-to-cart": "aggiunta al carrello", "add_to_cart": "aggiunta al carrello", "wc-ajax": "chiamata tecnica WooCommerce"},
     "paths": [
         (_rx(r"/(cart|carrello|basket|warenkorb|panier|shopping-cart)(/|$)"), "carrello"),
         (_rx(r"/(checkout|cassa|kasse|commande|order-pay)(/|$)"), "pagamento (checkout)"),
         (_rx(r"/(my-account|mio-account|il-mio-account|account|mon-compte|mein-konto|wishlist|lista-desideri)(/|$)"), "area account"),
         (_rx(r"/(login|logout|signin|sign-in|signup|sign-up|accedi|registrati|registrazione-utente|register|lost-password|password-dimenticata|reset-password)(/|$)"), "pagina di accesso"),
     ]},
    {"id": "theme_demo", "label": "Pagine di esempio del tema",
     "params": {},
     "paths": [
         (_rx(r"(^|/)(layouts?|typography|tipografia|sample-page|pagina-di-esempio|page-templates?|shortcodes?|elements|demos|counters?|"
              r"[a-z]+-elements?|(?:[a-z]+-)*(?:left|right|no|both|two|without|with)-sidebars?(?:-[a-z0-9-]+)?|full-?width(?:-page)?)(/|$)"),
          "pagina di esempio del tema"),
     ]},
    {"id": "archives", "label": "Archivi (data, categoria, autore, tag) e paginazione",
     "params": {"paged": "paginazione (?paged=)", "cat": "archivio per categoria", "tag": "archivio per tag", "author": "archivio per autore",
                "author_name": "archivio per autore"},
     "paths": [
         (_rx(r"/page/\d+$|/comment-page-\d+$"), "paginazione"),
         (_rx(r"(^|/)(19|20)\d{2}(/(0?[1-9]|1[0-2])(/(0?[1-9]|[12]\d|3[01]))?)?$"), "archivio per data"),
         (_rx(r"/(category|categoria|categorie|categories|kategorie|product-category|categoria-prodotto)/"), "archivio per categoria"),
         (_rx(r"/(author|autore|autor|auteur)/"), "archivio per autore"),
         (_rx(r"/(tag|tags|etichetta|etichette|schlagwort|product-tag)/"), "archivio per tag"),
     ]},
    {"id": "payment_outcome", "label": "Esiti di pagamento, ordine e donazione",
     "params": {},
     "paths": [
         (_rx(r"/(thank-?you|grazie|order-received|ordine-ricevuto|order-confirmation|conferma-ordine|purchase-confirmation|donor-dashboard|"
              r"payment-(?:success|successful|failed|failure|cancel(?:l?ed)?|complete[d]?|error|confirm\w*)|"
              r"pagamento-(?:riuscito|completato|annullato|fallito|confermato|errore)|transaction-(?:failed|success|complete[d]?)|"
              r"donation-(?:confirmation|failed|history|success|cancel\w*)|donazione-(?:confermata|fallita|completata|annullata|ricevuta)|"
              r"esito-[a-z0-9-]+)(/|$)"), "esito di pagamento o donazione"),
     ]},
    {"id": "helpdesk", "label": "Ticket e help desk interni",
     "params": {"ticket_id": "ticket di assistenza"},
     "paths": [
         (_rx(r"/(single-ticket-view|existing-tickets|my-tickets|submit-ticket|new-ticket|open-ticket|apri-ticket|nuovo-ticket|i-miei-ticket|"
              r"support-tickets?|[a-z0-9-]*help-?desk[a-z0-9-]*|[a-z0-9-]+-ticket-\d+)(/|$)"), "ticket / help desk interno"),
     ]},
    {"id": "technical", "label": "Pagine tecniche (amministrazione, feed, ricerca, anteprime, mappe del sito)",
     "params": {"action": "azione di servizio (?action=)", "endpoint": "endpoint tecnico (?endpoint=)", "view_in_browser": "newsletter vista nel browser",
                "mailpoet_page": "pagina di MailPoet (newsletter)", "mailpoet_router": "pagina di MailPoet (newsletter)", "replytocom": "risposta ai commenti",
                "s": "ricerca interna del sito", "preview": "anteprima di bozza", "preview_id": "anteprima di bozza", "share": "link di condivisione",
                "print": "versione da stampare", "doing_wp_cron": "processo tecnico WordPress", "unapproved": "commento non approvato",
                "moderation-hash": "commento non approvato"},
     "paths": [
         (_rx(r"/(wp-login\.php|wp-admin|xmlrpc\.php)(/|$)"), "accesso / amministrazione WordPress"),
         (_rx(r"/(feed|rss|atom)(/|$)|/comments/feed(/|$)"), "feed RSS"),
         (_rx(r"/(trackback|embed)/?$"), "pagina tecnica WordPress"),
         (_rx(r"/(print|stampa)(/|$)"), "versione da stampare"),
         (_rx(r"/(view-in-browser|view_in_browser|mailpoet)(/|$)"), "newsletter vista nel browser"),
         (_rx(r"(^|/)[a-z0-9_-]*sitemap[a-z0-9_-]*(\.(xml|html?))?$|/(mappa-del-sito|mappa-sito|site-map)$"), "mappa del sito (solo link)"),
     ]},
]
# files that are not web pages (Word, Excel, PowerPoint, archives, images, audio, video, programs…): never readable as a
# page, so never proposed nor requested. PDFs and the documents the crawler already handles are not here (SKIP_EXT).
FILE_EXT = re.compile(
    r"\.(rtf|odt|ods|odp|odg|docx?|docm|dotx?|xlsx?|xlsm|xlsb|xltx?|csv|tsv|pptx?|ppsx?|potx?|key|pages|numbers|"
    r"zip|rar|7z|gz|tgz|tar|bz2|xz|jpe?g|png|gif|webp|svg|bmp|tiff?|heic|heif|avif|ico|psd|ai|eps|indd|"
    r"mp3|mp4|m4a|m4v|wav|ogg|oga|opus|flac|webm|avi|mov|wmv|flv|mkv|mpe?g|exe|msi|dmg|pkg|apk|iso|bin|ics|vcf|epub|mobi|"
    r"woff2?|ttf|otf|eot|dwg|dxf|stl|kmz?|gpx)$", re.I)
AUTO_RULES.append({"id": "files", "label": "File che non sono pagine (Word, Excel, PowerPoint, archivi, immagini…)",
                   "params": {}, "paths": [(FILE_EXT, "file, non una pagina web")]})
AUTO_RULE_IDS = {r["id"] for r in AUTO_RULES}


def auto_off(client: dict | None) -> set[str]:
    """Automatic rules switched off for this client (migration 0017; missing column = all on)."""
    return {x for x in ((client or {}).get("auto_exclude_off") or []) if x in AUTO_RULE_IDS}


def auto_rule(url: str, off: set[str] | frozenset = frozenset()) -> tuple[str, str] | None:
    """(rule id, reason) when the URL is a service page / page without content, None for a normal page."""
    try:
        p = urlparse(url)
    except Exception:
        return None
    path = p.path or "/"
    keys = [k.lower() for k, _ in parse_qsl(p.query, keep_blank_values=True)]
    for rule in AUTO_RULES:
        if rule["id"] in off:
            continue
        for k in keys:
            if k in rule["params"]:
                return rule["id"], rule["params"][k]
        for rx, reason in rule["paths"]:
            if rx.search(path):
                return rule["id"], reason
    return None


def auto_exclusion(url: str, off: set[str] | frozenset = frozenset()) -> str | None:
    """Why a URL is excluded by default (None = a normal page)."""
    r = auto_rule(url, off)
    return r[1] if r else None


def forced_by_rules(url: str, include: list[str]) -> bool:
    """An explicit include rule matching the URL overrides the automatic exclusions."""
    path = urlparse(url).path or "/"
    return any(_pattern_re(p).match(path if p.startswith("/") else url) for p in include or [])


def excluded_reason(url: str, include: list[str], off: set[str] | frozenset = frozenset()) -> str | None:
    r = auto_exclusion(url, off)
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
        path = re.sub(r"/index\.(php|html?)$", "/", path, flags=re.I)  # /chi-siamo/index.html = /chi-siamo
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
# Fast and transparent mapping:
#  1. the site's sitemaps first: robots.txt, sitemap.xml / indexes / .gz, and HTML sitemaps (sitemap.html, page-sitemap.html);
#  2. internal links only for what the sitemaps do not cover: the home page is read, then only pages that were found by
#     links and are missing from the sitemaps. Pages listed in a sitemap are not downloaded here (the crawl reads them);
#  3. URLs normalized before any request (trailing "/", http/https, www, tracking parameters, index.html); redirects are
#     followed once and remembered, the alias is never queued again: every page is read at most once;
#  4. automatic exclusions (AUTO_RULES) and the client's exclude rules are applied while mapping: those URLs are never
#     requested and their links never followed (they are listed with the reason, counts per rule);
#  5. runs in the background: live progress (GET /map/status), stop (POST /map/stop), a time limit (MAP_MAX_SECONDS,
#     default 180 s) after which it pauses with a clear message and can go on (POST /map/continue).
#  Requests respect the client's "Richieste al secondo" (wa_clients.crawl_rps). State is in memory (a restart of the
#  service loses an unfinished mapping: the dashboard says so and it can be started again).
MAP_MAX_SECONDS = max(30, int(env("MAP_MAX_SECONDS") or "180"))
MAP_CONCURRENCY = 6
MAP_LIST_EXCLUDED = 1000          # excluded URLs listed one by one (counts per rule are always exact)
MAP_MAX_SITEMAPS = 300
MAP_KEEP = 3600                   # seconds a finished mapping stays available to the dashboard
SITEMAP_XML = ("/sitemap.xml", "/sitemap_index.xml", "/wp-sitemap.xml")
SITEMAP_HTML = ("/sitemap.html", "/sitemap/", "/mappa-del-sito/", "/mappa-sito/", "/site-map/")
SITEMAP_FILE = re.compile(r"sitemap[^/]*\.(xml|html?)(\.gz)?$|\.xml(\.gz)?$", re.I)


class MapReq(BaseModel):
    client_id: str
    url: str
    source_id: str | None = None  # the source being searched (its own exclusion rules); none = the main site


class MapCtlReq(BaseModel):
    client_id: str


def _local(tag: Any) -> str:
    return str(tag).rsplit("}", 1)[-1].lower()


def parse_sitemap(url: str, r: httpx.Response, lastmods: dict[str, str] | None = None) -> tuple[list[str], list[str]] | None:
    """(child sitemaps, page URLs) of an XML sitemap / sitemap index (also .gz, any namespace) or of an HTML sitemap
    page; None when the answer is not a sitemap. `lastmods` (optional) receives each page's <lastmod>, by raw URL."""
    lastmods = {} if lastmods is None else lastmods
    body = r.content or b""
    if url.lower().endswith(".gz") or body[:2] == b"\x1f\x8b":
        try:
            body = gzip.decompress(body)
        except Exception:
            return None
    head = body[:3000].lower()
    ctype = r.headers.get("content-type", "").lower()
    if b"<urlset" in head or b"<sitemapindex" in head:
        try:
            tree = ET.fromstring(body)
        except Exception:
            return None
        subs, pages = [], []
        for el in tree.iter():
            kind = _local(el.tag)
            if kind in ("sitemap", "url"):
                loc = next((c.text.strip() for c in el if _local(c.tag) == "loc" and c.text and c.text.strip()), None)
                if loc:
                    (subs if kind == "sitemap" else pages).append(loc)
                    lastmod = next((c.text.strip() for c in el if _local(c.tag) == "lastmod" and c.text and c.text.strip()), None)
                    if kind == "url" and lastmod:
                        lastmods[loc] = lastmod
        return subs, pages
    if "html" in ctype or b"<html" in head or b"<!doctype html" in head:
        try:
            from bs4 import BeautifulSoup

            soup = BeautifulSoup(body.decode(r.encoding or "utf-8", errors="replace"), "html.parser")
        except Exception:
            return None
        subs, pages = [], []
        for a in soup.find_all("a", href=True):
            href = urljoin(str(r.url), a["href"].strip())
            (subs if SITEMAP_FILE.search(urlparse(href).path) else pages).append(href)
        return subs, pages
    return None


async def sitemap_candidates(root: str, c: httpx.AsyncClient, throttle: "Throttle | None" = None) -> list[str]:
    """Sitemaps declared in robots.txt + the usual XML locations (HTML ones are tried only when these give nothing)."""
    out: list[str] = []
    try:
        if throttle:
            await throttle.wait()
        r = await c.get(urljoin(root, "/robots.txt"))
        if r.status_code == 200:
            out += [l.split(":", 1)[1].strip() for l in r.text.splitlines() if l.lower().startswith("sitemap:")]
    except Exception:
        pass
    out += [urljoin(root, p) for p in SITEMAP_XML]
    return list(dict.fromkeys(u for u in out if u.startswith("http") and same_site(u, root)))


async def read_sitemap(url: str, root: str, c: httpx.AsyncClient, throttle: "Throttle | None" = None) -> tuple[list[str], list[str], int] | None:
    """(child sitemaps, normalized page URLs, how many listed URLs end with "/" minus how many do not)."""
    try:
        if throttle:
            await throttle.wait()
        r = await c.get(url)
    except Exception:
        return None
    if r.status_code != 200:
        return None
    raw_lastmods: dict[str, str] = {}
    parsed = parse_sitemap(url, r, raw_lastmods)
    if not parsed:
        return None
    subs, pages = parsed
    remember_lastmods(raw_lastmods, url, root)
    subs = [s for s in subs if s.startswith("http") and same_site(s, root)]
    paths = [urlparse(p).path for p in pages]
    slash = sum(1 if x.endswith("/") else -1 for x in paths if x not in ("", "/") and "." not in x.rsplit("/", 1)[-1])
    pages = [n for p in pages if (n := normalize(p, url, site=root)) and same_site(n, root)]
    return subs, pages, slash


# <lastmod> of every page seen in a sitemap (mapping, re-crawl seeds, job start), by normalized URL: one of the page
# dates (dates.py). In memory only, bounded.
SITEMAP_LASTMOD: dict[str, str] = {}
_LASTMOD_READ: dict[str, float] = {}  # host → when its sitemaps were last read for dates


def remember_lastmods(raw: dict[str, str], base: str, root: str) -> None:
    if len(SITEMAP_LASTMOD) > 200_000:
        SITEMAP_LASTMOD.clear()
    for loc, lm in raw.items():
        if (n := normalize(loc, base, site=root)):
            SITEMAP_LASTMOD[n] = lm
    if raw:
        _LASTMOD_READ[urlparse(root).netloc.lower()] = time.monotonic()


def sitemap_lastmod(*urls: str) -> str | None:
    for u in urls:
        if u and (lm := SITEMAP_LASTMOD.get(u) or SITEMAP_LASTMOD.get(u.rstrip("/")) or SITEMAP_LASTMOD.get(u.rstrip("/") + "/")):
            return lm
    return None


async def ensure_sitemap_lastmods(site: str | None) -> None:
    """Before a crawl job: the site's sitemaps, read once an hour at most, for the pages' <lastmod> dates. Best effort."""
    if not site:
        return
    host = urlparse(site if site.startswith("http") else f"https://{site}").netloc.lower()
    if host and time.monotonic() - _LASTMOD_READ.get(host, -1e9) < 3600:
        return
    try:
        await asyncio.wait_for(sitemap_seeds(site), timeout=40)
    except Exception as e:  # noqa: BLE001
        log.info("sitemap lastmod read failed site=%s: %s", site, e)
    _LASTMOD_READ.setdefault(host, time.monotonic())


async def fetch_sitemap_urls(root: str, c: httpx.AsyncClient) -> set[str]:
    """Every page URL listed in the site's sitemaps (re-crawl seeds)."""
    found: set[str] = set()
    queue = await sitemap_candidates(root, c)
    seen: set[str] = set(queue)
    html_tried = False
    while queue and len(seen) <= MAP_MAX_SITEMAPS and len(found) < MAP_MAX_PAGES:
        batch, queue = queue[:4], queue[4:]
        for res in await asyncio.gather(*(read_sitemap(u, root, c) for u in batch)):
            if not res:
                continue
            subs, pages, _ = res
            found.update(pages)
            for s in subs:
                if s not in seen:
                    seen.add(s)
                    queue.append(s)
        if not queue and not found and not html_tried:
            html_tried = True
            queue = [u for u in (urljoin(root, p) for p in SITEMAP_HTML) if u not in seen]
            seen.update(queue)
    return found


def _fmt_s(s: float) -> str:
    s = int(round(s))
    return f"{s // 60} min {s % 60:02d} s" if s >= 60 else f"{s} s"


class MapRun:
    """One mapping of one client, kept in memory: progress, partial results and what is left to explore."""

    def __init__(self, client: dict, start_url: str, owner: str | None, source_id: str | None = None) -> None:
        self.id = os.urandom(8).hex()
        self.client_id: str = client["id"]
        self.owner = owner
        self.start_url = (start_url or client.get("domain") or "").strip()
        self.sources = client_sources(client)
        src = next((x for x in self.sources if x["id"] == source_id), None)
        self.source_id = src["id"] if src else "main"
        self.inc, self.exc = source_rules(src) if src else client_rules(client)
        self.off = auto_off(client)
        self.prev_status = client.get("status") if client.get("status") not in (None, "mapping") else "new"
        self.throttle = Throttle(client.get("crawl_rps"))
        self.root: str | None = None
        self.status = "running"          # running | done | stopped | time_limit | error
        self.phase = "start"             # start | sitemap | links | done
        self.message: str | None = None
        self.error: str | None = None
        self.found: dict[str, str] = {}  # url → home | sitemap | link
        self.excluded: dict[str, tuple[str, str]] = {}  # url → (rule id, reason), first MAP_LIST_EXCLUDED
        self.excluded_seen: set[str] = set()
        self.rule_counts: Counter[str] = Counter()
        self.home_links: list[str] = []
        self.sm_queue: list[str] = []
        self.sm_seen: set[str] = set()
        self.sm_started = self.sm_done = self.sm_html_tried = False
        self.sm_read = 0
        self.queue: deque[str] = deque()  # pages to read for their links (not covered by the sitemaps)
        self.seen: set[str] = set()       # queued, read or known alias: never queued twice
        self.read: set[str] = set()
        self.redirects: dict[str, str] = {}
        self.visited = self.broken = self.failed = 0
        self.capped = False
        self.slash = False                # the site's URLs end with "/" (WordPress): request them in that form
        self.slash_votes = 0
        self.stop = False
        self.elapsed_before = 0.0
        self.t0 = time.monotonic()
        self.deadline = self.t0 + MAP_MAX_SECONDS
        self.finished_at = 0.0

    # ------------------------------------------------------------------ state
    def elapsed(self) -> float:
        return self.elapsed_before + (time.monotonic() - self.t0 if self.status == "running" else 0.0)

    def halted(self) -> bool:
        return self.stop or time.monotonic() >= self.deadline

    def pending(self) -> int:
        return len(self.queue) + len(self.sm_queue) + (0 if self.sm_done else len(self.home_links))

    def add(self, u: str | None, source: str) -> bool:
        """A URL found in a sitemap or a link. Excluded ones are recorded (not requested); pages found by links and not
        in the sitemaps are queued to be read for their links. True when the URL is a page of the result."""
        if not u or not self.root or not same_site(u, self.root):
            return False
        if u in self.found:
            return True
        if u in self.excluded_seen or u in self.redirects:
            return False
        rule = None if forced_by_rules(u, self.inc) else auto_rule(u, self.off)
        if rule:
            self.excluded_seen.add(u)
            self.rule_counts[rule[0]] += 1
            if len(self.excluded) < MAP_LIST_EXCLUDED:
                self.excluded[u] = rule
            return False
        if len(self.found) >= MAP_MAX_PAGES:
            self.capped = True
            return False
        self.found[u] = source
        if source == "link" and u not in self.seen:
            self.seen.add(u)
            if allowed_by_rules(u, self.inc, self.exc):  # the client's own exclude rules: listed, never read
                self.queue.append(u)
        return True

    def snapshot(self, full: bool = False) -> dict:
        src = Counter(self.found.values())
        out = {
            "id": self.id, "status": self.status, "phase": self.phase, "root": self.root, "message": self.message, "error": self.error,
            "source_id": self.source_id,
            "found": len(self.found), "from_sitemap": src["sitemap"], "from_links": src["link"] + src["home"],
            "queued": self.pending(), "visited": self.visited, "sitemaps": self.sm_read, "excluded": len(self.excluded_seen),
            "rule_counts": dict(self.rule_counts), "redirects": len(self.redirects), "broken": self.broken,
            "elapsed": round(self.elapsed(), 1), "limit": MAP_MAX_SECONDS, "rps": round(1 / self.throttle.interval, 2),
            "capped": self.capped, "max_pages": MAP_MAX_PAGES,
        }
        if full:
            # several sources: only the pages of the source searched (a section of the same site, another subdomain…)
            mine = (lambda u: source_of(u, self.sources)["id"] == self.source_id) if len(self.sources) > 1 else (lambda u: True)
            urls = sorted(u for u in self.found if mine(u))
            excl = {u: r for u, r in self.excluded.items() if mine(u)}
            out.update({
                "urls": urls + sorted(excl), "count": len(urls),
                "auto_excluded": {u: r[1] for u, r in excl.items()},
                "auto_rule": {u: r[0] for u, r in excl.items()},
                "rule_excluded": sum(1 for u in urls if not allowed_by_rules(u, self.inc, self.exc)),
                # sitemap <lastmod> of the found pages: the dashboard tells modified pages from up-to-date ones
                "lastmod": {u: lm for u in urls[:20000] if (lm := sitemap_lastmod(u))},
            })
        return out

    def finish_message(self) -> str:
        n, q = len(self.found), self.pending()
        src = Counter(self.found.values())
        ex = len(self.excluded_seen)
        tail = f" {ex} indirizzi esclusi dalle regole automatiche." if ex else ""
        if self.capped:
            tail += f" Raggiunto il limite di {MAP_MAX_PAGES} pagine."
        if self.status == "time_limit":
            return (f"Tempo massimo raggiunto ({_fmt_s(MAP_MAX_SECONDS)}): trovate {n} pagine, {q} ancora da esplorare. "
                    f"Puoi continuare il mapping oppure indicizzare le pagine trovate finora.{tail}")
        if self.status == "stopped":
            more = f", {q} ancora da esplorare" if q else ""
            return f"Mapping interrotto: trovate {n} pagine{more}. Puoi indicizzare quelle trovate o continuare.{tail}"
        return (f"Mapping completato in {_fmt_s(self.elapsed())}: {n} pagine ({src['sitemap']} dalle sitemap, "
                f"{src['link'] + src['home']} dai link interni, {self.visited} pagine lette).{tail}")

    # ------------------------------------------------------------------ steps
    async def home(self, c: httpx.AsyncClient) -> None:
        """Resolves the real root (after redirects) and reads the home page once (its links are used after the sitemaps)."""
        start = self.start_url if self.start_url.startswith("http") else f"https://{self.start_url}"
        root, r, ok = start, None, False
        await self.throttle.wait()
        try:
            r = await c.get(start)
            self.visited += 1
            if same_site(str(r.url), start):  # http → https, site.it → www.site.it
                fu = urlparse(str(r.url))
                root = f"{fu.scheme}://{fu.netloc}/"
            ok = r.status_code == 200 and "html" in r.headers.get("content-type", "")
        except Exception as e:  # noqa: BLE001
            log.info("map home not readable %s: %s", start, e)
        fu = urlparse(root)
        self.root = root = f"{fu.scheme}://{fu.netloc}/"
        home = normalize(root, root, site=root) or root
        start_n = normalize(start, start, site=root)
        final = normalize(str(r.url), root, site=root) if r is not None else None
        if start_n and final and start_n != final:
            self.redirects[start_n] = final
        self.found[home] = "home"
        self.seen.add(home)
        if final and same_site(final, root):
            self.seen.add(final)
            self.read.add(final)
            if final != home:
                self.found[final] = "link"  # the start URL was an inner page
        if ok and r is not None:
            self.home_links = sorted(page_links(r.text, str(r.url), root))
        if home not in self.read:
            self.queue.append(home)  # read after the sitemaps, like any page found by a link

    async def sitemaps(self, c: httpx.AsyncClient) -> None:
        self.phase = "sitemap"
        if not self.sm_started:
            self.sm_started = True
            self.sm_queue = await sitemap_candidates(self.root, c, self.throttle)
            self.sm_seen.update(self.sm_queue)
        while self.sm_queue and not self.halted():
            batch, self.sm_queue = self.sm_queue[:4], self.sm_queue[4:]
            for res in await asyncio.gather(*(read_sitemap(u, self.root, c, self.throttle) for u in batch)):
                if not res:
                    continue
                self.sm_read += 1
                subs, pages, slash = res
                self.slash_votes += slash
                for p in pages:
                    self.add(p, "sitemap")
                for s in subs:
                    if s not in self.sm_seen and len(self.sm_seen) < MAP_MAX_SITEMAPS:
                        self.sm_seen.add(s)
                        self.sm_queue.append(s)
            if not self.sm_queue and not self.sm_html_tried and not any(v == "sitemap" for v in self.found.values()):
                self.sm_html_tried = True  # no XML sitemap: look for an HTML site map page
                self.sm_queue = [u for u in (urljoin(self.root, p) for p in SITEMAP_HTML) if u not in self.sm_seen]
                self.sm_seen.update(self.sm_queue)
        if not self.sm_queue:
            self.sm_done = True
            self.slash = self.slash_votes > 0
            for link in self.home_links:  # now that the sitemaps are known: only what they do not cover gets read
                self.add(link, "link")
            self.home_links = []

    async def visit(self, c: httpx.AsyncClient, u: str) -> None:
        if u in self.read:
            return
        self.read.add(u)
        rq = self.request_url(u)
        await self.throttle.wait()
        try:
            r = await c.get(rq)
        except Exception:  # noqa: BLE001
            self.failed += 1
            return
        self.visited += 1
        fp, rp = urlparse(str(r.url)).path, urlparse(rq).path
        if r.history and fp != rp and fp.rstrip("/") == rp.rstrip("/"):
            self.slash = fp.endswith("/")  # learn the site's form (with or without final "/"): no redirect next time
        final = normalize(str(r.url), str(r.url), site=self.root) or u
        if final != u:  # redirect: followed once, the alias leaves the result and is never queued again
            self.redirects[u] = final
            source = self.found.pop(u, "link")
            if not same_site(final, self.root) or final in self.read:
                return
            self.read.add(final)
            self.seen.add(final)
            if final not in self.found and not self.add(final, source):
                return
        if r.status_code in (404, 410):
            self.found.pop(final, None)
            self.broken += 1
            return
        if r.status_code != 200 or "html" not in r.headers.get("content-type", ""):
            return
        for link in page_links(r.text, str(r.url), self.root):
            self.add(link, "link")

    def request_url(self, u: str) -> str:
        """The form the site answers without redirect: URLs are kept without the final "/", requested with it when
        the site wants it (learned from the first such redirect)."""
        p = urlparse(u)
        if not self.slash or p.path in ("", "/") or p.path.endswith("/") or "." in p.path.rsplit("/", 1)[-1]:
            return u
        return urlunparse(p._replace(path=p.path + "/"))

    async def links(self, c: httpx.AsyncClient) -> None:
        self.phase = "links"
        while self.queue and not self.halted():
            batch = [self.queue.popleft() for _ in range(min(MAP_CONCURRENCY, len(self.queue)))]
            await asyncio.gather(*(self.visit(c, u) for u in batch))

    async def run(self) -> None:
        """One segment of work, until done, stopped or the time limit."""
        self.status, self.message, self.stop = "running", None, False
        self.t0 = time.monotonic()
        self.deadline = self.t0 + MAP_MAX_SECONDS
        with contextlib.suppress(Exception):
            await sb("PATCH", "wa_clients", params={"id": f"eq.{self.client_id}"}, json={"status": "mapping"})
        try:
            async with httpx.AsyncClient(timeout=20, follow_redirects=True, max_redirects=5,
                                         headers={"User-Agent": BROWSER_UA, "Accept-Language": "it,en;q=0.8"}) as c:
                if self.root is None:
                    await self.home(c)
                if not self.sm_done and not self.halted():
                    await self.sitemaps(c)
                if self.sm_done and not self.halted():
                    await self.links(c)
            if not self.pending():
                status, self.phase = "done", "done"
            else:
                status = "stopped" if self.stop else "time_limit"
        except Exception as e:  # noqa: BLE001
            log.exception("map FAILED client=%s", self.client_id)
            status, self.error = "error", (str(e) or type(e).__name__)[:300]
        self.elapsed_before += time.monotonic() - self.t0
        self.status = status
        self.message = self.error or self.finish_message()
        self.finished_at = time.monotonic()
        log.info("map %s client=%s root=%s found=%d sitemap=%d visited=%d excluded=%d queued=%d in %.1fs", status.upper(), self.client_id,
                 self.root, len(self.found), sum(1 for v in self.found.values() if v == "sitemap"), self.visited, len(self.excluded_seen),
                 self.pending(), self.elapsed_before)
        with contextlib.suppress(Exception):
            await sb("PATCH", "wa_clients", params={"id": f"eq.{self.client_id}"}, json={"status": self.prev_status})


_map_runs: dict[str, MapRun] = {}
_auth_cache: dict[str, tuple[float, dict]] = {}
_access_ok: dict[tuple[str, str], float] = {}


async def require_auth_cached(authorization: str = Header(default="")):
    """Same as require_auth, remembered for 60 s: the dashboard polls the mapping progress every second or two."""
    token = authorization.replace("Bearer ", "").strip()
    hit = _auth_cache.get(token)
    if hit and hit[0] > time.monotonic():
        return hit[1]
    res = await require_auth(authorization)
    if len(_auth_cache) > 500:
        _auth_cache.clear()
    _auth_cache[token] = (time.monotonic() + 60, res)
    return res


async def check_access_cached(auth: dict, client_id: str) -> None:
    if auth.get("service"):
        return
    k = (auth["id"], client_id)
    if _access_ok.get(k, 0) > time.monotonic():
        return
    await check_client_access(auth, client_id)
    if len(_access_ok) > 2000:
        _access_ok.clear()
    _access_ok[k] = time.monotonic() + 300


def _gc_maps() -> None:
    t = time.monotonic()
    for cid, run in list(_map_runs.items()):
        if run.status != "running" and run.finished_at and t - run.finished_at > MAP_KEEP:
            _map_runs.pop(cid, None)


def _map_run(client_id: str) -> MapRun:
    run = _map_runs.get(client_id)
    if not run:
        raise HTTPException(404, "Nessun mapping in corso per questo cliente (il servizio potrebbe essere stato riavviato): avvialo di nuovo")
    return run


@app.post("/map/start")
async def map_start(req: MapReq, auth=Depends(require_auth_cached)):
    """Starts a mapping in the background (or returns the one already running for this client)."""
    await check_access_cached(auth, req.client_id)
    _gc_maps()
    run = _map_runs.get(req.client_id)
    if run and run.status == "running":
        return run.snapshot()
    client = await get_client(req.client_id)
    run = MapRun(client, req.url, auth.get("id"), req.source_id)
    if not run.start_url:
        raise HTTPException(400, "Indirizzo del sito mancante")
    _map_runs[req.client_id] = run
    log.info("map START client=%s url=%s rps=%.2f limit=%ds", req.client_id, run.start_url, 1 / run.throttle.interval, MAP_MAX_SECONDS)
    spawn(run.run())
    return run.snapshot()


@app.get("/map/status")
async def map_status(client_id: str, auth=Depends(require_auth_cached)):
    """Live progress; when the mapping is not running any more, also the URLs found."""
    await check_access_cached(auth, client_id)
    run = _map_runs.get(client_id)
    if not run:
        return {"status": "none"}
    return run.snapshot(full=run.status != "running")


@app.post("/map/stop")
async def map_stop(req: MapCtlReq, auth=Depends(require_auth_cached)):
    await check_access_cached(auth, req.client_id)
    run = _map_run(req.client_id)
    if run.status == "running":
        run.stop = True  # the current requests finish, then the mapping stops (a second or two)
    elif run.status == "time_limit":
        run.status = "stopped"
        run.message = run.finish_message()
    return run.snapshot()


@app.post("/map/continue")
async def map_continue(req: MapCtlReq, auth=Depends(require_auth_cached)):
    """Goes on from where a stopped / timed-out mapping left off, for another MAP_MAX_SECONDS."""
    await check_access_cached(auth, req.client_id)
    run = _map_run(req.client_id)
    if run.status == "running":
        return run.snapshot()
    if run.status not in ("time_limit", "stopped") or not run.pending():
        raise HTTPException(409, "Non c'è nulla da continuare: avvia un nuovo mapping")
    log.info("map CONTINUE client=%s queued=%d", req.client_id, run.pending())
    run.status = "running"
    spawn(run.run())
    return run.snapshot()


@app.post("/map")
async def map_site(req: MapReq, auth=Depends(require_auth)):
    """Older dashboards: the same mapping, waiting for the result (stops at the time limit)."""
    await check_client_access(auth, req.client_id)
    client = await get_client(req.client_id)
    run = MapRun(client, req.url, auth.get("id"), req.source_id)
    _map_runs[req.client_id] = run
    await run.run()
    return run.snapshot(full=True)


def client_rules(client: dict) -> tuple[list[str], list[str]]:
    return client.get("include_patterns") or [], client.get("exclude_patterns") or []


# ----------------------------------------------------------------------------- SOURCES (migration 0033)
# A client can have several sources: sites, subdomains or sections, each with its own address and exclusion rules.
# The first is always the main site (wa_clients.domain, with the client's include / exclude rules); the others are in
# wa_clients.crawl_sources [{id, url, label, exclude_patterns, include_patterns}]. A page belongs to the source with the
# same host and the longest matching path; a page that matches none belongs to the main site (so the pages that existed
# before 0033 are all part of it). Same rules as src/lib/sources.js.
def _src_url(u: str) -> str:
    u = (u or "").strip()
    return u if u.lower().startswith(("http://", "https://")) else f"https://{u}" if u else ""


def client_sources(client: dict) -> list[dict]:
    main = {"id": "main", "url": _src_url(client.get("domain") or ""), "label": client.get("name") or "Sito principale", "main": True,
            "include_patterns": client.get("include_patterns") or [], "exclude_patterns": client.get("exclude_patterns") or []}
    extra = [{**x, "url": _src_url(x["url"])} for x in (client.get("crawl_sources") or []) if isinstance(x, dict) and x.get("url") and x.get("id")]
    return [main, *extra]


def _src_path(u: str) -> str:
    return (urlparse(u).path or "/").rstrip("/")


def source_of(url: str, sources: list[dict]) -> dict:
    host, path = _bare_host(urlparse(url).hostname), (urlparse(url).path or "/")
    best, best_len = sources[0], -1
    for s in sources:
        if not s.get("url") or _bare_host(urlparse(s["url"]).hostname) != host:
            continue
        sp = _src_path(s["url"])
        if (not sp or path == sp or path.startswith(sp + "/")) and len(sp) > best_len:
            best, best_len = s, len(sp)
    return best


def source_rules(s: dict) -> tuple[list[str], list[str]]:
    return list(s.get("include_patterns") or []), list(s.get("exclude_patterns") or [])


def source_name(s: dict) -> str:
    return "sito principale" if s.get("main") else (s.get("label") or urlparse(s.get("url") or "").netloc or "sito")


# ----------------------------------------------------------------------------- CRAWL
class CrawlReq(BaseModel):
    client_id: str
    urls: list[str]


ACTIVE_JOB = "in.(queued,mapping,running)"
# a paused job holds the client (no second crawl) but is not resumed automatically after a restart
BUSY_JOB = "in.(queued,mapping,running,paused)"
# pause / stop asked from the dashboard (POST /crawl/control), read before each page
JOB_CONTROL: dict[str, str] = {}
# live state of every page of the jobs of this process (GET /crawl/status): job → {client_id, states {url: [state, detail]}}
JOB_PAGES: dict[str, dict] = {}
# columns added by later migrations (0003, 0015): if one is missing, only that column is dropped from the update
EXT_JOB_FIELDS = {"trigger", "mapped_count", "new_count", "updated_count", "unchanged_count", "removed_count", "summary",
                  "heartbeat_at", "empty_count", "resumed_count", "duration_s", "source_url"}
EXT_CLIENT_FIELDS = {"last_recrawl_at", "last_recrawl_status", "last_recrawl_error", "last_recrawl_job_id"}

# Long crawls run in batches: after each batch the queue position and the counters are saved (wa_crawl_job_state), so a
# restart of the service (deploy, crash, out of memory) resumes from the last batch instead of starting over or stopping.
BATCH_SIZE = max(5, int(env("CRAWL_BATCH_SIZE") or "40"))
STALE_AFTER = timedelta(minutes=3)   # a job without heartbeat for this long belongs to a process that is gone
MAX_RESUMES = 8
_running_jobs: set[str] = set()      # jobs this process is working on
# safety of the automatic re-crawls: a sample of indexed pages is read first (nothing written); if more than half fail
# the site is down / blocking / restructured and the run stops as 'review' ("da verificare") without touching anything
PREFLIGHT_SAMPLE = 10
FAIL_RATIO = 0.5
BREAKER_MIN = 20                     # pages processed before the in-run error check can stop a re-crawl


async def manual_exclusions(cid: str) -> set[str]:
    """Pages excluded by hand ("Elimina e non reindicizzare più"): never requested again. Empty without migration 0025."""
    try:
        return {r["url"] for r in await sb_all("wa_crawl_exclusions", {"client_id": f"eq.{cid}", "select": "url"})}
    except RuntimeError:
        return set()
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
    blocked = await manual_exclusions(req.client_id)
    urls = sorted({u for u in req.urls if u.startswith("http") and u not in blocked})  # never manual content (wisi://…) nor excluded pages
    if not urls:
        raise HTTPException(400, "Nessun URL da elaborare (le pagine escluse a mano non vengono indicizzate: ripristinale prima)" if blocked else "Nessun URL")
    running = await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{req.client_id}", "status": BUSY_JOB, "select": "id"})
    if running:
        raise HTTPException(409, "Un crawl è già in corso (o in pausa) per questo cliente")
    job = await create_job(req.client_id, "queued", len(urls), "manual")
    plan = new_plan("manual", urls, prev_status=client.get("status") or "new")
    await save_state(job["id"], plan)
    bg.add_task(run_job, client, job["id"], plan)
    return {"job_id": job["id"], "count": len(urls)}



class CrawlCtlReq(BaseModel):
    client_id: str
    action: str  # pause | resume | stop


@app.post("/crawl/control")
async def crawl_control(req: CrawlCtlReq, auth=Depends(require_auth)):
    """Pause, resume or stop the client's crawl (dashboard). Takes effect before the next page; pages in progress
    finish. A job paused when the crawler restarted is resumed from its saved state; stopping it closes it."""
    await check_client_access(auth, req.client_id)
    if req.action not in ("pause", "resume", "stop"):
        raise HTTPException(400, "Azione non valida")
    jobs = await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{req.client_id}", "status": BUSY_JOB, "select": "id,status,trigger", "order": "created_at.desc", "limit": "1"})
    if not jobs:
        raise HTTPException(404, "Nessun crawling in corso")
    job = jobs[0]
    jid = job["id"]
    here = jid in _running_jobs
    if req.action == "pause":
        if not here:
            raise HTTPException(409, "Il crawling non è in esecuzione in questo momento: riprova tra poco")
        JOB_CONTROL[jid] = "pause"
        return {"job_id": jid, "status": "pausing"}
    if req.action == "resume":
        if here:
            JOB_CONTROL.pop(jid, None)
            return {"job_id": jid, "status": "running"}
        plan = await load_state(jid)
        if not plan:
            raise HTTPException(409, "Stato del crawling non trovato: avvialo di nuovo")
        client = await get_client(req.client_id)
        _running_jobs.add(jid)
        await patch_job(jid, {"status": "running", "heartbeat_at": now()})
        spawn(_resume(client, jid, plan, False))
        return {"job_id": jid, "status": "running"}
    # stop
    if here:
        JOB_CONTROL[jid] = "stop"
        return {"job_id": jid, "status": "stopping"}
    await patch_job(jid, {"status": "cancelled", "finished_at": now(), "current_url": None, "error": "Interrotto dall’utente mentre era in pausa."})
    await drop_state(jid)
    with contextlib.suppress(Exception):
        c = await get_client(req.client_id)
        if c.get("status") in ("crawling", "mapping"):
            await sb("PATCH", "wa_clients", params={"id": f"eq.{req.client_id}"}, json={"status": "ready"})
    return {"job_id": jid, "status": "cancelled"}


@app.get("/crawl/status")
async def crawl_status(client_id: str, auth=Depends(require_auth_cached)):
    """Live state of every page of the client's current (or last, while this process runs) crawl:
    queued | working | done (with the outcome) | error (with the reason)."""
    await check_access_cached(auth, client_id)
    for jid, info in reversed(list(JOB_PAGES.items())):
        if info.get("client_id") == client_id:
            states = info["states"]
            return {"job_id": jid, "pages": [[u, s[0], s[1]] for u, s in list(states.items())[:5000]], "total": len(states)}
    return {"job_id": None, "pages": [], "total": 0}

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
    for cols in (f"{base},last_error,gone_checks", f"{base},last_error", base):  # migrations 0025, 0010 missing → fewer columns
        try:
            rows = await sb_all("wa_pages", {"client_id": f"eq.{cid}", "kind": "eq.page", "select": cols})
            break
        except RuntimeError:
            if cols == base:
                raise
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
    gone_list: list[dict] = plan.setdefault("gone", [])                  # 404/410 confirmed for the 2nd run in a row: removed at the end
    missing_list: list[dict] = plan.setdefault("missing", [])            # 404/410 confirmed for the 1st time: kept, checked again next run
    counts: Counter[str] = Counter(plan.get("counts") or {})            # new | updated | unchanged | empty | removed | duplicate | orphan
    reasons: Counter[str] = Counter(plan.get("reasons") or {})
    st = {"done": int(plan.get("done") or 0), "errors": int(plan.get("errors") or 0), "url": None, "last": 0.0}
    # a re-crawl of one source carries that source's rules; links that belong to another source are left to its own run
    inc, exc = (plan["inc"], plan["exc"]) if "exc" in plan else client_rules(client)
    src_id = plan.get("source_id")
    sources = client_sources(client) if src_id else []
    off = auto_off(client)
    root = plan.get("root")
    t_run, elapsed0 = time.monotonic(), float(plan.get("elapsed") or 0)

    def elapsed() -> float:  # without the time spent paused
        return elapsed0 + time.monotonic() - t_run - st.get("paused_s", 0.0)

    # live page states for the dashboard: done before a resume, queued after
    pages_live = {"client_id": cid, "started": now(), "states": {u: ["done" if i < plan.get("next", 0) else "queued", ""] for i, u in enumerate(queue)}}
    JOB_PAGES[job_id] = pages_live
    for old in [k for k in JOB_PAGES if k != job_id and JOB_PAGES[k].get("client_id") == cid]:
        JOB_PAGES.pop(old, None)

    def page_state(u: str, state: str, detail: str = "") -> None:
        pages_live["states"][u] = [state, detail[:200]]

    async def wait_if_paused() -> bool:
        """Pause asked: the job shows 'paused' and waits (heartbeat kept alive). Returns False when it must stop."""
        if JOB_CONTROL.get(job_id) == "pause":
            t0 = time.monotonic()
            await patch_job(job_id, {"status": "paused", "heartbeat_at": now(), "current_url": None})
            log.info("crawl PAUSED job=%s", job_id)
            beat = time.monotonic()
            while JOB_CONTROL.get(job_id) == "pause":
                await asyncio.sleep(1)
                if time.monotonic() - beat > 30:
                    beat = time.monotonic()
                    with contextlib.suppress(Exception):
                        await patch_job(job_id, {"heartbeat_at": now()})
            st["paused_s"] = st.get("paused_s", 0.0) + time.monotonic() - t0
            if JOB_CONTROL.get(job_id) != "stop":
                await patch_job(job_id, {"status": "running", "heartbeat_at": now()})
                log.info("crawl RESUMED job=%s", job_id)
        return JOB_CONTROL.get(job_id) != "stop"

    log.info("crawl %s job=%s client=%s trigger=%s queue=%d next=%d", "RESUME" if resumed else "START", job_id, cid, trigger, len(queue), plan.get("next", 0))
    start = {"status": "running", "total_count": len(queue), "heartbeat_at": now()}
    if not resumed:
        start["started_at"] = now()
    await patch_job(job_id, start)
    await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": "crawling"})
    existing = await load_existing(cid)
    blocked = await manual_exclusions(cid)  # "Elimina e non reindicizzare più": never requested, never back as new
    await ensure_sitemap_lastmods(root or client.get("domain"))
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
        if crawler is None:  # the browser did not start for this batch: plain HTTP, the cause is in the job
            await throttle.wait()
            res = await http_fallback(u)
            if res:
                return res, None
            return None, f"Browser del crawler non avviato ({st.get('browser_error') or 'errore sconosciuto'}) e lettura senza browser non riuscita"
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
        if counts["missing"]:
            parts.append(f"{counts['missing']} non trovate (rimosse se mancano anche al prossimo aggiornamento)")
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
            if link in blocked or not allowed_by_rules(link, inc, exc) or excluded_reason(link, inc, off):
                continue
            if src_id and source_of(link, sources)["id"] != src_id:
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
            # checked right before the page, with the slot taken: the pages waiting for a slot stay waiting while paused
            if not await wait_if_paused() or st.get("halt"):
                return  # stopped (or halted by the error check): the page stays 'queued' (not processed)
            page_state(u, "working")
            try:
                await crawl_one(crawler, u)
            finally:
                if pages_live["states"].get(u, [""])[0] == "working":
                    page_state(u, "done")
                await progress()
            processed = st["done"] + st["errors"]
            if trigger != "manual" and not st.get("halt") and processed >= BREAKER_MIN and st["errors"] > FAIL_RATIO * processed:
                st["halt"] = (f"Interrotto per sicurezza: {st['errors']} pagine su {processed} non riuscite (più del 50%). "
                              "Il sito potrebbe essere irraggiungibile, bloccare il crawler o aver cambiato struttura.")
                log.error("crawl HALT job=%s: %s", job_id, st["halt"])

    async def crawl_one(crawler, u: str):
        prev = existing.get(u)
        was_indexed = bool(prev and (prev.get("status") in ("ok", "pending") or (prev.get("chunk_count") or 0) > 0))
        st["url"] = u
        if u in blocked:  # excluded by hand while this job was queued
            page_state(u, "done", "esclusa")
            st["done"] += 1
            return
        try:
            if FILE_EXT.search(urlparse(u).path or ""):
                raise RuntimeError("File, non una pagina web: non viene letto come pagina")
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
            words = len(md.split())
            seen_words = visible_words(res.html or "") if words < 50 else words
            if words < 20 and seen_words >= 20:
                # the page shows text but the extraction lost it (a cleaning rule too broad for this theme):
                # extract again from the same HTML without the boilerplate filter, never call it "empty"
                alt = markdown_from_html(res.html, final_url)
                if len(alt.split()) < 20:
                    alt = markdown_from_html(res.html, final_url, boilerplate_filter=False)
                log.warning("crawl EXTRACTION RECOVERY job=%s url=%s: %d words extracted, %d visible, %d after re-extraction",
                            job_id, u, words, seen_words, len(alt.split()))
                if len(alt.split()) >= 20:
                    md, words = alt, len(alt.split())
                elif seen_words >= 40:
                    raise RuntimeError(f"Estrazione fallita: la pagina mostra circa {seen_words} parole ma il testo estratto ne ha {words}")
            not_found = looks_not_found(title, md, status_code)
            if not not_found and was_indexed and len(md.split()) < 20:
                # an indexed page that suddenly comes back (almost) empty is a temporary problem, not new content
                raise RuntimeError("Pagina quasi vuota rispetto alla versione indicizzata (possibile blocco temporaneo)")
            if not_found:
                if was_indexed:
                    confirmed = await confirm_gone(u, throttle)
                    if not confirmed:
                        raise RuntimeError(f"{not_found}, ma una seconda verifica non lo conferma: contenuto precedente mantenuto")
                    entry = {"url": u, "title": title, "reason": f"{not_found}, {confirmed}"}
                    if (prev.get("gone_checks") or 0) >= 1:  # already missing at the previous run: now it goes
                        if not any(g["url"] == u for g in gone_list):
                            gone_list.append(entry)
                        log.info("crawl page GONE (confirmed, 2nd run in a row) job=%s url=%s reason=%s", job_id, u, not_found)
                    else:  # first time: content kept, checked again at the next run
                        if not any(g["url"] == u for g in missing_list):
                            missing_list.append(entry)
                        log.info("crawl page MISSING (confirmed, 1st run: kept) job=%s url=%s reason=%s", job_id, u, not_found)
                    page_state(u, "done", "non trovata")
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
            if page_url in blocked:
                page_state(u, "done", "esclusa")
                st["done"] += 1
                return
            if page_url in seen_canonical:
                log.info("crawl duplicate job=%s %s is the same page as %s, skipped", job_id, u, seen_canonical[page_url])
                counts["duplicate"] += 1
                st["done"] += 1
                return
            seen_canonical[page_url] = u
            target = existing.get(page_url)
            if words < 20:
                via = " (letta senza browser)" if getattr(res, "via_http", False) else ""
                reason = f"Vuota davvero: la pagina contiene solo {seen_words} parole leggibili{via}"
                log.info("crawl page EMPTY job=%s url=%s: %s", job_id, page_url, reason)
                await mark_empty(cid, page_url, title, words, reason)
                counts["empty"] += 1
                st["done"] += 1
                return
            dates = page_dates(res.html or "", page_url, md, headers=getattr(res, "response_headers", None) or None,
                               sitemap_lastmod=sitemap_lastmod(page_url, u, final_url))
            outcome = await index_page(cid, page_url, title, md, lambda: extract_anchor_map(res.html or ""), target, dates)
            counts[outcome] += 1
            if target and target.get("gone_checks"):  # answers again: the 404 sequence starts over
                await sb_patch_tolerant("wa_pages", target["id"], {"gone_checks": 0, "gone_first_at": None}, PAGE_EXT_FIELDS)
            if outcome == "new" and trigger != "manual":  # found and added by a re-crawl: "Novità dall'ultimo aggiornamento"
                with contextlib.suppress(Exception):
                    await upsert_page(cid, page_url, {"auto_added_at": now()})
            page_state(u, "done", {"new": "nuova", "updated": "aggiornata", "unchanged": "invariata", "empty": "vuota"}.get(outcome, outcome))
            if target and target.get("status") == "gone" and outcome != "empty":
                # it had disappeared and is back: re-enable it (only pages the crawler itself disabled)
                await upsert_page(cid, page_url, {"enabled": True})
            st["done"] += 1
        except Exception as e:  # noqa: BLE001
            st["errors"] += 1
            reason = failure_reason((str(e) or type(e).__name__).strip(), u)
            reasons[reason[:200]] += 1
            page_state(u, "error", reason)
            log.warning("crawl page FAILED job=%s url=%s error=%s", job_id, u, reason[:500])
            try:
                if was_indexed:
                    # keep the indexed content and its chunks active: only record the failed attempt (a failure is not
                    # a confirmed 404: the "missing twice in a row" sequence starts over)
                    await upsert_page(cid, u, {"last_error": reason[:300], "last_failed_at": now(), **({"gone_checks": 0, "gone_first_at": None} if prev.get("gone_checks") else {})})
                else:
                    await upsert_page(cid, u, {"status": "failed", "error": reason[:300], "last_error": reason[:300], "last_failed_at": now(), "last_crawled_at": now()})
            except Exception as e2:  # noqa: BLE001
                log.error("could not save page error job=%s url=%s: %s", job_id, u, e2)

    async def finish(status: str, error: str | None) -> dict:
        if not error and st.get("browser_error"):
            error = ("Attenzione: le pagine sono state lette in modo semplificato perché il browser del servizio di lettura non si è avviato. "
                     f"Motivo principale: {st['browser_error']}")
        fields = {"status": status, "finished_at": now(), "current_url": None, "error": error[:500] if error else None,
                  "duration_s": int(elapsed()), **count_fields()}
        if plan.get("discover"):
            fields["mapped_count"] = len(queue)
        await patch_job(job_id, fields)
        await drop_state(job_id)
        if trigger != "manual" and (not plan.get("multi") or resumed):  # several sources: recrawl_client sums them up at the end
            await patch_client(cid, {"last_recrawl_status": status, "last_recrawl_error": error[:500] if error else None})
        elif trigger == "manual" and status == "done":
            # a manual crawl that went well also closes the "Aggiornamento automatico da verificare / non riuscito"
            # notice (only that: the other states of the automatic update stay as they are)
            with contextlib.suppress(Exception):
                await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}", "last_recrawl_status": "in.(review,error)"},
                         json={"last_recrawl_status": "done", "last_recrawl_error": None})
        return {"status": status, "error": error, "summary": summary_text()}

    restore = "paused" if prev_status == "paused" else "ready"
    recrawl = trigger != "manual"

    async def review(msg: str) -> dict:
        """Automatic re-crawl that looks like a site problem: nothing removed, the run is 'review' ("da verificare")."""
        log.error("crawl END job=%s status=review %s: %s", job_id, summary_text(), msg)
        await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore})
        return await finish("review", msg)

    async def preflight() -> str | None:
        """Before an automatic re-crawl writes anything: reads a sample of the indexed pages (nothing written).
        Returns why the run must stop when more than half of them cannot be read."""
        known_ok = [u for u in queue if (existing.get(u) or {}).get("status") == "ok" and u not in blocked]
        if len(known_ok) < 3:
            return None  # new or tiny site: nothing to compare with
        sample = known_ok[:: max(1, len(known_ok) // PREFLIGHT_SAMPLE)][:PREFLIGHT_SAMPLE]
        crawler = None
        try:
            crawler = AsyncWebCrawler(config=browser_cfg)
            await crawler.start()
        except Exception:  # noqa: BLE001
            crawler = None  # fetch() reads without browser
        fails: list[str] = []

        async def check(u: str) -> None:
            async with sem:
                st["url"] = u
                res, err = await fetch(crawler, u)
                if err:
                    fails.append(failure_reason(err))
                    return
                md_obj = res.markdown
                md = getattr(md_obj, "raw_markdown", None) or str(md_obj or "")
                nf = looks_not_found((res.metadata or {}).get("title") or "", md, getattr(res, "status_code", None))
                if nf or len(md.split()) < 20:
                    fails.append(nf or "pagina quasi vuota")

        try:
            await asyncio.gather(*(check(u) for u in sample))
        finally:
            if crawler is not None:
                with contextlib.suppress(Exception):
                    await crawler.close()
        log.info("crawl PREFLIGHT job=%s sample=%d failed=%d", job_id, len(sample), len(fails))
        if len(fails) > FAIL_RATIO * len(sample):
            top, n = Counter(fails).most_common(1)[0]
            return (f"Controllo iniziale: {len(fails)} pagine su {len(sample)} già indicizzate non leggibili. Il sito potrebbe essere "
                    "irraggiungibile, bloccare il crawler o aver cambiato struttura: nessuna modifica alla base di conoscenza. "
                    f"Motivo principale ({n}/{len(fails)}): {top}")
        return None

    try:
        if recrawl and plan.get("preflight") and not resumed:
            why = await preflight()
            if why:
                return await review(why)
            plan["preflight"] = False
        while plan["next"] < len(queue):
            batch = queue[plan["next"]: plan["next"] + BATCH_SIZE]
            # a fresh browser per batch keeps memory flat on sites with thousands of pages
            crawler = None
            try:
                crawler = AsyncWebCrawler(config=browser_cfg)
                await crawler.start()
            except Exception as e:  # noqa: BLE001
                crawler = None
                st["browser_error"] = (str(e) or type(e).__name__).strip().splitlines()[0][:200]
                log.error("crawl BROWSER START FAILED job=%s: %s — this batch is read without browser (plain HTTP)", job_id, st["browser_error"])
                with contextlib.suppress(Exception):
                    await patch_job(job_id, {"error": f"Il browser del servizio di lettura non si avvia: pagine lette in modo semplificato. Motivo principale: {st['browser_error']}"})
            try:
                await asyncio.gather(*(one(crawler, u) for u in batch))
            finally:
                if crawler is not None:
                    with contextlib.suppress(Exception):
                        await crawler.close()
            if JOB_CONTROL.get(job_id) == "stop" or st.get("halt"):
                break  # the pages of this batch that were not started stay unprocessed
            plan.update(next=plan["next"] + len(batch), unlinked=sorted(unlinked), counts=dict(counts), reasons=dict(reasons),
                        done=st["done"], errors=st["errors"], elapsed=elapsed())
            await save_state(job_id, plan)
            await progress(force=True)
            if JOB_CONTROL.get(job_id) == "stop":
                break
            for u in queue[plan["next"]:]:  # pages discovered while crawling join the live list
                pages_live["states"].setdefault(u, ["queued", ""])

        if JOB_CONTROL.pop(job_id, None) == "stop":
            left = sum(1 for s in pages_live["states"].values() if s[0] == "queued")
            msg = f"Interrotto dall’utente: {left} pagine non elaborate. Il contenuto già indicizzato resta attivo."
            log.info("crawl STOPPED job=%s %s", job_id, summary_text())
            await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore, "last_crawl_at": now()})
            return await finish("cancelled", msg)

        done, errors = st["done"], st["errors"]
        processed = done + errors
        top_reason = f" Motivo principale: {reasons.most_common(1)[0][0]}" if reasons else ""
        # automatic re-crawl that looks like a site problem: nothing removed, nothing marked as missing
        if recrawl and st.get("halt"):
            return await review(f"{st['halt']} Nessuna pagina rimossa: il contenuto già indicizzato resta attivo.{top_reason}")
        if recrawl and done == 0:
            return await review(f"Nessuna pagina letta ({errors} non riuscite): il sito potrebbe essere irraggiungibile. "
                                f"Nessuna modifica alla base di conoscenza.{top_reason}")
        if recrawl and processed and errors > FAIL_RATIO * processed:
            return await review(f"{errors} pagine su {processed} non riuscite (più del 50%): nessuna pagina rimossa, il contenuto già "
                                f"indicizzato resta attivo.{top_reason}")

        held = None
        lost = len(gone_list) + len(missing_list)
        if lost:
            base = max(1, int(plan.get("indexed_before") or 0))
            if lost >= 10 and lost > 0.5 * base:
                held = (f"{lost} pagine su {base} indicizzate risultano sparite (404/410): troppe per un cambiamento normale del sito, "
                        "nessuna è stata rimossa. Controlla il sito: al prossimo aggiornamento verranno verificate di nuovo.")
                log.error("crawl job=%s: %s", job_id, held)
            else:
                for g in gone_list:
                    await gone(g["url"], g.get("title") or "", g.get("reason") or "404")
                for g in missing_list:  # first confirmed 404/410: content kept, removed only if missing again next run
                    counts["missing"] += 1
                    with contextlib.suppress(Exception):
                        await upsert_page(cid, g["url"], {"gone_checks": 1, "gone_first_at": now(), "last_failed_at": now(),
                                                          "last_error": "Non trovata (404/410 confermato): verrà rimossa se manca anche al prossimo aggiornamento"})
        if plan.get("discover"):
            for url in sorted(unlinked):  # still online but no longer in the sitemap nor linked from any page
                if seen_canonical.get(url) == url and not any(g["url"] == url for g in gone_list):
                    counts["orphan"] += 1
                    with contextlib.suppress(Exception):
                        await upsert_page(cid, url, {"error": "Non più collegata dal sito (assente da sitemap e link), ma ancora online"})

        log_end = f"{summary_text()} in {elapsed():.1f}s (batches of {BATCH_SIZE})"
        # a few pages in error next to the ones read: "done" with pages to check (error_count), never a red "Errore"
        if errors and done and errors > done:
            top, n = reasons.most_common(1)[0]
            msg = (f"{errors} pagine su {errors + done} non hanno dato risultati: il contenuto già indicizzato resta attivo. "
                   f"Motivo principale ({n}/{errors}): {top}")
            log.error("crawl END job=%s status=error (majority failed) %s: %s", job_id, log_end, msg)
            await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore, "last_crawl_at": now()})
            return await finish("error", msg)
        if done == 0 and errors > 0:
            top, n = reasons.most_common(1)[0] if reasons else ("errore sconosciuto", errors)
            msg = (("La pagina non ha dato risultati: non si apre o non è una pagina leggibile." if errors == 1 else
                    f"Nessuna delle {errors} pagine ha dato risultati: non si aprono o non sono pagine leggibili.")
                   + f" Motivo principale ({n}/{errors}): {top}")
            log.error("crawl END job=%s status=error done=0 %s: %s", job_id, log_end, msg)
            # the previous content stays active: the client keeps answering; manual crawls of a new client are flagged
            had_content = any((r.get("chunk_count") or 0) > 0 for r in existing.values())
            await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore if had_content or trigger != "manual" else "error"})
            return await finish("error", msg)
        await sb("PATCH", "wa_clients", params={"id": f"eq.{cid}"}, json={"status": restore, **({} if held else {"last_crawl_at": now()})})
        status = ("review" if recrawl else "error") if held else "done"
        log.info("crawl END job=%s status=%s %s%s", job_id, status, log_end,
                 f" (top error: {reasons.most_common(1)[0][0]})" if reasons else "")
        return await finish(status, held)
    except Exception as e:  # noqa: BLE001
        msg = f"Il crawling si è fermato per un problema tecnico del servizio di lettura: riprova tra qualche minuto. Motivo principale: {(str(e) or type(e).__name__)[:400]}"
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


async def sitemap_seeds(domain: str) -> tuple[str, list[str], bool]:
    """Resolves the site's real root (scheme + host after redirects) and reads its sitemaps (a handful of requests).
    Also returns whether the home page answered at all (any HTTP status below 500)."""
    root = domain if domain.startswith("http") else f"https://{domain}"
    home_ok = False
    async with httpx.AsyncClient(timeout=20, follow_redirects=True, headers={"User-Agent": BROWSER_UA, "Accept-Language": "it,en;q=0.8"}) as c:
        try:
            r0 = await c.get(root)
            home_ok = r0.status_code < 500
            if same_site(str(r0.url), root):
                fu = urlparse(str(r0.url))
                root = f"{fu.scheme}://{fu.netloc}/"
        except Exception:
            pass
        urls = await fetch_sitemap_urls(root, c)
    return root, sorted(urls), home_ok


async def recrawl_client(cid: str, trigger: str = "scheduled") -> dict:
    """Incremental re-crawl of one client, source by source (migration 0033: the main site first, then the other sites):
    each source is a job of its own with its own rules and the same protections (a source that does not answer is
    "da verificare" and nothing of it is touched; the other sources go on). Seeds = home page + sitemap + pages already
    known of that source; every crawled page adds its links of the same source. Unchanged pages are not re-embedded,
    confirmed 404/410 pages are removed. Recorded in wa_crawl_jobs (source_url) and on the client (the worst outcome)."""
    client = await get_client(cid)
    await patch_client(cid, {"last_recrawl_at": now(), "last_recrawl_status": "running", "last_recrawl_error": None})
    sources = [x for x in client_sources(client) if x.get("url")]
    if not sources:
        msg = "Il cliente non ha un sito principale impostato"
        await patch_client(cid, {"last_recrawl_status": "error", "last_recrawl_error": msg})
        return {"status": "error", "error": msg}
    multi = len(sources) > 1
    results: list[tuple[dict, dict]] = []
    for src in sources:
        results.append((src, await recrawl_source(client, src, trigger, sources, multi)))
        client = await get_client(cid)  # status / rules may have changed during the run
    if not multi:
        return results[0][1]
    rank = {"error": 4, "review": 3, "cancelled": 2, "skipped": 1, "done": 0}
    worst = max((r.get("status") or "done" for _, r in results), key=lambda x: rank.get(x, 0))
    notes = [f"{source_name(x)}: {r.get('error')}" for x, r in results if r.get("error")]
    await patch_client(cid, {"last_recrawl_status": worst, "last_recrawl_error": " · ".join(notes)[:500] or None})
    summary = " | ".join(f"{source_name(x)}: {r.get('summary') or r.get('status')}" for x, r in results)
    return {"status": worst, "error": " · ".join(notes) or None, "summary": summary}


async def recrawl_source(client: dict, src: dict, trigger: str, sources: list[dict], multi: bool) -> dict:
    """Re-crawl of one source of a client (see recrawl_client)."""
    cid = client["id"]
    label = source_name(src)

    async def client_state(fields: dict) -> None:  # with several sources the client's outcome is written at the end
        if not multi or "last_recrawl_job_id" in fields:
            await patch_client(cid, fields)

    running = await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{cid}", "status": BUSY_JOB, "select": "id"})
    if running:
        job = await create_job(cid, "skipped", 0, trigger)
        msg = "Saltato: un altro crawl era già in corso"
        await patch_job(job["id"], {"finished_at": now(), "error": msg, "source_url": src["url"]})
        await client_state({"last_recrawl_status": "skipped", "last_recrawl_error": msg, "last_recrawl_job_id": job["id"]})
        log.info("recrawl SKIPPED client=%s source=%s: %s", cid, src["url"], msg)
        return {"status": "skipped", "error": msg}

    job = await create_job(cid, "mapping", 0, trigger)
    _running_jobs.add(job["id"])
    t0 = time.time()
    try:
        await patch_job(job["id"], {"started_at": now(), "heartbeat_at": now(), "source_url": src["url"]})
        await client_state({"last_recrawl_job_id": job["id"]})
        log.info("recrawl START client=%s (%s) job=%s trigger=%s source=%s", cid, client.get("name"), job["id"], trigger, src["url"])
        try:
            inc, exc = source_rules(src)
            off = auto_off(client)
            blocked = await manual_exclusions(cid)  # pages excluded by hand never come back
            root, sitemap, home_ok = await sitemap_seeds(src["url"])
            if not sitemap and not home_ok:
                # zero pages found: the site does not answer. Nothing is touched, the run is flagged "da verificare"
                msg = (f"Nessuna pagina trovata{f' su {label}' if multi else ''}: il sito non risponde e non ha sitemap leggibili "
                       "(sito giù o blocco). Nessuna modifica alla base di conoscenza.")
                log.error("recrawl REVIEW client=%s job=%s: %s", cid, job["id"], msg)
                await patch_job(job["id"], {"status": "review", "finished_at": now(), "current_url": None, "error": msg, "duration_s": int(time.time() - t0)})
                await client_state({"last_recrawl_status": "review", "last_recrawl_error": msg})
                return {"status": "review", "error": msg}
            mine = (lambda u: source_of(u, sources)["id"] == src["id"]) if multi else (lambda u: True)
            sitemap_ok = [u for u in sitemap if mine(u) and u not in blocked and allowed_by_rules(u, inc, exc) and not excluded_reason(u, inc, off)]
            pages = [p for p in await sb_all("wa_pages", {"client_id": f"eq.{cid}", "kind": "eq.page", "select": "id,url,status,enabled"})
                     if not p["url"].startswith("http") or mine(p["url"])]
            for p in pages:  # service pages indexed in the past: switched off with the reason, nothing deleted
                reason = p["url"].startswith("http") and p.get("enabled") and excluded_reason(p["url"], inc, off)
                if reason:
                    await sb("PATCH", "wa_pages", params={"id": f"eq.{p['id']}"}, json={"enabled": False, "status": "excluded", "error": f"Esclusa automaticamente: {reason}"})
            known = [p for p in pages if p["url"].startswith("http") and p["url"] not in blocked and allowed_by_rules(p["url"], inc, exc) and not excluded_reason(p["url"], inc, off)]
            live_known = [p["url"] for p in known if p.get("status") in ("ok", "pending", "empty", "failed")]
            # a section (https://site.ch/blog) starts from its own address, a site from its home page
            home = normalize(src["url"] if _src_path(src["url"]) else root, root, site=root) or root
            home_allowed = home not in blocked and allowed_by_rules(home, inc, exc) and not excluded_reason(home, inc, off)
            seeds = list(dict.fromkeys([home, *sitemap_ok, *live_known]))
            unlinked = set(live_known) - set(sitemap_ok) - {home}
            plan = new_plan(trigger, seeds, prev_status=client.get("status") or "new", discover=True, root=root, unlinked=unlinked,
                            probe=[] if home_allowed else [home],
                            indexed_before=sum(1 for p in known if p.get("status") == "ok"))
            plan["preflight"] = True  # a sample of indexed pages is read before anything is written
            plan.update({"inc": inc, "exc": exc, "source_id": src["id"], "multi": multi})
            log.info("recrawl PLAN client=%s source=%s root=%s sitemap=%d allowed=%d known=%d seeds=%d", cid, src["url"], root, len(sitemap), len(sitemap_ok), len(live_known), len(seeds))
            await patch_job(job["id"], {"mapped_count": len(sitemap_ok), "total_count": len(seeds), "heartbeat_at": now()})
            await save_state(job["id"], plan)
            result = await run_job(client, job["id"], plan)
        except Exception as e:  # noqa: BLE001
            msg = (str(e) or type(e).__name__)[:500]
            log.error("recrawl FAILED client=%s job=%s: %s", cid, job["id"], msg)
            await patch_job(job["id"], {"status": "error", "finished_at": now(), "current_url": None, "error": msg})
            await drop_state(job["id"])
            await client_state({"last_recrawl_status": "error", "last_recrawl_error": msg})
            result = {"status": "error", "error": msg}
    finally:
        _running_jobs.discard(job["id"])
    log.info("recrawl END client=%s source=%s job=%s status=%s in %.1fs %s", cid, src["url"], job["id"], result["status"], time.time() - t0, result.get("summary") or result.get("error") or "")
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
    if await sb("GET", "wa_crawl_jobs", params={"client_id": f"eq.{req.client_id}", "status": BUSY_JOB, "select": "id"}):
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


EXTRACT_VERSION = "3"  # 3: boilerplate filter never removes body/main wrappers (pages re-indexed once)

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


def markdown_from_html(html: str, url: str, *, boilerplate_filter: bool = True) -> str:
    """Same cleaning + markdown as the browser path, from raw HTML (HTTP fallback and the recovery check)."""
    import crawl4ai.content_scraping_strategy as css
    from crawl4ai.markdown_generation_strategy import DefaultMarkdownGenerator

    scraper = getattr(css, "LXMLWebScrapingStrategy", None) or getattr(css, "WebScrapingStrategy")
    kw = {"excluded_selector": EXCLUDED_SELECTOR} if boilerplate_filter else {}
    scraped = scraper().scrap(url, html, excluded_tags=list(EXCLUDED_TAGS), word_count_threshold=1, **kw)
    cleaned = scraped.cleaned_html if hasattr(scraped, "cleaned_html") else scraped["cleaned_html"]
    md = DefaultMarkdownGenerator().generate_markdown(cleaned, base_url=url)
    return getattr(md, "raw_markdown", None) or str(md or "")


def visible_words(html: str) -> int:
    """Words of real content a visitor reads (raw HTML without scripts, menus, header, footer, forms, cookie banners and
    share bars): the yardstick to tell a page that is really empty from an extraction that lost its text."""
    try:
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html or "", "html.parser")
        for t in soup(["script", "style", "noscript", "template", "svg", "head", *EXCLUDED_TAGS]):
            t.decompose()
        with contextlib.suppress(Exception):
            for t in soup.select(VISIBLE_SKIP_SELECTOR):
                t.decompose()
        return len((soup.body or soup).get_text(" ", strip=True).split())
    except Exception:
        return 0


BROWSER_DOWN = re.compile(r"executable doesn.t exist|playwright install|failed to launch|browsertype\.launch|browser has been closed|"
                          r"browser.*(crash|disconnected)|target crashed|chromium", re.I)
NETWORK = re.compile(r"err_name_not_resolved|err_connection|err_timed_out|err_internet|err_address|err_cert|ssl|certificate|"
                     r"timeout|timed out|connecterror|connect error|readtimeout|getaddrinfo|econnreset|econnrefused|network", re.I)


DOWNLOAD = re.compile(r"err_aborted|download (is )?starting|download_|net::err_blocked_by_response|content-disposition", re.I)


def failure_reason(err: str, url: str | None = None) -> str:
    """Cause of a page that could not be indexed: browser, blocked by the site, network, extraction, file. Stored as the
    technical detail; the dashboard shows a plain sentence and keeps this behind "Dettagli tecnici". A file that is not a
    web page starts with "File, non una pagina web" (the dashboard says so)."""
    first = (err or "errore sconosciuto").strip().splitlines()[0][:220]
    if first.startswith(("Estrazione fallita", "Browser del crawler", "Bloccata", "Errore di rete", "File, non una pagina web")):
        return first
    if (url and FILE_EXT.search(urlparse(url).path or "")) or DOWNLOAD.search(err or ""):
        return f"File, non una pagina web: {first}"
    if BROWSER_DOWN.search(err or ""):
        return f"Browser del crawler non disponibile: {first}"
    if BLOCKED.search(err or ""):
        return f"Bloccata dal sito (anti-bot, 403/429 o risposta vuota): {first}"
    if NETWORK.search(err or ""):
        return f"Errore di rete: {first}"
    return f"Errore: {first}"


async def http_fallback(url: str):
    """Last resort without a browser: plain GET + the same cleaning and markdown as the browser path.
    Returns an object shaped like a Crawl4AI result, or None."""
    try:
        async with httpx.AsyncClient(timeout=25, follow_redirects=True, headers={"User-Agent": BROWSER_UA, "Accept-Language": "it,en;q=0.8"}) as c:
            r = await c.get(url)
        if r.status_code != 200 or "text/html" not in r.headers.get("content-type", "") or len(r.text) < 200:
            log.info("HTTP fallback url=%s: HTTP %s %s", url, r.status_code, r.headers.get("content-type", ""))
            return None
        from bs4 import BeautifulSoup

        md = markdown_from_html(r.text, str(r.url))
        title_tag = BeautifulSoup(r.text[:20000], "html.parser").title
        return SimpleNamespace(success=True, status_code=200, html=r.text, markdown=md, redirected_url=str(r.url),
                               metadata={"title": title_tag.get_text(strip=True) if title_tag else ""}, via_http=True,
                               response_headers=dict(r.headers))
    except Exception as e:  # noqa: BLE001
        log.info("HTTP fallback failed url=%s: %s", url, e)
        return None

# Boilerplate that is not in <nav>/<footer>/<header>: cookie / consent banners, breadcrumbs, share bars, skip links
# Never the page structure itself: themes and plugins put classes such as "cookies-not-set" (Cookie Notice) or
# "rounded-social-menu" on <body> / wrappers, and "[class*='cookie']" then removed the whole page (title kept, 0 words).
_STRUCTURE = ":not(html):not(body):not(main):not(article):not([role='main']):not(#page):not(#content):not(#main):not(.site):not(.site-content)"
EXCLUDED_SELECTOR = ", ".join(sel + _STRUCTURE for sel in [
    "[id*='cookie' i]", "[class*='cookie' i]", "[id*='consent' i]", "[class*='consent' i]", "[class*='gdpr' i]",
    "[class*='breadcrumb' i]", "[role='navigation']", "[class*='share' i]", "[class*='social' i]", ".skip-link", "[class*='newsletter' i]",
])
# kept apart on purpose: the "is this page really empty?" check must not depend on the extraction filter it verifies
VISIBLE_SKIP_SELECTOR = EXCLUDED_SELECTOR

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


DATE_FIELDS = {"published_at", "published_source", "modified_at", "modified_source", "estimated_date", "estimated_date_text"}  # migration 0018
PAGE_EXT_FIELDS = {"last_error", "last_failed_at", "auto_added_at", "gone_checks", "gone_first_at"} | DATE_FIELDS  # migrations 0010, 0018, 0025


async def upsert_page(cid: str, url: str, fields: dict) -> dict:
    if not url.startswith("http"):  # safety net: manual documents/FAQ/texts (wisi://…) are never written by the crawler
        raise RuntimeError(f"URL non valido per il crawler: {url[:80]}")
    try:
        rows = await sb("POST", "wa_pages", params={"on_conflict": "client_id,url"}, json={"client_id": cid, "url": url, "kind": "page", **fields}, prefer="resolution=merge-duplicates,return=representation")
    except RuntimeError as e:
        base = {k: v for k, v in fields.items() if k not in PAGE_EXT_FIELDS}
        if base == fields or ("column" not in str(e).lower() and "PGRST204" not in str(e)):
            raise
        log.warning("wa_pages: extended columns missing (apply migrations 0010 and 0018): %s", str(e)[:200])
        if "last_error" in fields and "error" not in base and "status" not in base:
            base["error"] = f"Ultimo tentativo fallito: {fields['last_error']}"[:300]
        rows = await sb("POST", "wa_pages", params={"on_conflict": "client_id,url"}, json={"client_id": cid, "url": url, "kind": "page", **base}, prefer="resolution=merge-duplicates,return=representation")
    return rows[0]


async def mark_empty(cid: str, url: str, title: str, words: int, reason: str | None) -> None:
    """Page with nothing to index (too short, 404…): keep the row for visibility, remove any old chunks."""
    page = await upsert_page(cid, url, {"title": title, "status": "empty", "chunk_count": 0, "word_count": words, "content_hash": None, "error": reason, "last_crawled_at": now()})
    await sb("DELETE", "wa_chunks", params={"page_id": f"eq.{page['id']}"})


async def index_page(cid: str, url: str, title: str, md: str, anchors, prev: dict | None, dates: dict | None = None) -> str:
    """Returns the outcome: new | updated | unchanged | empty. `prev` = the page's current row (or None), `anchors` =
    callable returning the heading → id map (only parsed when the page has to be re-chunked), `dates` = the page's
    dates (dates.page_dates), written even when the text is unchanged (no re-embedding needed to date old pages)."""
    dates = dates or {}
    text = (md or "").strip()
    words = len(text.split())
    if words < 20:
        await mark_empty(cid, url, title, words, None)
        return "empty"
    # the fingerprint includes the extraction/chunking version: new rules re-embed every page once, then only changes
    h = hashlib.sha256(f"{EXTRACT_VERSION}:{CHUNKER_VERSION}:{text}".encode()).hexdigest()[:32]
    if prev and prev.get("content_hash") == h:
        # unchanged: no chunking, no embeddings, no chunk writes; only the verification date moves
        fields: dict = {"last_crawled_at": now(), **dates}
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
    await upsert_page(cid, url, {"title": title, "status": "ok", "chunk_count": len(rows), "word_count": words, "content_hash": h, "error": None, "last_error": None, "last_crawled_at": now(), **dates})
    return "updated" if prev and prev.get("content_hash") else "new"


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


@app.get("/health")
async def health():
    return {"ok": True, "time": time.time()}
