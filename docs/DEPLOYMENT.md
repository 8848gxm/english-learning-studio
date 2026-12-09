# Static HTTPS deployment

English Learning Studio builds as a static PWA. `release/` is generated locally and ignored by Git so deployment archives do not become source commits.

## Latest local archive, 2026-11-06 (010)

`release/english-learning-studio-v0.1.1-010-20261106-224959.zip` is the latest locally prepared package, built from the then-current uncommitted worktree. SHA-256: `a4aaf4dc70c06e61e77e48675bb529977adaad8d8d778594d832e440c3ad8660`. It includes migrations 001–010. Extracted-package tests passed in isolated Edge against mock Supabase, including progress/note conflicts and missing-migration safety, ZIP/PDF/WAV recovery and offline PDF; 54 automated tests, PGlite and TypeScript/Vite also passed. Real Supabase, physical devices and HTTPS deployment remain unverified.

Local previews 5173/5174 now serve this package; old entry/SQL/manifest are preserved under `release/preview-before-010-zq2915z_/`. The existing Sites deployment remains old. LAN HTTP cannot be used for cloud sign-in. Migration 010 blocks legacy progress writes; back up pending work and update all devices before applying it.

## Previous local archive, 2026-11-06 (009)

`release/english-learning-studio-v0.1.1-009-20261106-204536.zip` is the previous package. SHA-256: `000e7ed5d4fdff5dee6ef0af349e136e2c2f7eea0bd4867b327c045378f8ac5d`. It includes migrations 001–009 and was built from the then-current **uncommitted worktree**. An extracted copy passed isolated Edge Headless tests for backup/PDF/audio, offline PDF and mock two-session sync including note conflicts. The normal test suite passed 51 tests plus PGlite checks, and TypeScript/Vite build passed. Neither real Supabase nor physical devices were tested.

At that stage local previews 5173 and 5174 served the 009 package. Its prior preview entry, SQL and Vite manifest are preserved under `release/preview-before-009-9mwkcsmi/`, and older hashed assets remain.

## Previous local archive, 2026-11-06 (008)

`release/english-learning-studio-v0.1.1-local-20261106-203414.zip` is the previous package. SHA-256: `6a0e1b7a797f9e1a2abdb2a3853773d3abd23ddaf4888a82c4d9f968f3222229`. It was built from the then-current **uncommitted worktree**, based on Git HEAD `658ea23`; it is not the same as that commit alone. It contains migrations 001–008. Preserve the worktree and review changes before creating a source commit.

The archive was extracted and served on a separate loopback port. Isolated Edge Headless tests passed local note/PDF page persistence, ZIP backup and restore with PDF/audio usage, offline PDF, phone/tablet/desktop layout, and two-session sync against a **mock** service including conflicting notes and backup recovery. `./scripts/studio test` passed 51 tests with PGlite simulations, and TypeScript/Vite build passed. Real Supabase, physical devices and the new HTTPS deployment remain unverified.

That package was not uploaded. The packaging script below rebuilds `dist/` and can change the files served by active previews; use an isolated build directory when preserving them.

## Build a deployment archive

From the project root run:

```sh
./scripts/package-static-site.sh
```

The script runs the TypeScript check and production build, archives the **contents** of `dist/` at the ZIP root, verifies the archive, and prints its SHA-256 and path. The archive contains the app shell, PWA manifest/icons, service worker, example PDF/WAV, generated Supabase setup SQL, and built JavaScript/CSS. It does not package the source tree or `.env` files. The project currently has no Supabase URL/key configured at build time; configure the app with the public Project URL and Publishable/anon Key in its Settings page after creating a project. Never put a service-role key in a browser app.

## Recommended manual host: Cloudflare Pages Direct Upload

