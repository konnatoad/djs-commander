// Registration makes Discord's commands match the command files in one bulk overwrite.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');
const path = require('node:path');
const { PermissionFlagsBits } = require('discord.js');
const { CommandHandler } = require('../dist/index.js');
const { fakeClient, fakeLogger, chatInput, until } = require('./fakeClient');

const folders = [];
after(() => folders.forEach((folder) => fs.rmSync(folder, { recursive: true, force: true })));

/** A commands folder with one file per command, each exporting `data` and `run`. */
function commandFiles(commands) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'djs-commander-'));
  folders.push(folder);
  for (const { deleted, devOnly, ...data } of commands) {
    const file = `module.exports = { data: ${JSON.stringify(data)}, run() {}, deleted: ${Boolean(deleted)}, devOnly: ${Boolean(devOnly)} };`;
    fs.writeFileSync(path.join(folder, `${data.name}-${data.type ?? 1}.js`), file);
  }
  return folder;
}

/** Starts a handler on `client` and waits until registration has finished. */
async function start(client, commands, options = {}) {
  const logger = fakeLogger();
  const manager = options.manager ?? client.application.commands;
  const fetches = manager.calls.filter(([call]) => call === 'fetch').length;
  new CommandHandler({ client, commandsPath: commandFiles(commands), logger, ...options.handler });
  client.emit('clientReady', client);
  await until(() => manager.calls.filter(([call]) => call === 'fetch').length > fetches, 'the fetch');
  // the fake client only awaits promises, so one macrotask lets the registration finish
  await new Promise((resolve) => setImmediate(resolve));
  return logger;
}

const sets = (manager) => manager.calls.filter(([call]) => call === 'set');
const logged = (logger) => logger.lines.map(([, line]) => line);

const ping = { name: 'ping', description: 'Replies with pong' };
const warn = {
  name: 'warn',
  description: 'Warnings',
  options: [
    { type: 1, name: 'add', description: 'Add a warning', options: [{ type: 6, name: 'user', description: 'Who', required: true }] },
    { type: 1, name: 'list', description: 'List warnings' },
  ],
};

test('registers new commands in one request', async () => {
  const client = fakeClient();
  const logger = await start(client, [ping, warn]);
  const manager = client.application.commands;
  assert.deepEqual(sets(manager), [['set', ['ping', 'warn']]]);
  assert.equal(manager.calls.filter(([call]) => ['create', 'edit', 'delete'].includes(call)).length, 0);
  assert.deepEqual(logged(logger), ['✅ Registered command "ping".', '✅ Registered command "warn".']);
});

test('sends nothing when Discord already matches the files', async () => {
  const client = fakeClient({ existing: [ping, warn] });
  const logger = await start(client, [ping, warn]);
  assert.deepEqual(sets(client.application.commands), []);
  assert.deepEqual(logger.lines, []);
});

test('a subcommand without options matches what Discord sends back for it', async () => {
  // a builder gives `options: []` for it, and Discord leaves the field out
  const quote = {
    name: 'quote',
    description: 'Quotes',
    options: [
      { type: 1, name: 'add', description: 'Add a quote', options: [{ type: 3, name: 'text', description: 'What' }] },
      { type: 1, name: 'removeall', description: 'Remove all quotes', options: [] },
    ],
  };
  const client = fakeClient();
  await start(client, [quote]);
  assert.equal(client.application.commands.find('quote').options[1].options, undefined);
  const logger = await start(client, [quote]);
  assert.equal(sets(client.application.commands).length, 1);
  assert.deepEqual(logger.lines, []);
});

test('sends nothing on the next start after registering', async () => {
  const client = fakeClient();
  await start(client, [ping, warn]);
  const logger = await start(client, [ping, warn]);
  assert.equal(sets(client.application.commands).length, 1);
  assert.deepEqual(logger.lines, []);
});

test('removes commands that no longer have a file', async () => {
  const client = fakeClient({ existing: [ping, warn, { name: 'tempban', description: 'Ban for a while' }] });
  const logger = await start(client, [ping, warn]);
  assert.deepEqual(client.application.commands.names(), ['ping', 'warn']);
  assert.deepEqual(logged(logger), ['🗑 Removed command "tempban".']);
});

test('removes commands marked deleted and does not register them', async () => {
  const client = fakeClient({ existing: [ping, warn] });
  const logger = await start(client, [ping, { ...warn, deleted: true }, { name: 'old', description: 'Gone', deleted: true }]);
  assert.deepEqual(client.application.commands.names(), ['ping']);
  assert.deepEqual(logged(logger), ['🗑 Removed command "warn".']);
});

