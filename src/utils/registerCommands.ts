import { ApplicationCommand, ApplicationCommandType, Client } from 'discord.js';
import type { LocalCommand, Logger } from '../types';
import { getAppCommands } from './getAppCommands';

// What Discord stores for a command; the rest of a command file's export (run,
// autocomplete, deleted, devOnly and the like) stays local.
const API_FIELDS = [
  'type',
  'name',
  'name_localizations',
  'description',
  'description_localizations',
  'options',
  'default_member_permissions',
  'nsfw',
  'contexts',
  'integration_types',
  'handler',
];

function apiCommand(command: LocalCommand) {
  const api: Record<string, any> = {};
  for (const field of API_FIELDS) {
    if (command[field] !== undefined) api[field] = command[field];
  }
  return api;
}

const sameCommand = (existing: ApplicationCommand, command: Record<string, any>) =>
  existing.name === command.name && existing.type === (command.type ?? ApplicationCommandType.ChatInput);

// Discord leaves out a subcommand's options when it has none, so a builder's
// `options: []` has to count as no options at all.
function withoutEmptyOptions(options?: Record<string, any>[]): Record<string, any>[] | undefined {
  return options?.map(({ options: inner, ...option }) => {
    const nested = withoutEmptyOptions(inner);
    return nested?.length ? { ...option, options: nested } : option;
  });
}

// Discord fills in nsfw, contexts and integration types when a command leaves them
// out, so leaving one out can't count as a change. Option order is what people see
// in the client, so reordering does count.
function isUnchanged(existing: ApplicationCommand, command: Record<string, any>) {
  return existing.equals(
    {
      ...command,
      options: withoutEmptyOptions(command.options),
      nsfw: command.nsfw ?? false,
      contexts: command.contexts ?? existing.contexts,
      integration_types: command.integration_types ?? existing.integrationTypes,
    } as any,
    true
  );
}

// One bulk overwrite of one list (global or one guild's): new files are registered,
// changed ones edited, and commands with no file removed. Nothing is sent when they match.
async function syncCommands(
  { manager, existing }: { manager: any; existing: ApplicationCommand[] },
  commands: Record<string, any>[],
  log: Logger
) {
  const isLocal = (current: ApplicationCommand) => commands.some((command) => sameCommand(current, command));

  const changes: string[] = [];
  for (const command of commands) {
    const current = existing.find((candidate) => sameCommand(candidate, command));
    if (!current) changes.push(`✅ Registered command "${command.name}".`);
    else if (!isUnchanged(current, command)) changes.push(`🔁 Edited command "${command.name}".`);
  }

  // An Activity's Entry Point command can't be left out of a bulk overwrite
  const kept = existing.filter(
    (current) => current.type === ApplicationCommandType.PrimaryEntryPoint && !isLocal(current)
  );
  for (const current of existing) {
    if (!kept.includes(current) && !isLocal(current)) changes.push(`🗑 Removed command "${current.name}".`);
  }

  if (!changes.length) return;
  await manager.set([...commands, ...kept]);
  for (const change of changes) log.info(change);
}

/**
 * Makes Discord's commands match the command files: `devOnly` commands go to the
 * `testServer` guild only, every other command is global. A command moved from one to
 * the other is removed from the old place, since each list is overwritten whole. Both
 * lists are fetched before either is written, so an unreachable guild changes nothing.
 */
export async function registerCommands({
  client,
  commands: localCommands,
  testServer,
  logger,
}: {
  client: Client;
  commands: LocalCommand[];
  testServer?: string;
  logger?: Logger;
}) {
  const log = logger ?? console;
  const commands = localCommands.filter((command) => !command.deleted);
  const publicCommands = commands.filter((command) => !command.devOnly).map(apiCommand);
  const devCommands = commands.filter((command) => command.devOnly).map(apiCommand);

  let scope = 'global';
  try {
    const global = await getAppCommands(client);
    scope = 'test server';
    const guild = testServer ? await getAppCommands(client, testServer) : undefined;
    scope = 'global';
    await syncCommands(global, publicCommands, log);
    if (guild) {
      scope = 'test server';
      await syncCommands(guild, devCommands, log);
    }
  } catch (error) {
    log.error(`Couldn't register commands (${scope}): ${error}`);
  }
}
