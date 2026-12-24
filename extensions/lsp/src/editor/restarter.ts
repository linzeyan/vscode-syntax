/// The part of a LanguageClient a restart needs.
interface Client {
  start(): Promise<void>;
  restart(): Promise<void>;
}

/// Restarts `client`, one restart after another. A client refuses to stop while
/// it is starting, so a second change made then would be lost: the daemon goes
/// on with the settings of the first.
export function restarter(client: Client, failed: (err: unknown) => void): () => Promise<void> {
  let last = Promise.resolve();
  return () =>
    last = last
      .then(async () => {
        await client.start();
        await client.restart();
      })
      .catch(failed);
}
