# Deploy Noop to Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/richardwild426/noop)

This template deploys your own Noop Worker: the coordination plane your machines sync through, and the web client you open in a browser. It runs in your Cloudflare account, and the free plan is enough.

The build uses the latest `richardwild426/noop` release. The Worker source and web client come from the same tag, and the release must include `noop-web.tar.gz` and `sha256sums`. To pin a version, set the Workers Builds variable `NOOP_VERSION` to a release tag. To use another repository, set `NOOP_REPO` to its GitHub owner/repository and install its model runner on your machines too.

## Steps

1. Enable your sending domain or subdomain in Cloudflare Email Sending. A dedicated subdomain such as `notify.example.com` lets you keep your existing mail provider on the parent domain. On Workers Free, add the owner's inbox as a destination address in the same Cloudflare account and verify it using the email Cloudflare sends. [Set up a sending subdomain](https://developers.cloudflare.com/email-service/configuration/subdomains/#add-a-subdomain-to-email-sending) · [Verify a destination address](https://developers.cloudflare.com/email-service/configuration/destination-addresses/)
2. Click the button. In **Clone a repository**, enter `https://github.com/richardwild426/noop` in **Git repository URL** and select **Continue**. When asked to name the new repository in your GitHub account, choose an available name such as `noop-cloudflare` if you already have a repository named `noop`. Enter the three Worker secrets when prompted.
   - `HUB_TOKEN` is a long random string, for example from `openssl rand -hex 32`. Keep it for connecting your machines.
   - `HUB_OWNER_EMAIL` is the sign-in address that receives login codes.
   - `HUB_MAIL_FROM` is a plain sender address on the enabled sending domain, such as `noop@notify.example.com`.
3. Note the Worker address, e.g. `https://noop.<you>.workers.dev`.
4. On an always-on macOS or Linux machine, connect it as the primary:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/richardwild426/noop/main/install.sh | bash -s -- --primary https://noop.<you>.workers.dev --token <HUB_TOKEN>
   ```

5. Run `noop 2fa setup` on the primary and confirm the six digits from your authenticator. Open the Worker URL, enter the owner email and request a login code. Sign in with the eight-character code from the email and the six digits from the authenticator.

Use the same fork installer on each additional macOS or Linux machine that will run custom models. Pass the Worker URL as its only argument to join the fleet.

### Invalid repository URL

Open **Deploy to Cloudflare** above to start the wizard with the repository root URL. If it still reports *Invalid repository URL*, check the [repository metadata on GitHub](https://api.github.com/repos/richardwild426/noop). If GitHub reports an API rate limit, retry the button after the limit resets.

You can also connect a fork you own through the [Workers Builds GitHub integration](https://developers.cloudflare.com/workers/ci-cd/builds/#connect-a-new-worker).

1. In **Workers & Pages → Create application → GitHub**, authorize GitHub access and select your fork from the repository list.
2. Use Worker name `noop` and production branch `main`. Leave **Root directory** at the repository root. Set the build command to `npm run build` and the deploy command to `npm run deploy`.
3. After deployment, open the Worker's **Settings → Variables and Secrets**. Add `HUB_TOKEN`, `HUB_OWNER_EMAIL`, and `HUB_MAIL_FROM` as runtime secrets and apply the changes. Then connect the primary and set up 2FA as in steps 4–5 above.

### Existing upstream installations

The fork installer recognizes a checkout from `huacnlee/noop` and stops before updating it. To migrate, run `noop stop`, move the application checkout printed by the installer to a new backup path, and rerun the fork installer. Keep the rest of your Noop home directory, including data and machine settings, in place. The backup retains your old checkout and any local changes.

## Email login codes

To enable Cloudflare email delivery on an existing Worker, add or update `HUB_MAIL_FROM` in **Settings → Variables and Secrets** after setting up the sender and recipient above. If you have configured `HUB_SMTP`, Noop uses that provider first.

To install this fork using SMTP or codes from the primary, run the fork installer in step 4 with just `--primary` to deploy from the host using Wrangler. Set `HUB_OWNER_EMAIL` in the Worker's settings. For SMTP delivery, also set `HUB_SMTP` to `{"host":"smtp.example.com","port":465,"secure":true,"user":"...","pass":"...","from":"..."}`. For codes from the primary, leave both sender secrets unset, set up 2FA, request a code on the sign-in page and run `noop login` on the primary to read it.

The [upstream two-field template](https://deploy.workers.cloudflare.com/?url=https://github.com/huacnlee/noop/tree/main/deploy/cloudflare) deploys upstream Noop and asks for the machine token and owner email.

## Updates

The standalone template is also available in `deploy/cloudflare`. Builds connected to this folder in the full repository can keep that root directory. For copies created by the older subdirectory button, the template files are already at the root of the new repository.

If you deployed with an older button, your copied template keeps its original build settings. To switch its release source to this fork, set `NOOP_REPO=richardwild426/noop` in Workers Builds and rebuild. If `NOOP_VERSION` is set, choose a release tag from this fork or clear it to follow the latest release.

To update the Worker to a newer release, retry the build in the Cloudflare dashboard or push a commit to your copy of this template. If you pinned a tag, update `NOOP_VERSION` first. The host installer tracks the fork's `main` branch. If the deployment host is also signed in with Wrangler, Noop can redeploy that checkout's Worker and release web client after an update.
