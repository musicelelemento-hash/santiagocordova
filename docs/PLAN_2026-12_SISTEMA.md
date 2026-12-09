# Plan de orden y simplificación · diciembre 2026

> Documento de trabajo para ordenar el sistema completo (web + extensión + bot de
> WhatsApp). Prioriza **quitar ruido**, **no perder funciones** y **cerrar el flujo
> de cobros con pagos acoplados**. Fecha: 09-dic-2026.

---

## 0 · Diagnóstico: por qué se siente saturado

1. **La misma información vive en 3 o 4 pantallas**: comprobantes en *WhatsApp*,
   *Notificaciones → Por período* y *Bucle*; pagos en *WhatsApp → Avisos de pago*,
   *Notificaciones → Pagos* y *Cobranza*. El usuario no sabe cuál es "la buena".
2. **Cada pantalla tiene su propio estilo**: tarjetas, chips, barras y botones
   distintos. Todo parece importante a la vez → fatiga visual.
3. **Acciones duplicadas** (aprobar, enviar, marcar revisado) con nombres
   distintos en pantallas distintas.
4. **Mensajes de WhatsApp inconsistentes**: la plantilla normal, los avisos
   "de comprobantes adicionales" y filas viejas usan textos diferentes.
5. **Cobros incompletos**: no existe el concepto de **pago acoplado** (una
   pareja/familia paga una sola vez por 2-3 cuentas), así que hay que marcar
   cuenta por cuenta y es fácil olvidarse.
6. **Estados mezclados**: un mismo cliente aparece como "declarado", "notificado"
   y "pagado" en lugares distintos, sin una vista única "¿qué le falta a este
   cliente este mes?".

---

## 1 · Objetivo de la nueva interfaz: minimalismo con funciones intactas

### Principios
- **Una pantalla = una pregunta.** Cada sección responde a una sola pregunta.
- **Una acción primaria por pantalla** (grande y clara); el resto en menú
  secundario.
- **Un solo sistema de diseño**: mismo borde, misma sombra, misma tipografía,
  un color de acento (verde) y grises neutros. Nada de degradados por tarjeta.
- **Progresivo**: lo importante visible; el detalle en un panel lateral (drawer)
  o en "ver más".
- **Una sola barra de progreso estándar** reutilizada en todas partes.

### Navegación propuesta (de ~10 a 6 secciones)
1. **Hoy** — panel de inicio con 4 números y 3 acciones del día.
2. **Clientes** — ficha, historial y estado del mes.
3. **Bucle** — mensual + semestral en una misma pantalla con selector.
4. **Cobros** — cobranza, pagos por revisar, **grupos de pago** y facturación.
5. **Envíos** — comprobantes, notificaciones y conversaciones (WhatsApp) en
   pestañas de un solo módulo.
6. **Extensión** — estado, cola de trabajo y herramientas del portal.

> *Notificaciones* deja de ser una sección aparte: pasa a ser la pestaña
> "Envíos → Bandeja" (lo mismo que ya hace el bot).

### Panel "Hoy" (la pantalla que reemplaza el ruido)
Cuatro tarjetas grandes, una línea cada una:
- **Por declarar** (N) → abre Bucle.
- **PDFs sin notificar** (N) → abre Envíos.
- **Pagos por revisar** (N, con $ estimado) → abre Cobros.
- **Vencimientos** (próximos 7 días).
Y debajo: "Clientes que necesitan algo hoy" (una fila por cliente con el motivo).

### Limpieza visual concreta
- Fondo único oscuro con **una sola** superficie por tarjeta; sin bordes dobles.
- 12px base, jerarquía clara; quitar textos explicativos largos de las pantallas
  (moverlos a "?" de ayuda).
- Botones: uno primario por tarjeta (verde), resto secundario (gris).
- Barras de progreso finas (como las nuevas) y un solo componente.
- Tablas sin sombras ni columnas decorativas.

---

## 2 · Pagos acoplados (parejas / familias) — lo que pide el flujo real

