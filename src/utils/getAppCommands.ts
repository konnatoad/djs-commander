/** A command manager (global, or one guild's) and the commands Discord has in it right now. */
export async function getAppCommands(client: any, guildId?: string) {
  const manager = guildId ? (await client.guilds.fetch(guildId)).commands : client.application.commands;

  // The fetched collection, not `manager.cache`: the cache keeps commands Discord no longer has
  const existing = await manager.fetch();
  return { manager, existing: [...existing.values()] };
}
