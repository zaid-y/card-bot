# Card Bot

Helps admins enforce the rules: yellow cards, red cards, bans and DMs, for several members at once.

There is no website to try: the bot runs inside a Discord server. Follow the setup below to add it to your own server.

## Setup (one time)

1. Go to https://discord.com/developers/applications and click **New Application**.
2. On the **Bot** tab, click **Reset Token** and copy the token. Keep it secret.
3. Open **OAuth2 → URL Generator** and tick these:
   - Scopes: `bot` and `applications.commands`
   - Permissions: **Ban Members**, **Kick Members**, **Moderate Members**, **Send Messages**

   Open the URL it gives you and invite the bot to your server.
4. In Discord, go to **Server Settings → Roles** and drag the bot's role **above** your members' roles. Otherwise Discord won't let it ban, kick or time them out.
5. In Discord, turn on **User Settings → Advanced → Developer Mode**. Then right-click your server and choose **Copy Server ID**.
6. Copy `.env.example` to `.env` and fill in:
   ```
   DISCORD_TOKEN=your token
   GUILD_ID=your server id
   ```
7. Install and start the bot (needs Node 20 or newer):
   ```
   npm install
   npm start
   ```

The bot only works while it's running. To keep it online 24/7, run it on a server or a hosting service.

### Auto start and stop on this PC (Windows)

Run `powershell -ExecutionPolicy Bypass -File setup-autostart.ps1` once. It sets up two tasks:
- **Card Bot** starts the bot hidden when you sign in. Its output goes to `bot.log`.
- **Card Bot Stop** runs when Windows shuts down or restarts, so the bot posts its offline message and hides the trap channel.

To stop it yourself, run `npm run stop`. To start it again, run `Start-ScheduledTask 'Card Bot'` or sign out and back in. Don't use `npm start` while the task is running, or two bots will run at once. To remove the tasks, add `-Remove` to the setup command. Sleep isn't a shutdown: the bot goes offline without a message.

## Commands (only members with Ban Members permission see them)

To target several members at once, type `@name` for each one in the `users` box, for example `@sam @alex`.

| Command | What it does |
|---|---|
| `/yellow users reason` | 1st and 2nd time: 🟡 yellow star + DM. 3rd: 🔴 red star + timeout. 4th: 🟢 green star + ban. Before a red star the bot asks you how long the timeout is (5 minutes to 28 days). |
| `/red users reason` | Gives the 🔴 red star and a timeout (the bot asks you how long first). The next `/yellow` gives green. |
| `/green users reason` | Gives the 🟢 green star card, DMs each member, then bans them. |
| `/suspect users reason` | Gives the 🩷 pink star (suspect) and DMs them. |
| `/dm users message` | Sends each member a message from the admins. |
| `/cards user` | Shows which step (out of 4) a member is on. |
| `/clearcards user` | Resets the count and removes all star roles, including pink. |
| `/settings` | Shows or changes the star roles and channels. |

**First time:** run `/settings` and pick your 4 star roles (`yellow_role`, `red_role`, `green_role`, `suspect_role`). The bot's role needs the **Manage Roles** permission and must sit above those star roles.

All DMs and messages are in Thai. Settings are saved in `config.json`, and yellow counts are saved in `cards.json`.

After every command, you get a private report showing who it worked for and whose DMs were closed.
