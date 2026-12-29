# Skills de terceros

| Skills | Origen | Commit | Licencia |
|---|---|---|---|
| `remotion-*` (sin cambios) | https://github.com/remotion-dev/skills | f5a5c35113cc558a1cadb5c2c1201adbdba368e3 | [Remotion License](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md): gratis para particulares y empresas de hasta 3 empleados |
| `ig-*` (adaptadas) | https://github.com/Jakeschincariol/instagram-agent-skill | d03c56bb598be770c60b201f94237e5d1a4268a6 | MIT, ver `LICENSE` en cada carpeta |

## Cambios en `ig-*`

- Se quitan `ig-human` y `hookscore.py`: solo funcionan bien en inglés.
- `beats.py`, `caption.py` y `swipe.py` reconocen tildes y eñes; `caption.py` detecta también llamadas a la acción en español.
- Los datos personales van en `.claude/instagram/` (ignorado por git, porque el repositorio es público) en vez de en `~/.claude/instagram/`. Para empezar, copia `voice.example.md` a `voice.md`.
