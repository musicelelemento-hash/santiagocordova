# SC TRIBUTARIO — santiagocordova-main

@.agents/AGENTS.md

## Comandos
- `npm run dev` — servidor de desarrollo (Vite)
- `npm run typecheck` — solo chequeo de tipos (`tsc --noEmit`)
- `npm run build` — typecheck + build de producción
- `npm run preview` — previsualizar build

## Stack
React 18 + TypeScript estricto + Vite + Tailwind + Zustand + Supabase + Firebase + Google Gemini AI + react-three-fiber. Backend adicional en Google Apps Script y Laravel (`VITE_FACTURACION_API_URL`).

## En la nube (claude.ai/code)
- El hook `SessionStart` (`.claude/hooks/nube.cjs`) instala dependencias de la web y de `telegram-bot` solo en la nube.
- `.env.local` no existe ahí: nombres en `docs/VARIABLES_ENTORNO.md`, valores como variables del entorno. Sin ellas, `typecheck`, `build` y `npm test` igual corren; lo que llame a Supabase/Gemini no.
- La extensión Nueva Luz es otro repo (`musicelelemento-hash/santiagocordova.com`): si el pedido la toca, abrir la sesión con los dos repos.

## Reglas de trabajo
- Antes de dar un cambio por cerrado: mínimo `npm run typecheck`; `npm run build` si se tocó algo crítico (cálculos SRI, cobranza, facturación).
- `.env.local` nunca se commitea (ya cubierto por `.gitignore`) ni se imprime su contenido.
- Repo conectado a `github.com/musicelelemento-hash/santiagocordova` (rama `main`). Revisar `git status` al empezar — suele haber trabajo en progreso sin commitear.
- Estilo visual: paleta Obsidian/Azure/Emerald definida en el mapa neuronal — no inventar otra paleta.

## Equipo (líder con orden de inteligencia + agentes)
Pedido por Santiago el 21-nov-2026 y reforzado el 21-dic-2026: un modelo líder
que piensa, investiga y revisa; agentes más chicos que hacen el trabajo.
Todos los agentes viven en `.claude/agents/` (usar la herramienta Agent con su
`name` como `subagent_type`).

- **`lider-inteligencia`** (`.claude/agents/lider-inteligencia.md`, Sonnet) —
  **agente LÍDER con orden de inteligencia**: entiende el pedido, reconoce el
  terreno (CONTEXTO_PROYECTO, AGENTS/HISTORIAL, código), divide entre agentes,
  decide el plan, revisa lo entregado y publica. Su método (1 entender → 2
  reconocer → 3 dividir → 4 revisar → 5 publicar y documentar) es el que se
  sigue. La lógica delicada (cálculos SRI, cobros/`is_paid`, facturación,
  credenciales) la revisa el líder siempre.
- **`explorador`** (Haiku) — sólo lee: dónde está algo, quién usa un campo.
- **`analista-sri`** (Sonnet) — regla tributaria correcta (regímenes, plazos,
  frecuencias, pase a mensual, devolución IVA) con su fuente; no escribe código.
- **`ingeniero-supabase`** (Sonnet) — SQL, RLS, migrations, servicios de datos,
  cuidado del egress (lecturas justas, sin blobs).
- **`disenador-ui`** (Sonnet) — pantallas/componentes en la paleta fija
  (Obsidian/Azure/Emerald), claro+oscuro, móvil, sin saturar.
- **`implementador`** (Sonnet) — cambios concretos ya decididos (estilos,
  textos, refactors mecánicos). No hace commit.
- **`verificador`** (Haiku) — corre typecheck/build/pruebas y da veredicto corto.
- **`revisor-datos`** (Sonnet) — audita egress, polling, RLS, secretos; lee
  y reporta con evidencia; no arregla.

Reglas del equipo:
- Ninguno de los agentes especialistas puede lanzar otros (`disallowedTools: Agent`) salvo el líder; tienen tope de pasos (`maxTurns`).
- Encargo a un agente: **objetivo, archivos/límites, piezas a usar, formato de entrega**. En paralelo sólo si cada uno tiene archivos propios.
- Costo: el equipo gasta ~15× una conversación; usarlo para barridos/pantallas repetidas, no para un arreglo puntual.
- Lo que entrega un agente no se publica sin que el líder lo revise y corra typecheck/build.

## Regla de cobro (21-nov-2026)
Cobrar no es declarar: al cobrar se marca `is_paid`; el estado sólo sube a `Pagada` si ya estaba declarada. Usar siempre `estadoAlCobrar()` de `services/complianceEngine.ts` (misma regla que `markPaymentAsPaid` del bot).
