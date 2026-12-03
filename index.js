const fs = require('node:fs');
const path = require('node:path');
const { Client, GatewayIntentBits, SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ChannelType, Partials, AuditLogEvent, EmbedBuilder,
  ActionRowBuilder, StringSelectMenuBuilder, ComponentType } = require('discord.js');
const { parseUsers, addYellow, LADDER } = require('./logic');

const CONFIG_FILE = path.join(__dirname, 'config.json');
const CARDS_FILE = path.join(__dirname, 'cards.json');

// Missing file -> default; a broken file throws instead of being silently overwritten.
function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
// shortcut: rewrites the whole file on every change, fine for one server; move to SQLite if it grows big.
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));

const config = { roles: {}, announceChannel: null, trapChannel: null, deleteLogChannel: null, statusChannel: null, commandLogChannel: null, statusDmUsers: [], cardDmUsers: [], trapExempt: [], ...load(CONFIG_FILE, {}) };
const cards = load(CARDS_FILE, {}); // { guildId: { userId: yellowCount } }

// Writes only the given keys on top of what's on disk now, so hand edits to config.json made
// while the bot runs are not overwritten by the bot's older copy in memory.
function updateConfig(patch) {
  Object.assign(config, patch);
  save(CONFIG_FILE, { ...load(CONFIG_FILE, {}), ...patch });
}

// ---- Thai text ----
const STAR = { yellow: '🟡 ดาวเหลือง', red: '🔴 ดาวแดง', green: '🟢 ดาวเขียว', suspect: '🩷 ดาวชมพู' };
const COLOR = { yellow: 0xf1c40f, red: 0xe74c3c, green: 0x2ecc71, suspect: 0xff69b4, ban: 0x992d22 };
// Red-star time out lengths the admin picks from, in minutes (Discord allows up to 28 days).
const TIMEOUTS = [[5, '5 นาที'], [10, '10 นาที'], [30, '30 นาที'], [60, '1 ชั่วโมง'], [180, '3 ชั่วโมง'], [360, '6 ชั่วโมง'],
  [720, '12 ชั่วโมง'], [1440, '1 วัน'], [4320, '3 วัน'], [10080, '7 วัน'], [20160, '14 วัน'], [40320, '28 วัน']];
const minutesText = (m) => TIMEOUTS.find(([v]) => v === m)?.[1] ?? `${m} นาที`;
const actionText = (a, minutes) => ({ ban: 'แบน', timeout: `หมดเวลา (time out) ${minutesText(minutes)}` })[a];

// ---- Slash commands ----
const users = (o) => o.setName('users').setDescription('แท็กสมาชิกหนึ่งคนหรือหลายคน: @a @b @c').setRequired(true);
const reason = (o) => o.setName('reason').setDescription('ทำผิดกฎข้อไหน').setRequired(true);
const user = (o) => o.setName('user').setDescription('สมาชิก').setRequired(true);
const victims = (o) => o.setName('victims').setDescription('ผู้ถูกกระทำ เช่น @a & @b (ไม่บังคับ)');
const roleOpt = (name, desc) => (o) => o.setName(name).setDescription(desc);

