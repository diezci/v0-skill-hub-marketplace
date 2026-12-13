# Pagos por hitos

Mantiene el pago único y añade un plan de pagos versionado al mismo trabajo. Entrega: [PR 99](https://github.com/diezci/v0-skill-hub-marketplace/pull/99). Las tres primeras migraciones se aplicaron en producción el 14 de noviembre de 2026. La cuarta se publicó el 13 de diciembre junto con el reparto del presupuesto y los plazos de los hitos ([PR 106](https://github.com/diezci/v0-skill-hub-marketplace/pull/106)).

## Comportamiento

- En pago único, el cliente puede indicar un rango de presupuesto. Al elegir hitos, fija un máximo total y lo reparte entre 2 y 20 fases que deben sumar ese importe al céntimo. Puede dejar las fechas y los criterios de entrega para la negociación. Si quita una fase, su importe queda disponible para las demás.
- Si el cliente marca una fecha final concreta, todas las fases deben terminar ese día o antes. Las fechas acordadas siguen el orden de los hitos y varias fases pueden compartir día. Una urgencia aproximada deja el último día por acordar.
- En «Solicitudes de terceros» y «Mis solicitudes» se puede desplegar el plan pedido por el cliente para consultar las fases, sus importes, sus fechas y sus criterios de aceptación.
- El proveedor puede presupuestar con pago único o con entre 2 y 20 hitos. Un plan contractual requiere título, importe, fecha y criterio verificable de aceptación para cada hito. La suma debe coincidir con el precio del presupuesto.
- Cliente y proveedor pueden añadir, quitar, ordenar y modificar los hitos antes de contratar. Una contrapropuesta sustituye la versión pendiente y requiere la aceptación de la otra parte. Contratar exige confirmar expresamente la versión revisada.
- Después de contratar, cualquiera de las partes puede proponer cambios sobre los hitos pendientes. Se conserva el total contratado: añadir o quitar hitos redistribuye el importe pendiente, sin cambiar el precio total. El cambio solo se aplica cuando la otra parte acepta esa versión.
- Los hitos pagados o con un intento de pago abierto conservan su importe, orden, condiciones y trazabilidad. El cliente puede cerrar un intento todavía no pagado para permitir una nueva propuesta. Si el pago ya se ha realizado o está procesándose, primero debe conciliarse.
- Solo se cobra el siguiente hito disponible. El proveedor entrega el resultado y las evidencias; el cliente comprueba los criterios y aprueba la liquidación o solicita cambios. Aprobar un hito no completa por sí solo todo el trabajo.
- Las discrepancias se tramitan sobre el pago del hito correspondiente. Las cancelaciones conservan lo ya liquidado y afectan al trabajo pendiente. Una mediación entre dos hitos, sin un pago activo, no modifica pagos históricos.
- La pantalla del trabajo mantiene un hilo vertical entre hitos. El resumen distingue el servicio aprobado, el importe financiado pendiente de aprobación y los hitos aún sin pagar. El justificante separa cada pago y no expone las comisiones de la otra parte.

La certificación implementada es la aprobación expresa del cliente sobre los criterios y evidencias de cada hito; no incorpora un certificador externo.

## Integración

El contrato sigue siendo `trabajos`. Las tablas `trabajos_hitos`, `trabajos_planes_hitos` y `ofertas_planes_hitos` conservan los hitos y las propuestas versionadas. `transacciones_escrow.hito_id` vincula cada intento de pago con su hito; queda nulo en el pago único.

Las operaciones de lectura y negociación utilizan funciones con comprobación de identidad, parte, permisos empresariales y versión. Las tablas internas no se exponen directamente al cliente. Los importes se validan en céntimos y las comisiones del contrato se reparten una sola vez, conservando los céntimos y las condiciones históricas del proveedor.

Cada hito utiliza Checkout y el circuito existente de cargos separados y transferencias. Los metadatos identifican contrato, hito e intento de pago; las claves de idempotencia y la reserva persistente permiten recuperar interrupciones sin duplicar el movimiento. Los webhooks, la aprobación, los reembolsos, las reclamaciones bancarias y la conciliación trabajan sobre el pago identificado. Los hitos futuros no se consideran financiados.

El importe contractual mínimo del servicio es 0,50 € por hito. El cobro, incluida la comisión del cliente, debe respetar el límite de importe de Stripe en EUR. Referencias: [límites de importe](https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts) y [cargos separados y transferencias](https://docs.stripe.com/connect/separate-charges-and-transfers).

La web y la app comparten los formularios y el seguimiento: `capacitor.config.ts` carga el sitio alojado. La comprobación responsive en navegador no equivale a una prueba en un dispositivo iOS o Android.

## Migraciones y puesta en servicio

Aplicar en orden, después de todas las migraciones anteriores del repositorio:

1. `supabase/migrations/20261111235115_pagos_hitos_planes.sql`
2. `supabase/migrations/20261111235133_hitos_conciliacion_financiera.sql`
3. `supabase/migrations/20261114205032_hitos_destino_cobro_siguientes_fases.sql`
4. `supabase/migrations/20261120215845_presupuesto_total_demanda_hitos.sql`

La cuarta migración comprueba el reparto del presupuesto y las fechas de los hitos. Las propuestas, su aceptación y los cambios de plan se contrastan con la fecha final de la solicitud. Las demandas históricas conservan sus importes hasta que el cliente los edite.

Las migraciones y el código forman una misma entrega. La versión actual necesita las cuatro migraciones. Conservar las funciones que despachan los contratos de pago único y el historial de pagos; no eliminar tablas para revertir una interfaz.

La tercera migración permite preparar el siguiente pago cuando el contrato por hitos ya está en curso. Reutiliza la cuenta de cobro previamente fijada, mantiene todos los permisos y no modifica la condición del pago único. Esta regresión se detectó recorriendo el segundo Checkout contra Stripe TEST y quedó cubierta también en SQL.

Historial aplicado en producción (las versiones asignadas por el servicio difieren de los nombres de archivo):

| Versión alojada | Migración |
| --- | --- |
| `20261114210004` | `pagos_hitos_planes` |
| `20261114210011` | `hitos_conciliacion_financiera` |
| `20261114210019` | `hitos_destino_cobro_siguientes_fases` |
| `20261213214114` | `presupuesto_total_demanda_hitos` |

Después de aplicar las tres, `supabase/tests/hitos-release-verification.sql` aprobó sus 55 comprobaciones en producción: permisos, RLS, valores predeterminados, integridad, índices, proyecciones y conservación de las funciones de pago único. Los 26 contratos anteriores conservaron la modalidad `unico`. No se hicieron pagos ni se publicaron contratos de prueba en producción.

Tras la cuarta migración se repitieron las 55 comprobaciones con éxito. Se verificaron también el reparto exacto, los tres controles de escritura y las dos proyecciones con fecha final. La función de fechas aceptó entregas el último día y rechazó tanto las posteriores como las desordenadas. Antes de aplicar estas migraciones en otro entorno, comprobar el historial por nombre para evitar repetirlas.

El asesor de seguridad no añadió advertencias: siguen las advertencias preexistentes. Las tres tablas internas nuevas añaden avisos informativos de RLS sin políticas; es intencionado, con todos los permisos directos de `anon` y `authenticated` revocados y acceso mediante RPC autorizadas. Referencia: [aviso RLS sin políticas](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy).

## Verificación local reproducible

Pruebas de dominio, acciones, UI, Stripe simulado y justificantes:

```sh
pnpm test:hitos
pnpm typecheck
pnpm build
```

Pruebas SQL en una base efímera local, sin conectarse a Supabase alojado:

```sh
npm install --prefix /tmp/diime-hitos-db-tests --no-save --no-package-lock @electric-sql/pglite@0.3.14
PGLITE_PATH=/tmp/diime-hitos-db-tests/node_modules/@electric-sql/pglite/dist/index.js pnpm test:hitos:db
```

Pruebas con sesiones simultáneas en PostgreSQL nativo efímero:

```sh
npm install --prefix /tmp/diime-hitos-native --no-save --no-package-lock embedded-postgres@17.6.0-beta.15 pg@8.23.0
DIIME_TEST_NODE_MODULES=/tmp/diime-hitos-native/node_modules node supabase/tests/hitos-concurrencia.test.mjs
```

El adaptador nativo usa exclusivamente `127.0.0.1:55449`, crea un directorio temporal y lo elimina al terminar. No ejecutar dos suites nativas a la vez sobre ese puerto. También permite ejecutar las suites de planes y finanzas sustituyendo `PGLITE_PATH` por la ruta absoluta de `supabase/tests/fixtures/hitos-native-db.mjs` y definiendo `DIIME_TEST_NODE_MODULES`.

La cobertura incluye permisos personales y empresariales, versiones obsoletas, cambios de planes, conservación de hitos financiados, reparto de comisiones, intentos duplicados, recuperación de transferencias, reembolsos y sus fallos tardíos, cancelaciones, mediación, reclamaciones bancarias y privacidad de justificantes. Las simulaciones de Stripe no realizan cargos ni envían mensajes reales.

Comprobado localmente el 12 de noviembre de 2026: compilación de producción, comprobación completa de tipos, 30 pruebas de la suite `test:hitos` (incluye además ocho escenarios de Stripe simulado), 51 comprobaciones SQL de planes y permisos, 15 escenarios SQL financieros, 15 pruebas de justificantes/IVA existentes, autenticación y borradores de los formularios, traducciones y recuperación financiera existente. La revisión visual cubrió escritorio y anchos móviles de 390 y 320 píxeles, sin desbordamiento horizontal.

La fixture SQL ejecuta las funciones reales relevantes del repositorio sobre un esquema sintético, incluidas sus modificaciones posteriores. No equivale a un restablecimiento integral de Supabase, Storage y autenticación ni valida el estado de una base de datos alojada. Las pruebas nativas comprueban, con conexiones simultáneas, la aceptación duplicada, la preparación duplicada del mismo pago y la competencia entre preparar un pago y proponer cambios.

## Integración comprobada el 14 de noviembre de 2026

Se utilizó además un entorno completo de Supabase local (Auth, PostgREST, PostgreSQL y Storage) y la cuenta aislada **Diime Workflow QA de Stripe TEST**. No se usaron claves de Stripe LIVE ni dinero real. Los scripts `scripts/e2e/hitos-*.mjs` rechazan bases ajenas a loopback y cuentas Stripe distintas del sandbox esperado. Credenciales, certificados, datos sintéticos e informes completos permanecen en `.build/`, fuera del repositorio y del despliegue.

- Siete recorridos de negociación con sesiones reales: cuatro particulares y tres empresariales. Incluyen añadir/quitar hitos, contrapropuestas, aceptación mutua, rechazo, versiones obsoletas, permisos revocados y pago único.
- Cinco pagos mediante el Checkout integrado de la aplicación: pago único, dos hitos sucesivos, resolución parcial y cancelación. El primer hito completó un reto 3DS; Stripe confirmó `authentication_flow=challenge` y `result=authenticated`. El navegador volvió al trabajo con el estado conciliado.
- Entrega, solicitud de cambios, nueva entrega y aprobaciones concurrentes: la entrega no transfiere fondos; cada aprobación válida produce una sola transferencia. El segundo hito completa el contrato sin alterar el pago del primero.
- Dos archivos privados subidos mediante reserva, URL firmada y confirmación de Storage. Subida y lectura HTTPS con CA local explícita, sin desactivar TLS. El propietario pudo leerlos; la contraparte pasó de 404 a 200 al adjuntarlos al trabajo; un ajeno obtuvo 404 y una petición anónima 401. Ambas evidencias quedaron en el historial de entrega y corrección.
- Siete eventos auténticos de Stripe recibidos por el webhook (cinco Checkouts y dos reembolsos). Catorce reenvíos de los mismos eventos, firmados con el secreto local, no alteraron contratos ni importes. Las firmas ausentes o inválidas fueron rechazadas.

Conciliación final en céntimos de prueba, antes de costes Stripe:

| Caso | Cobrado | Transferido al proveedor | Reembolsado | Comisión bruta conservada |
| --- | ---: | ---: | ---: | ---: |
| Pago único | 12,00 € | 8,00 € | 0,00 € | 4,00 € |
| Hito 1 | 22,00 € | 18,00 € | 0,00 € | 4,00 € |
| Hito 2 | 33,00 € | 27,00 € | 0,00 € | 6,00 € |
| Resolución parcial | 22,00 € | 10,80 € | 8,00 € | 3,20 € |
| Cancelación | 22,00 € | 0,00 € | 20,00 € | 2,00 € |
| **Total TEST** | **111,00 €** | **63,80 €** | **28,00 €** | **19,20 €** |

El total concilia exactamente. Se verificaron cuatro transferencias y dos reembolsos, sin duplicados. La cobertura de contracargos e interrupciones sigue siendo la de las pruebas SQL y Stripe simulado, no una reclamación bancaria real.

También pasaron de nuevo la compilación de producción, la comprobación independiente de tipos, traducciones completas, las 15 pruebas de justificantes/IVA y la suite de recuperación de reembolsos. Se adaptó el harness de la pantalla de pago a su contenedor Suspense y al selector de hitos, conservando todas las comprobaciones del pago único.

### Alcance nativo

Las compilaciones internas Android e iOS resultaron correctas. iOS instaló la app QA y cargó la bienvenida real de Diime desde el servidor local. La interacción posterior quedó bloqueada por la herramienta de control (`noWindowsAvailable`), incluso tras reiniciarla. Android API 36 no pudo arrancar por espacio disponible; API 35 sí arrancó, pero la herramienta no pudo seleccionar su ventana (`Invalid app`). No se realizaron cargos desde los simuladores.

Esta primera ejecución cubrió el recorrido web. Las pruebas posteriores completaron los cuatro contratos en la app, incluidos autenticación 3DS de prueba, retorno, entrega y liberación. El contenedor nativo carga las pantallas compartidas de `https://www.diime.es`. [Resultados de la validación en iOS y Android](hitos/validacion-nativa-2026-11-15.md).

## Vista previa

`/preview/hitos` solo existe en desarrollo y devuelve 404 en producción. Utiliza los componentes reales con datos ficticios y permite revisar el seguimiento, la publicación de la solicitud y la respuesta del proveedor sin publicar ni realizar pagos.

Las capturas `escritorio.jpg`, `formulario-movil.jpg` e `hilo-hitos.jpg` documentan la vista de ejemplo. `qa-primer-hito-pagado.jpg` documenta un contrato sintético después de un pago procesado por Stripe TEST; no representa dinero real.
