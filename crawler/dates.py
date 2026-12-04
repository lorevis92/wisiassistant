"""
Dates of a crawled page (migration 0018): when the site says it was published / last modified, and, only when the site
declares nothing, the most significant date written in the text ("data stimata", kept apart from the declared ones).

Declared sources, best first:
  published: JSON-LD datePublished · meta article:published_time & co. · <time class="published"> · date in the URL (/2024/04/)
  modified:  JSON-LD dateModified · meta article:modified_time / og:updated_time & co. · <time class="updated"> ·
             sitemap <lastmod> · Last-Modified header (ignored when it is just "now", i.e. a dynamic page)
Nothing found → everything None: the assistant then treats the page as undated.
"""
from __future__ import annotations

import json
import re
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlparse

MIN_YEAR = 1995

MONTHS = {
    # italiano
    "gennaio": 1, "febbraio": 2, "marzo": 3, "aprile": 4, "maggio": 5, "giugno": 6, "luglio": 7, "agosto": 8,
    "settembre": 9, "ottobre": 10, "novembre": 11, "dicembre": 12,
    # english
    "january": 1, "february": 2, "march": 3, "april": 4, "may": 5, "june": 6, "july": 7, "august": 8,
    "september": 9, "october": 10, "november": 11, "december": 12,
    # deutsch
    "januar": 1, "jänner": 1, "februar": 2, "märz": 3, "mai": 5, "juni": 6, "juli": 7, "oktober": 10, "dezember": 12,
    # français
    "janvier": 1, "février": 2, "fevrier": 2, "mars": 3, "avril": 4, "juin": 6, "juillet": 7, "août": 8, "aout": 8,
    "septembre": 9, "octobre": 10, "novembre": 11, "décembre": 12, "decembre": 12,
}
_MONTH_RX = "|".join(sorted((re.escape(m) for m in MONTHS), key=len, reverse=True))
_TEXT_DATES = [
    # 15 maggio 2026 · 1° marzo 2025 · 3. Mai 2024
    ("dmy", re.compile(rf"\b(\d{{1,2}})(?:°|º|\.|er)?\s+({_MONTH_RX})\s+(\d{{4}})\b", re.I)),
    # May 15, 2026
    ("mdy", re.compile(rf"\b({_MONTH_RX})\s+(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(\d{{4}})\b", re.I)),
    # 15/05/2026 · 15-05-2026 · 15.05.2026
    ("num", re.compile(r"\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})\b")),
    # 2026-05-15
    ("iso", re.compile(r"\b(\d{4})-(\d{2})-(\d{2})\b")),
    # maggio 2026 (month + year, no day)
    ("my", re.compile(rf"\b({_MONTH_RX})\s+(\d{{4}})\b", re.I)),
]

PUBLISHED_META = ("article:published_time", "og:published_time", "datepublished", "date", "pubdate", "publish-date",
                  "publish_date", "dc.date", "dc.date.issued", "dcterms.created", "dcterms.issued", "sailthru.date", "parsely-pub-date")
MODIFIED_META = ("article:modified_time", "og:updated_time", "datemodified", "last-modified", "dcterms.modified", "dc.date.modified", "revised")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def parse_when(value) -> datetime | None:
    """ISO 8601 (with or without time / zone), HTTP dates; None for anything implausible (before 1995, > 2 days ahead)."""
    if not value:
        return None
    s = str(value).strip()
    if not s:
        return None
    dt = None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00").replace(" ", "T", 1) if re.match(r"\d{4}-\d{2}-\d{2} \d", s) else s.replace("Z", "+00:00"))
    except ValueError:
        m = re.match(r"(\d{4})-(\d{2})-(\d{2})", s)
        if m:
            try:
                dt = datetime(int(m[1]), int(m[2]), int(m[3]))
            except ValueError:
                dt = None
        else:
            try:
                dt = parsedate_to_datetime(s)
            except (TypeError, ValueError, IndexError):
                dt = None
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    if dt.year < MIN_YEAR or dt > _now() + timedelta(days=2):
        return None
    return dt


def _jsonld_nodes(soup) -> list[dict]:
    out: list[dict] = []

    def walk(x):
        if isinstance(x, list):
            for i in x:
                walk(i)
        elif isinstance(x, dict):
            out.append(x)
            for k in ("@graph", "mainEntity", "mainEntityOfPage", "itemListElement"):
                if k in x:
                    walk(x[k])

    for tag in soup.find_all("script", type=lambda t: t and "ld+json" in t.lower()):
        try:
            walk(json.loads(tag.string or tag.get_text() or ""))
        except Exception:  # noqa: BLE001 - broken JSON-LD is common, it is just ignored
            continue
    return out


def _types(node: dict) -> str:
    t = node.get("@type")
    return " ".join(t) if isinstance(t, list) else str(t or "")


def _from_jsonld(soup) -> tuple[datetime | None, datetime | None]:
    """Article-like nodes first (the page's own story), then WebPage (Yoast & co.), then anything else.
    Events are skipped: their dates are when the event happens, not when the page was written."""
    nodes = [n for n in _jsonld_nodes(soup) if "Event" not in _types(n)]

    def rank(n: dict) -> int:
        t = _types(n)
        return 0 if re.search(r"Article|Posting|Report|NewsArticle", t) else 1 if "WebPage" in t else 2

    pub = mod = None
    for n in sorted(nodes, key=rank):
        pub = pub or parse_when(n.get("datePublished") or n.get("dateCreated"))
        mod = mod or parse_when(n.get("dateModified"))
        if pub and mod:
            break
    return pub, mod


