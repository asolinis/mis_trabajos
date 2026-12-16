# Instrucciones para Claude

## Presupuestos
Cuando el usuario pida un presupuesto (bodas, comuniones, cumpleaños, fotomatón, extras…), usa las tarifas de `dossier-2027/TARIFAS_2027.md` (transcripción del dossier 2027 EVR).
- Precios sin IVA: muestra la base, el 21 % de IVA y el total.
- Desplazamiento: km de ida y vuelta, menos 100 km, y el resto a 0,32 €/km → `max(0, km_ida×2 − 100) × 0,32`.
- Más de 300 personas: aplica siempre el montaje Pro 1 (+500 €).
- Formato: desglose por paquete o servicio con todo lo que incluye, extras en líneas aparte, y totales (base, IVA 21 %, total, señal). Ver sección 9b.
- Aplica las reglas de la sección 9 (fotomatón 380 € combinado / 420 € solo, Rincón del Recuerdo gratis con packs que llevan fotomatón, +100 € a palomitas y demás sin pack musical, horas extra).
- Si falta un dato (tipo de evento, invitados, km, horario, zonas), pregúntalo o indica qué has supuesto.
