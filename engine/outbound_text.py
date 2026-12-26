"""Model text made safe to post to chat apps and webhook receivers.

Model output is Markdown written by an LLM that read web pages and news, so
it can carry links and images that a chat app would fetch on its own (an
image or link preview loads the moment the message arrives) or present as
trusted. Before any model text leaves the app in a webhook or a Telegram
message it goes through ``plain_text``:

- invisible characters (zero-width, direction marks) are removed and the
  text is NFKC-normalised, so look-alike and split spellings collapse to
  their plain form before anything is matched;
- images become ``(image: alt)`` and links keep only their text;
- the characters that Telegram, Slack and Discord read as formatting or as
  link and mention syntax (``* _ ` ~ [ ] < > |``) are removed, so our own
  message template is the only formatting in the message;
- every address is dropped: any ``scheme://`` or ``scheme:`` link, IP
  addresses and e-mail addresses; any other dot between two characters
  becomes ``(.)`` (``example(.)lol``), so no chat app can read a domain;
- ``@`` before a name loses its effect, so no mention reaches anyone.

The steps repeat until the text stops changing, so removing one character
can never assemble an address that was not there before.

The app's own text (stance, conviction, disclaimer) is added after this, so
it keeps its formatting.
"""

from __future__ import annotations

import re
import unicodedata

_IMAGE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_REF_LINK = re.compile(r"\[([^\]]+)\]\[[^\]]*\]")
_REF_DEF = re.compile(r"^\s*\[[^\]]+\]:\s*\S+.*$", re.MULTILINE)
_HTML_TAG = re.compile(r"<[^>\n]{1,500}>")
_FORMAT_CHARS = str.maketrans("", "", "*_`~[]<>|")
# Any "scheme://..." and any "scheme:" link that chat apps or the OS open,
# wherever it starts (also right after a digit or a letter).
_URL = re.compile(
    r"(?i)(?:[a-z][a-z0-9+.\-]{0,30}:/+[^\s)]*|"
    r"(?:javascript|vbscript|file|mailto|tel|sms|tg|callto|skype|intent|slack|"
    r"discord|whatsapp|signal|ms-[a-z\-]+|https?|ftp):(?=[^\s)])[^\s)]+|"
    r"data:[a-z]+/[^\s)]*)"
)
_IP = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:/[^\s)]*)?")
_EMAIL = re.compile(r"(?i)[\w.+\-]{1,64}@(?:[a-z0-9\-]{1,63}\.){1,8}[a-z]{2,24}\b")
# A dot between two non-space characters is what makes a domain, whatever
# the script or the ending, so it becomes "(.)". Kept: decimals ("3.5"),
# single-letter abbreviations ("e.g.", "U.S.", "BRK.B") and a dot before
# punctuation or a space (sentence ends, "etc.)").
_DOT = re.compile(r"(?<=\S)\.(?=[^\s()\]}>,;:!?\"'.\u2026])")
_ENCODED_DOT = re.compile(r"(?i)%2e")
# Characters that render as nothing but survive NFKC and are not format
# (Cf) characters: combining grapheme joiner, variation selectors, Hangul
# and Mongolian fillers.
_IGNORABLE = re.compile(
    "[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u3164\ufe00-\ufe0f\uffa0"
    "\U000e0100-\U000e01ef]"
)
_MENTION = re.compile(r"@(?=\w)")
_SPACES = re.compile(r"[ \t]{2,}")
_MAX_PASSES = 10
# Longer model text is cut before cleaning; chat messages are far shorter.
_MAX_INPUT_CHARS = 20_000


def _invisible_removed(s: str) -> str:
    s = unicodedata.normalize("NFKC", s).replace("\u3002", ".")
    s = _IGNORABLE.sub("", s)
    return "".join(ch for ch in s if unicodedata.category(ch) != "Cf")


def _word_char(ch: str) -> bool:
    return ch.isalnum() or unicodedata.category(ch).startswith("M")


def _keep_dot(s: str, i: int) -> bool:
    """A decimal point, or a lone letter after the dot ("e.g.", "U.S.",
    "BRK.B"). No domain ends in a single letter."""
    left, right = s[i - 1], s[i + 1]
    if left.isdigit() and right.isdigit():
        return True
    return right.isalpha() and (i + 2 >= len(s) or not _word_char(s[i + 2]))


def _dots_broken(s: str) -> str:
    return _DOT.sub(lambda m: "." if _keep_dot(s, m.start()) else "(.)", s)


def _one_pass(s: str) -> str:
    s = _invisible_removed(s)
    s = _IMAGE.sub(lambda m: f"(image: {m.group(1).strip()})" if m.group(1).strip() else "(image)", s)
    s = _LINK.sub(lambda m: m.group(1), s)
    s = _REF_LINK.sub(lambda m: m.group(1), s)
    s = _REF_DEF.sub("", s)
    s = _HTML_TAG.sub("", s)
    s = s.translate(_FORMAT_CHARS)
    s = _URL.sub("(link removed)", s)
    s = _EMAIL.sub("(address removed)", s)
    s = _IP.sub("(link removed)", s)
    s = _ENCODED_DOT.sub("(.)", s)
    s = _dots_broken(s)
    s = _MENTION.sub("@ ", s)
    s = _SPACES.sub(" ", s)
    return s


def plain_text(text: object) -> str:
    """Model Markdown as plain text with no addresses, images or formatting."""
    s = str(text or "")
    if len(s) > _MAX_INPUT_CHARS:
        s = s[:_MAX_INPUT_CHARS] + " (text shortened)"
    for _ in range(_MAX_PASSES):
        nxt = _one_pass(s)
        if nxt == s:
            break
        s = nxt
    else:
        # Still changing after the pass limit: send nothing rather than
        # something half-cleaned.
        return "(text removed)"
    return s.strip()
