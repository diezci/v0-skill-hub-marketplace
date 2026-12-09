# Solicitudes asistidas y selección de proveedores

Un cliente con sesión puede describir su encargo en el formulario de publicación, conversar con el asistente y aplicar los campos que propone. El cliente revisa el formulario y pulsa «Publicar». Las solicitudes redactadas manualmente utilizan la misma selección de proveedores.

Al guardar una solicitud abierta, PostgreSQL la incorpora a la cola en la misma transacción. Diime inicia la selección al terminar la petición. Primero filtra particulares y empresas por servicio, provincia, disponibilidad, presupuesto y estado de cuenta. La IA elige hasta tres según la especialidad declarada y el encargo. Cada empresa ocupa una plaza y recibe el aviso a través de un representante con permiso para presupuestar.

Cuando quedan plazas, Diime consulta Brave Search por servicio y provincia. Contrasta los extractos del negocio, su cobertura y un buzón comercial publicado en su dominio antes de enviarle una invitación a registrarse y consultar la solicitud. El buscador y el correo reciben la categoría y la provincia. Los campos del encargo se usan en la evaluación de afinidad. Si faltan coincidencias acreditadas, el proceso termina con los proveedores encontrados. El cliente ve el número de proveedores avisados en «Mis solicitudes».

## Configuración

- Aplica las migraciones de esta rama a la base del entorno donde vayas a utilizarla. Las altas de empresa vuelven a estar habilitadas. Las solicitudes anteriores a la migración conservan los avisos que recibieron en su momento.
- Configura `OPENAI_API_KEY` para el asistente y la selección. `DIIME_IA_MODELO` admite otro modelo de OpenAI compatible con Structured Outputs. El valor predeterminado es `gpt-4.1-mini`.
- Configura `BRAVE_SEARCH_API_KEY` para búsqueda web, `RESEND_API_KEY` y un `RESEND_FROM` verificado para enviar invitaciones. Usa el `NEXT_PUBLIC_SITE_URL` del entorno para los enlaces de alta y baja.
- El procesamiento utiliza `SUPABASE_SERVICE_ROLE_KEY`. El programador llama a `/api/cron/matching` con `Authorization: Bearer <CRON_SECRET>`. Las claves de IA, búsqueda y correo se usan únicamente en el servidor.
- La publicación inicia el emparejamiento inmediatamente y permite recuperar otro trabajo pendiente. Vercel hace además un barrido diario de la cola (programado a las 05:15 UTC). La cadencia diaria es compatible con el plan Hobby del proyecto.

Las entregas tienen una clave de idempotencia por destino. Un correo externo puede darse de baja sin cuenta y tiene un intervalo mínimo de 30 días entre primeros intentos. Un fallo de servicio deja la solicitud en cola y registra un evento operativo `matching_pendiente`. Cuando una entrega queda sin confirmar fuera de la ventana segura de reintento del proveedor de correo, pasa a revisión. El operador puede contrastarla en Resend antes de tomar una decisión.

## Comprobaciones locales

```sh
node --test scripts/test-asistente-solicitud.mjs scripts/test-matching-*.mjs
```

Las suites SQL usan el mismo `PGLITE_PATH` que las pruebas de empresas del repositorio. Con el módulo instalado, ejecuta:

```sh
node --test supabase/tests/asistente-solicitud.test.mjs supabase/tests/matching-*.test.mjs
```

Las pruebas usan cuentas ficticias, respuestas de IA y búsqueda simuladas y un transporte de correo de prueba.