### Casos reales detectados en la base
| Grupo | Integrantes | Teléfono | Honorarios | Total que paga |
| :-- | :-- | :-- | :-- | :-- |
| **Familia Encalada** | ENCALADA LOJA SEGUNDO JOSE · ENCALADA BAUTISTA JOEL SEBASTIAN · BAUTISTA BUSTOS ANA BEATRIZ | 0997688374 (compartido) | $5 c/u | **$15 / mes** |
| **Walter y Rita** | MIÑO GOMEZ WALTER HUMBERTO · MERCHAN CEDILLO RITA CECILIA | 0987407644 (compartido) | $5 c/u | **$10 / mes** |

Los datos confirman que el teléfono compartido es la señal natural para agrupar.

### Modelo de datos (sin tocar tablas existentes)
Documento `files/grupos_pago`:
```json
{
  "grupos": [
    {
      "id": "encalada",
      "nombre": "Familia Encalada",
      "telefono": "0997688374",
      "miembros": ["0703459495001", "0750103442001", "0703371740001"],
      "montoMensual": 15,
      "activo": true
    }
  ]
}
```
- El monto puede calcularse automáticamente (suma de honorarios) o fijarse a mano.
- Se edita desde la web (Cobros → Grupos).

### Flujo de cobro (lo importante)
1. Llega una imagen de depósito o el usuario carga un pago.
2. El sistema detecta el **teléfono emisor** y busca un grupo.
3. Si hay grupo, el modal muestra:
   > **"Pago de Familia Encalada: $15 — Segundo, Joel, Ana"**
   > Botones: **Marcar los 3 como pagados** · **Marcar solo a Segundo** · **Revisar**.
4. "Marcar los 3" marca `is_paid = true` en la declaración de honorarios del
   período de cada miembro (misma regla que Cobranza) y deja un registro de
   **pago de grupo** (por auditoría y para el informe mensual).
5. Si el monto no coincide con la suma, proponer "pago parcial" y dejar saldo.

### Opciones para el usuario (a decidir)
- **A. Grupo manual con monto fijo** (recomendado): se define una vez por familia.
- **B. Grupo automático por teléfono compartido** (sugiere y confirma).
- **C. Pagos parciales**: registrar un monto y distribuir.
- **D. Sólo recordatorio**: no tocar pagos; sólo avisar "este teléfono paga $15".

> Recomendación: **A + B** (sugerencia automática, confirmación manual) y después C.

---

## 3 · Mensajes de WhatsApp: por qué cambió el texto y cómo unificarlo

Hay tres orígenes de texto hoy:
1. **Plantilla editable** de declaración (`files/whatsapp_plantilla_declaracion`).
2. **Avisos de "comprobantes adicionales"** (cuando faltaban PDFs) con texto
   propio: *"te paso también los comprobantes de ICE, ANEXO, IVA…"*.
3. **Filas viejas creadas antes** de la plantilla actual.

Solución propuesta:
- **Una plantilla A** (declaración normal) y **una plantilla B** (comprobantes
  adicionales), ambas editables en *Envíos → Plantillas*.
- Desaparecen los textos ad hoc del bot: todo pasa por A o B.
- Restaurar el texto corto que prefiere Santiago:
  > "Buen día {nombre}, adjunto el comprobante de la declaración de {periodo}.
  > Cualquier consulta me avisás. Saludos cordiales, SC Tributario"
