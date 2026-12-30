# MLog — Sistema visual

## Principios
- **Oscuro técnico con acento celeste**: fondo del tema del editor, superficies translúcidas y acento `#4FC3F7`.
- **Jerarquía por color semántico**: log/info celeste, error rojo `#FF6B6B`, warn ámbar `#FFD166`, red violeta `#A78BFA`, DB verde `#34D399`, GraphQL rosa `#F472B6`, HTTP azul `#60A5FA`.
- **Densidad legible**: UI sans del tema; datos, tiempos, JSON y código en monoespaciada.
- **Píldoras y tarjetas**: filtros tipo toggle, badges de nivel y filas con borde lateral de severidad.

## Log Viewer
- **Header glass** sticky con logo `◈`, subtítulo `runtime console`, buscador central con icono y píldora de estado `en vivo / inactivo`.
- **Toolbar** agrupada en Filtro / Vista / Acciones; toggles con estado activo celeste; contador tipo chip.
- **Filas**: tarjeta con borde izquierdo semántico, checkbox, hora mono, badge de nivel, texto mono y metadatos en chips (`req`, `trace`, `route`, `test`, `badge`).
- **Detalles**: árbol y JSON formateado en paneles con borde celeste; stack en panel rojo; red en panel violeta.
- **Vistas**: Mapa (filas tarjeta), Waterfall (barras degradadas celeste→violeta / rojas en error), grupos sticky.
- **Estados vacíos** ilustrados con icono y ayuda.

## Hover e inline
- Inline: icono por tipo (`◀` log, `✖` error, `▲` warn, `📡` red, `▣` DB, `◈` GraphQL, `→` HTTP, `◇` logpoint) + color semántico; recientes celestes, antiguos atenuados.
- Hover: encabezado `◈ MLog` + contador, separadores `---`, entrada con icono de severidad, hora, ubicación y acciones codicon; texto celeste, JSON en bloque `json`, red con endpoint, estado, headers y bodies.

## Settings visuales
- `mlog.logColor` (`#4FC3F7`), `mlog.recentHighlightSeconds` (180), `mlog.dimOldLogs`.