const commands = [
  new SlashCommandBuilder().setName('yellow').setDescription('ให้ดาวเหลือง (ครั้งที่ 1-2 = ดาวเหลือง, 3 = ดาวแดง, 4 = ดาวเขียว)').addStringOption(users).addStringOption(reason).addStringOption(victims),
  new SlashCommandBuilder().setName('red').setDescription('ให้ดาวแดงทันที (time out)').addStringOption(users).addStringOption(reason).addStringOption(victims),
  new SlashCommandBuilder().setName('green').setDescription('ให้ดาวเขียว + แบนทันที').addStringOption(users).addStringOption(reason).addStringOption(victims),
  new SlashCommandBuilder().setName('suspect').setDescription('ให้ดาวชมพู (ผู้ต้องสงสัย)').addStringOption(users).addStringOption(reason).addStringOption(victims),
  new SlashCommandBuilder().setName('dm').setDescription('ส่งข้อความจากแอดมิน').addStringOption(users)
    .addStringOption((o) => o.setName('message').setDescription('ข้อความที่จะส่ง').setRequired(true)),
  new SlashCommandBuilder().setName('cards').setDescription('ดูจำนวนดาวเหลืองของสมาชิก').addUserOption(user),
  new SlashCommandBuilder().setName('clearcards').setDescription('ล้างดาวทั้งหมดของสมาชิก (รวมดาวชมพู)').addUserOption(user),
  new SlashCommandBuilder().setName('settings').setDescription('ดูหรือเปลี่ยนการตั้งค่า')
    .addRoleOption(roleOpt('yellow_role', 'ยศดาวเหลือง'))
    .addRoleOption(roleOpt('red_role', 'ยศดาวแดง'))
    .addRoleOption(roleOpt('green_role', 'ยศดาวเขียว'))
    .addRoleOption(roleOpt('suspect_role', 'ยศดาวชมพู (ผู้ต้องสงสัย)'))
    .addChannelOption((o) => o.setName('announce_channel').setDescription('ช่องประกาศโทษ').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('trap_channel').setDescription('ช่องห้ามพิมพ์: ใครพิมพ์โดนแบนทันที').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('delete_log_channel').setDescription('ช่องบันทึกข้อความที่ถูกลบ').addChannelTypes(ChannelType.GuildText))
    .addChannelOption((o) => o.setName('status_channel').setDescription('ช่องแจ้งบอทออนไลน์/ออฟไลน์').addChannelTypes(ChannelType.GuildText))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild), // stricter: settings decide which roles the bot hands out
].map((c) => (c.default_member_permissions === undefined ? c.setDefaultMemberPermissions(PermissionFlagsBits.BanMembers) : c).toJSON()); // only admins/mods see them

// A star role must never carry power, or a mod could hand it to an alt through the bot.
const DANGEROUS = [PermissionFlagsBits.Administrator, PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.BanMembers, PermissionFlagsBits.KickMembers, PermissionFlagsBits.ModerateMembers];
function badStarRole(i, r) {
  if (r.managed || r.id === i.guild.id) return 'เป็นยศของบอทหรือ @everyone';
  if (r.permissions.any(DANGEROUS)) return 'ยศนี้มีสิทธิ์ผู้ดูแล';
  if (i.guild.ownerId !== i.user.id && i.member.roles.highest.comparePositionTo(r) <= 0) return 'ยศนี้สูงกว่าหรือเท่ากับยศของคุณ';
  return null;
}

// ---- Helpers ----
const sendDm = (member, content) => member.send(content).then(() => true, () => false);

function canDo(member, action) {
  return { ban: member.bannable, timeout: member.moderatable }[action];
}

function punish(member, action, why, minutes) {
  if (action === 'ban') return member.ban({ reason: why });
  return member.timeout(minutes * 60_000, why);
}

// Asks the admin (in their private reply) how long the red-star time out is. Returns minutes, or null if they didn't pick in time.
async function askTimeout(i) {
  const menu = new StringSelectMenuBuilder().setCustomId('timeout').setPlaceholder('เลือกเวลา time out')
    .addOptions(TIMEOUTS.map(([m, t]) => ({ label: t, value: String(m) })));
  const msg = await i.editReply({ content: '🔴 มีคนจะได้ดาวแดง: จะ time out นานเท่าไหร่? (เลือกภายใน 60 วินาที)', components: [new ActionRowBuilder().addComponents(menu)] });
  const pick = await msg.awaitMessageComponent({ componentType: ComponentType.StringSelect, filter: (c) => c.user.id === i.user.id, time: 60_000 }).catch(() => null);
  if (!pick) return null;
  const minutes = Number(pick.values[0]);
  await pick.update({ content: `⏳ time out ${minutesText(minutes)}...`, components: [] });
  return minutes;
}

// Gives the star role; ladder stars replace each other, the pink star is added on top. Returns a warning or ''.
async function giveStarRole(member, stage) {
  const roleId = config.roles[stage];
  if (!roleId) return ` (⚠️ ยังไม่ได้ตั้งยศ${STAR[stage]} ใช้ /settings)`;
  const role = member.guild.roles.cache.get(roleId);
  if (!role) return ` (⚠️ ไม่พบยศ${STAR[stage]} ตั้งใหม่ใน /settings)`;
  if (role.permissions.any(DANGEROUS)) return ` (⚠️ ไม่ให้ยศ${STAR[stage]} เพราะยศนี้มีสิทธิ์ผู้ดูแล)`;
  try {
    const others = stage === 'suspect' ? [] : LADDER.filter((s) => s !== stage).map((s) => config.roles[s]).filter(Boolean);
    if (others.length) await member.roles.remove(others);
    await member.roles.add(roleId);
    return '';
  } catch (e) { return ` (⚠️ ให้ยศไม่ได้: ${e.message})`; }
}

