type Environment = Record<string, string | undefined>;

/** An unknown owner disables the app endpoint rather than registering twice. */
export function appOwnsInngest(env: Environment = process.env): boolean {
  return env.AEVLO_INNGEST_OWNER === undefined || env.AEVLO_INNGEST_OWNER === "app";
}