- La plantilla B cambia sólo la primera frase ("te paso también los
  comprobantes de {obligaciones} del período {periodo}") y **lista sólo los PDFs
  incluidos**, no todos.

---

## 4 · Orden del sistema: quién hace qué

| Capa | Responsabilidad | Fuente de verdad |
| :-- | :-- | :-- |
| **Extensión** | Entra al SRI, declara, baja comprobantes, herramientas del portal | `sri_declaraciones`, `clients.declaration_history` |
| **Web** | Orquesta el mes: bucle, envíos, cobros, grupos, semestrales | `clients`, `notifications`, `files/*` |
| **Bot WhatsApp** | Envía PDFs, escucha conversaciones, lee comprobantes de pago, aprende el estilo | `notifications`, `files/*`, `whatsapp_*` |
| **Jobs** | Cola de envíos, reconciliador, "completar comprobantes", reintentos de teléfono | marcas de agua en `files` |

Reglas que deben quedar explícitas y en un solo lugar:
- **Mensual vs semestral** según `tax_profile.ivaFrequency` (el bucle ya respeta).
- **Notificar sólo períodos recientes** (últimos 3 meses) — implementado.
- **Marcar pago** = `is_paid = true`; el estado sólo pasa a "Pagada" si ya estaba
  declarada (`estadoAlCobrar`).
- **Un cliente = una fila** en la vista del mes; estado calculado por
  declaración + PDF + aviso + pago.

---

## 5 · Roadmap propuesto (orden de trabajo)

### Fase 1 — Orden visual mínimo (2-3 días)
- Nueva navegación de 6 secciones y panel "Hoy".
- Módulo único **Envíos** (comprobantes + bandeja + conversaciones).
- Módulo único **Cobros** (cobranza + pagos + grupos).
- Componente único de progreso y de tarjeta.
- *Sin tocar motores*: sólo reorganización y estilos.

### Fase 2 — Pagos acoplados (3-4 días)
- Documento `grupos_pago` + editor en Cobros.
- Detección automática por teléfono compartido (sugerencia).
- Modal de pago de grupo + marcar todos / individual / parcial.
- Reporte mensual por grupo.

### Fase 3 — Mensajes y flujo de notificación (1-2 días)
- Plantillas A/B editables y eliminar textos ad hoc.
- Aviso de "faltan comprobantes" usando plantilla B con la lista real.
- Opción "responder automáticamente al comprobante" (opt-in).

### Fase 4 — Semestrales y cierre del ciclo (3-4 días)
- Pestaña Semestral en Bucle (períodos S1/S2) reutilizando el flujo.
- Informe mensual: declarados / notificados / cobrados por grupo y por cliente.
- Factura al cobrar (enganchar facturación existente).

---

## 6 · Decisiones tomadas (09-dic-2026)

1. **Pago acoplado → marcar todas las cuentas como pagadas** en un clic.
2. **Detección automática por teléfono compartido**, con confirmación.
3. **Monto fijo por grupo**, pero **hay más grupos** además de Encalada y
   Walter-Rita: hace falta un **editor manual de grupos** (elegir integrantes,
   monto y teléfono) además de la sugerencia automática.
4. **Respuesta al comprobante: siempre revisión manual** (el bot no responde solo).
5. **Interfaz: limpiar la actual sin cambiar la estructura** (sin menú lateral
   nuevo). Reducir tarjetas, textos y colores; agrupar lo secundario en
   "Ajustes" y dejar una acción principal por pantalla.

### Siguiente orden de trabajo acordado
1. **Grupos de pago manuales** en Cobros/Pagos (crear, editar, eliminar) —
   cubre los "grupitos" que no comparten teléfono.
2. **Limpieza visual** de las pantallas actuales: menos tarjetas, textos
   secundarios plegados en "Ajustes", un solo color de acento y barras de
   progreso uniformes.
3. **Unificar mensajes** de WhatsApp: plantilla A (declaración) y B
   (comprobantes adicionales), editables, sin textos ad hoc.
4. **Semestrales** en Bucle + informe mensual por grupo/cliente.

---

## 7 · Riesgos y cuidados

- **No romper el bucle** mientras se reordena la UI: Fase 1 es sólo presentación;
  los motores no se tocan.
- **No abrir permisos**: los pagos y teléfonos siguen yendo por el bot (service
  key) o con la sesión autenticada.
- **Semestrales**: el flujo debe separarse por período (S1/S2) y no mezclarse con
  el mensual; el campo `ivaFrequency` ya distingue clientes.
- **Mensajes**: un solo lugar para editar plantillas evita que se "cambie solo".