// The warning card used both in DMs and in the announce channel.
// avatar: the offender's profile picture; the server icon when there's none (e.g. several people on one card).
function warnCard(guild, { names, offense, color, roleId, reason, victims, avatar }) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(`ตักเตือน ${names}`.slice(0, 256))
    .setDescription(['## ความผิด', `➡ ${offense}${roleId ? ` <@&${roleId}>` : ''}`, '## สาเหตุ', `➡ ${reason}`,
      '## ผู้ถูกกระทำ', `➡ ${victims || '-'}`].join('\n').slice(0, 4096))
    .setThumbnail(avatar ?? guild.iconURL())
    .setFooter({ text: guild.name })
    .setTimestamp();
}

// Posts to the announce channel (or the fallback). Returns true on success.
async function announce(guild, fallback, payload) {
  const channel = (config.announceChannel && await guild.channels.fetch(config.announceChannel).catch(() => null)) || fallback;
  // Users get pinged; roles and @everyone never do (pinging a star role would ping everyone wearing it).
  const ok = await channel.send({ ...payload, allowedMentions: { parse: ['users'] } }).then(() => true, () => false);
  // The same card goes to the cardDmUsers' DMs, never pinging anyone.
  await Promise.all(config.cardDmUsers.map((id) => guild.client.users.fetch(id)
    .then((u) => u.send({ ...payload, allowedMentions: { parse: [] } }))
    .catch((e) => console.error(`Card DM to ${id} failed:`, e.message))));
  return ok;
}

// Handles one member for /yellow /red /green /suspect /dm. Returns [line for the admin, public line or null].
async function handleOne(i, cmd, id, text, minutes) {
  if (id === i.user.id || id === i.client.user.id) return [`❌ <@${id}>: ใช้กับตัวเองหรือบอทไม่ได้`, null];
  const member = await i.guild.members.fetch(id).catch(() => null);
  if (!member) return [`❌ <@${id}>: ไม่ได้อยู่ในเซิร์ฟเวอร์นี้`, null];
  // The bot's role outranks everyone, so stop mods from using it on people ranked at or above them.
  if (cmd !== 'dm' && i.guild.ownerId !== i.user.id && i.member.roles.highest.comparePositionTo(member.roles.highest) <= 0)
    return [`❌ <@${id}>: ยศของเขาเท่ากับหรือสูงกว่าคุณ`, null];

  if (cmd === 'dm') {
    const ok = await sendDm(member, `📩 **ข้อความจากแอดมินเซิร์ฟเวอร์ ${i.guild.name}:**\n${text}`);
    return [ok ? `✅ <@${id}>: ส่งข้อความแล้ว` : `⚠️ <@${id}>: ส่ง DM ไม่ได้ (เขาปิด DM ไว้)`, null];
  }

  const guildCards = (cards[i.guildId] ??= {});
  let stage, step = null, action = null, newCount = guildCards[id] ?? 0;
  if (cmd === 'yellow') ({ stage, step, count: newCount } = addYellow(newCount));
  else if (cmd === 'red') { stage = 'red'; step = 3; newCount = 3; } // next yellow gives green
  else if (cmd === 'green') { stage = 'green'; step = 4; newCount = 0; }
  else stage = 'suspect';
  if (stage === 'red') action = 'timeout';
  if (stage === 'green') action = 'ban'; // green always bans, from /green or from yellows
  // The time out length was picked before red was known for sure (cards can change meanwhile): stop rather than guess.
  if (action === 'timeout' && !minutes) return [`❌ <@${id}>: ไม่ได้เลือกเวลา time out ลองใหม่อีกครั้ง`, null];

  const label = STAR[stage] + (step ? ` (${step}/4)` : ' (ผู้ต้องสงสัย)') + (action ? ` → ${actionText(action, minutes)}` : '');

  // Check before DMing, so nobody is told they're punished when the bot can't do it.
  if (action && !canDo(member, action)) return [`❌ <@${id}>: บอททำ "${actionText(action, minutes)}" ไม่ได้ (ยศของเขาสูงกว่าบอท หรือเป็นแอดมิน)`, null];

  // DM first: after a ban the bot usually can't reach them anymore.
  const color = COLOR[stage];
  const card = warnCard(i.guild, { names: member.displayName, offense: label, color, reason: text, victims: i.options.getString('victims'), avatar: member.displayAvatarURL() });
  const dmOk = await sendDm(member, { embeds: [card] });

  // Roles are pointless once someone is banned.
  const roleWarn = stage && action !== 'ban' ? await giveStarRole(member, stage) : '';
  if (action) {
    try { await punish(member, action, text, minutes); }
    catch (e) { return [`❌ <@${id}>: ${actionText(action, minutes)} ไม่สำเร็จ: ${e.message}`, null]; }
  }
  if (cmd !== 'suspect') {
    if (newCount) guildCards[id] = newCount; else delete guildCards[id];
    save(CARDS_FILE, cards);
  }

  return [`✅ <@${id}>: ${label}${dmOk ? '' : ' (⚠️ ส่ง DM ไม่ได้)'}${roleWarn}`,
    { id, name: member.displayName, offense: label, color, roleId: config.roles[stage], avatar: member.displayAvatarURL() }];
}

