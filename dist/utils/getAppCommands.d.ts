/** A command manager (global, or one guild's) and the commands Discord has in it right now. */
export declare function getAppCommands(client: any, guildId?: string): Promise<{
    manager: any;
    existing: any[];
}>;
