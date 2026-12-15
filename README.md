### THEIA Triathlon Performance

Sitio web del club THEIA para consultar planes, equipo, noticias y competencias,
con perfiles de usuario y un panel de administración.

Construido con Next.js 16, React 19, TypeScript, Tailwind CSS, Auth.js,
Prisma 7 y PostgreSQL. Sitio público: [theiasport.cl](https://theiasport.cl).

### Requisitos

- Git.
- Docker Desktop en Windows o macOS, o Docker Engine en Linux, con Compose 2.32 o superior.
- Docker en ejecución y los puertos locales 3000 y 5433 disponibles.

### Abrir el proyecto desde cero

1. Descarga la versión de desarrollo:

   ```bash
   git clone --branch develop https://github.com/Jeahgh/THEIA-LANDING.git
   cd THEIA-LANDING
   ```

   Abre esa carpeta con tu editor y utiliza su terminal para los siguientes pasos.

2. Si todavía no tienes `.env.development.local`, créalo desde la plantilla.

   En PowerShell:

   ```powershell
   Copy-Item .env.example .env.development.local
   ```

   En Linux o macOS:

   ```bash
   cp .env.example .env.development.local
   ```

   Genera un secreto y pega el resultado como `AUTH_SECRET` en ese archivo.

   ```bash
   docker compose run --build --rm --no-deps web node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

   La plantilla solo contiene ejemplos para desarrollo. No compartas tu archivo
   de variables ni utilices credenciales de producción.

3. Arranca el entorno de desarrollo.

   ```bash
   docker compose up --build --force-recreate --remove-orphans --watch
   ```

   Docker usa las versiones de Node y PostgreSQL fijadas en el repositorio,
   instala las dependencias desde `package-lock.json` y genera el cliente Prisma.
   Cuando PostgreSQL está listo, la web aplica las migraciones pendientes y
   arranca Next.js. Abre [localhost:3000](http://localhost:3000).

La base local empieza vacía. Para cargar los planes y noticias iniciales, abre
otra terminal en la misma carpeta y ejecuta, solo si quieres esos datos:

```bash
docker compose exec web npm run db:seed:container -- --confirm-seed
```

El seed puede sobrescribir contenido del mismo plan o noticia; no se ejecuta
automáticamente. Las fotos cargadas desde administración no se incluyen en Git.
El panel requiere una cuenta con rol `ADMIN`. El rol `COACH` puede consultar las suscripciones y gestionar sus bajas y reactivaciones en Pagos y mensualidades. El arranque no crea administradores.

### Servicios opcionales

Puedes recorrer las páginas públicas sin configurar estos servicios:

- **Google:** completa `AUTH_GOOGLE_ID` y `AUTH_GOOGLE_SECRET` para probar ese
  inicio de sesión. El retorno local es
  `http://localhost:3000/api/auth/callback/google`.
- **Correo:** la plantilla incluye las opciones SMTP o Resend. Sin proveedor,
  los enlaces de registro y recuperación se muestran en la terminal local.
- **Ubicaciones:** `GEOAPIFY_API_KEY` activa las sugerencias del panel. Sin clave
  puedes escribir la ubicación manualmente. Consulta la
  [guía de Geoapify](docs/geoapify.md).

Después de editar `.env.development.local`, detén Compose con `Ctrl+C` y vuelve a arrancarlo para cargar las variables.

### Trabajo habitual

- `npm run dev` arranca Compose con sincronización de cambios. Si configuraste las claves de Flow Sandbox, también inicia el túnel local cuando hace falta. [Pagos con Flow](docs/pagos-flow.md).
- `docker compose ps -a` muestra los contenedores del proyecto local.
- `docker compose exec web ./node_modules/.bin/prisma migrate status` comprueba las migraciones locales.
- `docker compose logs -f web` muestra los registros de la web.

Compose sincroniza los cambios en `src` y `public` mientras trabajas. Si cambia
el archivo de bloqueo o el esquema de Prisma, reconstruye la imagen.

Para continuar en otro equipo, detén Compose con `Ctrl+C` si está abierto en la
terminal, sitúate en la misma rama, ejecuta `git pull --ff-only` y vuelve a arrancar
con el comando de arriba. El arranque vuelve a crear los contenedores a partir de
la imagen construida con el código y el cliente Prisma de esa revisión. También
retira contenedores de servicios antiguos del mismo proyecto, como `migrate-1`.
Usa este arranque después de actualizar Git. El botón de inicio de Docker Desktop
reutiliza el contenedor existente.

El volumen de PostgreSQL y la carpeta local `public/uploads` conservan sus datos.
Cada equipo tiene su propia base y su propio `.env.development.local`. Compose
usa el nombre `theia` aunque la carpeta del repositorio tenga otro nombre. Si ya
tienes una base bajo otro proyecto en Docker Desktop, usa `docker compose -p
NOMBRE_ANTERIOR` en los comandos para conservar el volumen de ese proyecto. Solo
un proyecto puede usar los puertos 3000 y 5433 a la vez.

### Desarrollo y producción

`develop` reúne los cambios que se están probando. `main` contiene la versión
aprobada para publicar; actualizar una rama no despliega el sitio por sí solo.

En desarrollo, Next.js funciona en `localhost:3000` y PostgreSQL en
`localhost:5433`. En producción, la aplicación utiliza una imagen Docker
standalone en Ubuntu, detrás de Nginx y Cloudflare, con PostgreSQL privado.

El archivo `docker-compose.yml` del repositorio es exclusivamente local. Usa
`.env.development.local` en cada equipo y el archivo de variables de producción
en el VPS. `.env.example` documenta las variables locales para un primer arranque.
Docker Compose define `DATABASE_URL`, `DIRECT_URL`, `AUTH_URL` y
`NEXT_PUBLIC_APP_URL` para los contenedores locales. La imagen desactiva la
telemetría de Next.js.

Las migraciones preparan la estructura de la misma base de cada entorno. En local
se ejecutan al arrancar la web. En el VPS se aplican en el despliegue mediante el
target `migrator`. Los datos iniciales se cargan mediante el seed manual.

### Documentación

- [Guía de despliegue en servidor](docs/despliegue-servidor.md)
- [Configurar y probar pagos con Flow](docs/pagos-flow.md)
- [Resumen técnico del proyecto](docs/resumen-tecnico-theia.md)
- [Auditoría de seguridad y optimización](docs/auditoria-optimizacion-seguridad.md) y [actualización de seguridad de octubre](docs/correcciones-seguridad-2026-10-23.md)
- [Laboratorio aislado de seguridad](SECURITY_LAB.md)
