# Routomatic ISKPRO

Employee Pick & Drop Route Planner for **ISKPRO Private Limited** with 5-Seater & 7-Seater cab optimization, Google Maps routing links, and Google Earth `.kml` export.

## Quick Start (Local)

```bash
npm start
```

Open `http://127.0.0.1:4100` (Default admin: `admin` / `iskpro@2026` — change password inside **Settings**).

## Connecting a Custom Domain (Production)

### Option 1: Docker / Cloud Platforms (Railway, Render, Fly.io, Cloud Run)
1. Deploy this folder using the included `Dockerfile`.
2. Mount a persistent volume to `/app/data` (or set `DATA_DIR`) so `store.json` is preserved across deploys.
3. Set `ADMIN_PASSWORD` in environment variables before first boot.
4. In your platform's **Custom Domain** settings, add your domain (e.g. `routomatic.iskpro.com`) and point the DNS `CNAME` record to the platform URL.

### Option 2: VPS (Ubuntu + Nginx + HTTPS)
1. Run the app with PM2 or systemd on port `4100`:
   ```bash
   PORT=4100 HOST=127.0.0.1 node server.js
   ```
2. Copy `nginx.conf.example` to `/etc/nginx/sites-available/routomatic-iskpro`, replace `routomatic.iskpro.com` with your domain, and enable it.
3. Point your domain's DNS `A` record to your VPS IP, then enable free SSL:
   ```bash
   sudo certbot --nginx -d routomatic.iskpro.com
   ```

## Health Check
- `GET /healthz` or `GET /api/health` returns `{"ok":true,"service":"routomatic-iskpro"}`.
