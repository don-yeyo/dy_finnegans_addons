# Guía de Despliegue y Operación en AWS EC2 + Docker (`dy_finnegans_addons`)

Esta guía describe cómo desplegar el backend desacoplado (`cot-api` + `cot-worker` con Playwright/Chromium) en la instancia AWS EC2 existente, reutilizando el contenedor MySQL 5.6 del servidor (`donyeyo-mysql-prod`) mediante un esquema y usuario **completamente aislados**, y sin modificar ni reiniciar ningún servicio productivo del Portal de Pedidos.

---

## 1. Arquitectura y Presupuesto de Recursos

| Componente | Contenedor | Límite RAM | Límite CPU | Puerto / Red |
|---|---|---|---|---|
| API REST Express (`/api/jobs`, `/api/finnegans`, `/api/health`) | `dy-cot-api` | `256 MB` | `0.5 vCPU` | `127.0.0.1:5700` -> `dy-cot-net` + `donyeyo-backend-prod_default` |
| Worker Playwright + Chromium | `dy-cot-worker` | `1200 MB` (`shm: 512m`) | `1.0 vCPU` | `dy-cot-net` + `donyeyo-backend-prod_default` |
| Túnel HTTPS Cloudflare (opcional, perfil `tunnel`) | `dy-cot-tunnel` | `64 MB` | `0.2 vCPU` | `dy-cot-net` -> apunta a `http://cot-api:5700` |

Sobre la instancia EC2 (`3.8 GiB` RAM, `2.3 GiB` libres antes del despliegue):
- Consumo base en reposo de `dy-cot-api` + `dy-cot-worker`: ~`150-220 MB`.
- Pico durante ejecución de Playwright (`ARBA_RECYCLE_PAGE_EVERY=5`): ~`450-750 MB` (tope rígido en `1200 MB`, protegiendo `donyeyo-mysql-prod` y `donyeyo-backend-prod`).
- Memoria Swap recomendada en el host: `2 GB` como red anti-OOM.

---

## 2. Prerrequisitos Únicos en la Instancia EC2 (Sin afectar Portal de Pedidos)

Conectarse por SSH como `ec2-user` y verificar espacio y memoria:

```bash
df -h /
free -h
docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
```

### 2.1. Limpiar caché huérfano de Docker Build (libera espacio sin tocar contenedores ni volúmenes activos)

```bash
docker builder prune -f
docker image prune -f
```

### 2.2. Instalar plugin `docker compose` v2 (binario estático, no reinicia `dockerd`)

```bash
sudo mkdir -p /usr/local/lib/docker/cli-plugins
sudo curl -SL https://github.com/docker/compose/releases/download/v2.29.7/docker-compose-linux-x86_64 -o /usr/local/lib/docker/cli-plugins/docker-compose
sudo chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
docker compose version
```

### 2.3. Configurar Swap de 2 GB

```bash
sudo fallocate -l 2G /swapfile || sudo dd if=/dev/zero of=/swapfile bs=1M count=2048
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
free -h
```

---

## 3. Esquema y Usuario MySQL Aislados

El esquema `dy_cot_automation` vive dentro de `donyeyo-mysql-prod` pero **no comparte tablas ni credenciales** con `don_yeyo`. El usuario `dy_cot_user` solo tiene privilegios sobre `dy_cot_automation.*`.

1. Crear base de datos y usuario dedicado (reemplazar `<PASSWORD_FUERTE>` al ejecutar):

```bash
docker exec -i donyeyo-mysql-prod mysql -u root -p <<'SQL'
CREATE DATABASE IF NOT EXISTS dy_cot_automation
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'dy_cot_user'@'%' IDENTIFIED BY '<PASSWORD_FUERTE>';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, ALTER
  ON dy_cot_automation.* TO 'dy_cot_user'@'%';
FLUSH PRIVILEGES;
SQL
```

2. Aplicar el DDL compatible con MySQL 5.6 (`server/db/schema.sql`):

```bash
docker exec -i donyeyo-mysql-prod mysql -u dy_cot_user -p dy_cot_automation < server/db/schema.sql
```

> **Nota:** Al iniciar, `cot-api` y `cot-worker` también ejecutan `CREATE TABLE IF NOT EXISTS` de forma idempotente, por lo que una reinstalación o recreación de esquema es segura.

---

## 4. Configuración de Variables de Entorno y Primer Despliegue

1. Clonar o actualizar el repositorio en un directorio independiente (por ejemplo `/home/ec2-user/dy_finnegans_addons`):

```bash
cd /home/ec2-user
git clone <URL_REPO> dy_finnegans_addons
cd dy_finnegans_addons
```

2. Crear el archivo de entorno productivo para Docker a partir de la plantilla y proteger permisos:

```bash
cp server/docker.env.template server/.env.docker
chmod 600 server/.env.docker
nano server/.env.docker
```

Completar como mínimo:
- `COT_DB_PASSWORD` (clave asignada a `dy_cot_user`)
- `AUTHORIZED_EMAILS`, `COT_AUTHORIZED_EMAILS`, `COT_ADMIN_EMAILS`
- `FINNEGANS_CLIENT_ID`, `FINNEGANS_CLIENT_SECRET`, `FG_PDF_AUTH_CLIENTID`, `FG_PDF_AUTH_CLIENTSECRET`
- `ARBA_COT_USER`, `ARBA_COT_PASSWORD`, `ARBA_CUIT_EMPRESA`, `ARBA_WEB_CUIT`, `ARBA_WEB_CLAVE_CIT`
- `ALERTA_SMTP_USER`, `ALERTA_SMTP_PASSWORD`, `ALERTA_EMAIL_REMITENTE`, `ALERTA_EMAIL_DESTINO`
- `CORS_ALLOWED_ORIGINS=https://dy-cot.netlify.app`