async function handle(i) {
  const cmd = i.commandName;
  const ephemeral = { flags: MessageFlags.Ephemeral };
  // Server admins can loosen command visibility in Integrations settings; re-check here.
  if (!i.memberPermissions.has(PermissionFlagsBits.BanMembers)) return i.reply({ ...ephemeral, content: '❌ คุณต้องมีสิทธิ์ Ban Members' });

  if (cmd === 'settings') {
    if (!i.memberPermissions.has(PermissionFlagsBits.ManageGuild)) return i.reply({ ...ephemeral, content: '❌ ต้องมีสิทธิ์ Manage Server' });
    for (const s of [...LADDER, 'suspect']) {
      const r = i.options.getRole(`${s}_role`);
      const why = r && badStarRole(i, r);
      if (why) return i.reply({ ...ephemeral, content: `❌ ใช้ <@&${r.id}> เป็น${STAR[s]}ไม่ได้: ${why}` });
    }
    const patch = {};
    for (const [opt, key] of [['announce_channel', 'announceChannel'], ['trap_channel', 'trapChannel'],
      ['delete_log_channel', 'deleteLogChannel'], ['status_channel', 'statusChannel']]) {
      const ch = i.options.getChannel(opt);
      if (ch) patch[key] = ch.id;
    }
    const roles = { ...config.roles };
    for (const s of [...LADDER, 'suspect']) {
      const r = i.options.getRole(`${s}_role`);
      if (r) { roles[s] = r.id; patch.roles = roles; }
    }
    if (Object.keys(patch).length) updateConfig(patch);
    const roleLine = (s) => `${STAR[s]}: ${config.roles[s] ? `<@&${config.roles[s]}>` : 'ยังไม่ได้ตั้ง'}`;
    return i.reply({ ...ephemeral, content: [
      '⚙️ ดาวเขียว = **แบน** · ดาวแดง = **time out (เลือกเวลาทุกครั้ง)**',
      `📢 ช่องประกาศ: ${config.announceChannel ? `<#${config.announceChannel}>` : 'ช่องที่ใช้คำสั่ง'}`,
      `🪤 ช่องห้ามพิมพ์: ${config.trapChannel ? `<#${config.trapChannel}>` : 'ยังไม่ได้ตั้ง'}`,
      `🗑️ ช่องบันทึกข้อความที่ถูกลบ: ${config.deleteLogChannel ? `<#${config.deleteLogChannel}>` : 'ยังไม่ได้ตั้ง'}`,
      `📶 ช่องแจ้งสถานะบอท: ${config.statusChannel ? `<#${config.statusChannel}>` : 'ยังไม่ได้ตั้ง'}`,
      ...[...LADDER, 'suspect'].map(roleLine),
    ].join('\n') });
  }
  if (cmd === 'cards') {
    const id = i.options.getUser('user').id;
    return i.reply({ ...ephemeral, content: `<@${id}> อยู่ขั้นดาวที่ **${cards[i.guildId]?.[id] ?? 0}/4**` });
  }
  if (cmd === 'clearcards') {
    const id = i.options.getUser('user').id;
    if (id === i.user.id) return i.reply({ ...ephemeral, content: '❌ ล้างดาวของตัวเองไม่ได้' });
    const member = await i.guild.members.fetch(id).catch(() => null);
    // Same rank rule as the punish commands: no clearing people ranked at or above you.
    if (member && i.guild.ownerId !== i.user.id && i.member.roles.highest.comparePositionTo(member.roles.highest) <= 0)
      return i.reply({ ...ephemeral, content: `❌ <@${id}>: ยศของเขาเท่ากับหรือสูงกว่าคุณ` });
    delete cards[i.guildId]?.[id];
    save(CARDS_FILE, cards);
    const roleIds = Object.values(config.roles).filter(Boolean);
    let warn = '';
    if (member && roleIds.length) await member.roles.remove(roleIds).catch((e) => { warn = ` (⚠️ ลบยศไม่ได้: ${e.message})`; });
    return i.reply({ ...ephemeral, content: `🧹 ล้างดาวของ <@${id}> แล้ว${warn}` });
  }

  // /yellow /red /green /suspect /dm — can take many members at once
  await i.deferReply(ephemeral);
  const ids = parseUsers(i.options.getString('users'));
  if (!ids.length) return i.editReply('ไม่พบสมาชิก พิมพ์ `@ชื่อ` แล้วเลือกจากรายการ');
  const text = i.options.getString(cmd === 'dm' ? 'message' : 'reason');

  // Red star (from /red, or a /yellow that reaches red): ask how long the time out is first.
  let minutes = null;
  if (cmd === 'red' || (cmd === 'yellow' && ids.some((id) => addYellow(cards[i.guildId]?.[id] ?? 0).stage === 'red'))) {
    minutes = await askTimeout(i);
    if (!minutes) return i.editReply({ content: '⌛ ไม่ได้เลือกเวลา time out: ยกเลิกแล้ว ไม่มีใครได้ดาว', components: [] });
  }

  const adminLines = [], groups = new Map(); // offense -> { color, roleId, ids, names }
  for (const id of ids) { // one at a time to stay inside Discord's rate limits
    const [a, p] = await handleOne(i, cmd, id, text, minutes);
    adminLines.push(a);
    if (p) {
      if (!groups.has(p.offense)) groups.set(p.offense, { color: p.color, roleId: p.roleId, ids: [], names: [], avatars: [] });
      const g = groups.get(p.offense);
      g.ids.push(p.id);
      g.names.push(p.name);
      g.avatars.push(p.avatar);
    }
  }
  if (groups.size) {
    const victims = i.options.getString('victims');
    // One card per star (people in one command can land on different stars); mentions above them ping the offenders.
    const embeds = [...groups].map(([offense, g]) =>
      warnCard(i.guild, { names: g.names.join(', '), offense, color: g.color, roleId: g.roleId, reason: text, victims, avatar: g.avatars.length === 1 ? g.avatars[0] : null }));
    const content = [...groups.values()].flatMap((g) => g.ids).map((id) => `<@${id}>`).join(' ').slice(0, 2000);
    if (!(await announce(i.guild, i.channel, { content, embeds }))) adminLines.push('⚠️ โพสต์ประกาศไม่ได้');
  }
  await i.editReply(adminLines.join('\n').slice(0, 2000));
}

