# Despliegue en servidor

La arquitectura productiva esperada es:

```text
Internet -> Cloudflare -> Nginx -> contenedor Next.js -> PostgreSQL
```

Este repositorio no contiene credenciales, certificados, reglas de Cloudflare
ni la configuración productiva de Nginx. Tampoco versiona builds o dependencias
generadas. La imagen debe construirse desde un commit identificado.

## Preparación

- Node.js del contenedor: rama 22, versión 22.12 o superior.
- PostgreSQL accesible solo desde la red privada correspondiente.
- Un archivo de variables productivas en el VPS o su gestor de secretos. Si el
  despliegue usa un archivo, `THEIA_PRODUCTION_ENV_FILE` apunta a ese mismo archivo
  para la web y para las migraciones.
- Volumen persistente montado en `/app/public/uploads` para no perder archivos.
- Nginx enviando `Host`, `X-Forwarded-For` y `X-Forwarded-Proto` al contenedor.

No copies al repositorio archivos `.env`, certificados, backups ni uploads.

## Variables del VPS

| Uso | Variables |
| --- | --- |
| Aplicación | `AUTH_SECRET`, `AUTH_URL` y `NEXT_PUBLIC_APP_URL`. Usa el dominio público en las dos URLs. |
| PostgreSQL | `DATABASE_URL` y `DIRECT_URL` si Prisma necesita una conexión directa distinta para migrar. |
| Inicio con Google | `AUTH_GOOGLE_ID` y `AUTH_GOOGLE_SECRET`. |
| Correo SMTP | `EMAIL_FROM`, `SMTP_HOST`, `SMTP_USER` y `SMTP_PASS`. Por defecto, el puerto es `587` y `SMTP_SECURE` se activa con `true` o puerto `465`. Como alternativa, configura `EMAIL_FROM` y `RESEND_API_KEY`. |
| Integraciones opcionales | `GEOAPIFY_API_KEY` para el buscador de ubicaciones. Consulta la [guía de Flow](pagos-flow.md) para las variables de pagos. |

La imagen fija la versión de Node y define `NEXT_TELEMETRY_DISABLED=1`.
`NODE_OPTIONS` y `NPM_CONFIG_ENGINE_STRICT` son ajustes de Node y npm que puedes
configurar si tu despliegue los requiere.

## Flujo de publicación

1. Selecciona un commit aprobado de `develop` o el commit promovido a `main`.
2. Ejecuta pruebas, lint y build antes de construir la imagen.
3. Construye el target `runner` del `Dockerfile` con una etiqueta inmutable.
4. Ejecuta `prisma migrate deploy` con la imagen `migrator` y las variables de
   producción antes de cambiar el contenedor web.
5. Recrea únicamente el servicio web conservando el volumen de uploads.
6. Comprueba las rutas públicas, autenticación, panel, uploads y correo.
7. Conserva la etiqueta anterior para rollback.

La forma exacta de ejecutar los pasos 3 a 5 depende del Compose o del
orquestador instalado en el servidor. Esa configuración no debe improvisarse
desde el `docker-compose.yml` local porque contiene URLs y puertos de desarrollo.

## Migraciones de producción, sin seed

El target `migrator` contiene el esquema y las migraciones existentes, pero
no `prisma/seed.mjs`. Su comando por defecto ejecuta únicamente
`npm run db:deploy:container`, que llama a `prisma migrate deploy`.
No ejecuta seed ni hace un reset de la base. Las propias migraciones sí pueden
modificar datos: revisar sus SQL y disponer de respaldo antes de aplicarlas.

Desde el checkout del commit aprobado en Ubuntu:

```bash
VERSION="$(git rev-parse --short HEAD)"
docker build --target migrator -t "theia-migrator:${VERSION}" .
docker run --rm \
  --network "$THEIA_DOCKER_NETWORK" \
  --env-file "$THEIA_PRODUCTION_ENV_FILE" \
  "theia-migrator:${VERSION}"
```

`THEIA_DOCKER_NETWORK` y `THEIA_PRODUCTION_ENV_FILE` deben apuntar a la red
privada y al archivo de variables que ya utiliza el servidor. Este ejemplo no
crea ni cambia ninguna red, servicio PostgreSQL o secreto. El guard existente
exige que `DATABASE_URL` y `DIRECT_URL` usen el host Docker `db`. Si el servidor
usa otro host, ese guard rechazará la operación: no improvisar cambios de
PostgreSQL para adaptar este comando.

Si el servidor ya tiene un servicio Compose llamado `migrate` construido con
el target `migrator`, la alternativa es:

```bash
docker compose -f "$THEIA_PRODUCTION_COMPOSE_FILE" run --rm --no-deps migrate
```

La base debe estar disponible previamente. No usar `docker-compose.yml` del
repositorio para producción. Como alternativa fuera de Docker, el script
existente mantiene su confirmación explícita:

