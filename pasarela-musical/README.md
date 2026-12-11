# Pasarela Musical: cola de Spotify por QR

Un móvil conectado por jack al equipo de sonido pone la música con Spotify. Los invitados escanean un QR y, **desde el navegador de su iPhone o Android, sin instalar nada ni tener cuenta**, buscan canciones, las piden y votan las de los demás.

```
 Invitados (Safari / Chrome)            Servidor (esta app)               Móvil del jack
 ┌───────────────────────┐   HTTPS   ┌──────────────────────┐  Web API  ┌──────────────────┐
 │ buscar · pedir · votar│ ────────► │ cola con votos       │ ────────► │ app de Spotify   │──► jack ──► equipo
 └───────────────────────┘ ◄──────── │ (manda la más votada │           │ (cuenta Premium) │
          tiempo real (SSE)          │  ~25 s antes del fin)│           └──────────────────┘
                                     └──────────────────────┘
```

## Cómo funciona

- **Anfitrión** (tú): abres `/host` en el móvil del jack, entras con un PIN, conectas tu Spotify Premium y pones cualquier lista en la app de Spotify. Esa lista hace de fondo.
- **Invitados**: escanean el QR y llegan a `/p/CÓDIGO`. Buscan, piden (máximo 3 pendientes por persona, configurable) y votan. Si alguien pide una canción que ya está pedida, se suma su voto.
- **La cola**: la API de Spotify no deja reordenar ni quitar canciones de su cola. Por eso las peticiones esperan aquí, ordenadas por votos, y solo se manda a Spotify **la más votada cuando a la canción actual le quedan unos 25 segundos**. Los votos cuentan hasta el último momento.
- **Desde el panel puedes**: pausar, reanudar o saltar canciones, mandar una petición al momento (**Enviar ya**), quitar peticiones, pausar las peticiones, activar el **voto para saltar** (por ejemplo, 5 votos saltan la canción), cambiar el código del QR (el enlace anterior deja de funcionar) y mostrar el QR **a pantalla completa** para dejarlo a la vista.

## Probarlo ya, sin Spotify (modo demo)

```bash
cd pasarela-musical
npm install
npm run demo          # Spotify simulado, PIN 1234
```

Abre http://127.0.0.1:3000/host, escribe el PIN `1234`, pulsa "Conectar con Spotify" y abre el enlace de invitados en otra pestaña o en el móvil. Con `MOCK_SPEED=20` las canciones simuladas pasan 20 veces más rápido, para ver cómo entran las peticiones en la cola.

## Puesta en marcha con Spotify de verdad

### 1. Crear la app en Spotify (una sola vez)

1. Entra en https://developer.spotify.com/dashboard con **tu cuenta Premium** y pulsa *Create app*.
2. En *Redirect URIs* añade `TU_DIRECCION/auth/callback`. Por ejemplo:
   - para probar en el ordenador: `http://127.0.0.1:3000/auth/callback` (Spotify no acepta `localhost`, tiene que ser `127.0.0.1`);
   - para la fiesta: `https://tu-app.onrender.com/auth/callback`.
3. Marca **Web API** y guarda. Copia el *Client ID* y el *Client Secret*.

### 2. Configurar

```bash
cp .env.example .env
# rellena SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, BASE_URL y HOST_PIN
npm start
```

### 3. Publicarlo en internet

Para que los invitados entren con sus datos móviles, el servidor tiene que estar en internet con HTTPS. Opciones sencillas:

- **Render.com, Railway o Fly.io**: nuevo servicio web desde este repositorio, con la carpeta raíz `pasarela-musical`, el comando de arranque `npm start` y las variables de `.env.example`. `BASE_URL` es la dirección que te den (`https://...`), y esa misma dirección con `/auth/callback` va en el panel de Spotify.
- **Desde tu ordenador, con un túnel**: `npx cloudflared tunnel --url http://localhost:3000` te da una dirección `https://...trycloudflare.com`. Úsala como `BASE_URL` y añádela al panel de Spotify. Cambia cada vez que lo arrancas.

> Los planes gratuitos suelen "dormir" el servidor si nadie entra, y la sesión de Spotify se pierde si se reinicia (vuelves a pulsar "Conectar"). Abre el panel unos minutos antes de la fiesta.

### 4. El día de la fiesta

1. Conecta el móvil al equipo por el jack.
2. Abre la app de Spotify en ese móvil y pon una lista (si no suena nada, Spotify no acepta añadir canciones a la cola).
3. Abre `TU_DIRECCION/host` en el navegador de ese mismo móvil, entra con el PIN y activa "Pantalla siempre encendida".
4. Enseña el QR. Si quieres, ábrelo a pantalla completa en una tablet u otro móvil.

## Límites de Spotify

- **Premium obligatorio** en la cuenta del anfitrión: sin Premium, Spotify no deja añadir canciones a la cola ni controlar la reproducción.
- Las apps en **modo desarrollo** de Spotify (las que crea cualquiera en el panel) solo admiten **5 usuarios autorizados** desde febrero de 2026. Aquí **solo inicia sesión el anfitrión**: los invitados no usan su cuenta, así que el límite no les afecta.
- En ese mismo cambio, Spotify recortó algunos endpoints y el número de resultados de búsqueda. La app solo usa búsqueda, estado de reproducción, añadir a la cola, siguiente, pausa y reproducir, y pide 10 resultados por búsqueda. Si Spotify cambia algo más, consulta su [guía de migración](https://developer.spotify.com/documentation/web-api/tutorials/february-2026-migration-guide).
- Spotify no permite quitar canciones de su cola por la API. Cuando una petición pasa a "Ya en la cola de Spotify", ya no se puede quitar desde aquí: si hace falta, sáltala cuando suene.

## Estructura

```
server.js          servidor HTTP, rutas, sesión del anfitrión, eventos en tiempo real
src/party.js       cola de peticiones, votos, envío a Spotify y voto para saltar
src/spotify.js     cliente de la Web API de Spotify (y uno simulado para el modo demo)
public/            páginas: guest (invitados), host (anfitrión), estilos y JS compartido
test/              pruebas de la lógica de la cola (npm test)
```

Solo depende de Node.js 22 o superior y del paquete `qrcode`.

## Seguridad

- El panel está protegido con un PIN. Tras 10 intentos fallidos en 5 minutos, se bloquea temporalmente.
- Los invitados necesitan el código del QR. Si se filtra, pulsa "Nuevo código".
- Solo se aceptan canciones que han salido en una búsqueda real, y hay límites por IP para no agotar el cupo de la API.
- Los tokens de Spotify se guardan en `data/` (excluida de git).
