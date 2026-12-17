from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

_BIDI_OVERRIDE_RE = re.compile(r"[\u202a-\u202e\u2066-\u2069]")
_URL_OR_DOMAIN_RE = re.compile(
    r"(?:https?://|www\.|wa\.me/|t\.me/|bit\.ly/|tinyurl\.com/|"
    r"(?:instagram|facebook|tiktok|youtu\.be|youtube)\.com\b|"
    r"\b[a-z0-9-]{2,}\.(?:com(?:\.ar)?|ar|net|org|io|me|ly|xyz|info)\b)",
    re.IGNORECASE,
)
_EMAIL_RE = re.compile(r"\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b", re.IGNORECASE)
_HANDLE_RE = re.compile(r"(?:^|\s)@[a-z0-9_.]{3,}\b", re.IGNORECASE)
_PHONE_CANDIDATE_RE = re.compile(r"(?:\+?\d[\d\s().-]{6,}\d)")
_REPEAT_FLOOD_RE = re.compile(r"(.)\1{6,}")
_HAS_ALNUM_RE = re.compile(r"[a-z0-9áéíóúüñ]", re.IGNORECASE)
_SPACED_LETTERS_RE = re.compile(
    r"(?<![a-z0-9])(?:[a-z0-9@!$][\s._-]{1,2}){2,}[a-z0-9@!$](?![a-z0-9])"
)

_LEET_MAP = str.maketrans(
    {
        "4": "a",
        "@": "a",
        "3": "e",
        "1": "i",
        "!": "i",
        "0": "o",
        "5": "s",
        "$": "s",
        "7": "t",
    }
)

# Safe everyday/hydrological words stripped before checking profanity patterns (prevents Scunthorpe false positives)
_SAFE_WHITELIST_RE = re.compile(
    r"\b(?:"
    r"vehiculos?|circula(?:r|n|cion)?|calculo|articulos?|aforos?|apenas|"
    r"depende|control|petroleo|recoger|acoger|disputa|computadoras?|"
    r"chorro|toro|quebrada|condorito|cajones|barro|marron|crecida|"
    r"basura|sucia|ramas|rocas|piedras|desborde|vado|balneario"
    r")\b"
)

_OFFENSIVE_WORDS = (
    # Insultos y vulgaridades graves (rioplatense / español general)
    r"put[oa]s?",
    r"pelotud[oa]s?",
    r"bolud[oa]s?",
    r"forr[oa]s?",
    r"hijos?\s+de\s+puta",
    r"hdp",
    r"la\s+concha\s+de\s+tu\s+madre",
    r"concha(?:s|udo|uda)?",
    r"conchud[oa]s?",
    r"cajeta",
    r"mierda",
    r"carajo",
    r"culiad[oa]s?",
    r"culead[oa]s?",
    r"orto",
    r"pajer[oa]s?",
    r"chot[oa]s?",
    r"verga",
    r"pija",
    r"poronga",
    r"garca",
    r"sorete",
    r"tarad[oa]s?",
    r"imbecil(?:es)?",
    r"estupid[oa]s?",
    r"idiota",
    r"malparid[oa]s?",
    r"gonorrea",
    r"gil(?:es)?\s+de\s+mierda",
    # Discriminación / slurs
    r"puto\s+de\s+mierda",
    r"maricon(?:es|a)?",
    r"marica",
    r"trol[oa]s?",
    r"mogolic[oa]s?",
    r"retrasad[oa]s?",
    r"subnormal(?:es)?",
    r"negro\s+de\s+mierda",
    r"villero\s+de\s+mierda",
    r"bolita\s+de\s+mierda",
    r"sudaca",
    r"nazi",
    # Amenazas explícitas
    r"te\s+(?:voy\s+a\s+)?matar",
    r"te\s+mato",
    r"ojala\s+se\s+(?:mueran|ahoguen)",
    r"mueran(?:se)?",
    # Inglés común
    r"fuck(?:ing|er|ed)?",
    r"shit",
    r"bitch(?:es)?",
    r"asshole",
    r"cunt",
    r"faggot",
    r"nigger",
)
_OFFENSIVE_RE = re.compile(r"\b(?:" + "|".join(_OFFENSIVE_WORDS) + r")\b")