// ---- Start ----
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Message], // so deletes of messages sent before the bot started are still reported
});

// Audit log entries for deletes are merged (same mod + same author + same channel bumps a count),
// so remember each entry's count and treat a rise as a new delete.
const seenDeleteCounts = new Map();
async function whoDeleted(msg) {
  const logs = await msg.guild.fetchAuditLogs({ type: AuditLogEvent.MessageDelete, limit: 10 }).catch(() => null);
  if (!logs) return 'ไม่ทราบ (บอทไม่มีสิทธิ์ View Audit Log)';
  let found = null;
  for (const e of logs.entries.values()) {
    const prev = seenDeleteCounts.get(e.id);
    seenDeleteCounts.set(e.id, e.extra.count);
    const isThis = e.targetId === msg.author?.id && e.extra.channel.id === msg.channelId
      && (prev === undefined ? Date.now() - e.createdTimestamp < 5000 : e.extra.count > prev);
    if (isThis && !found) found = e.executorId;
  }
  return found ? `<@${found}>` : 'เจ้าของข้อความลบเอง';
}

// Discord deletes a message's files along with it, so keep a copy of each file when it's posted.
// shortcut: kept in memory only, so files posted before the last restart can't be shown; fine for one server.
const FILE_LIMIT = 10 * 1024 * 1024; // a bot can upload 10 MB per message on a server without boosts
const CACHE_LIMIT = 150 * 1024 * 1024; // oldest files are dropped past this, to keep RAM use small
const INFLIGHT_LIMIT = 50 * 1024 * 1024; // downloads running at once, so an upload flood can't fill RAM
const fileCache = new Map(); // messageId -> [{ id, name, attachment: Buffer }], oldest first
let cacheBytes = 0, inflightBytes = 0;
const deletedWhileDownloading = new Set();
const dropCached = (id) => { for (const f of fileCache.get(id) ?? []) cacheBytes -= f.attachment.length; fileCache.delete(id); };