```bash
npm run db:status:production
npm run db:deploy:production -- --confirm-production
```

Define `THEIA_PRODUCTION_ENV_FILE` con la ruta al archivo productivo antes de
ejecutarlos. El script usa `DIRECT_URL` si está disponible y, en su defecto,
`DATABASE_URL`. Para instalaciones anteriores, conserva la opción de leer
`THEIA_PRODUCTION_DATABASE_URL` desde `.env.production-ops.local`.

## Seed manual y excepcional

En desarrollo usa `docker compose exec web npm run db:seed:container -- --confirm-seed`. El seed
directo también exige `--confirm-seed`; puede sobrescribir planes y noticias.
En Docker es necesario
construir **otro target**, `seeder`, y confirmar su ejecución:

```bash
VERSION="$(git rev-parse --short HEAD)"
docker build --target seeder -t "theia-seeder:${VERSION}" .
docker run --rm \
  --network "$THEIA_DOCKER_NETWORK" \
  --env-file "$THEIA_PRODUCTION_ENV_FILE" \
  "theia-seeder:${VERSION}" npm run db:seed:container -- --confirm-seed
```

El seed actual hace `upsert` de planes y noticias y reemplaza las características
de planes. Puede sobrescribir contenido editado en administración; no es una
operación inocua por ser repetible. Usarlo solo en una base inicial o cuando se
quiera expresamente restaurar ese contenido, con respaldo y destino verificado.
Ejecutar `theia-seeder` sin `--confirm-seed` falla antes de iniciar el seed.
Ejecutar ese comando en `migrator` también falla porque allí no existe el archivo.
No añadir `seeder` como dependencia de `web` o `migrate` en el Compose del servidor.

Las imágenes antiguas conservan su comando anterior de migración + seed.
Reconstruir `migrator` y actualizar su etiqueta antes de usar este procedimiento.

## Smoke tests mínimos

- `/` responde `200` y muestra la versión nueva.
- `/robots.txt` y `/sitemap.xml` responden `200`.
- `/_next/static/*` e imágenes responden con caché pública.
- `/login` permite credenciales y OAuth configurados.
- `/admin` exige sesión y rol administrador.
- Un upload nuevo persiste después de recrear el contenedor.
- APIs privadas y páginas de sesión no quedan cacheadas en Cloudflare.

## Retornos y conciliación de Flow

Con `FLOW_ENVIRONMENT=production`, publica los retornos bajo el dominio HTTPS de `AUTH_URL` a través del Nginx del VPS. Configura `FLOW_PUBLIC_URL` si usas un dominio separado para los retornos. Estos endpoints reciben avisos de Flow sin sesión de navegador y consultan el estado del pago usando las credenciales del comercio.

Desde fuera del VPS, verifica el enrutamiento de los cuatro retornos. Sustituye el origen por el que efectivamente usa Flow. Cada consulta debe responder `204` y traer `X-Theia-Flow-Callback: 1`.

```bash
ORIGEN=https://theia.example
for ruta in flowcallbackprobe/confirm flowcallbackprobe/card checkout/flowcallbackprobe/confirm checkout/flowcallbackprobe/return; do
  curl --silent --show-error --head --max-time 10 "$ORIGEN/api/payments/flow/$ruta"
done
```

Configura `FLOW_SYNC_SECRET` en el entorno del contenedor web y programa la conciliación cada cinco minutos en el VPS. Este ejemplo usa el archivo Compose del servidor y toma el secreto desde el contenedor. Sustituye la ruta y el nombre del servicio si tu despliegue usa otros.

```cron
*/5 * * * * flock -n /tmp/theia-flow-reconcile.lock /usr/bin/docker compose -f /ruta/al/compose.production.yml exec -T web node -e 'fetch("http://127.0.0.1:"+(process.env.PORT||"3000")+"/api/payments/flow/reconcile",{method:"POST",headers:{Authorization:"Bearer "+process.env.FLOW_SYNC_SECRET},signal:AbortSignal.timeout(240000)}).then(async r=>{console.log(r.status,await r.text());if(!r.ok)process.exitCode=1}).catch(e=>{console.error(e.message);process.exitCode=1})'
```

Supervisa la salida del cron y alerta si se repiten los fallos o faltan ejecuciones. El endpoint informa `checked` y `updated`, y responde `503` cuando una parte del lote requiere reintento. Verifica un pago de extremo a extremo antes de habilitar el comercio.

## Reverse proxy y caché

Nginx puede comprimir contenido textual y aplicar caché larga a assets
inmutables de `/_next/static`. No debe cachear autenticación, APIs, páginas de
administración, perfil ni respuestas que dependan de cookies. Cloudflare debe
respetar esas mismas exclusiones y conservar correctamente los encabezados
`Vary` de Next.js.
