# Running and deploying Echo Scribe

Echo Scribe runs on the VPS as a systemd service, `echo-transcript`. The server starts it at boot, and again after a crash. nginx sends talk.life-hacks.app, ai.life-hacks.app and assistant.life-hacks.app to it.

| What | Where |
|---|---|
| Service file | `/etc/systemd/system/echo-transcript.service` (copy: [scripts/deploy/echo-transcript.service](../scripts/deploy/echo-transcript.service)) |
| Deploy script | `/usr/local/bin/deploy-echo-transcript` (copy: [scripts/deploy/deploy-echo-transcript](../scripts/deploy/deploy-echo-transcript)) |
| Versions | `/home/almandsky/echo-transcript/releases`, one folder each. `current` is a link to the live one |
| Settings | `/home/almandsky/echo-transcript/.env`, readable only by `almandsky` |
| Deploy logs | `/home/almandsky/deploy-logs/echo-transcript` |
| Port | 3000 |
| Node | nvm's 22.23.4, by its full path |

**Never start the app by hand on the VPS.** A second copy can't use port 3000, or it keeps the service from starting.

## Everyday commands

On the VPS:

| To | Run |
|---|---|
| See whether it runs | `systemctl status echo-transcript` |
| Restart it | `sudo systemctl restart echo-transcript` |
| Follow the log | `sudo journalctl -u echo-transcript -f` |
| See the running version | `curl -s http://127.0.0.1:3000/healthz` |

`/healthz` answers `{"status":"ok","revision":"<commit>"}`.

## Deploying

From the development machine, with the deploy key:

```bash
alias echo-deploy='ssh -i ~/.ssh/echo-transcript-deploy -o IdentitiesOnly=yes -o IdentityAgent=none almandsky@talk.life-hacks.app'
```

```bash
echo-deploy status
```

```bash
git fetch origin && echo-deploy deploy "$(git rev-parse origin/main)"
```

A deploy:

1. Checks that the commit is on `main`.
2. Installs, tests and builds it in a new folder.
3. Tries it on port 3900.
4. Moves the `current` link to it and restarts the service. The site is away for a moment.
5. Checks that the site answers with the new commit. If not, it goes back to the last version that worked.

If step 2 or 3 fails, the running site isn't touched. If the connection drops, the deploy carries on: `status` shows how it ended.

- **To build without going live:** `echo-deploy prepare <commit>`. A later `deploy` of the same commit uses that build.
- **To go back:** deploy the earlier commit. This is quick if its folder still exists. `prepare` and `deploy` keep the live version, the last one that worked before it and the newest three. Commits from before the deploy script was added are refused, because their build also starts the server.
- **After a change to `.env`:** restart the service. The `AUTH0_*` settings and `ECHO_TRANSCRIPT_HOST` are also built into the page, so after changing those, deploy the current commit again. It notices the change and builds anew.

## What the end of a deploy means

| Message | Meaning |
|---|---|
| `DEPLOYED` | The commit is live |
| `PREPARED` | It is built and works. The site was not touched |
| `NOT DEPLOYED` | It failed before the switch. The site was not touched |
| `ROLLED BACK` | The new version didn't come up, and the last one that worked is live again |
| `BROKEN` | No version is running. Read `sudo journalctl -u echo-transcript -n 100` |
| `INTERRUPTED` (in `status`) | The deploy stopped halfway, for example because the server restarted. Deploy again |

## Setting it up on a new host

It needs Node 22 at the path in both files, git, curl and nginx. The commands run as root, and `runuser` makes the ones for `almandsky` run as that user.

1. **Folders, code and settings.** `<old folder>` is the one with the present `.env`:
   ```bash
   runuser -u almandsky -- mkdir -p /home/almandsky/echo-transcript/releases
   ```
   ```bash
   runuser -u almandsky -- git clone https://github.com/almandsky/echo-transcript.git /home/almandsky/echo-transcript/checkout
   ```
   ```bash
   runuser -u almandsky -- install -m 600 <old folder>/.env /home/almandsky/echo-transcript/.env
   ```
2. **Deploy script and service file,** owned by root. Repeat this step after a change to one of them; a deploy doesn't update them.

   First send both from `main` on the development machine to a folder that only root can change. Don't take them from the checkout on the VPS: a deploy doesn't update its files, and `almandsky` can change them.
   ```bash
   git fetch origin && git archive origin/main scripts/deploy | ssh root@<vps> 'mkdir -p /root/echo-transcript && tar -x -C /root/echo-transcript'
   ```
   Then on the VPS:
   ```bash
   cd /root/echo-transcript/scripts/deploy
   ```
   ```bash
   install -o root -g root -m 755 deploy-echo-transcript /usr/local/bin/
   ```
   ```bash
   install -o root -g root -m 644 echo-transcript.service /etc/systemd/system/ && systemctl daemon-reload && systemctl enable echo-transcript
   ```
3. **Permission to restart only this service:**
   ```bash
   echo 'almandsky ALL=(root) NOPASSWD: /bin/systemctl restart echo-transcript' > /root/echo-rule
   ```
   ```bash
   visudo -cf /root/echo-rule && install -o root -g root -m 440 /root/echo-rule /etc/sudoers.d/echo-transcript-deploy
   ```
4. **Deploy key.** On the development machine:
   ```bash
   ssh-keygen -t ed25519 -N '' -C echo-transcript-deploy -f ~/.ssh/echo-transcript-deploy
   ```
   Add the public key to `/home/almandsky/.ssh/authorized_keys` as one line, with the limits in front:
   ```
   restrict,command="/usr/local/bin/deploy-echo-transcript" ssh-ed25519 AAAA... echo-transcript-deploy
   ```
   To take the access away, delete that line.
5. **Build the first version** without touching the site. A build needs about 1 GB of memory for a minute, so first check `available` in `free -m`: without enough, Linux may stop another app. Then run `echo-deploy prepare <commit>`.
6. **Go live.** Stop the copy that was started by hand, if there is one, then run `echo-deploy deploy <commit>`. While another copy uses port 3000, the script refuses.

   There is no version to go back to yet. So if this ends with `BROKEN`, turn the service off before you start the old copy again. Otherwise it keeps trying to start and can take port 3000:
   ```bash
   systemctl disable --now echo-transcript
   ```
   Before the next try, stop the old copy and run `systemctl enable echo-transcript`.
7. **Close the old settings file.** It still holds the same keys. `-h` keeps root from following a link that somebody put there:
   ```bash
   chown -h almandsky: <old folder>/.env && runuser -u almandsky -- chmod 600 <old folder>/.env
   ```
   Delete the old folder once you no longer need it.

After a Node upgrade, change the version in both files in the repository, merge that, repeat step 2 and restart the service.
