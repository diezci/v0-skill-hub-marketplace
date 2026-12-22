# Pruebas privadas de Diime

## Repetir una simulación

En **Administración → Pruebas privadas**, el enlace abre [GitHub Actions](https://github.com/diezci/v0-skill-hub-marketplace/actions/workflows/diime-qa-privada.yml). Se necesitan permisos de escritura en el repositorio para pulsar **Run workflow**. Selecciona la rama `main`.

| Opción | Cuentas de ensayo | Contratos | Sesiones revisadas al cierre con Chromium |
| --- | ---: | ---: | ---: |
| `piloto` | 24 | 12 | 8 |
| `completo` | 2.000 | 1.000 | 16 |

Ambas opciones crean una cuenta adicional de revisión con permisos temporales. Las pruebas sobre `main` comparan el identificador de Git con el publicado en `www.diime.es/api/version` al empezar y al terminar. Si una publicación cambia la versión, se detiene la certificación. Los controles públicos comprueban los enlaces, la validación del formulario y dos rechazos del servidor. Playwright intercepta los envíos de altas válidas.

Las operaciones autenticadas se ejecutan en una compilación de producción temporal de esa revisión. Cada ejecución crea su propia base de PostgreSQL, GoTrue, PostgREST, buzón local y simulador de pagos. La base se inicializa a partir del esquema de pruebas y las migraciones. No se copian registros reales. Las acreditaciones y el estado de las cuentas de cobro son sintéticos. Se ejercitan las acciones HTTP de Next, los webhooks firmados y las pantallas con sesión. La prueba masiva se ejecuta por lotes y no mide la capacidad de producción.

La automatización requiere cero claves de producción. El repositorio es público. Se conservan durante siete días solo recuentos y controles por caso sintético en el artefacto `resultado-simulacion`. Nunca adjuntes `.env`, registros crudos, sesiones, datos de cuentas o el directorio completo de trabajo a una incidencia.

El simulador permite probar repeticiones, pagos tardíos, errores de reembolso, entregas, hitos y contracargos. El caso de error de perfil corta la lectura de profesionales en la pasarela local, comprueba el mensaje y restaura la lectura. Una prueba correcta con el simulador no verifica tarjetas, redes bancarias ni los servicios de Stripe.

## Ejecutar en una máquina de pruebas

Usa una copia limpia del repositorio en Linux con Node 24, pnpm 10, Python 3, Docker local y Chromium. El ejecutor rechaza archivos locales de entorno, una compilación anterior y directorios de ejecución ya existentes. Reserva los puertos de loopback 3747, 3750 y 56321.

```sh
pnpm install --frozen-lockfile
pnpm test:qa
npm install --prefix .build/herramientas --ignore-scripts --no-package-lock playwright@1.62.1
.build/herramientas/node_modules/.bin/playwright install chromium
export DIIME_PLAYWRIGHT_MODULE="$PWD/.build/herramientas/node_modules/playwright/index.mjs"
node scripts/qa-privada/ejecutar.mjs --piloto
```

Para el lote completo, sustituye `--piloto` por `--completo` en la copia limpia. En una red sin acceso a las fuentes de Google se puede usar `DIIME_QA_FUENTES_LOCALES=1`. El resumen se guarda en `.build/qa-privada/resumen-*.json` y la revisión de Chromium en `ui.json`. Los registros locales están restringidos al usuario que lanzó la prueba. En caso de interrupción, `python3 scripts/qa-privada/infra/detener.py` retira exclusivamente los contenedores y las redes identificados por la ejecución. Descarta después la copia temporal con sus registros.

## Sitio interactivo opcional con Stripe TEST

Se configura en un proyecto de Vercel separado y exclusivo para `https://pruebas.diime.es`. El mercado público debe mantener el modo privado desactivado. Una cookie, un parámetro de la URL o el rol de una persona no permiten cambiar la base ni el procesador de pagos.

1. Prepara un proyecto Supabase independiente con el esquema de Diime, sin datos reales, con las reglas de acceso de la aplicación. Habilita solo correo y contraseña con confirmación automática. Deshabilita el acceso social y por teléfono. Usa un servidor SMTP de captura sin entrega externa. Limita Auth a cuentas ficticias de `@example.test`. Las claves del proyecto de producción nunca se copian al de pruebas.
2. En la instancia privada, define `DIIME_PRIVATE_QA=stripe-test`, `NEXT_PUBLIC_SITE_URL=https://pruebas.diime.es`, `DIIME_QA_SUPABASE_REF`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY`. Establece `DIIME_QA_ACCESS` con 32 bytes aleatorios en hexadecimal como secreto. El acceso web requiere el usuario `diime` y esa contraseña. Después se inicia sesión con una cuenta ficticia. Protege también los accesos alternativos al despliegue. Mantén fuera de este proyecto las credenciales de correo, almacenamiento externo, cron y notificaciones móviles.
3. En **Diime Workflow QA**, configura el webhook de pruebas con los eventos de [la guía de pagos](../STRIPE_PAYMENTS_SETUP.md) en `https://pruebas.diime.es/api/stripe/webhook`. En el proyecto privado guarda `NEXT_PUBLIC_DIIME_STRIPE_PUBLISHABLE_KEY` de tipo `pk_test_`, `DIIME_STRIPE_SECRET_KEY` de tipo `rk_test_` y la firma de ese webhook en `DIIME_STRIPE_WEBHOOK_SECRET`. La clave restringida necesita leer la cuenta, el saldo y los datos de las operaciones, y operar con Checkout, Connect, transferencias, reversiones y devoluciones. El arranque comprueba la identidad de la cuenta y que el saldo pertenece al modo de pruebas. Los webhooks firmados deben declarar `livemode=false`.
4. Comprueba el bloqueo anónimo, el rótulo de pruebas, los registros ficticios, el acceso a la base aislada y las entregas con [tarjetas de Stripe TEST](https://docs.stripe.com/testing). Verifica la firma del webhook, los importes, las transferencias y una devolución parcial en el panel de pruebas. El acceso desde el panel de la web principal solo se muestra si se configura allí `DIIME_QA_PORTAL=https://pruebas.diime.es` después de la validación.

Para retirar el sitio, quita el acceso del panel, desactiva el despliegue privado y revoca sus claves de prueba. La simulación temporal sigue disponible sin ese sitio.