_MODERATION_NOTICES = {
    "offensive_language": "Publicamos tu aviso sin el comentario porque contenía lenguaje ofensivo.",
    "links_or_contact": "Publicamos tu aviso sin el comentario (no se permiten enlaces, redes ni teléfonos).",
    "spam_formatting": "Publicamos tu aviso sin el comentario porque el texto no era válido.",
}


@dataclass(frozen=True)
class ModerationResult:
    allowed: bool
    cleaned_note: str | None
    reason: str | None
    notice: str | None


def sanitize_note_text(raw: str | None) -> str | None:
    """Remove invisible/control characters and collapse whitespace without altering valid words."""
    if raw is None:
        return None
    normalized_ws = raw.replace("\r", " ").replace("\n", " ").replace("\t", " ")
    filtered = "".join(
        ch for ch in normalized_ws if unicodedata.category(ch) not in ("Cc", "Cf")
    )
    cleaned = re.sub(r"\s+", " ", filtered).strip()
    return cleaned or None


def _has_excessive_combining_marks(text: str) -> bool:
    nfd = unicodedata.normalize("NFD", text)
    total_marks = 0
    consecutive_marks = 0
    for ch in nfd:
        if unicodedata.category(ch) == "Mn":
            total_marks += 1
            consecutive_marks += 1
            if consecutive_marks >= 3:
                return True
        else:
            consecutive_marks = 0
    base_len = max(1, len(text))
    return total_marks > max(6, base_len // 2)


def _strip_accents_lower(text: str) -> str:
    nfd = unicodedata.normalize("NFD", text.lower())
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")


def _deleet_tokens(text: str) -> str:
    def _replace_tok(match: re.Match[str]) -> str:
        tok = match.group(0)
        if re.search(r"[a-z]", tok):
            return tok.translate(_LEET_MAP)
        return tok

    return re.sub(r"[a-z0-9@!$]+", _replace_tok, text)


def _matches_profanity(text: str) -> bool:
    base = _strip_accents_lower(text)
    base = _SAFE_WHITELIST_RE.sub(" ", base)

    deleet = _deleet_tokens(base)
    deleet = _SAFE_WHITELIST_RE.sub(" ", deleet)

    candidates = [
        base,
        deleet,
        re.sub(r"(.)\1{2,}", r"\1\1", deleet),
        re.sub(r"(.)\1+", r"\1", deleet),
    ]

    for m in _SPACED_LETTERS_RE.finditer(base):
        joined = re.sub(r"[\s._-]+", "", m.group(0))
        joined_deleet = joined.translate(_LEET_MAP)
        candidates.append(joined)
        candidates.append(joined_deleet)
        candidates.append(re.sub(r"(.)\1+", r"\1", joined_deleet))

    return any(_OFFENSIVE_RE.search(c) for c in candidates)


def _has_phone_number(text: str) -> bool:
    for m in _PHONE_CANDIDATE_RE.finditer(text):
        digit_count = sum(ch.isdigit() for ch in m.group(0))
        if digit_count >= 8:
            return True
    return False


def moderate_note(note: str | None) -> ModerationResult:
    """Inspect a user report note locally and strip abusive, promotional, or spammy text."""
    if note is not None and _BIDI_OVERRIDE_RE.search(note):
        reason = "spam_formatting"
        return ModerationResult(False, None, reason, _MODERATION_NOTICES[reason])

    cleaned = sanitize_note_text(note)
    if cleaned is None:
        return ModerationResult(True, None, None, None)

    if (
        _has_excessive_combining_marks(cleaned)
        or not _HAS_ALNUM_RE.search(cleaned)
        or _REPEAT_FLOOD_RE.search(cleaned.lower())
    ):
        reason = "spam_formatting"
        return ModerationResult(False, None, reason, _MODERATION_NOTICES[reason])

    if (
        _URL_OR_DOMAIN_RE.search(cleaned)
        or _EMAIL_RE.search(cleaned)
        or _HANDLE_RE.search(cleaned)
        or _has_phone_number(cleaned)
    ):
        reason = "links_or_contact"
        return ModerationResult(False, None, reason, _MODERATION_NOTICES[reason])

    if _matches_profanity(cleaned):
        reason = "offensive_language"
        return ModerationResult(False, None, reason, _MODERATION_NOTICES[reason])

    return ModerationResult(True, cleaned, None, None)
