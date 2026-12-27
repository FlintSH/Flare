---
title: Changelog
description: What changed in each Flare release.
---

# Changelog

Every release is on [Docker Hub](https://hub.docker.com/r/flintsh/flare/tags) and the [GitHub Container Registry](https://github.com/FlintSH/Flare/pkgs/container/flare) for AMD64 and ARM64. Deploy it with [Docker Compose](./hosting/docker) or [on Railway](https://railway.com/template/JVT41u?referralCode=R5s8WT).

## 3.3.0

December 27, 2026 · [Updating from 3.2.2](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-2-to-3-3-0) · [Video: Any second now](https://cdn.fl1nt.dev/GAGE1/tM4M8w.mp4)

<!-- plays on GitHub: https://github.com/user-attachments/assets/80868760-8458-4dbc-8517-2380555ddd6b -->

- Finishing a 500 MB upload on local storage: 0.1 seconds (was 3.7). On S3 it takes as long as before.
- Large uploads on local storage are written to disk once instead of twice.
- Uploads over a limit like 1.2 MB are refused. They were cut off at the limit and reported as saved.
- Uploads that arrive while their account is busy, for example unpacking an archive, are saved. They failed after five seconds.
- Uploads wait while the database is away. Flare answers `503` with `Retry-After` instead of `500`.
- A chunked upload that is finished with a part missing can still be completed. Its parts were deleted.
- Expired files close to everyone else at their exact time (was up to half a minute later, or never when deleting failed).
- Requests right after a PostgreSQL restart are answered. Some failed for up to 15 seconds.
- Background work runs on time when PostgreSQL isn't set to UTC.
- Email addresses are the same account in any capitalization.
- Deleting 100 selected files: 0.22 seconds (was 0.87).
- Disk space comes back at about 100 files a second after a folder or account is deleted (was about 1).
- First file on screen when opening Files, with 20,004 files: 0.29 seconds (was 0.59).
- Container start with nothing to migrate: 0.2 seconds until Flare answers (was 0.38).
- Docker reports the container healthy after about 1 second with Docker 25 or later (was 5 to 10).
- `docker compose up` with the new example file: 1 second until Flare answers (was 11).
- Memory while nobody uses Flare: 83 MB (was 115).
- Memory while reading the text in a 12-megapixel photo: 496 MB (was 654), and 34 MB two minutes later (was 227).
- Memory while checking the storage of 200,000 files: 259 MB (was 1,985).
- Text in images can be read on servers with 512 MB of memory.
- Processor time for a share page many people open: 0.17 ms (was 2.94), and for a short link 0.09 ms (was 0.43).
- Requests a second in mixed use: 4,247 (was 2,137).
- Other requests wait up to 19 ms during a visual search of 20,000 pictures (was 146).
- Thumbnails are stored in the database and survive restarts, about 40 KB for each picture somebody has looked at.
- Previews for the first screen of the library on a phone: 129 KB (was 478).
- First download of Links: 356 KB (was 719), Paste: 494 KB (was 879), Settings: 449 KB (was 693).
- Opening a shared 430 KB picture a second time downloads 6 KB (was 441).
- Logs, CSV, JSON, and code up to 1 MiB are compressed when shown, to about a third.
- The file list of a ZIP with 46,151 files: 236 KB (was 3.6 MB).
- S3 downloads start after one request to the bucket instead of two. Extracting an archive to S3 takes about half the requests.
- Users and View content show every row once when paging.
- Deleting a file from local storage removes its empty folder too.
- “Use a token instead” is gone from connecting an agent. Create an API token with “Agent access” for that.
- Custom head HTML reaches the page exactly as written, `onload` included.
- `/dashboard/customize`, `/dashboard/integrations`, `/dashboard/upload-profiles`, and `/setup/email` are gone. They led to pages that moved.
- Limits by address count an IPv6 /64 network as one client.
- Ten `FLARE_EMAIL_*` variables for timing and hourly limits are ignored. The values are fixed.
- Each Flare process opens up to 2 more PostgreSQL connections.
- A crash of PostgreSQL can lose up to a second of view and download counts.
- Building the image needs Docker 25 or later.
- Docker image to download: 99 MB on AMD64 (was 91 MB) and 96 MB on ARM64 (was 88 MB).
- Docker image on disk: 212 MB on AMD64 (was 201 MB) and 195 MB on ARM64 (was 184 MB).
- Update to download when only Flare changed: about 56 MB (was about 5 MB).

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
