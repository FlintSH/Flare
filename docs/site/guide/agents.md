---
title: Connect an agent
description: Connect Claude, ChatGPT, Codex or another AI agent to your Flare account, decide what it may do, and switch agents on for your instance.
---

# Connect an agent

AI agents that support MCP, like Claude Code, Codex or ChatGPT, can find, read and upload files in your Flare account. An administrator has to [switch agents on for the instance](#switch-it-on-for-your-instance) first.

## Connect your agent

1. In **Profile → Integrations**, choose **New connection → AI agent**. If that isn't there, agents are still off, or your role doesn't have **Manage API tokens**.
2. Choose **Copy link** and ask your agent to add it as an MCP server. If it can't, **Manual setup** has the steps for each client.
3. [Check the request](#check-the-request-before-you-allow-it) that opens in your browser and choose **Allow**.

Claude on the web or desktop and ChatGPT connect from their makers' servers. For that your Flare needs a public HTTPS address, and Claude only reaches port 443. On Claude Team and Enterprise an Owner has to add the server. ChatGPT offers custom servers in Business, Enterprise and Edu workspaces, where an admin adds or allows them. An agent on your computer, like Codex or Cursor, only needs that computer to reach your Flare.

An agent that can't run commands, like Claude or ChatGPT in the browser, uploads at most 256 KB of text or 64 KB of anything else per file.

Packing or unpacking a large archive can take up to two minutes, but Codex gives up after 60 seconds unless you put `tool_timeout_sec = 180` under `[mcp_servers.flare]` in `~/.codex/config.toml`.

If the agent gets `404` or says there's no sign-in, the MCP server is off, the address isn't exactly the one Flare shows, or a proxy doesn't [pass on `/.well-known/`](../hosting/reverse-proxy#what-the-proxy-must-leave-alone). If you're writing a client yourself, read [MCP server](../api/mcp).

## Check the request before you allow it

Any program can call itself Codex, so go by **Returns to**. For an agent on your computer it says **this device** or **an app on this device**, and for one on the web the site you came from, such as `claude.ai`. If it says something else, or you weren't connecting an agent, choose **Cancel**.

<Screenshot src="/screenshots/connect-agent.webp" alt="The Connect an agent page, which asks whether Claude Code may connect and shows where it returns to, the account and the actions to allow." />

## What to allow

**Read only** and **Read and upload** can't change or delete what you have, but **Everything in my account** can. All three open your private files, and what an agent reads goes to whoever runs its model. To change this later, choose the agent under **Connections**.

If an agent should only see names and links, choose **Custom** and leave only **Read files** ticked. Even then it can search the text in your pictures, and what they show if [visual search](./library#text-in-images) is on.

An agent's uploads are public unless you've changed your [Default](./uploading#upload-settings-and-profiles) or ask for something else. That makes **Read and upload** enough to publish a private file, because the agent can read it and upload a copy that anyone with the link can open. A [token with private uploads](#use-a-token) prevents that.

::: warning Even Read only can export your account
Every choice except **Custom** lets an agent make a link that downloads your whole account, your email address included. The link works for 15 minutes without signing in. Your short links are in it, so an agent needs **Read short links** for that. To rule it out, choose **Custom** and leave that one out.
:::

A file can contain text that steers the agent reading it. Flare tells agents not to follow such text, but that only lowers the risk. An agent that reads other people's files shouldn't also be allowed to delete or share.

Deleted files are gone for good, because Flare has no trash. If your agent asks before it deletes something, don't turn that off.

With **Everything in my account**, an agent can also redirect your short links, and Flare doesn't record where they led before. It can cancel an expiry too, which can leave a file public that should have gone private. **Change account settings** lets it pick your avatar, which is public, change your vanity URL, which breaks links with the old one, and change the upload settings your other tools use. With **Everything in my account**, it can make what they upload later public or have it deleted after an hour.

If you tick **Manage invites**, the agent can make links that let whoever opens them join, even while registration is closed. Each one works once and for 7 days unless the agent asks for more. If your role has **Create users**, it can make one that never runs out.

## Use a token

Agents normally sign in through your browser. Use a token if you want to pick the end date, if an agent's uploads must never be public, or on a machine without a browser. Claude Code can sign in there too. Add Flare as **Manual setup** shows, run `claude mcp login flare --no-browser`, open the link on another device, and paste the address you end up at back into the terminal.

Choose **New connection → API token**, then tick **Agent access** and what the agent may do. The token ends after 90 days unless you choose otherwise.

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

An agent can't override the **Upload settings** or the profile you give its token. If they say **Private** and you leave out **Change sharing**, nothing it uploads is public.

As long as you leave these settings alone, archives it makes and files it unpacks are private, unless the agent picks a public profile of yours. Once you change one or pick a profile, they follow it too and are public unless it says **Private**.

## Disconnect an agent

Choose the agent under **Connections**, then **Disconnect**, or **Delete** if it uses a token. A new password and [several other changes](./account#what-a-change-signs-out-or-breaks) also disconnect agents that signed in, but not the ones with a token. If somebody got into your account, delete those tokens too.

What an agent made stays, so also look for invites, short links, public files and shared folders you didn't ask for.

An agent has to sign in again after 90 days without use, or 30 days after you allowed an administration action.

Links that an agent makes for uploads, downloads and exports work without signing in for up to 15 minutes. To stop one that got out, disconnect the agent or delete its token.

## Switch it on for your instance

With [administration](#administration) off, an agent reaches only the account of the person who connected it. Invites are the exception, because with **Manage invites** the agent of someone whose role has **Manage all invites** sees and revokes everyone's.

Turn on **Enable the MCP server** in **Settings → Access**, for which you need the **Security settings** permission. That alone connects nobody. Somebody still has to choose **Allow** or give an agent a token with **Agent access**, and on every call Flare checks what they and their role allow.

Agents have to reach Flare at exactly the **Server URL** shown there, because sign-in only works for that address and their upload and download links use it too. It comes from [`NEXTAUTH_URL`](../hosting/configuration#required). A proxy in front of Flare has to [pass on `/.well-known/`](../hosting/reverse-proxy#what-the-proxy-must-leave-alone).

### Who can connect agents

Every account can, because the **Everyone** role has **Manage API tokens** unless you changed that. Without this permission people can't create API tokens or set up screenshot tools either. If you take it away later, connected agents still work, but their owners no longer see the list with **Disconnect**.

To stop one person's agents, choose **Revoke sessions** for them under **Users**. Agents with a token still work after that. Only the owner can delete the token, but you can [take away the permissions it uses](../admin/roles#take-access-back). Switching the server off stops both kinds for everyone.

### What no agent can do

Not even an administrator's agent can change a password, a sign-in address, a second factor or single sign-on. It can't create API tokens or webhooks, read saved secrets, add custom CSS or HTML, change the mail server or turn these switches, and it can't give anyone **Administrator**, **Security settings** or **Email settings**.

### Administration

**Allow administration through MCP** is a second switch that only an **Administrator** can turn. With it on, people can allow an agent to manage accounts, roles, everyone's files and the instance's settings, as far as their own role does.

If you need it, give administration a connection of its own with only the permission the task takes. That connection ends after 30 days, a token after 90 at most, and you can't add these permissions to a connection or token you already have.

Even **View administration** shows the agent everyone's name and email address, and the names of their files in the audit log.

An account an agent creates has no password, so nobody can sign in to it until you set one. Have the agent make an invite instead.

When you switch administration off, every agent and token loses these permissions for good.

### What a misled agent can still do

A file, a name or an invite note can be written to mislead an agent. With the administration permissions you gave it, it can then do the following, and disconnecting it undoes none of that:

- delete accounts with all their files
- read, publish or delete anyone's files, private ones included
- give **Everyone** the permission **View all content**, which opens every private file to every member
- create accounts and invites, also with a role that manages users or opens everyone's files, or open registration
- send later uploads to another bucket, and then the files you have can't be opened until storage points back
- rewrite the sender, reply address, logo and text of account mail
- make every account verify its email address without a grace period, which locks out everyone who hasn't

## Switch it off, or see what agents did

When you turn off **Enable the MCP server**, every call, sign-in, upload link and download link gets `404` at once. Agents work again when it's back on, unless they expired in the meantime. An agent's token still works on the [REST API](../api/) until it expires or its owner deletes it.

There's no list of everyone's agents. In the [audit log](../admin/audit), the category `authentication` shows who signed an agent in, `tokens` who made a token, and `mcp` every call, refused ones too. Your proxy's log doesn't show calls that a permission or limit refused, because Flare answers them with `200`.

If you see **Oauth token** marked **Denied**, an old credential was used again and Flare ended that connection. It may have been a stolen copy, so ask the account's owner.