client.on('messageCreate', async (msg) => {
  if (!config.deleteLogChannel || !msg.inGuild() || msg.author.bot || !msg.attachments.size || msg.channelId === config.deleteLogChannel) return;
  const files = [];
  let size = 0;
  for (const a of msg.attachments.values()) {
    if (size + a.size > FILE_LIMIT) continue; // over the upload limit: listed by name only
    if (inflightBytes + a.size > INFLIGHT_LIMIT) break;
    inflightBytes += a.size; // reserved before downloading
    try {
      const res = await fetch(a.url);
      if (!res.ok) continue;
      const attachment = Buffer.from(await res.arrayBuffer());
      if (attachment.length > FILE_LIMIT) continue;
      files.push({ id: a.id, name: a.name, attachment });
      size += attachment.length;
    } catch { /* download failed: listed by name only */ } finally { inflightBytes -= a.size; }
  }
  // Deleted before the download finished: the delete log already went out, so don't keep it.
  if (deletedWhileDownloading.delete(msg.id) || !files.length) return;
  fileCache.set(msg.id, files);
  cacheBytes += size;
  while (cacheBytes > CACHE_LIMIT) dropCached(fileCache.keys().next().value);
});
client.on('messageDeleteBulk', (msgs) => { for (const id of msgs.keys()) dropCached(id); });

client.on('messageDelete', async (msg) => {
  if (!config.deleteLogChannel || !msg.inGuild() || msg.channelId === config.deleteLogChannel || msg.author?.bot) return;
  const logChannel = await msg.guild.channels.fetch(config.deleteLogChannel).catch(() => null);
  if (!logChannel) return;
  await new Promise((r) => setTimeout(r, 1500)); // the audit log entry shows up a moment after the delete
  const lines = [`🗑️ **ข้อความถูกลบ** ใน <#${msg.channelId}>`];
  if (msg.partial) {
    lines.push('- **ข้อความ:** ไม่ทราบ (ส่งก่อนบอทออนไลน์ บอทจึงไม่ได้เก็บไว้)');
  } else {
    lines.push(`- **เจ้าของข้อความ:** <@${msg.author.id}> (${msg.author.username})`, `- **คนลบ:** ${await whoDeleted(msg)}`);
    if (msg.content) lines.push('- **ข้อความ:**', msg.content.split('\n').map((l) => `> ${l}`).join('\n'));
    if (msg.attachments.size) lines.push(`- **ไฟล์แนบ:** ${msg.attachments.map((a) => a.name).join(', ')}`);
    if (!msg.content && !msg.attachments.size) lines.push('- **ข้อความ:** (ไม่มีข้อความ เช่น สติกเกอร์หรือ embed)');
  }
  // Only files still on the message: one removed by an edit must not come back in the log.
  const files = msg.partial ? [] : (fileCache.get(msg.id) ?? []).filter((f) => msg.attachments.has(f.id));
  if (!fileCache.has(msg.id) && msg.attachments.size) {
    deletedWhileDownloading.add(msg.id);
    setTimeout(() => deletedWhileDownloading.delete(msg.id), 60_000).unref();
  }
  dropCached(msg.id);
  if (!msg.partial && msg.attachments.size > files.length) lines.push('- ⚠️ บางไฟล์แนบมาไม่ได้ (ใหญ่เกิน 10 MB หรือโหลดไม่ทัน)');
  // Never ping anyone from the log.
  await logChannel.send({ content: lines.join('\n').slice(0, 2000), files, allowedMentions: { parse: [] } }).catch((e) => console.error('Delete log failed:', e.message));
});