test('notices a change inside a subcommand', async () => {
  const client = fakeClient({ existing: [ping, warn] });
  const changed = structuredClone(warn);
  changed.options[0].options[0].required = false;
  const logger = await start(client, [ping, changed]);
  assert.deepEqual(logged(logger), ['🔁 Edited command "warn".']);
  assert.equal(client.application.commands.find('warn').options[0].options[0].required, false);
});

test('notices a renamed subcommand when the count stays the same', async () => {
  const client = fakeClient({ existing: [warn] });
  const renamed = structuredClone(warn);
  renamed.options[1].name = 'show';
  const logger = await start(client, [renamed]);
  assert.deepEqual(logged(logger), ['🔁 Edited command "warn".']);
});

test('notices reordered subcommands', async () => {
  const client = fakeClient({ existing: [warn] });
  const logger = await start(client, [{ ...warn, options: [...warn.options].reverse() }]);
  assert.deepEqual(logged(logger), ['🔁 Edited command "warn".']);
});

test('notices a permission change', async () => {
  const client = fakeClient({ existing: [warn] });
  const logger = await start(client, [{ ...warn, default_member_permissions: String(PermissionFlagsBits.KickMembers) }]);
  assert.deepEqual(logged(logger), ['🔁 Edited command "warn".']);
  assert.equal(client.application.commands.find('warn').defaultMemberPermissions.bitfield, PermissionFlagsBits.KickMembers);
});

test('notices nsfw and contexts being set', async () => {
  const client = fakeClient({ existing: [ping, warn] });
  const logger = await start(client, [{ ...ping, nsfw: true }, { ...warn, contexts: [0] }]);
  assert.deepEqual(logged(logger), ['🔁 Edited command "ping".', '🔁 Edited command "warn".']);
});

test('keeps a slash command and a context menu that share a name', async () => {
  const menu = { type: 2, name: 'warn', description: '' };
  const client = fakeClient({ existing: [warn, menu] });
  const logger = await start(client, [warn, menu]);
  assert.deepEqual(logger.lines, []);
  assert.deepEqual(client.application.commands.names(), ['warn', 'warn']);
});

test("keeps an Activity's Entry Point command", async () => {
  const launch = { type: 4, name: 'launch', description: 'Start the activity', handler: 2 };
  const client = fakeClient({ existing: [launch, { name: 'tempban', description: 'Ban for a while' }] });
  const logger = await start(client, [ping]);
  assert.deepEqual(client.application.commands.names(), ['launch', 'ping']);
  assert.deepEqual(logged(logger), ['✅ Registered command "ping".', '🗑 Removed command "tempban".']);
});

test('only sends the fields Discord stores', async () => {
  const client = fakeClient();
  const folder = commandFiles([]);
  fs.writeFileSync(
    path.join(folder, 'ping.js'),
    `module.exports = { data: ${JSON.stringify(ping)}, run() {}, autocomplete() {}, testOnly: true };`
  );
  let sent;
  const manager = client.application.commands;
  const set = manager.set.bind(manager);
  manager.set = (commands) => ((sent = commands), set(commands));
  new CommandHandler({ client, commandsPath: folder, logger: fakeLogger() });
  client.emit('clientReady', client);
  await until(() => sent, 'the set');
  assert.deepEqual(Object.keys(sent[0]).sort(), ['description', 'name']);
});

test('logs a failed registration instead of throwing', async () => {
  const client = fakeClient();
  client.application.commands.failNextSet = true;
  const logger = await start(client, [ping]);
  assert.deepEqual(logger.lines, [['error', "Couldn't register commands (global): Error: Missing Access"]]);
});

/** A fake client whose guild '123' has its own command list, like the real one. */
function clientWithGuild({ guild: guildExisting = [], global: existing = [] } = {}) {
  const client = fakeClient({ existing });
  const guild = fakeClient({ existing: guildExisting }).application;
  client.guilds = { fetch: async (id) => (id === '123' ? guild : null) };
  return { client, global: client.application.commands, guild: guild.commands };
}

const secret = { name: 'secret', description: 'Dev only', devOnly: true };
const inGuild = (client, guild, commands) =>
  start(client, commands, { manager: guild, handler: { testServer: '123' } });

/** Starts a bot in its own node process and returns how it ended, for startup failures. */
function startBot(commands, testServer) {
  const script = `
    const { CommandHandler } = require(${JSON.stringify(path.join(__dirname, '../dist/index.js'))});
    const { fakeClient } = require(${JSON.stringify(path.join(__dirname, 'fakeClient.js'))});
    const client = fakeClient();
    new CommandHandler({ client, commandsPath: ${JSON.stringify(commandFiles(commands))}, testServer: ${JSON.stringify(testServer)} });
    client.emit('clientReady', client);
    setTimeout(() => console.log('registered:', client.application.commands.names().join(',')), 200);
  `;
  return new Promise((resolve) =>
    execFile(process.execPath, ['-e', script], (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }))
  );
}

