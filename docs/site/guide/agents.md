---
title: Connect an agent
description: Connect Claude, ChatGPT, Codex or another AI agent to your Flare account, decide what it may do, and switch agents on for your instance.
---

# Connect an agent

Claude Code, Codex, ChatGPT and other AI agents that support MCP can find, read and upload files in your Flare account. An administrator has to [switch this on for the instance](#switch-it-on-for-your-instance) first.

## Connect your agent

1. In **Profile → Integrations**, choose **New connection → AI agent**. If that isn't there, ask an administrator: agents are still off, or your role doesn't have **Manage API tokens**.
2. Choose **Copy link** and ask your agent to add it as an MCP server. If it can't, **Manual setup** has the steps for your client. In the ChatGPT desktop app, use **Settings → MCP servers** instead.
3. A request opens in your browser. [Check it](#check-the-request-before-you-allow-it), then choose **Allow**.

An agent on your computer, like Claude Code, Codex, Cursor or the ChatGPT desktop app, works if you can open your Flare there. Claude on the web or desktop and ChatGPT on the web connect from the cloud and need a bit more:

| You use                      | What it needs                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Claude on the web or desktop | A public HTTPS address on port 443. On Team and Enterprise, an Owner has to add the server.                                          |
| ChatGPT on the web           | A public HTTPS address. Custom servers are available in Business, Enterprise and Edu workspaces, where an admin adds or allows them. |

An agent that can't run commands, like Claude or ChatGPT in the browser, can only upload small files: up to 256 KB of text or 64 KB of anything else. One that can run commands uploads files as large as [your limit](./uploading#size-and-quota), even through a proxy like Cloudflare that only lets 100 MB through at a time.

If your agent gets a `404` or says there's no sign-in, check that the MCP server is on and that the agent has exactly the address Flare shows. If both are right, the proxy in front of Flare probably doesn't [pass on `/.well-known/`](../hosting/reverse-proxy#what-the-proxy-must-leave-alone).

If Codex gives up after 60 seconds while Flare packs or unpacks a large archive, put `tool_timeout_sec = 180` under `[mcp_servers.flare]` in `~/.codex/config.toml`.

## Check the request before you allow it

Any program can call itself Codex, so don't go by the name. Look at **Returns to**. For an agent on your computer it says **this device** or **an app on this device**. For one on the web it's the site you came from, like `claude.ai`, which you'll also see with the Claude desktop app. If you see something else, or you weren't connecting an agent, choose **Cancel**.

<Screenshot src="/screenshots/connect-agent.webp" alt="The Connect an agent page. The agent is Claude Code, it returns to this device, and Read and upload is selected." />

## What to allow

**Read and upload** is enough to find your files and upload new ones. With that or **Read only**, an agent can't change or delete anything you have. With **Everything in my account** it can, and a deleted file is gone for good: Flare has no trash. If your agent asks before it deletes something, don't turn that off.

| You choose                   | What the agent can do                                                      |
| ---------------------------- | -------------------------------------------------------------------------- |
| **Read only**                | Open all your files, the private ones too, and download your whole account |
| **Read and upload**          | The same, and upload files                                                 |
| **Everything in my account** | The same, and change, share and delete what you have                       |
| **Custom**                   | What you tick                                                              |

What an agent reads goes to whoever runs its model. If yours should only see names and links, choose **Custom** and leave only **Read files** ticked. Despite the name, that only lets it open your public files. It can still search the text in your pictures, and what they show if [visual search](./library#text-in-images) is on. You can change all of this later under **Connections**.

The agent's uploads are public, unless you've changed your [default upload settings](./uploading#upload-settings-and-profiles) or ask for something else. With **Read and upload** it could even publish a private file, by opening it and uploading a copy that anyone with the link can see. A [token with private uploads](#use-a-token) prevents that.

::: warning Even Read only can export your account
With any of the first three choices, an agent can make a link that works for 15 minutes and lets anyone download your whole account, including your email address. To prevent that, choose **Custom** and untick **Read short links**: the export doesn't work without it.
:::

Somebody can hide instructions for your agent in a file. Flare tells agents not to follow them, but that only lowers the risk. If your agent reads files from other people, choose **Custom** and leave only **Read files** and **Read file contents** ticked. If it has to upload too, use a [token with private uploads](#use-a-token), without **Read short links** or anything that deletes or shares.

With **Everything in my account**, the agent can also do things you may not think of:

- change your upload settings, so what you upload with ShareX next week could be public or deleted after an hour
- make one of your pictures your avatar, which anyone can see
- change your vanity URL, which breaks the links with the old one
- cancel an expiry, so a file that should have gone private stays public
- point your short links somewhere else (Flare doesn't record where they led before)

To rule out the first three, choose **Custom** without **Change account settings**.

If you tick **Manage invites**, the agent can make links that let people join your Flare, even while registration is closed. With **Create users** in your role, it can make one that never expires.

## Use a token

With a token you decide when the agent's access ends, and you can make sure its uploads are never public. It also works on a machine without a browser. Claude Code doesn't need a token there: add Flare as **Manual setup** shows, run `claude mcp login flare --no-browser`, open the link on another device, and paste the address you end up at back into the terminal.

Choose **New connection → API token**, then tick **Agent access** and what the agent may do. The token ends after 90 days if you don't choose anything else.

For Claude Code:

```sh
claude mcp add --transport http flare https://files.example.com/api/mcp --header "Authorization: Bearer flr_YOUR_TOKEN"
```

For Codex, which reads `FLARE_TOKEN` every time it starts:

```sh
export FLARE_TOKEN=flr_YOUR_TOKEN
codex mcp add flare --url https://files.example.com/api/mcp --bearer-token-env-var FLARE_TOKEN
```

Any other client works if you can give it the header `Authorization: Bearer flr_YOUR_TOKEN`. The token is a key to your account, so never commit the file it's in.

To keep all of the agent's uploads private, set the token's **Upload settings** or its profile to **Private** and leave out **Change sharing**.

Archives the agent makes and files it unpacks are private and never expire, unless it picks one of your profiles for them. Once the token has upload settings or a profile, even if you only set a folder, they can be public or expire like its other uploads.

## Disconnect an agent

Choose the agent under **Connections**, then **Disconnect** (or **Delete**, if it uses a token).

That doesn't undo what the agent did. If you aren't sure what that was, go through your upload settings, invites, short links, public files and shared folders. An administrator can see in the [audit log](../admin/audit) what it deleted.

If somebody got into your account, follow [these steps](./account#a-stolen-device-or-a-sign-in-you-don-t-know). A new password alone doesn't stop an agent with a token.

The links an agent makes for uploads, downloads and exports work for up to 15 minutes without signing in. To stop one that got out, disconnect the agent or delete its token.

## Switch it on for your instance

Turn on **Enable the MCP server** in **Settings → Access** (you need the **Security settings** permission). Agents can only sign in with exactly the **Server URL** you see there. If it's wrong, correct [`NEXTAUTH_URL`](../hosting/configuration#required).

An agent can only do what the user who connected it has ticked, and only as far as their role goes. It stays in that user's account, unless you also switch on [administration](#administration). Invites are the exception: if the user's role has **Manage all invites** and they tick **Manage invites**, the agent can see and revoke everyone's.

### Who can connect agents

Everyone with an account can. If you don't want that, take **Manage API tokens** away from the **Everyone** role. People then can't create API tokens or set up screenshot tools either. Agents they've already connected go on working, and they can't even disconnect those anymore.

To stop one person's agents, choose **Revoke sessions** for them under **Users**. That doesn't stop [agents with a token](../admin/roles#take-access-back).

### What no agent can do

Even an administrator's agent can't:

- change anyone's password, email address, second factor or passkeys, or the single sign-on settings
- manage API tokens, webhooks or screenshot tools, or read saved secrets
- add custom CSS or HTML, change the mail server, or turn either MCP switch on or off
- give anyone **Administrator**, **Security settings** or **Email settings**

### Administration

An agent can also manage accounts, roles, settings and everyone's files for you, as far as your role goes. An **Administrator** has to turn on **Allow administration through MCP** for that.

Then connect the agent again and tick these permissions under **Custom**. You can't add them to a connection or token you already have. After 30 days you'll have to do it again (a token lasts up to 90). If you ever switch administration off, every agent and token loses these permissions for good.

Even if you only tick **View administration**, the agent sees everyone's name and email address, and the names of their files in the audit log.

To add people, have it make invites. An account it creates has no password, so nobody can sign in to it until you set one.

### What can go wrong {#what-a-misled-agent-can-still-do}

An agent that follows instructions hidden in a file, a name or an invite note does so with every administration permission you gave it, and disconnecting it won't undo the damage. At worst it could:

- delete accounts with all their files
- read, publish or delete anyone's files, private ones included
- open every private file to every member, by giving **Everyone** the permission **View all content**
- let strangers in, by opening registration or making invites, even invites for a role that can manage users or open everyone's files
- send new uploads to another bucket, and nobody can open the files you have until you change it back
- lock out everyone who hasn't verified their email address, by requiring a verified one without a grace period
- rewrite the sender, reply address, logo and text of account mail

## Switch it off, or see what agents did

Turn off **Enable the MCP server** and every call, sign-in, upload link and download link gets a `404` at once, until you turn it back on. An agent's token still works on the [REST API](../api/) until it expires or its owner deletes it.

There's no list of everyone's agents. In the [audit log](../admin/audit), the category `authentication` shows who signed an agent in, `tokens` who made a token, and `mcp` every call, even the refused ones.

If you see **Oauth token** marked **Denied**, an old credential was used again and Flare ended that connection. It may have been a stolen copy, so ask the account's owner.
