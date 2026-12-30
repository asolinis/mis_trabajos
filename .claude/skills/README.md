# Skills de terceros

| Skills | Origen | Commit | Licencia |
|---|---|---|---|
| `remotion-*` (sin cambios) | https://github.com/remotion-dev/skills | f5a5c35113cc558a1cadb5c2c1201adbdba368e3 | [Remotion License](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md): gratis para particulares y empresas de hasta 3 empleados |
| `ig-*` (adaptadas) | https://github.com/Jakeschincariol/instagram-agent-skill | d03c56bb598be770c60b201f94237e5d1a4268a6 | MIT, ver `LICENSE` en cada carpeta |
| `ffmpeg-skill` (adaptada) | https://github.com/kajisho5/ffmpeg-skill | npm 5.6.4 | MIT, ver `LICENSE` en su carpeta |
| `copywriting`, `offers`, `referrals`, `seo-audit` (adaptadas) | https://github.com/coreyhaines31/marketingskills | 47035bbd89c1b472dc54c011189d234d68e9c234 | MIT, ver `LICENSE` en cada carpeta |

## Cambios en `ig-*`

- Se quitan `ig-human` y `hookscore.py`: solo funcionan bien en inglés.
- `beats.py`, `caption.py` y `swipe.py` reconocen tildes y eñes; `caption.py` detecta también llamadas a la acción en español.
- Los datos personales van en `.claude/instagram/` (ignorado por git, porque el repositorio es público) en vez de en `~/.claude/instagram/`. Para empezar, copia `voice.example.md` a `voice.md`.

## Cambios en `ffmpeg-skill`

- El programa no está en el repositorio: se descarga de npm al usarlo (unos 40 MB), con la versión fijada en 5.6.4. Necesita Node 18 o posterior y FFmpeg.
- Los subtítulos automáticos (`--captions auto`) necesitan además un modelo de voz de unos 250 MB: `npx -y ffmpeg-skill@5.6.4 setup speech`.

## Cambios en las de marketing

- Se quitan las carpetas `evals/` (pruebas del autor), y el enlace a `pricing`, que no está instalada, apunta a GitHub.
- El contexto del negocio va en `.claude/product-marketing.md`, ignorado por git porque el repositorio es público. No uses `.agents/product-marketing.md`: ese no está ignorado.