3. Verificar conectividad con la red de `donyeyo-mysql-prod`:

```bash
docker network inspect donyeyo-backend-prod_default >/dev/null && echo "Red MySQL OK"
```

4. Construir imágenes y levantar `cot-api` + `cot-worker`:

```bash
docker compose build
docker compose up -d
```

5. Verificar estado y salud:

```bash
docker compose ps
curl -s http://127.0.0.1:5700/api/health
```

Respuesta esperada: `{"status":"ok","service":"dy-cot-api","driver":"mysql","dbOk":true,"inlineWorker":false,...}`.

---

## 5. Exposición HTTPS sin Subdominio Nuevo (Cloudflare Tunnel) y Netlify

Dado que el frontend en Netlify corre sobre HTTPS, el navegador bloquea peticiones hacia IP HTTP directa (*Mixed Content*). Para exponer `http://cot-api:5700` por HTTPS sin abrir puertos entrantes en el Security Group ni tocar Apache/Portal de Pedidos existen dos modalidades con `cloudflared`:

### Opción A — Quick Tunnel inmediato (sin cuenta ni dominio adicional)

Ideal para validar de inmediato tras el despliegue:

```bash
docker compose --profile quick-tunnel up -d
docker compose logs cot-quick-tunnel | grep trycloudflare
```

> **Importante:** la URL `https://<subdominio-aleatorio>.trycloudflare.com` cambia si se recrea o reinicia el contenedor `dy-cot-quick-tunnel`. Cuando quieras una URL fija permanente, migrá a la Opción B o a un subdominio corporativo `cot-api.donyeyo.com.ar` detrás de Apache/Certbot.

### Opción B — Named Tunnel permanente en Cloudflare Zero Trust

1. Crear un túnel en Cloudflare Zero Trust apuntando el *Public Hostname* al servicio interno `http://cot-api:5700` (o bien apuntando a `http://127.0.0.1:5700` si corre en el host).
2. Exportar el token de manera segura (por ejemplo en un `.env` junto a `docker-compose.yml`, fuera de Git, con `chmod 600`):

```bash
echo "CLOUDFLARE_TUNNEL_TOKEN=<TOKEN_TUNNEL>" > .env
chmod 600 .env
docker compose --profile tunnel up -d
```

### Actualización de Netlify

3. Configurar en **Netlify -> Environment variables**:
   - `VITE_API_URL=https://<tu-hostname-del-tunel>/api`
   - `VITE_DEFAULT_HUMAN_SIMULATION=false`
   - Mantener `CORS_ALLOWED_ORIGINS=https://dy-cot.netlify.app` en `server/.env.docker`.
4. Re-desplegar el sitio de Netlify para que el bundle React tome el nuevo `VITE_API_URL`.

---

## 6. Operación Diaria, Actualización y Rollback

### Consultar logs en vivo

```bash
docker compose logs -f cot-api
docker compose logs -f cot-worker
docker compose logs --tail=200 cot-worker
```

### Reiniciar servicios

```bash
docker compose restart cot-api
docker compose restart cot-worker
```

### Detener únicamente el worker (pausa controlada sin bajar la API ni cancelar la cola en MySQL)

```bash
docker compose stop cot-worker
# Volver a encender:
docker compose start cot-worker
```

### Actualizar versión

```bash
# Etiquetar imagen previa antes de reconstruir para facilitar rollback
docker tag dy-cot-api:latest dy-cot-api:prev
docker tag dy-cot-worker:latest dy-cot-worker:prev

git pull origin main
docker compose build
docker compose up -d
docker compose ps
```

### Rollback rápido a versión anterior

1. Si solo se necesita revertir contenedores sin rollback de código:

```bash
COT_IMAGE_TAG=prev docker compose up -d --no-build
```

2. O revertiendo código y reconstruyendo:

```bash
git checkout <commit_estable_anterior>
docker compose build
docker compose up -d
```

3. Para rollback completo del frontend hacia Netlify Functions (modo contingencia):
   - En Netlify, volver `VITE_API_URL` a `/api` (o eliminarla para usar fallback `/api`) y re-desplegar.

---

## 7. Mantenimiento y Seguridad

- **Crecimiento de tablas MySQL:** Revisar periódicamente el tamaño de `cot_job_logs` y `cot_jobs`. Los logs antiguos (> 90 días) pueden purgarse sin afectar el Portal de Pedidos mediante `DELETE FROM dy_cot_automation.cot_jobs WHERE created_at < DATE_SUB(NOW(), INTERVAL 90 DAY);` (el `ON DELETE CASCADE` limpia `cot_job_items` y `cot_job_logs`).
- **Imágenes huérfanas tras actualizaciones:** Ejecutar `docker image prune -f` después de validar una nueva versión para no saturar el disco `/dev/xvda1`.
- **Protección de secretos:** Nunca versionar `server/.env.docker` ni el `.env` con `CLOUDFLARE_TUNNEL_TOKEN`. El repositorio incluye `npm run check:secrets` dentro de `npm run precommit`.
