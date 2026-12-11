# Modo semestral en la extensión Nueva Luz — plan y pendientes

> Decisión: **no** se crea una extensión nueva. El semestral se agrega como **modo**
> dentro de `01_Nueva_Luz_3.0`, reutilizando login, claves, navegación, descargas,
> cola y HUD. Fecha: 11-dic-2026.

## Estado actual (verificado en código)

- Web (`services/extensionBridge.ts`): ya acepta `declarationType: 'semestral'` y
  desde hoy también entiende períodos `2026-S1/S2` en `parsePeriodToWorkflowPeriod`
  y manda `semester` en el payload.
- Extensión (`src/02_servicios_y_memoria.js`, handler `SRI_START_BATCH_DECLARATION`):
  **ignora `declarationType`**. Siempre arranca el flujo mensual
  (`turbo_step1_facturas`) y arma período `YYYY-MM`.
- `src/05_llenado_formulario.js`: el período exige `/^\d{4}-\d{2}$/` (mensual).
  Es el cambio más delicado: hay que aceptar `YYYY-S1/S2` y seleccionar el
  período semestral en el formulario 104.
- Popup/panel ya **identifican** semestrales y los excluyen del bucle mensual;
  falta el botón/modo para correrlos.

## Cambios pendientes (orden de trabajo)

1. **Web**
   - [x] Bridge: parsear `YYYY-S1/S2` y mandar `semester`.
   - [x] Panel de semestrales en Bucle con conteo y ventana (julio / enero).
   - [ ] Botón real para enviar el lote (hoy deshabilitado hasta que la
         extensión soporte el modo).
   - [ ] Validar que solo entren clientes `ivaFrequency === 'Semestral'` y sin
         comprobante del semestre.

2. **Extensión** (`01_Nueva_Luz_3.0`)
   - [ ] Handler: leer `declarationType`; si es `semestral`, activar
         `modoSemestral` y usar `targetPeriod`/`semester` (no mes).
   - [ ] Cola `sc_loop` con período semestral; HUD muestra `S1/S2`.
   - [ ] `05_llenado_formulario.js`: aceptar `YYYY-S1/S2`, elegir período
         semestral en el 104 y no forzar el mes.
   - [ ] Nombres de PDF/registro con `S1/S2`.
   - [ ] Botón “Correr semestrales (N)” en popup/panel.
   - [ ] Reusar “solo PDFs” para recuperar comprobantes semestrales.

3. **Pruebas**
   - [ ] Un cliente semestral en **ambiente 1 (PRUEBAS)**.
   - [ ] Verificar declaración + comprobante PDF y que el mes no se altere.
   - [ ] Lote completo en la ventana real (enero/julio).

## Lo que falta para poder lanzarlo

- **Ventana del SRI**: el S2 2026 se declara en **enero 2027**; el botón recién
  debe ejecutarse en esa fecha (o en julio para S1). La web ya muestra la ventana.
- **Formulario semestral del SRI**: confirmar en el portal de pruebas que el 104
  semestral use el mismo formulario con selector de semestre; si cambia, mapear
  los campos equivalentes.
- **Extensión compilada y publicada**: `npm run build` + recargar en Chrome; los
  usuarios deben actualizar la extensión (misma extensión, no una nueva).
- **Datos del cliente**: `taxProfile.ivaFrequency` debe decir `Semestral` y el
  cliente debe tener clave SRI válida.
- **Coordinación de rama**: el repo raíz tiene trabajo en
  `extension/nueva-luz-control-bucle`; los cambios del modo semestral deben ir
  en una rama aparte o coordinados para no pisar ese trabajo.
- **Seguridad**: no se toca el token/P12; el flujo usa los mismos endpoints.

## Recorrido Burp para semestral — qué capturar

Santiago hará el recorrido semestral con Burp. Para no rehacer lo que ya funciona
(documentos electrónicos recibidos), alcanza con capturar **dónde cambia la
búsqueda** y el formulario:

1. **Consulta de comprobantes recibidos** (`comprobantesRecibidos.jsf`):
   - **Confirmado por Santiago: los recibidos son iguales.** No se cambia nada
     del flujo de comprobantes recibidos ni de su búsqueda.
2. **Formulario 104**: ya implementado el wizard semestral en la extensión:
   - obligación `DECLARACIÓN SEMESTRAL IVA`,
   - año (`somAnio`) y semestre (`somSemestre`),
   - sin calendario; luego “Siguiente”.
3. **Envío de la declaración**: request/response del submit (pendiente de la
   prueba real en ambiente 1).
4. **PDF oficial**: nombre `S1/S2` (pendiente de verificar en la prueba).

Con eso, el cambio en la extensión queda acotado:

- `03_ingreso_y_sesion.js` → `autoLlenarBusqueda`: aceptar `semester` y cubrir el
  rango del semestre (si el portal no tiene filtro semestral, recorrer los 6
  meses reutilizando la misma búsqueda; no se toca la extracción ni el llenado).
- `05_llenado_formulario.js` → período semestral en el 104.
- Handler del lote → `modoSemestral` + capacidad `sc_extension_capabilities.semestral`.

### Ya listo del lado web

- `services/extensionBridge.ts`: parsea `YYYY-S1/S2` y manda `semester`.
- Bucle: conteo de pendientes, ventana (julio/enero) y botón que se habilita
  cuando la extensión anuncie la capacidad.

## Criterio de aceptación

- Un cliente semestral pasa por el lote, declara el período `YYYY-Sx`, guarda su
  PDF y queda fuera del bucle mensual; los mensuales no se mezclan.