def _from_meta(soup) -> tuple[datetime | None, datetime | None]:
    found: dict[str, str] = {}
    for m in soup.find_all("meta"):
        key = (m.get("property") or m.get("name") or m.get("itemprop") or m.get("http-equiv") or "").strip().lower()
        if key and m.get("content") and key not in found:
            found[key] = m["content"]
    pub = next((d for k in PUBLISHED_META if (d := parse_when(found.get(k)))), None)
    mod = next((d for k in MODIFIED_META if (d := parse_when(found.get(k)))), None)
    return pub, mod


def _from_time_tags(soup) -> tuple[datetime | None, datetime | None]:
    """WordPress & co.: <time class="entry-date published" datetime=…> / <time class="updated" …>, itemprop on <time>."""
    pub = mod = None
    for t in soup.find_all("time", attrs={"datetime": True})[:20]:
        cls = " ".join(t.get("class") or []).lower()
        prop = (t.get("itemprop") or "").lower()
        if not pub and ("published" in cls or prop == "datepublished"):
            pub = parse_when(t["datetime"])
        elif not mod and ("updated" in cls or "modified" in cls or prop == "datemodified"):
            mod = parse_when(t["datetime"])
    return pub, mod


_URL_DATE = re.compile(r"/((?:19|20)\d{2})/(0[1-9]|1[0-2])(?:/(0[1-9]|[12]\d|3[01]))?(?=/|$)")


def from_url(url: str) -> datetime | None:
    m = _URL_DATE.search(urlparse(url).path)
    if not m:
        return None
    try:
        return parse_when(datetime(int(m[1]), int(m[2]), int(m[3] or 1), tzinfo=timezone.utc).isoformat())
    except ValueError:
        return None


def from_header(value: str | None, fetched: datetime | None = None) -> datetime | None:
    """Last-Modified, unless it is just the time of the request (dynamic pages send "now")."""
    dt = parse_when(value)
    if dt and dt > (fetched or _now()) - timedelta(minutes=10):
        return None
    return dt


def estimate_from_text(text: str, today: date | None = None) -> tuple[date | None, str | None]:
    """The most significant date written in the text: most cited, with a bonus near the top (where articles put their
    date) and for full dates; ties → the most recent. Only plausible years (1995 … next 3 years). Bare years ("© 2024",
    "edizione 2023") are not dates. Returns (date, as written)."""
    if not text:
        return None, None
    today = today or _now().date()
    head = max(800, len(text) // 5)
    found: list[tuple[date, str, int, bool]] = []  # (date, written, position, has_day)
    taken: list[tuple[int, int]] = []
    for kind, rx in _TEXT_DATES:
        for m in rx.finditer(text):
            if any(a <= m.start() < b for a, b in taken):
                continue
            try:
                if kind == "dmy":
                    d, mo, y = int(m[1]), MONTHS[m[2].lower()], int(m[3])
                elif kind == "mdy":
                    mo, d, y = MONTHS[m[1].lower()], int(m[2]), int(m[3])
                elif kind == "num":
                    d, mo, y = int(m[1]), int(m[2]), int(m[3])
                elif kind == "iso":
                    y, mo, d = int(m[1]), int(m[2]), int(m[3])
                else:
                    mo, y, d = MONTHS[m[1].lower()], int(m[2]), 0
                if not (MIN_YEAR <= y <= today.year + 3):
                    continue
                dd = date(y, mo, d or 1)
            except (ValueError, KeyError):
                continue
            taken.append((m.start(), m.end()))
            found.append((dd, m.group(0).strip(), m.start(), bool(d)))
    if not found:
        return None, None
    freq = Counter(f[0] for f in found)
    best = max(found, key=lambda f: (freq[f[0]] + (1.5 if f[2] < head else 0) + (0.5 if f[3] else 0), f[0]))
    return best[0], best[1][:60]


def page_dates(html: str, url: str, text: str, *, headers: dict | None = None, sitemap_lastmod: str | None = None,
               fetched: datetime | None = None) -> dict:
    """Fields for wa_pages: published_at / published_source, modified_at / modified_source (declared by the site),
    estimated_date / estimated_date_text (only when nothing is declared). Never raises."""
    pub = mod = None
    pub_src = mod_src = None
    try:
        from bs4 import BeautifulSoup

        soup = BeautifulSoup(html or "", "html.parser")
        for src, (p, m) in (("jsonld", _from_jsonld(soup)), ("meta", _from_meta(soup)), ("html", _from_time_tags(soup))):
            if p and not pub:
                pub, pub_src = p, src
            if m and not mod:
                mod, mod_src = m, src
    except Exception:  # noqa: BLE001
        pass
    if not pub and (u := from_url(url)):
        pub, pub_src = u, "url"
    if not mod and (s := parse_when(sitemap_lastmod)):
        mod, mod_src = s, "sitemap"
    if not mod and headers:
        lm = next((v for k, v in headers.items() if str(k).lower() == "last-modified"), None)
        if h := from_header(lm, fetched):
            mod, mod_src = h, "header"
    if pub and mod and mod < pub:  # a "modified" before publication is noise
        mod, mod_src = None, None
    est, est_text = (None, None)
    if not pub and not mod:
        est, est_text = estimate_from_text(text)
    return {
        "published_at": pub.isoformat() if pub else None, "published_source": pub_src,
        "modified_at": mod.isoformat() if mod else None, "modified_source": mod_src,
        "estimated_date": est.isoformat() if est else None, "estimated_date_text": est_text,
    }
