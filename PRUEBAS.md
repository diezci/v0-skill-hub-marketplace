# Diime en local

La rama `main` sirve la aplicación publicada. La rama `codex/pruebas` usa una instancia local separada de Supabase. Git solo contiene código y configuración. Las cuentas, los datos de actividad y los archivos privados residen en los volúmenes de Supabase del equipo donde se restauró la copia.

## Abrir la copia

Con la instancia local `diime-pruebas` iniciada y el archivo privado `.env.local` ya configurado en este directorio, ejecuta `pnpm dev:pruebas` y abre [Diime en local](http://127.0.0.1:3217). El proyecto usa la API local en el puerto 57421, PostgreSQL en el 57422 y el [buzón de pruebas](http://127.0.0.1:57424) para los correos de autenticación. Los enlaces de adjuntos privados apuntan a la aplicación local. Las fotos públicas pueden seguir haciendo referencia a su alojamiento original.

Esta copia no envía pagos, notificaciones ni correos reales. Utiliza el acceso por correo para probar cuentas. Los proveedores externos de acceso no están configurados en local.

## Cambios de código

- Actualiza la secundaria con los cambios de `main` y prueba aquí las funcionalidades.
- Para publicar, lleva los cambios de producto revisados a `main` sin incluir credenciales, copias, sesiones ni configuraciones propias de la máquina.
- No importes variables de Vercel en este directorio. La rama tiene desactivado el despliegue automático y comprueba los destinos al arrancar.
- Ejecuta `node --test scripts/test-entorno-pruebas.mjs` para comprobar el aislamiento.

Clonar esta rama en otra máquina requiere restaurar por separado la copia privada. Un cambio de rama en Git no traslada las bases de datos.
