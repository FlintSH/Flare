---
title: Changelog
description: What changed in each Flare release.
---

# Changelog

Every release is on [Docker Hub](https://hub.docker.com/r/flintsh/flare/tags) and the [GitHub Container Registry](https://github.com/FlintSH/Flare/pkgs/container/flare) for AMD64 and ARM64. Deploy it with [Docker Compose](./hosting/docker) or [on Railway](https://railway.com/template/JVT41u?referralCode=R5s8WT).

## 3.2.2

December 23, 2026 · [Updating from 3.2.1](https://flintsh.github.io/Flare/versions/v3.2.2/hosting/maintenance.html#upgrading-from-3-2-1-to-3-2-2) · [Video: What's in the box?](https://cdn.fl1nt.dev/GAGE1/wBb2Kt.mp4)

<!-- plays on GitHub: https://github.com/user-attachments/assets/2dd4a908-bee5-4827-89cb-141578f3e800 -->

> [!NOTE]
> If you build your own image from Flare's, `apt-get` needs [one more line](https://flintsh.github.io/Flare/versions/v3.2.2/hosting/docker.html#install-debian-packages-in-your-own-image) before it works.

- Docker image to download: 91 MB on AMD64 (was 358 MB) and 88 MB on ARM64 (was 342 MB).
- Docker image on disk: 201 MB on AMD64 (was 890 MB) and 184 MB on ARM64 (was 834 MB).
- Update to download when only Flare changed: about 5 MB (was about 242 MB).
- Container start with nothing to migrate: 0.6 seconds (was 2.9).
- Flare applies its database migrations itself instead of with the Prisma CLI.
- A failed migration shows the statement that failed in the log.
- `docker stop` during a migration ends after that migration instead of after all of them.
- The container can run as another user, with a read-only file system, and without capabilities.
- The health check follows `PORT` and `FLARE_LISTEN_HOST`.
- Trivy reports 226 known vulnerabilities in the image, none of them critical (was 1,437, with 5 critical).
- `apt-get`, `openssl`, `ffprobe`, `perl`, and some small tools are no longer in the image.
- `bun x prisma` in the container only knows `migrate status`, `migrate deploy`, `migrate resolve`, and `db execute`.
- Building the image takes one to two minutes longer, because it compiles ffmpeg and curl.

## Older releases

The notes for 3.2.1 and everything before it are [on GitHub](https://github.com/FlintSH/Flare/releases).