// Trap channel: anyone who posts there is banned. Catches hacked accounts and spam bots.
client.on('messageCreate', async (msg) => {
  if (!config.trapChannel || msg.channelId !== config.trapChannel || !msg.inGuild() || msg.author.bot) return;
  const member = msg.member;
  if (!member || config.trapExempt.includes(member.id)) return; // only these accounts may type here, staff included
  if (!member.bannable) return console.log(`Trap: can't ban ${msg.author.tag} (role above the bot)`);
  const why = 'พิมพ์ในช่องห้ามพิมพ์';
  await sendDm(member, `คุณถูก ⛔ แบน จากเซิร์ฟเวอร์ **${msg.guild.name}**\nเหตุผล: ${why}`);
  try { await member.ban({ reason: why, deleteMessageSeconds: 3600 }); } // also wipes their spam from the last hour
  catch (e) { return console.error(`Trap: ban failed for ${msg.author.tag}:`, e.message); }
  console.log(`Trap: banned ${msg.author.tag}`);
  await announce(msg.guild, msg.channel, { content: `<@${member.id}>`, embeds: [warnCard(msg.guild,
    { names: member.displayName, offense: '⛔ แบน', color: COLOR.ban, reason: `${why} <#${msg.channelId}>`, avatar: member.displayAvatarURL() })] });
});

// ---- Offline/online: hide the trap channel while the bot can't guard it ----
// Hides it from @everyone and from every role that explicitly can see it; remembers each one's old state
// in config.json (trapHiddenByBot) so the next start restores exactly that, even after a crash.
async function setTrapHidden(hide) {
  if (!config.trapChannel) return false;
  const ch = await client.channels.fetch(config.trapChannel).catch(() => null);
  if (!ch) return false;
  const View = PermissionFlagsBits.ViewChannel;
  if (hide) {
    if (config.trapHiddenByBot) return false; // already hidden by us
    const everyoneId = ch.guild.roles.everyone.id;
    const targets = new Set([everyoneId]);
    for (const ow of ch.permissionOverwrites.cache.values()) if (ow.type === 0 && ow.allow.has(View)) targets.add(ow.id);
    const prev = {};
    for (const id of targets) {
      const ow = ch.permissionOverwrites.cache.get(id);
      if (ow?.deny.has(View)) continue; // already hidden for this role
      prev[id] = ow?.allow.has(View) ? 'allow' : 'neutral';
    }
    if (!Object.keys(prev).length) return false;
    updateConfig({ trapHiddenByBot: prev }); // save first, so a half-done hide is still undone
    for (const id of Object.keys(prev)) await ch.permissionOverwrites.edit(id, { ViewChannel: false }, { reason: 'บอทออฟไลน์' });
    return true;
  }
  const prev = config.trapHiddenByBot;
  if (!prev) return false;
  for (const [id, state] of Object.entries(prev))
    await ch.permissionOverwrites.edit(id, { ViewChannel: state === 'allow' ? true : null }, { reason: 'บอทออนไลน์' });
  updateConfig({ trapHiddenByBot: undefined }); // undefined drops the key from the JSON
  return true;
}

// Posts the status in the status channel and DMs it to everyone in statusDmUsers.
async function postStatus(text) {
  const msg = { content: text, allowedMentions: { parse: [] } };
  if (config.statusChannel) {
    const ch = await client.channels.fetch(config.statusChannel).catch(() => null);
    await ch?.send(msg).catch((e) => console.error('Status message failed:', e.message));
  }
  await Promise.all(config.statusDmUsers.map((id) => client.users.fetch(id)
    .then((u) => u.send(msg))
    .catch((e) => console.error(`Status DM to ${id} failed:`, e.message))));
}

