from __future__ import annotations

import sys
from pathlib import Path

import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.moderation import moderate_note, sanitize_note_text  # noqa: E402


@pytest.mark.parametrize(
    "note",
    [
        "muchas rocas y ramas en el cauce",
        "El agua no deja circular vehículos en el vado",
        "Aforo subiendo rápido en El Chorro",
        "Apenas empezó a bajar turbia por Toro Muerto",
        "Control de guardavidas en la playa",
        "Depende de la lluvia en Condorito",
        "Cuidado con el pozo profundo y piedras resbalosas",
        "Subió unos 20 cm desde las 14:30",
        "Corriente fuerte en los cajones, no cruzar",
        "Agua marrón con espuma, salió la gente del agua",
        "Vado cortado en km 19.3, no pasa ni camioneta",
        "Disputa por estacionamiento pero el río está bajo",
        "Recoger las cosas si se nubla arriba",
        "Cálculo aproximado: 30 cm más que a la mañana",
        "Hay petróleo o barro oscuro? No, es barro serrano",
        "   ",
    ],
)
def test_moderation_allows_legitimate_river_notes(note: str) -> None:
    res = moderate_note(note)
    assert res.allowed is True
    assert res.reason is None


@pytest.mark.parametrize(
    "note,expected_reason",
    [
        ("son todos unos pelotudos", "offensive_language"),
        ("anda a la concha de tu madre", "offensive_language"),
        ("agua de m13rd4 y p4j3r0", "offensive_language"),
        ("son unos p.u.t.o.s", "offensive_language"),
        ("m i e r d a total", "offensive_language"),
        ("puuuuutaaaa madre", "offensive_language"),
        ("forrrros de mierda", "offensive_language"),
        ("ojala se ahoguen todos", "offensive_language"),
        ("fucking river is shit", "offensive_language"),
        ("visiten https://cabanias-spam.com/oferta", "links_or_contact"),
        ("alquiler barato www.sierras.com.ar", "links_or_contact"),
        ("escribime por wa.me/5493511234567", "links_or_contact"),
        ("seguime en @turismo_cordoba", "links_or_contact"),
        ("contacto info@ejemplo.com.ar", "links_or_contact"),
        ("llamar al 351 456-7890", "links_or_contact"),
        ("CBU 0110599520000001234567", "links_or_contact"),
        ("!!!!!!!!!!", "spam_formatting"),
        ("aaaaaaaaaa", "spam_formatting"),
        ("agua \u202e turbia", "spam_formatting"),
        ("a\u0301\u0302\u0303\u0304gua turbia", "spam_formatting"),
    ],
)
def test_moderation_blocks_abusive_links_and_spam(note: str, expected_reason: str) -> None:
    res = moderate_note(note)
    assert res.allowed is False
    assert res.cleaned_note is None
    assert res.reason == expected_reason
    assert res.notice


def test_sanitize_note_text_strips_invisible_chars_safely() -> None:
    assert sanitize_note_text("  agua\u200b turbia\ncon\tramas\ufeff  ") == "agua turbia con ramas"
    assert sanitize_note_text("\u200b\u200f   ") is None
    assert sanitize_note_text(None) is None