test('registers devOnly commands in the test server only', async () => {
  const { client, global, guild } = clientWithGuild();
  const logger = await inGuild(client, guild, [ping, secret]);
  assert.deepEqual(global.names(), ['ping']);
  assert.deepEqual(guild.names(), ['secret']);
  assert.deepEqual(logged(logger), ['✅ Registered command "ping".', '✅ Registered command "secret".']);
});

test('moves a command from global to the test server when it becomes devOnly', async () => {
  const { client, global, guild } = clientWithGuild({ global: [ping, secret] });
  const logger = await inGuild(client, guild, [ping, secret]);
  assert.deepEqual(global.names(), ['ping']);
  assert.deepEqual(guild.names(), ['secret']);
  assert.deepEqual(logged(logger), ['🗑 Removed command "secret".', '✅ Registered command "secret".']);
});

test('removes a command from the test server when it stops being devOnly', async () => {
  const { client, global, guild } = clientWithGuild({ guild: [secret, { name: 'old', description: 'Gone' }] });
  const logger = await inGuild(client, guild, [ping, { ...secret, devOnly: false }]);
  assert.deepEqual(global.names(), ['ping', 'secret']);
  assert.deepEqual(guild.names(), []);
  assert.deepEqual(logged(logger), [
    '✅ Registered command "ping".',
    '✅ Registered command "secret".',
    '🗑 Removed command "secret".',
    '🗑 Removed command "old".',
  ]);
});

test('sends nothing on the next start with devOnly commands', async () => {
  const { client, global, guild } = clientWithGuild();
  await inGuild(client, guild, [ping, secret]);
  const logger = await inGuild(client, guild, [ping, secret]);
  assert.equal(sets(global).length, 1);
  assert.equal(sets(guild).length, 1);
  assert.deepEqual(logger.lines, []);
});

test('changes nothing when the test server cannot be reached', async () => {
  const { client, global } = clientWithGuild({ global: [ping, secret] });
  client.guilds = { fetch: async () => Promise.reject(new Error('Missing Access')) };
  const logger = await start(client, [ping, secret], { handler: { testServer: '123' } });
  assert.deepEqual(sets(global), []);
  assert.deepEqual(logger.lines, [['error', "Couldn't register commands (test server): Error: Missing Access"]]);
});

test('a devOnly command without a test server stops startup', async () => {
  const { code, stdout, stderr } = await startBot([ping, secret]);
  assert.notEqual(code, 0);
  assert.equal(stdout, '');
  assert.match(stderr, /Command "secret" is devOnly, so "testServer" is required/);
});

test('a deleted devOnly command needs no test server', async () => {
  const client = fakeClient();
  const logger = await start(client, [ping, { ...secret, deleted: true }]);
  assert.deepEqual(client.application.commands.names(), ['ping']);
  assert.deepEqual(logged(logger), ['✅ Registered command "ping".']);
});

test('an Entry Point command cannot be devOnly', async () => {
  const { code, stderr } = await startBot([{ type: 4, name: 'launch', description: 'Start', handler: 2, devOnly: true }], '123');
  assert.notEqual(code, 0);
  assert.match(stderr, /Command "launch" is an Entry Point command, so it can't be devOnly/);
});

test('compares against what Discord returns, not the manager cache', async () => {
  const client = fakeClient({ existing: [ping] });
  const manager = client.application.commands;
  manager.fetch = async () => (manager.calls.push(['fetch']), new Map());
  const logger = await start(client, [ping]);
  assert.deepEqual(logged(logger), ['✅ Registered command "ping".']);
});

test('a devOnly command only runs in the test server', async () => {
  const { client, guild } = clientWithGuild();
  const folder = commandFiles([]);
  fs.writeFileSync(
    path.join(folder, 'secret.js'),
    `module.exports = { data: ${JSON.stringify(secret)}, run({ interaction }) { interaction.calls.push('ran'); }, devOnly: true };`
  );
  const logger = fakeLogger();
  new CommandHandler({ client, commandsPath: folder, logger, testServer: '123' });
  client.emit('clientReady', client);
  await until(() => client.listenerCount('interactionCreate') > 0, 'command listeners');
  const elsewhere = chatInput('secret', { commandGuildId: null });
  const inTestServer = chatInput('secret', { commandGuildId: '123' });
  client.emit('interactionCreate', elsewhere);
  client.emit('interactionCreate', inTestServer);
  await until(() => inTestServer.calls.length, 'the command');
  assert.deepEqual(elsewhere.calls, []);
  assert.deepEqual(inTestServer.calls, ['ran']);
  assert.match(logger.lines.find(([level]) => level === 'warn')[1], /"secret" is devOnly and was used outside the test server/);
});