let stopping = false;
async function shutdown(why) {
  if (stopping) return;
  stopping = true;
  console.log(`Shutting down (${why})`);
  setTimeout(() => process.exit(0), 8000).unref(); // never hang on the way out
  if (client.isReady()) {
    const hidden = await setTrapHidden(true).catch((e) => { console.error('Hide trap failed:', e.message); return false; });
    await postStatus(`🔴 **บอทออฟไลน์**${hidden ? `\nซ่อนช่อง <#${config.trapChannel}> ชั่วคราวจนกว่าบอทจะกลับมา` : ''}`);
  }
  await client.destroy();
  process.exit(0);
}
// Ctrl+C, closing the window, or a host stopping the process. Pulling the plug can't be caught.
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(sig, () => shutdown(sig));
process.on('uncaughtException', (e) => { console.error(e); shutdown('crash'); });
// Windows can't send another process a signal it can catch, so `npm run stop` (and the PC-shutdown task)
// creates stop.flag instead, and the bot checks for it every second.
const STOP_FLAG = path.join(__dirname, 'stop.flag');
fs.rmSync(STOP_FLAG, { force: true }); // a leftover flag must not stop the next start
setInterval(() => { if (fs.existsSync(STOP_FLAG)) { fs.rmSync(STOP_FLAG, { force: true }); shutdown('stop.flag'); } }, 1000).unref();

client.once('clientReady', async () => {
  await client.application.commands.set(commands, process.env.GUILD_ID);
  console.log(`Logged in as ${client.user.tag}, commands registered`);
  if (config.announceChannel) {
    const ch = await client.channels.fetch(config.announceChannel).catch(() => null);
    console.log(ch ? `Announce channel: #${ch.name}` : `Announce channel ${config.announceChannel} NOT FOUND`);
  }
  if (config.trapChannel) {
    const ch = await client.channels.fetch(config.trapChannel).catch(() => null);
    console.log(ch ? `Trap channel: #${ch.name}` : `Trap channel ${config.trapChannel} NOT FOUND`);
  }
  if (config.deleteLogChannel) {
    const ch = await client.channels.fetch(config.deleteLogChannel).catch(() => null);
    console.log(ch ? `Delete log channel: #${ch.name}` : `Delete log channel ${config.deleteLogChannel} NOT FOUND`);
  }
  const shown = await setTrapHidden(false).catch((e) => { console.error('Unhide trap failed:', e.message); return false; });
  await postStatus(`🟢 **บอทออนไลน์แล้ว**${shown ? `\nช่อง <#${config.trapChannel}> กลับมาแล้ว` : ''}`);
  console.log(`Online${shown ? ', trap channel shown again' : ''}`);
});

// Who used which command and with what, including attempts without permission.
function commandReport(i) {
  const show = (o) => ({ 6: `<@${o.value}>`, 7: `<#${o.value}>`, 8: `<@&${o.value}>` })[o.type] ?? o.value;
  return [`📝 <@${i.user.id}> (${i.user.username}) ใช้คำสั่ง **/${i.commandName}** ใน <#${i.channelId}>`,
    ...i.options.data.map((o) => `- **${o.name}:** ${show(o)}`)].join('\n');
}

// DMs the report to the cardDmUsers (not for their own commands).
function reportCommand(i) {
  const content = commandReport(i).slice(0, 2000);
  for (const id of config.cardDmUsers.filter((id) => id !== i.user.id))
    client.users.fetch(id).then((u) => u.send({ content, allowedMentions: { parse: [] } }))
      .catch((e) => console.error(`Command report to ${id} failed:`, e.message));
}

// Posts the report plus what the bot did (its reply to the admin) in the command log channel, for every command.
async function logCommand(i) {
  if (!config.commandLogChannel) return;
  const reply = i.deferred || i.replied ? await i.fetchReply().then((m) => m.content, () => '') : '';
  const content = `${commandReport(i)}${reply ? `\n**ผลลัพธ์:**\n${reply}` : ''}`.slice(0, 2000);
  const ch = await client.channels.fetch(config.commandLogChannel).catch(() => null);
  await ch?.send({ content, allowedMentions: { parse: [] } }).catch((e) => console.error('Command log failed:', e.message));
}

client.on('interactionCreate', async (i) => {
  if (!i.isChatInputCommand() || !i.inGuild()) return;
  reportCommand(i);
  try { await handle(i); }
  catch (e) {
    console.error(e);
    const content = `❌ เกิดข้อผิดพลาด: ${e.message}`;
    await (i.deferred || i.replied ? i.editReply(content) : i.reply({ content, flags: MessageFlags.Ephemeral })).catch(() => {});
  }
  await logCommand(i);
});

if (!process.env.DISCORD_TOKEN || !process.env.GUILD_ID) {
  console.error('Missing DISCORD_TOKEN or GUILD_ID. Copy .env.example to .env and fill it in.');
  process.exit(1);
}
client.login(process.env.DISCORD_TOKEN);
