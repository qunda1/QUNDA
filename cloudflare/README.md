# QUNDA media on Cloudflare R2

The QUNDA app uploads through `/api/milkyway-media`; browser code does not upload to Supabase Storage or hold R2 credentials.

## Bindings and public URL

In the Cloudflare Pages project, add these R2 bucket bindings:

- `R2_BUCKET`: the public media bucket. Attach the custom media domain to this bucket and apply `r2-cors.json`.
- `R2_PRIVATE_BUCKET`: a separate private bucket for view-once messages, group Walkie-Talkie audio, and gallery documents. Do not enable public bucket access or attach the public media domain to it.

Set `MEDIA_URL` as a Pages Function variable and `VITE_MEDIA_URL` as a Pages build variable to the public custom-domain base URL (HTTPS, no trailing slash required). Set `VITE_R2_BUCKET` to the public bucket name only if stored keys include that bucket prefix. Do not place R2 access keys or service-role credentials in Pages variables or source; these flows use R2 bindings.

The public bucket CORS policy must allow `GET` and `HEAD` from both Masiyatunda origins, allow `Range` and `If-Range`, and expose range/length headers so HTML5 video can seek and stream. `cloudflare/r2-cors.json` is the dashboard policy template.

## Cutover

Existing post/profile media URLs under the old `portfolio` storage path are normalized to the configured `MEDIA_URL` when their object keys exist in the public R2 bucket. Copy those legacy objects before setting the new URL; private bucket objects use the `mw-dm-ephemeral/`, `mw-group-walkie/`, and `mw-documents/` prefixes and remain private.

Do not run `supabase/milkyway-schema-repair.sql` for this cutover. `supabase/schema.sql` remains the clean Supabase Auth/Database bootstrap; R2 bucket configuration is separate from SQL.
