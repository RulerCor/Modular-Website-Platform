# SEO for the standalone site

The default deployment can keep its static SPA fallback and API proxy. To send canonical, Open Graph, and description tags in the **initial HTML response**, opt into the standalone HTML upstream below. This is not server-rendered page content: visitors still load the same Vite app and `/api/v1` endpoints. The portal and `/work` deployments do not use this mode.

1. Run `pnpm build` (the default build, not `build:landing` or `build:workspace`). Serve static files from `apps/web/dist` and start the API with the usual production settings plus these values, using your public origin for both origin variables:

   ```dotenv
   NODE_ENV=production
   HOST=127.0.0.1
   PORT=8347
   API_ORIGIN=https://www.example.org
   WEB_ORIGIN=https://www.example.org
   SEO_WEB_INDEX=/srv/modular-website-platform/apps/web/dist/index.html
   ```

   `PORTAL_DATABASE` must be unset. `SEO_WEB_INDEX` is the filesystem path the API can read, not a URL. Deploy the HTML and matching assets together and restart the API with each new web build; it reads the shell at startup. Unset `SEO_WEB_INDEX` to disable the HTML upstream and discovery routes.

2. Route requests as follows. This Nginx example replaces the standalone site's old `index.html` fallback. Include `mime.types` in the enclosing `http` block so scripts and styles are served with their correct media types.

   ```nginx
   server {
       listen 443 ssl;
       server_name www.example.org;
       ssl_certificate     /etc/letsencrypt/live/www.example.org/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/www.example.org/privkey.pem;

       root /srv/modular-website-platform/apps/web/dist;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_cache off;
       proxy_intercept_errors off;

       location ^~ /api/         { proxy_pass http://127.0.0.1:8347; }
       location = /robots.txt    { proxy_pass http://127.0.0.1:8347; }
       location = /sitemap.xml   { proxy_pass http://127.0.0.1:8347; }
       location = /_website      { return 404; }
       location ^~ /_website/    { return 404; }
       location ^~ /assets/      { try_files $uri =404; }
       location ~ ^/[a-zA-Z0-9_-]+\.(?:woff2?|svg|webp|png|ico|txt)$ { try_files $uri =404; }
       location /               { proxy_pass http://127.0.0.1:8347/_website/; }
   }
   ```

   The trailing slash in `/_website/` matters: `/posts/example?x=1` becomes `/_website/posts/example?x=1` upstream. Keep the internal prefix inaccessible from the public host. The upstream API's `/` still returns its original JSON. If you add root-level static assets with other file extensions, give them a static location as well.

3. After publishing, check the public origin without running JavaScript:

   ```sh
   curl -fsS https://www.example.org/robots.txt
   curl -fsS https://www.example.org/sitemap.xml
   curl -fsS https://www.example.org/posts/example
   curl -sSI https://www.example.org/posts/old-slug
   ```

   A published entry should have one canonical link and page-specific `og:title` in the HTML, with `og:image` when it has an approved public cover. The old slug redirects only while the target is public. A withdrawn entry should return `404` with `X-Robots-Tag: noindex` and disappear from the sitemap. Unpublished home and empty enabled collections still serve the app shell, without canonical or share tags. The workbench, search, and internal resources are not indexed; the HTML metadata lookup does not use session cookies.

**Headers and caching.** Keep the API's CSP and `X-Robots-Tag` as returned; do not apply a blanket `noindex` header on the proxy. The default Vite build uses same-origin scripts, CSS, fonts and media and does not require relaxing the API's CSP. Keep HTML, discovery responses, redirects and `/api/` out of proxy/CDN caches (`Cache-Control: private, no-store`); fingerprinted `/assets/` files can be cached. Preserve upstream `404` bodies so the SPA can show its own error state or load an authorized team resource. Already cached previews on third-party sharing platforms are outside the site's cache control.
