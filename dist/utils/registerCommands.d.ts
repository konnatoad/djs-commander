import { Client } from 'discord.js';
import type { LocalCommand, Logger } from '../types';
/**
 * Makes Discord's commands match the command files: `devOnly` commands go to the
 * `testServer` guild only, every other command is global. A command moved from one to
 * the other is removed from the old place, since each list is overwritten whole. Both
 * lists are fetched before either is written, so an unreachable guild changes nothing.
 */
export declare function registerCommands({ client, commands: localCommands, testServer, logger, }: {
    client: Client;
    commands: LocalCommand[];
    testServer?: string;
    logger?: Logger;
}): Promise<void>;
