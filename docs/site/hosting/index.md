---
description: Choose a home for Flare, understand what needs to persist, and plan a reliable deployment.
---

# Host Flare your way

Flare runs as a long-lived web application with PostgreSQL and either local files or S3-compatible object storage. A single Docker deployment is a good starting point for a personal instance, family server, or small team. You can add a custom domain, email, and single sign-on when you need them.

## Choose your deployment

| Your situation                                           | Start here                                                                          | You manage                                                         |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| You have a VPS, home server, or NAS that runs containers | [Docker Compose](/hosting/docker)                                                   | Server, database, disk, backups, and HTTPS                         |
| You prefer a managed application platform                | [Railway](/hosting/railway)                                                         | Service configuration, persistence, backups, and platform costs    |
| You already operate PostgreSQL and object storage        | [Docker](/hosting/docker) with [S3 storage](/hosting/storage#s3-compatible-storage) | App deployment and connections to your existing services           |
| You develop Flare or need a custom build                 | [Run from source](/hosting/docker#build-or-run-from-source)                         | Bun, dependencies, migrations, process management, and persistence |

## What runs where

```text
Browser / screenshot tool / API client
                 │ HTTPS
          Domain + reverse proxy
                 │ HTTP, private network
             Flare :3000
              /       \
       PostgreSQL     File storage
       accounts       local /app/uploads
       settings       or S3-compatible bucket
       file records
       background jobs
```

The database contains accounts, permissions, file metadata, folders, tags, short links, upload profiles, integration credentials, settings, and queued jobs. File storage holds the actual uploaded bytes, avatars, and favicon. **Both are required for recovery.** Saving one without the other is not a complete backup.

Flare also needs a writable temporary directory at `/app/tmp` in the official container. It holds a small file for each large upload in progress, with either kind of storage. Replacing the container ends these uploads; completed files live in your configured persistent storage.

## Before you launch

1. Decide your public address, such as `https://files.example.com`. Set it as `NEXTAUTH_URL` so generated links and authentication use the right origin.
2. Generate a stable authentication secret. Preserve it across redeployments and backups.
3. Choose storage. Local is simplest on one machine; S3 separates file capacity from the app disk.
4. Decide whether people can create accounts. Setup supports open registration or administrator-created accounts.
5. Plan a database-and-files backup before uploading anything irreplaceable.

Email is optional. A working Flare instance does not require SMTP, a domain-specific mail server, Redis, or a separate worker container. Background processing runs inside the application process.

## Capacity and availability

There is no universal minimum memory or CPU figure: image OCR, large uploads, concurrent previews, and source builds have different costs. Start with one instance, monitor memory, CPU, disk, and database connections, then adjust to your workload. [Disable background OCR](/admin/#general) if text extraction is unnecessary on a small machine. [Visual search](/admin/#visual-search) is off by default; turned on, it adds a separate process of about 350 MB while it indexes or searches, which stops after 5 idle minutes.

Keep sufficient local free space for temporary uploads as well as completed local files. An upload size limit is a per-file rule, not a disk reservation. User quotas do not protect you from every source of disk growth: roles with `quotas.bypass` or Administrator are exempt, and PostgreSQL, logs, temporary data, and backups also consume space.

### Multiple replicas and serverless hosts

Use a single application replica unless you have tested your complete upload workflow across replicas. Database-backed email and webhook deliveries use leases, but that does not make the entire application stateless. Settings, role, and account changes, per-account storage accounting, and claims on the mail, webhook, and storage-deletion queues are serialized with PostgreSQL locks, so those stay consistent across replicas that share one database. Chunk-upload metadata uses `/app/tmp`, and local parts wait in `/app/uploads/.parts`; some rate limits and OCR queues are process-local. S3 alone does not remove those constraints. A multi-replica design needs shared temporary storage or reliable upload affinity, consistent secrets, shared file access, coordinated changes, and workload-specific testing. Saved settings reach every replica on its next request, except storage settings, which need the other replicas restarted; see [how changes take effect](./configuration#how-changes-take-effect).

Hosts that suspend or terminate the process between requests are a poor fit for Flare's background work. A static web host can serve these documentation pages, but cannot run the Flare application itself.

## Your first successful deployment

You are ready when you can sign in, upload a file, open its share link in a signed-out browser, download the file, and still do all of that after recreating the app container. Continue with [first-run setup](/admin/setup), then [backups and upgrades](/hosting/maintenance).