The current release is a prebuilt static ZIP, so Cloudflare Pages Direct Upload is a straightforward HTTPS option that does not require connecting or pushing the source repository. In the dashboard, use **Drag and drop**, which accepts a ZIP or a folder of static assets; the Wrangler method accepts a folder, not a ZIP. Cloudflare serves the project at `<project-name>.pages.dev`; see the [official Direct Upload guide](https://developers.cloudflare.com/pages/get-started/direct-upload/).

1. Sign in to a Cloudflare account you control and open **Workers & Pages**.
2. Create an application, choose **Pages** and **Direct Upload**, then name the project.
3. Upload `release/english-learning-studio-v0.1.1-c7a7b65-20261106-secure.zip` and deploy it.
4. Open the resulting HTTPS URL and verify the endpoints listed below.
5. After Supabase is configured, set that origin as the Supabase Auth Site URL and add it to Redirect URLs.

A previous package was built from application commit `c7a7b65b5aaa0f866b6e3674a55d263360bd9a8c`; it contains 18 files (2,558,673 uncompressed bytes; 961,523-byte ZIP), and the largest is `assets/pdf.worker.min-FHbmGBN0.mjs` at 1,244,253 bytes. Its SHA-256 is `1b29367f77a227f17eec914d2fc09cdec5b1bb4f2da21ea8a64ea3971b59a862`. Cloudflare's published Free Pages limits are 20,000 files per site and 25 MiB per individual asset ([official limits](https://developers.cloudflare.com/pages/platform/limits/)), so that previous package fit those limits at the time. Direct Upload projects cannot later be converted to Git integration; continued updates use a newly built ZIP or asset folder. No Cloudflare account was configured and no upload was performed in this stage.

Historically, the archive at commit `f4d765f` was extracted and served on loopback for isolated Edge Headless tests. The later `c7a7b65` archive was built separately and had not been separately extracted for browser testing at that stage. This does not verify a real Supabase service, HTTPS deployment, Safari, or physical devices.

## Upload to a static HTTPS host

Use a static hosting account you control. Create a new static site, extract the ZIP, and upload the **files inside the archive** to the site's document root. The root must contain `index.html`, `manifest.webmanifest`, `sw.js`, `supabase-setup.sql`, `examples/`, and `assets/`.

After upload, verify:

1. The site is served over HTTPS at a stable root URL (the app currently builds for `/`, not a nested path).
2. Opening `/` shows the study app; `/manifest.webmanifest`, `/sw.js`, `/supabase-setup.sql`, and `/examples/unit-03-reading.pdf` return successfully.
3. Add the final HTTPS origin to Supabase Auth Site URL and Redirect URLs once Supabase is configured.
4. In each device browser, open the same URL, configure the same public Supabase URL/key, then sign in to the same account. Without Supabase, each browser profile keeps its own local IndexedDB data.

An HTTPS static upload makes the application files accessible to people who know the URL. Learning data remains in each browser or in the separately configured Supabase project; do not publish private learner data in the static files. The app is a PWA, not an APK or native macOS package.

As of the read-only check on 2026-11-06, Sites reports the existing private deployment as active and successful at version 34, source commit `ff81814829a9aee64e43a275d90dc9160bd2bc36`. An unauthenticated request returned HTTP 401; owner-signed-in access on a physical device remains unverified. The locally prepared newer archive has not been deployed there.

## Existing hosted URL

The project history records `https://english-learning-studio-study.my-team-7399.chatgpt.site` as an owner-only Sites deployment. A read-only Sites check on 2026-11-05 confirmed it remains active at version 34 with custom access and the current user as owner. Application commit `c7a7b65` has not been published there. Owner-only access may require signing into the ChatGPT account that owns the Site on each device. The current archive is ready for manual upload to another static host, but no host account was configured or changed in this stage.

A previous attempt to publish the complete source through the existing Sites source workflow was rejected by automatic approval review because the recorded request did not explicitly authorize sending the full source to that exact repository. That action has not been retried; this stage instead prepared a static artifact for upload to a host account controlled by the user.
