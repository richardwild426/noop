# Deploy Noop to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/richardwild426/noop/tree/main/deploy/cloudflare)

This template deploys your own Noop Worker: the coordination plane your machines sync through, and the web client you open in a browser. It runs in your Cloudflare account, and the free plan is enough.

The build downloads the latest release from `huacnlee/noop` by default. To deploy a release from your fork, set the build variables `NOOP_REPO` to its GitHub owner/repository and `NOOP_VERSION` to its release tag. The tag must contain the Worker source and the release must provide `noop-web.tar.gz` and `sha256sums`. Use a primary running the same release. The install command below uses upstream Noop.

## Steps

1. Enable your sending domain or subdomain in Cloudflare Email Sending. A dedicated subdomain such as `notify.example.com` lets you keep your existing mail provider on the parent domain. On Workers Free, add the owner's inbox as a destination address in the same Cloudflare account and verify it using the email Cloudflare sends. [Set up a sending subdomain](https://developers.cloudflare.com/email-service/configuration/subdomains/#add-a-subdomain-to-email-sending) · [Verify a destination address](https://developers.cloudflare.com/email-service/configuration/destination-addresses/)
2. Click the button and choose a name for the new template repository in your GitHub account. Enter the three Worker secrets when prompted.
   - `HUB_TOKEN` is a long random string, for example from `openssl rand -hex 32`. Keep it for connecting your machines.
   - `HUB_OWNER_EMAIL` is the sign-in address that receives login codes.
   - `HUB_MAIL_FROM` is a plain sender address on the enabled sending domain, such as `noop@notify.example.com`.
3. Note the Worker address, e.g. `https://noop.<you>.workers.dev`.
4. On an always-on macOS or Linux machine, connect it as the primary:

   ```bash
   curl -fsSL https://huacnlee.github.io/noop/install.sh | bash -s -- --primary https://noop.<you>.workers.dev --token <HUB_TOKEN>
   ```

5. Run `noop 2fa setup` on the primary and confirm the six digits from your authenticator. Open the Worker URL, enter the owner email and request a login code. Sign in with the eight-character code from the email and the six digits from the authenticator.

## Email login codes

To enable Cloudflare email delivery on an existing Worker, add or update `HUB_MAIL_FROM` in **Settings → Variables and Secrets** after setting up the sender and recipient above. If you have configured `HUB_SMTP`, Noop uses that provider first.

For a fresh deployment using SMTP or codes from the primary, the [upstream two-field template](https://deploy.workers.cloudflare.com/?url=https://github.com/huacnlee/noop/tree/main/deploy/cloudflare) asks only for the machine token and owner email. For SMTP, add `HUB_SMTP` as a Worker secret containing `{"host":"smtp.example.com","port":465,"secure":true,"user":"...","pass":"...","from":"..."}`. With no sender configured, request a code on the sign-in page and run `noop login` on the primary to read it.

## Updates

A new Noop release does not reach this Worker by itself. To update, open the Worker in the Cloudflare dashboard and retry its latest build, or push any commit to your copy of this template. Or run `bunx wrangler login` once on the primary: it then redeploys the Worker on each Noop update, as installs from `install.sh --primary` do.
